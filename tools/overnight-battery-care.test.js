'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./control-test-fixture');
const { SiteCoordinator } = require('../lib/marstek/site-coordinator');
const { deadlineChargeRate, rateSample } = require('../lib/overnight-charge-rate');
const start = new Date('2026-12-04T23:30:00Z');
const end = new Date('2026-12-05T05:30:00Z');
const configure = { enableBatteryCareCharging:true, cheapOvernightStart:'23:30', cheapOvernightEnd:'05:30' };
const carePlan = { active:true, socGap:96, targetSoc:100, endAtMs:+end, chargeRatePercent:61 };
const startCare = p => p.startTimedChargeCommand({displayName:'Cheap Overnight',minutes:360},
  {automatic:true,label:'Cheap Overnight',startDate:start,endDate:end,targetSoc:100,batteryCarePlan:carePlan});

test('deadline plan independently budgets both batteries and declares infeasibility', () => {
 const make = (soc, capacityKwh, maxW, stepW, nowMs=+start) =>
  deadlineChargeRate({soc,target:100,capacityKwh,nowMs,endAtMs:+end,maxW,stepW,mode:'balanced'});
 assert.equal(make(4,13.5,6000,60).powerW,2760);
 assert.equal(make(12,5.12,2500,100).powerW,1000);
 assert.equal(make(99,5.12,2500,100).powerW,100);
 assert.equal(make(100,5.12,2500,100),null);
 assert.equal(make(20,13.5,6000,60,+end-3600000).feasible,false);
});

test('AIO owns and restores HR313 and leaves the existing HR111 setting in place', async t => {
 const {p,registers,writes,restart}=fixture(t,{now:start,config:configure,state:{313:94}});
 await startCare(p);
 assert.equal(registers[313],46);
 assert.equal(registers[111],100);
 assert.equal(registers[96],1);
 assert(!writes.some(([r])=>r===111));
 const resumed=restart();
 assert.equal(resumed.currentControlOwner('charge').before[313],94);
 await resumed.cleanupOwnedControl('charge','window ended');
 assert.equal(registers[96],0);
 assert.equal(registers[313],94);
});

test('Battery Care leaves a later externally set AC rate in place during scheduled cleanup', async t => {
 const {p,registers}=fixture(t,{now:start,config:configure,state:{313:100}});
 await startCare(p);
 registers[313]=57;
 await p.cleanupOwnedControl('charge','window ended');
 assert.equal(registers[96],0);
 assert.equal(registers[313],57);
});

test('an unsupported AIO rate fails before enabling the overnight slot', async t => {
 const {p,writes}=fixture(t,{now:start,config:configure,state:{313:0}});
 await assert.rejects(startCare(p),/rate preflight/);
 assert.deepEqual(writes,[]);
});

test('actual watts verification waits for settled fresh samples and stops a flat-out rate', async t => {
 const {p,registers,logs}=fixture(t,{now:start,config:configure,state:{313:100}});
 await startCare(p);
 const owner=p.currentControlOwner('charge');
 for(const ms of [20000,50000,50000,80000]){
  t.mock.timers.setTime(+start+ms);
  p.marstekAioEvidence={observedAtMs:Date.now(),socPercent:5,acDischargeW:-5700,identityVerified:true};
  await p.reviewOvernightAioRate(owner,carePlan,Date.now(),100);
  if(ms<80000)assert.equal(registers[96],1);
 }
 assert.equal(registers[96],0);
 assert.equal(registers[313],100);
 assert(logs.some(log=>log.includes('above-requested')));
});

test('AIO progress adjustment uses fresh SOC and retains the original cap for rollback', async t => {
 const {p,registers}=fixture(t,{now:start,config:configure,state:{313:100}});
 await startCare(p);
 const owner=p.currentControlOwner('charge');
 t.mock.timers.setTime(+start+30*60000);
 p.marstekAioEvidence={observedAtMs:Date.now(),socPercent:5,acDischargeW:-1350,identityVerified:true};
 await p.reviewOvernightAioRate(owner,carePlan,Date.now(),100);
 assert(registers[313]>46);
 assert.equal(registers[96],1);
 assert.equal(owner.before[313],100);
 await p.cleanupOwnedControl('charge','restore');
 assert.equal(registers[313],100);
});

test('Venus budgets measured progress and raises its setpoint below the minimum time if behind', () => {
 const planner=new SiteCoordinator();
 const context={priorityControlEnabled:true,localApiTimed:true,overnightEnabled:true,nightActive:true,nightEndAtMs:+end,nightTargetSoc:100,
  overnightBatteryCare:{mode:'balanced',minimumMinutes:90}};
 const step=(at,soc,overrides={})=>planner.step({nowMs:at,gateway:{observedAtMs:at,onlineCount:1,units:[{socPercent:4}],aioDischargeW:-2000},
  venus:{observedAtMs:at,acDirectionQualified:true,socPercent:soc},context:{...context,...overrides}});
 assert.equal(step(+start,12).venusW,-1000);
 const behind=step(+start+60*60000,13).venusW;
 assert(behind<-1000);
 assert(step(+end-60*60000,80).venusW<behind);
 assert.equal(step(+end-59*60000,100).venusW,0);
 const iog=step(+start,12,{iogEnabled:true,iogActive:true,iogFresh:true,iogFetchedAtMs:+start,iogTargetSoc:100,iogEndAtMs:+start+3600000,iogMode:'charge'});
 assert.equal(iog.venusW,-2500);
});

