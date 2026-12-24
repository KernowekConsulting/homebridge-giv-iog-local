'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {createMonitor}=require('../lib/iog-wallbox-monitor');
const {evaluate,HALF}=require('../lib/iog-qualification');
const {supportingLoad}=require('../lib/iog-supporting-load');
const {decision}=require('../lib/bonus-control');
const P=require('../index').GivHomeModbusPlatform;
const start=Date.parse('2026-12-24T13:00Z');

function rig(){
  let now=start,raw,reads=0;
  const records=[],dispatches=[{type:'SMART',startMs:start,endMs:start+HALF}];
  const s={lastPollOk:true,dispatches:[{start:new Date(start),end:new Date(start+HALF)}],
    observation:{deviceKind:'SmartFlexChargePoint',suspended:false,status:'SMART_CONTROL_IN_PROGRESS',dispatches}};
  const p=Object.assign(Object.create(P.prototype),{
    config:{enableIogEvidenceMvp:true,iogCtIncludesEv:true,wallboxBatteryControl:true},
    controlProfile:{kind:'ch-aio'},health:{state:'online'},octopusState:s,
    applianceControl:{masterGateSatisfied:true,iogHomeBatteryProtectionMode:'charge',
      octopusPollSeconds:120,graceMinutes:30,cheapStart:'23:30',cheapEnd:'05:30',
      features:{homeBatteryProtectionDuringSmartSlots:true,octopusSmartWindows:true,cheapOvernightCharging:true}},
    log:{warn(_,j){records.push(JSON.parse(j))}}
  });
  const m=p.wallboxMonitor=createMonitor(p,{clock:()=>now,read:async()=>{reads++;return raw}});
  function qualify(){
    s.qualification=evaluate({enabled:true,nowMs:now,dispatches:s.observation.dispatches,
      cap:s.capEvidence,reading:s.observation.reading,previous:s.qualification?.record,
      ct:supportingLoad({nowMs:now,aio:p.marstekAioEvidence,includesEv:true})});
    return s.qualification;
  }
  function supplier(t){
    now=t;s.lastSuccessfulPollMs=t;s.capEvidence={mode:'ENABLED',enabledSinceMs:start,checkedAtMs:t};
    s.observation.reading={kw:7,measuredAtMs:t};qualify();m.reconcile();
  }
  async function wall(t,overrides={}){
    now=t;raw={connected:true,state:'Charging',checked:t,kW:7,sessionKWh:(t-start)*7/3600000,...overrides};
    qualify();await m.tick();
  }
  function meter(t,age=500,watts=7400,verified=true){
    now=t;p.marstekAioEvidence={identityVerified:verified,observedAtMs:t-age,householdLoadW:watts};
    qualify();m.onHomeLoad();
  }
  const allowed=()=>decision(p,now,p.currentCheapStateForStatusTiles(new Date(now))).allowed;
  return {p,s,m,records,supplier,wall,meter,allowed,reads:()=>reads,qualify};
}
async function pending(){
  const r=rig();
  r.supplier(start+1000);await r.wall(start+2000);
  r.meter(start+30000);assert.equal(r.allowed(),false);
  await r.wall(start+92000);assert.equal(r.allowed(),false);
  assert.equal(r.records.at(-1).why,'await-fresh-home-load');
  return r;
}
test('delayed AIO handoff runs once via existing automation with original timestamps',async()=>{
  const r=await pending(),{p,m,records}=r;
  let passes=0;
  p.updateIogQualification=r.qualify;p.applyApplianceAutomation=async()=>{passes++};
  r.meter(start+115000,16000);assert(!r.allowed());
  p.marstekAioEvidence.observedAtMs=start+114000;
  await p.requestIogEvidenceReconciliation(true);
  assert.equal(passes,1);assert(r.allowed());
  const d=records.at(-1);
  assert.equal(d.trigger,'home-load');assert.equal(d.checkedMs,start+92000);
  assert.equal(d.octopusAtMs,start+1000);assert.equal(d.ctAtMs,start+114000);
  m.onHomeLoad();assert.equal(records.at(-1),d);assert.equal(r.reads(),2);
});
for(const [name,edit] of Object.entries({
  'cap lost':r=>r.s.capEvidence=null,'supplier failed':r=>r.s.lastPollOk=false,
  'EV stopped':r=>r.s.observation.reading.kw=0,'withdrawn':r=>r.s.observation.dispatches=[],
  'suspended':r=>r.s.observation.suspended=true,'stop':r=>r.p.emergencyInFlight=true,
  'overnight':r=>r.p.currentCheapStateForStatusTiles=()=>({fallbackActive:true,smartActive:true}),
  'locked':r=>r.wall(start+93000,{state:'Locked',kW:null}),
  'stalled session':r=>r.wall(start+93000,{sessionKWh:7*2000/3600000}),
  'stopped monitor':r=>r.m.stop(),'contradiction':r=>r.meter(start+100000,500,300),
  'expired Wallbox':r=>r.supplier(start+211000),
  'late inverter':()=>{},'identity mismatch':()=>{},'future timestamp':()=>{},
  'stale supplier':()=>{},'stop lead':r=>r.supplier(start+1769000)
}))test('deferred comparison stays closed on '+name,async()=>{
  const r=await pending();await edit(r);
  const at={'expired Wallbox':212000,'stale supplier':152000,'stop lead':1770000}[name]||120000;
  r.meter(start+at,{'late inverter':15001,'future timestamp':-1}[name]??500,7400,name!=='identity mismatch');
  assert(!r.allowed());assert(!r.m.decision()?.earned);
  if(name==='overnight')assert.equal(r.records.at(-1).advice,'overnight');
});
test('repeated AIO samples cannot turn one EV pulse into session progress',async()=>{
  const r=rig();r.supplier(start+1000);await r.wall(start+2000);
  for(let i=3;i<122;i++){r.meter(start+i*1000);assert(!r.allowed())}
  assert.equal(r.reads(),1);
});

// Walk every second of the common 90 s timer cycle. Skip one of each
// three 30 s AIO reads to model the exclusive charge supervisor.
test('timer sweep with supervisor collisions, packet loss, and delayed replies',async()=>{
  for(const scenario of ['normal','alternate drops','stale','idle','pulse','no supplier','flat']){
    for(let offset=0;offset<90;offset++){
      const r=rig();
      let reads=0,meters=0;
      for(let sec=1;sec<=540&&!r.allowed();sec++){
        const t=start+sec*1000;
        if(sec%120===1&&scenario!=='no supplier')r.supplier(t);
        if(sec%30===0&&sec%90!==0){
          if(scenario!=='alternate drops'||++meters%2===0)
            r.meter(t,scenario==='stale'?16000:500);
        }
        if(sec%90===offset){
          const idle=scenario==='idle'||(scenario==='pulse'&&reads>0);
          await r.wall(t,idle?{state:'Waiting for car',kW:null}:scenario==='flat'?{sessionKWh:1}:{});
          reads++;
        }
      }
      assert.equal(r.reads(),reads);
      assert.equal(r.allowed(),['normal','alternate drops'].includes(scenario),scenario+' '+offset);
    }
  }
});
