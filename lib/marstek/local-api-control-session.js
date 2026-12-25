'use strict';
const {LocalApiClient}=require('./local-api-client');
class LocalApiControlSession{
 constructor(device,{qualified=false,now=Date.now,client=new LocalApiClient({host:device.host,port:device.apiPort??30000}),checkpoint=()=>{},onEvidence=()=>{},currentContext=()=>null}={}){Object.assign(this,{device,qualified,now,client,checkpoint,onEvidence,currentContext});this.timed=typeof client.setTimedPower==='function'?new (require('./timed-action').TimedAction)(client,{now,checkpoint}):null;this.command=0;this.activeAttempt=false;this.externalHeld=false;this.uncertain=false;this.generation=0;this.lease=0;this.tail=Promise.resolve();this.stopped=false;this.status='commissioning-required';this.lastPair=null;this.lastClock=this.now();this.timer=setInterval(()=>{const now=this.now(),backwards=now<this.lastClock;this.lastClock=now;let authorityLost=false;try{authorityLost=Boolean(this.activeValid&&!this.activeValid());}catch{authorityLost=true;}if(this.lease&&(now>=this.lease||backwards||authorityLost)){this.lease=0;void this.revoke(backwards?'clock-regression':authorityLost?'authority-changed':'lease-expired').catch(()=>{});}},250);this.timer.unref?.();}
 rateObservation(venus){const rate=this.timed?.observe(venus);if(rate&&rate.state!=='settling'&&rate.state!==this.lastRateState){this.lastRateState=rate.state;this.evidence({phase:'venus-rate',rate});}if(rate?.state==='below-requested')this.readRateContext();return rate||this.timed?.active?.rate;}
 readRateContext(){if(this.rateContextRead||typeof this.client.getBatteryStatus!=='function'||this.now()-(this.rateContextAttemptAt??-Infinity)<300000)return;this.rateContextAttemptAt=this.now();const generation=this.generation,at=this.now(),valid=()=>generation===this.generation&&!this.stopped&&Boolean(this.timed?.active)&&this.now()<this.timed.active.endAtMs;
  this.rateContextRead=this.client.getBatteryStatus({timeoutMs:4000,expiresAtMs:at+10000,priority:-10,valid}).then(reply=>{if(!valid())return;const r=reply.result,t=r.bat_temp;this.timed.rateContext={observedAtMs:reply.sentAtMs??this.now(),reportedTemperatureC:Number.isFinite(t)&&t>=-40&&t<=85?t:null,chargeAllowed:typeof r.charg_flag==='boolean'?r.charg_flag:null,dischargeAllowed:typeof r.dischrg_flag==='boolean'?r.dischrg_flag:null,socPercent:Number.isFinite(r.soc)&&r.soc>=0&&r.soc<=100?r.soc:null};this.timed.save();this.evidence({phase:'venus-rate-context',battery:this.timed.rateContext});}).catch(error=>this.evidence({phase:'venus-rate-context-unavailable',error:error.message})).finally(()=>{this.rateContextRead=null;});
 }
 runningResult(){const rate=this.timed.active?.rate;return {status:this.status=rate&&!rate.confirmed?(rate.state==='settling'?'rate-pending':'rate-limited'):'timed-action-running',rate};}
 enqueue(fn){const job=this.tail.then(fn);this.tail=job.catch(()=>{});return job;}
 evidence(e){try{this.onEvidence({at:this.now(),...e});}catch{}}
 revoke(reason='revoked'){this.generation++;this.lease=0;return this.enqueue(()=>this.stop(reason));}
 async retryUnconfirmedStop(venus, valid, onAttempt) {
  const now = this.now(), at = venus.observedAtMs;
  const authorised = () => valid() && this.qualified && !this.stopped && !this.externalHeld &&
    !this.currentContext()?.automationHold;
  if (!this.timed || !authorised() || !Number.isFinite(at) || at > now || now - at >= 30000) return;
  return this.enqueue(async () => {
   if (!authorised() || this.now() - at >= 30000) return;
   onAttempt();
   this.activeAttempt = true;
   await this.stop('fresh-observation-stop-retry', authorised);
  });
 }
 reconcileMeasuredStop(venus){
  if(!this.timed||!this.qualified||this.stopped||this.externalHeld||!this.uncertain||
     venus?.identityQualified===false||venus?.deviceMode!=='Passive')return false;
  const at=venus.observedAtMs,w=venus.acDischargeW,now=this.now();
  if(!Number.isFinite(at)||at<(this.stopUnconfirmedAt??-Infinity)||at>now||now-at>=30000||!Number.isFinite(w)||Math.abs(w)>30)return false;
  this.checkpoint(null);
  this.command=0;
  this.activeAttempt=false;
  this.uncertain=false;
  this.activeValid=null;
  this.lease=0;
  this.timed.active=null;
  this.status='stop-measured';
  this.stopEvidence={at,observedW:w,kind:'measured-ac-power'};
  this.evidence({phase:'venus-stop-reconciled',observedAtMs:at,observedW:w});
  return true;
 }
 async observeRecovery(venus){
  if(this.uncertain&&venus?.identityQualified===true)await this.enqueue(()=>this.reconcileMeasuredStop(venus));
 }
 apply(plan,{gateway,venus,context={},tokenValid=()=>true}={}){const generation=this.generation;return this.enqueue(async()=>{
  if(!this.qualified||this.stopped||this.externalHeld)return {status:this.status};
  // Eco must not inherit the previous Free charge as its ramp baseline.
  // A separately authorised scheduled handover retains its own checks.
  if(this.timed?.active && this.timed.active===this.freeAction &&
      plan?.evidenceKind!=='scheduled-battery' && !context.externalOwner){
   await this.stop('free-handover');return {status:this.status};
  }
  if(this.timed){const rate=this.rateObservation(venus);if(rate?.state==='opposite-direction'){await this.stop('rate-direction-mismatch');return {status:this.status,rate};}}
  this.reconcileMeasuredStop(venus);
  if(this.timed&&this.uncertain&&this.status==='stop-unconfirmed')return {status:this.status};
  if(this.timed&&!context.automationHold&&!context.emergencyStop&&!context.externalOwner&&venus?.deviceMode!=='Passive'){
   // Explicitly enabled/qualified control owns the mode, including native Manual schedules.
   this.activeAttempt=true;
   try{await this.timed.stop();this.externalHeld=false;this.command=0;this.activeAttempt=false;this.uncertain=false;return {status:this.status='takeover-confirmed-await-fresh-observation'};}
   catch(error){this.uncertain=true;return {status:this.status='takeover-unconfirmed',error:error.message};}
  }
  if(this.timed&&context.localApiTimed&&(plan?.controlKind||['charge-budgeted','export-budgeted','eco-house-support','peak-export-assistance'].includes(plan?.reason))){
   const now=this.now(),fresh=x=>x&&Number.isFinite(x.observedAtMs)&&x.observedAtMs<=now&&now-x.observedAtMs<30000;
   const valid=()=>{const c=this.currentContext()||context;return generation===this.generation&&!this.stopped&&tokenValid()&&!c.automationHold&&!c.emergencyStop&&!c.externalOwner&&(plan.evidenceKind!=='observed-export'||c.observeUnownedExport===true)&&!(plan.venusW>0&&c.iogEnabled&&(c.wallboxHold||c.free||c.iogActive||(plan.controlKind==='eco'&&c.iogEvPending)||!require('./priority-policy').iogCurrent(c,this.now())));};
   const offlineEco=plan.evidenceKind==='aio-offline-eco';
   const percentage=plan.controlKind==='percentage'||['charge-budgeted','export-budgeted'].includes(plan.reason);
   if(!valid()||!fresh(gateway)||!fresh(venus)||(offlineEco&&(gateway.aioOfflineConfirmed!==true||now-gateway.observedAtMs>=6000||now>=plan.leaseUntilMs))||(percentage&&(!Number.isFinite(plan.actionEndAtMs)||!Number.isFinite(plan.targetSoc)))){await this.stop('percentage-evidence-unavailable');return {status:this.status};}
   const raw=Math.trunc(plan.venusW/50)*50;
   let power=raw>0?Math.min(raw,this.device.maxDischargeW):-Math.min(-raw,this.device.maxChargeW);
   const fallbackEco=plan.controlKind==='eco'&&power>0&&require('./eco-aio-evidence').isDirectSiteMeter(gateway);
   const fallbackEnd=fallbackEco?Math.min(gateway.observedAtMs,venus.observedAtMs)+30000:Infinity;
   const previousPower=this.timed.active?.power??0;
   const measured=venus.acDischargeW;
   const verifiedStep=fallbackEco&&now<plan.ecoFallbackIncreaseUntilMs&&previousPower>0&&
     power>previousPower&&Number.isFinite(measured)&&Math.abs(measured-previousPower)<=Math.max(30,previousPower*.2);
   if(verifiedStep) power=Math.min(power,Math.max(previousPower,Math.floor(measured/50)*50+300));
   if(fallbackEco&&this.lease>fallbackEnd)this.lease=fallbackEnd;
   if(!power){await this.stop('percentage-no-headroom');return {status:this.status};}
   if(this.command*power<0){await this.stop('percentage-direction-change');return {status:this.status};}
   const gap=Math.abs(plan.targetSoc-plan.combinedSoc),energy=percentage?gap*plan.totalCapacityKwh/100:plan.availableKwh,totalPower=Math.abs(plan.aioW)+Math.abs(power);
   const estimate=energy*3600000000/Math.max(1,totalPower)*(power<0?1/.92:.94);
   const observedExportEnd=plan.evidenceKind==='observed-export'?plan.leaseUntilMs:Infinity;
   const end=Math.min(fallbackEnd,observedExportEnd,percentage?plan.actionEndAtMs:Infinity,now+(offlineEco?30000:120000),now+Math.max(1000,estimate));
   if(end<=now){await this.stop('observation-expired');return {status:this.status};}
   const catchUpIncrease=now<plan.ecoCatchUpUntilMs&&power-(this.timed.active?.power??0)>=300;
   const increaseIntervalMs=catchUpIncrease||verifiedStep&&power-previousPower>=100?8000:30000;
   if(plan.controlKind==='eco'&&power>0&&this.timed.active?.power>0&&power>this.timed.active.power&&now-this.timed.active.requestedAtMs<increaseIntervalMs&&this.timed.active.endAtMs-now>15000)return this.runningResult();
   if(this.timed.active?.power===power&&this.timed.active.endAtMs<=end&&this.timed.active.endAtMs-now>15000)return this.runningResult();
   this.activeAttempt=true;this.activeValid=valid;this.lease=end;
   try{const result=await this.timed.set(power,end,{valid,baselineW:venus?.acDischargeW,reuseReadback:plan.controlKind==='eco'});this.command=power;return {status:this.status=result.status,...result};}
   catch(error){this.uncertain=true;await this.stop('percentage-command-unconfirmed');return {status:this.status,error:error.message,timedEvidence:error.timedEvidence};}
  }
  if(this.timed&&plan?.evidenceKind==='scheduled-battery'){
   const policy=require('./priority-policy'),w=policy.scheduledWindow(context,this.now());
   const desired=-Math.min(this.device.maxChargeW,Math.abs(plan.venusW));
   const importAllowed=(c,now)=>!plan.scheduledImportLimitW||policy.scheduledImportHeadroom({gateway,venus,context:c,nowMs:now},plan.scheduledImportLimitW,plan.scheduledImportMarginW)>=-desired;
   const valid=()=>{const c=this.currentContext()||context,now=this.now(),current=policy.scheduledWindow(c,now);return (plan.chargeSource!=='free'||current?.source==='free')&&(current?.source!=='free'||(plan.chargeSource==='free'&&-desired<=c.free.venusW))&&importAllowed(c,now)&&generation===this.generation&&!this.stopped&&tokenValid()&&!c.emergencyStop&&!c.automationHold&&!c.externalOwner&&current?.valid&&current.charge&&!current.suppressed&&current.source===w?.source&&current.end===w?.end&&current.target===w?.target;};
   const evidence=policy.scheduledEvidence(plan,{gateway,venus,context:{...context,localApiTimed:true},nowMs:this.now()});
   if(!valid()||!evidence||!w?.charge||plan.venusW>=0){await this.stop('scheduled-transition');return {status:this.status};}
   if(venus.deviceMode!=='Passive'){this.externalHeld=true;return {status:this.status='external-control-owner'};}
   const boundedImport=plan.scheduledImportLimitW>0;
   const renewalLeadMs=boundedImport?10000:30000;
   if(this.timed.active?.power===desired&&this.timed.active.endAtMs<=w.end&&this.timed.active.endAtMs-this.now()>renewalLeadMs){
    this.freeAction=plan.chargeSource==='free'?this.timed.active:null;
    return this.runningResult();
   }
   this.activeAttempt=true;this.activeValid=valid;this.lease=Math.min(w.end,this.now()+(boundedImport?30000:120000));
   // Reserve a validated request while the device acknowledges it. Never treat this as measured delivery.
   if(plan.chargeSource==='free')this.freePending={end:context.free.end,watts:-desired,deviceDeadline:this.lease,until:Math.min(this.lease,context.free.validUntil)};
   try{const result=await this.timed.set(desired,this.lease,{valid,baselineW:venus?.acDischargeW});this.freeAction=plan.chargeSource==='free'?this.timed.active:null;this.command=desired;return {status:this.status=result.status,...result};}
   catch(error){this.uncertain=true;await this.stop('timed-command-unconfirmed');return {status:this.status,error:error.message};}
   finally{this.freePending=null;}
  }
  if(this.timed&&context.localApiTimed){await this.stop('no-timed-authority');return {status:this.status};}
  const valid=()=>generation===this.generation&&!this.stopped&&tokenValid()&&Number.isFinite(plan?.leaseUntilMs)&&this.now()<plan.leaseUntilMs;
  const fresh=plan?.evidenceKind==='scheduled-battery'?require('./priority-policy').scheduledEvidence(plan,{gateway,venus,context,nowMs:this.now()}):[gateway,venus].every(x=>x&&Number.isFinite(x.observedAtMs)&&x.observedAtMs<=this.now()&&this.now()-x.observedAtMs<6000);
  let desired=valid()&&fresh&&Number.isFinite(plan.venusW)?Math.trunc(plan.venusW/50)*50:0;
  desired=desired>0?Math.min(desired,this.device.maxDischargeW):-Math.min(-desired,this.device.maxChargeW);
  if(!desired||this.uncertain||!valid()){await this.stop(plan?.reason||'invalid-plan');return {status:this.status};}
  if(venus.deviceMode!=='Passive'){this.externalHeld=true;return {status:this.status='external-control-owner'};}
  if(this.lastPair&&((plan.evidenceKind!=='scheduled-battery'&&gateway.observedAtMs===this.lastPair.g)||venus.observedAtMs===this.lastPair.v))return {status:'await-fresh-pair'};
  this.lease=plan.leaseUntilMs;
  try{
   if(this.command*desired<0){await this.stop();return {status:this.status='waiting-for-zero'};}
   this.checkpoint({active:true,requestedW:desired,transport:'local-api'});this.activeAttempt=true;
   const reply=await this.client.setPower(desired,{valid,expiresAtMs:plan.leaseUntilMs});
   if(reply.result.set_result!==true||!valid())throw Error('Venus Local API command unconfirmed');
   this.command=desired;this.lastPair={g:gateway?.observedAtMs,v:venus.observedAtMs};
   return {status:this.status='api-command-acknowledged',requestedW:desired,effectConfirmed:Math.sign(venus.acDischargeW)===Math.sign(desired)&&Math.abs(venus.acDischargeW)>50};
  }catch(error){this.uncertain=true;this.status='command-uncertain';await this.stop();return {status:this.status,error:error.message};}
 });}
 async stop(reason='transition', allowRetry){this.activeValid=null;this.lastRateState=null;if(!this.qualified||this.stopped||this.externalHeld||!this.command&&!this.activeAttempt&&!this.uncertain)return;
  this.evidence({phase:'venus-stop-requested',reason,requestedW:this.command});
  if(this.timed&&(this.timed.active||this.activeAttempt)){try{const r=await this.timed.stop(allowRetry ? {valid:allowRetry,attemptLimit:1} : undefined);this.command=0;this.activeAttempt=false;this.uncertain=false;this.lease=0;this.status='stop-measured';this.stopEvidence={at:this.now(),observedW:r.observedW,kind:'measured-ac-power'};return;}catch(error){this.uncertain=true;this.stopUnconfirmedAt=this.now();this.status='stop-unconfirmed';return;}}
  const end=this.now()+8000,valid=()=>!this.stopped&&this.now()<end;
  try{const ack=await this.client.setPower(0,{valid,countdownS:1,expiresAtMs:end,priority:100});if(ack.result.set_result!==true)throw Error('Venus API stop rejected');const reading=await this.client.getMode({valid,expiresAtMs:end,priority:100});if(!Number.isFinite(reading.result.ongrid_power)||Math.abs(reading.result.ongrid_power)>50)throw Error('Venus API stop not measured');this.stopEvidence={at:this.now(),observedW:reading.result.ongrid_power,kind:'measured-ac-power'};this.command=0;this.activeAttempt=false;this.uncertain=false;this.lastPair=null;this.lease=0;this.checkpoint(null);this.status='stop-measured';this.evidence({phase:'venus-stop-result',reason,status:this.status,observedW:reading.result.ongrid_power});}catch(error){this.uncertain=true;this.stopUnconfirmedAt=this.now();this.status='stop-unconfirmed';this.evidence({phase:'venus-stop-result',reason,status:this.status,error:error.message});}
 }
 async handoverToManual(valid, beforeWrite) {
  if (!valid()) return false;
  await this.revoke('manual-fallback');
  return this.enqueue(async () => {
   const generation = this.generation;
   const expiresAtMs = this.now() + 25000;
   const allowed = () => valid() && generation === this.generation && this.qualified &&
     !this.stopped && !this.externalHeld && !this.uncertain && !this.command && !this.activeAttempt &&
     !this.timed?.active && this.now() < expiresAtMs;
   if (!allowed()) return false;
   const options = { valid: allowed, expiresAtMs, priority: 100, timeoutMs: 7000 };
   const { mode } = require('./local-api-monitor');
   for (let i = 0; i < 2; i++) {
    const { result } = await this.client.getMode(options);
    if (!allowed() || mode(result.mode) !== 'Passive' ||
        !Number.isFinite(result.ongrid_power) || Math.abs(result.ongrid_power) > 30) return false;
   }
   if (!allowed()) return false;
   beforeWrite();
   // The acknowledgement can be lost after the device applies the mode.
   try { await this.client.setManualFallback(options); } catch {}
   const { result } = await this.client.getMode(options);
   return mode(result.mode) === 'Manual';
  });
 }
 async close(){clearInterval(this.timer);this.generation++;await this.enqueue(()=>this.stop());this.stopped=true;this.client.close();}
}
module.exports={LocalApiControlSession};
