'use strict';
// Observation only. No client for battery or EV control, no supplier credentials.

const MAX_AGE=120000, HALF=1800000;
const inactive=new Set(['Waiting','Locked','Locked · car connected','Scheduled','Paused','Waiting for car','Ready']);
const fresh=(t,now,age)=>Number.isSafeInteger(t)&&t>0&&t<=now&&now-t<age;
const watts=x=>Number.isFinite(x)?Math.round(x*1000):null;
function normalise(raw,now){
  const unknown={state:'unavailable',checked:null,kW:null,sessionKWh:null};
  if(raw?.connected!==true||raw.error)return unknown;
  if(!fresh(raw.checked,now,MAX_AGE))return {...unknown,state:'invalid-time'};
  const checked=raw.checked;
  if(raw.state==='Charging' && Number.isFinite(raw.kW) && raw.kW>0 && raw.kW<=100){
    return {state:'charging',checked,kW:raw.kW,sessionKWh:Number.isFinite(raw.sessionKWh)&&raw.sessionKWh>=0?raw.sessionKWh:null};
  }
  // The adapter intentionally returns null outside charging states. A paused
  // or waiting charger does not prove the car is full or its actual draw is zero.
  if(inactive.has(raw.state) && raw.kW===null)return {...unknown,checked,state:'inactive',reported:raw.state};
  return {...unknown,checked,state:'unconfirmed'};
}
function evidence(p,w,now){
  const s=p.octopusState,o=s.observation,c=p.applianceControl;
  const a=p.marstekAioEvidence, q=s.qualification, r=o?.reading;
  const window=p.currentCheapStateForStatusTiles(new Date(now));
  const overnight=window.fallbackActive===true && c.features.cheapOvernightCharging===true;
  const ct=require('./iog-supporting-load').supportingLoad({nowMs:now,aio:a,includesEv:p.config.iogCtIncludesEv===true});
  const goodCt=ct.includesEv && a?.identityVerified===true && Number.isFinite(ct.loadW) && ct.loadW>=0 && ct.loadW<=100000;
  const iog=require('./marstek/iog-evidence').evidence(s,{nowMs:now,active:window.smartActive,
    protectedEndAtMs:window.protectedEnd?.getTime(),pollSeconds:c.octopusPollSeconds});
  const half=Math.floor(now/HALF)*HALF;
  const planned=o?.dispatches?.some(d=>d.type==='SMART'&&d.startMs<=now&&now<d.endMs)===true;
  const inHalf=w.checked>=half && w.checked<=now;
  const qualified=window.smartActive===true && q?.record?.startMs===half && q.endMs>now && q.active===true;
  // Same power threshold and CT tolerance as IOG. Fetch time is never a measurement.
  const corroborated=goodCt && inHalf && w.state==='charging' && w.kW>=0.5 && ct.loadW+500>=w.kW*1000;
  let proposal='unknown-keep-guards';
  if(q?.reason==='stop-or-fault'||c.masterGateSatisfied===false||p.config.marstekAutomationHold)proposal='stop-or-fault';
  else if(overnight)proposal='overnight-owner';
  else if(qualified)proposal=q.grace?'retain-existing-grace':'retain-qualified-slot';
  else if(!c.features.homeBatteryProtectionDuringSmartSlots || p.config.enableIogEvidenceMvp!==true)proposal='monitor-only';
  else if(w.state==='charging')proposal='protect-discharge-only';
  else if(w.state==='inactive' && inHalf){
    if(require('./iog-pending').pendingEv(s,now))proposal='conflicting-ev-evidence';
    else if(!iog.fresh || s.lastPollOk!==true)proposal='idle-review-only';
    else proposal='no-new-bonus-charge';
  }
  return {observedAtMs:now,wallbox:w.state,reported:w.reported,checkedMs:w.checked,
    fetchAgeMs:w.checked===null?null:now-w.checked,sameHalfHour:inHalf,wallboxW:watts(w.kW),
    sessionKWh:w.sessionKWh,octopusW:watts(r?.kw),octopusAtMs:r?.measuredAtMs??null,
    lastPollOk:s.lastPollOk===true,lastSuccessMs:iog.fetchedAtMs??null,iogFresh:iog.fresh,
    octopusSuspended:o?.suspended??null,cap:s.capEvidence?.mode??'UNKNOWN',planned,qualified,grace:qualified&&!!q.grace,
    reason:q?.reason??'unknown',ctAtMs:ct.measuredAtMs??null,homeW:goodCt?ct.loadW:null,
    aioW:goodCt&&Number.isFinite(a.acDischargeW)?a.acDischargeW:null,
    corroborated,proposal,shadowOnly:true};
}
function createMonitor(p,{end=Infinity,clock=Date.now,read=require('./wallbox-status').reader(p,{clock})}={}){
  let timer,started=false,busy=false,closed=false,abort,until=0,latest=0;
  let cached=null,state={},signature,delay=90000,lastHalf;
  function compare(trigger){
    if(closed||clock()>=end)return;
    try{
      const now=clock(),w=normalise(cached,now);
      const d=evidence(p,w,now);
      const next=require('./iog-wallbox-trial').trial(p,d,state);
      state=next.state;
      if(trigger==='wallbox'){
        ({delay,lastHalf}=require('./iog-wallbox-trial').cadence(next,now,lastHalf,
          Number.isFinite(end)||p.config.wallboxEarlyConfirmation===true));
      }
      const key=[next.advice,next.why,next.until,state.start].join('/');
      if(trigger==='wallbox'||signature!==key){
        p.log.warn('GivHome Wallbox observation v2: %s',JSON.stringify({...d,
          trialEndMs:end,trigger,nextDelayMs:trigger==='wallbox'?Math.max(delay,until-now):null,advice:next.advice,why:next.why,until:next.until,
          repeated:w.checked!==null&&w.checked===latest,backoffUntilMs:until>now?until:null}));
      }
      signature=key;
      if(w.checked!==null)latest=w.checked;
    }catch{state={};}
  }
  async function tick(){
    if(closed||clock()>=end||busy||clock()<until)return;
    busy=true;delay=90000;
    try{
      abort=new AbortController();
      let raw;
      try{
        raw=await read(AbortSignal.any([abort.signal,AbortSignal.timeout(12000)]));
      }catch(e){
        if([401,403,429].includes(e?.status))until=clock()+3600000;
      }
      if(closed||clock()>=end)return;
      const w=normalise(raw,clock());
      cached=w.checked!==null&&w.checked>=latest?{connected:true,checked:w.checked,
        state:w.reported??(w.state==='charging'?'Charging':'Unknown'),kW:w.kW,sessionKWh:w.sessionKWh}:null;
      compare('wallbox');
    }catch{/* Diagnostics must never interrupt automation. */}
    finally{busy=false;abort=null;}
  }
  // The optional earlier check never bypasses provider backoff.
  async function cycle(){
    await tick();
    if(!closed&&clock()<end){
      timer=setTimeout(cycle,Math.max(delay,until-clock()));
      timer.unref?.();
    }
  }
  const free=Number.isFinite(end)?require('./free-observation').observer(p,{end,clock}):null;
  return {free,tick,reconcile(){compare('octopus')},start(){if(!started&&!closed){started=true;void cycle();}},
    stop(){free?.stop();closed=true;clearTimeout(timer);abort?.abort();}};
}
module.exports={normalise,evidence,createMonitor};
