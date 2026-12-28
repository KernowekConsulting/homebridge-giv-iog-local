'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup}=require('./bonus-fixture');
const {createMonitor}=require('../lib/iog-wallbox-monitor');
const pause=require('../lib/wallbox-pause');
const recovery=require('../lib/iog-recovery');
const start=Date.parse('2026-12-27T23:00:00Z');
function rig(t){
 const f=setup(t,'api',{clock:new Date(start+199475).toISOString(),night:true});
 const {p}=f;
 p.config.wallboxBatteryControl=true;
 let raw;
 p.wallboxMonitor=createMonitor(p,{read:async()=>raw,clock:()=>Date.now()});
 t.after(()=>p.wallboxMonitor.stop());
 function set({kW=6.515,kWh=0.250,at=76000,load=6949,age=0}={}){
   f.observe({power:6.517,measuredAt:start+at,load,loadAt:Date.now()-age});
   p.octopusState.observation.dispatches[0].startMs=start;
   p.octopusState.capEvidence.enabledSinceMs=start+12000;
   p.updateIogQualification(Date.now());
   raw={connected:true,state:'Charging',checked:Date.now(),kW,sessionKWh:kWh};
 }
 async function run(){
   await p.wallboxMonitor.tick();await p.applianceAutomationInFlight;
   return f.step();
 }
 set();
 return {...f,set,run};
}
test('real supervisor collision advances one existing Wallbox timer when Home/Load arrives',async t=>{
 const r=rig(t),{p}=r;
 let timers=new Map(),id=0;
 t.mock.method(global,'setTimeout',(fn,ms)=>{timers.set(++id,{fn,ms});return id});
 t.mock.method(global,'clearTimeout',i=>timers.delete(i));
 p.applyApplianceAutomation=async()=>{};
 r.set({age:30000});p.wallboxMonitor.start();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal([...timers.values()][0].ms,90000);
 r.advance(22286);
 p.marstekAioEvidence.observedAtMs=Date.now()-177;
 await p.requestIogEvidenceReconciliation(true);
 assert.equal(timers.size,1);
 const [{fn,ms}]=timers.values();assert.equal(ms,7714);
 assert.equal(p.wallboxMonitor.pendingAt(),start+199475);
 assert(!p.wallboxMonitor.decision().earned);
 r.advance(ms);r.set({kWh:0.305,at:136000});timers.clear();await fn();
 assert(p.wallboxMonitor.decision().earned);
 assert.equal(timers.size,1);assert.equal([...timers.values()][0].ms,90000);
});
test('fresh positive evidence charges both, stale evidence cannot, night takes over',async t=>{
 const r=rig(t),{p,registers}=r;
 const initial=await r.run();assert(!initial.aio);assert.equal(initial.venus,0);
 assert.deepEqual([registers[318],registers[319],registers[320]],[2,2300,2330]);
 r.advance(90140);r.set({kWh:.467,kW:6.362,at:136000,load:6961});
 assert(!(await r.run()).aio);
 r.advance(22156);r.set({kWh:.467,at:256000,load:6961});
 p.wallboxMonitor.reconcile();await p.applianceAutomationInFlight;
 const charged=await r.settle();assert(charged.aio);assert(charged.venus<0);
 assert.deepEqual([registers[318],registers[319],registers[320]],[0,0,0]);
 r.advance(start+1800000-Date.now());
 r.set({kW:0,at:1790000});await r.run();
 assert.equal(p.currentControlOwner('charge')?.source,'Cheap Overnight');
});
test('budgeted refresh happens before expiry without extending any timestamp',()=>{
 const s={lastSuccessfulPollMs:start+251607,lastPollMs:start+251607,lastPollOk:true,
   observation:{deviceKind:'SmartFlexChargePoint',status:'SMART_CONTROL_IN_PROGRESS',suspended:false,
    dispatches:[{type:'SMART',startMs:start,endMs:start+5400000}],reading:{kw:6.4638,measuredAtMs:start+136000}},
   capEvidence:{mode:'ENABLED',enabledSinceMs:start+12000},qualification:{active:true}};
 const read=(delta,pending=start+199475)=>recovery.begin(s,start+delta,120000,false,30000,pending);
 assert(!read(281606));assert(!read(281608,null));
 assert.equal(read(281608).kind,'wallbox-confirmation');
 assert.equal(read(311609).kind,'wallbox-confirmation');
 assert(!read(341610,start+289615));
 assert.equal(read(371607).kind,'regular');
 assert.equal(s.observation.reading.measuredAtMs,start+136000);
});
for(const kind of ['shutdown','restart','changed','emergency','lost-start','lost-end','lost-arm']){
 test('timed protection '+kind,async t=>{
  const r=rig(t),{p,registers,writes}=r;
  if(kind.startsWith('lost')){
   const fail={'lost-start':319,'lost-end':320,'lost-arm':318}[kind],write=p.writeDirectRegister;
   p.writeDirectRegister=async(...args)=>{await write(...args);if(args[0]===fail&&args[1])throw Error('lost ACK')};
   p.applyApplianceAutomation=async()=>{};
   await p.wallboxMonitor.tick();
   await assert.rejects(p.startIogPauseProtectionCommand({label:'Wallbox protection',endDate:new Date(start+1800000)}),/lost ACK/);
   assert.equal(writes.filter(([a,v])=>a===fail&&v).length,1);
  }else{
   await r.run();assert.equal(registers[318],2);
   if(kind==='changed'){
    registers[319]=2230;await p.cleanupOwnedControl('pause','superseded');
    assert.equal(registers[319],2230);assert.equal(registers[318],2);return;
   }
   if(kind==='emergency'){await p.requestEmergencyStop();assert.equal(p.controlLedger.deferred.length,0)}
   else await (kind==='restart'?r.restart():p).cleanupOwnedControl('pause','done');
  }
  assert.deepEqual([registers[318],registers[319],registers[320]],[0,0,0]);
 });
}
test('no empty-bank assumption for stored or unsupported pause windows',()=>{
 const profile={kind:'ch-aio',pause:true,pauseTimes:true},base={HR318:0,HR319:0,HR320:0};
 for(const change of [{HR318:1},{HR319:1000},{HR320:1300}])
  assert(!pause.windowFor(profile,{...base,...change},start+1800000,start));
 assert(!pause.windowFor({...profile,pauseTimes:false},base,start+1800000,start));
});
test('register readback is separate from measured stop, duplicate power is not a second measurement',async t=>{
 const r=rig(t);await r.run();const {p}=r;
 const sample=watts=>pause.observe(p,{identityVerified:true,acDischargeW:watts,observedAtMs:Date.now()},Date.now());
 r.advance(10000);sample(5900);sample(5900);assert.equal(p.wallboxFlow.count,1);
 r.advance(30000);sample(5900);assert.equal(p.wallboxFlow.outcome,'still-discharging');
 r.advance(30000);sample(25);assert.equal(p.wallboxFlow.outcome,'discharge-stopped');
});
test('a scheduled car drawing before supplier status catches up can block discharge only',async t=>{
 const r=rig(t),{p}=r;
 r.set({age:30001});
 p.octopusState.observation.status='SMART_CONTROL_CAPABLE';
 p.octopusState.observation.reading.kw=0;
 const result=await r.run();
 assert(!result.aio);assert.equal(result.venus,0);assert.equal(r.registers[318],2);
 assert.equal(p.wallboxMonitor.decision().evW,0);
 assert(!p.wallboxMonitor.decision().earned);assert.equal(p.wallboxMonitor.pendingAt(),null);
});
test('no stale approval across 23:30 even when Wallbox remains positive',async t=>{
 const r=rig(t),{p}=r;
 await r.run();r.advance(start+1800000-Date.now());
 r.set({age:50000,at:136000});
 await r.run();const result=await r.settle();
 assert.equal(r.registers[318],0);assert.equal(r.registers[319],0);assert.equal(r.registers[320],0);
 assert.equal(p.currentControlOwner('charge').source,'Cheap Overnight');
 assert(result.aio);assert(result.venus<0);assert(!p.wallboxMonitor.decision().earned);
});
test('pending confirmation never overrides backoff, suspension, withdrawal or a disabled cap',()=>{
 const now=start+281612;
 for(const change of ['backoff','suspended','withdrawn','cap','no-tick','old','future','prior-half','off','bad-identity']){
  const s={lastSuccessfulPollMs:start+251607,lastPollMs:start+251607,lastPollOk:true,
   observation:{deviceKind:change==='bad-identity'?'SmartFlexVehicle':'SmartFlexChargePoint',status:'SMART_CONTROL_IN_PROGRESS',suspended:change==='suspended',
    dispatches:change==='withdrawn'?[]:[{type:'SMART',startMs:start,endMs:start+5400000}],reading:{kw:6.4638,measuredAtMs:start+136000}},
   capEvidence:{mode:change==='cap'?'DISABLED':'ENABLED',enabledSinceMs:start+12000},qualification:{active:true}};
  if(change==='backoff')s.iogBackoffUntil=now+60000;
  const hint={'old':now-120000,'future':now+1,'prior-half':start-1,off:0}[change]??now-100;
  assert(!recovery.begin(s,now,120000,false,change==='no-tick'?0:30000,hint),change);
 }
});
