'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {begin,finish}=require('../lib/iog-recovery');
const {request,OBSERVE}=require('../lib/iog-api');
const t=Date.parse('2026-12-21T12:01:00Z');
const failure={retryable:true};
function poll(s,at,error,enabled=true){
 const a=begin(s,at,120000,false);
 if(!a)return '-';
 if(!a.extra)s.lastPollMs=at;
 finish(s,a,30000,enabled,error);
 return a.kind;
}
test('boundary burst backs off, regular deadline retained, no repeated third attempt',()=>{
 const s={};assert.deepEqual([0,30,60,90,120,150,180,210,240].map(n=>poll(s,t+n*1000,failure)),
 ['regular','first-retry','-','slot-retry','regular','first-retry','-','-','regular']);
});
test('quiet period keeps one retry; disabled gets none',()=>{
 for(const on of [true,false]){
 const s={};assert.deepEqual([0,30,60,90,120].map(n=>poll(s,t+600000+n*1000,failure,on)),['regular',on?'first-retry':'-','-','-','regular']);
 }
});
test('use next half-hour tick on a repeated failure, never stale evidence',()=>{
 const s={};const first=t-120000;
 assert.deepEqual([0,30,60,90,120].map(n=>poll(s,first+n*1000,failure)),['regular','first-retry','slot-retry','-','regular']);
 assert.equal(s.lastSuccessfulPollMs,undefined);
});
test('confirm power once, only within same smart dispatch, no synthetic authority',()=>{
 for(const mode of ['valid','suspended','disabled','ended','qualified','boundary','fresh','inactive']){
 const at=mode==='boundary'?t+1650000:t;
 const s={observation:{dispatches:[{type:'SMART',startMs:at,endMs:at+(mode==='ended'?80000:600000)}],status:mode==='inactive'?'IDLE':'SMART_CONTROL_IN_PROGRESS',suspended:mode==='suspended',reading:{kw:0,measuredAtMs:at+(mode==='fresh'?30000:0)}},capEvidence:{mode:mode==='disabled'?'DISABLED':'ENABLED',enabledSinceMs:at+30000},qualification:{active:mode==='qualified'}};
 poll(s,at,failure);poll(s,at+30000,null);
 assert.equal(poll(s,at+60000,null),'-');
 assert.equal(poll(s,at+90000,null),mode==='valid'?'confirm-power':'-',mode);
 assert.equal(poll(s,at+120000,null),'regular');
 assert.equal(s.qualifiedRecord,undefined);
 }
});
test('honour supplier Retry-After on HTTP 429 even with invalid JSON',async()=>{
 let e;try{await request(async()=>new Response('invalid',{status:429,headers:{'Retry-After':'300'}}),'fixture',OBSERVE,{})}catch(err){e=err}
 assert.equal(e.retryAfterMs,300000);assert.equal(e.retryable,false);
 const s={};poll(s,Date.now(),e);assert.equal(begin(s,Date.now()+121000,120000,true),null);
 assert.equal(begin(s,Date.now()+301000,120000,false).kind,'regular');
});
const {GivHomeModbusPlatform:P}=require('../index');
const {evaluate}=require('../lib/iog-qualification');
for(const kw of [0,6.8])test('failed observation then delayed EV report, measured kW '+kw,async ctx=>{
 let now=t;ctx.mock.method(Date,'now',()=>now);
 const hits=[];
 const p=Object.assign(Object.create(P.prototype),{
  config:{enableIogEvidenceMvp:true},applianceControl:{features:{octopusSmartWindows:true,homeBatteryProtectionDuringSmartSlots:true},octopusPollSeconds:120,octopusApiKey:'fixture',octopusAccountNumber:'fixture'},
  log:{warn(){}},health:{state:'online'},octopusState:{lastPollMs:t-120000},
  getOctopusToken:async()=>'fixture',requestIogEvidenceReconciliation:async()=>{},
  getOctopusIogObservation:async()=>{
    hits.push((now-t)/1000);
    if(now===t)throw Object.assign(Error('fixture'),failure);
    return {status:'SMART_CONTROL_IN_PROGRESS',suspended:false,capMode:'ENABLED',
     dispatches:[{type:'SMART',startMs:t,endMs:t+1200000}],reading:{kw:now===t+30000?6.8:kw,measuredAtMs:now-14000}};
  },
  updateIogQualification(){
   const s=this.octopusState;
   s.qualification=evaluate({...s.observation,nowMs:now,enabled:true,ct:{includesEv:true,loadW:7200,measuredAtMs:now},cap:s.capEvidence});
  }
 });
 for(const sec of [0,30,60,90,120,150]){
  now=t+sec*1000;
  if(!sec)await assert.rejects(p.pollOctopusDispatches(false),/fixture/);
  else await p.pollOctopusDispatches(false);
  assert.equal(!!p.octopusState.qualification?.active,kw>0&&sec>=90);
 }
 assert.deepEqual(hits,[0,30,90,150]);
});
