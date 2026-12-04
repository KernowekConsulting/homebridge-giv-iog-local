'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {SiteCoordinator,TargetState}=require('../lib/marstek/site-coordinator');
function sample(){return {nowMs:10000,gateway:{observedAtMs:10000,onlineCount:1,units:[{socPercent:80}],gridExportW:0,aioDischargeW:0},venus:{observedAtMs:10000,socPercent:20,acDischargeW:0,acDirectionQualified:true},intent:{mode:'charge',target:100,deadlineMs:100000}};}
test('weighted SOC uses capacities and unavailable member never changes denominator',()=>{const p=new SiteCoordinator(),s=sample();assert.ok(Math.abs(p.step(s).combinedSoc-63.5016)<.01);s.gateway.onlineCount=0;assert.equal(p.step(s).combinedSoc,null);});
for(const scenario of ['old','future','skew','sign','badSOC','offline'])test('fails closed on '+scenario,()=>{const s=sample();if(scenario==='old')s.venus.observedAtMs=0;if(scenario==='future')s.venus.observedAtMs=11000;if(scenario==='skew')s.venus.observedAtMs=6000;if(scenario==='sign')s.venus.acDirectionQualified=false;if(scenario==='badSOC')s.venus.socPercent=101;if(scenario==='offline')s.gateway.onlineCount=0;const r=new SiteCoordinator().step(s);assert.equal(r.aioW,0);assert.equal(r.venusW,0);assert.equal(r.combinedSoc,null);});
test('charging works without an import setting; legacy explicit allowance includes EV consumption',()=>{const s=sample();assert.ok(new SiteCoordinator().step(s).venusW<0);s.gateway.gridExportW=-7000;const r=new SiteCoordinator({importLimitW:10000}).step(s);assert.ok(-r.aioW-r.venusW<=2800);assert.ok(r.estimatedHours>0);s.gateway.gridExportW=-11000;assert.equal(new SiteCoordinator({importLimitW:10000}).step(s).aioW,0);});
test('observed charging is removed before computing replacement allowance',()=>{const s=sample();s.gateway.gridExportW=-9500;s.gateway.aioDischargeW=-2000;s.venus.acDischargeW=-1000;const r=new SiteCoordinator({importLimitW:10000}).step(s);assert.ok(-r.aioW-r.venusW<=3300);});
test('independent reserves cannot be overridden by low combined export target',()=>{const s=sample();s.intent.mode='export';s.intent.target=0;s.gateway.units[0].socPercent=20;s.venus.socPercent=20;const r=new SiteCoordinator().step(s);assert.equal(r.aioW,0);assert.equal(r.venusW,0);assert.equal(r.availableKwh,0);assert.equal(r.reachable,false);});
test('optional assistance fills export headroom and immediately reduces on falling house load',()=>{const s=sample();s.intent=null;s.context={exportActive:true};s.gateway.gridExportW=5000;s.gateway.aioDischargeW=6000;s.venus.socPercent=80;let r=new SiteCoordinator().step(s);assert.equal(r.venusW,800);assert.equal(r.aioW,0);s.gateway.gridExportW=5900;r=new SiteCoordinator().step(s);assert.equal(r.venusW,0);s.context={};assert.equal(new SiteCoordinator().step(s).reason,'idle');});
test('proposals account for PV and existing Venus output without double counting',()=>{const s=sample();s.intent.mode='export';s.intent.target=20;s.venus.socPercent=80;s.gateway.gridExportW=5800;s.gateway.aioDischargeW=5000;s.venus.acDischargeW=800;const r=new SiteCoordinator().step(s);assert.ok(r.aioW+r.venusW<=5800);});
test('charge and export targets complete without initiating reverse action',()=>{const p=new SiteCoordinator(),s=sample();s.intent.target=50;assert.equal(p.step(s).complete,true);s.intent.mode='export';s.intent.target=90;assert.equal(p.step(s).complete,true);});
for(const context of [{emergencyStop:true},{automationHold:true},{externalOwner:true}])test('holds under '+JSON.stringify(context),()=>{const s=sample();s.context=context;const r=new SiteCoordinator({importLimitW:10000}).step(s);assert.equal(r.aioW,0);assert.equal(r.venusW,0);});
test('IOG target independent of overnight target and stale dispatch cannot charge',()=>{const s=sample();s.intent=null;s.context={iogEnabled:true,iogActive:true,iogMode:'charge',iogFresh:true,iogFetchedAtMs:10000,iogTargetSoc:100,nightTargetSoc:50};const p=new SiteCoordinator({importLimitW:10000});assert.ok(p.step(s).aioW<0);s.context.overnightEnabled=true;s.context.nightActive=true;assert.equal(p.step(s).complete,true);s.context.nightActive=false;s.context.iogFresh=false;assert.equal(p.step(s).reason,'iog-stale');});
test('state restart restores preferences but never resumes intent; corrupt state refuses startup',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'site-target-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'state.json'),state=new TargetState(file);state.set('charge',85);state.start('charge',10000);const recovered=new TargetState(file);assert.equal(recovered.targets.charge,85);assert.equal(recovered.intent,null);assert.equal(recovered.recovery,'interrupted-action-held');state.cancel();assert.equal(state.intent,null);fs.writeFileSync(file,'broken');assert.throws(()=>new TargetState(file));});
test('two hour plant with varying EV demand obeys every import allowance and makes charging progress',()=>{const p=new SiteCoordinator({importLimitW:12000}),s=sample();s.gateway.units[0].socPercent=20;let ac=0;for(let i=0;i<3600;i++){const other=1000+(i%300<150?7000:0);s.nowMs=10000+i*2000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;s.intent.deadlineMs=10000000;s.gateway.gridExportW=-other;const r=p.step(s);assert.ok(other-r.aioW-r.venusW<=11802);s.gateway.units[0].socPercent=Math.min(100,s.gateway.units[0].socPercent-r.aioW*2*.92/3600000/13.5*100);s.venus.socPercent=Math.min(100,s.venus.socPercent-r.venusW*2*.92/3600000/5.12*100);ac+=(-r.aioW-r.venusW)*2/3600000;}assert.ok(p.step(s).combinedSoc>60);assert.ok(ac>5);});
test('native HAP dimmers retain targets, arm only with fresh membership, cancel and recover safely',async t=>{
 const hb=require.resolve('homebridge');let entry;try{entry=require.resolve('@homebridge/hap-nodejs',{paths:[path.dirname(hb)]});}catch{entry=require.resolve('hap-nodejs',{paths:[path.dirname(hb)]});}const hap=require(entry),{SiteHomebridge}=require('../lib/marstek/site-homebridge');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'site-hap-'));class Accessory extends hap.Accessory{constructor(name,id){super(name,id);this.context={};}}
 const accessories=[],api={hap,platformAccessory:Accessory,user:{storagePath:()=>directory},registerPlatformAccessories(_p,_a,list){accessories.push(...list);}};
 const ui=new SiteHomebridge({debug(){}},api,{marstekSitePreviewEnabled:true,marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'sim-venus',marstekDevices:[{id:'sim-venus',host:'127.0.0.1'}],marstekSiteImportLimitW:12000});t.after(()=>{ui.stop();fs.rmSync(directory,{recursive:true,force:true});});ui.start();assert.equal(accessories.length,3);
 const s=sample();s.nowMs=Date.now();s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;s.intent=null;ui.sample(s);
 await ui.tiles.charge.level.handleSetRequest(90);assert.equal(ui.state.targets.charge,90);await ui.tiles.charge.on.handleSetRequest(true);assert.equal(ui.state.intent.target,90);
 ui.sample(s);assert.equal(ui.latest.result.reason,'charge-budgeted');assert.equal(ui.latest.result.shadowOnly,true);
 await ui.tiles.charge.on.handleSetRequest(false);assert.equal(ui.state.intent,null);assert.ok(ui.tiles.soc.level.props.perms.every(p=>p!==hap.Perms.PAIRED_WRITE));
 s.gateway.onlineCount=0;ui.sample(s);await assert.rejects(ui.tiles.export.on.handleSetRequest(true));
});
test('near-reserve power tapers to preserve energy for delayed response',()=>{const s=sample();s.intent.mode='export';s.intent.target=0;s.gateway.units[0].socPercent=20.01;s.venus.socPercent=20.01;const r=new SiteCoordinator().step(s);assert.ok(r.aioW>0&&r.aioW<400);assert.ok(r.venusW>0&&r.venusW<120);});

