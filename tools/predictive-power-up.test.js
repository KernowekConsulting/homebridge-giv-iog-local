'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture'),h=require('../lib/holiday-mode'),f=require('../lib/predictive-power-up');
const now='2026-12-25T12:00:00Z',t0=Date.parse(now),H=3600000;
function setup(t){
 const r=fixture(t,{now,config:{holidayEnabled:true,holidayFrom:'2026-12-24',holidayThrough:'2026-12-26',
  holidayExportTariff:'E-1R-AGILE-OUTGOING-19-05-13-A',holidayImportTariff:'E-1R-IOG-SMB-FIX-12M-26-03-23-A',
  powerUpOptimise:true,powerUpStandalone:true,powerUpWholeHome:true,powerUpSiteLimitW:15900,powerUpNoEv:true}});
 const p=r.p;
 p.health.lastSuccessAt=new Date();p.latestModel.socPercent=95;
 p.applianceControl={...p.applianceControl,octopusApiKey:'fixture',octopusAccountNumber:'fixture',maxBatteryChargePowerKw:6};
 const s=h.settings(p,t0);
 const q=p.holidayPrices={key:s.key,at:t0,buy:7.619,until:s.start,slots:Array.from({length:23},(_,i)=>({at:t0+i*H/2,price:i===0?12:i>=8?20:5}))};
 const feed={at:t0,events:[{start:t0+H,end:t0+2*H,up:true}]};
 p.powerUpFeed={snapshot:()=>feed};
 return {...r,s,q,feed};
}
test('real ledger and slot 8, withdrawal stops only owned sale',async t=>{
 const {p,registers,feed,s}=setup(t);
 assert.ok(f.booking(p,t0,s.start));
 p.config.powerUpOptimise=false;await h.reconcile(p);assert.equal(registers[59],0);
 p.config.powerUpOptimise=true;await p.reconcileApplianceAutomation();
 assert.equal(registers[59],1);
 assert.equal(p.currentControlOwner('export').snapshot.holidayRefill.start,t0+H);
 await h.supervise(p);assert.equal(registers[59],1);
 feed.events=[];await h.supervise(p);assert.equal(registers[59],0);
});
test('reject stale, ambiguous, disabled, unmetered, insufficient headroom and stopped',t=>{
 const {p,feed,s}=setup(t),get=()=>f.booking(p,t0,s.start);
 for(const at of [t0+1,t0-300000,null]){feed.at=at;assert.equal(get(),undefined);}
 feed.at=t0;feed.events.push({...feed.events[0]});assert.equal(get(),undefined);feed.events.pop();
 for(const key of ['powerUpWholeHome','powerUpOptimise','powerUpStandalone']){
   p.config[key]=false;assert.equal(get(),undefined);p.config[key]=true;
 }
 p.config.powerUpSiteLimitW=6000;assert.equal(get(),undefined);
 p.config.powerUpSiteLimitW=15900;p.occurrenceStopped=()=>true;assert.equal(get(),undefined);
});
test('priority during outages, overlaps, cancellations, manual ownership and handback',async()=>{
 const p={config:{powerUpAxle:true},powerUpClosed:true};
 assert.ok(f.priority(p,t0).hold);
 p.axleState={checked:t0,rows:[{from:t0+H,to:t0+2*H}]};
 assert.equal(f.priority(p,t0).deadline,t0+H-120000);
 assert.equal(f.priority(p,t0+12*60000).deadline,t0+12*60000);
 assert.ok(f.priority(p,t0+H).active);
 let calls=0;
 p.cleanupApplianceCommandFamily=async(k,r,id)=>{assert.equal(id,42);calls++;};
 for(const source of ['Manual Export',...f.automatic]){
   p.currentControlOwner=()=>({id:42,source});await f.supervise(p,t0);
 }
 assert.equal(calls,4);
 p.axleState.checked=t0+2*H+120000;assert.equal(f.priority(p,p.axleState.checked).hold,false);
});
test('read-only schedule checks both timestamps and excludes cancellations',async()=>{
 let i=0;
 const run=(race=false)=>f.schedule(async(url,o)=>{
   assert.equal(o.redirect,'error');assert.equal(o.method,undefined);
   return {ok:true,json:async()=>url.endsWith('schedule')?{checked:t0+(race?i++:0),connected:true,error:false}:
    {events:['export','import'].map((direction,j)=>({direction,from:t0,to:t0+H,cancelled:j===1}))}};
 });
 assert.equal((await run()).rows.length,1);await assert.rejects(run(true));
});
test('price, missing refill capacity, reserve and handover bounds across 20000 plans',t=>{
 const {p,q,s}=setup(t);let count=0;
 for(let i=0;i<20000;i++){
   const soc=i%101,kw=1+i%6,cap=5+i%19;
   const x={...s,load:(i*137)%1700,margin:i%3,tradeEta:i%2?.78:.86};
   q.slots[0].price=i%23;
   const e={start:t0+H,end:t0+2*H,kw};
   const r=f.optimise(h.plan,x,q,t0,soc,cap,6,e);
   if(!r.current)continue;
   const a=r.current;assert.ok(a.price>q.buy/x.tradeEta+x.margin&&a.target<soc);
   if(!a.refill)continue;
   count++;assert.ok(a.end<=e.start-120000&&a.target>=x.reserve);
   assert.ok(a.target>=f.limits(x,t0,cap,e));
   assert.ok(a.target>=x.reserve+x.load/1000*(x.start-a.end)/H*100/(cap*Math.sqrt(x.eta))-1e-8);
 }
 assert.ok(count>100);
});
test('PV headroom is rounded down and supervised through an owned pre-sale',async t=>{
 const {p,registers}=setup(t);
 p.latestModel.pvPowerW=100;
 await h.reconcile(p);
 assert.equal(registers[59],1);assert.equal(registers[112],95);
 p.latestModel.pvPowerW=310;await h.supervise(p);
 assert.equal(registers[59],0);
 for(let pv=0;pv<=6000;pv++)assert.ok(f.power(6,6,pv)+pv/1000<=6+1e-9);
});
test('stricter Profit Guard wins even if Holiday Mode has zero margin',async t=>{
 const {p,registers,feed,s}=setup(t);
 Object.assign(p.config,{eveningAgileProfitGuard:true,eveningProfitMarginPence:5,
   eveningImportTariff:s.buy,eveningAgileExportTariff:s.sell});
 await h.reconcile(p);assert.equal(registers[59],0);
 p.config.eveningProfitMarginPence=0;await h.reconcile(p);assert.equal(registers[59],1);
 p.config.eveningEfficiencyPercent=50;await h.supervise(p);assert.equal(registers[59],0);
 p.config.eveningImportTariff=s.buy.slice(0,-1)+'B';
 assert.equal(f.booking(p,t0,s.start),undefined);
});
test('Axle arriving after acquisition releases the export and defers overlapping Free charge',async t=>{
 const {p,registers,feed}=setup(t);
 await h.reconcile(p);assert.equal(registers[59],1);
 p.config.powerUpAxle=true;p.axleNext=t0+H;
 p.axleState={checked:t0,rows:[{from:t0+H/2,to:t0+H}]};
 await f.supervise(p,t0);assert.equal(registers[59],0);
 feed.events=[{start:t0,end:t0+H,up:true}];
 p.freeDirectMeter={at:t0,serial:p.inverterSerial,soc:35,grid:-450,load:450,battery:0};
 p.readPowerUpMeter=async()=>({...p.freeDirectMeter});
 const step=()=>require('../lib/bonus-control').reconcile(p,new Date(),p.currentCheapStateForStatusTiles(new Date()));
 await step();assert.equal(registers[96],0);
 p.axleState.rows[0].from=t0+H+120000;p.axleState.rows[0].to=t0+2*H;
 await step();assert.equal(registers[96],1);
 p.axleState.rows[0].from=t0;await step();assert.equal(registers[96],0);
});
test('presale checks use fresh bookings inside the horizon without extra inverter reads',async()=>{
 let t=t0,reads=0;
 const p={config:{powerUpOptimise:true},applianceControl:{octopusAccountNumber:'fixture'},log:{warn(){}}};
 const event={eventId:'a',startAt:'2026-12-25T14:00Z',endAt:'2026-12-25T15:00Z',eventType:'TURN_UP'};
 const feed=require('../lib/power-up').createFeed(p,{clock:()=>t,end:t0+H,request:async()=>{
   reads++;return {ok:true,status:200,json:async()=>({data:{savingSessions:{account:{hasJoinedCampaign:true,signedUpMeterPoint:{regionId:'A'},joinedEvents:[event]}}}})};
 }});
 await feed.refresh('fixture');assert.equal(feed.snapshot().events.length,1);
 t+=119999;await feed.refresh('fixture');assert.equal(reads,1);
 t++;await feed.refresh('fixture');assert.equal(reads,2);
});
test('paired path needs verified control and a single healthy Gateway topology',t=>{
 const {p,s}=setup(t);
 Object.assign(p.config,{powerUpStandalone:false,powerUpBatteryControl:true,marstekControlEnabled:true,
   marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true,enableIogEvidenceMvp:true,iogCtIncludesEv:true});
 Object.assign(p.applianceControl,{features:{cheapOvernightCharging:true,octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},iogHomeBatteryProtectionMode:'charge'});
 p.marstek={venusTransport:'local-api',gatewayFeed:{knownCount:1},controlSession:{qualified:true}};
 assert.ok(f.booking(p,t0,s.start));
 p.config.powerUpStandalone=true;assert.equal(f.booking(p,t0,s.start),undefined);
 p.config.powerUpStandalone=false;assert.ok(f.booking(p,t0,s.start));
 p.marstek.gatewayFeed.identityFault=true;assert.equal(f.booking(p,t0,s.start),undefined);
 p.marstek.gatewayFeed.identityFault=false;p.marstek.controlSession.externalHeld=true;
 assert.equal(f.booking(p,t0,s.start),undefined);
});
test('paired solar disagreement, lost meter, and inverter fallback cannot exceed the site plan',async t=>{
 const {p,registers}=setup(t);
 Object.assign(p.config,{powerUpStandalone:false,powerUpBatteryControl:true,marstekControlEnabled:true,
   marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true,enableIogEvidenceMvp:true,iogCtIncludesEv:true});
 Object.assign(p.applianceControl,{features:{cheapOvernightCharging:true,octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},iogHomeBatteryProtectionMode:'charge'});
 p.marstek={venusTransport:'local-api',gatewayFeed:{knownCount:1},controlSession:{qualified:true}};

 p.octopusState.lastSuccessfulPollMs=t0;
 const g={solarW:581,onlineCount:1,meterObservedAtMs:t0,aioPowerSource:'IR1702'};
 p.holidayPair={gateway:g};p.latestModel.pvPowerW=0;
 await h.reconcile(p);assert.equal(registers[59],1);
 assert.ok(registers[112]*60+581<=6000);
 g.meterObservedAtMs-=6000;await h.supervise(p);assert.equal(registers[59],0);
 g.meterObservedAtMs=t0;g.siteMeterSource='aio';assert.throws(()=>f.solar(p,t0));
 g.siteMeterSource='gateway';p.latestModel.pvPowerW=610;assert.equal(f.solar(p,t0),610);
});
test('paired holiday can pre-sell after correcting conflicting choices and releases on withdrawal',async t=>{
 const {p,registers,feed,s}=setup(t);
 Object.assign(p.config,{powerUpBatteryControl:true,marstekControlEnabled:true,powerUpAxle:true,
   marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true,enableIogEvidenceMvp:true,iogCtIncludesEv:true,
   eveningAgileProfitGuard:true,eveningImportTariff:s.buy,eveningAgileExportTariff:s.sell});
 p.axleState={checked:t0,rows:[]};p.axleNext=t0+H;
 p.octopusState.lastSuccessfulPollMs=t0;p.latestModel.pvPowerW=0;
 p.holidayPair={gateway:{solarW:0,onlineCount:1,meterObservedAtMs:t0,aioPowerSource:"IR1702"}};
 Object.assign(p.applianceControl,{features:{cheapOvernightCharging:true,octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},iogHomeBatteryProtectionMode:'charge'});
 p.marstek={venusTransport:'local-api',gatewayFeed:{knownCount:1},controlSession:{qualified:true}};
 await h.reconcile(p);assert.equal(registers[59],0);
 p.config.powerUpStandalone=false;
 await h.reconcile(p);assert.equal(registers[59],1);
 assert.equal(p.currentControlOwner('export').snapshot.holidayRefill.start,t0+H);
 feed.events=[];await h.supervise(p);assert.equal(registers[59],0);
});
