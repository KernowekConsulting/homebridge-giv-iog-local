'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Broker} = require('../lib/marstek/communications');
const {ecoMeterLease} = require('../lib/marstek/scheduled-evidence');
const {SiteCoordinator} = require('../lib/marstek/site-coordinator');
const {ProposalGuard} = require('../lib/marstek/proposal-guard');
const {GatewayFeed} = require('../lib/marstek/gateway-feed');
const {LocalApiControlSession} = require('../lib/marstek/local-api-control-session');

const context = {ecoEnabled:true, priorityControlEnabled:true, localApiTimed:true};
// Independent reference for the 4% / 12% site. Raw SOC is still reported by both devices.
const usableGap=(a,v)=>Math.abs(Math.max(0,v-12)/.88-Math.max(0,a-4)/.96);
const options = {aioReserve:4, venusReserve:0, venusOutputW:2500, higherDischargeLimitConfirmed:true};

test('replay of contested queue makes time for the AIO safety meter while Stop stays first', async () => {
  const queuedOrder = async priority => {
    let now = 0;
    const broker = new Broker({now:()=>now});
    const held = await broker.acquire('giv-site');
    function queue(name, options) {
      return broker.acquire('giv-site', options).then(release=>({name,release}), ()=>({name,expired:true}));
    }
    const direct = queue('AIO',priority?ecoMeterLease(()=>true):{});
    const gateway = queue('background Gateway',{priority:20});
    const stop = queue('Stop',{priority:100});
    now=3500;
    held();
    const first=await stop;
    now=4500;
    first.release();
    const second=await (priority?direct:gateway);
    now=6750;
    second.release();
    const third=await (priority?gateway:direct);
    assert.equal(third.expired,true);
    return [first.name,second.name,third.name];
  };
  assert.deepEqual(await queuedOrder(false),['Stop','background Gateway','AIO']);
  assert.deepEqual(await queuedOrder(true),['Stop','AIO','background Gateway']);
});

function makeFrame(feed, now, {load, grid=0, aio, venus, aSoc=9, vSoc=31, meterAt=now, venusAt=now, noMeter=false}) {
  const meter = {serial:'CH-FIXTURE',identityVerified:true,singleAio:true,socPercent:aSoc,
    acDischargeW:aio,householdLoadW:load,gridExportW:Math.max(0,grid),gridImportW:Math.max(0,-grid),solarW:0,observedAtMs:meterAt};
  const gateway = noMeter ? {unavailable:true} : feed.snapshot({allowAioSiteFallback:true,aioEvidence:meter});
  return {gateway,venus:{observedAtMs:venusAt,deviceMode:'Passive',identityQualified:true,acDirectionQualified:true,
    acDischargeW:venus,socPercent:vSoc},nowMs:now,context};
}

