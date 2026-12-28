'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture');
const opt=require('../lib/agile-optimisation');
const {observe,forecast,plan,MIN,HALF,HOUR}=require('../lib/agile-opportunity');
const now='2026-12-25T17:00:00Z',at=Date.parse(now);
const config={enableEveningExcessExport:true,eveningAgileProfitGuard:true,optimiserMode:'aggressive',
 eveningExportStartTime:'21:30',eveningExportSlotMinutes:15,eveningExportPowerKw:6,eveningExportReserveSoc:12,
 eveningExportMarginSoc:2,batteryCapacityKwh:13.5,maxBatteryExportPowerKw:6,maxGridExportPowerKw:6,
 eveningAgileExportTariff:'E-1R-AGILE-OUTGOING-19-05-13-A',eveningImportTariff:'E-1R-IOG-SMB-FIX-12M-26-03-23-A'};
const rules={power:6,eta:.86,capacity:13.5,peak:32.688,margin:0,eco:4,eveningFloor:12,reserve:14,step:15,
 replace:7.619/.86,floor:7.619/.86,evening:at+9*HALF,night:at+13*HALF};
const slots=(prices=[55])=>Array.from({length:13},(_,i)=>({a:at+i*HALF,b:at+(i+1)*HALF,price:prices[i]??4,kw:.5,upper:.6}));
function setup(t,state={},serial=undefined){
  const f=fixture(t,{now,config,state,serial}),p=f.p;
  function prepare(p){
    p.eveningExcessExportArmed=true;
    p.persistEveningExcessExportMemory=()=>{};
    p.opportunityPrices={at,key:opt.settings(p,at).key,buy:7.619,sell:slots(),daytime:[{a:at,b:rules.night,price:32.688}]};
    p.opportunityFetch=true; // isolated device and supplier fixtures
    Object.assign(p.latestModel,{socPercent:60,gridImportPowerW:0,gridExportPowerW:0,batteryChargePowerW:0});
    sample(p);
  }
  prepare(p);
  return {...f,prepare};
}
function sample(p,changes={}){
  Object.assign(p.latestModel,changes);
  p.health.lastSuccessAt=new Date();
  p.marstekAioEvidence={observedAtMs:Date.now(),serial:p.inverterSerial,identityVerified:true};
  opt.record(p,Date.now());
}
test('earlier price may mean wait, partial sale or full sale',()=>{
 const q=slots([43,79]);
 assert.equal(plan(rules,q,at,35).end,undefined);
 assert.ok(plan(rules,q,at,50).end<at+28*MIN);
 assert.equal(plan(rules,q,at,90).end,at+28*MIN);
 assert.equal(plan(rules,slots([43]),at,40).end,at+28*MIN);
 assert.ok(plan(rules,q,at,50).target>14);
});
test('learning responds to a new day, prolonged change, single spike and missing samples',()=>{
 const m={};
 for(let d=14;d>=1;d--)for(let i=0;i<150;i++)observe(m,at-d*24*HOUR+i*MIN,250);
 for(let i=-60;i<=0;i++)observe(m,at+i*MIN,400);
 const quiet=forecast(m,at,slots())[1].kw;
 assert.ok(quiet<.4&&m.history.length>30);
 observe(m,at+MIN,7200);
 assert.ok(!plan(rules,forecast(m,at+MIN,slots()),at+MIN,90).end);
 for(let i=2;i<=8;i++)observe(m,at+i*MIN,400);
 assert.ok(forecast(m,at+8*MIN,slots())[1].kw<.5);
 for(let i=9;i<=26;i++)observe(m,at+i*MIN,3800);
 assert.ok(forecast(m,at+26*MIN,slots())[1].kw>1.5);
 assert.throws(()=>forecast(m,at+30*MIN,slots()));
});
test('actual daytime and overnight tariff required, reject missing rates',async t=>{
 const {p}=setup(t);
 const s=opt.settings(p,at);
 const row=(a,b,v)=>({valid_from:new Date(a).toISOString(),valid_to:new Date(b).toISOString(),value_inc_vat:v});
 const answer=results=>({ok:true,json:async()=>({results,count:results.length,next:null})});
 const mock=async url=>answer(url.includes('OUTGOING')?slots().map(r=>row(r.a,r.b,r.price)):
    url.includes('/night-')?[row(s.start,s.end,7.619)]:url.includes('/day-')?[row(at,s.start,32.688)]:[]);
 p.opportunityPrices=await opt.prices(s,at,mock);
 assert.equal(opt.decide(p,at).peak,32.688);
 assert.equal(opt.decide(p,at).floor,7.619/.86);
 await assert.rejects(opt.prices(s,at,u=>u.includes('/day-')?answer([]):mock(u)));
 p.opportunityPrices.daytime[0].price=57;
 assert.equal(opt.decide(p,at).end,undefined);
});
test('full platform starts a bounded AIO slot, pauses on lost meter, resumes only with new evidence',async t=>{
 const {p,registers,writes}=setup(t);
 await p.applyApplianceAutomation();
 assert.equal(registers[59],1);
 assert.equal(registers[292],1728);
 assert.equal(registers[293],14);
 t.mock.timers.tick(MIN);
 await p.applyApplianceAutomation();
 assert.equal(registers[59],0);
 assert.equal(p.controlLedger.agileRun.retry,true);
 sample(p,{socPercent:30});
 await opt.reconcile(p);
 assert.equal(registers[59],0);
 for(let k=1;k<=2;k++){t.mock.timers.tick(30000);sample(p);await p.applyApplianceAutomation();}
 assert.equal(registers[59],1);
 assert.ok(registers[292]<1728);
 assert.equal(writes.filter(([r,v])=>r===59&&v===1).length,2);
 const owner=p.currentControlOwner('export');
 assert.equal(owner.snapshot.agileOpportunity.attempts,2);
 sample(p,{loadPowerW:7100});
 await p.applyApplianceAutomation();
 assert.equal(registers[59],0);
});
test('verified interruptions survive restart, never repeat an old duration or ignore explicit Off',async t=>{
 const {p,registers,restart,prepare}=setup(t);
 await opt.reconcile(p);
 t.mock.timers.tick(5*MIN);
 await opt.supervise(p);
 const next=restart();prepare(next);
 await opt.reconcile(next);assert.equal(registers[59],0);
 for(let i=0;i<2;i++){t.mock.timers.tick(30000);sample(next);}
 await opt.reconcile(next);assert.equal(registers[59],1);
 assert.equal(next.currentControlOwner('export').snapshot.agileOpportunity.attempts,2);
 next.eveningExcessExportArmed=false;
 await next.cleanupApplianceCommandFamily('export','manual cancel');
 assert.equal(next.controlLedger.agileRun.retry,false);
 next.eveningExcessExportArmed=true;t.mock.timers.tick(2*MIN);sample(next);
 await opt.reconcile(next);assert.equal(registers[59],0);
});
test('stale or withdrawn authority never enables the inverter during delayed writes',async t=>{
 const {p,registers}=setup(t);
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{await write(...args);p.octopusState.dispatches=[{start:new Date(at),end:new Date(at+HALF)}];};
 await assert.rejects(opt.reconcile(p),/cancelled/);
 assert.equal(registers[59],0);
 await p.recoverControlLifecycle();
 assert.equal(p.currentControlOwner('export'),null);
});
test('priority change during export yields immediately to Axle',async t=>{
 const {p,registers}=setup(t);p.config.powerUpAxle=true;
 await opt.reconcile(p);assert.equal(registers[59],0);
 p.axleState={checked:at,rows:[]};
 await opt.reconcile(p);assert.equal(registers[59],1);
 p.axleState.rows.push({from:at+HOUR,to:at+2*HOUR});
 await opt.supervise(p);assert.equal(registers[59],0);
 await opt.reconcile(p);assert.equal(registers[59],0);
});
test('protect manual schedules, including stored times and charge/pause mode',async t=>{
 for(const [r,v] of [[282,1600],[96,1],[318,1]]){
  await t.test(String(r),async t=>{
   const {p,writes}=setup(t,{[r]:v});
   await assert.rejects(opt.reconcile(p));assert.deepEqual(writes,[]);
  });
 }
});
test('only a configured single AIO with fresh evidence can start',async t=>{
 const {p,writes}=setup(t);
 for(const [object,k,v] of [[p.config,'optimiserMode','off'],[p.config,'eveningAgileProfitGuard',false],
   [p.config,'powerUpParallel',true],[p.config,'powerUpStandalone',true],[p.config,'powerUpAxle',true],
   [p.config,'eveningProfitMarginPence',35],[p.opportunityPrices,'at',at-15*MIN],
   [p,'manualPauseIntent',1],[p,'emergencyInFlight',true],[p.latestModel,'socPercent',14],
   [p.latestModel,'pvPowerW',1000],[p.octopusState,'earlyTerminationGraceUntil',new Date(at+MIN)],
   [p.octopusState,'qualification',{active:true,endMs:at+MIN}],
   [p.octopusState,'dispatches',[{start:new Date(at),end:new Date(at+HALF)}]]]){
   const old=object[k];object[k]=v;
   await opt.reconcile(p);assert.equal(writes.length,0,k);
   object[k]=old;
 }
 p.config.holidayEnabled=true;p.config.holidayFrom='2026-12-24';p.config.holidayThrough='2026-12-26';
 await opt.reconcile(p);assert.equal(writes.length,0);
});
test('10,000 variable demand, prices, capacity and recovery horizons',()=>{
 let seed=701,yes=0;
 const random=()=>((seed=seed*16807%2147483647)/2147483647);
 for(let i=0;i<10000;i++){
  const now=at+Math.floor(random()*HALF),soc=random()*100;
  const s={...rules,power:1+random()*5,capacity:3+random()*20,margin:random()*4,deadline:now+random()*HOUR};
  const rows=slots().map((r,j)=>{const kw=random()*4;return {...r,price:random()*(j?65:110)-5,kw,upper:kw+random()};});
  const result=plan(s,rows,now,soc);
  if(!result.end)continue;
  yes++;
  assert.ok(result.end<=Math.min(s.deadline,at+HALF)-2*MIN&&result.end>=now+MIN);
  assert.ok(result.target>=s.reserve&&result.target<soc);
  assert.ok(result.minimumPence>0&&result.price>s.peak+s.margin&&result.price>s.floor);
 }
 assert.ok(yes>100);
});
test('measured site flows, interruption, two distinct new samples and capped restarts',async t=>{
 const {p,writes,registers,logs}=setup(t);
 Object.assign(p.config,{marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true,marstekSiteAioReserve:25});
 function site(grid=0){
   const ts=Date.now();
   p.holidayPair={gateway:{meterObservedAtMs:ts,unitsObservedAtMs:ts,topologyObservedAtMs:ts,
     aioPowerSource:'IR1702',onlineCount:1,units:[{socPercent:60}],gridExportW:grid,solarW:0,householdLoadW:700,aioDischargeW:grid+500},
     venus:{observedAtMs:ts,identityQualified:true,acDirectionQualified:true,acDischargeW:200}};
   sample(p);
 }
 site();await opt.reconcile(p);assert.equal(registers[293],27);
 for(let attempt=1;attempt<=3;attempt++){
   assert.equal(registers[59],1);
   t.mock.timers.tick(10000);site(5400);t.mock.timers.tick(10000);site(5400);
   p.holidayPair=null;await opt.supervise(p);assert.equal(registers[59],0);
   assert.equal(p.controlLedger.agileRun.attempts,attempt);
   const result=JSON.parse(logs.filter(x=>x[1]==='interrupted').at(-1)[2]);
   assert.equal(result.coveredMs,10000);assert.equal(result.measuredKwh,.015);
   t.mock.timers.tick(10000);site();site();await opt.reconcile(p);assert.equal(registers[59],0);
   t.mock.timers.tick(10000);site();await opt.reconcile(p);
 }
 assert.equal(registers[59],0);
 assert.equal(writes.filter(([r,v])=>r===59&&v===1).length,3);
});
test('no retry after external edits, price collapse or reserve reached',async t=>{
 for(const why of ['external','price','reserve']){
  await t.test(why,async t=>{
   const {p,registers,writes}=setup(t);
   await opt.reconcile(p);
   if(why==='external')registers[112]=25;
   const n=writes.length;
   t.mock.timers.tick(MIN);await opt.supervise(p);
   if(why==='price')p.opportunityPrices.sell[0].price=0;
   for(let k=0;k<2;k++){t.mock.timers.tick(10000);sample(p,{socPercent:why==='reserve'?14:65});}
   await opt.reconcile(p);
   assert.equal(writes.slice(n).filter(([r,v])=>r===59&&v===1).length,0);
   if(why==='external'){assert.equal(writes.length,n);assert.equal(registers[112],25);}
  });
 }
});
test('pre-empts for a newly announced smart slot, grace, joined Power Up or stale IOG',async t=>{
 for(const why of ['smart','grace','free','stale']){
  await t.test(why,async t=>{
   const {p,registers}=setup(t);
   await opt.reconcile(p);assert.equal(registers[59],1);
   if(why==='smart')p.octopusState.dispatches=[{start:new Date(at+5*MIN),end:new Date(at+HALF)}];
   if(why==='grace')p.octopusState.earlyTerminationGraceUntil=new Date(at+MIN);
   if(why==='free')p.powerUpFeed={snapshot:()=>({at,events:[{start:at,end:at+HALF,up:true}]})};
   if(why==='stale')p.applianceControl.features.octopusSmartWindows=true;
   await opt.supervise(p);assert.equal(registers[59],0);
  });
 }
});
test('evening handover, manual control and Cheap Overnight remain independent',async t=>{
 const {p,registers}=setup(t);
 await opt.reconcile(p);assert.equal(registers[59],1);
 t.mock.timers.tick(9*HALF);sample(p);
 await p.recoverControlLifecycle();
 assert.equal(registers[59],0);assert.equal(await opt.reconcile(p),false);
 await p.startTimedExportCommand({displayName:'Export 30',minutes:30});
 await opt.supervise(p);assert.equal(registers[59],1);
 t.mock.timers.tick(4*HALF);sample(p);
 await p.applyApplianceAutomation();
 assert.equal(registers[59],0);assert.equal(registers[96],1);
 assert.equal(p.currentControlOwner('charge').source,'Cheap Overnight');
});
test('core profiles keep existing evening control and never acquire early slots',async t=>{
 const {p,writes}=setup(t,{},'CE2344G083');
 await opt.reconcile(p);assert.deepEqual(writes,[]);
});
test('sustains a profitable export through SOC ticks and fresh quotes without repeated starts',async t=>{
 const {p,registers,writes}=setup(t);
 p.opportunityPrices.sell[10].price=18;
 await p.applyApplianceAutomation();
 for(let m=1;m<28;m++){
   t.mock.timers.tick(MIN);
   if(m%10===0)p.opportunityPrices.at=Date.now();
   sample(p,{socPercent:60-Math.ceil(m*.8),gridExportPowerW:5300,batteryDischargePowerW:6140});
   await p.applyApplianceAutomation();
   assert.equal(registers[59],1,'minute '+m);
 }
 t.mock.timers.tick(MIN);sample(p);
 await p.applyApplianceAutomation();
 assert.equal(registers[59],0);
 assert.equal(writes.filter(([r,v])=>r===59&&v===1).length,1);
 assert.equal(p.controlLedger.agileRun.retry,false);
});
test('a lost activation reply needs verified cleanup, two fresh samples and new authority',async t=>{
 const {p,registers,writes}=setup(t);
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(r,v,...args)=>{
   if(r===59&&v===1)throw Error('no response');
   await write(r,v,...args);
 };
 await assert.rejects(opt.reconcile(p),/no response/);
 p.writeDirectRegister=write;
 await p.recoverControlLifecycle();
 assert.equal(registers[59],0);
 assert.ok(writes.some(([r,v])=>r===59&&v===0));
 assert.equal(p.controlLedger.agileRun.retry,true);
 t.mock.timers.tick(MIN);sample(p);
 await opt.reconcile(p);assert.equal(registers[59],0);
 t.mock.timers.tick(10000);sample(p);await opt.reconcile(p);
 assert.equal(registers[59],1);
 assert.equal(p.currentControlOwner('export').snapshot.agileOpportunity.attempts,2);
});
test('preserves eligibility for later evening sales and adapts to a price change',()=>{
 const rows=slots([43]);rows[10].price=42;
 assert.equal(plan(rules,rows,at,96).reason,'protect evening eligibility');
 rows[0].price=85;
 assert.ok(plan(rules,rows,at,96).end);
 // One percentage point lower, a one-minute interruption risks losing a later sale.
 assert.equal(plan(rules,rows,at,95).reason,'later sale at risk');
});
test('joined session calendar stays fresh during early sales without changing idle polling elsewhere',async t=>{
 const {p}=setup(t);
 p.applianceControl.octopusAccountNumber='test';
 let calls=0;
 const feed=require('../lib/power-up').createFeed(p,{end:Infinity,request:async()=>{
   calls++;
   return {ok:true,status:200,json:async()=>({data:{savingSessions:{account:{
     hasJoinedCampaign:true,signedUpMeterPoint:{regionId:'A'},joinedEvents:[]}}}})};
 }});
 for(let i=0;i<7;i++){
   await feed.refresh('test');
   assert.ok(Date.now()-feed.snapshot().at<5*MIN);
   t.mock.timers.tick(MIN);
 }
 assert.equal(calls,4);
 p.config.optimiserMode='off';
 t.mock.timers.tick(MIN);await feed.refresh('test');
 t.mock.timers.tick(10*MIN);await feed.refresh('test');
 assert.equal(calls,5);
});
test('identical prices and SOC, ten quiet days cannot override today’s sustained demand',()=>{
 const history={};
 for(let day=10;day>=1;day--)for(let i=-60;i<390;i++)observe(history,at+(i-1440*day)*MIN,400);
 const decisions=[400,1400,3000,4400,6100].map(watts=>{
   const memory=structuredClone(history);
   for(let i=-60;i<=0;i++)observe(memory,at+i*MIN,i>-16?watts:400);
   const rows=forecast(memory,at,slots([43,79]));
   const choice=plan(rules,rows,at,50);
   return choice.end?(choice.end-at)/MIN:0;
 });
 assert.deepEqual(decisions,[15,12,3,0,0]);
});

