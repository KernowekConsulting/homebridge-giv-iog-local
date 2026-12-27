'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture');
const h=require('../lib/holiday-mode');
const config={holidayEnabled:true,holidayFrom:'2026-12-24',holidayThrough:'2026-12-26',
 holidayExportTariff:'E-1R-AGILE-OUTGOING-19-05-13-A',holidayImportTariff:'E-1R-IOG-SMB-FIX-12M-26-03-23-A'};
const now='2026-12-25T17:00:00Z',t0=Date.parse(now),H=1800000;
const row=(a,b,v)=>({valid_from:new Date(a).toISOString(),valid_to:new Date(b).toISOString(),value_inc_vat:v});
const answer=results=>({ok:true,json:async()=>({results,count:results.length,next:null})});
function setup(t,state={}){
 const f=fixture(t,{now,config,state}),p=f.p;
 p.health.lastSuccessAt=new Date();
 p.latestModel.socPercent=90;
 const s=h.settings(p,t0);
 const q=p.holidayPrices={key:s.key,at:t0,buy:7.619,until:s.start,slots:Array.from({length:13},(_,i)=>({at:t0+i*H,price:i?4:20}))};
 return {...f,q,s};
}
test('inclusive dates with validation, DST and region mismatch',t=>{
 for(const [date,want] of [['2026-12-23T23:59',false],['2026-12-24T00:00',true],['2026-12-26T23:59',true],['2026-12-27T00:00',false]])
   assert.equal(h.selected(config,Date.parse(date)),want);
 assert.throws(()=>h.selected({...config,holidayFrom:'2026-02-29'},t0));
 const {p}=setup(t);
 Object.assign(p.config,{holidayFrom:'2026-03-28',holidayThrough:'2026-10-25'});
 for(const [date,len] of [['2026-03-28',10],['2026-10-24',14]]){
   const s=h.settings(p,Date.parse(date+'T17:00'));
   assert.equal(s.end-s.start,len*H);
 }
 p.config.holidayImportTariff='E-1R-IOG-VAR-26-01-01-J';
 assert.throws(()=>h.settings(p,t0));
});
test('IOG night band, standard rates, fixed export and missing prices',async t=>{
 const {s,q}=setup(t);
 const sales=q.slots.map(x=>row(x.at,x.at+H,x.price));
 const fetcher=async u=>answer(u.includes('OUTGOING')?sales:u.includes('night-')?[row(s.start,s.end,7.619)]:[]);
 const prices=await h.loadPrices(s,t0,fetcher);
 assert.equal(prices.buy,7.619);
 assert.equal(prices.slots.length,13);
 sales.splice(2,1);
 await assert.rejects(h.loadPrices(s,t0,fetcher));
 const flat=await h.loadPrices({...s,sell:'E-1R-OUTGOING-FIX-12M-26-01-01-A'},t0,async u=>
   answer(u.includes('OUTGOING')?[row(t0,s.start,15)]:[row(s.start,s.start+H,8),row(s.start+H,s.end,12)]));
 assert.equal(flat.buy,12);assert.equal(flat.slots.length,13);
});
test('wait for a better slot, refuse losses, preserve household energy',t=>{
 const {s,q}=setup(t);
 const plan=()=>h.plan(s,q,t0,60,13.5,6);
 assert.ok(plan().current);
 q.slots[5].price=30;
 assert.equal(plan().current,undefined);
 q.slots[5].price=-2;q.slots[0].price=7.619/.86;
 assert.equal(plan().allocations.length,0);
 assert.throws(()=>h.plan(s,q,t0+900000,90,13.5,6));
});
test('10,000 deterministic scenarios enforce volume, margin, boundaries and reserve',t=>{
 const {s,q}=setup(t);
 let seed=47;
 const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 for(let i=0;i<10000;i++){
   for(const slot of q.slots)slot.price=rand()*50-10;
   s.load=rand()*2300;s.margin=rand()*3;q.buy=rand()*20;
   const soc=rand()*100,result=h.plan(s,q,t0,soc,13.5,6);
   let energy=0;
   for(const x of result.allocations){
     assert.ok(x.price>result.floor&&x.end<=x.at+H-120000&&x.end>x.at);
     energy+=x.quantity;
   }
   assert.ok(energy<=result.budget+1e-8);
   if(result.current)assert.ok(result.current.target>=s.reserve&&result.current.target<soc);
 }
});
test('slot 8 readback, target and owned release on loss of freshness',async t=>{
 const {p,registers}=setup(t);
 await p.reconcileApplianceAutomation();
 assert.equal(registers[59],1);
 assert.equal(registers[292],1728);
 assert.ok(registers[293]>20);
 assert.equal(p.currentControlOwner('export').source,h.SOURCE);
 p.health.state='offline';
 await p.reconcileApplianceAutomation();
 assert.equal(registers[59],0);
 assert.ok(!p.currentControlOwner('export'));
});
test('no action on IOG uncertainty, protected slot, missing headroom or low charge',async t=>{
 const {p,writes}=setup(t);
 p.applianceControl.features.octopusSmartWindows=true;
 await h.reconcile(p);
 p.octopusState.lastSuccessfulPollMs=t0;
 const original=p.currentCheapStateForStatusTiles;
 for(const flag of ['smartActive','fallbackActive','dispatchActive','graceActive']){
   p.currentCheapStateForStatusTiles=()=>({[flag]:true});
   await h.reconcile(p);
 }
 p.currentCheapStateForStatusTiles=original;
 p.latestModel.pvPowerW=1000;await h.reconcile(p);
 p.latestModel.pvPowerW=0;p.latestModel.socPercent=25;await h.reconcile(p);
 assert.equal(writes.length,0);
});
for(const r of [59,96,318,282])test('respects external HR'+r,async t=>{
 const {p,writes}=setup(t,{[r]:r===282?1700:1});
 await assert.rejects(h.reconcile(p));
 assert.equal(writes.length,0);
});
test('new unprofitable price releases only our export',async t=>{
 const {p,q,registers}=setup(t);
 await h.reconcile(p);
 assert.equal(registers[59],1);
 await h.supervise(p);
 assert.equal(registers[59],1);
 q.slots[0].price=7;
 await h.supervise(p);
 assert.equal(registers[59],0);
 q.slots[0].price=30;
 await h.reconcile(p);
 assert.equal(registers[59],0);
});
test('IOG handover restores prior settings',async t=>{
 const {p,registers}=setup(t);
 await h.reconcile(p);
 assert.equal(registers[59],1);
 p.currentCheapStateForStatusTiles=()=>({dispatchActive:true});
 await h.supervise(p);
 assert.deepEqual([59,291,292,293,112].map(r=>registers[r]),[0,0,0,4,100]);
});
test('interrupted activation cannot arm and journal recovers',async t=>{
 const {p,registers,writes}=setup(t);
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{
   await write(...args);
   if(args[0]===112)p.currentCheapStateForStatusTiles=()=>({graceActive:true});
 };
 await assert.rejects(h.reconcile(p),/Protected window or uncertain IOG/);
 assert.ok(!writes.some(([r,v])=>r===59&&v===1));
 await p.recoverControlLifecycle();
 assert.equal(registers[59],0);assert.equal(registers[291],0);
});
test('manual export remains owned by the user',async t=>{
 const {p,registers,writes}=setup(t);
 await p.startTimedExportCommand({displayName:'Export 30m',minutes:30});
 const before=writes.length;
 await h.supervise(p);
 await h.reconcile(p);
 assert.equal(writes.length,before);
 assert.equal(registers[59],1);
 assert.equal(p.currentControlOwner('export').source,'Export 30m');
});
test('Cheap Overnight takes priority even while holiday dates match',async t=>{
 const {p,registers}=setup(t);
 t.mock.timers.tick(13*H+60000);
 p.health.lastSuccessAt=new Date();
 p.latestModel.socPercent=30;
 await p.reconcileApplianceAutomation();
 assert.equal(registers[59],0);
 assert.equal(registers[96],1);
 assert.equal(p.currentControlOwner('charge').source,'Cheap Overnight');
});
test('disabled and out of range delegate to normal export planners',async t=>{
 const {p,writes}=setup(t);
 p.config.holidayEnabled=false;
 assert.equal(await h.reconcile(p),false);
 p.config.holidayEnabled=true;p.config.holidayThrough='2026-12-24';
 assert.equal(await h.reconcile(p),false);
 assert.equal(writes.length,0);
});
test('a joined Power Up session blocks export without an EV or Venus',async t=>{
 const {p,writes}=setup(t);
 p.powerUpFeed={snapshot:()=>({events:[{up:true,start:t0,end:t0+2*H}]})};
 await h.reconcile(p);
 assert.equal(writes.length,0);
});
test('tariff changes, missing prices and expired cache fail closed',async t=>{
 const {p,writes,q}=setup(t);
 p.holidayRetry=t0+60000;
 p.holidayPrices=undefined;
 await h.reconcile(p);
 p.holidayPrices={...q,at:t0-15*60000};
 await h.reconcile(p);
 p.holidayPrices=q;p.config.holidayMarginPence=100;
 await h.reconcile(p);
 assert.equal(writes.length,0);
});
test('start refused when the inverter clock is too far out',async t=>{
 const {p,writes}=fixture(t,{now,config,clockOffset:300000});
 p.health.lastSuccessAt=new Date();p.latestModel.socPercent=100;
 const s=h.settings(p,t0);
 p.holidayPrices={at:t0,key:s.key,buy:7,until:s.start,slots:[{at:t0,price:20}]};
 await assert.rejects(h.reconcile(p),/clock/);
 assert.equal(writes.length,0);
});