test('21:49 flight-log replay stops blind output, sheds spill and accelerates only after new qualified evidence', async t => {
  let now = Date.parse('2026-12-14T21:49:15Z');
  let watts = 0;
  const commands = [];
  const feed = new GatewayFeed({serial:'GW-FIXTURE',aioSerial:'CH-FIXTURE'}, {now:()=>now,assumeSingleAio:true,client:{}});
  const planner = new SiteCoordinator(options), guard = new ProposalGuard();
  const client = {async setTimedPower(power, {endAtMs}) {
    commands.push({time:now,power,endAtMs});
    watts=power;
    return {sentAtMs:now,result:{set_result:true}};
  },async getMode() {return {sentAtMs:now,result:{mode:'Passive',ongrid_power:watts}};},close(){}};
  const session = new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,now:()=>now,qualified:true});
  t.after(()=>session.close());
  async function step(timestamp, values, extras={}) {
    now=Date.parse('2026-12-14T'+timestamp+'Z');
    const sample={...makeFrame(feed,now,values),...extras};
    const plan=guard.apply(planner.step(sample),sample);
    await session.apply(plan,sample);
    return plan;
  }

  const load769={load:769,aio:815,grid:2};
  const first=await step('21:49:15',{load:1076,aio:1175,grid:2,venus:0});
  assert(first.venusW>=300);
  assert.equal(watts,300);
  assert(commands.at(-1).endAtMs<=now+30000);
  const spill=await step('21:49:17',{load:789,aio:812,grid:232,venus:299});
  assert(spill.venusW<=17);
  assert.equal(watts,0);
  assert.equal(spill.ecoFallbackIncreaseUntilMs,undefined);

  // Fresh replacement evidence uses the observed load with simulated feedback.
  const recovered=await step('21:49:30',{...load769,venus:0});
  assert.equal(recovered.ecoFallbackIncreaseUntilMs,undefined);
  assert.equal(watts,300);
  const duplicate=await step('21:49:38',{...load769,venus:299,meterAt:Date.parse('2026-12-14T21:49:30Z')});
  assert.equal(duplicate.ecoFallbackIncreaseUntilMs,undefined);
  assert.equal(watts,300);
  const increased=await step('21:49:40',{...load769,venus:299});
  assert(increased.ecoFallbackIncreaseUntilMs>now);
  assert.equal(watts,550);
  assert(commands.at(-1).endAtMs<=now+30000);

  const stopped=await step('21:50:11',{...load769,venus:550,noMeter:true});
  assert.equal(stopped.venusW,0);
  assert.equal(watts,0);
  const back=await step('21:50:18',{...load769,venus:0});
  assert.equal(back.ecoFallbackIncreaseUntilMs,undefined);
  assert.equal(watts,300);
  await step('21:50:26',{...load769,venus:299},{context:{...context,automationHold:true}});
  assert.equal(watts,0);
});

test('closed-loop fallback replay reaches three points with the recorded 769 W sustained demand', async t => {
  let now=Date.parse('2026-12-14T21:49:30Z'), watts=0, aSoc=9, vSoc=31;
  let steps=0;
  const feed=new GatewayFeed({serial:'GW-FIXTURE',aioSerial:'CH-FIXTURE'},{now:()=>now,assumeSingleAio:true,client:{}});
  const planner=new SiteCoordinator(options), guard=new ProposalGuard();
  const client={async setTimedPower(power){watts=power;return {sentAtMs:now,result:{set_result:true}};},
    async getMode(){return {sentAtMs:now,result:{mode:'Passive',ongrid_power:watts}};},close(){}};
  const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,now:()=>now,qualified:true});
  t.after(()=>session.close());
  const load=769, cadence=10000;
  for(;steps<900&&usableGap(aSoc,vSoc)>3;steps++,now+=cadence) {
    const sample=makeFrame(feed,now,{aSoc,vSoc,load,aio:Math.max(0,load-watts)+75,venus:watts});
    const plan=guard.apply(planner.step(sample),sample);
    await session.apply(plan,sample);
    assert(watts>=0&&watts<=load-50);
    aSoc-=(load-watts)*cadence/(13.5*36000000);
    vSoc-=watts*cadence/(5.12*36000000);
  }
  assert(usableGap(aSoc,vSoc)<=3);assert(vSoc>12 && aSoc>4);
  t.diagnostic('Three-point band in '+Math.ceil(steps*cadence/60000)+' simulated minutes at 769 W');
});

