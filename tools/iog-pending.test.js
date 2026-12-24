'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {pendingEv,transient}=require('../lib/iog-pending');
const {SiteCoordinator}=require('../lib/marstek/site-coordinator');
const {GivHomeModbusPlatform:P}=require('../index');
const now=Date.parse('2026-12-16T23:06:37Z');
const observation={status:'SMART_CONTROL_IN_PROGRESS',suspended:false,reading:{kw:6.3865,measuredAtMs:now-87000},dispatches:[{type:'SMART',startMs:now-397000,endMs:now+1403000}]};
const state={lastSuccessfulPollMs:now,observation};
test('stop only during an observed smart session, never infer from a slot',()=>{
 assert.ok(pendingEv(state,now));
 for(const override of [{suspended:true},{status:'OFFLINE'},{dispatches:[]},{reading:null},{reading:{kw:0,measuredAtMs:now}},{reading:{kw:6,measuredAtMs:now-150001}},{reading:{kw:6,measuredAtMs:now+1}}])
  assert.equal(pendingEv({...state,observation:{...observation,...override}},now),false);
 assert.equal(pendingEv(state,now+1403000),false);
});
test('16 December residual shortfall stops Eco, no charge authority, priority preserved',()=>{
 const planner=new SiteCoordinator({importLimitW:15900,commandLeaseMs:8000,venusOutputW:1980,higherDischargeLimitConfirmed:true,aioReserve:4,venusReserve:12});
 const sample={nowMs:now,venus:{socPercent:30,observedAtMs:now,acDirectionQualified:true,acDischargeW:1944,deviceMode:'Passive'},gateway:{units:[{socPercent:6}],onlineCount:1,observedAtMs:now,gridExportW:-408,aioDischargeW:4579,householdLoadW:4982,solarW:5,siteMeterSource:'gateway'},context:{localApiTimed:true,priorityControlEnabled:true,iogEnabled:true,iogFresh:true,iogFetchedAtMs:now,ecoEnabled:true}};
 const step=extra=>planner.step({...sample,context:{...sample.context,...extra}});
 assert.ok(step({}).venusW>0);
 const result=step({iogEvPending:true});
 assert.equal(result.reason,'iog-ev-pending');assert.equal(result.venusW,0);assert.equal(result.aioW,0);
 assert.equal(step({iogEvPending:true,iogFresh:false}).reason,'iog-stale');
 assert.equal(step({iogEvPending:true,iogActive:true,iogMode:'pauseDischarge'}).reason,'iog-pause');
 assert.ok(step({iogEvPending:true,iogEnabled:false}).venusW>0);
 assert.ok(step({iogEvPending:false}).venusW>0);
 sample.gateway.aioDischargeW=-2000;sample.venus.acDischargeW=0;sample.gateway.meterObservedAtMs=now;
 const night={overnightEnabled:true,nightActive:true,nightTargetSoc:100,nightEndAtMs:now+100000};
 assert.ok(step({...night,iogEvPending:true}).venusW<0);
});
test('only known transient responses qualify for retry',()=>{
 const body={errors:[{extensions:{errorCode:'KT-CT-4360'}}]};
 assert.ok(transient({status:200},body));
 for(const status of [401,429,503])assert.ok(!transient({status},body));
 assert.ok(!transient({status:200,headers:new Headers({'Retry-After':'60'})},body));
 assert.ok(!transient({status:200},{errors:[...body.errors,{}]}));
});
test('single extra tick, no proof extension or token churn, regular poll retained',async t=>{
 let time=now,calls=0;t.mock.method(Date,'now',()=>time);
 const p=Object.assign(Object.create(P.prototype),{config:{enableIogEvidenceMvp:true},applianceControl:{features:{octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},octopusApiKey:'fixture',octopusAccountNumber:'fixture',octopusPollSeconds:120},octopusState:{token:'fixture',lastSuccessfulPollMs:now-120000,lastPollMs:now-120000},getOctopusToken:async()=>'',getOctopusIogObservation:async()=>{calls++;throw Object.assign(Error('fixture'),{retryable:true});}});
 for(const n of [0,10,30,60,90,120]){time=now+n*1000;await p.pollOctopusDispatches(false).catch(e=>assert.equal(e.message,'fixture'));}
 assert.equal(calls,3);assert.equal(p.octopusState.token,'fixture');assert.equal(p.octopusState.lastSuccessfulPollMs,now-120000);assert.equal(p.octopusState.capEvidence,null);
});
test('EV report revokes already running timed Eco power and verifies zero before resumption',async t=>{
 const {LocalApiControlSession}=require('../lib/marstek/local-api-control-session');
 const c={localApiTimed:true,iogEnabled:true,iogFresh:true,iogFetchedAtMs:now};
 const s=new LocalApiControlSession({maxDischargeW:1980,maxChargeW:2500},{qualified:true,now:()=>now,currentContext:()=>c,client:{close(){}}});
 const calls=[];
 s.timed={observe(){},async set(power,endAtMs){calls.push(power);this.active={power,endAtMs};return {status:'timed-action-running'};},async stop(){calls.push(0);this.active=null;return {observedW:0};}};
 t.after(()=>s.close());
 const plan={controlKind:'eco',venusW:1950,aioW:0,availableKwh:1};
 const sample={context:c,venus:{deviceMode:'Passive',observedAtMs:now,acDischargeW:1944},gateway:{observedAtMs:now}};
 await s.apply(plan,sample);assert.equal(s.command,1950);
 c.iogEvPending=true;
 for(let i=0;i<20&&s.command;i++)await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(s.status,'stop-measured');assert.equal(s.stopEvidence.observedW,0);
 await s.apply(plan,sample);assert.deepEqual(calls,[1950,0]);
 c.iogEvPending=false;await s.apply(plan,sample);assert.deepEqual(calls,[1950,0,1950]);
});
test('Octopus device status error with partial data still rejected, flags bounded retry',async()=>{
 const {request,OBSERVE}=require('../lib/iog-api');
 const fetcher=async()=>({ok:true,status:200,json:async()=>({data:{devices:[]},errors:[{extensions:{errorCode:'KT-CT-4360'}}]})});
 await assert.rejects(request(fetcher,'fixture',OBSERVE,{}),e=>e.retryable===true);
});
