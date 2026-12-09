'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=process.env.GIVHOME_RELEASE_ROOT||path.resolve(__dirname,'..');
const load=file=>require(path.join(root,file));
const {fixture}=load('tools/control-test-fixture');
const {GivHomeModbusPlatform}=load('index');
const {decode}=load('lib/iog-api');
const {observeCap}=load('lib/iog-cap');
const {SiteCoordinator}=load('lib/marstek/site-coordinator');
const {ProposalGuard}=load('lib/marstek/proposal-guard');

// Simulated devices only. The real policy and command adapters run unchanged.
// No socket, charger, inverter, credential, or production config is used.
class Plant {
 constructor(transport){this.transport=transport;this.power=0;this.end=0;this.writes=[];this.registers={42010:0,42020:0,42021:0,42011:100};}
 output(){return this.transport==='api'&&Date.now()>=this.end?0:this.power;}
 async readHoldingRegisters(a,n){return Array.from({length:n},(_,i)=>this.registers[a+i]||0);}
 async write(a,v,{valid}){assert(valid());this.writes.push([a,v]);this.registers[a]=v;this.power=this.registers[42010]===1?-this.registers[42020]:this.registers[42010]===2?this.registers[42021]:0;}
 async setTimedPower(w,{valid,endAtMs}){assert(valid());this.writes.push(['timed',w,endAtMs]);this.power=w;this.end=endAtMs;return {sentAtMs:Date.now(),result:{set_result:true}};}
 async setPower(w,{valid,expiresAtMs}){assert(valid());this.writes.push(['power',w,expiresAtMs]);this.power=w;this.end=expiresAtMs;return {result:{set_result:true}};}
 async getMode(){return {sentAtMs:Date.now(),result:{mode:'Passive',ongrid_power:this.output(),passive_cfg:{power:this.power,cd_time:Math.max(0,(this.end-Date.now())/1000)}}};}
 close(){}
}

function setup(t,transport,{clock='2026-12-09T14:01:00Z',night=false,grace=30,deviceKind='SmartFlexChargePoint'}={}){
 const f=fixture(t,{now:clock,config:{enableCheapOvernightCharging:night,enableBatteryCareCharging:false,enableOctopusSmartWindows:true,octopusApiKey:'simulation',octopusAccountNumber:'simulation',enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'charge',iogChargeTargetSoc:70,graceMinutes:grace,marstekIntegrationEnabled:true}});
 // Crucial: bypass the lifecycle helper that manufactures qualified EV readings.
 f.p.updateIogQualification=GivHomeModbusPlatform.prototype.updateIogQualification.bind(f.p);
 const p=f.p,plant=new Plant(transport),planner=new SiteCoordinator({venusInputW:2500,venusOutputW:800}),guard=new ProposalGuard();
 const Session=load(transport==='api'?'lib/marstek/local-api-control-session':'lib/marstek/control-session')[transport==='api'?'LocalApiControlSession':'ControlSession'];
 const session=new Session({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:plant,now:()=>Date.now()});
 t.after(()=>session.close());
 let lastInput;
 function observe({mode='ENABLED',power=6.2,state='SMART_CONTROL_IN_PROGRESS',suspended=false,scheduled=true,measuredAt=Date.now()-10000,load=6500,loadAt=Date.now(),dispatchType='SMART',end=Date.now()+7200000}={}){
  const rows=scheduled?[{start:new Date(Date.now()-600000).toISOString(),end:new Date(end).toISOString(),type:dispatchType}]:[];
  const raw={devices:[{id:'sim',__typename:deviceKind,preferences:{isChargingDurationCapped:mode},status:{currentState:state,isSuspended:suspended,activePower:{value:power,timestamp:new Date(measuredAt).toISOString()}}}],flexPlannedDispatches:rows};
  lastInput=raw;p.octopusState.observation=decode(raw,'sim');p.octopusState.capEvidence=observeCap(p.octopusState.capEvidence,p.octopusState.observation.capMode,Date.now());
  p.octopusState.dispatches=rows.map(r=>({start:new Date(r.start),end:new Date(r.end)}));p.octopusState.lastSuccessfulPollMs=Date.now();p.octopusState.lastPollOk=true;
  p.marstekAioEvidence={observedAtMs:loadAt,householdLoadW:load,identityVerified:true,socPercent:40,acDischargeW:f.registers[96]===1?-3000:0};
 }
 async function step({venusFresh=true}={}){
  await p.applyApplianceAutomation();
  const now=Date.now(),context={...p.marstekPolicyContext(now),localApiTimed:transport==='api'};
  const sample={nowMs:now,context,gateway:{observedAtMs:now,onlineCount:1,units:[{socPercent:40}],aioDischargeW:f.registers[96]===1?-3000:0,gridExportW:-1000},venus:{observedAtMs:venusFresh?now:now-60000,socPercent:40,acDischargeW:plant.output(),acDirectionQualified:true,identityQualified:true,deviceMode:'Passive'}};
  const plan=guard.apply(planner.step(sample),sample);await session.apply(plan,sample);
  return {context,plan,aio:f.registers[96]===1,venus:plant.output(),q:p.octopusState.qualification};
 }
 const advance=ms=>t.mock.timers.tick(ms);
 async function settle(){let r=await step();if(r.aio&&r.venus===0){advance(2000);r=await step();}return r;}
 async function qualify(){observe({power:0});await step();advance(120000);observe();const r=await settle();assert(r.aio);assert(r.venus<0,JSON.stringify(r));return r;}
 return {...f,plant,session,observe,step,settle,advance,qualify,get lastInput(){return lastInput;}};
}
function notCharging(r){assert.equal(r.aio,false);assert(r.venus>=0,JSON.stringify(r));}

