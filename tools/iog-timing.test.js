'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./control-test-fixture');
const { GivHomeModbusPlatform: Platform } = require('../index');
const SOURCE = 'Intelligent Octopus Go Home Battery Protection';
const END = Date.parse('2026-12-09T13:30:00Z');

function setup(t, { clock = '2026-12-09T13:03:00Z', night = false } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(clock) });
  const f = fixture(t, { now: null, config: { enableCheapOvernightCharging: night,
    enableOctopusSmartWindows: true, octopusApiKey: 'simulation', octopusAccountNumber: 'simulation',
    enableEvSmartWindowBatteryProtection: true, iogHomeBatteryProtectionMode: 'charge',
    enableIogEvidenceMvp: true, iogCtIncludesEv: true, graceMinutes: 30 } });
  const p = f.p;
  p.updateIogQualification = Platform.prototype.updateIogQualification.bind(p);
  p.octopusState = { dispatches: [{start:new Date(END-1800000),end:new Date(END+1800000)}],
    capEvidence:{mode:'ENABLED',checkedAtMs:Date.now(),enabledSinceMs:Date.now()-180000},
    observation:{status:'SMART_CONTROL_IN_PROGRESS',suspended:false,
      dispatches:[{type:'SMART',startMs:END-1800000,endMs:END+1800000}],
      reading:{kw:6.4,measuredAtMs:Date.now()-29000}} };
  p.marstekAioEvidence = {observedAtMs:Date.now()-30000,householdLoadW:6800};
  Object.assign(p.health,{totalPolls:0,consecutiveFailures:0});
  p.updateAccessories=()=>({attempts:0}); p.beta9PerfNowMs=()=>0;
  p.observeSolarTelemetry=()=>{};
  const poll = (load=6800, at=Date.now()) => {
    p.handlePollSuccess({response:{inverterSerial:p.inverterSerial},
      model:{socPercent:40,loadPowerW:load,batteryDischargePowerW:0,pvPowerW:0},observedAtMs:at,durationMs:100});
    return p.iogEvidenceReconcileInFlight;
  };
  const advance = ms => t.mock.timers.tick(ms);
  const flush = async () => { for(let i=0;i<250;i++) await Promise.resolve(); };
  return {...f,poll,advance,flush};
}

test('fresh Home/Load arrival activates using existing supplier evidence without another poll/tick',async t=>{
 const s=setup(t); assert.equal(s.p.updateIogQualification(Date.now()).active,false);
 const supplier=s.p.octopusState.observation;
 await s.poll(); assert.equal(s.registers[96],1);
 assert.equal(s.p.octopusState.observation,supplier);
 assert.equal(s.p.currentControlOwner('charge').endAtMs,END);
});

test('Home/Load callback cannot weaken EV, cap, inclusion, status or dispatch checks',async t=>{
 const s=setup(t), p=s.p, base=structuredClone(p.octopusState);
 for(const change of [
   ()=>p.octopusState.observation.reading.kw=0,
   ()=>p.octopusState.observation.reading.measuredAtMs=Date.now()-150001,
   ()=>p.octopusState.capEvidence.mode='DISABLED',
   ()=>p.octopusState.observation.status='SMART_CONTROL_CAPABLE',
   ()=>p.octopusState.observation.suspended=true,
   ()=>p.octopusState.observation.dispatches=[],
   ()=>p.config.iogCtIncludesEv=false,
   ()=>p.config.enableIogEvidenceMvp=false
 ]){
   p.octopusState=structuredClone(base);p.config.iogCtIncludesEv=true;p.config.enableIogEvidenceMvp=true;
   change();await s.poll();assert.equal(s.registers[96],0);assert.equal(p.currentControlOwner('charge'),null);
 }
});

test('stale/future/contradictory Home/Load still cannot activate via callback',async t=>{
 const s=setup(t);
 for(const [load,at] of [[6800,Date.now()-15001],[6800,Date.now()+1],[500,Date.now()],[NaN,Date.now()]]){
  await s.poll(load,at);assert.equal(s.registers[96],0);
 }
});

test('evidence arriving during another automation pass is coalesced and reconsidered',async t=>{
 const s=setup(t);let release; s.p.applianceAutomationInFlight=new Promise(r=>release=r);
 s.poll();s.poll();assert.equal(s.writes.length,0);
 s.p.applianceAutomationInFlight=null;release();await s.p.iogEvidenceReconcileInFlight;
 assert.equal(s.writes.filter(([r,v])=>r===96&&v===1).length,1);
});

test('deadline stops AIO before half-hour even with no further telemetry, supplier poll or automation tick',async t=>{
 const s=setup(t);await s.poll();
 s.p.octopusState.observation.reading.kw=0;
 s.p.health.state='stale';
 s.advance(END-30000-Date.now());await s.flush();
 assert.equal(s.registers[96],0);assert.equal(s.p.currentControlOwner('charge'),null);
 assert(Date.now()<END);
});

