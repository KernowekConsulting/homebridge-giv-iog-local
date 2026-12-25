'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup}=require('./bonus-fixture');
const {createMonitor}=require('../lib/iog-wallbox-monitor');
const {cancelIfUnsafe}=require('../lib/bonus-control');
function rig(t,options={}){
 const s=setup(t,'api',options),p=s.p;
 Object.assign(p.config,{wallboxBatteryControl:true,powerUpBatteryControl:true,marstekControlEnabled:true,marstekSitePreviewEnabled:true});
 const g={knownCount:1,importMeter:()=>({source:'gateway',observedAtMs:p.powerPair.meterAtMs,gridExportW:p.powerPair.gridExportW})};
 p.marstek={venusTransport:'local-api',controlSession:s.session,gatewayFeed:g};
 const start=Date.now()-60000,end=start+3600000;
 let events=[];
 p.powerUpFeed={snapshot:()=>({at:Date.now(),events})};
 const setFree=(on=true,stop=end)=>{events=on?[{start,end:stop,up:true}]:[]};
 const pair=(grid=-600,aio=600,venus=0)=>{
  const now=Date.now();
  p.powerPair={qualified:true,uncertain:false,externalHeld:false,venusMode:'Passive',meterAtMs:now,venusAtMs:now,aioAcAtMs:now,meterSource:'gateway',gridExportW:grid,aioAcW:aio,venusAcW:venus,aioSoc:[40],venusSoc:40};
 };
 let reading;
 p.wallboxMonitor=createMonitor(p,{read:async()=>reading});
 t.after(()=>p.wallboxMonitor.stop());
 async function ev(kW,energy,source=kW){
  s.observe({power:source,load:Math.max(7000,kW*1000+300)});
  p.octopusState.observation.dispatches[0].startMs=start; p.updateIogQualification(Date.now());
  reading={connected:true,state:kW?'Charging':'Paused',checked:Date.now(),kW:kW||null,sessionKWh:energy};
  await p.wallboxMonitor.tick();await p.applianceAutomationInFlight;
  return s.step();
 }
 pair();
 return {...s,pair,ev,setFree,end};
}
async function interrupt(s){
 const {p}=s;
 s.setFree();assert((await s.ev(0,0)).aio);
 s.observe({power:0,scheduled:false});s.advance(61000);
 s.pair(-3373,-1171,-1083);
 p.powerPair.meterAtMs-=6443;
 cancelIfUnsafe(p);await new Promise(r=>setImmediate(r));
 assert.equal(s.registers[96],0);assert(p.freePause,JSON.stringify(p.currentControlOwner('charge')));
 await s.session.stop();s.advance(4000);s.pair(-2,1100,0);s.observe({scheduled:false,power:0});
}
for(const issue of ['healthy','overload','withdrawn','external','stale','clock','night','emergency','manual','restart','IOG','uncertain','charging','wrong-end','changed-slot']){
 test('Free pause and recovery '+issue,async t=>{
  const s=rig(t);await interrupt(s);
  const {p}=s; const id=p.freePause.owner.id;
  const n=s.writes.length;
  if(issue==='overload')s.pair(-15901,0);
  if(issue==='withdrawn')s.setFree(false);
  if(issue==='wrong-end')s.setFree(true,s.end-60000);
  if(issue==='external')s.session.externalHeld=true;
  if(issue==='manual')p.manualPauseIntent=true;
  if(issue==='stale')s.advance(6001);
  if(issue==='clock')s.advance(12500);
  if(issue==='restart')delete p.freePause;
  if(issue==='IOG')s.observe({power:7.4});
  if(issue==='night'){p.applianceControl.features.cheapOvernightCharging=true;p.currentCheapStateForStatusTiles=()=>({fallbackActive:true})}
  if(issue==='emergency')p.emergencyGeneration=42;
  if(issue==='uncertain')s.session.uncertain=true;
  if(issue==='charging')s.pair(-4800,-3800);
  if(issue==='changed-slot')s.registers[252]=1100;
  await p.recoverControlLifecycle();
  assert(!s.logs.some(l=>String(l[0]).includes("recovery will retry")),JSON.stringify(s.logs.slice(-1)));
  if(issue==='healthy'){
   assert.equal(s.registers[96],1,JSON.stringify([p.freePause?.until,Date.now(),p.currentControlOwner('charge'),s.writes.slice(n),s.session.command,require('../lib/bonus-control').nowDecision(p).free]));
   assert.equal(p.currentControlOwner('charge').id,id);
   assert.deepEqual(s.writes.slice(n).map(w=>w.slice(0,2)),[[96,1]]);
  }else assert(!s.writes.slice(n).some(([r,v])=>r===96&&v===1));
 });
}
test('10:59:23 late start refused, continuing window allowed until shutdown lead',async t=>{
 const s=rig(t);s.setFree(true,Date.now()+60000);
 s.observe({power:0,scheduled:false});assert.equal((await s.step()).aio,false);
 s.setFree();assert((await s.step()).aio);
 s.advance(3540000-60000);s.pair(-6200,-6000,0);s.observe({power:0,scheduled:false});
 assert(require('../lib/bonus-control').nowDecision(s.p).free.aioW>0);
 s.advance(30000);s.pair();assert.equal(require('../lib/bonus-control').nowDecision(s.p).free.aioW,0);
});
test('one direct AIO timeout, fresh independent recovery only',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({scheduled:false,power:0});s.advance(61000);
 s.pair(-10148,-4145,-2491);const p=s.p;
 p.health.state='retrying';p.health.consecutiveFailures=1;
 cancelIfUnsafe(p);await new Promise(r=>setImmediate(r));
 assert.equal(s.registers[96],0);assert(p.freePause);
 await s.session.stop();s.advance(3000);s.pair(-100,1000,0);
 await p.recoverControlLifecycle();assert.equal(s.registers[96],0);
 p.health.state='online';await p.recoverControlLifecycle();assert.equal(s.registers[96],1,JSON.stringify([p.freePause?.until,Date.now(),s.logs.slice(-4),require('../lib/bonus-control').nowDecision(p).free]));
});
test('lost enable reply never causes blind re-enable',async t=>{
 const s=rig(t);await interrupt(s);const p=s.p,write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{await write(...args);if(args[0]===96&&args[1]===1)throw Error('unknown')};
 const n=s.writes.length;await p.recoverControlLifecycle();s.advance(11000);await p.recoverControlLifecycle();
  assert(!s.logs.some(l=>String(l[0]).includes("recovery will retry")),JSON.stringify(s.logs.slice(-1)));
 assert.equal(s.registers[96],0);assert.equal(s.writes.slice(n).filter(([r,v])=>r===96&&v===1).length,1);
});