function learn(p){
 // The fixture already recorded its first live sample. Replay the preceding minutes in order.
 p.opportunityDemand={history:[]};
 for(let i=15;i>=0;i--)observe(p.opportunityDemand,at-i*MIN,500);
}
test('Standard protects demand, Aggressive sells through it only above the avoided import price',()=>{
 const ordinary={...rules,mode:'standard'},bold={...rules,mode:'aggressive'};
 const high=slots([43]),low=slots([22]);
 assert.ok(plan(ordinary,low,at,90).end);
 assert.ok(!plan(ordinary,high,at,40).end);
 assert.ok(!plan(bold,low,at,40).end);
 assert.ok(plan(bold,high,at,40).end);
 assert.ok(!plan({...bold,peak:43},high,at,40).end);
 for(const mode of ['standard','aggressive']){
   assert.ok(!plan({...rules,mode},slots([rules.floor]),at,100).end);
   assert.ok(!plan({...rules,mode},slots([15,40,50,60,70]),at,70).end);
 }
});
test('Standard waits for live evidence and yields when the house or the calendar changes',async t=>{
 for(const why of ['house','trip','IOG','Cheap Overnight','Axle','stop','feed lost']){
  await t.test(why,async t=>{
   const {p,registers}=setup(t);
   p.config.optimiserMode='standard';
   p.opportunityPrices.sell[0].price=18;
   await opt.reconcile(p);assert.equal(registers[59],0);
   learn(p);await opt.reconcile(p);assert.equal(registers[59],1);
   assert.ok(registers[293]>=40);
   t.mock.timers.tick(10000);
   sample(p,{loadPowerW:why==='house'?5000:500});
   if(why==='trip')Object.assign(p.config,{holidayEnabled:true,holidayFrom:'2026-12-24',holidayThrough:'2026-12-26'});
   if(why==='IOG')p.octopusState.dispatches=[{start:new Date(at),end:new Date(at+HALF)}];
   if(why==='Cheap Overnight')p.currentCheapStateForStatusTiles=()=>({cheapActive:true});
   if(why==='Axle')p.config.powerUpAxle=true;
   if(why==='stop')p.emergencyInFlight=true;
   if(why==='feed lost')p.config.powerUpStandalone=true;
   await opt.supervise(p);assert.equal(registers[59],0);
  });
 }
});
test('a verified booking can release later sale capacity but never the household reserve',()=>{
 const refill={start:at+HOUR,end:at+2*HOUR,kw:6};
 const r={...rules,mode:'standard'},quotes=slots([14,4,4,4,20,23,22]);
 assert.ok(!plan(r,quotes,at,85).end);
 const extra=plan({...r,refill,deadline:refill.start},quotes,at,85);
 assert.ok(extra.end&&extra.target>=Math.ceil(14+6.5*.6*100/(13.5*Math.sqrt(.86))));
 assert.ok(extra.end<=refill.start-2*MIN);
});
test('20,000 mixed tariff and demand plans preserve the guard, horizon and reserves',()=>{
 let seed=13,starts=0;
 const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 for(let i=0;i<20000;i++){
  const mode=i%2?'standard':'aggressive',soc=5+95*rand(),now=at+Math.floor(rand()*HALF);
  const s={...rules,mode,deadline:now+rand()*HOUR,peak:15+45*rand(),capacity:5+18*rand()};
  const rows=slots().map((x,j)=>({...x,price:rand()*(j?35:85)-6,kw:.05+rand()*.6,upper:.7+rand()*.5}));
  const d=plan(s,rows,now,soc);
  if(!d.end)continue;
  starts++;
  assert.ok(d.minimumPence>0&&d.price>s.floor&&d.target>=s.reserve&&d.target<soc);
  assert.ok(d.end<=Math.min(s.deadline,rows[0].b)-2*MIN);
  if(mode==='standard'||d.price<=s.peak){
   const held=rows.reduce((n,r)=>n+r.upper*(r.b-Math.max(now,r.a))/HOUR,0);
   assert.ok((d.target-s.reserve)*s.capacity*Math.sqrt(s.eta)/100>=held-1e-8);
  }
 }
 assert.ok(starts>1000);
});
test('morning sales need an eligible joined session and stop on withdrawal',async t=>{
 const {p,registers}=setup(t);
 // Advance the fixture to the following morning.
 t.mock.timers.tick(16*HOUR);
 const now=Date.now(),start=now+HOUR;
 Object.assign(p.config,{optimiserMode:'standard',powerUpStandalone:true,powerUpWholeHome:true,
   powerUpNoEv:true,powerUpSiteLimitW:15900,powerUpOptimise:true});
 Object.assign(p.applianceControl,{octopusApiKey:'test',octopusAccountNumber:'test',maxBatteryChargePowerKw:6});
 let events=[];
 p.powerUpFeed={snapshot:()=>({at:now,events})};
 assert.throws(()=>opt.settings(p,now));
 events=[{start,end:start+HOUR,up:true}];
 const s=opt.settings(p,now);
 assert.equal(s.refill.start,start);
 p.opportunityPrices={key:s.key,at:now,buy:7.619,daytime:[{a:now,b:s.start,price:32.688}],
   sell:Array.from({length:(s.start-now)/HALF},(_,i)=>({a:now+i*HALF,b:now+(i+1)*HALF,price:i===0?20:3}))};
 for(let i=15;i>0;i--)observe(p.opportunityDemand,now-i*MIN,220);
 sample(p,{socPercent:97,loadPowerW:220});
 await opt.reconcile(p);assert.equal(registers[59],1);
 events=[];
 await opt.supervise(p);assert.equal(registers[59],0);
});
test('the trip replaces the daily plan only for its selected dates',async t=>{
 const {p,registers}=setup(t);
 Object.assign(p.config,{holidayEnabled:true,holidayFrom:'16:00 25/12/2026',holidayThrough:'17:05 25/12/2026'});
 await opt.reconcile(p);assert.equal(registers[59],0);
 t.mock.timers.tick(5*MIN);sample(p);
 await opt.reconcile(p);assert.equal(registers[59],1);
 assert.equal(opt.owned(p.currentControlOwner('export')).mode,'aggressive');
});