test('direct AIO residual includes only measured, bracketed Venus discharge and keeps the 50 W buffer',()=>{
 const {ecoAllocation}=require('../lib/marstek/eco-allocation');
 function target(g={},v={},prior={at:2000,watts:650},nowMs=10500){
  return ecoAllocation({...options,aioCapacityKwh:13.5,venusCapacityKwh:5.12,maxDischargeW:2500,prior,nowMs,
   gateway:{units:[{socPercent:24}],onlineCount:1,batteryEvidenceSource:'aio',siteMeterSource:'aio',aioPowerSource:'aio-verified-poll',
     meterObservedAtMs:8000,unitsObservedAtMs:8000,gridExportW:0,aioDischargeW:450,householdLoadW:400,solarW:0,...g},
   venus:{observedAtMs:10000,identityQualified:true,acDirectionQualified:true,deviceMode:'Passive',acDischargeW:700,socPercent:50,...v}});
 }
 assert.equal(target().targetW,1000);
 assert.equal(target({householdLoadW:1100}).targetW,1050);
 assert.equal(target({aioDischargeW:1800,householdLoadW:1750}).targetW,1980);
 for(const g of [{identityFault:true},{gridExportW:51},{solarW:200},{aioDischargeW:-100},{householdLoadW:1100},{unitsObservedAtMs:7999},{onlineCount:2},{siteMeterSource:'gateway'}])assert.equal(target(g).residualCreditW,0);
 for(const v of [{deviceMode:'Manual'},{identityQualified:false},{acDirectionQualified:false},{observedAtMs:7900},{observedAtMs:11000},{acDischargeW:-300},{socPercent:26}])assert.equal(target({},v).residualCreditW,0);
 assert.equal(target({}, {}, {at:8100,watts:650}).residualCreditW,0);
 assert.equal(target({}, {}, undefined,14000).residualCreditW,0);
 assert.equal(target({aioDischargeW:-100}).targetW,0);
});
test('26-point residual feedback with direct AIO readings, actual timed command path and abrupt load loss',async t=>{
 let now=100000,watts=0,aSoc=24,vSoc=50;
 const feed=new GatewayFeed({serial:'GW-FIXTURE',aioSerial:'CH-FIXTURE'},{now:()=>now,assumeSingleAio:true,client:{}});
 const p=new SiteCoordinator(options),guard=new ProposalGuard();
 const client={async setTimedPower(w){watts=w;return {sentAtMs:now,result:{set_result:true}}},async getMode(){return {sentAtMs:now,result:{mode:'Passive',ongrid_power:watts}}},close(){}};
 const session=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,now:()=>now,qualified:true});
 t.after(()=>session.close());
 async function tick(load){
  const residual=Math.max(0,load-watts),grid=Math.max(0,watts-load);
  const s=makeFrame(feed,now,{load:residual,aio:residual?residual+50:0,grid,venus:watts,aSoc,vSoc,meterAt:now-1500});
  await session.apply(guard.apply(p.step(s),s),s);
  assert(watts>=0&&watts<=Math.max(0,load-50));now+=8000;
  aSoc-=(load-watts)*8000/(13.5*36000000);vSoc-=watts*8000/(5.12*36000000);
 }
 for(let i=0;i<10;i++)await tick(1100);
 assert(watts>=1000);
 await tick(0);assert.equal(watts,0);
 for(let i=0;i<600&&usableGap(aSoc,vSoc)>3;i++)await tick(1100);
 assert(usableGap(aSoc,vSoc)<=3);assert(vSoc>12 && aSoc>4);t.diagnostic('Minutes to three points '+Math.ceil((now-100000)/60000));
});
test('a single direct reading can hold measured support but needs another fresh reading to boost',()=>{
 let now=100000;
 const feed=new GatewayFeed({serial:'GW-FIXTURE',aioSerial:'CH-FIXTURE'},{now:()=>now,assumeSingleAio:true,client:{}});
 const planner=new SiteCoordinator(options);
 const tick=(delta,extra={})=>{
  now+=delta;
  return planner.step(makeFrame(feed,now,{load:400,aio:460,venus:550,meterAt:now-1500,...extra}));
 };
 tick(0,{grid:60});
 const single=tick(8000,{meterAt:now+8000-1500});
 assert(single.venusW<=550);
 const strong=tick(8000);
 assert(strong.venusW>550);
 assert(tick(8000,{grid:250}).venusW<=250);
 assert(tick(8000,{aio:-100}).venusW===0);
});
