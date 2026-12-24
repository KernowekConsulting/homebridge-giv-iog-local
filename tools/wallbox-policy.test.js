'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {qualifyWallbox}=require('../lib/iog-wallbox-policy');
const {evaluate,HALF}=require('../lib/iog-qualification');
const {normalise,evidence,createMonitor}=require('../lib/iog-wallbox-monitor');
const Platform=require('../index').GivHomeModbusPlatform;
const start=Date.parse('2026-12-21T12:00Z');
function rig(){
 const dispatches=[{type:'SMART',startMs:start,endMs:start+HALF*2}];
 const s={lastPollOk:true,dispatches:[{start:new Date(start),end:new Date(start+HALF*2)}],
 observation:{deviceKind:'SmartFlexChargePoint',suspended:false,status:'SMART_CONTROL_IN_PROGRESS',dispatches}};
 const p=Object.assign(Object.create(Platform.prototype),{config:{iogCtIncludesEv:true,enableIogEvidenceMvp:true},
 health:{state:'online'},applianceControl:{features:{octopusSmartWindows:true,cheapOvernightCharging:true,homeBatteryProtectionDuringSmartSlots:true},
 iogHomeBatteryProtectionMode:'charge',masterGateSatisfied:true,octopusPollSeconds:120,graceMinutes:30},octopusState:s});
 let state;
 function step(sec,edit=()=>{}){
  const t=start+sec*1000;
  s.lastSuccessfulPollMs=t;s.capEvidence={mode:'ENABLED',checkedAtMs:t,enabledSinceMs:start};
  s.observation.reading={kw:7,measuredAtMs:t};
  p.marstekAioEvidence={observedAtMs:t,householdLoadW:7300,identityVerified:true};
  const raw={connected:true,state:'Charging',checked:t,kW:7,sessionKWh:sec/500};
  edit(p,s,raw,t);
  s.qualification=evaluate({enabled:true,nowMs:t,cap:s.capEvidence,reading:s.observation.reading,
   dispatches:s.observation.dispatches,previous:s.qualification?.record,ct:{includesEv:true,loadW:7300,measuredAtMs:t}});
  const before=JSON.stringify(s);
  const a=qualifyWallbox(p,evidence(p,normalise(raw,t),t),state);state=a.state;
  assert.equal(JSON.stringify(s),before);return a.advice;
 }
 return {step,p};
}
test('leased success continues through qualified grace then expires before the boundary',()=>{
 const {step}=rig();assert.equal(step(1),'protect-only');assert.equal(step(92),'start');
 const stopped=(p,s,w)=>{s.observation.dispatches=[];s.observation.reading=null;w.state='Paused';w.kW=null};
 assert.equal(step(130,stopped),'continue');assert.equal(step(1770,stopped),'keep-existing-guards');
 assert.equal(step(1800,stopped),'keep-existing-guards');
});
test('session evidence can accumulate while waiting for the first supplier confirmation',()=>{
 const {step}=rig();assert.equal(step(5,(p,s)=>s.observation.reading=null),'protect-only');assert.equal(step(96),'start');
});
test('absence of session counter requires both independent timestamp advances',()=>{
 const {step}=rig();const omit=(p,s,w)=>w.sessionKWh=null;
 step(2,omit);assert.equal(step(45,(p,s,w)=>{omit(p,s,w);w.checked=start+2000}),'protect-only');
 assert.equal(step(93,omit),'start');
});
for(const [name,edit] of Object.entries({
 locked:(p,s,w)=>{w.state='Locked';w.kW=null},full:(p,s,w)=>w.kW=0,unavailable:(p,s,w)=>w.connected=false,
 stale:(p,s,w,t)=>w.checked=t-120000,future:(p,s,w,t)=>w.checked=t+1,
 frozen:(p,s,w)=>w.sessionKWh=.002,reset:(p,s,w)=>w.sessionKWh=0,
 missing:(p,s)=>s.observation.reading=null,withdrawal:(p,s)=>s.observation.dispatches=[],
 cap:(p,s)=>s.capEvidence.mode='DISABLED',recovery:(p,s,w,t)=>s.capEvidence.enabledSinceMs=t+1,
 vehicle:(p,s)=>s.observation.deviceKind='SmartFlexVehicle',suspended:(p,s)=>s.observation.suspended=true,
 fault:p=>p.emergencyInFlight=true,cancel:p=>p.occurrenceStopped=()=>true,
 staleCT:p=>p.marstekAioEvidence.observedAtMs-=16000,wrongCT:p=>p.marstekAioEvidence.householdLoadW=500,
 failed:(p,s)=>s.lastPollOk=false,offline:p=>p.health.state='offline',disabled:p=>p.config.enableIogEvidenceMvp=false,
 prior:(p,s,w)=>w.checked=start-1,manual:(p,s)=>s.observation.dispatches[0].type='BOOST'
}))test(name+' cannot unlock new bonus charging',()=>{
 const {step}=rig();step(1);assert(!['start','continue'].includes(step(92,edit)));
});
test('success cannot survive manual stop or a fresh half hour',()=>{
 for(const edit of [p=>p.emergencyInFlight=true,p=>p.occurrenceStopped=()=>true,p=>p.config.marstekAutomationHold=true]){
 const {step}=rig();step(1);step(92);assert.equal(step(120,edit),'hold')}
 const {step}=rig();step(1);step(92);assert.equal(step(1801),'protect-only');
});
test('createFeed logs the proposed transition with no additional reads on Octopus reconciliation',async()=>{
 const {p,step}=rig();let t=start+1000,n=0;const rows=[];p.log={warn:(_,s)=>rows.push(JSON.parse(s))};
 const m=createMonitor(p,{clock:()=>t,read:async()=>({connected:true,state:'Charging',checked:t,kW:7,sessionKWh:++n})});
 step(1);await m.tick();m.reconcile();t=start+92000;step(92);await m.tick();
 assert.equal(rows.at(-1).advice,'start');assert.equal(n,2);m.stop();m.reconcile();assert.equal(n,2);
});
test('delayed reply to a ten-second 7 kW pulse is too little energy even with matching household load',()=>{
 const {step}=rig();step(1);assert.equal(step(32,(p,s,w)=>w.sessionKWh=.021),'protect-only');
});
test('early confirmation limited to one per half-hour and excluded near the deadline',()=>{
 const {cadence}=require('../lib/iog-wallbox-policy');
 const check=(t,last,fast)=>cadence({state:{anchor:{at:t},start},why:'first-joint-reading'},t,last,fast);
 assert.equal(check(start,null,false).delay,90000);
 const c=check(start,null,true);assert.equal(c.delay,30000);
 assert.equal(check(start+90000,c.lastHalf,true).delay,90000);
 assert.equal(check(start+HALF-60000,null,true).delay,90000);
});
