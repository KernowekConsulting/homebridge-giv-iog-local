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
for(const change of ['fresh','withdrawn','overload','emergency','stale','overnight'])test('Free delayed enable '+change,async t=>{
 const s=rig(t);s.setFree();s.observe({power:0});
 const write=s.p.writeDirectRegister;
 s.p.writeDirectRegister=async(...args)=>{
  await write(...args);
  if(args[0]!==95||!args[1])return;
  s.advance(7100);
  s.p.marstek.gatewayFeed.importMeter=()=>({source:'gateway',observedAtMs:Date.now(),gridExportW:-300});
  setTimeout(()=>{
    if(change==='withdrawn')s.setFree(false);
    if(change==='emergency')s.p.emergencyGeneration=42;
    if(change==='overnight'){s.p.applianceControl.features.cheapOvernightCharging=true;s.p.currentCheapStateForStatusTiles=()=>({fallbackActive:true})}
    if(change!=='stale')s.pair(change==='overload'?-15800:-300);
  },100);
 };
 await s.step();
 assert.equal(s.writes.some(([r,v])=>r===96&&v===1),change==='fresh');
});
test('Free recovery deduplicates readings and only retries with headroom',async t=>{
 const s=rig(t);s.setFree();s.observe({power:0});
 let n=0;s.p.applyApplianceAutomation=async()=>{n++};
 const tick=()=>s.p.retryFreeOnFreshEvidence();
 s.pair(-15000);tick();assert.equal(n,0);
 s.advance(8000);s.pair();tick();tick();assert.equal(n,1);
 s.advance(8000);s.pair();tick();assert.equal(n,1);
 s.advance(24000);s.pair();tick();assert.equal(n,2);
 s.setFree(false);s.advance(44000);s.pair();tick();assert.equal(n,2);
});
test('joined Free reduced rate restores AC limit and protects reserve',async t=>{
 const s=rig(t,{clock:'2026-12-26T10:01:00Z'});s.setFree();s.registers[313]=100;s.pair(-500,3000,0);
 const r=await s.ev(0,0);assert(r.aio);assert.equal(s.registers[313],70);assert(r.venus<0&&r.venus>=-400);
 s.pair(-12500,0,0);cancelIfUnsafe(s.p);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(s.registers[96],0);assert.equal(s.registers[313],100);
});
test('Free second tier, skew recovery and hard meter veto',async t=>{
 const s=rig(t);s.setFree();s.registers[313]=100;s.pair(-4000,0,0);
 const r=await s.ev(0,0);assert(r.aio);assert.equal(s.registers[313],55);
 const p=s.p,now=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.pair(-6500,-3450,0);assert.equal(now().aioW,3600);
 s.advance(8000);s.pair(-6500,-3450,0);p.powerPair.aioAcAtMs-=4000;
 assert.equal(now().aioW,3600);p.marstek.gatewayFeed.topologySample={values:[0,1,3450],observedAtMs:Date.now()};
 assert.equal(now().aioW,3600);assert.equal(p.powerPair.aioAcAtMs,Date.now());
 s.pair(-15900,-3450,0);assert.equal(now().aioW,0);
});
test('Free in-flight rate survives acknowledgement only inside lease, meter veto remains immediate',async t=>{
 const s=rig(t);s.setFree();assert((await s.ev(0,0)).aio);
 const p=s.p,now=()=>require('../lib/bonus-control').nowDecision(p).free;
 p.marstek.gatewayFeed.importMeter=()=>({source:'gateway',observedAtMs:Date.now(),gridExportW:-7100});
 s.session.command=0;
 s.session.freePending={watts:300,end:s.end,until:Date.now()+11000};
 s.advance(7100);assert.equal(now().venusW,300);
 s.advance(4000);assert.equal(now().venusW,0);
 s.session.freePending={watts:300,end:s.end,until:Date.now()+1000};
 p.marstek.gatewayFeed.importMeter=()=>({source:'gateway',observedAtMs:Date.now(),gridExportW:-15900});assert.equal(now().aioW,0);
});
test('Free alone releases EV allowance only with verified idle charger and no dispatch',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.advance(61000);s.pair(-4000,0,0);
 assert.equal(f().reserve,0);assert.equal(f().aioW,6000);assert.equal(f().venusW,2500);
 s.pair(-15900,-6000,-2400);assert.equal(f().aioW,0);
 s.pair(-4000,0,0);s.observe({power:0,scheduled:true});assert.equal(f().reserve,7400);
 s.observe({power:0,scheduled:false});p.octopusState.lastPollOk=false;assert.equal(f().reserve,7400);
 p.octopusState.lastPollOk=true;s.advance(60000);s.pair();assert.equal(f().reserve,7400);
});
test('25 Dec 10:48:40 Gateway skew at 11.695 kW keeps only a proven running Free lease',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.session.command=-2500;
 s.advance(61000);s.pair(-11707,-5999,-2491);
 const d=p.powerPair;d.meterAtMs-=651;d.aioAcAtMs-=401;d.venusAtMs-=111;
 const prior=f();assert.equal(prior.reserve,0);assert.equal(prior.aioW,6000);
 s.advance(8215);s.pair(-11695,-5997,-2491);const x=p.powerPair;
 x.meterAtMs-=4865;x.aioAcAtMs-=4615;x.venusAtMs-=325;
 assert.equal(f().aioW,6000);assert.equal(f().venusW,2500);assert.equal(f().validUntil,prior.validUntil);
 s.session.command=-900;assert.equal(f().venusW,900);
 s.observe({power:0,scheduled:true});assert.equal(f().aioW,0);
 s.observe({power:0,scheduled:false});x.gridExportW=-15900;assert.equal(f().aioW,0);
 x.gridExportW=-11695;s.advance(1135);assert.equal(f().aioW,0);
});
test('CH Free uses same settings as split reads and preserves non-Free reads',async t=>{
 const s=rig(t);s.registers[313]=70;s.registers[111]=38;s.registers[116]=96;
 const a=await s.p.readChargePrestate(true);assert.deepEqual(await s.p.readChargePrestate(true,true),a);
 const read=s.p.readHoldingRegisters;
 s.p.readHoldingRegisters=async(r,n,l)=>r===94&&n===23?[11]:read(r,n,l);
 assert.deepEqual(await s.p.readChargePrestate(true,true),a);
});
test('25 Dec 10:50:50 near-expiry skew cannot extend authority or start a new charge',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.session.command=0;
 s.advance(61000);s.pair(-7154,-5995,0);
 const d=p.powerPair;d.meterAtMs-=432;d.aioAcAtMs-=182;d.venusAtMs-=95;
 const prior=f();assert.equal(prior.aioW,6000);
 s.advance(10131);s.pair(-8489,-6001,0);const x=p.powerPair;
 x.meterAtMs-=4562;x.aioAcAtMs-=4311;x.venusAtMs-=103;
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);assert.equal(f().validUntil,prior.validUntil);
 s.advance(1437);assert.equal(f().aioW,0);
});
test('one hour of joined Free under changing house loads, release before end',async t=>{
 const s=rig(t,{clock:'2026-12-25T10:00:00Z'}),p=s.p;
 const end=Date.now()+3600000;s.setFree(true,end);
 p.wallboxMonitor={idleAt:()=>true,decision:()=>null,stop(){}};
 let both=0;
 for(let i=0;i<451;i++){
  const house=[1200,3200,4800,3900][i%4];
  const aio=s.registers[96]===1?-6000:0,venus=s.plant.output();
  s.observe({power:0,scheduled:false,load:house});
  s.pair(-house+aio+venus,aio,venus);
  const r=await s.step();
  if(Date.now()<end-30000){
    assert(r.aio);assert(6000+house-r.venus<=15900);if(r.venus<=-2300)both++;
  }else{assert(!r.aio);assert(r.venus>=0)}
  s.advance(8000);
 }
 assert(both>425,'cycles near full power '+both);
});
test('10:52:53 isolate pending Venus stop only with full extra headroom and a live Free owner',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-12238,-6005,-2092);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.session.uncertain=true;assert.equal(f().aioW,0);
 s.session.freePending={end:s.end,watts:2400,until:Date.now()+2800};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 p.powerStopPending=true;assert.equal(f().aioW,0);p.powerStopPending=false;
 s.pair(-13400,-6005,-2092);assert.equal(f().aioW,0);
 s.pair(-12238,-6005,-2092);s.advance(2800);assert.equal(f().aioW,0);
 s.session.uncertain=false;s.session.freePending=null;
});
test('Free reads all ten windows once per phase and preserves an occupied future slot',async t=>{
 const s=rig(t);s.setFree();s.observe({power:0,scheduled:false});
 s.registers[267]=1250;s.registers[268]=1410;
 const reads=[],read=s.p.readHoldingRegisters;
 s.p.readHoldingRegisters=async(r,n,l)=>{reads.push([r,n,l]);return read(r,n,l)};
 const a=await s.step();assert(a.aio);s.setFree(false);s.advance(8000);await s.step();
 assert.equal(s.registers[267],1250);assert.equal(s.registers[268],1410);
 assert.equal(reads.filter(([r,n])=>r===242&&n===28).length,3);
 assert.equal(s.p.currentControlOwner('charge'),null);
});
test('Free refuses malformed schedule bank before charge writes',async t=>{
 const s=rig(t);s.setFree();s.observe({power:0,scheduled:false});
 const read=s.p.readHoldingRegisters;
 s.p.readHoldingRegisters=async(r,n,l)=>r===242&&n===28?[0]:read(r,n,l);
 await s.step().catch(e=>assert.match(e.message,/Incomplete Free register bank/));
 assert.equal(s.writes.length,0);assert.equal(s.p.currentControlOwner('charge'),null);
});
test('Free-only high demand selects available AIO tier, returns to full on a new start',t=>{
 const s=rig(t);s.setFree();s.observe({power:0,scheduled:false});
 s.p.wallboxMonitor={idleAt:()=>true,decision:()=>null,stop(){}};
 const f=()=>require('../lib/bonus-control').nowDecision(s.p).free;
 for(const [load,tier] of [[12000,3600],[11000,4600],[13000,0],[3100,6000]]){
   s.pair(-load,0,0);assert.equal(f().aioW,tier);assert(load+f().aioW+f().venusW<=15700);s.advance(8000);
 }
});
test('joined 14-16 Free stays under one owner at 15 and stops if second hour withdrawn',async t=>{
 const s=rig(t,{clock:'2026-12-25T14:59:20Z'});s.observe({scheduled:false,power:0});
 const p=s.p;let joined=[14,15];p.wallboxMonitor={idleAt:()=>true,decision:()=>null,stop(){}};
 p.powerUpFeed={snapshot:()=>require('../lib/power-up').decode({data:{savingSessions:{account:{hasJoinedCampaign:true,signedUpMeterPoint:{regionId:'K'},joinedEvents:joined.map(h=>({eventId:String(h),eventType:'TURN_UP',startAt:'2026-12-25T'+h+':00:00Z',endAt:'2026-12-25T'+(h+1)+':00:00Z'}))}}}},Date.now())};
 assert((await s.step()).aio);const id=p.currentControlOwner('charge').id;
 for(let i=0;i<7;i++){
   s.advance(8000);s.pair(-9000,-6000,s.plant.output());const r=await s.step();
   assert.equal(p.currentControlOwner('charge').id,id);assert(r.aio&&r.venus<0);
 }
 joined=[14];s.advance(1000);s.pair(-9000,-6000,s.plant.output());const r=await s.step();assert(!r.aio&&r.venus>=0,JSON.stringify([r.aio,r.venus,r.plan.reason,r.plan.venusW,s.session.status,s.session.command,s.plant.writes.slice(-2),p.currentControlOwner("charge")?.source]));
});
test('noon late composite keeps only existing AIO under fresh independent Gateway proof',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(128,1980,0);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 const g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=12395;d.aioAcAtMs-=12034;d.venusAtMs-=10154;
 let grid=-8414;
 g.importMeter=()=>({source:'gateway',observedAtMs:Date.now()-2510,gridExportW:grid});
 assert.equal(f().aioW,0);
 g.topologySample={observedAtMs:Date.now()-2260,values:[0,1,5998]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 grid=-13251;assert.equal(f().aioW,0);grid=-8414;
 p.octopusState.lastPollOk=false;assert.equal(f().aioW,0);p.octopusState.lastPollOk=true;
 s.advance(1846);assert.equal(f().aioW,0);
});
test('expired Venus write cannot renew, AIO only while measured and fully budgeted',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-11382,-5997,0);s.advance(7366);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed;
 s.session.uncertain=true;s.session.freePending={end:s.end,watts:900,until:Date.now()-1};
 s.session.lease=Date.now()+17000;
 g.importMeter=()=>({source:'gateway',observedAtMs:Date.now()-1292,gridExportW:-11500});
 g.topologySample={observedAtMs:Date.now()-1000,values:[0,1,5997]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 s.session.lease=Date.now();assert.equal(f().aioW,0);
});
test('12:08:34 transient poll loss retains only existing same-half Free power with independent recent idle Wallbox',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,o=p.octopusState;
 o.lastSuccessfulPollMs=Date.now();o.lastPollOk=false;o.lastError='IOG evidence request failed';o.observation.reading={kw:0};
 s.advance(61000);s.pair(-11023,-5999,-1495);s.session.command=-1500;
 assert.equal(f().reserve,0);assert.equal(f().aioW,6000);assert.equal(f().venusW,1500);
 o.observation.reading.kw=1;assert.equal(f().aioW,0);o.observation.reading.kw=0;
 o.observation.dispatches=[{startMs:Date.now(),endMs:s.end}];assert.equal(f().aioW,0);
 o.observation.dispatches=[];s.advance(29000);s.pair(-11023,-5999,-1495);assert.equal(f().aioW,0);
});
test('12:31:59 revoked Venus during late frame keeps measured AIO only under full reserve',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-9845,-6001,0);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=12392;d.aioAcAtMs-=11694;d.venusAtMs-=10421;
 s.session.uncertain=true;s.session.lease=0;
 s.session.freePending={end:s.end,watts:300,until:Date.now()-392,deviceDeadline:Date.now()+18000};
 let grid=-10104;
 g.importMeter=()=>({source:'gateway',observedAtMs:Date.now()-390,gridExportW:grid});
 g.topologySample={observedAtMs:Date.now()-140,values:[0,1,5996]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 assert.equal(f().validUntil,Date.now()+1579);
 grid=-13200;assert.equal(f().aioW,0);grid=-10104;
 g.identityFault=true;assert.equal(f().aioW,0);g.identityFault=false;
 s.session.freePending.deviceDeadline=Date.now();assert.equal(f().aioW,0);
 s.session.freePending.deviceDeadline=Date.now()+1000;
 s.setFree(false);assert.equal(f(),null);
});
test('12:39:13 same-cycle stop frame preserves measured AIO only under full liability',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-12111,-5995,-298);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=300;d.aioAcAtMs-=2051;d.venusAtMs-=116;d.uncertain=true;
 g.topologySample={observedAtMs:d.aioAcAtMs,values:[0,1,5995]};
 s.session.uncertain=true;s.session.lease=0;
 assert.equal(f().aioW,0);
 s.session.freePending={end:s.end,watts:300,until:Date.now()-10,deviceDeadline:Date.now()+18000};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 d.gridExportW=-13518;assert.equal(f().aioW,0);d.gridExportW=-12111;
 d.externalHeld=true;assert.equal(f().aioW,0);d.externalHeld=false;
 s.session.freePending=null;s.session.uncertain=false;assert.equal(f().aioW,0);
 s.session.command=0;s.session.stopEvidence={kind:'measured-ac-power',at:Date.now(),observedW:0};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 s.advance(3949);assert.equal(f().aioW,0);
});
test('14:01:52 Free measured trial can ramp on new aligned frames only, with full spare import room',()=>{
 const {ProposalGuard}=require('../lib/marstek/proposal-guard');
 function run(change=()=>{}){
  const guard=new ProposalGuard();
  function tick(t,w,mod){
   const sample={nowMs:t,gateway:{siteMeterSource:'gateway',aioPowerSource:'IR1702',meterObservedAtMs:t-300,topologyObservedAtMs:t-100,observedAtMs:t-300,gridExportW:-8811,aioDischargeW:-6000,onlineCount:1,units:[{socPercent:58}]},venus:{observedAtMs:t-50,deviceMode:'Passive',acDirectionQualified:true,identityQualified:true,acDischargeW:w},context:{localApiTimed:true,free:{end:500000,validUntil:t+3500,ready:true,reason:'ready',limit:15900,reserve:0,aioW:6000,venusW:2500}}};
   const plan={chargeSource:'free',evidenceKind:'scheduled-battery',chargeTargetSoc:100,scheduledImportMarginW:200,combinedSoc:60,leaseUntilMs:t+30000,aioObservedAtMs:t-300,aioW:0,venusW:-2500};
   mod?.(sample,plan);return guard.apply(plan,sample).venusW;
  }
  assert.equal(tick(10000,0),-300);
  return tick(19000,-276,change);
 }
 assert.equal(run(),-2500);assert.equal(run(s=>delete s.gateway.siteMeterSource),-2500);
 for(const mod of [s=>s.venus.acDischargeW=0,s=>s.gateway.gridExportW=-13251,s=>s.context.free.reserve=7400,s=>s.gateway.topologyObservedAtMs-=3000,s=>s.venus.identityQualified=false,s=>s.gateway.siteMeterSource='aio'])assert.equal(run(mod),-600);
 assert.equal(run((s,p)=>p.venusW=-400),-400);
 assert.equal(run(s=>s.context.free.ready=false),0);
});
test('14:03 late pair with fresh CT and AC maintains only existing AIO within composite deadline',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-9114,-6000,-2391);s.session.command=-2500;
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=14656;d.aioAcAtMs-=14405;d.venusAtMs-=12254;
 let grid=-9114;
 g.importMeter=()=>({source:'gateway',observedAtMs:Date.now()-407,gridExportW:grid});
 g.topologySample={observedAtMs:Date.now()-900,values:[0,1,6000]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);assert.equal(f().validUntil,Date.now()+1344);
 grid=-13201;assert.equal(f().aioW,0);grid=-9114;
 s.session.command=0;assert.equal(f().aioW,0);s.session.command=-2500;
 g.topologySample.values[2]=0;assert.equal(f().aioW,0);g.topologySample.values[2]=6000;
 s.advance(1344);assert.equal(f().aioW,0);
});
test('14:06:22 measured Venus stop requires new CT and AC after original frame expires',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-7530,-6000,-704);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=6316;d.aioAcAtMs-=6066;d.venusAtMs-=6845;d.uncertain=true;
 s.session.command=0;s.session.uncertain=false;
 g.importMeter=()=>({source:'gateway',observedAtMs:Date.now()-314,gridExportW:-6820});
 g.topologySample={observedAtMs:Date.now()-800,values:[0,1,6000]};
 assert.equal(f().aioW,0);
 s.session.stopEvidence={kind:'measured-ac-power',at:Date.now()-1000,observedW:0};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 g.topologySample.observedAtMs=d.aioAcAtMs;assert.equal(f().aioW,0);
});
test('14:21:05 fresh CT and Venus preserve prior lease only for lagging Gateway AC',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.session.command=-2500;s.advance(61000);s.pair(-9383,-5997,-2491);
 const d=p.powerPair;d.meterAtMs-=309;d.aioAcAtMs-=2058;d.venusAtMs-=122;
 const prior=f();s.advance(8246);s.pair(-9379,-6001,-2491);
 const x=p.powerPair;x.meterAtMs-=3993;x.aioAcAtMs-=6305;x.venusAtMs-=368;
 assert.equal(f().aioW,6000);assert.equal(f().venusW,2500);assert.equal(f().validUntil,prior.validUntil);
 x.gridExportW=-13201;assert.equal(f().aioW,0);x.gridExportW=-9379;
 s.session.command=0;assert.equal(f().aioW,0);s.session.command=-2500;
 x.aioAcAtMs-=300;assert.equal(f().aioW,0);x.aioAcAtMs+=300;
 s.advance(1696);assert.equal(f().aioW,0);
});
test('14:22:36 on delayed Venus keep only measured active AIO from same fresh Gateway frame',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-6774,-5997,0);
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=4961;d.aioAcAtMs-=4469;d.venusAtMs-=1661;
 g.topologySample={observedAtMs:d.aioAcAtMs,values:[0,1,5997]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);
 g.topologySample.values[2]=6000;assert.equal(f().aioW,0);
 g.topologySample.values[2]=5997;s.advance(1039);assert.equal(f().aioW,0);
});
test('15:18:04 CT and AC skew allows only existing AIO with spare room for both full chargers',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 s.advance(61000);s.pair(-6911,-5996,0);s.session.command=0;
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free,g=p.marstek.gatewayFeed,d=p.powerPair;
 d.meterAtMs-=730;d.aioAcAtMs-=4305;d.venusAtMs-=529;
 g.topologySample={observedAtMs:d.aioAcAtMs,values:[0,1,5996]};
 assert.equal(f().aioW,6000);assert.equal(f().venusW,0);assert.equal(f().validUntil,Date.now()+1695);
 d.gridExportW=-7201;assert.equal(f().aioW,0);d.gridExportW=-6911;
 p.octopusState.lastPollOk=false;assert.equal(f().aioW,0);p.octopusState.lastPollOk=true;
 s.session.command=-300;assert.equal(f().aioW,0);s.session.command=0;
 g.identityFault=true;assert.equal(f().aioW,0);g.identityFault=false;
 s.advance(1695);assert.equal(f().aioW,0);
});
for(const count of [2,3,null])test('Power Up holds when Gateway member count is '+count,async t=>{
 const s=rig(t);s.setFree();s.p.marstek.gatewayFeed.knownCount=count;
 const r=await s.ev(0,0);
 assert(!r.aio);assert(!(r.venus<0));
});
test('Power Up withdraws charging when Gateway membership changes',async t=>{
 const s=rig(t);s.setFree();assert((await s.ev(0,0)).aio);
 s.advance(2000);s.pair();s.p.marstek.gatewayFeed.knownCount=2;
 const r=await s.step();assert(!r.aio);assert(!(r.venus<0));
});