const support=require('../lib/holiday-venus');
const {SiteCoordinator}=require('../lib/marstek/site-coordinator');
function dual(t){
 const f=setup(t),{p}=f;
 Object.assign(p.config,{holidayLoadW:240,holidayVenusEnabled:true,holidayDualReserveSoc:4,
  marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true,marstekSiteAioReserve:4,
  marstekSiteVenusReserve:0,marstekShadowBatteryId:'v',marstekDevices:[{id:'v',host:'invalid.test'}]});
 p.latestModel.loadPowerW=240;
 p.marstek={venusTransport:'local-api',isControlReady:()=>true};
 const g={observedAtMs:t0,meterObservedAtMs:t0,topologyObservedAtMs:t0,units:[{socPercent:90}],onlineCount:1,
   aioPowerSource:'IR1702',gridExportW:0,aioDischargeW:90,householdLoadW:240,solarW:0};
 const v={observedAtMs:t0,identityQualified:true,acDirectionQualified:true,socPercent:65,acDischargeW:150,deviceMode:'Passive'};
 p.holidayPair={gateway:g,venus:v};
 const s=h.settings(p,t0);f.q.key=s.key;
 return {...f,g,v,s,adjust:()=>support.adjust(p,s,t0)};
}
test('dual is opt-in, preserves higher floors and rejects failed commissioning',t=>{
 const {p,g,v,adjust,s}=dual(t);
 assert.equal(adjust().reserve,4);
 assert.equal(adjust().load,90);
 p.config.marstekSiteAioReserve=30;assert.equal(adjust().reserve,30);
 for(const [obj,key,bad] of [[p.config,'holidayVenusEnabled',false],[p.config,'marstekSitePreviewEnabled',false],
   [p.marstek,'isControlReady',()=>false],[g,'meterObservedAtMs',t0-15000],[g,'siteMeterSource','aio'],
   [g,'identityFault',true],[g,'onlineCount',2],[v,'deviceMode','Manual'],[v,'acDischargeW',0],
   [v,'identityQualified',false],[v,'socPercent',12],[v,'socPercent',13],[p.config,'marstekSiteVenusReserve',66]]){
   const prev=obj[key];obj[key]=bad;assert.equal(adjust(),s,key);obj[key]=prev;
 }
});
test('dual price hurdle uses the lower efficiency and sustained demand raises holdback',t=>{
 const {q,adjust,g}=dual(t);
 q.slots[1].price=30;q.slots[0].price=9.5;
 const plan=h.plan(adjust(),q,t0,90,13.5,6);
 assert.equal(plan.floor,7.619/.78);assert.equal(plan.current,undefined);
 g.householdLoadW=900;
 assert.equal(adjust().load,750);
});
test('curtailment at the ceiling preserves a verified plan, loss of telemetry stops it',async t=>{
 const {p,g,v,registers}=dual(t);
 await h.reconcile(p);
 assert.equal(registers[59],1);
 assert.equal(p.currentControlOwner('export').snapshot.holidayCreditW,150);
 g.aioDischargeW=6000;g.householdLoadW=170;g.gridExportW=5830;v.acDischargeW=0;
 await h.supervise(p);
 assert.equal(registers[59],1);
 g.meterObservedAtMs-=16000;
 await h.supervise(p);
 assert.equal(registers[59],0);
});
test('the site controller covers demand without turning Venus into a grid exporter',t=>{
 const {g,v}=dual(t);
 const context={ecoEnabled:true,localApiTimed:true,holidayFirst:true};
 const step=()=>new SiteCoordinator({aioReserve:4,venusReserve:0}).step({gateway:g,venus:v,context,nowMs:t0});
 assert.equal(step().venusW,190);
 context.holidayFirst=false;
 assert.ok(step().venusW<190);
 context.exportSource='Holiday Mode';context.exportActive=true;
 g.aioDischargeW=4500;g.gridExportW=4410;
 assert.equal(step().venusW,240);
 g.gridExportW=4650;assert.equal(step().venusW,0);
 g.gridExportW=4410;v.socPercent=12;assert.equal(step().venusW,0);
});