test('slow identity, namespace and write readbacks complete charge-disable inside safety margin',async t=>{
 const s=setup(t);await s.poll();
 const read=s.p.readHoldingRegisters,write=s.p.writeDirectRegister,identity=s.p.readControlIdentity;
 let disabledAt;
 s.p.readHoldingRegisters=async(...args)=>{t.mock.timers.setTime(Date.now()+500);return read(...args);};
 s.p.readControlIdentity=async()=>{t.mock.timers.setTime(Date.now()+1000);return identity();};
 s.p.writeDirectRegister=async(r,v,...args)=>{t.mock.timers.setTime(Date.now()+500);const out=await write(r,v,...args);if(r===96&&v===0)disabledAt=Date.now();return out;};
 s.advance(END-30000-Date.now());await s.flush();
 assert(disabledAt<END,`charge disabled ${disabledAt-END}ms relative to boundary`);
 assert.equal(s.registers[96],0);
});

test('cleanup failure retains owner and retries without waiting for supervisor',async t=>{
 const s=setup(t);await s.poll();const read=s.p.readControlIdentity;let fail=true;
 s.p.readControlIdentity=async()=>{if(fail){fail=false;throw Error('simulated timeout');}return read();};
 s.advance(END-30000-Date.now());await s.flush();assert.equal(s.registers[96],1);
 s.advance(1000);await s.flush();assert.equal(s.registers[96],0);
});

test('deadline preserves changed ownership/settings instead of issuing a blind stop',async t=>{
 const s=setup(t);await s.poll();s.registers[116]=88;const count=s.writes.length;
 s.advance(END-30000-Date.now());await s.flush();assert.equal(s.writes.length,count);
 assert.equal(s.registers[116],88);assert.equal(s.p.currentControlOwner('charge'),null);
});

test('old deadline cannot stop replacement owner, and restart re-arms persisted deadline',async t=>{
 const s=setup(t);await s.poll();const old=s.p.currentControlOwner('charge');
 s.p.controlLedger.owners.charge={...old,id:'replacement',source:'Cheap Overnight'};
 s.advance(END-30000-Date.now());await s.flush();assert.equal(s.registers[96],1);
 s.p.controlLedger.owners.charge=old;s.p.saveControlLedger();
 const restored=s.restart();restored.scheduleIogChargeDeadline();await s.flush();
 s.advance(0);await s.flush();assert.equal(s.registers[96],0);
});

test('no activation/restart in last 30 seconds; next half-hour requires fresh proof',async t=>{
 const s=setup(t,{clock:'2026-12-09T13:29:31Z'});
 await s.poll();assert.equal(s.registers[96],0);
 s.advance(29000);await s.poll();assert.equal(s.registers[96],0);
 s.p.octopusState.observation.reading.measuredAtMs=Date.now();
 await s.poll();assert.equal(s.registers[96],1);assert.equal(s.p.currentControlOwner('charge').endAtMs,END+1800000);
});

test('Emergency Stop prevents callback activation',async t=>{
 const s=setup(t);s.p.emergencyHeld=()=>true;await s.poll();assert.equal(s.registers[96],0);
});

test('a revised owner deadline cancels the old timer and uses the new fixed end',async t=>{
 const s=setup(t);await s.poll();const owner=s.p.currentControlOwner('charge');
 owner.attempt='new-half-proof';owner.endAtMs=END+1800000;
 s.p.saveControlLedger();s.p.scheduleIogChargeDeadline();
 s.advance(END-30000-Date.now());await s.flush();assert.equal(s.registers[96],1);
 s.advance(1800000);await s.flush();assert.equal(s.registers[96],0);
});

test('shutdown cancels pending evidence reconciliation and deadline timer',async t=>{
 const s=setup(t);await s.poll();const count=s.writes.length;
 s.p.stopIogTiming();s.advance(END-Date.now());await s.flush();
 assert.equal(s.writes.length,count);assert.equal(s.p.applianceCommandTimers.size,0);
});

test('recovered cleanup plan re-arms the deadline after restart',async t=>{
 const s=setup(t);await s.poll();const original=s.p.writeDirectRegister;let failed=false;
 s.p.writeDirectRegister=async(r,v,...args)=>{
  if(r===96&&v===0&&!failed){failed=true;throw Error('lost acknowledgement before simulated send');}
  return original(r,v,...args);
 };
 s.advance(END-30000-Date.now());await s.flush();
 assert.equal(s.p.currentControlOwner('charge').phase,'cleanup');
 const restored=s.restart();restored.scheduleIogChargeDeadline();
 s.advance(0);await s.flush();assert.equal(s.registers[96],0);
});
