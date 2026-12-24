'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {ShadowService}=require('../lib/marstek/shadow-service');
test('slow cleanup does not block fresh collection or permit control before verified stop',async()=>{let release,stopCalls=0,plans=0,observations=0,now=10000;const gate=new Promise(r=>release=r);const service=new ShadowService({readGateway:async()=>({observedAtMs:now}),readVenus:async()=>({observedAtMs:now,acDischargeW:0}),now:()=>now,contextProvider:()=>({}),planProvider:async()=>{plans++;return {venusW:100,leaseUntilMs:now+5000};},onUnavailable:async()=>{stopCalls++;await gate;return {venus:{wasActive:true}};}});service.on('observation',()=>observations++);const stop=service.requestStop('test-read-loss');assert.equal(service.requestStop('duplicate'),stop);for(let i=0;i<10;i++){now+=2000;await service.tick();assert.equal(service.lastResult.request.reason,'continuity-stop-pending');assert.equal(plans,0);}assert.equal(observations,10);assert.equal(stopCalls,1);release();await stop;now+=2000;await service.tick();assert.equal(plans,1);assert.equal(service.pendingMeasuredStop,null);service.stop();});
test('nonzero measured output prevents activation after slow cleanup completes',async()=>{let release,plans=0,now=10000;const gate=new Promise(r=>release=r);const service=new ShadowService({readGateway:async()=>({observedAtMs:now}),readVenus:async()=>({observedAtMs:now,acDischargeW:500}),now:()=>now,planProvider:async()=>{plans++;},onUnavailable:async()=>{await gate;return {venus:{wasActive:true}};}});const stop=service.requestStop('read-loss');await service.tick();release();await stop;now+=2000;await service.tick();assert.equal(plans,0);assert.equal(service.lastResult.request.reason,'continuity-awaiting-stop');service.stop();});
test('failed telemetry cannot masquerade as a fresh observation during stop',async()=>{let release,observations=0;const gate=new Promise(r=>release=r);const service=new ShadowService({readGateway:async()=>{throw Error('missing');},readVenus:async()=>({observedAtMs:Date.now(),acDischargeW:0}),onUnavailable:async()=>gate});service.on('observation',()=>observations++);service.requestStop('read-loss');await service.tick();assert.equal(observations,0);release();await service.stopAction;service.stop();});

test('expiry stops old authority while fresh collection can complete', async () => {
 const {ShadowService}=require('../lib/marstek/shadow-service');
 const events=[];
 const service=new ShadowService({
  continuityMs:60,deadlineMs:250,
  readGateway:async()=>({observedAtMs:Date.now()}),
  readVenus:async()=>{await new Promise(resolve=>setTimeout(resolve,50));return {observedAtMs:Date.now(),acDischargeW:0};},
  onUnavailable:async()=>{events.push('stop');},
  planProvider:async()=>{events.push('plan');return {venusW:200};}
 });
 service.lastObservationAt=Date.now()-40;
 await service.tick();
 assert.deepEqual(events,['stop','plan']);
});
for(const early of [true,false])test('expiry cannot be lost when '+(early?'timer fires before wall clock boundary':'fresh reply beats a delayed timer'),async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let now=10000;
 const events=[];
 const service=new ShadowService({
  now:()=>now,continuityMs:60,deadlineMs:250,
  readGateway:async()=>({observedAtMs:now}),
  readVenus:async()=>{
   now+=early?19:21;
   if(early)t.mock.timers.tick(20);
   return {observedAtMs:now,acDischargeW:0};
  },
  onUnavailable:async()=>{events.push('stop')},
  planProvider:async()=>{events.push('plan');return {venusW:200}}
 });
 service.lastObservationAt=9960;
 await service.tick();
 await service.stopAction;
 assert.equal(events[0],'stop');
 assert.equal(events.filter(e=>e==='stop').length,1);
 service.stop();
});
