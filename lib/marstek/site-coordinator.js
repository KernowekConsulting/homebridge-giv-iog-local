'use strict';
const fs=require('node:fs');
const {GatewayMeterController}=require('./meter-controller');
const {observeFallback}=require('./eco-aio-evidence');
class SiteCoordinator {
 constructor({commandLeaseMs=5000,aioCapacityKwh=13.5,venusCapacityKwh=5.12,aioReserve=20,venusReserve=20,importLimitW=0,exportLimitW=6000,marginW=200,venusOutputW=800,venusInputW=2500,aioPowerW=6000,aioChargeW=aioPowerW,aioDischargeW=aioPowerW,higherDischargeLimitConfirmed=false}={}) {
  Object.assign(this,{commandLeaseMs,aioCapacityKwh,venusCapacityKwh,aioReserve,venusReserve,importLimitW,exportLimitW,marginW,venusOutputW,venusInputW,aioPowerW,aioChargeW,aioDischargeW});
  if(![5000,8000].includes(commandLeaseMs))throw Error('Unqualified command lease');
  for(const key of ['aioCapacityKwh','venusCapacityKwh','aioPowerW','aioChargeW','aioDischargeW'])if(!Number.isFinite(this[key])||this[key]<=0)throw Error('Invalid '+key);
  for(const key of ['aioReserve','venusReserve'])if(!Number.isFinite(this[key])||this[key]<0||this[key]>=100)throw Error('Invalid '+key);
  if(!Number.isFinite(importLimitW)||importLimitW<0||!Number.isFinite(exportLimitW)||exportLimitW<=marginW||marginW<0||!Number.isFinite(marginW)||!Number.isFinite(venusOutputW)||venusOutputW<0||venusOutputW>2500||(venusOutputW>800&&!higherDischargeLimitConfirmed)||!Number.isFinite(venusInputW)||venusInputW<0||venusInputW>2500)throw Error('Unqualified site limits');
  this.ecoFloors=require('./eco-allocation').ecoFloors(aioReserve,venusReserve);
  this.eco=new GatewayMeterController({mode:'house-support',maxChargeW:venusInputW,maxDischargeW:venusOutputW,reserveSoc:this.ecoFloors.venus,higherDischargeLimitConfirmed,exportLimitW,exportMarginW:marginW,maxAgeMs:6000,maxSkewMs:2500,leaseMs:commandLeaseMs+2000});
 }
 step(sample){
  this.ecoUsed=false;
  try{return this.plan(sample);}finally{if(!this.ecoUsed){this.previousVenus=null;this.eco.last=null;this.lastFallbackPair=null;}}
 }
 plan({gateway:g,venus:v,nowMs,intent,context={}}) {
  if(context.wallboxHold&&!context.free&&!intent)return {reason:'wallbox-protection',shadowOnly:true,aioW:0,venusW:0,combinedSoc:null,leaseUntilMs:nowMs};
  if(context.priorityControlEnabled){const p=require('./priority-policy').priorityPlan({gateway:g,venus:v,nowMs,context,intent},this);if(p)return p;}
  const stop=reason=>({shadowOnly:true,reason,aioW:0,venusW:0,combinedSoc:null,reachable:false,leaseUntilMs:nowMs});
  if(!g||!v||!Number.isFinite(nowMs)||![g.observedAtMs,v.observedAtMs].every(t=>Number.isFinite(t)&&t<=nowMs&&nowMs-t<=(context.localApiTimed?30000:6000))||Math.abs(g.observedAtMs-v.observedAtMs)>(context.localApiTimed?30000:2500)||!v.acDirectionQualified)return stop('telemetry-unavailable');
  if (!intent && context.ecoEnabled && context.iogEnabled && context.iogEvPending &&
      !context.iogActive && !context.exportActive && !(context.overnightEnabled && context.nightActive) &&
      !context.emergencyStop && !context.automationHold && !context.externalOwner &&
      require('./priority-policy').iogCurrent(context,nowMs)) return stop('iog-ev-pending');
  if(g.aioOfflineConfirmed===true&&g.onlineCount===0&&g.siteMeterSource==='gateway'){
   if(intent||!context.localApiTimed||!context.ecoEnabled||context.exportActive||context.emergencyStop||context.automationHold||context.externalOwner||require('./priority-policy').scheduledWindow(context,nowMs)||context.iogEnabled&&!require('./priority-policy').iogCurrent(context,nowMs))return stop('aio-offline');
   if(nowMs-g.observedAtMs>=6000||nowMs-v.observedAtMs>=12000||Math.abs(g.observedAtMs-v.observedAtMs)>8000||v.identityQualified!==true||v.deviceMode!=='Passive'||!Number.isFinite(v.socPercent)||v.socPercent<=this.ecoFloors.venus||v.socPercent>100||!Number.isFinite(v.acDischargeW)||Math.abs(v.acDischargeW)>2500||!Number.isFinite(g.gridExportW)||Math.abs(g.gridExportW)>30000)return stop('aio-offline-evidence-unavailable');
   const availableKwh=this.venusCapacityKwh*(v.socPercent-this.ecoFloors.venus)/100;
   const target=Math.max(0,v.acDischargeW-g.gridExportW-50);
   const venusW=Math.min(this.venusOutputW,target,availableKwh*3600000*.94/120);
   return {...stop('eco-venus-only'),controlKind:'eco',evidenceKind:'aio-offline-eco',venusW,availableKwh,reachable:true,leaseUntilMs:nowMs+this.commandLeaseMs};
  }
  if(!Array.isArray(g.units)||g.units.length<1||g.units.length>3||g.onlineCount!==g.units.length||!g.units.every(u=>Number.isFinite(u.socPercent)&&u.socPercent>=0&&u.socPercent<=100)||!Number.isFinite(v.socPercent)||v.socPercent<0||v.socPercent>100||![g.gridExportW,g.aioDischargeW,v.acDischargeW].every(Number.isFinite))return stop('membership-or-readings-invalid');
  const aCap=this.aioCapacityKwh*g.units.length,total=aCap+this.venusCapacityKwh;
  const aSoc=g.units.reduce((sum,u)=>sum+u.socPercent,0)/g.units.length;
  const combinedSoc=(aSoc*aCap+v.socPercent*this.venusCapacityKwh)/total;
  const result={...stop('idle'),combinedSoc,availableKwh:g.units.reduce((sum,u)=>sum+this.aioCapacityKwh*Math.max(0,u.socPercent-this.aioReserve)/100,0)+this.venusCapacityKwh*Math.max(0,v.socPercent-this.venusReserve)/100,leaseUntilMs:nowMs+this.commandLeaseMs};
  if(context.emergencyStop||context.automationHold)return {...result,reason:'held'};
  if(context.priorityControlEnabled&&context.iogEnabled&&!require('./priority-policy').iogCurrent(context,nowMs))return {...result,reason:'iog-stale'};
  if(context.externalOwner)return {...result,reason:'external-control-owner'};
  let mode=intent?.mode,target=intent?.target;
  if(intent && (!Number.isFinite(intent.deadlineMs)||intent.deadlineMs<=nowMs))return {...result,reason:'intent-expired'};
  if(!intent&&context.overnightEnabled&&context.nightActive){mode='charge';target=context.nightTargetSoc;}
  if(!intent&&!mode&&context.iogEnabled&&context.iogActive){if(!context.iogFresh||!Number.isFinite(context.iogFetchedAtMs)||nowMs-context.iogFetchedAtMs>(Number.isFinite(context.iogFreshForMs)&&context.iogFreshForMs>0?context.iogFreshForMs:120000)||context.iogFetchedAtMs>nowMs)return {...result,reason:'iog-stale'};if(context.iogMode==='charge'){mode='charge';target=context.iogTargetSoc;}else return {...result,reason:'iog-pause'};}
  if(context.nightSuppressed&&context.nightActive||context.iogSuppressed&&context.iogActive)return {...result,reason:'occurrence-cancelled'};
  if(!mode&&context.exportActive){mode='assist';target=0;}
  if(!mode){
   if(!context.ecoEnabled)return result;
   // An unknown IOG schedule must not let house support drain into an EV.
   if(context.iogEnabled&&(!context.iogFresh||!Number.isFinite(context.iogFetchedAtMs)||context.iogFetchedAtMs>nowMs||nowMs-context.iogFetchedAtMs>(context.iogFreshForMs??120000)))return {...result,reason:'iog-stale'};
   const observedExport = this.observedExportSupport(g, v, context, nowMs, result);
   if (observedExport) return observedExport;
   this.ecoUsed=true;
   // API observations are paced; retain original timestamps and bounded leases.
   Object.assign(this.eco.config,context.localApiTimed?{maxAgeMs:30000,maxSkewMs:30000,leaseMs:40000}:{maxAgeMs:6000,maxSkewMs:2500,leaseMs:this.commandLeaseMs+2000});
   const prior=this.previousVenus;
   this.previousVenus=context.localApiTimed&&v.deviceMode==='Passive'&&v.identityQualified===true&&
     v.acDirectionQualified===true&&Number.isFinite(v.acDischargeW)&&v.acDischargeW>=0&&v.acDischargeW<=this.venusOutputW
       ? {at:v.observedAtMs,watts:v.acDischargeW} : null;
   const holidayFirst=context.holidayFirst===true&&require('../holiday-venus').fresh(g,v,nowMs);
   let allocation=context.localApiTimed?require('./eco-allocation').ecoAllocation({gateway:g,venus:v,prior,nowMs,aioCapacityKwh:this.aioCapacityKwh,venusCapacityKwh:this.venusCapacityKwh,aioReserve:this.aioReserve,venusReserve:this.venusReserve,maxDischargeW:this.venusOutputW,holidayFirst}):null;
   // Clamp surplus on a fresh Gateway meter plus qualified Passive Venus.
   // Keep stale or skewed frames on the existing policy.
   const meterAt=g.meterObservedAtMs,venusAt=v.observedAtMs;
   const spillLimitW=allocation&&(g.siteMeterSource==='gateway'||(g.siteMeterSource===undefined&&g.aioPowerSource==='IR1702'))&&
     v.identityQualified===true&&
     v.deviceMode==='Passive'&&v.acDischargeW>0&&g.gridExportW>this.eco.config.deadbandW&&
     Number.isFinite(meterAt)&&meterAt<=nowMs&&nowMs-meterAt<6000&&
     nowMs-venusAt<8000&&Math.abs(meterAt-venusAt)<=2500
       ? Math.max(0,v.acDischargeW-g.gridExportW-allocation.importMarginW) : undefined;
   // Faster catch-up requires three recent AC readings that agree on the load.
   const aioAt=g.topologyObservedAtMs, times=[meterAt,aioAt,venusAt];
   const meterDemandW=g.householdLoadW-g.solarW;
   const catchUpUntilMs=allocation?.catchingUp&&g.siteMeterSource==='gateway'&&v.identityQualified===true&&
     v.deviceMode==='Passive'&&v.acDischargeW>=0&&g.aioDischargeW>0&&g.gridExportW<=0&&
     times.every(t=>Number.isFinite(t)&&t<=nowMs&&nowMs-t<6000)&&Math.max(...times)-Math.min(...times)<=2500&&
     Number.isFinite(meterDemandW)&&Math.abs(allocation.demandW-meterDemandW)<=200
       ? Math.min(...times)+6000 : undefined;
   const previousMeterAt=this.lastFallbackPair?.meterAt;
   const fallback=observeFallback(this.lastFallbackPair,g,v,nowMs,allocation);
   this.lastFallbackPair=fallback.pair;
   // One bracketed reading can preserve measured support. Require two
   // independent direct readings within the existing 12 s freshness window
   // before using residual credit to request additional power.
   if(allocation?.residualCreditW>0&&!(nowMs<fallback.increaseUntilMs&&
      nowMs-previousMeterAt<12000)){
     const base=Math.max(0,meterDemandW-allocation.importMarginW);
     const hold=Math.max(base,allocation.residualCreditW);
     allocation={...allocation,targetW:Math.min(allocation.targetW,hold)};
   }
   const ecoLimit=allocation?.directFloorLimitW??spillLimitW??fallback.spillLimitW;
   const targetW=catchUpUntilMs===undefined?allocation?.targetW:Math.min(allocation.targetW,Math.max(0,meterDemandW-allocation.importMarginW));
   const request=this.eco.step({gateway:{...g,observedAtMs:require('./observation-clock').meterProgressAt(g,context,nowMs)},venus:v,nowMs,...(allocation?{dischargeTargetW:targetW,importMarginW:allocation.importMarginW,spillLimitW:allocation.residualCreditW>0?Math.min(targetW,fallback.spillLimitW??Infinity):ecoLimit,catchUp:catchUpUntilMs!==undefined}:{})});
   return {...result,controlKind:'eco',...(allocation?{ecoAllocation:allocation,ecoSpillLimitW:ecoLimit,ecoCatchUpUntilMs:catchUpUntilMs,ecoFallbackIncreaseUntilMs:fallback.increaseUntilMs}:{}),venusW:request.powerW,reason:request.kind==='stop'?request.reason:'eco-house-support',reachable:request.kind!=='stop',leaseUntilMs:Math.min(context.localApiTimed?nowMs+30000:result.leaseUntilMs,request.leaseUntilMs)};
  }
  if(!Number.isInteger(target)||target<0||target>100)return {...result,reason:'invalid-target'};
  result.controlKind=mode==='charge'||mode==='export'?'percentage':mode==='assist'?'assistance':'eco';
  if(intent){result.leaseUntilMs=Math.min(context.localApiTimed?nowMs+120000:result.leaseUntilMs,intent.deadlineMs);result.targetSoc=intent.target;result.actionEndAtMs=intent.deadlineMs;result.totalCapacityKwh=total;}
  if(mode==='charge') {
   if(intent?.tileKind?g.units.every(u=>u.socPercent>=target)&&v.socPercent>=target:combinedSoc>=target)return {...result,reason:'target-reached',complete:true,reachable:true};
   // Remove existing battery contributions before sharing a whole-site allowance.
   const otherImport=-g.gridExportW+(context.cooperativeCharge?0:g.aioDischargeW)+v.acDischargeW;
   let budget=this.importLimitW>0?Math.max(0,this.importLimitW-this.marginW-otherImport):(context.cooperativeCharge?this.venusInputW:this.aioChargeW+this.venusInputW);
   const aNeed=g.units.reduce((sum,u)=>sum+this.aioCapacityKwh*Math.max(0,target-u.socPercent)/100,0),vNeed=this.venusCapacityKwh*Math.max(0,target-v.socPercent)/100;
   let a=Math.min(this.aioChargeW,!context.cooperativeCharge&&aNeed>0?budget*aNeed/(aNeed+vNeed):0),b=Math.min(this.venusInputW,vNeed>0?budget-a:0);a=Math.min(this.aioChargeW,!context.cooperativeCharge&&aNeed>0?budget-b:0);
   if(g.aioDischargeW>50)b=0;
   const needed=Math.max(0,(target-combinedSoc)*total/100),power=a+b;
   return {...result,reason:power?'charge-budgeted':'no-import-headroom',aioW:a?-Math.round(a):0,venusW:b?-Math.round(b):0,remainingKwh:needed,estimatedHours:power?needed/(power/1000*.92):null,reachable:power>0};
  }
  if(mode!=='export'&&mode!=='assist')return {...result,reason:'invalid-mode'};
  if(mode==='export'&&combinedSoc<=target)return {...result,reason:'target-reached',complete:true,reachable:true};
  const otherExport=g.gridExportW-g.aioDischargeW-v.acDischargeW;
  let budget=Math.max(0,this.exportLimitW-this.marginW-otherExport);
  let a=mode==='assist'?Math.max(0,g.aioDischargeW):Math.min(this.aioDischargeW,budget);
  const aioFloor=intent?.tileKind?Math.max(this.aioReserve,intent.aioFloor??0):this.aioReserve;
  if(intent?.tileKind&&Number.isFinite(intent.aioLimitW))a=Math.min(a,intent.aioLimitW);
  if(g.units.some(u=>u.socPercent<=aioFloor))a=mode==='assist'?Math.max(0,g.aioDischargeW):0;
  // Retain energy for command/measurement lag rather than requesting full power down to reserve.
  if(mode==='export')a=Math.min(a,Math.min(...g.units.map(u=>this.aioCapacityKwh*Math.max(0,u.socPercent-aioFloor)/100))*3600000*.94/15);
  let b=Math.min(this.venusOutputW,Math.max(0,budget-a),this.venusCapacityKwh*Math.max(0,v.socPercent-this.venusReserve)/100*3600000*.94/15);
  if(v.socPercent<=this.venusReserve||g.aioDischargeW < -50)b=0;
  if(mode==='assist'&&context.exportSource==='Holiday Mode'){
   // The regular assist budget alone can include spare grid headroom.
   // Holiday support only covers measured demand, even if the AIO derates.
   const floor=this.ecoFloors.venus;
   b=require('../holiday-venus').fresh(g,v,nowMs)&&v.socPercent>floor&&a>0
     ?Math.min(b,1980,Math.max(0,Math.min(-otherExport,g.householdLoadW-g.solarW)),
       this.venusCapacityKwh*(v.socPercent-floor)/100*3600000*.94/120):0;
  }
  if(intent?.tileKind){
   const meterAt=require('./observation-clock').meterProgressAt(g,context,nowMs);
   if(!Number.isFinite(meterAt)||meterAt>nowMs||nowMs-meterAt>=6000)return {...result,reason:'telemetry-unavailable'};
   if(a<=0)return {...result,reason:'reserve-or-headroom'};
   const netHouseDemand=Number.isFinite(g.householdLoadW)&&Number.isFinite(g.solarW)
    ? Math.max(0,Math.min(g.householdLoadW-g.solarW,-otherExport)):0;
   b=Math.min(b,netHouseDemand);
  }
  return {...result,reason:mode==='assist'?'peak-export-assistance':(a+b?'export-budgeted':'reserve-or-headroom'),aioW:mode==='assist'?0:Math.round(a),venusW:Math.round(b),reachable:mode==='assist'||a+b>0,observedAioW:mode==='assist'?a:undefined};
 }

