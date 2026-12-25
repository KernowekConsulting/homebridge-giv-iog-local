'use strict';
// Scheduled charging uses battery evidence, never an invented whole-site meter.
const fresh=(x,now,age)=>x&&Number.isFinite(x.observedAtMs)&&x.observedAtMs<=now&&now-x.observedAtMs<age;
function iogCurrent(c,now){return c.iogFresh&&Number.isFinite(c.iogFetchedAtMs)&&c.iogFetchedAtMs<=now&&now-c.iogFetchedAtMs<(c.iogFreshForMs??120000);}
function scheduledWindow(c,now){
 if(c.free){
  const f=c.free;
  return {source:'free',target:100,end:f.end-30000,suppressed:false,charge:true,
    valid:f.ready&&(f.aioW===6000||f.aioW===4600||f.aioW===3600)&&now<f.validUntil&&now<f.end-30000};
 }
 if(c.iogEnabled&&c.iogActive&&!(c.iogGraceActive&&c.overnightEnabled&&c.nightActive))return {source:'iog',target:c.iogTargetSoc,end:c.iogEndAtMs,suppressed:c.iogSuppressed,charge:c.iogMode==='charge',valid:iogCurrent(c,now)};
 if(c.overnightEnabled&&c.nightActive)return {source:'overnight',target:c.nightTargetSoc,end:c.nightEndAtMs,suppressed:c.nightSuppressed,charge:true,valid:true};
 return null;
}
function batteryEvidence({gateway:g,context:c={},nowMs:now}){
 if(g?.aioOfflineConfirmed===true)return null;
 if(fresh(g,now,6000)&&Array.isArray(g.units)&&g.units.length>=1&&g.units.length<=3&&g.onlineCount===g.units.length&&g.units.every(u=>Number.isFinite(u.socPercent)&&u.socPercent>=0&&u.socPercent<=100)&&Number.isFinite(g.aioDischargeW))return {observedAtMs:g.observedAtMs,socPercent:g.units.reduce((s,u)=>s+u.socPercent,0)/g.units.length,acDischargeW:g.aioDischargeW,count:g.units.length,source:'gateway'};
 const a=c.aioEvidence;
 if(fresh(a,now,30000)&&a.identityVerified===true&&a.singleAio===true&&Number.isFinite(a.socPercent)&&a.socPercent>=0&&a.socPercent<=100&&Number.isFinite(a.acDischargeW))return {...a,count:1,source:'aio'};
 return null;
}
// Reuse original timestamps from the independently acquired Gateway meter.
function scheduledImportHeadroom({gateway:g,venus:v,context:c,nowMs},limitW,marginW){
 if(c.siteImportMeterFault||g?.identityFault)return 0;
 const reading=c.siteImportMeter;
 const snapshot={observedAtMs:g?.meterObservedAtMs,gridExportW:g?.gridExportW,source:g?.siteMeterSource??'gateway'};
 const usable=m=>fresh(m,nowMs,m?.source==='aio'?10000:6000)&&Number.isFinite(m.gridExportW)&&Math.abs(m.gridExportW)<=30000;
 const meter=usable(reading)?reading:usable(snapshot)?snapshot:null;
 if(!meter)return 0;
 const simultaneous=Number.isFinite(v?.observedAtMs)&&Math.abs(v.observedAtMs-meter.observedAtMs)<=2500;
 const existing=simultaneous&&Number.isFinite(v.acDischargeW)?Math.max(0,-v.acDischargeW):0;
 return Math.max(0,limitW-marginW+meter.gridExportW+existing);
}
function scheduledEvidence(plan,{gateway,venus,context={},nowMs}){
 const w=scheduledWindow(context,nowMs),a=batteryEvidence({gateway,context,nowMs});
 return plan.evidenceKind==='scheduled-battery'&&w?.valid&&w.charge&&!w.suppressed&&w.end>nowMs&&plan.chargeTargetSoc===w.target&&plan.leaseUntilMs<=w.end&&
  !context.emergencyStop&&!context.automationHold&&!context.externalOwner&&fresh(venus,nowMs,context.localApiTimed?30000:6000)&&venus.acDirectionQualified===true&&
  a&&a.acDischargeW<=50;
}
function priorityPlan({gateway:g,venus:v,nowMs,context:c={},intent},settings){
 const w=scheduledWindow(c,nowMs);
 if(!w)return null;
 const zero=reason=>({shadowOnly:true,evidenceKind:'scheduled-battery',reason,aioW:0,venusW:0,combinedSoc:null,reachable:false,leaseUntilMs:nowMs,chargeTargetSoc:w.target});
 if(c.emergencyStop||c.automationHold||c.externalOwner)return zero('held');
 if(w.source==='free'&&(!c.localApiTimed||intent||!w.valid))return zero('power-up-held');
 if(!w.valid)return zero('iog-stale');
 if(w.suppressed)return zero('occurrence-cancelled');
 if(!w.charge)return zero('iog-pause');
 // An explicit manual charge may keep its existing combined-target semantics.
 // EV protection always overrides a manual export.
 if(intent?.mode==='charge'&&w.source!=='iog')return null;
 const plan={...zero('scheduled-charge'),chargeSource:w.source,leaseUntilMs:Math.min(w.end,nowMs+(c.localApiTimed?120000:(settings.commandLeaseMs??5000)))};
 if(!Number.isInteger(w.target)||w.target<10||w.target>100||!Number.isFinite(w.end)||w.end<=nowMs)return zero('invalid-charge-window-or-target');
 if(!fresh(v,nowMs,c.localApiTimed?30000:6000)||!Number.isFinite(v.socPercent)||v.socPercent<0||v.socPercent>100||!v.acDirectionQualified)return zero('venus-unavailable');
 if(!scheduledEvidence(plan,{gateway:g,venus:v,context:c,nowMs}))return zero('await-aio-evidence');
 const a=batteryEvidence({gateway:g,context:c,nowMs}),ac=settings.aioCapacityKwh*a.count,vc=settings.venusCapacityKwh;
 plan.aioObservedAtMs=a.observedAtMs;plan.batteryEvidenceSource=a.source;
 plan.combinedSoc=(a.socPercent*ac+v.socPercent*vc)/(ac+vc);
 plan.availableKwh=ac*Math.max(0,a.socPercent-settings.aioReserve)/100+vc*Math.max(0,v.socPercent-settings.venusReserve)/100;
 if(v.socPercent>=w.target)return {...plan,reason:'venus-target-protected',reachable:true};
 const limitW=w.source==='free'?c.free.limit:c.localApiTimed?settings.importLimitW:0;
 const marginW=settings.marginW;
 const headroomW=limitW>0?scheduledImportHeadroom({gateway:g,venus:v,context:c,nowMs},limitW,marginW):Infinity;
 if(headroomW<50)return {...plan,reason:'scheduled-import-unavailable-or-limited'};
 if(limitW>0)Object.assign(plan,{scheduledImportLimitW:limitW,scheduledImportMarginW:marginW});
 const bounded=power=>Math.floor(Math.min(power,headroomW,w.source==='free'?c.free.venusW:Infinity));
 if(w.source==='free'&&bounded(settings.venusInputW)<50)return zero('power-up-budget');
 const care=c.overnightBatteryCare;
 if(w.source!=='overnight'||!care||!c.localApiTimed)return {...plan,venusW:-bounded(settings.venusInputW),reachable:true};
 const previous=settings.overnightVenusRate;
 const sameWindow=previous?.end===w.end&&previous.mode===care.mode;
 const sameTarget=sameWindow&&previous.target===w.target;
 const distinctReading=!sameWindow||v.observedAtMs>previous.observedAtMs;
 const catchUp=w.end-nowMs<care.minimumMinutes*60000;
 if(distinctReading&&(!sameTarget||nowMs-previous.plannedAt>=(catchUp?60000:300000))){
  const deliveredW=-v.acDischargeW;
  const deliveryFraction=catchUp&&sameTarget&&deliveredW>=100&&deliveredW<previous.powerW*0.8
   ? deliveredW/previous.powerW : 1;
  const rate=require('../overnight-charge-rate').deadlineChargeRate({soc:v.socPercent,target:w.target,
   capacityKwh:vc,nowMs,endAtMs:w.end,maxW:settings.venusInputW,mode:care.mode,stepW:100,catchUp,deliveryFraction});
  if(rate)settings.overnightVenusRate={...rate,
   powerW:catchUp&&sameTarget?Math.max(previous.powerW,rate.powerW):rate.powerW,
   end:w.end,target:w.target,mode:care.mode,plannedAt:nowMs,observedAtMs:v.observedAtMs};
 }
 const overnightRate=settings.overnightVenusRate?.end===w.end ? settings.overnightVenusRate : null;
 return {...plan,venusW:-bounded(overnightRate?.powerW??settings.venusInputW),overnightRate,reachable:true};
}
module.exports={batteryEvidence,fresh,iogCurrent,scheduledWindow,scheduledEvidence,scheduledImportHeadroom,priorityPlan};
