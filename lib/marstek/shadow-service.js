'use strict';
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { ChargingPolicy } = require('./charging-policy');
const {recoverRead}=require('./read-continuity');
const STOP_RETRY_LIMIT = 3;
const STOP_RETRY_INTERVAL_MS = 20000;
class ShadowService extends EventEmitter {
  constructor({ readGateway, readVenus, contextProvider=()=>({}), options={}, journal, periodMs=2000, now=Date.now, monotonic=()=>performance.now(), deadlineMs=3000,planProvider=null,onUnavailable=()=>{},retryVenusStop=null,readRecovery=false,refreshGateway=null,continuityMs=0,manualFallback=null }) {
    super(); if(!Number.isInteger(periodMs)||periodMs<1000||periodMs>8000)throw new Error('Shadow interval must be 1–8 seconds');
    Object.assign(this,{readGateway,readVenus,contextProvider,journal,periodMs,now,monotonic,deadlineMs,planProvider,onUnavailable,retryVenusStop,readRecovery,refreshGateway,continuityMs,manualFallback});
    this.policy=new ChargingPolicy(options);this.running=false;this.inFlight=null;this.timer=null;this.watchdog=null;this.generation=0;this.lastResult=null;
  }
  start() { if(this.running)return;this.running=true;this.generation++;this.cycle(); }
  async cycle() {
    const started=this.monotonic();await this.tick();if(!this.running)return;
    this.timer=setTimeout(()=>this.cycle(),Math.max(100,this.periodMs-(this.monotonic()-started)));this.timer.unref?.();
  }
  tick() {
    if(this.inFlight)return this.inFlight;
    const generation=this.generation;
    this.inFlight=this.collect(generation).finally(()=>{this.inFlight=null;});return this.inFlight;
  }
  publish(request) {
    if(request.kind==='stop')this.requestStop(request.reason);
    // Proposal journal; command execution belongs to the control session.
    let record;
    try { record=this.journal ? this.journal.record(request,this.now()) : {shadowOnly:true,request}; }
    catch(error){if(request.kind!=='stop')this.requestStop('journal-failure');this.policy.previous=null;this.policy.meter.last=null;this.lastResult={shadowOnly:true,request:{kind:'stop',powerW:0,reason:'journal-failure',dryRun:true,leaseUntilMs:this.now()},error:error.message};this.emit('decision',this.lastResult);return;}
    this.lastResult=record;this.emit('decision',record);
  }
  requestStop(reason){
    // One cleanup per loss-of-observation episode. Repeating it on every
    // expired poll can invalidate recovery and replace the measured-stop clock.
    // Re-arm only after fresh evidence has passed the stop gate below.
    if(this.stopEpisode)return this.stopAction;
    this.stopEpisode=true;
    this.stopActionPending=true;
    this.emit('continuity',{at:this.now(),phase:'stop-requested',reason});
    const action=Promise.resolve().then(()=>this.onUnavailable()).then(outcome=>{
      const at=this.now();
      this.emit('continuity',{at,phase:'stop-action-result',reason,outcome:outcome??null});
      if(outcome?.venus?.wasActive&&!outcome.venus.measuredStopped&&!this.pendingMeasuredStop)this.requireMeasuredStop(at);
      return outcome;
    }).catch(error=>{if(!this.pendingMeasuredStop)this.requireMeasuredStop(this.now());this.emit('continuity',{at:this.now(),phase:'stop-action-unresolved',reason,error:error.message});});
    this.stopAction=action.finally(()=>{this.stopActionPending=false;});
    return this.stopAction;
  }
  requireMeasuredStop(requestedAt) {
    this.stopEpisode = true;
    this.pendingMeasuredStop = { requestedAt, lastSampleAt: -Infinity, zeroCount: 0, attempts: 0, nextRetryAt: requestedAt };
  }
  observeStop(venus) {
    const pending = this.pendingMeasuredStop;
    const now = this.now(), at = venus?.observedAtMs, watts = venus?.acDischargeW;
    if (!pending || pending.retryInFlight || !Number.isFinite(at) || at < pending.requestedAt ||
        at <= pending.lastSampleAt || at > now || now - at > (this.continuityMs || 6000) || !Number.isFinite(watts)) return;
    // The legacy read-only/Modbus shadow retains its existing stop evidence rules.
    if (!this.retryVenusStop) {
      if (Math.abs(watts) <= 50) this.confirmMeasuredStop(at, watts);
      return;
    }
    if (venus.identityQualified !== true || venus.acDirectionQualified !== true || Math.abs(watts) > 3000) return;
    const priorAt = pending.lastSampleAt;
    pending.lastSampleAt = at;
    if (venus.deviceMode === 'Passive' && Math.abs(watts) <= 30) {
      if (at - priorAt > this.continuityMs) pending.zeroCount = 0;
      if (++pending.zeroCount >= 2) this.confirmMeasuredStop(at, watts);
      return;
    }
    pending.zeroCount = 0;
    if (now < pending.nextRetryAt) return;
    if (pending.attempts >= STOP_RETRY_LIMIT) {
      if (!pending.exhausted) {
        pending.exhausted = true;
        this.emit('continuity', { at: now, phase: 'stop-retries-exhausted', attempt: pending.attempts,
          observedVenusW: watts, mode: venus.deviceMode });
      }
      return;
    }
    const generation = this.generation;
    const valid = () => generation === this.generation && pending === this.pendingMeasuredStop;
    pending.retryInFlight = true;
    let attempted = false;
    void Promise.resolve().then(() => {
      if (!valid()) return;
      return this.retryVenusStop(venus, valid, () => {
        attempted = true;
        pending.attempts++;
        this.emit('continuity', { at: this.now(), phase: 'stop-retry', attempt: pending.attempts,
          observedVenusW: watts, mode: venus.deviceMode });
      });
    }).catch(error => {
      if (valid()) this.emit('continuity', { at: this.now(), phase: 'stop-action-unresolved', reason: 'stop-retry', error: error.message });
    }).finally(() => {
      pending.retryInFlight = false;
      if (attempted) {
        pending.requestedAt = this.now();
        pending.nextRetryAt = pending.requestedAt + STOP_RETRY_INTERVAL_MS;
      }
    });
  }
  confirmMeasuredStop(observedAtMs, observedVenusW) {
    this.pendingMeasuredStop = null;
    this.emit('continuity', { at: this.now(), phase: 'stop-measured', observedAtMs, observedVenusW });
  }
  readFailure(request){
    const age=this.lastObservationAt===undefined?Infinity:this.now()-this.lastObservationAt;
    if(this.continuityMs>0&&age>=0&&age<this.continuityMs&&request.transient!==false){
      this.emit('continuity',{at:this.now(),phase:'observation-delayed',reason:request.reason,ageMs:age,error:request.error});
      this.publish({...request,kind:'wait',reason:'observation-delayed',powerW:0,leaseUntilMs:this.now()});return;
    }
    this.publish(request);
  }
  async collect(generation) {
    let timedOut=false;const readEvidence=[],pending=new Set(['gateway','venus']);
    const observationAge=Number.isFinite(this.lastObservationAt)?this.now()-this.lastObservationAt:null;
    const expired=this.continuityMs>0&&observationAge!==null&&observationAge>=this.continuityMs;
    // Stop expired authority immediately, but let recovery collect new evidence.
    // Reusing the exhausted safety deadline here would permanently reject all reads.
    // The expiry timer is a safety deadline, not a transient read failure.
    // Wall clock rounding must never downgrade its stop to a wait.
    let expirySent=false;
    const expire=()=>{
      if(generation!==this.generation||expirySent)return;
      expirySent=true;
      this.publish({kind:'stop',powerW:0,reason:'observation-expired',dryRun:true,leaseUntilMs:this.now()});
    };
    if(expired)expire();
    const collectionBudget=this.deadlineMs;
    // Expiring control authority must not discard a fresh reply that is still
    // within its collection budget. The stop gate below still requires proof.
    const expiryTimer=this.continuityMs>0&&observationAge!==null&&!expired
      ?setTimeout(expire,Math.max(1,this.continuityMs-observationAge)):null;
    const deadline=this.monotonic()+collectionBudget;
    this.watchdog=setTimeout(()=>{timedOut=true;if(generation===this.generation)this.readFailure({kind:'stop',powerW:0,reason:'collection-timeout',pendingSources:[...pending],readEvidence:[...readEvidence],dryRun:true,leaseUntilMs:this.now()});},collectionBudget);
    try {
      // Different endpoints may be read in parallel; only one cycle is in flight.
      const read=(source,fn)=>recoverRead(fn,{source,deadline,enabled:this.readRecovery,monotonic:this.monotonic,valid:()=>!timedOut&&generation===this.generation,onEvent:event=>{readEvidence.push(event);if(event.phase!=='read-ok')this.emit('continuity',{at:this.now(),...event});}}).then(value=>{if(source==='venus')void Promise.resolve(this.stopAction).then(()=>{if(generation===this.generation)this.observeStop(value);}).catch(()=>{});return value;}).finally(()=>pending.delete(source));
      const gatewayRead=read('gateway',this.readGateway).catch(error=>{if(this.contextProvider(this.now()).priorityControlEnabled)return {unavailable:true,error:error.message};throw error;});
      const results=await Promise.allSettled([gatewayRead,read('venus',this.readVenus)]);
      if(timedOut||generation!==this.generation)return;
      const failure=results.find(result=>result.status==='rejected');
      if(failure)throw failure.reason;
      // A delayed timer can lose the race to a promise continuation.
      // Check again before clearing it and allowing a new control plan.
      if(this.continuityMs>0&&observationAge!==null&&this.now()-this.lastObservationAt>=this.continuityMs)expire();
      // The collection deadline covers reads. Control has its own revocable lease.
      clearTimeout(expiryTimer);clearTimeout(this.watchdog);this.watchdog=null;
      let [gateway,venus]=results.map(result=>result.value);
      if(this.refreshGateway)gateway=this.refreshGateway();
      this.manualFallback?.observeMeter(gateway,this.now());
      if(this.stopActionPending||this.pendingMeasuredStop)this.emit('observation',{gateway,venus,nowMs:this.now(),context:this.contextProvider(this.now())});
      if(this.stopActionPending){this.publish({kind:'wait',powerW:0,reason:'continuity-stop-pending',dryRun:true,leaseUntilMs:this.now(),readEvidence,observedVenusW:venus.acDischargeW});return;}
      await this.stopAction;
      if(generation!==this.generation)return;
      if(this.pendingMeasuredStop){
        this.observeStop(venus);
        if(this.pendingMeasuredStop){this.publish({kind:'wait',powerW:0,reason:'continuity-awaiting-stop',dryRun:true,leaseUntilMs:this.now(),readEvidence,observedVenusW:venus.acDischargeW,venusObservedAtMs:venus.observedAtMs,observedVenusMode:venus.deviceMode});return;}
      }
      const nowMs=this.now(),context=this.contextProvider(nowMs,{gateway,venus});
      const manual = this.manualFallback && await this.manualFallback.step({gateway,venus,nowMs,context}, () => generation === this.generation);
      if(generation!==this.generation)return;
      if (manual) {
        this.emit('observation', {gateway,venus,nowMs,context});
        this.lastObservationAt = nowMs;
        this.publish({kind:'wait',powerW:0,reason:'venus-manual-fallback',dryRun:true,leaseUntilMs:nowMs,
          observedVenusW:venus.acDischargeW,observedVenusMode:venus.deviceMode});
        return;
      }
      if(this.continuityMs>0&&gateway?.unavailable&&!gateway.identityFault&&!require('./priority-policy').scheduledWindow(context,nowMs)){
        this.readFailure({kind:'stop',powerW:0,reason:'gateway-observation-unavailable',transient:true,error:gateway.error||'Gateway temporarily unavailable',dryRun:true,leaseUntilMs:nowMs});return;
      }
      // Grace measures time since a successful collection, not age already spent
      // inside a valid paced poll. Original component clocks still gate every plan.
      this.lastObservationAt=this.continuityMs>0?nowMs:Math.min(gateway?.unavailable?nowMs:require('./observation-clock').meterProgressAt(gateway,context,nowMs)??nowMs,venus.observedAtMs??nowMs);
      if(this.stopEpisode){this.emit('continuity',{at:nowMs,phase:'recovery-ready',gatewayObservedAtMs:gateway.observedAtMs,venusObservedAtMs:venus.observedAtMs,observedVenusW:venus.acDischargeW});this.stopEpisode=false;}
      this.emit('sample',{gateway,venus,nowMs,context});
      if(this.planProvider){const site=await this.planProvider({gateway,venus,nowMs,context});if(generation!==this.generation)return;this.publish({kind:'request',powerW:site?.venusW||0,leaseUntilMs:site?.leaseUntilMs??nowMs,reason:site?.reason||'site-unavailable',dryRun:true,readEvidence,observedVenusW:venus.acDischargeW,observedAioW:gateway.aioDischargeW,observedIndividualAioW:gateway.individualAioDischargeW,aioPowerSource:gateway.aioPowerSource,observedGridExportW:gateway.gridExportW,aioReadEvidence:context.aioEvidence?{...context.aioEvidence}:null,gatewayObservedAtMs:gateway.observedAtMs,meterObservedAtMs:gateway.meterObservedAtMs,gatewayUnavailableReason:gateway.error||null,venusObservedAtMs:venus.observedAtMs,sitePlan:site});}
      else this.publish(this.policy.step({gateway,venus,nowMs,context}));
    }catch(error){if(!timedOut&&generation===this.generation){const transient=require('./read-continuity').retryable(error),request={kind:'stop',powerW:0,reason:'read-or-context-failure',transient,error:error.message,readSource:error.readSource||null,readEvidence,dryRun:true,leaseUntilMs:this.now()};if(expired&&transient)this.publish({...request,kind:'wait',reason:'recovery-read-failed'});else this.readFailure(request);}}
    finally{clearTimeout(expiryTimer);clearTimeout(this.watchdog);this.watchdog=null;}
  }
  stop() {this.running=false;this.generation++;clearTimeout(this.timer);clearTimeout(this.watchdog);this.policy.previous=null;this.policy.meter.last=null;}
}
module.exports={ShadowService};