test('watts verification distinguishes taper from an over-rate charge', () => {
 const fresh={at:+start+60000,nowMs:+start+60000,appliedAt:+start,requestedW:2700};
 assert.equal(rateSample(null,{...fresh,watts:2700}).outcome,'within-request');
 assert.equal(rateSample(null,{...fresh,watts:1200}).outcome,'below-requested');
 assert.equal(rateSample(null,{...fresh,watts:6000}).outcome,'above-requested');
});

test('Emergency Stop cancels owned overnight charging and restores the owned rate', async t => {
 const {p,registers}=fixture(t,{now:start,config:configure,state:{313:96}});
 await startCare(p);
 assert.equal(registers[313],46);
 await p.acceptEmergencyStopRequest();
 assert.equal(registers[313],96);
 assert.equal(registers[96],0);
 assert.equal(p.currentControlOwner('charge'),null);
});

for (const target of [90,100]) test(`both batteries meet the ${target}% deadline after a delayed start and reduced delivery`, () => {
 const planner=new SiteCoordinator();
 const context={priorityControlEnabled:true,localApiTimed:true,overnightEnabled:true,nightActive:true,
  nightEndAtMs:+end,nightTargetSoc:target,overnightBatteryCare:{mode:'balanced',minimumMinutes:90}};
 let aioSoc=4, venusSoc=12, aioW=0, peakAio=0, peakVenus=0;
 for (let minute=20;minute<360;minute+=5) {
  const at=+start+minute*60000;
  if(aioSoc<target) {
   const next=deadlineChargeRate({soc:Math.floor(aioSoc),target,capacityKwh:13.5,
    nowMs:at,endAtMs:+end,maxW:6000,mode:'balanced',stepW:60,catchUp:minute>270}).powerW;
   aioW=minute<=270?next:Math.max(aioW,next);
  }
  const plan=planner.step({nowMs:at,gateway:{observedAtMs:at,onlineCount:1,units:[{socPercent:Math.floor(aioSoc)}],aioDischargeW:-aioW},
   venus:{observedAtMs:at,acDirectionQualified:true,socPercent:Math.floor(venusSoc)},context});
  peakAio=Math.max(peakAio,aioW); peakVenus=Math.max(peakVenus,-plan.venusW);
  const delivery=minute>=100&&minute<120?0.55:0.95;
  aioSoc=Math.min(target,aioSoc+aioW*delivery*0.90/120/13.5);
  venusSoc=Math.min(target,venusSoc-plan.venusW*delivery*0.90/120/5.12);
 }
 assert.equal(aioSoc,target);
 assert.equal(venusSoc,target);
 assert(peakAio<6000&&peakVenus<2500);
});

test('an AIO already at the overnight target arms protection with a gentle top-up rate', async t => {
 const {p,registers}=fixture(t,{now:start,config:configure,state:{313:100}});
 p.latestModel.socPercent=100;
 await p.applyApplianceAutomation();
 assert.equal(registers[96],1);
 assert.equal(registers[116],100);
 assert(registers[313]>0&&registers[313]<=10);
 await p.cleanupOwnedControl('charge','restore');
 assert.equal(registers[313],100);
});


test('AIO raises the owned rate inside the last 90 minutes even when gentle pacing is inactive', async t => {
 const {p,registers}=fixture(t,{now:start,config:configure,state:{313:100}});
 await startCare(p);
 const owner=p.currentControlOwner('charge');
 t.mock.timers.setTime(+end-45*60000);
 p.marstekAioEvidence={observedAtMs:Date.now(),socPercent:75,acDischargeW:-2760,identityVerified:true};
 await p.reviewOvernightAioRate(owner,{active:false,reason:'not-enough-time'},Date.now(),100);
 assert(registers[313]>46);
 assert.equal(registers[96],1);
 await p.cleanupOwnedControl('charge','restore');
 assert.equal(registers[313],100);
});

test('when the deadline is physically out of reach, request the available ceiling and report infeasibility', () => {
 const next=deadlineChargeRate({soc:70,target:100,capacityKwh:13.5,nowMs:+end-15*60000,endAtMs:+end,
  maxW:6000,mode:'gentle',stepW:60,catchUp:true});
 assert.equal(next.powerW,6000);
 assert.equal(next.feasible,false);
});

test('a late interruption can be recovered on both batteries before 05:30', () => {
 const planner=new SiteCoordinator();
 const context={priorityControlEnabled:true,localApiTimed:true,overnightEnabled:true,nightActive:true,
  nightEndAtMs:+end,nightTargetSoc:100,overnightBatteryCare:{mode:'balanced',minimumMinutes:90}};
 let aioSoc=75, venusSoc=79, aioW=2760, venusW=1000;
 const sample=(at,soc)=>({nowMs:at,gateway:{observedAtMs:at,onlineCount:1,units:[{socPercent:aioSoc}],aioDischargeW:-aioW},
  venus:{observedAtMs:at,acDirectionQualified:true,socPercent:soc,acDischargeW:-venusW},context});
 planner.step(sample(+start,12));
 for(let left=45;left>0;left--){
  const at=+end-left*60000;
  const rate=deadlineChargeRate({soc:Math.floor(aioSoc),target:100,capacityKwh:13.5,nowMs:at,endAtMs:+end,
   maxW:6000,mode:'balanced',stepW:60,catchUp:true});
  aioW=rate?Math.max(aioW,rate.powerW):0;
  venusW=-planner.step(sample(at,Math.floor(venusSoc))).venusW;
  aioSoc=Math.min(100,aioSoc+aioW*0.90/600/13.5);
  venusSoc=Math.min(100,venusSoc+venusW*0.90/600/5.12);
 }
 assert.equal(aioSoc,100);
 assert.equal(venusSoc,100);
});
