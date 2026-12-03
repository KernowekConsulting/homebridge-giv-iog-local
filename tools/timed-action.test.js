'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {TimedAction}=require('../lib/marstek/timed-action');
function fixture(){let now=1000,w=0,drop=true;const ends=[],client={async setTimedPower(power,o){ends.push(o.endAtMs);now+=15000;if(drop){drop=false;throw Error('timeout');}w=power;return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:w}};}};return {client,ends,now:()=>now,sleep:async ms=>{now+=ms;},setW:x=>w=x};}
test('uncertain delivery reconciles and retries without extending end',async()=>{const f=fixture(),a=new TimedAction(f.client,f),end=121000;const r=await a.set(500,end);assert.equal(r.attempts,2);assert.equal(r.observedW,500);assert.deepEqual(f.ends,[end,end]);await a.stop();assert.equal(a.active,null);});
test('lost acknowledgement with measured effect does not repeat power write',async()=>{const f=fixture();f.client.setTimedPower=async(p,o)=>{f.ends.push(o.endAtMs);f.setW(p);throw Error('lost ack');};const a=new TimedAction(f.client,f);assert.equal((await a.set(-500,121000,{baselineW:0})).attempts,1);assert.equal(f.ends.length,1);});
test('revoked authority never sends a write',async()=>{const f=fixture(),a=new TimedAction(f.client,f);await assert.rejects(a.set(500,121000,{valid:()=>false}));assert.equal(f.ends.length,0);});
test('invalid duration and power fail before writing',async()=>{const f=fixture(),a=new TimedAction(f.client,f);await assert.rejects(a.set(2501,121000));await assert.rejects(a.set(500,999999));assert.equal(f.ends.length,0);});
const {LocalApiControlSession}=require('../lib/marstek/local-api-control-session');
test('qualified controller takes ownership from Manual before charging',async()=>{let now=Date.now(),mode='Manual',w=199;const writes=[],c={async setTimedPower(p){writes.push(p);mode='Passive';w=p;return {result:{set_result:true}};},async getMode(){return {result:{mode,ongrid_power:w}};},close(){}};const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:c,now:()=>now});try{const r=await session.apply({evidenceKind:'scheduled-battery'},{venus:{deviceMode:'Manual'},context:{}});assert.equal(r.status,'takeover-confirmed-await-fresh-observation');assert.deepEqual(writes,[0]);assert.equal(w,0);}finally{await session.close();}});
test('held controller never takes ownership',async()=>{let writes=0;const c={async setTimedPower(){writes++;},close(){}};const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:c});try{await session.apply({evidenceKind:'scheduled-battery',venusW:0},{venus:{deviceMode:'Manual'},context:{automationHold:true}});assert.equal(writes,0);}finally{await session.close();}});
test('percentage export estimates a bounded action and does not renew an unchanged setpoint',async()=>{let now=Date.now(),w=0;const writes=[],c={async setTimedPower(p,o){writes.push({p,end:o.endAtMs});w=p;return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:w}};},close(){}};const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:c,now:()=>now});try{const p={reason:'export-budgeted',venusW:500,aioW:0,targetSoc:50,combinedSoc:60,totalCapacityKwh:18.62,actionEndAtMs:now+3600000};const sample=()=>({gateway:{observedAtMs:now},venus:{observedAtMs:now,deviceMode:'Passive'},context:{localApiTimed:true}});assert.equal((await session.apply(p,sample())).status,'effect-confirmed');assert(writes[0].end<=now+120000);now+=8000;assert.equal((await session.apply(p,sample())).status,'timed-action-running');assert.equal(writes.length,1);await session.apply({...p,venusW:0,reason:'target-reached',leaseUntilMs:now},sample());assert.equal(w,0);}finally{await session.close();}});
test('eight-second timed night reaches target and IOG amendment/grace revoke native action',async()=>{let now=100000,soc=30,power=0,expires=0;const writes=[],output=()=>now>=expires?0:power,c={async setTimedPower(p,o){assert(o.valid());power=p;expires=o.endAtMs;writes.push({power:p,end:expires});return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:output()}};},close(){}};const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:c,now:()=>now});const {priorityPlan}=require('../lib/marstek/priority-policy');const settings={commandLeaseMs:8000,aioCapacityKwh:13.5,venusCapacityKwh:5.12,aioReserve:10,venusReserve:10,venusInputW:2500};const context={localApiTimed:true,priorityControlEnabled:true,overnightEnabled:true,nightActive:true,nightTargetSoc:100,nightEndAtMs:now+21600000};const sample=()=>({nowMs:now,gateway:{unavailable:true},venus:{observedAtMs:now,socPercent:soc,acDischargeW:output(),acDirectionQualified:true,deviceMode:'Passive'},context:{...context,aioEvidence:{observedAtMs:now,identityVerified:true,singleAio:true,socPercent:100,acDischargeW:0}}});try{for(let n=0;n<2700;n++){const s=sample(),p=priorityPlan(s,settings);await session.apply(p,s);assert(output()<=0);soc=Math.min(100,soc-output()*8/3600000*.92/5.12*100);now+=8000;}assert.equal(soc,100);assert.equal(output(),0);assert(writes.filter(w=>w.power<0).length<400,'Timed actions must span multiple eight-second polls');soc=80;context.nightActive=false;Object.assign(context,{iogEnabled:true,iogActive:true,iogFresh:true,iogMode:'charge',iogTargetSoc:100,iogFetchedAtMs:now,iogEndAtMs:now+600000});let s=sample();await session.apply(priorityPlan(s,settings),s);assert(output()<0);context.iogEndAtMs=now+45000;now+=8000;context.iogFetchedAtMs=now;s=sample();await session.apply(priorityPlan(s,settings),s);assert(expires<=context.iogEndAtMs,'Shortened IOG window must shorten device authority');context.iogMode='pauseBoth';s=sample();await session.apply(priorityPlan(s,settings),s);assert.equal(output(),0,'Grace protection must not discharge');}finally{await session.close();}});
test('Eco uses a bounded continuous device action across eight-second observations',async()=>{let now=Date.now(),w=0;const writes=[],c={async setTimedPower(p,o){writes.push({p,end:o.endAtMs});w=p;return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:w}};},close(){}};const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:c,now:()=>now});try{const p={reason:'eco-house-support',venusW:300,aioW:0,availableKwh:3};const sample=()=>({gateway:{observedAtMs:now},venus:{observedAtMs:now,deviceMode:'Passive'},context:{localApiTimed:true}});await session.apply(p,sample());assert.equal(w,300);assert.equal(writes[0].end,now+120000);now+=8000;assert.equal((await session.apply(p,sample())).status,'timed-action-running');assert.equal(writes.length,1);await session.revoke();assert.equal(w,0);}finally{await session.close();}});

