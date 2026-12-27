'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture');
const guard=require('../lib/agile-profit-guard');
const config={enableEveningExcessExport:true,eveningAgileProfitGuard:true,
 eveningAgileExportTariff:'E-1R-AGILE-OUTGOING-19-05-13-J',eveningImportTariff:'E-1R-IOG-VAR-26-01-01-J'};
const now='2026-12-25T22:14:00Z',at=Date.parse(now),H=1800000;
const row=(a,b,v)=>({valid_from:new Date(a).toISOString(),valid_to:b===null?null:new Date(b).toISOString(),value_inc_vat:v});
const answer=results=>({ok:true,json:async()=>({results,count:results.length,next:null})});
function setup(t,serial='CH2344G083'){
 const f=fixture(t,{now,config,serial});
 const p=f.p;p.eveningExcessExportArmed=true;p.latestModel.socPercent=99;
 p.persistEveningExcessExportMemory=()=>{};
 const s=guard.settings(p,at);
 const quote=(price=10,cost=7.9)=>p.eveningPrices={at,key:s.key,buy:cost,sell:[{a:at-at%H,b:at-at%H+H,price}]};
 return {...f,s,quote,plan:(state={})=>p.evaluateEveningExcessExport(p.latestModel,state,new Date())};
}
test('real EEE ladder stays in charge of eligibility, ordinary users unchanged',t=>{
 const {plan,p,quote}=setup(t);
 assert.equal(plan(),null);
 quote(7);assert.equal(plan(),null);
 quote(10);assert.equal(plan().end.toISOString(),'2026-12-25T22:28:00.000Z');
 for(const k of ['smartActive','graceActive','cheapActive'])assert.equal(plan({[k]:true}),null);
 p.latestModel.socPercent=12;assert.equal(plan(),null);
 p.latestModel.socPercent=99;p.config.eveningAgileProfitGuard=false;quote(-1);
 assert.equal(plan().minutes,30);
});
test('rate provenance, import spikes, missing intervals, duplicate and malformed data',async t=>{
 const {p,s,plan}=setup(t);
 const exportRows=[3,2,1].map(i=>row(s.start-H*i,s.start-H*(i-1),10));
 const request=async url=>answer(url.includes('AGILE')?exportRows:[row(s.start,s.start+H,7),row(s.start+H,s.end,9)]);
 p.eveningPrices=await guard.load(s,at,request);
 assert.equal(p.eveningPrices.buy,9);assert.equal(plan(),null);
 for(const rows of [[],exportRows.slice(1),[...exportRows,exportRows[0]], [row(s.start,s.end,null)],[row(s.start,s.end,'9')],[row(s.start,s.end,Infinity)]]){
  assert.throws(()=>guard.covers(rows,s.start-3*H,s.start,true));
 }
 await assert.rejects(guard.load(s,at,async()=>({ok:false,status:429})));
 await assert.rejects(guard.load(s,at,async()=>({ok:true,json:async()=>({results:[],count:1,next:'more'})})));
 for(const bad of [{eveningImportTariff:'E-1R-IOG-VAR-26-01-01-B'},{eveningAgileExportTariff:''},{eveningProfitMarginPence:-1},{eveningEfficiencyPercent:0}]){
  assert.throws(()=>guard.settings({...p,config:{...config,...bad}},at));
 }
});
test('IOG night fallback only with explicit overnight hours including both clock changes',async t=>{
 const {p}=setup(t);
 for(const [date,hours] of [['2026-03-28',5],['2026-10-24',7],['2026-12-26',6]]){
  const ts=+new Date(date+'T23:00:00'),s=guard.settings(p,ts);
  assert.equal(s.end-s.start,hours*3600000);
  const mock=async url=>answer(url.includes('AGILE')?[row(ts,s.start,10)]:url.includes('/night-')?[row(ts,null,7.619)]:[]);
  assert.equal((await guard.load(s,ts,mock)).buy,7.619);
  await assert.rejects(guard.load({...s,end:s.end+60000},ts,mock));
 }
});
test('stale, future, changed or failed quotes cannot authorise export',t=>{
 const {p,quote,plan}=setup(t);
 for(const change of [{at:at-900000},{at:at+1},{key:'other'},{error:'offline'}]){
   Object.assign(quote(),change);assert.equal(plan(),null);
 }
});
test('stress prices, margins, efficiencies and all seconds in the half hour',t=>{
 const {p}=setup(t);
 for(let second=0;second<1800;second++){
  const time=at-at%H+second*1000;
  for(const efficiency of [78,86,100]){
   for(const margin of [0,.5]){
    Object.assign(p.config,{eveningEfficiencyPercent:efficiency,eveningProfitMarginPence:margin});
    const s=guard.settings(p,time);
    for(const delta of [-10,-.00001,0,.00001,20]){
     const price=7.9*100/efficiency+margin+delta;
     p.eveningPrices={at:time,key:s.key,buy:7.9,sell:[{a:time-time%H,b:time-time%H+H,price}]};
     const end=guard.limit(p,new Date(time),new Date(time+3600000));
     assert.equal(Boolean(end),delta>0&&second<=1620);
     if(end)assert.ok(+end+120000<=time-time%H+H);
    }
   }
  }
 }
});
for(const prefix of ['CH','CE','SA','SD','FA','FD','FG','ED']){
 test(prefix+' guarded automatic export ends before the price changes',async t=>{
  const {p,quote,plan,registers}=setup(t,prefix+'2344G083');quote();
  const e=plan();
  await p.startTimedExportCommand({displayName:guard.SOURCE,minutes:e.minutes},{automatic:true,label:guard.SOURCE,startDate:e.start,endDate:e.end});
  assert.equal(registers[59],1);assert.equal(registers[prefix==='CH'?292:57],2228);
 });
 test(prefix+' explicit timed export works without rates',async t=>{
  const {p,registers}=setup(t,prefix+'2344G083');
  await p.startTimedExportCommand({displayName:'Export 60',minutes:60});
  assert.equal(registers[59],1);assert.equal(registers[prefix==='CH'?292:57],2314);
 });
}
test('price loss during writes refuses HR59 enable',async t=>{
 const {p,registers,quote,plan}=setup(t);quote();const e=plan();
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{await write(...args);quote(2);};
 await assert.rejects(p.startTimedExportCommand({displayName:guard.SOURCE,minutes:e.minutes},{automatic:true,label:guard.SOURCE,startDate:e.start,endDate:e.end}),/insufficient return/);
 assert.equal(registers[59],0);
});
test('hold scarce energy for a better half-hour, still sell if enough for both',t=>{
 const {p,quote}=setup(t);const q=quote(),b=q.sell[0].b;
 q.sell.push({a:b,b:b+H,price:15});
 assert.equal(guard.limit(p,new Date(),new Date(at+H),{socPercent:30}),null);
 assert.ok(guard.limit(p,new Date(),new Date(at+H),{socPercent:90}));
});
test('automation owns, then releases only its own export after a price revision',async t=>{
 const {p,quote,registers}=setup(t);
 quote();
 await p.reconcileApplianceAutomation();
 assert.equal(p.currentControlOwner('export')?.source,guard.SOURCE);
 assert.equal(registers[59],1);
 quote(2);await p.reconcileApplianceAutomation();
 assert.equal(registers[59],0);assert.ok(!p.currentControlOwner('export'));
});
test('active manual command survives unprofitable automatic review',async t=>{
 const {p,quote,registers,writes}=setup(t);quote(2);
 await p.startTimedExportCommand({displayName:'Export 60',minutes:60});
 const n=writes.length;
 await p.reconcileApplianceAutomation();
 assert.equal(writes.length,n);assert.equal(registers[59],1);
});
test('a smart slot arriving during writes blocks automatic enable',async t=>{
 const {p,registers,quote,plan}=setup(t);quote();const e=plan();
 const write=p.writeDirectRegister;
 p.writeDirectRegister=async(...args)=>{await write(...args);p.currentCheapStateForStatusTiles=()=>({smartActive:true});};
 await assert.rejects(p.startTimedExportCommand({displayName:guard.SOURCE,minutes:e.minutes},{automatic:true,label:guard.SOURCE,startDate:e.start,endDate:e.end}),/charging protection/);
 assert.equal(registers[59],0);
});
test('a cold start waits for both prices, reuses the quote and applies the register limit',async t=>{
 const {p,registers,writes,s}=setup(t);
 let calls=0;
 t.mock.method(global,'fetch',async url=>{
   calls++;
   return answer(url.includes('AGILE')?[3,2,1].map(i=>row(s.start-H*i,s.start-H*(i-1),10)):
     [row(s.start,s.end,7.619)]);
 });
 await p.reconcileApplianceAutomation();
 assert.equal(writes.length,0);
 await p.eveningFetch;
 await p.reconcileApplianceAutomation();
 assert.equal(calls,2);
 assert.equal(registers[59],1);
 assert.equal(registers[292],2228);
});
for(const name of ['Marstek Export To','Export 30','Export 60','Export 90']){
 test(name+' retains ownership during a price feed outage',async t=>{
  const {p,writes,registers}=setup(t);
  t.mock.method(global,'fetch',async()=>{throw Error('offline');});
  await p.startTimedExportCommand({displayName:name,minutes:Number(name.split(' ')[1])||60},{label:name,exportTargetSoc:30});
  const n=writes.length;
  await p.reconcileApplianceAutomation();
  await p.eveningFetch;
  await p.reconcileApplianceAutomation();
  assert.equal(writes.length,n);
  assert.equal(registers[59],1);
  assert.equal(p.currentControlOwner('export').source,name);
 });
}