 // Support a high-rate export started outside GivHome without taking ownership of the AIO.
 observedExportSupport(gateway, venus, context, nowMs, result) {
  if (!context.observeUnownedExport || !context.localApiTimed || gateway.siteMeterSource === 'aio' ||
      gateway.identityFault || gateway.onlineCount !== 1 || gateway.aioPowerSource !== 'IR1702' ||
      venus.identityQualified !== true || venus.deviceMode !== 'Passive' ||
      gateway.gridExportW < 1000 || gateway.aioDischargeW < this.aioDischargeW * 0.9) return null;

  const meterAt = gateway.meterObservedAtMs;
  const aioAt = gateway.topologyObservedAtMs;
  const venusAt = venus.observedAtMs;
  const readings = [meterAt, aioAt, venusAt];
  if (!readings.every(at => Number.isFinite(at) && at <= nowMs) ||
      nowMs - meterAt >= 6000 || Math.max(...readings) - Math.min(...readings) > 8000) return null;
  if (![gateway.householdLoadW, gateway.solarW].every(w => Number.isFinite(w) && w >= 0)) return null;

  const netDemandW = Math.min(gateway.householdLoadW - gateway.solarW,
    gateway.aioDischargeW + venus.acDischargeW - gateway.gridExportW);
  const projectedExportWithoutVenusW = gateway.gridExportW - venus.acDischargeW +
    Math.max(0, this.aioDischargeW - gateway.aioDischargeW);
  const remainingKwh = this.venusCapacityKwh * Math.max(0, venus.socPercent - this.venusReserve) / 100;
  const venusW = Math.floor(Math.max(0, Math.min(this.venusOutputW, netDemandW - 50,
    this.exportLimitW - projectedExportWithoutVenusW,
    remainingKwh * 3600000 * 0.94 / 30)));
  return {
   ...result, aioW: 0, venusW, observedAioW: gateway.aioDischargeW,
   reason: 'observed-export-house-support', controlKind: 'assistance',
   evidenceKind: 'observed-export', availableKwh: remainingKwh, reachable: true,
   leaseUntilMs: Math.min(...readings) + 30000
  };
 }

}
class TargetState {
 constructor(file){this.file=file;this.targets={charge:100,export:20};this.intent=null;this.recovery='new';try{const saved=JSON.parse(fs.readFileSync(file));if(saved.schema!==1||!['charge','export'].every(k=>Number.isInteger(saved.targets[k])&&saved.targets[k]>=0&&saved.targets[k]<=100))throw Error('Invalid target state');this.targets=saved.targets;this.recovery=saved.intent?'interrupted-action-held':'preferences-restored';if(saved.intent)this.save();}catch(e){if(e.code!=='ENOENT')throw e;}}
 save(){const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify({schema:1,targets:this.targets,intent:this.intent}),{mode:0o600});fs.renameSync(tmp,this.file);}
 set(mode,target,{preserveIntent=false}={}){if(!['charge','export'].includes(mode)||!Number.isInteger(target)||target<0||target>100)throw Error('Invalid target');this.targets[mode]=target;if(!preserveIntent)this.intent=null;this.save();}
 start(mode,now){if(!['charge','export'].includes(mode))throw Error('Invalid action');this.intent={mode,target:this.targets[mode],deadlineMs:now+6*3600000};this.save();}
 startTimed(tile,now,{target,aioFloor,aioLimitW}){
  if(!['charge','export'].includes(tile.family)||!tile.kind||!Number.isFinite(tile.minutes)||tile.minutes<=0||
   !Number.isInteger(target)||target<0||target>100)throw Error('Invalid timed site action');
  const previous=this.intent;
  this.intent={mode:tile.family,target,deadlineMs:now+tile.minutes*60000,tileKind:tile.kind,aioFloor,aioLimitW};
  try{this.save();}catch(error){this.intent=previous;throw error;}
 }
 cancel(){if(this.intent===null)return;this.intent=null;this.save();}
}
module.exports={SiteCoordinator,TargetState};
