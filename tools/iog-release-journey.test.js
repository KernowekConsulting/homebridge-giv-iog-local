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
const {setup}=require('./bonus-fixture');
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
