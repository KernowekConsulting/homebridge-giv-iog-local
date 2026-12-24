'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {GivHomeModbusPlatform:P} = require('../index');
const {DirectLocalReadOnlyClient:Client} = require('../lib/direct-modbus-client');
const {registerGiv,leaseGiv} = require('../lib/marstek/communications');
const {GatewayFeed} = require('../lib/marstek/gateway-feed');
const {SiteCoordinator} = require('../lib/marstek/site-coordinator');
const {ProposalGuard} = require('../lib/marstek/proposal-guard');
const at = s => Date.parse('2026-12-16T15:'+s+'Z');
const host = 'fixture.invalid';
function platform(t) {
  const p = Object.create(P.prototype);
  t.after(registerGiv([host]));
  Object.assign(p,{
    config:{marstekIntegrationEnabled:true,marstekControlEnabled:true},
    inverterHost:host,inverterSerial:'CH12345678',
    marstek:{venusTransport:'local-api',isControlReady:()=>true,gatewayFeed:{knownCount:1}},
    commandPollHoldUntilMs:0,manualChargeSupervisorInFlight:true,chargeSnapshotStartedAtMs:at('43:30'),
    marstekPolicyContext:()=>({ecoEnabled:true,localApiTimed:true,priorityControlEnabled:true}),
    emergencyHeld:()=>false, log:{debug(){}}
  });
  return p;
}

test('15:44 outage replay: snapshot no longer starves Eco, failed replies still stop support', t=>{
  // Actual good poll times bracket the gap. Supervisor occupancy, 400 W
  // net demand and responses inside it are counterfactual inputs.
  const p=platform(t);
  const replay=(original,respond)=>{
    let now=at('43:23'),calls=0,unavailable=0,positive=0,output=52;
    const feed=new GatewayFeed({serial:'GW',aioSerial:p.inverterSerial},{now:()=>now,assumeSingleAio:true,client:{}});
    const planner=new SiteCoordinator({aioReserve:4,venusReserve:0}),guard=new ProposalGuard();
    const reading=()=>({observedAtMs:now,identityVerified:true,singleAio:true,serial:p.inverterSerial,
      socPercent:73,acDischargeW:450-output,householdLoadW:400,solarW:0,gridExportW:0,gridImportW:0});
    p.marstekAioEvidence=reading();p.marstekAioPollStartedAtMs=now;
    p.pollOnce=({ecoMeterRefresh})=>{assert.equal(ecoMeterRefresh,true);calls++;
      p.marstekAioPollStartedAtMs=now;if(respond===true || (respond==='mixed' && now>=at('45:10')))p.marstekAioEvidence=reading();};
    const refresh=original&&process.env.GIVHOME_BASELINE_INDEX?
      require(process.env.GIVHOME_BASELINE_INDEX).GivHomeModbusPlatform.prototype.refreshMarstekScheduledEvidence:
      p.refreshMarstekScheduledEvidence;
    for(now=at('43:30');now<at('46:43');now+=1000){
      if(now%5000===0&&(!original||process.env.GIVHOME_BASELINE_INDEX))refresh.call(p,now);
      if((now-at('43:30'))%8000)continue;
      let gateway;
      try{gateway=feed.snapshot({allowAioSiteFallback:true,aioEvidence:p.marstekAioEvidence});}
      catch{gateway={unavailable:true};unavailable++;}
      const sample={gateway,nowMs:now,context:p.marstekPolicyContext(),venus:{observedAtMs:now,
        socPercent:76,acDischargeW:output,deviceMode:'Passive',identityQualified:true,acDirectionQualified:true}};
      const plan=guard.apply(planner.step(sample),sample);
      if(gateway.unavailable)assert.equal(plan.venusW,0);
      output=plan.venusW;if(output>0)positive++;
    }
    return {calls,unavailable,positive};
  };
  const before=replay(true,true),after=replay(false,true),offline=replay(false,false);
  const mixed=replay(false,'mixed');
  console.log({before,after,offline,mixed});
  assert(mixed.unavailable>0 && mixed.unavailable<before.unavailable);
  assert(mixed.positive>offline.positive && mixed.positive<after.positive);
  assert.equal(before.calls,0);assert(before.unavailable>0);
  assert.equal(after.unavailable,0);assert(after.positive>before.positive);
  assert.equal(offline.unavailable,before.unavailable);assert.equal(offline.positive,before.positive);
});

test('real charge supervisor, broker and polling path serialize reads and retain the original timestamp',async t=>{
  const p=platform(t);p.manualChargeSupervisorInFlight=false;
  p.controlProfile={slots:[]};p.currentControlOwner=()=>null;
  const release=await leaseGiv(host);
  let entered=false,finish;
  p.readHoldingRegisters=async()=>new Promise(resolve=>{finish=resolve;});
  const supervisor=p.runManualChargeExpiredSlotSupervisorOnce('test');
  let task;
  p.pollOnce=opts=>task=P.prototype.pollOnce.call(p,opts);
  let sample;
  p.handlePollSuccess=s=>{sample=s;};p.handlePollFailure=e=>assert.fail(e);
  t.mock.method(Client.prototype,'readInputRegisters',async function(){
    const unlock=await leaseGiv(host,this.givLeaseOptions());
    try{entered=true;return {requestSentAtMs:Date.now(),inverterSerial:p.inverterSerial,values:Array(60).fill(0)};}
    finally{unlock();}
  });
  assert(p.refreshMarstekScheduledEvidence());
  assert.equal(p.refreshMarstekScheduledEvidence(),false);
  await Promise.resolve();assert.equal(entered,false);release();await task;
  assert(entered);assert.equal(sample.observedAtMs,sample.response.requestSentAtMs);
  finish([]);await assert.rejects(supervisor,/incomplete/);
  assert.equal(p.chargeSnapshotStartedAtMs,null);assert.equal(p.manualChargeSupervisorInFlight,false);
});

