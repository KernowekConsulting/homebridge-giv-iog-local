'use strict';
const {GatewayPersistentReadOnlyClient}=require('./gateway-persistent-client');
const {fresh}=require('./priority-policy');
const signed=n=>n>32767?n-65536:n;
// Background collector: transport recovery may complete without holding Venus
// collection open. Every group retains its own original request timestamp.
class GatewayFeed{
 constructor(options,{now=Date.now,onEvidence=()=>{},metricsFile=null,canPoll=()=>true,aioEvidenceProvider=()=>null,initialTopology=null,assumeSingleAio=false,client}={}){
  Object.assign(this,{options,now,onEvidence,metricsFile,canPoll,aioEvidenceProvider});this.metrics={startedAtMs:now(),serial:options.serial,counts:{},durationTotalsMs:{},last:null};this.groups=new Map();this.running=false;
  // Site layout is slow-changing metadata, not a live power observation.
  const t=initialTopology?.topologyObservedAtMs??(initialTopology?.siteMeterSource!=='aio'?initialTopology?.observedAtMs:null);
  if(initialTopology?.serial===options.serial&&initialTopology.onlineCount===1&&initialTopology.units?.length===1&&Number.isFinite(t)&&t<=now()&&now()-t<86400000){this.knownCount=1;this.membershipSample={observedAtMs:t};}
  if(assumeSingleAio===true){this.membershipDeclared=true;this.knownCount=initialTopology?.serial===options.serial&&[0,2,3].includes(initialTopology.onlineCount)?(initialTopology.onlineCount||null):1;}
  this.client=client||new GatewayPersistentReadOnlyClient({host:options.host,port:options.port??8899,expectedSerial:options.serial,deviceAddress:17,
   givLeaseOptions:()=>({priority:20,deadline:Date.now()+6000}),enableGracefulContinuity:true,onGracefulContinuityEvent:e=>this.record({kind:'transport-recovery',...e}),onTransportEvent:e=>this.record({kind:'transport',...e})});
 }
 record(e){const key=[e.kind,e.phase??e.base??e.reason,e.result??''].join(':');if(e.result==='fail')this.metrics.recentFailures=[...(this.metrics.recentFailures||[]),{atMs:this.now(),...e}].slice(-16);this.metrics.counts[key]=(this.metrics.counts[key]??0)+1;if(Number.isFinite(e.elapsedMs))this.metrics.durationTotalsMs[key]=(this.metrics.durationTotalsMs[key]??0)+e.elapsedMs;this.metrics.last={atMs:this.now(),...e};try{this.onEvidence(e);if(this.metricsFile&&(!this.lastSaved||this.now()-this.lastSaved>=30000)){const fs=require('node:fs');fs.writeFileSync(this.metricsFile+'.tmp',JSON.stringify(this.metrics),{mode:0o600});fs.renameSync(this.metricsFile+'.tmp',this.metricsFile);this.lastSaved=this.now();}}catch{ /* Keep evidence failure separate from control. */ }}
 async read(base,count){const at=this.now();if(!this.canPoll())throw Error('AIO transport quiet window');try{const r=await this.client.readInputRegisters(base,count);
  if(r.inverterSerial!==this.options.serial||r.deviceAddress!==17||r.transparentFunction!==4||r.baseRegister!==base||r.values?.length!==count||!r.values.every(n=>Number.isInteger(n)&&n>=0&&n<=65535))throw Error('Gateway group identity/range mismatch');
  const observedAtMs=r.requestSentAtMs??at;if(!Number.isFinite(observedAtMs)||observedAtMs<at||observedAtMs>this.now())throw Error('Gateway observation timestamp invalid');
  const group={observedAtMs,values:r.values};(this.collecting||this.groups).set(base,group);if(base===1616)this.meterSample=group;if(base===1700)this.topologySample=group;if(base===1700){const c=(this.options.topologyEncoding??'owner-enum')==='owner-enum'?r.values[0]+1:r.values[0];this.knownCount=c>=1&&c<=3&&r.values[1]===c?c:null;this.membershipSample=this.knownCount?{observedAtMs}:null;}this.record({kind:'group-read',base,elapsedMs:this.now()-at,result:'ok'});
 }catch(e){if(/identity\/range/.test(e.message)){this.groups.clear();this.collecting?.clear();this.meterSample=null;this.topologySample=null;this.knownCount=null;this.membershipSample=null;this.identityFault=true;}this.record({kind:'group-read',base,elapsedMs:this.now()-at,result:'fail',error:e.message});throw e;}}
 async tick(){if(this.inFlight)return this.inFlight;this.inFlight=(async()=>{
  if(!this.canPoll()){this.record({kind:'deferred',reason:'aio-quiet-window'});return;}
  this.collecting=new Map(this.groups);
  // Topology changes invalidate membership; refresh before publishing a new set.
  await this.read(1616,3);await this.read(1700,3);const a=this.aioEvidenceProvider();if(this.topologySample?.values[1]!==0&&!(this.knownCount===1&&a?.singleAio===true&&a.identityVerified===true&&fresh(a,this.now(),30000)&&Number.isFinite(a.socPercent)&&a.socPercent>=0&&a.socPercent<=100))await this.read(1800,20);this.groups=this.collecting;this.identityFault=false;
 })().finally(()=>{this.collecting=null;this.inFlight=null;});return this.inFlight;}
 start(){if(this.running)return;this.running=true;const cycle=async()=>{const started=this.now();try{await this.tick();}catch{}if(this.running){this.timer=setTimeout(cycle,Math.max(100,2000-(this.now()-started)));this.timer.unref?.();}};void cycle();}
 aioMeterEligible(a,now,maxAgeMs){
  return this.knownCount===1&&(this.membershipDeclared||fresh(this.membershipSample||this.topologySample,now,86400000))&&a?.singleAio===true&&a.identityVerified===true&&a.serial===this.options.aioSerial&&fresh(a,now,maxAgeMs)&&Number.isFinite(a.socPercent)&&a.socPercent>=0&&a.socPercent<=100&&Number.isFinite(a.acDischargeW)&&Math.abs(a.acDischargeW)<=20000&&['gridExportW','gridImportW','householdLoadW','solarW'].every(k=>Number.isFinite(a[k])&&a[k]>=0&&a[k]<=30000);
 }
 importMeter(a){
  const meter=this.meterSample, now=this.now();
  if(this.identityFault)return null;
  if(fresh(meter,now,6000))return {observedAtMs:meter.observedAtMs,gridExportW:signed(meter.values[0]),source:'gateway'};
  if(this.aioMeterEligible(a,now,10000))return {observedAtMs:a.observedAtMs,gridExportW:a.gridExportW-a.gridImportW,source:'aio'};
  return null;
 }
 snapshot({aioEvidence:a,allowAioSiteFallback=false}={}){if(this.identityFault){const e=Error('Gateway identity/range mismatch');e.identityFault=true;throw e;}const now=this.now(),t=this.groups.get(1700),m=this.groups.get(1616),u=this.groups.get(1800);
  const meter=this.meterSample, topology=this.topologySample;
  if(allowAioSiteFallback&&fresh(meter,now,6000)&&fresh(topology,now,6000)&&Math.abs(meter.observedAtMs-topology.observedAtMs)<=2500
    &&topology.values[1]===0&&Math.abs(signed(topology.values[2]))<=50
    &&!(fresh(a,now,6000)&&a.identityVerified&&Math.abs(a.acDischargeW)>50)){
   const configuredCount=(this.options.topologyEncoding??'owner-enum')==='owner-enum'?topology.values[0]+1:topology.values[0];
   if(configuredCount>=1&&configuredCount<=3)return {serial:this.options.serial,observedAtMs:Math.min(meter.observedAtMs,topology.observedAtMs),meterObservedAtMs:meter.observedAtMs,topologyObservedAtMs:topology.observedAtMs,completedAtMs:now,onlineCount:0,units:[],aioOfflineConfirmed:true,aioDischargeW:0,gridExportW:signed(meter.values[0]),solarW:meter.values[1],householdLoadW:meter.values[2],siteMeterSource:'gateway'};
  }
  // For a confirmed single AIO, its existing verified poll supplies SOC.
  // AC output remains Gateway IR1702; direct battery watts are not substituted. The site meter remains a real, independently fresh Gateway read.
  if(this.knownCount===1&&a?.singleAio===true&&a.identityVerified===true&&fresh(a,now,30000)&&Number.isFinite(a.socPercent)&&a.socPercent>=0&&a.socPercent<=100&&Number.isFinite(a.acDischargeW)&&fresh(this.meterSample,now,6000)&&fresh(this.topologySample,now,30000)){const meter=this.meterSample,ac=-signed(this.topologySample.values[2]);return {serial:this.options.serial,observedAtMs:Math.min(meter.observedAtMs,this.topologySample.observedAtMs,a.observedAtMs),meterObservedAtMs:meter.observedAtMs,topologyObservedAtMs:this.topologySample.observedAtMs,unitsObservedAtMs:a.observedAtMs,completedAtMs:now,onlineCount:1,units:[{slot:1,socPercent:a.socPercent,acDischargeW:ac}],gridExportW:signed(meter.values[0]),solarW:meter.values[1],householdLoadW:meter.values[2],aioDischargeW:ac,individualAioDischargeW:ac,aioPowerSource:'IR1702',batteryEvidenceSource:'aio',siteMeterSource:'gateway'};}
  // A confirmed single-AIO site already has a verified site-meter reading in
  // its normal inverter poll. Use it during Gateway gaps; never invent watts
  // from SOC, renew its timestamp, or infer membership from an old display.
  if(allowAioSiteFallback&&this.aioMeterEligible(a,now,30000)){
   return {serial:this.options.serial,observedAtMs:a.observedAtMs,meterObservedAtMs:a.observedAtMs,unitsObservedAtMs:a.observedAtMs,topologyObservedAtMs:(this.membershipSample||this.topologySample)?.observedAtMs??null,topologyEvidenceSource:this.membershipDeclared?'configured-single-aio':'gateway',completedAtMs:now,onlineCount:1,units:[{slot:1,socPercent:a.socPercent,acDischargeW:a.acDischargeW}],gridExportW:a.gridExportW-a.gridImportW,solarW:a.solarW,householdLoadW:a.householdLoadW,aioDischargeW:a.acDischargeW,individualAioDischargeW:a.acDischargeW,aioPowerSource:'aio-verified-poll',batteryEvidenceSource:'aio',siteMeterSource:'aio',fallbackReason:'gateway-meter-unavailable'};
  }
  if(!fresh(t,now,6000)||!fresh(m,now,6000)||!fresh(u,now,6000)||Math.max(t.observedAtMs,m.observedAtMs,u.observedAtMs)-Math.min(t.observedAtMs,m.observedAtMs,u.observedAtMs)>2500){this.record({kind:'snapshot-rejected',reason:!t||!m||!u?'missing-groups':!fresh(t,now,6000)||!fresh(m,now,6000)||!fresh(u,now,6000)?'stale-groups':'group-skew',agesMs:[t,m,u].map(x=>x?now-x.observedAtMs:null)});throw Error('Gateway groups unavailable or stale');}
  const count=(this.options.topologyEncoding??'owner-enum')==='owner-enum'?t.values[0]+1:t.values[0];
  if(count<1||count>3||t.values[1]!==count)throw Error('Gateway topology incomplete');
  const units=Array.from({length:count},(_,i)=>({slot:i+1,socPercent:u.values[1+i],acDischargeW:-signed(u.values[16+i])}));
  if(units.some(x=>x.socPercent>100))throw Error('Invalid Gateway SOC');
  return {serial:this.options.serial,observedAtMs:Math.min(t.observedAtMs,m.observedAtMs,u.observedAtMs),meterObservedAtMs:m.observedAtMs,unitsObservedAtMs:u.observedAtMs,topologyObservedAtMs:t.observedAtMs,completedAtMs:now,
   onlineCount:count,rawConfigured:t.values[0],units,gridExportW:signed(m.values[0]),solarW:m.values[1],householdLoadW:m.values[2],aioDischargeW:-signed(t.values[2]),aioPowerSource:'IR1702',individualAioDischargeW:units.reduce((s,x)=>s+x.acDischargeW,0)};
 }
 stop(){this.running=false;clearTimeout(this.timer);this.client.close?.();}
}
module.exports={GatewayFeed};