test('joined hour recovers from meter loss, keeps owner and releases both batteries by the boundary',async t=>{
 const s=rig(t,{clock:'2026-12-25T10:00:00Z'}),p=s.p,start=Date.now(),end=start+3600000;
 s.setFree(true,end);
 p.wallboxMonitor={idleAt:()=>true,decision:()=>null,stop(){}};
 let owner,peak=0,both=0,resumed=0,off=0;
 for(let i=0;i<=450;i++){
  const house=[700,1300,2900,4800][i%4],aio=s.registers[96]===1?-6000:0,venus=s.plant.output();
  s.observe({power:0,scheduled:false,load:house});
  s.pair(-house+aio+venus,aio,venus);
  if(i===180){
   assert(aio===-6000&&venus<=-2300);
   p.powerPair.meterAtMs-=6443;
   cancelIfUnsafe(p);await new Promise(r=>setImmediate(r));
   assert.equal(s.registers[96],0);assert(p.freePause);
   await s.session.stop();assert.equal(s.plant.output(),0);
   s.advance(8000);continue;
  }
  if(i===181){
   await p.recoverControlLifecycle();
   assert.equal(s.registers[96],1);
   assert.equal(p.currentControlOwner('charge').id,owner);
  }
  const r=await s.step();
  const grid=house+(r.aio?6000:0)-r.venus;
  peak=Math.max(peak,grid);assert(grid<=15900);
  if(Date.now()<end-30000){
   assert(r.aio);owner??=p.currentControlOwner('charge').id;
   assert.equal(p.currentControlOwner('charge').id,owner);
   if(r.venus<=-2300){both++;if(i>180&&!resumed)resumed=(i-180)*8;}
  }else{assert(!r.aio);assert(r.venus>=0);off||=(end-Date.now())/1000;}
  s.advance(8000);
 }
 assert(both>425);assert(resumed>0&&resumed<=32);
 t.diagnostic(JSON.stringify({peak,both,resumed,off}));
});
