'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {SiteCoordinator}=require('../lib/marstek/site-coordinator');
const {ecoAllocation}=require('../lib/marstek/eco-allocation');
const options={aioCapacityKwh:13.5,venusCapacityKwh:5.12,aioReserve:4,venusReserve:0,venusOutputW:1980,higherDischargeLimitConfirmed:true};
function frame(a,v,w=1000){
 return {gateway:{observedAtMs:10000,onlineCount:1,units:[{socPercent:a}],gridExportW:0,aioDischargeW:w},
 venus:{observedAtMs:10000,socPercent:v,acDischargeW:0,acDirectionQualified:true,identityQualified:true,deviceMode:'Passive'},
 context:{ecoEnabled:true,localApiTimed:true},nowMs:10000};
}
const plan=(a,v,o={})=>ecoAllocation({...options,...frame(a,v),maxDischargeW:1980,...o});
test('equal usable ranges at every depth, including both floors',()=>{
 for(let i=0;i<=100;i++){
 const p=plan(4+.96*i,12+.88*i);
 assert(Math.abs(p.usableGap)<1e-9);assert(!p.catchingUp);
 assert(Math.abs(p.capacityShare-4.5056/17.4656)<1e-9);
 }
 assert.equal(plan(4,12).targetW,0);
 assert.equal(plan(4,14).targetW,1000);
 assert.equal(plan(61,64).catchingUp,false);
 assert.equal(plan(24,50).targetW,950);
 assert(plan(20,20).correctionW<0);
});
test('all integer SOC pairs respect reserves, load and catch-up direction',()=>{
 for(let a=0;a<=100;a++)for(let v=0;v<=100;v++){
 const p=plan(a,v);
 assert.equal(p.catchingUp,Math.max(0,v-12)*100*96-Math.max(0,a-4)*100*88>2*88*96);
 assert(p.targetW>=0&&p.targetW<=(a<=4?1000:950));
 if(v<=12)assert.equal(p.targetW,0);
 }
});
test('higher reserves and parallel AIO preserve available energy per unit',()=>{
 assert.equal(plan(10,20,{venusReserve:20}).targetW,0);
 assert.equal(plan(20,20,{aioReserve:20,venusReserve:20}).usableGap,0);
 const g=frame(0,34).gateway;g.units.push({socPercent:52});
 assert.equal(plan(0,34,{gateway:g}).usableGap,0);
});
test('repeated meter cannot maintain discharge at floor, fresh pair resumes',()=>{
 const p=new SiteCoordinator(options),s=frame(4,15);
 assert(p.step(s).venusW>0);
 s.venus.socPercent=12;s.venus.observedAtMs=s.nowMs+=1000;
 assert.equal(p.step(s).venusW,0);
 s.venus.socPercent=13;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs+=8000;
 assert(p.step(s).venusW>0);
});
test('raw combined SOC preserved, stop and stale IOG take priority',()=>{
 const p=new SiteCoordinator(options),s=frame(24,50);
 assert(Math.abs(p.step(s).combinedSoc-(24*13.5+50*5.12)/18.62)<1e-9);
 for(const flag of ['emergencyStop','automationHold','externalOwner','iogEnabled']){
 assert.equal(p.step({...s,context:{...s.context,[flag]:true}}).venusW,0);
 }
});
test('direct AIO at reserve cannot count 75 W of inverter overhead as house demand',()=>{
 const p=new SiteCoordinator(options),s=frame(4,14,75);
 Object.assign(s.gateway,{siteMeterSource:'aio',aioPowerSource:'aio-verified-poll',gridExportW:-69,householdLoadW:769,solarW:0});
 s.venus.acDischargeW=700;
 const r=p.step(s);
 assert.equal(r.venusW,769);
});
test('last two Venus points keep the support ceiling when the AIO is empty',()=>{
 assert.equal(plan(4,14,{gateway:frame(4,14,3200).gateway,maxDischargeW:2500}).targetW,1980);
});
