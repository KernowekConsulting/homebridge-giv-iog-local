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
test('Wallbox waits for delivered energy, protects during confirmation and ends on boundary',async t=>{
 const s=rig(t);await s.ev(0,0);s.advance(120000);
 let r=await s.ev(6.2,1);assert(!r.aio);assert.equal(s.registers[318],2);assert.equal(r.venus,0);
 s.advance(30000);r=await s.ev(6.2,1.052);assert(r.aio);assert.equal(s.registers[318],0);assert(r.venus<0);
 s.advance(30000);r=await s.ev(0,1.052);assert(r.aio);assert(r.venus<0);assert.equal(r.plan.chargeSource,'iog');assert.equal(r.plan.scheduledImportLimitW,undefined);
 s.advance(26*60000);r=await s.ev(0,1.052);assert(!r.aio);assert(r.venus>=0);
});
test('failed EV pulse, flat session, conflicting and absent Wallbox cannot enable the batteries',async t=>{
 const s=rig(t);await s.ev(0,0);s.advance(120000);
 for(const kw of [6.2,6.2,0,0,0]){
  const r=await s.ev(kw,1,6.2);assert(!r.aio);assert(r.venus>=0);s.advance(30000);
 }
 s.p.wallboxMonitor.stop();assert(!(await s.step()).aio);
});
test('joined Free + planned idle SMART starts both through real command paths, then stops without grace',async t=>{
 const s=rig(t);s.setFree();const r=await s.ev(0,0);assert(r.aio);assert(r.venus<0,JSON.stringify(r));
 assert(!r.q.active);assert.equal(r.plan.scheduledImportLimitW,15900);assert.equal(s.p.currentControlOwner('charge').source,'Power Up');
 s.setFree(false);s.advance(2000);const x=await s.step();assert(!x.aio);assert(x.venus>=0);assert(!x.q.active);
});
test('fresh limit loss or stale meter revokes Free and rejects additional charging',async t=>{
 const s=rig(t);s.setFree();assert((await s.ev(0,0)).aio);
 s.pair(-15600,-5000,-200);cancelIfUnsafe(s.p);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(s.registers[96],0);assert((await s.step()).venus>=0);
 s.pair();assert((await s.step()).aio);s.advance(6000);assert(!(await s.step()).aio);
});
test('withdrawal at pre-enable rolls back the owned namespace',async t=>{
 const s=rig(t);s.setFree();s.observe({power:0});
 const write=s.p.writeDirectRegister;s.p.writeDirectRegister=async(...args)=>{await write(...args);if(args[0]===95)s.setFree(false)};
 await s.step();assert(!s.writes.some(([r,v])=>r===96&&v===1));assert.equal(s.p.currentControlOwner('charge'),null);
});
test('Cheap Overnight owns an overlapping session even with an idle EV',async t=>{
 const s=rig(t,{clock:'2026-12-09T01:01:00Z',night:true});s.setFree();
 const r=await s.ev(0,0);assert(r.aio);assert(r.venus<0);assert.equal(r.plan.chargeSource,'overnight');
 assert.equal(s.p.currentControlOwner('charge').source,'Cheap Overnight');assert.equal(r.plan.scheduledImportLimitW,undefined);
});
test('Free holds room for a 7.4 kW EV wakeup, even before Wallbox confirms',async t=>{
 const s=rig(t);s.setFree();const r=await s.ev(0,0);
 assert(r.aio&&r.venus<0);
 const f=r.context.free;
 assert.equal(f.venusW,1100);
 assert(f.aioW+f.venusW+1200+7400<=15700);
 s.pair(-15701,-6000,-1100);
 assert(!(await s.step()).aio);
});
test('live Gateway bridges the eight-second Venus interval, missing pairs stop both',async t=>{
 const s=rig(t);s.setFree();assert((await s.ev(0,0)).aio);
 s.p.marstek.gatewayFeed.importMeter=()=>({source:'gateway',observedAtMs:Date.now(),gridExportW:-7500});
 s.advance(8000);const r=await s.step();assert(r.aio&&r.venus<0);
 s.advance(4000);const x=await s.step();assert(!x.aio&&x.venus>=0);
});
test('Free withdrawal can hand back only to independently earned IOG',async t=>{
 const s=rig(t);await s.ev(0,0);s.advance(120000);await s.ev(6.2,1);s.advance(30000);
 assert((await s.ev(6.2,1.052)).aio);
 s.setFree();s.pair(-6800,0,0);const r=await s.step();assert.equal(r.plan.chargeSource,'free');
 s.setFree(false);s.advance(1000);const x=await s.step();
 assert.equal(x.plan.chargeSource,'iog');assert(x.aio);assert.equal(x.plan.scheduledImportLimitW,undefined);
});
test('cancelled Free session stays off, including across fresh pairs',async t=>{
 const s=rig(t);s.setFree();assert((await s.ev(0,0)).aio);
 s.p.rememberStoppedOccurrence(s.p.currentControlOwner('charge').occurrence);
 for(let i=0;i<3;i++){s.advance(8000);s.pair();const r=await s.step();assert(!r.aio&&r.venus>=0)}
});
test('missing or stale authority cannot enable either charger',async t=>{
 const s=rig(t);s.setFree();s.observe({power:0});
 for(const bad of [{at:null},{at:Date.now()-300000},{at:Date.now()+1000}]){
  const get=s.p.powerUpFeed.snapshot;s.p.powerUpFeed.snapshot=()=>({...get(),...bad});
  const r=await s.step();assert(!r.aio&&r.venus>=0);
  s.p.powerUpFeed.snapshot=get;
 }
});
