'use strict';
const {fresh}=require('./iog-qualification');
// Home/Load excludes the AIO's own battery charging, but includes AC-connected
// Venus charging. Remove measured AC input, never commanded power or DC watts.
function supportingLoad({nowMs,aio,includesEv=false,devices=[],entries,localApi=false,acDischargeSign}) {
 const result={includesEv,excludesBatteryCharging:false,measuredAtMs:aio?.observedAtMs,loadW:null,rawLoadW:aio?.householdLoadW,venusChargeW:null,reason:'home-load-unavailable'};
 if(!fresh(aio?.observedAtMs,nowMs,15000)||!Number.isFinite(aio?.householdLoadW)||aio.householdLoadW<0)return result;
 let input=0;
 for(const device of devices.filter(d=>d.enabled!==false)){
  const state=entries?.get(device.id)?.monitor?.state();const m=state?.sample?.model;
  if(state?.stale||state?.failureCode||!fresh(m?.observedAtMs,nowMs,6000)||Math.abs(m.observedAtMs-aio.observedAtMs)>6000||!Number.isFinite(m.acSignedW)||Math.abs(m.acSignedW)>3000){result.reason='venus-ac-unavailable';return result;}
  let discharge;
  if(localApi&&m.binding)discharge=m.acSignedW;
  else if(acDischargeSign==='positive'||acDischargeSign==='negative')discharge=m.acSignedW*(acDischargeSign==='negative'?-1:1);
  else {result.reason='venus-ac-direction-unverified';return result;}
  input+=Math.max(0,-discharge);
 }
 return {...result,excludesBatteryCharging:true,venusChargeW:input,loadW:aio.householdLoadW-input,reason:'battery-input-removed'};
}
module.exports={supportingLoad};