test('only commissioned single-AIO Eco may share a read-only snapshot',t=>{
  const p=platform(t);p.pollOnce=()=>assert.fail('unexpected poll');
  for(const change of [{emergencyStop:true},{automationHold:true},{externalOwner:true},{iogActive:true},
    {iogEnabled:true,iogFresh:false},{overnightEnabled:true,nightActive:true},{exportActive:true},{siteImportMeter:{source:'gateway'}}]){
    p.marstekPolicyContext=()=>({ecoEnabled:true,...change});
    assert.equal(p.refreshMarstekScheduledEvidence(),false);
  }
  p.marstekPolicyContext=()=>({ecoEnabled:true});
  for(const key of ['commandIntentPending','commandTransportInFlight','capabilityDiscoveryInFlight','pollInFlight']){
    p[key]=true;assert.equal(p.refreshMarstekScheduledEvidence(),false);p[key]=false;
  }
  for(const change of [{chargeSnapshotStartedAtMs:null},{commandPollHoldUntilMs:Date.now()+60000},
    {inverterHost:'unregistered.invalid'},{config:{}},{sitePreview:{state:{intent:{mode:'export'}}}}]){
    assert.equal(P.prototype.refreshMarstekScheduledEvidence.call(Object.assign(Object.create(p),change)),false);
  }
  for(const change of [{gatewayFeed:{knownCount:2}},{gatewayFeed:{knownCount:1,identityFault:true}},
    {isControlReady:()=>false},{venusTransport:'modbus'}]){
    const q=Object.assign(Object.create(p),{marstek:{...p.marstek,...change}});
    assert.equal(q.refreshMarstekScheduledEvidence(),false);
  }
});

test('a pending repair or Stop cancels a queued snapshot refresh and prevents retries', async t=>{
  const p=platform(t);
  let pending, gotLease=false, failure;
  p.handlePollFailure=e=>{failure=e;};
  p.handlePollSuccess=()=>assert.fail('revoked poll published evidence');
  p.pollOnce=opts=>pending=P.prototype.pollOnce.call(p,opts);
  t.mock.method(Client.prototype,'readInputRegisters',async function(){
    const options=this.givLeaseOptions();
    const queued=leaseGiv(host,options);
    p.commandIntentPending=true;
    assert.throws(()=>this.givLeaseOptions(),/revoked/);
    const release=await queued;
    gotLease=true;release();
  });
  const unlock=await leaseGiv(host);
  assert(p.refreshMarstekScheduledEvidence());
  unlock();await pending;
  assert.equal(failure,undefined);
  assert.equal(gotLease,false);assert.equal(p.pollInFlight,false);
  assert.equal(p.marstekAioEvidence,undefined);
});

test('15:43:23 to 15:46:43: nearby recorded poll latencies, failed refresh and recovery', t=>{
  const p=platform(t);
  // Reuse observed durations from 15:43:08, 15:43:23, 15:46:43,
  // 15:47:03, 15:47:24 and 15:47:34. Unknown in-gap replies are simulated.
  const delays=[8756,2594,2495,8084,8993,4932];
  const start=at('43:23'),end=at('46:43');
  let now=start,completion,sent,attempt,maxAge;
  const feed=new GatewayFeed({serial:'GW',aioSerial:p.inverterSerial},{now:()=>now,assumeSingleAio:true,client:{}});
  const reading=observedAtMs=>({observedAtMs,identityVerified:true,singleAio:true,serial:p.inverterSerial,
    socPercent:73,acDischargeW:490,householdLoadW:400,solarW:0,gridExportW:0,gridImportW:0});
  p.pollOnce=()=>{
    assert.equal(p.pollInFlight,false);
    assert(now-p.marstekAioPollStartedAtMs>=10000);
    p.pollInFlight=true;p.marstekAioPollStartedAtMs=sent=now;
    completion=now+delays[attempt++%delays.length];
  };
  for(const drop of [false,true]){
    p.marstekAioEvidence=reading(start-1000);p.marstekAioPollStartedAtMs=start-2594;
    p.pollInFlight=false;attempt=maxAge=0;
    let misses=0,recovered=false;
    for(now=at('43:30');now<=end;now+=100){
      if(p.pollInFlight&&now>=completion){
        if(!drop||attempt<4||attempt>7)p.marstekAioEvidence=reading(sent);
        p.pollInFlight=false;
      }
      if(now%5000===0)p.refreshMarstekScheduledEvidence(now);
      if((now-at('43:30'))%8000)continue;
      const age=now-p.marstekAioEvidence.observedAtMs;
      const get=()=>feed.snapshot({allowAioSiteFallback:true,aioEvidence:p.marstekAioEvidence});
      if(age>=30000){assert.throws(get,/unavailable or stale/);misses++;}
      else {assert.equal(get().meterObservedAtMs,now-age);maxAge=Math.max(maxAge,age);if(misses)recovered=true;}
    }
    console.log({drop,attempt,maxAge,misses,recovered});
    if(drop)assert(misses>0&&recovered);else assert.equal(misses,0);
  }
});