test('AIO retains export priority while Venus covers a 2 kW household deficit',()=>{
 const coordinator=new SiteCoordinator({exportLimitW:6000,venusOutputW:2500,higherDischargeLimitConfirmed:true});
 const state=sample();
 state.intent=null;
 state.context={exportActive:true};
 state.gateway.aioDischargeW=6000;
 state.gateway.gridExportW=4000;
 state.venus.acDischargeW=0;
 state.venus.socPercent=80;
 const plan=coordinator.step(state);
 assert.equal(plan.aioW,0);
 assert.equal(plan.venusW,2000-coordinator.marginW);
 state.gateway.gridExportW=6000;
 assert.equal(coordinator.step(state).venusW,0);
});

test('each duration preserves the percentage preferences and is not resumed after restart', t => {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'site-timed-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 for(const family of ['charge','export']){
  for(const minutes of [30,60,90,120]){
   const file=path.join(directory,family+minutes+'.json'),state=new TargetState(file);
   state.set(family,45);
   state.startTimed({family,minutes,kind:family+minutes},10000,{target:family==='charge'?90:0});
   assert.equal(state.intent.deadlineMs,10000+minutes*60000);
   assert.equal(state.targets[family],45);
   assert.equal(new TargetState(file).intent,null);
  }
 }
});

