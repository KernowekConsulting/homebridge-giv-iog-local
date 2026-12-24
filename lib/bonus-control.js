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
function freeWindow(p,t){
 if(p.config.powerUpBatteryControl!==true||!enabled(p)||!p.config.marstekIntegrationEnabled||
    !p.config.marstekControlEnabled||p.config.marstekSitePreviewEnabled!==true||p.marstek?.venusTransport!=='local-api'||
    p.applianceControl.maxBatteryChargePowerKw!==6)return null;
 const s=p.powerUpFeed?.snapshot();
 const rows=s?.events?.filter(e=>e.start<=t&&t<e.end);
 if(!rows?.some(e=>e.up))return null;
 const e=rows.find(x=>x.up);
 const held={end:e.end,limit:15900,venusW:0,aioW:0,reason:'held'};
 const d=p.powerPair,session=p.marstek.controlSession;
 if(rows.length!==1||e.end%60000||e.end-e.start>HALF*6||
    new Date(e.end).getDate()!==new Date(t).getDate()||
    p.occurrenceStopped(FREE,new Date(t),new Date(e.end))||
    p.occurrenceStopped(IOG,new Date(t),new Date(e.end))||
    p.health?.state!=='online'||p.controlStorageFault||!p.applianceControl.masterGateSatisfied||
    p.emergencyHeld()||p.emergencyInFlight||p.config.marstekAutomationHold||
    p.currentControlOwner('export')||p.marstek.gatewayFeed?.identityFault||
    p.marstek.gatewayFeed?.knownCount!==1||session?.qualified!==true||
    session.stopped||session.uncertain||session.externalHeld||!d)return held;
 let meter;
 try{meter=p.marstek.gatewayFeed.importMeter()}catch{return held}
 if(meter?.source!=='gateway'||!Number.isSafeInteger(meter.observedAtMs)||!Number.isFinite(meter.gridExportW)||meter.observedAtMs<d.meterAtMs||
    meter.observedAtMs>t||t-meter.observedAtMs>=6000)return held;
 const site=p.config.marstekSiteImportLimitW??0;
 const limit=Math.min(15900,site||15900);
 // Keep a coherent pair for one eight-second Venus cycle plus two
 // Gateway ticks only while running. The independent meter must stay live.
 const owner=p.currentControlOwner('charge');
 const continuing=owner?.source===FREE&&owner.phase==='active'&&owner.endAtMs===e.end;
 const margin=Math.max(200,p.config.marstekSiteMarginW??200);
 const plan=project(s,t,d,{site,margin,continuing,aio:6000,venus:session.device.maxChargeW});
 if(plan.reason!=='joined'||!Number.isFinite(plan.validUntil))return {...held,reason:plan.reason};
 // Hold room for a single 7.4 kW charger to wake up. Only credit
 // corroborated draw already included in the paired CT baseline.
 const w=p.wallboxMonitor?.decision?.();
 const credit=w?.earned&&w.guardUntil>t?Math.min(w.evW||0,7400,plan.base):0;
 const reserve=7400-credit;
 const spare=Math.floor(limit-margin-plan.base-reserve);
 // Between pairs the latest meter vetoes a charge. Never subtract old
 // battery readings from a new site reading or increase on a stale pair.
 if(-meter.gridExportW>limit-margin)return {...held,reason:'meter-limit'};
 const fresh=t-Math.min(d.venusAtMs,d.meterAtMs,d.aioAcAtMs)<6000;
 const venusW=Math.max(0,Math.min(spare-6000,plan.venusW,fresh?Infinity:-session.command));
 const previous=Math.max(0,-session.command,-d.venusAcW);
 const canArm=spare>=6000&&previous<=spare-6000;
 return {...held,limit,venusW:canArm?venusW:0,aioW:canArm?6000:0,
   reason:canArm?'ready':'headroom',validUntil:plan.validUntil};
}
function decision(p,t,cheap){
 const q=p.octopusState.qualification;
 const enabledHere=enabled(p);
 const night=cheap.fallbackActive&&p.applianceControl.features.cheapOvernightCharging;
 const wall=enabledHere&&p.config.wallboxBatteryControl===true;
 const free=!night&&freeWindow(p,t);
 const grant=p.wallboxMonitor?.decision?.();
 const half=Math.floor(t/HALF)*HALF;
 const allowed=!wall||(!p.occurrenceStopped(PAUSE,new Date(t),new Date(half+HALF))&&grant?.earned===true&&grant.start===half&&t<grant.until&&q?.active&&q.record?.startMs===half);
 const pending=wall&&(grant?.guardUntil>t||require('./iog-pending').pendingEv(p.octopusState,t));
 return {free,allowed,night,wall,pending,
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
 if(f?.aioW===6000&&o.endAtMs===f.end)return;
 p.powerStopPending=true;
 void p.cleanupApplianceCommandFamily('charge','Power Up evidence expired or import budget lost',o.id)
  .catch(()=>p.log.warn('GivHome Power Up stop unconfirmed, retrying via ownership recovery'))
  .finally(()=>{p.powerStopPending=false});
}
async function reconcile(p,now,cheap){
 const t=+now, policy=decision(p,t,cheap);
 const f=policy.free;
 if(f||p.lastPowerUpDecision){
  const key=f?[f.reason,f.end,f.aioW,f.venusW].join('/'):null;
  if(key!==p.lastPowerUpDecision)p.log.warn('GivHome Power Up decision: %s',JSON.stringify(f||{reason:'ended'}));
  p.lastPowerUpDecision=key;
 }
 const charge=p.currentControlOwner('charge'),pause=p.currentControlOwner('pause');
 const startFree=f?.aioW===6000;
 const protect=policy.protect&&!startFree;
 if(charge?.source===FREE){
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
  const valid=()=>!p.currentControlOwner('export')&&!p.currentControlOwner('pause')&&
    nowDecision(p).free?.end===f.end&&nowDecision(p).free?.aioW===6000;
  await p.withManualChargeTransportGate('Power Up charging',async()=>{
   if(p.currentControlOwner('charge')||!valid())return;
   const start=new Date();
   await p.startTimedChargeCommand({displayName:FREE,minutes:Math.ceil((end-start)/60000)},
     {automatic:true,label:FREE,startDate:start,endDate:end,targetSoc:100,powerPercent:100,chargeAuthority:valid});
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
module.exports={IOG,FREE,PAUSE,decision,nowDecision,reconcile,cancelIfUnsafe};