for(const transport of ['modbus','api'])for(const deviceKind of ['SmartFlexChargePoint','SmartFlexVehicle']){
 const label=transport+' / '+deviceKind;
 test(label+' planned/full-EV slots and cap-on alone never start either battery',async t=>{
  const s=setup(t,transport,{deviceKind});for(const power of [0,null,0]){s.observe({power});notCharging(await s.step());s.advance(120000);}
  assert(!s.writes.some(([a,v])=>a===96&&v===1));assert(!s.plant.writes.some(w=>w[0]==='timed'&&w[1]<0));
 });
 test(label+' confirmed EV charging activates both batteries, stop retains only its half-hour',async t=>{
  const s=setup(t,transport,{deviceKind});await s.qualify();s.advance(120000);s.observe({power:0});let r=await s.step();assert(r.aio&&r.venus<0);assert(r.q.grace);
  s.advance(Date.parse('2026-12-09T14:30:00Z')-Date.now());s.observe({power:0});notCharging(await s.step());
  s.advance(120000);s.observe();r=await s.step();assert(r.aio&&r.venus<0,'next half qualifies independently');
 });
 test(label+' cap disabled while EV still charges preserves grace but cannot qualify next half',async t=>{
  const s=setup(t,transport,{deviceKind});await s.qualify();s.advance(120000);s.observe({mode:'DISABLED'});let r=await s.step();assert(r.aio&&r.venus<0);assert(r.q.grace);
  s.advance(Date.parse('2026-12-09T14:30:00Z')-Date.now());s.observe({mode:'DISABLED'});r=await s.step();notCharging(r);assert.equal(r.q.reason,'charge-cap-disabled-allowance-unverified');
 });
 test(label+' disabled/unsupported/missing cap refuses new charging despite EV and high load',async t=>{
  const s=setup(t,transport,{deviceKind});for(const mode of ['DISABLED','NOT_APPLICABLE',null]){s.observe({mode,load:15000});notCharging(await s.step());s.advance(120000);}
 });
 test(label+' re-enabled cap rejects old positive EV sample then accepts a new one',async t=>{
  const s=setup(t,transport,{deviceKind});s.observe({mode:'DISABLED'});notCharging(await s.step());s.advance(120000);s.observe();notCharging(await s.step());s.advance(120000);s.observe();const r=await s.settle();assert(r.aio&&r.venus<0);
 });
 test(label+' withdrawal plus lost cap/EV evidence expires after five-minute grace',async t=>{
  const s=setup(t,transport,{grace:5,deviceKind});await s.qualify();s.advance(120000);s.observe({scheduled:false,power:0});s.p.octopusState.capEvidence=null;let r=await s.step();assert(r.aio&&r.venus<0);const end=r.q.endMs;
  s.advance(300000);r=await s.step();notCharging(r);assert.equal(r.q.endMs,end);
 });
 test(label+' stale Home/Load, stale EV, suspension and unavailable Venus cannot manufacture qualification',async t=>{
  const s=setup(t,transport,{deviceKind});s.observe({power:0});await s.step();s.advance(120000);
  for(const data of [{loadAt:Date.now()-15001},{measuredAt:Date.now()-150001},{suspended:true},{state:'SMART_CONTROL_CAPABLE'}]){s.observe(data);notCharging(await s.step());}
  s.observe();const r=await s.step({venusFresh:false});assert(r.aio,'Venus telemetry does not gate AIO qualification');assert.equal(r.venus,0,'Venus still needs its own safe actuation evidence');
 });

 test(label+' actual EV charging without a SMART dispatch cannot activate either battery',async t=>{
  const s=setup(t,transport,{deviceKind});s.observe({power:0});await s.step();s.advance(120000);
  for(const x of [{scheduled:false},{dispatchType:'BOOST'},{dispatchType:'TEST'}]){s.observe(x);notCharging(await s.step());}
 });
 test(label+' Emergency Stop overrides charging and qualified grace',async t=>{
  const s=setup(t,transport,{deviceKind});await s.qualify();await s.p.requestEmergencyStop();const r=await s.step();notCharging(r);assert(r.context.iogSuppressed||r.context.emergencyStop);
 });
 test(label+' Cheap Overnight owns overlap with cap off, stops at 05:30 without bonus proof',async t=>{
  const s=setup(t,transport,{clock:'2026-12-09T23:20:00Z',night:true,deviceKind});await s.qualify();s.advance(Date.parse('2026-12-09T23:30:00Z')-Date.now());s.observe({mode:'DISABLED',power:0});let r=await s.step();assert(r.aio&&r.venus<0);assert.equal(s.p.currentControlOwner('charge').source,'Cheap Overnight');
  s.advance(Date.parse('2026-12-10T05:30:00Z')-Date.now());s.observe({mode:'DISABLED'});r=await s.step();notCharging(r);
 });
 test(label+' reloaded half-hour proof grants grace, never extends into the next half-hour',async t=>{
  const s=setup(t,transport,{deviceKind});await s.qualify();const persisted=JSON.parse(fs.readFileSync(s.p.iogQualificationFile));s.p.octopusState={qualifiedRecord:persisted,dispatches:[],lastSuccessfulPollMs:Date.now()};s.advance(120000);let r=await s.step();assert(r.q.grace);assert(r.aio&&r.venus<0);
  s.advance(Date.parse('2026-12-09T14:30:00Z')-Date.now());notCharging(await s.step());
 });
}