test('timed export covers net household demand within reserve, meter and deadline limits', () => {
 const planner=new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true});
 const s=sample();
 s.intent={mode:'export',target:0,deadlineMs:20000,tileKind:'export30',aioFloor:30,aioLimitW:6000};
 Object.assign(s.gateway,{gridExportW:4600,aioDischargeW:6000,householdLoadW:1600,solarW:200});
 s.venus.socPercent=80;
 let plan=planner.step(s);
 assert.equal(plan.aioW,6000);
 assert.equal(plan.venusW,1200);
 assert.equal(plan.actionEndAtMs,20000);
 assert.equal(plan.aioW+plan.venusW+4600-6000,5800);
 s.gateway.householdLoadW=300;
 s.gateway.gridExportW=5900;
 assert.equal(planner.step(s).venusW,0);
 s.gateway.units[0].socPercent=30;
 plan=planner.step(s);
 assert.deepEqual([plan.aioW,plan.venusW],[0,0]);
 s.gateway.units[0].socPercent=80;
 s.context={localApiTimed:true};
 s.nowMs=17000;
 assert.equal(planner.step(s).reason,'telemetry-unavailable');
 s.nowMs=20000;
 s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;
 assert.equal(planner.step(s).reason,'intent-expired');
});

test('timed charge applies the configured ceiling to each battery and shares import headroom', () => {
 const planner=new SiteCoordinator({importLimitW:4500});
 const s=sample();
 s.intent={mode:'charge',target:60,deadlineMs:20000,tileKind:'charge30'};
 s.gateway.gridExportW=-3000;
 let plan=planner.step(s);
 assert.equal(plan.aioW,0);
 assert.equal(plan.venusW,-1300);
 s.venus.socPercent=60;
 plan=planner.step(s);
 assert.equal(plan.complete,true);
});

function observedExportSample() {
 const s = sample();
 s.intent = null;
 s.gateway.units[0].socPercent = 43;
 s.context = {ecoEnabled:true, localApiTimed:true, observeUnownedExport:true};
 Object.assign(s.gateway, {meterObservedAtMs:9900, topologyObservedAtMs:9800,
  aioPowerSource:'IR1702', siteMeterSource:'gateway', aioDischargeW:5921,
  gridExportW:4991, householdLoadW:930, solarW:0});
 Object.assign(s.venus, {socPercent:66, identityQualified:true, deviceMode:'Passive'});
 return s;
}

test('observed AIO export from the field offers Venus headroom without taking over the inverter', () => {
 const p = new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true});
 const s = observedExportSample();
 const plan = p.step(s);
 assert.equal(plan.reason,'observed-export-house-support');
 assert.equal(plan.aioW,0);
 assert.equal(plan.venusW,880);
 assert.equal(plan.leaseUntilMs,39800);
 assert.equal(s.gateway.gridExportW + plan.venusW + (6000 - s.gateway.aioDischargeW), 5950);
 // Previously delivered Venus power is replaced, not added to the new allowance.
 s.gateway.gridExportW += 650;
 s.venus.acDischargeW = 650;
 assert.equal(p.step(s).venusW,880);
 // A load drop or PV increase can consume the headroom.
 s.gateway.gridExportW = 5990;
 s.gateway.householdLoadW = 30;
 assert.equal(p.step(s).venusW,0);
});

test('unowned export assistance respects reserves, qualified power and evidence', () => {
 const p = new SiteCoordinator({venusOutputW:500});
 const plan = s => p.step(s);
 assert.equal(plan(observedExportSample()).venusW,500);
 for (const change of [
  s => {s.venus.socPercent=20;},
  s => {s.gateway.solarW=930;},
  s => {s.gateway.topologyObservedAtMs=1000;},
  s => {s.gateway.meterObservedAtMs=4000;},
  s => {s.gateway.siteMeterSource='aio';},
  s => {s.gateway.aioDischargeW=100;},
  s => {s.context.observeUnownedExport=false;},
  s => {s.context.emergencyStop=true;},
  s => {s.context.iogEnabled=true;},
 ]) {
  const s = observedExportSample();
  change(s);
  assert.equal(plan(s).venusW,0);
 }
});
