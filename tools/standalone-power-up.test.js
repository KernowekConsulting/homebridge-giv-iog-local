'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture');
const bonus=require('../lib/bonus-control'),direct=require('../lib/standalone-power-up');
const {GivHomeModbusPlatform}=require('../index');
const {decode}=require('../lib/power-up');
const profiles=['CH','CE','SA','SD','FA','FD','FG','ED'];
function make(t,prefix='CH',extra={},state={},now='2026-12-25T14:00:00Z'){
 const f=fixture(t,{serial:prefix+'2344G083',now,config:{powerUpStandalone:true,powerUpWholeHome:true,
   powerUpSiteLimitW:15900,octopusApiKey:'simulation',octopusAccountNumber:'simulation',enableBatteryCareCharging:false,
   maxBatteryChargePowerKw:prefix==='CE'?3:6,...extra},state});
 const {p}=f;
 p.updateIogQualification=GivHomeModbusPlatform.prototype.updateIogQualification.bind(p);
 Object.assign(p.config,{enableIogEvidenceMvp:false,iogCtIncludesEv:false});
 const start=Date.now(),end=start+3600000;
 const feed={at:start,events:[{start,end,up:true}]};
 p.powerUpFeed={snapshot:()=>feed};
 function sample(change={}){
   p.freeDirectMeter={at:Date.now(),serial:p.inverterSerial,soc:35,grid:-450,load:450,battery:0,...change};
   return p.freeDirectMeter;
 }
 sample();
 p.readPowerUpMeter=async()=>({...p.freeDirectMeter});
 const step=()=>bonus.reconcile(p,new Date(),p.currentCheapStateForStatusTiles(new Date()));
 return {...f,start,end,feed,sample,step,advance:ms=>t.mock.timers.tick(ms)};
}
for(const prefix of profiles)test(prefix+' standalone starts and restores original settings without IOG, Gateway or Venus',async t=>{
 const {p,step,writes,feed,registers}=make(t,prefix,{}, {94:100,95:400,111:75,116:80,20:1});
 assert(!p.applianceControl.features.octopusSmartWindows);
 await step();
 assert.equal(registers[96],1);
 assert.equal(p.currentControlOwner('charge').source,'Power Up');
 assert.equal(registers[116],100);
 feed.events=[];
 await step();
 assert(!p.currentControlOwner('charge'));
 assert.deepEqual([96,94,95,111,116,20].map(k=>registers[k]),[0,100,400,75,80,1]);
 assert(writes.every(([r])=>[20,94,95,96,111,116].includes(r)));
});

