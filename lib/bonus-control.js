'use strict';
const IOG='Intelligent Octopus Go Home Battery Protection';
const FREE='Power Up', PAUSE='Wallbox protection';
const HALF=1800000;
const {project}=require('./power-up');
function enabled(p){
 const a=p.applianceControl;
 return p.controlProfile?.kind==='ch-aio'&&a?.features?.octopusSmartWindows&&
  a.features.homeBatteryProtectionDuringSmartSlots&&a.iogHomeBatteryProtectionMode==='charge'&&
  p.config.enableIogEvidenceMvp===true&&p.config.iogCtIncludesEv===true;
}
function pairedReady(p){
 if(p.config.powerUpBatteryControl!==true||!enabled(p)||!p.config.marstekIntegrationEnabled||
    !p.config.marstekControlEnabled||p.config.marstekSitePreviewEnabled!==true||p.marstek?.venusTransport!=='local-api'||
    p.applianceControl.maxBatteryChargePowerKw!==6)return false;
 return true;
}
function freeWindow(p,t){
 if(!pairedReady(p))return null;
 const s=p.powerUpFeed?.snapshot();
 const rows=s?.events?.filter(e=>e.start<=t&&t<e.end);
 if(!rows?.some(e=>e.up))return null;
 const e=rows.find(x=>x.up);
 if(e.end>require('./predictive-power-up').priority(p,t).deadline)return null;
 // No last-minute acquisition. Allow one minute for setup/recovery plus
 // the existing 30s shutdown lead. Never shorten an active contiguous grant.
 const held={end:e.end,limit:15900,venusW:0,aioW:0,reason:'held'};
 let d=p.powerPair;const session=p.marstek.controlSession;
 if(rows.length!==1||e.end%60000||e.end-e.start>HALF*6||
    new Date(e.end).getDate()!==new Date(t).getDate()||
    p.occurrenceStopped(FREE,new Date(t),new Date(e.end))||
    p.occurrenceStopped(IOG,new Date(t),new Date(e.end))||
    p.controlStorageFault||!p.applianceControl.masterGateSatisfied||
    p.emergencyHeld()||p.emergencyInFlight||p.config.marstekAutomationHold||
    p.currentControlOwner('export')||p.marstek.gatewayFeed?.identityFault||
    p.marstek.gatewayFeed?.knownCount!==1||session?.qualified!==true||
    session.stopped||session.externalHeld||!d)return held;
 if(p.health?.state!=='online')return p.health?.state==='retrying'&&p.health.consecutiveFailures===1?
    {...held,reason:'direct-aio-retry'}:held;
 const active=p.currentControlOwner('charge');
 if(t>=e.end-90000 && !(active?.source===FREE && active.phase==='active' && active.endAtMs===e.end))
   return {...held,reason:'late-start'};
 if(p.powerStopPending)return {...held,reason:'cleanup-pending'};
 let meter;
 try{meter=p.marstek.gatewayFeed.importMeter()}catch{return held}
 if(meter?.source!=='gateway'||!Number.isSafeInteger(meter.observedAtMs)||!Number.isFinite(meter.gridExportW)||meter.observedAtMs<d.meterAtMs||
    meter.observedAtMs>t||t-meter.observedAtMs>=6000)return {...held,reason:'gateway-meter-unavailable'};
 const site=p.config.marstekSiteImportLimitW??0;
 const limit=Math.min(15900,site||15900);
 // Keep a coherent pair for one eight-second Venus cycle plus two
 // Gateway ticks only while running. The independent meter must stay live.
 const owner=active;
 const continuing=owner?.source===FREE&&owner.phase==='active'&&owner.endAtMs===e.end;
 const margin=Math.max(200,p.config.marstekSiteMarginW??200);
 // Match a late Venus frame with a newer already collected Gateway frame.
 // All timestamps stay original. Never use the direct AIO as a Free meter.
 if(d.qualified&&d.meterSource==='gateway'&&d.venusAtMs<=t&&t-d.venusAtMs<6000&&
    Math.max(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)-Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)>2500){
  const top=p.marstek.gatewayFeed.topologySample, raw=top?.values?.[2];
  const times=[top?.observedAtMs,meter.observedAtMs,d.venusAtMs];
  if(top?.values?.[1]===1&&Number.isInteger(raw)&&raw>=0&&raw<=65535&&
     top.observedAtMs>=d.aioAcAtMs&&meter.observedAtMs>=d.meterAtMs&&
     times.every(x=>Number.isSafeInteger(x)&&x<=t&&t-x<6000)&&Math.max(...times)-Math.min(...times)<=2500){
    d={...d,meterAtMs:meter.observedAtMs,gridExportW:meter.gridExportW,
       aioAcAtMs:top.observedAtMs,aioAcW:-(raw>32767?raw-65536:raw)};
    p.powerPair=d;
  }
 }
 const w=p.wallboxMonitor?.decision?.();
 const state=p.octopusState,obs=state?.observation;
 // A failed refresh does not erase this half-hour's still fresh
 // negative dispatch evidence. No new start or increase on a miss.
 const okAt=state?.lastSuccessfulPollMs;
 const cachedIdle=continuing&&state?.lastPollOk===false&&state.lastError==='IOG evidence request failed'&&
   Number.isSafeInteger(okAt)&&okAt>=Math.floor(t/HALF)*HALF&&okAt<=t&&
   p.wallboxMonitor?.idleSince?.(t,okAt)===true&&
   obs?.reading?.kw===0&&!session.uncertain&&d.aioAcW<0;
 const freeOnly=(state?.lastPollOk===true||cachedIdle)&&obs?.suspended===false&&
   require('./marstek/iog-evidence').evidence(state,{nowMs:t,active:false,pollSeconds:p.applianceControl.octopusPollSeconds}).fresh&&
   p.wallboxMonitor?.idleAt?.(t)===true&&!state.qualification?.active&&!w?.earned&&
   Array.isArray(obs.dispatches)&&obs.dispatches.every(x=>Number.isFinite(x?.startMs)&&Number.isFinite(x.endMs)&&
      x.startMs<x.endMs&&(x.endMs<=t||x.startMs>t+30000))&&
   Array.isArray(state.dispatches)&&state.dispatches.every(x=>+x?.end<=t||+x?.start>t+30000)&&
   !(obs.reading?.kw>0);
 const projectPair=x=>project(s,t,x,{site,margin,continuing,aio:6000,venus:session.device.maxChargeW});
 let plan=projectPair(d);
 // If only the AC channel slipped behind the two live sensors,
 // retain the earlier aligned lease without extending its expiry.
 // Reserve all Venus power again and allow no new start or increase.
 const acLag=continuing&&freeOnly&&state.lastPollOk===true&&!session.freePending&&session.command<0&&session.command>=-2500&&
   d.aioAcW<0&&d.aioAcW>=-6200&&d.venusAcW<0&&d.venusAcW>=-2500&&
   t-d.aioAcAtMs>=6000&&t-d.aioAcAtMs<12000&&
   t-d.meterAtMs<6000&&t-d.venusAtMs<6000&&
   Math.abs(d.meterAtMs-d.aioAcAtMs)<=2500&&
   ['meterAtMs','aioAcAtMs','venusAtMs'].every(key=>d[key]>p.freeLast?.pair?.[key])&&
   Math.max(-meter.gridExportW,-d.gridExportW)+Math.max(0,6000+d.aioAcW)+2500<=limit-margin;
 let bridge=false;
 if(plan.reason==='joined'&&continuing)p.freeLast={pair:d,id:owner.id,end:e.end};
 else if(continuing&&plan.reason==='unverified-meter-or-battery'&&p.freeLast?.id===owner.id&&p.freeLast.end===e.end&&
   d.qualified&&!d.error&&d.meterSource==='gateway'&&d.venusMode==='Passive'&&d.uncertain===false&&d.externalHeld===false&&
   [d.meterAtMs,d.aioAcAtMs,d.venusAtMs].every(x=>Number.isSafeInteger(x)&&x<=t&&t-x<(acLag?12000:6000))&&
   [d.gridExportW,d.aioAcW,d.venusAcW].every(x=>Number.isFinite(x)&&Math.abs(x)<=30000)&&
   Math.max(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)-Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)>2500&&
   d.aioAcW<0&&d.venusAcW<=0&&d.aioSoc?.length===1&&[d.aioSoc[0],d.venusSoc].every(n=>Number.isFinite(n)&&n>=0&&n<100)){
   const last=p.freeLast.pair;
   const old=projectPair(last);
   // Same EV policy on skew as on aligned samples. No increased allocation.
   // Include potential ramp from the last confirmed AC readings.
   const extra=!freeOnly?7400:Math.max(0,6000+last.aioAcW)+
     Math.max(0,session.device.maxChargeW+last.venusAcW);
   if(old.reason==='joined'&&-meter.gridExportW+extra<=limit-margin&&-d.gridExportW+extra<=limit-margin){
    plan=old;bridge=true;d=last;
   }
 }
 // An active AIO has its own Gateway AC measurement. During a late
 // composite frame or Venus stop, only keep an existing charge under
 // independently refreshed CT + topology. Never renew a Venus request.
 const pendingStop=session.uncertain&&session.freePending;
 const late=plan.reason==='unverified-meter-or-battery'&&!session.uncertain;
 // Revocation clears the local lease immediately. Keep the original
 // device countdown only as a liability while zero is being verified.
 // No Venus operation may use this deadline as permission.
 const liabilityEnd=pendingStop?.deviceDeadline??session.lease;
 // If the pair arrived during the stop, it records uncertainty too.
 // Independently require live, aligned charging readings. Keep the full
 // Venus liability until a new pair replaces this one, even after zero.
 const stopPair=plan.reason==='held'&&d.uncertain===true&&d.aioAcW<0&&d.venusAcW<0&&
   Math.max(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)-Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)<=2500;
 const stopFrame=stopPair&&t-Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)<6000;
 const stoppedFrame=stopPair&&session.uncertain===false&&!session.freePending&&session.command===0&&
   session.stopEvidence?.kind==='measured-ac-power'&&session.stopEvidence.at>=d.venusAtMs&&
   session.stopEvidence.at<=t&&Math.abs(session.stopEvidence.observedW)<=30;
 // A delayed confirmed Venus charge cannot grant more Venus power.
 // Bridge only to the existing 16s composite cutoff with new CT and
 // independent AC measurements and the full extra Venus liability.
 const confirmedLate=late&&state?.lastPollOk===true&&d.aioAcW<0&&d.venusAcW<=0&&
   Number.isFinite(session.command)&&session.command<0&&session.command>=-2500&&
   !session.freePending&&session.uncertain===false;
 const venusDeadline=confirmedLate?Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)+16000:d.venusAtMs+12000;
 // A live, coherent Gateway frame can prove AIO charging by itself
 // when Venus arrived later. Do not infer any additional Venus grant.
 // 15:18:04. Without aligned AC and CT, credit neither battery.
 // Require fresh, non-exporting readings and reserve the entire site
 // charging capability above both CT samples. No new Venus authority.
 const noCredit=late&&state?.lastPollOk===true&&session.uncertain===false&&
   !session.freePending&&session.command===0&&d.aioAcW<0&&d.aioAcW>=-6200&&
   d.gridExportW<=0&&meter.gridExportW<=0&&
   Math.max(-meter.gridExportW,-d.gridExportW)+6000+2500<=limit-margin&&
   [d.venusAtMs,d.meterAtMs,d.aioAcAtMs].every(x=>t-x<6000);
 const livePair=stopFrame||noCredit||late&&d.aioAcW<0&&state?.lastPollOk===true&&
   d.venusAtMs>Math.max(d.meterAtMs,d.aioAcAtMs)&&t-d.venusAtMs<6000;
 const isolating=(stopFrame||plan.reason==='joined'||plan.reason==='unverified-meter-or-battery')&&!bridge&&pendingStop?.end===e.end&&
   pendingStop.watts>0&&pendingStop.watts<=2500&&Number.isSafeInteger(liabilityEnd)&&liabilityEnd>t&&liabilityEnd<=t+30000&&liabilityEnd<=e.end;
 if(continuing&&freeOnly&&(late||isolating||stoppedFrame)&&d.qualified&&!d.error&&d.externalHeld===false&&
    (d.uncertain===false||stopFrame||stoppedFrame)&&d.venusMode==='Passive'&&d.meterSource==='gateway'&&
    d.aioSoc?.length===1&&[d.aioSoc[0],d.venusSoc].every(n=>Number.isFinite(n)&&n>=0&&n<100)&&
    [d.meterAtMs,d.aioAcAtMs,d.venusAtMs].every(n=>Number.isSafeInteger(n)&&n<=t&&t-n<16000)&&
    t<venusDeadline&&[d.gridExportW,d.aioAcW,d.venusAcW,meter.gridExportW].every(n=>Number.isFinite(n)&&Math.abs(n)<=30000)&&
    d.venusAcW<=0&&d.venusAcW>=-2500&&t<e.end-30000){
   const top=p.marstek.gatewayFeed.topologySample,ac=top?.values?.[2];
   if(top?.values?.[1]===1&&Number.isInteger(ac)&&ac>0&&ac<=6200&&
      Number.isSafeInteger(top.observedAtMs)&&(top.observedAtMs>d.aioAcAtMs||livePair&&top.observedAtMs===d.aioAcAtMs&&ac===-d.aioAcW)&&top.observedAtMs<=t&&
      t-top.observedAtMs<6000&&(meter.observedAtMs>d.meterAtMs||livePair&&meter.observedAtMs===d.meterAtMs&&meter.gridExportW===d.gridExportW)&&
      (noCredit||Math.abs(top.observedAtMs-meter.observedAtMs)<=2500)&&
      Math.max(-meter.gridExportW,-d.gridExportW)+Math.max(0,6000-ac)+2500<=limit-margin){
     const tier=owner.expected?.[313]===55?3600:owner.expected?.[313]<=70?4600:6000;
     return {...held,limit,aioW:tier,reserve:0,reason:'aio-only-live-gateway',
       validUntil:Math.min(s.at+300000,e.end-30000,top.observedAtMs+6000,meter.observedAtMs+6000,
         (stopFrame||noCredit)?Math.min(d.meterAtMs,d.aioAcAtMs,d.venusAtMs)+6000:venusDeadline,isolating?liabilityEnd:Infinity)};
   }
 }
 if(plan.reason!=='joined'||!Number.isFinite(plan.validUntil))return {...held,reason:plan.reason};
 // Hold room for a single 7.4 kW charger to wake up. Only credit
 // corroborated draw already included in the paired CT baseline.
 const credit=!bridge&&w?.earned&&w.guardUntil>t?Math.min(w.evW||0,7400,plan.base):0;
 // Isolate an in-flight Venus stop from an already charging AIO. No
 // new grant. Budget a full additional Venus draw above both live and
 // paired import until the original request expires, even if it was idle.
 if(session.uncertain){
   const pending=session.freePending;
   if(!continuing||!freeOnly||bridge||pending?.end!==e.end||!(pending.until>t)||
      !(pending.watts>0&&pending.watts<=2500)||!(d.aioAcW<0&&d.venusAcW<=0)||
      Math.max(-meter.gridExportW,-d.gridExportW)+Math.max(0,6000+d.aioAcW)+2500>limit-margin)
     return {...held,reason:'venus-unconfirmed'};
   return {...held,limit,aioW:6000,venusW:0,reserve:0,reason:'venus-stop-in-flight',
     validUntil:Math.min(plan.validUntil,pending.until)};
 }
 const reserve=freeOnly?0:7400-credit;
 const spare=Math.floor(limit-margin-plan.base-reserve);
 // Choose the fastest supported tier at each new start. Never rewrite
 // an active owner just to chase a short load dip.
 const reduced=owner ? owner.source===FREE&&owner.expected?.[313]<=70 : spare<6000;
 const low=owner?owner.source===FREE&&owner.expected?.[313]===55:spare<4600;
 const budget=reduced?(low?3600:4600):6000;
 // Remember recent load peaks for Venus increases. Never credit a transient export.
 if(p.freePeaks?.end!==e.end)p.freePeaks={end:e.end,rows:[]};
 const peaks=p.freePeaks.rows;
 if(!peaks.length||peaks.at(-1).time<d.meterAtMs)peaks.push({time:d.meterAtMs,spare});
 while(peaks.length&&t-peaks[0].time>60000)peaks.shift();
 const stable=Math.min(spare,...peaks.map(r=>r.spare));
 // Between pairs the latest meter vetoes a charge. Never subtract old
 // battery readings from a new site reading or increase on a stale pair.
 if(-meter.gridExportW>limit-margin)return {...held,reason:'meter-limit'};
 const fresh=!bridge&&t-Math.min(d.venusAtMs,d.meterAtMs,d.aioAcAtMs)<6000;
 const pending=session.freePending;
 const inFlight=continuing&&!bridge&&pending?.end===e.end&&pending.until>t&&
   Number.isFinite(pending.watts)&&pending.watts>0&&pending.watts<=session.device.maxChargeW?pending.watts:0;
 const venusW=Math.max(0,Math.min(stable-budget,plan.venusW,fresh&&!cachedIdle?Infinity:Math.max(inFlight,-session.command)));
 const previous=Math.max(0,-session.command,-d.venusAcW,inFlight);
 const canArm=spare>=budget&&previous<=spare-budget;
 return {...held,limit,reserve,venusW:canArm?venusW:0,aioW:canArm?budget:0,
   reason:canArm?'ready':'headroom',validUntil:plan.validUntil};
}
function decision(p,t,cheap){
 const q=p.octopusState.qualification;
 const enabledHere=enabled(p);
 const night=cheap.fallbackActive&&p.applianceControl.features.cheapOvernightCharging;
 const wall=enabledHere&&p.config.wallboxBatteryControl===true;
 const direct=!night&&p.config.powerUpStandalone===true&&require('./standalone-power-up').plan(p,t,cheap);
 // An ineligible standalone offer must never mask ordinary IOG/overnight.
 const free=direct?.aioW>0?direct:!night&&freeWindow(p,t);
 const grant=p.wallboxMonitor?.decision?.();
 const half=Math.floor(t/HALF)*HALF;
 const allowed=!wall||(!p.occurrenceStopped(PAUSE,new Date(t),new Date(half+HALF))&&grant?.earned===true&&grant.start===half&&t<grant.until&&q?.active&&q.record?.startMs===half);
 const pending=wall&&(grant?.guardUntil>t||require('./iog-pending').pendingEv(p.octopusState,t));
 return {free,direct,allowed,night,wall,pending,
   protect:!night&&(free||wall)&&(!allowed||free)&&Boolean(cheap.smartActive||pending)&&
    !p.occurrenceStopped(IOG,new Date(t),new Date(half+HALF))&&
    !p.occurrenceStopped(PAUSE,new Date(t),new Date(half+HALF))};
}
function nowDecision(p){
 const now=Date.now();
 return decision(p,now,p.currentCheapStateForStatusTiles(new Date(now)));
}
function cancelIfUnsafe(p){
 if(p.currentControlOwner('charge')?.source!==FREE||p.powerStopPending)return;
 const o=p.currentControlOwner('charge');
 if(o.phase!=='active')return;
 let f;
 try{f=nowDecision(p).free}catch{f=null}
 if(f?.aioW>0&&o.endAtMs===f.end)return;
 const pair=p.powerPair,ts=Date.now(),session=p.marstek?.controlSession;
 const age=stamp=>Number.isSafeInteger(stamp)?ts-stamp:null;
 p.log.warn('GivHome Free stop reason=%s budget=%s evidence=%s',f?.reason??'ended',f?.aioW,
   JSON.stringify({health:p.health?.state,reserve:f?.reserve,meterAge:age(p.marstek?.gatewayFeed?.meterSample?.observedAtMs),
     pairMeterAge:age(pair?.meterAtMs),aioAge:age(pair?.aioAcAtMs),venusAge:age(pair?.venusAtMs),
     importW:Number.isFinite(pair?.gridExportW)?-pair.gridExportW:null,uncertain:session?.uncertain,
     pendingW:session?.freePending?.watts,commandW:session?.command,external:session?.externalHeld}));
 // Only a transient measurement failure can suspend. Other causes
 // (including ambiguous holds and withdrawal) always restore the schedule.
 if(f?.end===o.endAtMs && ts<o.endAtMs-90000 &&
    ['gateway-meter-unavailable','unverified-meter-or-battery','venus-unconfirmed','direct-aio-retry'].includes(f.reason))
   p.freePauseRequest={owner:o,at:ts,generation:p.emergencyGeneration,reason:f.reason};
 p.powerStopPending=true;
 void p.cleanupApplianceCommandFamily('charge','Power Up evidence expired or import budget lost',o.id)
  .catch(()=>p.log.warn('GivHome Power Up stop unconfirmed, retrying via ownership recovery'))
  .finally(()=>{p.freePauseRequest=null;p.powerStopPending=false});
}
async function reconcile(p,now,cheap){
 const t=+now, policy=decision(p,t,cheap);
 const f=policy.free;
 const report=f||policy.direct;
 if(report||p.lastPowerUpDecision){
  const f=report;
  const key=f?[f.reason,f.end,f.aioW,f.venusW].join('/'):null;
  if(key!==p.lastPowerUpDecision)p.log.warn('GivHome Power Up decision: %s',JSON.stringify(f||{reason:'ended'}));
  p.lastPowerUpDecision=key;
 }
 const charge=p.currentControlOwner('charge'),pause=p.currentControlOwner('pause');
 const startFree=f?.aioW>0;
 const protect=policy.protect&&!startFree;
 if(charge?.source===FREE){
  if(p.powerStopPending)return true;
  if(startFree&&charge.endAtMs===f.end)return true;
  await p.cleanupApplianceCommandFamily('charge','Power Up ended or budget lost',charge.id);
 }
 if(pause?.source===PAUSE){
  if(protect&&pause.endAtMs>t)return true;
  await p.cleanupApplianceCommandFamily('pause','Wallbox handover',pause.id);
 }
 if(!f&&!protect&&policy.allowed)return false;
 if(policy.night)return false;
 if(charge?.source===IOG){
  await p.cleanupApplianceCommandFamily('charge','Changing battery authority',charge.id);
 }
 if(!f&&!protect)return !policy.allowed&&cheap.smartActive;
 if(p.currentControlOwner('charge')||p.currentControlOwner('pause')||p.currentControlOwner('export')||
    p.manualPauseIntent||p.emergencyHeld()||p.emergencyInFlight||p.controlStorageFault||
    p.config.marstekAutomationHold||!p.applianceControl.masterGateSatisfied)return true;
 if(startFree){
  const end=new Date(f.end);
  const valid=()=>{
    const grant=nowDecision(p).free;
    return !p.currentControlOwner('export')&&!p.currentControlOwner('pause')&&
      grant?.end===f.end&&grant.reason==='ready'&&grant.aioW===f.aioW&&Date.now()<grant.validUntil;
   };
  await p.withManualChargeTransportGate('Power Up charging',async()=>{
   if(p.currentControlOwner('charge')||!valid())return;
   const start=new Date();
   await p.startTimedChargeCommand({displayName:FREE,minutes:Math.ceil((end-start)/60000)},
     {automatic:true,directFree:!!f.standalone,freeLimit:f.standalone?0:f.aioW===4600?70:f.aioW===3600?55:0,label:FREE,startDate:start,endDate:end,targetSoc:100,powerPercent:100,chargeAuthority:valid});
  });
 }else if(protect){
  const end=new Date((Math.floor(t/HALF)+1)*HALF);
  await p.withManualChargeTransportGate('Wallbox discharge protection',async()=>{
   if(p.currentControlOwner('charge')||p.currentControlOwner('pause')||p.currentControlOwner('export')||!nowDecision(p).protect||Date.now()>=+end)return;
   await p.startIogPauseProtectionCommand({mode:'pauseDischarge',label:PAUSE,endDate:end});
  });
 }
 return true;
}
module.exports={pairedReady,IOG,FREE,PAUSE,decision,nowDecision,reconcile,cancelIfUnsafe};
