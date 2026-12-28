'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {tariff,retryDelay}=require('../lib/octopus-budget');
const {GivHomeModbusPlatform:P}=require('../index');
const {evaluate,HALF}=require('../lib/iog-qualification');
const {begin}=require('../lib/iog-recovery');
const boundary=Date.parse('2026-12-26T16:00Z');
const slot={type:'SMART',startMs:boundary,endMs:boundary+HALF};
function fixture(ctx,{start=boundary,period=120,enabled=true,power=6.8,load=7000,phase=0,initial=30}={}){
 let now=start+phase,first;
 ctx.mock.method(Date,'now',()=>now);
 const hits=[],prev=now-initial*1000;
 const p=Object.assign(Object.create(P.prototype),{
  config:{enableIogEvidenceMvp:enabled,wallboxBatteryControl:true},wallboxMonitor:{pendingAt:()=>null,reconcile(){} },applianceControl:{features:{octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},
    octopusPollSeconds:period,octopusApiKey:'fixture',octopusAccountNumber:'fixture',cheapStart:'23:30',cheapEnd:'05:30'},
  octopusState:{observation:{deviceKind:'SmartFlexChargePoint'},lastPollOk:true,lastSuccessfulPollMs:prev,lastPollMs:prev,capEvidence:{mode:'ENABLED',checkedAtMs:prev,enabledSinceMs:prev-30000}},
  log:{warn(){}},health:{state:'online'},getOctopusToken:async()=>'fixture',
  requestIogEvidenceReconciliation:async()=>{},
  getOctopusIogObservation:async()=>{
   hits.push((now-start)/1000);
   return {deviceKind:'SmartFlexChargePoint',capMode:'ENABLED',status:'SMART_CONTROL_IN_PROGRESS',suspended:false,
    dispatches:[{...slot,startMs:start,endMs:start+HALF}],reading:{kw:power,measuredAtMs:now-45000}};
  },
  updateIogQualification(){
   const s=this.octopusState;
   s.qualification=evaluate({...s.observation,nowMs:now,enabled:true,ct:{includesEv:true,loadW:load,measuredAtMs:now},cap:s.capEvidence});
   if(s.qualification.active)first??=(now-start)/1000;
  }
 });
 return {hits,p,first:()=>first,async run(seconds){for(const n of seconds){now=start+phase+n*1000;await p.pollOctopusDispatches(false);}}};
}
test('fresh in-slot reading at 60s, original 90s deadline still polled',async ctx=>{
 const f=fixture(ctx);await f.run([0,0,30]);assert.equal(f.first(),undefined);
 await f.run([60,90,120,150,180,210]);
 assert.deepEqual(f.hits,[0,60,90,210]);assert.equal(f.first(),60);
});
for(const options of [{power:0},{load:320},{power:null}]){
 test('faster checking grants nothing without joint proof '+JSON.stringify(options),async ctx=>{
  const f=fixture(ctx,options);await f.run([0,30,60,90,120,150,180,210]);
  assert.deepEqual(f.hits,[0,60,90,210]);assert.equal(f.first(),undefined);
 });
}
for(const options of [{enabled:false},{period:180},{start:boundary+8*3600000},{start:boundary+7.5*3600000}]){
 test('custom polling, opt-out and Cheap Overnight stay independent '+JSON.stringify(options),async ctx=>{
  const f=fixture(ctx,options);await f.run([0,30,60,90,120,150]);assert.deepEqual(f.hits,[(options.period||120)-30]);
 });
}
test('non-aligned smart start is checked once, ignored when blocked or already qualified',()=>{
 const at=boundary+300000;
 for(const opt of [{},{qualification:{active:true}},{iogBackoffUntil:at+5000},{lastPollOk:false},{iogOutage:{count:1}}]){
  const s={lastPollOk:true,lastPollMs:at-30000,lastSuccessfulPollMs:at-30000,capEvidence:{mode:'ENABLED'},observation:{suspended:false,dispatches:[{...slot,startMs:at}]},...opt};
  assert.equal(begin(s,at,120000,false,30000)?.kind,Object.keys(opt).length?undefined:'smart-start');
  assert.equal(begin(s,at,120000,false,30000),null);
 }
});
test('no calls made to Wallbox or any meter by scheduler, blocked requests never bypass Retry-After',async ctx=>{
 const f=fixture(ctx);const s=f.p.octopusState;
 s.iogBackoffUntil=boundary+180000;
 await f.run([0,30,60,90,120,150]);assert.equal(f.hits.length,0);
 await f.run([180]);assert.deepEqual(f.hits,[180]);
});
test('coalesce only identical concurrent prices and expire immediately',async()=>{
 let n=0;const read=async()=>Response.json({n:++n});
 const result=await Promise.all(['A','A','J'].map(url=>tariff(read,url)));
 assert.deepEqual(result,[{n:1},{n:1},{n:2}]);
 assert.equal((await tariff(read,'A')).n,3);
});
test('429 with no recovery time, dated backoff and GraphQL field throttle',()=>{
 assert.equal(retryDelay({status:429}),3600000);
 assert.equal(retryDelay({status:200},{errors:[{extensions:{errorCode:'KT-CT-1199'}}]}),3600000);
 assert.equal(retryDelay({headers:new Headers({'Retry-After':new Date(boundary+90000).toUTCString()})},null,boundary),90000);
});
test('shared pricing backoff stops retry storms, IOG and Free are independent',async ctx=>{
 let now=boundary,n=0;ctx.mock.method(Date,'now',()=>now);
 const read=async()=>{n++;return new Response(null,{status:429,headers:{'retry-after':'3600'}})};
 for(let i=0;i<330;i++){
  await Promise.all([assert.rejects(tariff(read,'A')),assert.rejects(tariff(read,'B'))]);
  now+=60000;
 }
 assert.equal(n,12);
 assert.equal(begin({},now,120000,false,30000).kind,'regular');
});
test('blocked sign-in respects Retry-After even when the supplier responds with HTML',async ctx=>{
 let now=boundary,n=0;ctx.mock.method(Date,'now',()=>now);
 ctx.mock.method(global,'fetch',async()=>{n++;return new Response('busy',{status:429,headers:{'retry-after':'240'}})});
 const p=Object.assign(Object.create(P.prototype),{applianceControl:{octopusApiKey:'fixture'},octopusState:{}});
 await assert.rejects(p.getOctopusToken(),{retryAfterMs:240000});
 now+=120000;await assert.rejects(p.getOctopusToken(),{retryAfterMs:120000});assert.equal(n,1);
});
test('late pre-slot data gets a second opportunity but never a third, even if the supplier clock stalls',()=>{
 const s={lastPollMs:boundary-30000,lastPollOk:true,lastSuccessfulPollMs:boundary-30000,
  capEvidence:{mode:'ENABLED',enabledSinceMs:boundary-60000},
  observation:{status:'SMART_CONTROL_IN_PROGRESS',suspended:false,dispatches:[slot],reading:{kw:7,measuredAtMs:boundary-10000}}};
 const calls=[];
 for(let i=0;i<1800;i+=30){
  const now=boundary+i*1000;
  const attempt=begin(s,now,120000,false,30000);
  if(!attempt)continue;
  if(!attempt.extra)s.lastPollMs=now;
  else calls.push([i,attempt.kind]);
  s.lastSuccessfulPollMs=now;
 }
 assert.deepEqual(calls,[[0,'billing-boundary'],[60,'smart-progress'],[150,'smart-progress']]);
 assert.equal(s.qualification,undefined);
});
test('any authentication throttle blocks an extra check, then a normal read can recover',async ctx=>{
 const f=fixture(ctx);
 const p=f.p;
 let hits=0;
 p.getOctopusIogObservation=async()=>{hits++;throw Object.assign(Error('limited'),{retryAfterMs:180000});};
 await assert.rejects(f.run([0]),/limited/);
 assert.equal(p.octopusState.capEvidence,null);
 await f.run([30,60,90,120,150]);assert.equal(hits,1);
 await assert.rejects(f.run([180]),/limited/);assert.equal(hits,2);
});

for (const [name,setting,kind,connected] of [
 ['direct EV',undefined,'SmartFlexVehicle',false],
 ['direct charger',false,'SmartFlexChargePoint',false],
 ['disabled with an old monitor',false,'SmartFlexChargePoint',true],
 ['vehicle with Wallbox selected',true,'SmartFlexVehicle',true],
 ['disconnected Wallbox',true,'SmartFlexChargePoint',false],
 ['device still unknown',true,undefined,true]
]) {
 test('regular poll survives a boundary outage for '+name,async ctx=>{
  const f=fixture(ctx,{initial:60});
  const {p}=f;
  p.config.wallboxBatteryControl=setting;
  if(!connected)delete p.wallboxMonitor;
  p.octopusState.observation.deviceKind=kind;
  const observe=p.getOctopusIogObservation;
  p.getOctopusIogObservation=async()=>{
   if(Date.now()<boundary+30000)throw Error('boundary outage');
   const observation=await observe();
   observation.deviceKind=kind;
   observation.dispatches[0].endMs=boundary+180000;
   return observation;
  };
  await f.run([0,30,60,90,120,150]);
  assert.deepEqual(f.hits,[60]);
  assert.equal(f.first(),60);
 });
}