test('failed timed action records acknowledgement and the measured zero without granting authority',async()=>{
 let now=100000;
 const client={async timedPowerExchange(){return {reply:{sentAtMs:now,result:{set_result:true}},readback:{sentAtMs:now,result:{mode:'Passive',ongrid_power:0}}};}};
 const action=new (require('../lib/marstek/timed-action').TimedAction)(client,{now:()=>now,sleep:async ms=>{now+=ms;}});
 await assert.rejects(action.set(-100,now+120000),error=>{
  assert.deepEqual(error.timedEvidence,{requestedW:-100,acknowledged:true,rejected:false,observedW:0});
  return true;
 });
 assert.equal(action.active,null);
});

test('observed export dispatch expires with its evidence and yields to a new owner', async () => {
 const now = 100000;
 let watts = 0;
 let context = {localApiTimed:true, observeUnownedExport:true};
 const writes = [];
 const client = {
  async setTimedPower(power, options) {
   watts = power;
   writes.push({power, end:options.endAtMs});
   return {result:{set_result:true}};
  },
  async getMode() {return {result:{mode:'Passive', ongrid_power:watts}};},
  close(){}
 };
 const session = new LocalApiControlSession({maxDischargeW:800}, {
  qualified:true, client, now:()=>now, currentContext:()=>context
 });
 const sample = {gateway:{observedAtMs:now}, venus:{observedAtMs:now,deviceMode:'Passive'}, context};
 const plan = {controlKind:'assistance', evidenceKind:'observed-export', venusW:730,
  aioW:0, availableKwh:2, leaseUntilMs:now+27000};
 try {
  await session.apply(plan,sample);
  assert.deepEqual(writes,[{power:700,end:now+27000}]);
  context = {...context, observeUnownedExport:false};
  await session.apply(plan,sample);
  assert.equal(watts,0);
  assert.equal(writes.length,2);
 } finally {await session.close();}
});
