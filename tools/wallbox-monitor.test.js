'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalise,evidence,createMonitor}=require('../lib/iog-wallbox-monitor');
const {evaluate}=require('../lib/iog-qualification');
const P=require('../index').GivHomeModbusPlatform;
const start=Date.parse('2026-12-21T12:00:00Z'),now=start+180000;
const raw={connected:true,state:'Charging',checked:now,kW:6.8,sessionKWh:1.45};
const idle={...raw,state:'Paused',kW:null};
function rig(){
 const records=[],dispatches=[{type:'SMART',startMs:start,endMs:start+3600000}];
 const p=Object.assign(Object.create(P.prototype),{
 config:{enableIogEvidenceMvp:true,iogCtIncludesEv:true},applianceControl:{features:{cheapOvernightCharging:true,homeBatteryProtectionDuringSmartSlots:true,octopusSmartWindows:true},octopusPollSeconds:120,cheapStart:'23:30',cheapEnd:'05:30'},
 marstekAioEvidence:{observedAtMs:now,identityVerified:true,householdLoadW:7200,acDischargeW:5990},
 octopusState:{observation:{dispatches,reading:{kw:0,measuredAtMs:now},status:'SMART_CONTROL_IN_PROGRESS',suspended:false},dispatches:dispatches.map(d=>({start:new Date(d.startMs),end:new Date(d.endMs)})),lastSuccessfulPollMs:now,lastPollOk:true,capEvidence:{mode:'ENABLED',enabledSinceMs:start,checkedAtMs:now}},
 log:{warn(_,v){records.push(JSON.parse(v))}},scheduleIogChargeDeadline(){},pollOctopusDispatches:async()=>{}
 });
 return {records,p};
}
function observe(p,w=raw,t=now){return evidence(p,normalise(w,t),t)}
for(const state of ['Paused','Scheduled','Waiting for car','Locked · car connected','Waiting','Ready','Locked']){
 test('inactive '+state+' with no EV draw never creates a charge',()=>{
  const {p}=rig(),d=observe(p,{...idle,state});assert(d.planned);assert.equal(d.wallboxW,null);assert.equal(d.proposal,'no-new-bonus-charge');assert(!d.qualified);
 });
}
for(const [name,b] of Object.entries({zero:{kW:0},negative:{kW:-1},string:{kW:'6'},nan:{kW:NaN},missing:{kW:null},stale:{checked:now-120000},future:{checked:now+1},scheduledWithPower:{state:'Scheduled'},lost:{connected:false},fault:{state:'Fault'},unknown:{state:'Unknown'},discharging:{state:'Discharging'},disconnected:{state:'Disconnected'},error:{error:'problem'}})){
 test(name+' keeps existing guards',()=>{const d=observe(rig().p,{...raw,...b});assert.equal(d.proposal,'unknown-keep-guards');assert.equal(d.wallboxW,null)});
}
test('Wallbox alone cannot authorise either battery, including with failed Octopus, no slot or stale CT',()=>{
 for(const failed of [true,false])for(const planned of [true,false])for(const stale of [true,false]){
  const {p}=rig(),s=p.octopusState;s.lastPollOk=!failed;if(!planned){s.observation.dispatches=[];s.dispatches=[];}
  p.marstekAioEvidence.observedAtMs=now-(stale?16000:0);
  const before=JSON.stringify(s);const d=observe(p);
  assert.equal(d.proposal,'protect-discharge-only');assert.equal(d.planned,planned);assert.equal(d.qualified,false);assert.equal(d.corroborated,!stale);
  assert.equal(d.homeW,stale?null:7200);assert.equal(JSON.stringify(s),before);
 }
});
test('genuine EV start then limit met, retained grace expires at half-hour even across continuous SMART',()=>{
 const {p}=rig(),s=p.octopusState;
 const args={enabled:true,dispatches:s.observation.dispatches,cap:s.capEvidence,ct:{includesEv:true,loadW:7200,measuredAtMs:now},reading:{kw:6.8,measuredAtMs:now},nowMs:now};
 s.qualification=evaluate(args);assert.equal(observe(p).proposal,'retain-qualified-slot');
 const stop=now+60000;s.qualification=evaluate({...args,previous:s.qualification.record,reading:null,nowMs:stop});
 assert.equal(observe(p,{...idle,checked:stop},stop).proposal,'retain-existing-grace');
 const t=start+1800000;assert.equal(observe(p,{...idle,checked:t},t).qualified,false);
 assert.equal(observe(p,{...idle,checked:t-1000},t).proposal,'unknown-keep-guards');
});
test('unknown or stale Octopus plus inactive Wallbox is review only',()=>{
 const {p}=rig();p.octopusState.lastSuccessfulPollMs=now-250000;assert.equal(observe(p,idle).proposal,'idle-review-only');
});
test('Octopus positive power veto survives a conflicting Wallbox',()=>{
 const {p}=rig();p.octopusState.observation.reading.kw=6;assert.equal(observe(p,idle).proposal,'conflicting-ev-evidence');
});
test('overnight is independent at both ends of the window',()=>{
 const {p}=rig();for(const h of ['23:30','00:00','05:29','05:30']){
 const t=Date.parse('2026-12-22T'+h+':00Z');
 assert.equal(observe(p,{...raw,checked:t},t).proposal==='overnight-owner',h!=='05:30');
 }
});
test('read only, sanitisation, cached timestamps and regressing samples',async()=>{
 const {p,records}=rig();let n=0;
 const m=createMonitor(p,{clock:()=>now,read:async()=>{
  return {...raw,checked:now-(n++===2?5000:0),token:'secret',id:111};
 }});
 await m.tick();await m.tick();await m.tick();
 assert.equal(records[0].wallboxW,6800);assert.equal(records[1].repeated,true);assert.equal(records[2].wallbox,'unavailable');
 assert(!JSON.stringify(records).includes('secret'));
});
test('coalesces slow request, aborts on shutdown, no late logs',async()=>{
 const {p,records}=rig();let release,count=0,signal;
 const m=createMonitor(p,{read:sig=>{signal=sig;count++;return new Promise(r=>release=r)}});
 const job=m.tick();await m.tick();m.stop();release(Response.json(raw));await job;await m.tick();
 assert(signal.aborted);assert.equal(count,1);assert(!records.length);
});
test('provider backoff and unavailable supervisor errors are contained',async()=>{
 let t=now,n=0;const {p,records}=rig();const m=createMonitor(p,{clock:()=>t,read:async()=>{
 if(n++)throw Error('hidden');throw {status:429};
 }});await m.tick();t+=3599999;await m.tick();assert.equal(n,1);t++;await m.tick();assert.equal(n,2);assert.equal(records[1].wallbox,'unavailable');assert(!JSON.stringify(records).includes('hidden'));
});
test('no opt-in means no createFeed, no timer added',ctx=>{
 ctx.mock.method(global,'setInterval',()=>({}));const {p}=rig();p.startApplianceAutomationLoops();assert.equal(p.wallboxMonitor,undefined);
});
test('opt-in platform hook leaves automation interval alone and leaves Octopus untouched',async ctx=>{
 const {p,records}=rig();p.inverterSerial='fixture';p.config.wallboxBatteryControl=true;
 const fs=require('node:fs'),dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'wb-'));
 p.getStoragePath=()=>dir;ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 require('../lib/wallbox-account').account(dir,p.inverterSerial).save({control:true,generation:'one',chargerId:1,ttl:Date.now()+90000,end:Date.now()+600000,token:'fixture'});
 const before=JSON.stringify(p.octopusState);
 let timers=0;
 ctx.mock.method(global,'setInterval',()=>{timers++;return {}});
 ctx.mock.method(global,'fetch',async()=>Response.json({status_id:193,charging_power:7}));
 p.startApplianceAutomationLoops();
 await new Promise(resolve=>setImmediate(resolve));
 p.wallboxMonitor.stop();
 assert.equal(timers,1);assert.equal(records.length,1);
 assert(!records[0].shadowOnly);assert.equal(records[0].wallbox,"charging");
 assert.equal(JSON.stringify(p.octopusState),before);
});
test('a previous half-hour fetch, trickle and contradictory load do not corroborate EV charging',()=>{
 const {p}=rig(),t=start+1800000;p.marstekAioEvidence.observedAtMs=t;
 for(const sample of [{...raw,checked:t-100},{...raw,checked:t,kW:0.1},{...raw,checked:t,kW:8}])
  assert.equal(observe(p,sample,t).corroborated,false);
});
test('a stop overrides even an existing half-hour in the advisory log',()=>{
 const {p}=rig();p.octopusState.qualification={active:true,record:{startMs:start},endMs:start+1800000};
 p.applianceControl.masterGateSatisfied=false;
 assert.equal(observe(p).proposal,'stop-or-fault');
});
const {reader}=require('../lib/wallbox-status');
const settings=()=>{let v={generation:'fixture',chargerId:33,refresh:'fake',ttl:1,end:now+1000000};return {generation:'fixture',store:{current:()=>v,save:value=>{v=value}}}};
test('GivHome direct GET, authenticated session reuse and expiry, no redirects or charger commands',async()=>{
 const {p,records}=rig();let t=now,auth=0,reads=0;const calls=[];
 const read=reader(p,{clock:()=>t,...settings(),request:async(url,o)=>{
  calls.push([url,o.method,o.redirect]);
  if(url==='https://user-api.wall-box.com/users/refresh-token'){
   auth++;return Response.json({data:{attributes:{ttl:t+200000,refresh_token:'new',token:'privateFixture'}}});
  }
  if(o.headers.Authorization!=='Bearer privateFixture'||url!=='https://api.wall-box.com/chargers/status/33')throw Error();
  return Response.json({charger_id:33,status_id:[193,194,195,178][reads++],charging_power:6.8,added_energy:2});
 }});
 const m=createMonitor(p,{clock:()=>t,read});
 for(let i=0;i<4;i++){await m.tick();t+=90000}
 assert.equal(auth,2);assert.equal(reads,4);assert(calls.every(([,method,redirect])=>method==='GET'&&redirect==='error'));
 assert.deepEqual(records.map(r=>r.wallboxW),[6800,6800,6800,null]);
 assert(!JSON.stringify(records).includes('privateFixture'));
});
test('wrong charger identity and absent secrets cannot create proof',async()=>{
 const {p}=rig();
 const read=reader(p,{clock:()=>now,...settings(),request:async url=>Response.json(url.includes('refresh-token')?{data:{attributes:{ttl:now+200000,refresh_token:'new',token:'secret'}}}:{charger_id:99,status_id:193,charging_power:7})});
 await assert.rejects(read());
 let calls=0;await assert.rejects(reader(p,{store:{current:()=>null},request:()=>calls++})());assert.equal(calls,0);
});
test('independent 90s cadence, single start, no work after shutdown',async ctx=>{
 const {p,records}=rig();let t=now,cb,delay;
 ctx.mock.method(global,'setTimeout',(fn,ms)=>{cb=fn;delay=ms;return {unref(){}}});
 const m=createMonitor(p,{clock:()=>t,read:async()=>{const checked=t;t+=1000;return {...raw,checked}}});
 m.start();m.start();await new Promise(r=>setImmediate(r));
 assert.equal(delay,90000);t+=delay;await cb();
 assert.equal(t-now,92000);assert.equal(records.length,2);
 m.stop();await cb();assert.equal(records.length,2);
});