for(const [label,config] of Object.entries({
 disabled:{powerUpStandalone:false},partial:{powerUpWholeHome:false},unknownLimit:{powerUpSiteLimitW:undefined},
 oversized:{powerUpSiteLimitW:16000},dual:{marstekIntegrationEnabled:true},oldPaired:{powerUpBatteryControl:true},
 missingCredentials:{octopusApiKey:''},insufficient:{powerUpSiteLimitW:11000}
}))test('no standalone authority: '+label,async t=>{
 const f=make(t,'CE',config);
 await f.step();assert.deepEqual(f.writes,[]);
});
for(const [label,state] of Object.entries({
 external:{96:1},stored:{31:100,32:200},export:{59:1,56:1400,57:1500},paused:{318:1},
 wrongFamily:{0:0x3001},unknownFirmware:{21:0}
}))test('no mutation on '+label,async t=>{
 const f=make(t,'CH',{},state);
 if(label==='external')await f.step();else await assert.rejects(f.step());
 assert.deepEqual(f.writes,[]);
});
test('whole-home power budget, no EV confirmation never overrides smart slots',t=>{
 const {p,sample}=make(t);
 const ok=()=>bonus.nowDecision(p).free?.aioW;
 sample({grid:-2300,load:2300});assert.equal(ok(),6000);
 sample({grid:-2301,load:2301});assert(!ok());
 sample({grid:3000,load:2400,battery:5400});assert(!ok());
 p.config.powerUpNoEv=true;assert.equal(ok(),6000);
 p.applianceControl.features.octopusSmartWindows=true;assert(!ok());
 sample({grid:-100,load:500,battery:3000});assert(!ok());
});
test('no standalone writes on unqualified CT, stale feed, conflict, manual stop or emergency',async t=>{
 const {p,feed,sample,step,writes,end}=make(t);
 for(const change of [{grid:null},{grid:-30001},{serial:'other'},{at:Date.now()-6000},{at:Date.now()+1},
   {soc:100},{soc:null},{battery:NaN},{load:undefined},{load:-1},{grid:-15901}]){
  sample(change);await step();
 }
 sample();
 for(const at of [null,Date.now()-300000,Date.now()+1]){feed.at=at;await step();}
 feed.at=Date.now();feed.events.push({...feed.events[0],up:false});await step();feed.events.pop();
 p.emergencyInFlight=true;await step();p.emergencyInFlight=false;
 p.rememberStoppedOccurrence(p.controlOccurrence('Power Up',new Date(),new Date(end)));await step();
 assert.deepEqual(writes,[]);
});
test('meter failure just before enable restores the prestate without arming',async t=>{
 const {p,step,writes,registers}=make(t,'CE',{},{94:200,95:400,111:73,116:89});
 let reads=0;p.readPowerUpMeter=async()=>{if(++reads===2)throw Error('meter lost');return p.freeDirectMeter;};
 await step();
 assert.equal(reads,2);assert(!writes.some(([r,v])=>r===96&&v===1));
 assert.deepEqual([94,95,96,111,116].map(k=>registers[k]),[200,400,0,73,89]);
 assert(!p.currentControlOwner('charge'));
});
test('withdrawal as enable arrives triggers immediate verified cleanup',async t=>{
 const {p,feed,registers,step}=make(t);
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{await write(...args);if(args[0]===96&&args[1]===1)feed.events=[];};
 await step();assert.equal(registers[96],0);assert(!p.currentControlOwner('charge'));
});
test('actual automation loop hands over to Cheap Overnight at configured boundary',async t=>{
 const {p,registers,advance,sample}=make(t,'ED',{cheapStart:'23:30',cheapEnd:'05:30'}, {},'2026-12-25T22:45:00Z');
 await p.applyApplianceAutomation();
 assert.equal(registers[95],2330);assert.equal(p.currentControlOwner('charge').source,'Power Up');
 advance(45*60000);sample();
 await p.applyApplianceAutomation();
 assert.equal(p.currentControlOwner('charge')?.source,'Cheap Overnight');
 assert.equal(registers[95],530);
});
test('standalone Power Up needs no smart slot, withdrawal with idle EV cannot earn IOG',async t=>{
 const {p,feed,registers}=make(t,'CH',{enableOctopusSmartWindows:true,enableEvSmartWindowBatteryProtection:true,
   iogHomeBatteryProtectionMode:'charge',enableIogEvidenceMvp:true,iogCtIncludesEv:true});
 p.config.enableIogEvidenceMvp=p.config.iogCtIncludesEv=true;
 p.octopusState.dispatches=[{start:new Date(Date.now()-60000),end:new Date(Date.now()+600000)}];
 await p.applyApplianceAutomation();assert.equal(p.currentControlOwner('charge')?.source,'Power Up');
 feed.events=[];await p.applyApplianceAutomation();assert.equal(registers[96],0);
 assert(!p.octopusState.qualification?.active);assert(!p.currentControlOwner('charge'));
});
test('standalone does not override IOG pause policy or invent grace',async t=>{
 const f=make(t,'CH',{enableOctopusSmartWindows:true,enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'pauseDischarge'});
 for(const s of [{smartActive:true},{smartActive:true,graceActive:true}])assert(!bonus.decision(f.p,Date.now(),s).free);
 assert(!f.p.octopusState.qualification?.active);
});
test('Power Up feed authentication works without an IOG device',async t=>{
 const {p}=make(t);let hits=0;
 p.getOctopusToken=async()=> 'simulation';
 p.powerUpFeed={refresh:async token=>{assert.equal(token,'simulation');hits++}};
 await Promise.all([direct.refresh(p),direct.refresh(p)]);assert.equal(hits,1);
});
for(const prefix of ['CH','CE','ED'])test(prefix+' two joined hours with overload, missing CT and restoration',async t=>{
 const {p,registers,writes,start,end,advance,sample,step}=make(t,prefix);
 const events=[start,end].map((at,i)=>({eventId:String(i),startAt:new Date(at).toISOString(),endAt:new Date(at+3600000).toISOString(),eventType:'TURN_UP'}));
 const data=decode({data:{savingSessions:{account:{hasJoinedCampaign:true,signedUpMeterPoint:{regionId:'x'},joinedEvents:events}}}},start);
 p.powerUpFeed={snapshot:()=>data};
 let owner,run=0;
 for(let sec=0;sec<=7200;sec+=3){
  if(!(sec%120))data.at=Date.now();
  const fault=sec===1200||sec===4800;
  const charging=registers[96]===1,draw=charging?p.applianceControl.maxBatteryChargePowerKw*1000:0;
  const load=400+(sec*37%1400);
  sample({grid:sec===1200?-15901:-load-draw,load,battery:-Math.floor(draw*0.94),at:Date.now()-(sec===4800?6000:0)});
  await step();
  assert.equal(registers[96],fault||sec>=7170?0:1,String(sec));
  if(registers[96])run++;
  if(sec===3597)owner=p.currentControlOwner('charge').id;
  if(sec===3600)assert.equal(p.currentControlOwner('charge').id,owner);
  advance(3000);
 }
 assert.equal(run,2388);assert.equal(writes.filter(([r,v])=>r===96&&v===1).length,3);
});

