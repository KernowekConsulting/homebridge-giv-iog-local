'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decode,project,createFeed}=require('../lib/power-up');
const {evaluate}=require('../lib/iog-qualification');
const start=Date.parse('2026-12-24T14:00Z'),end=start+3600000;
const event={eventId:'fixture',eventType:'TURN_UP',startAt:'2026-12-24T14:00:00Z',endAt:'2026-12-24T15:00:00Z'};
const body=(joinedEvents=[event])=>({data:{savingSessions:{events:[event],account:{signedUpMeterPoint:{regionId:'K'},hasJoinedCampaign:true,joinedEvents}}}});
const limits={aio:6000,venus:2500,margin:200,site:0};
const meter=t=>({phase:'plan',meterSource:'gateway',meterAtMs:t,venusAtMs:t,aioAcAtMs:t,gridExportW:-7000,venusAcW:0,aioAcW:0,aioSoc:[50],venusSoc:45,qualified:true,uncertain:false,externalHeld:false,venusMode:'Passive'});
const run=(t=start,events=[event],d={},l={},at=t)=>project(decode(body(events),at),t,{...meter(t),...d},{...limits,...l});
test('joined UTC window only, early stop, no tail or invitation',()=>{
 for(const t of [start-1,end-30000,end,end+1])assert.equal(run(t).aioW,undefined);
 for(const t of [start,start+1800000,end-30001])assert.equal(run(t).venusW,2500);
 assert.equal(run(start,[]).reason,'outside');
 for(const eventType of ['TURN_DOWN','unknown',null])assert.equal(run(start,[{...event,eventType}]).venusW,undefined);
 assert.equal(run(start,[{...event,eventType:'WEEKEND_HAPPY_HOUR'}]).aioW,6000);
 assert.equal(run(start,[event,{...event,eventId:'2',eventType:'TURN_DOWN'}]).aioW,undefined);
 for(const startAt of ['2026-12-24T14:00:00','2026-02-31T14:00Z',event.endAt])assert.throws(()=>run(start,[{...event,startAt}]));
 assert.throws(()=>decode({...body(),errors:[{}]},start));
 assert.throws(()=>run(start,[event,event]));
});
test('stale, skewed, stopped, conflicted and overnight evidence cannot propose charging',()=>{
 for(const d of [{meterAtMs:start-6000},{venusAtMs:start-2501},{meterSource:'aio'},{aioAcAtMs:start+1},{externalHeld:true},{qualified:false},{uncertain:true},{gridExportW:null},{aioSoc:[]},{venusMode:'Manual'}])assert.equal(run(start,[event],d).aioW,undefined);
 for(const l of [{overnight:true},{hold:true},{margin:NaN},{venus:3500}])assert.equal(run(start,[event],{},l).venusW,undefined);
 for(const at of [start+1,start-300000])assert.equal(run(start,[event],{},{},at).reason,'unknown');
});
test('site budget includes EV once and both signed battery flows',()=>{
 const x=run(start,[event],{gridExportW:-15000,aioAcW:-6000,venusAcW:-500});
 assert.deepEqual([x.base,x.aioW,x.venusW],[8500,6000,1200]);
 assert.equal(run(start,[event],{gridExportW:-16000,aioAcW:-5000}).aioW,0);
 assert.equal(run(start,[event],{aioSoc:[100]}).aioW,0);
 assert.equal(run(start,[event],{venusSoc:100}).venusW,0);
 for(let grid=-20000;grid<=6000;grid+=37)for(let a=-6000;a<=6000;a+=500)for(let v=-2500;v<=2500;v+=500){
  const p=project({at:start,events:[{start,end,up:true}]},start,{...meter(start),gridExportW:grid,aioAcW:a,venusAcW:v},limits);
  assert(p.aioW+p.venusW<=Math.max(0,15700-Math.max(0,-grid+a+v)));
 }
});
test('joined event across idle and drawing SMART dispatches leaves supplier proof untouched',()=>{
 for(const kw of [0,0.1,7])for(let t=start;t<end;t+=1000){
  const input={enabled:true,nowMs:t,dispatches:[{type:'SMART',startMs:start,endMs:end}],reading:{kw,measuredAtMs:t},ct:{includesEv:true,loadW:7400,measuredAtMs:t},cap:{mode:'ENABLED',enabledSinceMs:start-5000,checkedAtMs:t}};
  const before=evaluate(input);
  assert.equal(run(t).reason,t<end-30000?'joined':'stop-lead');
  assert.deepEqual(evaluate(input),before);
  if(!kw)assert(!before.active);
  if(kw===7)assert(before.active);
 }
});
test('poll, withdrawal, 429 backoff and shutdown isolated from IOG',async()=>{
 let t=start,count=0;const logs=[];
 const p={config:{marstekControlEnabled:true,iogCtIncludesEv:true,marstekDevices:[{id:'v'}],marstekShadowBatteryId:'v'},health:{state:'online'},marstek:{gatewayFeed:{}},applianceControl:{features:{},masterGateSatisfied:true,octopusAccountNumber:'secret'},log:{warn:(_,json)=>logs.push(JSON.parse(json))},octopusState:Object.freeze({qualification:Object.freeze({active:false})}),emergencyHeld:()=>false,currentControlOwner:()=>null,occurrenceStopped:()=>false};
 const monitor=createFeed(p,{end:end+7200000,clock:()=>t,request:async(url,opts)=>{
  count++;assert(!JSON.parse(opts.body).query.includes('mutation'));
  return count===1?Response.json(body()):count===2?Response.json(body([])):new Response(null,{status:429});
 }});
 const poll=async()=>{await monitor.refresh('secret');return project(monitor.snapshot(),t,meter(t),limits)};
 assert.equal((await poll()).venusW,2500);assert.equal(p.octopusState.qualification.active,false);
 t+=120000;assert.equal((await poll()).reason,'outside');
 t+=900000;await poll();t+=3599000;await poll();assert.equal(count,3);
 monitor.stop();t+=3000;await poll();assert.equal(count,3);assert(!JSON.stringify(logs).includes('secret'));
});
test('real poll succeeds while Free API stalls or fails, no credential leakage',async ctx=>{
 const P=require('../index').GivHomeModbusPlatform;
 const p=Object.assign(Object.create(P.prototype),{config:{},applianceControl:{octopusPollSeconds:120,cheapStart:'23:30',cheapEnd:'05:30',features:{octopusSmartWindows:true},octopusAccountNumber:'fixture',octopusApiKey:'fixture'},health:{state:'offline'},octopusState:{},log:{warn:()=>{}},getOctopusToken:async()=>'fixture',getOctopusIogObservation:async()=>({dispatches:[],capMode:'UNKNOWN'})});
 let resolve;
 const request=()=>new Promise(res=>resolve=res);
 p.powerUpFeed=createFeed(p,{clock:()=>start,end,request});
 await p.pollOctopusDispatches(true);
 assert.equal(p.octopusState.lastPollOk,true);
 assert.equal(typeof resolve,'function');
 const before=JSON.stringify(p.octopusState);
 resolve(new Response(null,{status:500}));
 await new Promise(res=>setImmediate(res));
 assert.equal(JSON.stringify(p.octopusState),before);
});
test('sanitised diagnostics identify bad evidence and invalidate a previous event',async()=>{
 for(const [reason,reply] of [
  ['graphql',()=>Response.json({...body(),errors:[{message:'sensitive',extensions:{errorCode:'KT-CT-4339'}},{extensions:{errorCode:'sensitive'}}]})],
  ['campaign-unconfirmed',()=>Response.json({data:{savingSessions:{account:{hasJoinedCampaign:false}}}})],
  ['meter-unconfirmed',()=>Response.json({data:{savingSessions:{account:{hasJoinedCampaign:true}}}})],
  ['ambiguous-event',()=>Response.json(body([event,event]))],
  ['invalid-event-time',()=>Response.json(body([{...event,endAt:'sensitive'}]))],
  ['account-missing',()=>Response.json({})],
  ['http',()=>new Response('sensitive',{status:503})],
  ['timeout',()=>{throw new DOMException('sensitive','TimeoutError')}],
  ['invalid-json',()=>new Response('sensitive')],
  ['request',()=>{throw Error('sensitive')}]
 ]){
  const logs=[];let now=start;
  const feed=createFeed({applianceControl:{octopusAccountNumber:'sensitive'},log:{warn:(_,j)=>logs.push(JSON.parse(j))}},
   {end,clock:()=>now,request:async()=>now===start?Response.json(body()):reply()});
  await feed.refresh('sensitive');assert.equal(project(feed.snapshot(),now,meter(now),limits).reason,'joined');
  now+=120000;await feed.refresh('sensitive');
  assert.equal(project(feed.snapshot(),now,meter(now),limits).reason,'unknown');
  assert.equal(logs.at(-1).reason,reason);assert(!JSON.stringify(logs).includes('sensitive'));
  if(reason==='graphql')assert.deepEqual(logs.at(-1).codes,['KT-CT-4339']);
 }
});
test('Power Up uses Octopus backend only and fails closed on the Pi schema error or expired auth',async()=>{
 const logs=[],calls=[];
 const feed=createFeed({applianceControl:{octopusAccountNumber:'account'},log:{warn:(_,j)=>logs.push(JSON.parse(j))}},
 {end,clock:()=>now,request:async(url,opts)=>{
  calls.push([url,opts.redirect,opts.headers.Authorization,JSON.parse(opts.body)]);
  if(calls.length===1)return Response.json({errors:[{message:"Cannot query field 'savingSessions' on type 'Query'."}]},{status:400});
  if(calls.length===2)return Response.json({data:{savingSessions:null},errors:[{extensions:{errorCode:'OE-0101'}}]});
  return Response.json(body());
 }});
 let now=start;
 for(const reason of ['unknown','unknown','joined']){
  await feed.refresh('private');
  assert.equal(project(feed.snapshot(),now,meter(now),limits).reason,reason);
  now+=120000;
 }
 assert.equal(calls.length,3);
 for(const [url,redirect,token,payload] of calls){
  assert.equal(url,'https://api.backend.octopus.energy/v1/graphql/');
  assert.equal(redirect,'error');assert.equal(token,'private');
  assert.deepEqual(payload.variables,{accountNumber:'account'});
  assert.match(payload.query,/savingSessions.*joinedEvents/s);
  assert.doesNotMatch(payload.query,/mutation/);
 }
 assert.equal(logs[0].httpStatus,400);assert.deepEqual(logs[1].codes,['OE-0101']);
 assert.equal(logs[2].feed,'ok');
});
test('joined consecutive Free hours with no gap, no unjoined or conflicting extension',()=>{
 const second={...event,eventId:'two',startAt:event.endAt,endAt:'2026-12-24T16:00:00Z'};
 for(const t of [end-30000,end-1,end,end+1])assert.equal(run(t,[second,event]).end,end+3600000);
 assert.equal(run(end+3570000,[event,second]).reason,'stop-lead');
 for(const rows of [[event],[event,{...second,startAt:'2026-12-24T15:00:01Z'}],[event,{...second,eventType:'TURN_DOWN'}],[event,second,{...second,eventId:'conflict'}]]){
   assert.equal(run(end-1,rows).reason,'stop-lead');assert.equal(run(end,rows).aioW,undefined);
 }
});