test('no hardware polling outside a joined session or during competing transport and emergency work',async t=>{
 const {p,feed,advance}=make(t);let hits=0;
 p.readPowerUpMeter=async()=>{hits++;return p.freeDirectMeter;};
 advance(3500);feed.events[0].up=false;await direct.meter(p);
 feed.events[0].up=true;
 for(const k of ['pollInFlight','commandIntentPending','commandTransportInFlight','emergencyInFlight','capabilityDiscoveryInFlight']){
  p[k]=true;await direct.meter(p);p[k]=false;
 }
 assert.equal(hits,0);
 await Promise.all([direct.meter(p),direct.meter(p)]);assert.equal(hits,1);
 advance(3000);await direct.meter(p);assert.equal(hits,2);
 p.powerUpClosed=true;advance(3000);await direct.meter(p);assert.equal(hits,2);
});
test('recovery from meter loss goes through fresh evidence and respects a subsequent user stop',async t=>{
 const {p,registers,advance,sample,step,writes}=make(t,'ED');
 await step();advance(6100);bonus.cancelIfUnsafe(p);await new Promise(r=>setImmediate(r));
 assert.equal(registers[96],0);
 sample();await step();assert.equal(registers[96],1);
 await p.cleanupOwnedControl('charge','user stop',p.currentControlOwner('charge').id,true);
 advance(8000);sample();await step();assert.equal(registers[96],0);
 assert.equal(writes.filter(([r,v])=>r===96&&v===1).length,2);
});
test('30,000 seeded home, EV, solar, site limit and telemetry combinations stay within the projected budget',t=>{
 const {p,sample}=make(t);
 let seed=414,issued=0;
 const draw=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let i=0;i<30000;i++){
  const limit=p.config.powerUpSiteLimitW=500+draw(15401);
  const max=500+draw(10501);p.applianceControl.maxBatteryChargePowerKw=p.config.maxBatteryChargePowerKw=max/1000;
  const ev=draw(3)>0?7400:0;p.config.powerUpNoEv=ev===0;
  const load=draw(15001),pv=draw(8001),discharge=draw(5001),age=draw(7400);
  sample({grid:pv+discharge-load,load,battery:discharge,at:Date.now()-age});
  const grant=bonus.nowDecision(p).free;
  if(grant){
    issued++;
    assert(age<6000);assert.equal(grant.venusW,0);assert(grant.aioW>=max);
    assert(load+grant.aioW+ev+200<=limit);
  }
 }
 assert(issued>500);
});

test('actual inverter decoder preserves import, discharge, load, SOC and responder identity',async t=>{
 const f=make(t,'SA'),{p}=f;
 const {DirectLocalReadOnlyClient}=require('../lib/direct-modbus-client');
 const {IR_INDEX:i}=require('../lib/evidence-led-constants');
 const words=Array(60).fill(0);
 words[i.GRID_SIGNED_POWER]=65536-1200;words[i.BATTERY_SIGNED_POWER]=360;
 words[i.SOC]=27;words[i.LOAD_POWER]=1560;
 t.mock.method(DirectLocalReadOnlyClient.prototype,'readInputRegisters',async()=>({values:words,inverterSerial:p.inverterSerial}));
 assert.deepEqual(await GivHomeModbusPlatform.prototype.readPowerUpMeter.call(p),
  {serial:p.inverterSerial,grid:-1200,load:1560,battery:360,soc:27});
});
test('Power Up shares the IOG token without a second login or changing qualification',async t=>{
 const {p}=make(t,'CE',{enableOctopusSmartWindows:true});
 p.octopusState.token='fixture';p.octopusState.tokenRetrievedAt=Date.now();
 const expected=JSON.stringify(p.octopusState);
 let reads=0;p.getOctopusToken=()=>assert.fail('duplicate login');
 p.powerUpFeed={refresh:async token=>{assert.equal(token,'fixture');reads++;}};
 await direct.refresh(p);assert.equal(reads,1);assert.equal(JSON.stringify(p.octopusState),expected);
});
for(const [prefix,model,fw] of [['CE',0x3002,212],['CH',0x8002,616],['CH',0x8003,616],['SA',0x2002,303],['ED',0x2003,915]])
 test(prefix+' alternate supported model '+model.toString(16),async t=>{
  const f=make(t,prefix,{},{0:model,21:fw});
  await f.step();assert.equal(f.registers[96],1);
  f.feed.events=[];await f.step();assert.equal(f.registers[96],0);
 });
test('real automation restarts from an active journal without issuing another enable and stops on lost authority',async t=>{
 const f=make(t,'CE');await f.step();
 const next=f.restart();
 next.powerUpFeed={snapshot:()=>null};
 await next.applyApplianceAutomation();
 assert.equal(f.registers[96],0);assert(!next.currentControlOwner('charge'));
 assert.equal(f.writes.filter(([r,v])=>r===96&&v===1).length,1);
});
