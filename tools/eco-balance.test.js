'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {SiteCoordinator}=require('../lib/marstek/site-coordinator');
function sample(a=70,v=70){return {nowMs:10000,gateway:{observedAtMs:10000,onlineCount:1,units:[{socPercent:a}],gridExportW:0,aioDischargeW:1000},venus:{observedAtMs:10000,socPercent:v,acDischargeW:0,acDirectionQualified:true,identityQualified:true},context:{ecoEnabled:true,localApiTimed:true}};}
function settle(p,s,n=12){let r;for(let i=0;i<n;i++){s.nowMs+=8000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;r=p.step(s);s.venus.acDischargeW=r.venusW;s.gateway.aioDischargeW=1000-r.venusW;}return r;}
test('equal SOC shares capacity rather than displacing the entire AIO output',()=>{const s=sample(),r=settle(new SiteCoordinator(),s);assert(Math.abs(r.venusW-275)<2);assert.equal(r.aioW,0);});
test('observed 29/71 gap gives Venus a larger bounded contribution',()=>{const s=sample(29,71),r=settle(new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true}),s);assert.equal(r.venusW,950);assert.equal(r.ecoAllocation.catchingUp,true);});
for(const limit of [800,2500])for(const count of [1,2,3])test(`six hour house/PV/load-step model: ${count} AIO, ${limit}W Venus`,()=>{
 const p=new SiteCoordinator({venusOutputW:limit,higherDischargeLimitConfirmed:limit>800,aioReserve:5,venusReserve:5}),s=sample(65,95);s.gateway.units=Array.from({length:count},()=>({socPercent:65}));s.gateway.onlineCount=count;let energy=0,initialGap=30,minGap=30;
 for(let i=0;i<2700;i++){
  const demand=i%600<50?2300:i%600<100?-500:350+(i%240<100?400:0);
  s.nowMs+=8000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;
  s.gateway.gridExportW=s.gateway.aioDischargeW+s.venus.acDischargeW-demand;
  const r=p.step(s),v=r.venusW;assert(v<=limit&&v>=-2500);if(v>0)assert(v<=Math.max(0,demand-50)+1);
  const a=demand-v;s.venus.socPercent=Math.min(100,s.venus.socPercent-v*8/3600000/5.12*100);
  for(const u of s.gateway.units)u.socPercent=Math.min(100,u.socPercent-a*8/3600000/(13.5*count)*100);
  s.venus.acDischargeW=v;s.gateway.aioDischargeW=a;energy+=Math.max(0,v)*8/3600000;
  minGap=Math.min(minGap,s.venus.socPercent-s.gateway.units[0].socPercent);
 }
 assert(energy>1);assert(minGap<initialGap/2);assert(s.venus.socPercent>=5);
});
test('higher AIO SOC conserves Venus and low demand cannot be converted to extra export',()=>{const s=sample(90,30),p=new SiteCoordinator();assert.equal(settle(p,s).venusW,0);s.venus.socPercent=90;settle(p,s);s.gateway.aioDischargeW=0;s.gateway.gridExportW=s.venus.acDischargeW-75;s.nowMs+=8000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;assert(p.step(s).venusW<=25);});
test('charge, export, IOG, grace/hold and stale IOG keep priority over balancing',()=>{for(const kind of ['charge','export','iog','grace','hold','stale-iog']){const s=sample(29,71),p=new SiteCoordinator();if(['charge','export'].includes(kind))s.intent={mode:kind,target:kind==='charge'?100:10,deadlineMs:100000};else if(kind==='hold')s.context.automationHold=true;else Object.assign(s.context,{iogEnabled:true,iogActive:true,iogMode:kind==='grace'?'pause':'charge',iogFresh:kind!=='stale-iog',iogFetchedAtMs:s.nowMs,iogTargetSoc:100});const r=p.step(s);assert.notEqual(r.controlKind,'eco',kind);assert.equal(r.ecoAllocation,undefined);}});
test('Venus reserve and deliberate AIO charging prohibit Venus discharge',()=>{for(const charge of [false,true]){const s=sample(70,charge?80:20),p=new SiteCoordinator();if(charge)s.gateway.aioDischargeW=-1000;assert(p.step(s).venusW<=0);}});
test('repeated frames and legacy Modbus policy retain established behaviour',()=>{const s=sample(),p=new SiteCoordinator();const first=p.step(s);assert.equal(p.step(s).venusW,first.venusW);delete s.context.localApiTimed;const r=new SiteCoordinator().step(s);assert.equal(r.ecoAllocation,undefined);assert.equal(r.venusW,300);});
const hap=require('@homebridge/hap-nodejs'),{SiteHomebridge}=require('../lib/marstek/site-homebridge');class Accessory extends hap.Accessory{constructor(n,id){super(n,id);this.context={};}}
function rig(t){let now=10000;const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eco-balance-')),api={hap,platformAccessory:Accessory,user:{storagePath:()=>dir},registerPlatformAccessories(){}};const ui=new SiteHomebridge({debug(){}},api,{marstekTimedApi:true,marstekSitePreviewEnabled:true,marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'v',marstekDevices:[{id:'v',host:'127.0.0.1'}]},{now:()=>now});ui.start();t.after(()=>{ui.stop();fs.rmSync(dir,{recursive:true,force:true});});const s=sample();return {ui,s,tick:()=>{now+=8000;s.nowMs=s.gateway.observedAtMs=s.venus.observedAtMs=now;return ui.sample(s);}};}
for(const hold of ['qualification-stale','identity-unqualified'])test('fresh matching qualification recovers '+hold+' without reviving Export To',t=>{const r=rig(t);r.ui.state.start('export',10000);r.s.venus.identityQualified=false;r.s.venus.identityQualificationReason=hold==='qualification-stale'?'identity-stale':'settings-mismatch';r.tick();assert.equal(r.ui.state.intent,null);assert.equal(r.ui.authority.state.hold,hold);for(let i=0;i<4;i++)r.tick();assert.equal(r.ui.authority.state.hold,hold);r.s.venus.identityQualified=true;delete r.s.venus.identityQualificationReason;for(let i=0;i<3;i++)r.tick();assert.equal(r.ui.authority.state.hold,null);assert.equal(r.ui.state.intent,null);assert.equal(r.ui.latest.result.controlKind,'eco');});
test('duplicates and mismatching identities never release a qualification hold',t=>{const r=rig(t);r.ui.authority.hold('identity-unqualified');r.s.venus.identityQualified=false;for(let i=0;i<10;i++)r.tick();assert.equal(r.ui.authority.state.hold,'identity-unqualified');r.s.venus.identityQualified=true;r.tick();for(let i=0;i<10;i++){r.s.nowMs+=100;r.ui.sample(r.s);}assert.equal(r.ui.authority.state.hold,'identity-unqualified');});
test('qualification distinguishes aged identity from settings/device changes',async t=>{
 const {LocalApiCommissioning,signature,save}=require('../lib/marstek/local-api-commissioning'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'eco-identity-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let now=100000;
 const config={marstekGatewaySerial:'GW2412G068',marstekGatewayHost:'127.0.0.1',marstekDevices:[{id:'v',host:'127.0.0.1'}]},q=new LocalApiCommissioning(config,dir,{now:()=>now}),binding={model:'VenusE 3.0',mac:'cc:c8:37:a1:b4:40',firmware:{api:'144'},src:'VenusE 3.0-ccc837a1b440'};
 save(q.paths.certificate,{schema:1,transport:'local-api',policyRevision:'priority-20261111',tests:['lease-budget-feedback'],requestQuietMs:2000,signature:signature(config),binding});
 const model={binding,requestQuietMs:2000,identityAtMs:now-require('../lib/marstek/local-api-monitor').IDENTITY_MAX_AGE_MS-1};assert.equal(await q.qualification(null,model),null);assert.equal(q.lastQualification.reason,'identity-stale');model.identityAtMs=now;assert(await q.qualification(null,model));
 model.binding={...binding,mac:'11:22:33:44:55:66'};assert.equal(await q.qualification(null,model),null);assert.equal(q.lastQualification.reason,'identity-mismatch');model.binding=binding;config.marstekLocalApiPort=30001;assert.equal(await q.qualification(null,model),null);assert.equal(q.lastQualification.reason,'settings-mismatch');
});
test('three fresh qualification observations can span ordinary communication gaps',t=>{const r=rig(t);r.ui.authority.hold('qualification-stale');r.tick();r.s.nowMs+=45000;r.ui.now=()=>r.s.nowMs;r.s.gateway.observedAtMs=r.s.venus.observedAtMs=r.s.nowMs;r.ui.sample(r.s);r.s.nowMs+=8000;r.s.gateway.observedAtMs=r.s.venus.observedAtMs=r.s.nowMs;r.ui.sample(r.s);assert.equal(r.ui.authority.state.hold,null);});
test('single AIO verified site meter bridges Gateway gaps with original timestamp and serial',()=>{
 let now=100000;const {GatewayFeed}=require('../lib/marstek/gateway-feed'),f=new GatewayFeed({serial:'GW2412G068',aioSerial:'CH2344G083'},{now:()=>now,client:{}});f.knownCount=1;f.topologySample={observedAtMs:now-50000,values:[0,1,0]};
 const a={singleAio:true,identityVerified:true,serial:'CH2344G083',observedAtMs:now-10000,socPercent:29,acDischargeW:930,gridExportW:0,gridImportW:15,householdLoadW:917,solarW:0};
 const get=()=>f.snapshot({aioEvidence:a,allowAioSiteFallback:true}),s=get();assert.equal(s.siteMeterSource,'aio');assert.equal(s.gridExportW,-15);assert.equal(s.observedAtMs,a.observedAtMs);assert.equal(s.aioDischargeW,930);assert.throws(()=>f.snapshot({aioEvidence:a}));
 for(const mutation of [()=>a.serial='OTHER',()=>a.observedAtMs=now-31000,()=>f.knownCount=2,()=>f.topologySample.observedAtMs=now-86400001,()=>a.householdLoadW=NaN,()=>f.identityFault=true]){const old={...a},count=f.knownCount,ts=f.topologySample.observedAtMs;mutation();assert.throws(get);Object.assign(a,old);f.knownCount=count;f.topologySample.observedAtMs=ts;f.identityFault=false;}
});
test('AIO fallback recovery tolerates a 30 second evidence cadence without accepting stale power',t=>{
 const r=rig(t);r.ui.authority.hold('operator-hold');r.s.gateway.siteMeterSource='aio';r.tick();r.ui.now=()=>r.s.nowMs;
 for(let i=0;i<2;i++){r.s.nowMs+=31000;r.s.gateway.observedAtMs=r.s.venus.observedAtMs=r.s.nowMs;r.ui.sample(r.s);}
 assert.equal(r.ui.authority.state.hold,null);assert.equal(r.ui.state.intent,null);
 r.ui.authority.hold('operator-hold');r.s.nowMs+=31000;for(let i=0;i<4;i++){r.s.nowMs+=1000;r.s.venus.observedAtMs=r.s.nowMs;r.ui.sample(r.s);}assert.equal(r.ui.authority.state.hold,'operator-hold');
});
test('expired proposal uses fresh measured Eco power to progress, without reviving old authority',()=>{
 const {ProposalGuard}=require('../lib/marstek/proposal-guard'),guard=new ProposalGuard(),s=sample();s.venus.deviceMode='Passive';let p={controlKind:'eco',venusW:900,aioW:0,combinedSoc:70,leaseUntilMs:s.nowMs+30000};assert.equal(guard.apply(p,s).venusW,300);
 s.nowMs+=31000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;s.venus.acDischargeW=299;p={...p,leaseUntilMs:s.nowMs+30000};assert.equal(guard.apply(p,s).venusW,599);
 const paused=guard.apply({...p,venusW:0,reason:'held'},s);assert.equal(paused.venusW,0);
 s.nowMs+=31000;s.gateway.observedAtMs=s.venus.observedAtMs=s.nowMs;s.venus.acDischargeW=300;s.venus.observedAtMs-=31000;assert.equal(guard.apply({...p,leaseUntilMs:s.nowMs+30000},s).venusW,300);
});
test('switching to a fresh earlier AIO meter does not invent a clock regression or restart ramp at zero',()=>{
 const {ProposalGuard}=require('../lib/marstek/proposal-guard'),p=new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true}),guard=new ProposalGuard(),s=sample(29,71);s.venus.deviceMode='Passive';s.venus.acDischargeW=300;s.gateway.aioDischargeW=700;s.gateway.siteMeterSource='gateway';let r=p.step(s);r=guard.apply(r,s);assert(r.venusW>=300);
 s.nowMs+=8000;s.venus.observedAtMs=s.nowMs;s.gateway.siteMeterSource='aio';s.gateway.observedAtMs-=1000;s.venus.acDischargeW=300;
 r=guard.apply(p.step(s),s);assert.equal(r.reason,'eco-house-support');assert(r.venusW>300&&r.venusW<=600);
 s.nowMs+=8000;s.venus.observedAtMs=s.nowMs;s.gateway.observedAtMs-=1;assert.equal(guard.apply(p.step(s),s).reason,'guard-time-regression');
});
test('cached site layout survives a restart but never supplies cached power or extends its lifetime',()=>{
 const {GatewayFeed}=require('../lib/marstek/gateway-feed');let now=100000000;const old=now-3600000,layout={serial:'GW2412G068',onlineCount:1,units:[{socPercent:95}],topologyObservedAtMs:old,observedAtMs:now-1000,siteMeterSource:'aio'};
 const make=x=>new GatewayFeed({serial:'GW2412G068',aioSerial:'CH2344G083'},{now:()=>now,client:{},initialTopology:x}),f=make(layout),a={singleAio:true,identityVerified:true,serial:'CH2344G083',observedAtMs:now-1000,socPercent:26,acDischargeW:800,gridExportW:0,gridImportW:0,householdLoadW:800,solarW:0};
 assert.equal(f.knownCount,1);assert.equal(f.topologySample,undefined);assert.throws(()=>f.snapshot());const g=f.snapshot({aioEvidence:a,allowAioSiteFallback:true});assert.equal(g.topologyObservedAtMs,old);assert.equal(g.observedAtMs,a.observedAtMs);assert.equal(g.units[0].socPercent,26);assert.equal(make({...layout,serial:'OTHER'}).knownCount,undefined);assert.equal(make({...layout,onlineCount:2}).knownCount,undefined);now+=86400000;assert.throws(()=>f.snapshot({aioEvidence:{...a,observedAtMs:now},allowAioSiteFallback:true}));
});
test('calm Eco spaces increases but still reduces immediately and never extends a lease while waiting',async()=>{
 const {LocalApiControlSession}=require('../lib/marstek/local-api-control-session');let now=100000,power=0;const writes=[],client={async setTimedPower(p,o){assert(o.valid());power=p;writes.push({p,end:o.endAtMs});return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:power}};},close(){}};
 const c=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,qualified:true,now:()=>now}),s=()=>({gateway:{observedAtMs:now},venus:{observedAtMs:now,deviceMode:'Passive',acDischargeW:power},context:{localApiTimed:true}}),p={controlKind:'eco',reason:'eco-house-support',venusW:500,aioW:0,availableKwh:3};
 try{await c.apply(p,s());const end=c.timed.active.endAtMs;now+=8000;await c.apply({...p,venusW:900},s());assert.equal(power,500);assert.equal(writes.length,1);assert.equal(c.timed.active.endAtMs,end);now+=8000;await c.apply({...p,venusW:200},s());assert.equal(power,200);now+=31000;await c.apply({...p,venusW:900},s());assert.equal(power,900);await c.revoke();assert.equal(power,0);}finally{await c.close();}
});
test('explicit single-AIO site works without a Gateway count and observed multiple membership wins',()=>{
 const {GatewayFeed}=require('../lib/marstek/gateway-feed'),now=100000,f=new GatewayFeed({serial:'GW2412G068',aioSerial:'CH2344G083'},{now:()=>now,client:{},assumeSingleAio:true}),a={singleAio:true,identityVerified:true,serial:'CH2344G083',observedAtMs:now,socPercent:26,acDischargeW:800,gridExportW:0,gridImportW:0,householdLoadW:800,solarW:0};
 const g=f.snapshot({aioEvidence:a,allowAioSiteFallback:true});assert.equal(g.topologyEvidenceSource,'configured-single-aio');assert.equal(g.topologyObservedAtMs,null);assert.equal(g.observedAtMs,now);f.knownCount=2;assert.throws(()=>f.snapshot({aioEvidence:a,allowAioSiteFallback:true}));f.knownCount=1;f.identityFault=true;assert.throws(()=>f.snapshot({aioEvidence:a,allowAioSiteFallback:true}));
});
test('IR1701 zero or a conflicting online count cannot be overwritten by the single-AIO declaration',async()=>{
 const {GatewayFeed}=require('../lib/marstek/gateway-feed'),now=100000;let online=1;const client={async readInputRegisters(base){return {inverterSerial:'GW2412G068',deviceAddress:17,transparentFunction:4,baseRegister:base,requestSentAtMs:now,values:[0,online,0]};}},f=new GatewayFeed({serial:'GW2412G068',aioSerial:'CH2344G083'},{now:()=>now,client,assumeSingleAio:true});
 await f.read(1700,3);assert.equal(f.knownCount,1);online=0;await f.read(1700,3);assert.equal(f.knownCount,null);online=2;await f.read(1700,3);assert.equal(f.knownCount,null);
 const cached=new GatewayFeed({serial:'GW2412G068'},{now:()=>now,client,assumeSingleAio:true,initialTopology:{serial:'GW2412G068',onlineCount:0,units:[]}});assert.equal(cached.knownCount,null);
});
test('collection continuity allows a full bounded grace after a valid paced AIO sample',async t=>{
 const {ShadowService}=require('../lib/marstek/shadow-service');let now=100000,unavailable=false,stops=0;const gateway={observedAtMs:75000,meterObservedAtMs:75000,siteMeterSource:'aio',onlineCount:1},s=new ShadowService({now:()=>now,monotonic:()=>now,periodMs:8000,continuityMs:30000,deadlineMs:45000,readGateway:async()=>unavailable?{unavailable:true}:gateway,readVenus:async()=>({observedAtMs:now,acDischargeW:300}),planProvider:async sample=>{assert.equal(sample.gateway.observedAtMs,75000);return {venusW:300,leaseUntilMs:now+30000,reason:'eco-house-support'};},onUnavailable:async()=>{stops++;}});t.after(()=>s.stop());
 await s.tick();assert.equal(s.lastObservationAt,100000);unavailable=true;now+=8000;await s.tick();assert.equal(stops,0);assert.equal(s.lastResult.request.reason,'observation-delayed');assert.equal(gateway.observedAtMs,75000);now+=23000;await s.tick();await s.stopAction;assert(stops>0);assert.equal(s.lastObservationAt,100000);
});
test('confirmed offline AIO hands house demand to Venus without inventing total SOC or exporting',()=>{
 const s=sample(80,70),p=new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true});
 Object.assign(s.gateway,{onlineCount:0,units:[],aioOfflineConfirmed:true,siteMeterSource:'gateway',gridExportW:-1200,aioDischargeW:0});
 s.venus.deviceMode='Passive';
 const plan=()=>p.step(s);
 assert.equal(plan().venusW,1150);assert.equal(plan().aioW,0);assert.equal(plan().combinedSoc,null);
 s.gateway.gridExportW=-3200;assert.equal(plan().venusW,2500);
 s.venus.acDischargeW=1100;s.gateway.gridExportW=1100;assert.equal(plan().venusW,0);
 s.gateway.gridExportW=-1200;
 for(const [source,key,value] of [[s.venus,'socPercent',20],[s.venus,'identityQualified',false],[s.venus,'observedAtMs',0],[s.gateway,'observedAtMs',3999],[s.gateway,'aioOfflineConfirmed',false],[s.context,'automationHold',true],[s.context,'exportActive',true],[s.context,'iogEnabled',true]]){
  const previous=source[key];source[key]=value;assert.equal(plan().venusW,0,key);source[key]=previous;
 }
 Object.assign(s.context,{priorityControlEnabled:true,iogEnabled:true,iogFresh:true,iogFetchedAtMs:s.nowMs,iogActive:true,iogMode:'charge',iogEndAtMs:90000,iogTargetSoc:100,
  aioEvidence:{observedAtMs:s.nowMs,identityVerified:true,singleAio:true,socPercent:75,acDischargeW:0}});
 assert.equal(plan().venusW,0);assert.equal(plan().reason,'await-aio-evidence');
 s.context.iogActive=false;
 Object.assign(s.gateway,{aioOfflineConfirmed:false,onlineCount:1,units:[{socPercent:75}],aioDischargeW:1200});
 assert.equal(plan().reason,'eco-house-support');assert(plan().combinedSoc>70);
});
test('Gateway confirms offline only with fresh zero membership and no conflicting measured AIO watts',async()=>{
 const {GatewayFeed}=require('../lib/marstek/gateway-feed');let now=10000,online=0,ac=0,serial='GW2412G068';
 const client={async readInputRegisters(base){assert.notEqual(base,1800);return {inverterSerial:serial,deviceAddress:17,transparentFunction:4,baseRegister:base,requestSentAtMs:now,values:base===1700?[0,online,ac]:[64336,0,1200]};}};
 const f=new GatewayFeed({serial},{now:()=>now,client});await f.tick();
 const get=aioEvidence=>f.snapshot({allowAioSiteFallback:true,aioEvidence});
 assert.equal(get().aioOfflineConfirmed,true);assert.equal(get().gridExportW,-1200);assert.throws(()=>f.snapshot());
 assert.throws(()=>get({identityVerified:true,observedAtMs:now,acDischargeW:1000}));now+=6001;assert.throws(()=>get());
 ac=64536;await f.tick();assert.throws(()=>get());
 serial='wrong';await assert.rejects(f.tick());assert.throws(()=>get(),/identity/);
});
test('offline Venus commands expire within 30 seconds and stale queued plans write no power',async()=>{
 const {LocalApiControlSession}=require('../lib/marstek/local-api-control-session');let now=100000,power=0;const writes=[];
 const client={async setTimedPower(p,o){assert(o.valid());power=p;writes.push(p);return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:power}};},close(){}};
 const c=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,qualified:true,now:()=>now});
 const s=()=>({gateway:{observedAtMs:now,aioOfflineConfirmed:true},venus:{observedAtMs:now,deviceMode:'Passive',acDischargeW:power},context:{localApiTimed:true}});
 const p={evidenceKind:'aio-offline-eco',controlKind:'eco',venusW:1150,aioW:0,availableKwh:3,leaseUntilMs:now+5000};
 try{await c.apply(p,s());assert.equal(power,1150);assert.equal(c.timed.active.endAtMs,now+30000);
  now+=6000;await c.apply(p,s());assert.equal(power,0);assert.deepEqual(writes,[1150,0]);
 }finally{await c.close();}
});

test('operation evidence measures battery and grid energy separately and breaks at observation gaps', t => {
 const {OperationEvidence}=require('../lib/marstek/operation-evidence');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'operation-evidence-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let journal=new OperationEvidence(dir,{});
 const start=Date.parse('2026-11-17T06:00:00Z');
 const context={iogActive:true,iogEnabled:true,iogGraceActive:true,iogEndAtMs:start+600000};
 const plan={reason:'scheduled-charge',venusW:-500,chargeTargetSoc:100};
 const push=(offset, {gap=false, held=null, policy=context, result=plan}={})=>{
  const at=start+offset;
  journal.record({nowMs:at,context:policy,gateway:gap?{unavailable:true}:{observedAtMs:at,gridExportW:-1400,aioDischargeW:-900,units:[{socPercent:80}]},
   venus:{observedAtMs:at,socPercent:75,acDischargeW:-500,identityQualified:!gap,acDirectionQualified:true}},result,null,held);
 };
 push(0);push(10000);push(10000);push(20000,{gap:true,held:'stop-unconfirmed'});push(25000);push(35000);
 const file=path.join(dir,'battery-operations-2026-11-17.json');
 journal=new OperationEvidence(dir,{});
 push(45000);
 const exportContext={exportActive:true,exportSource:'Octopus Agile Export',exportOccurrence:'sale-1',exportExpectedKwh:2.1,exportPricePence:22};
 push(55000,{policy:exportContext,result:{reason:'peak-export-assistance',venusW:300}});
 const [grace,exportWindow]=Object.values(JSON.parse(fs.readFileSync(file)).windows);
 assert.deepEqual([grace.kind,exportWindow.kind],['iog-grace','Octopus Agile Export']);
 assert.deepEqual([grace.venus.startSoc,grace.venus.endSoc],[75,75]);
 assert.equal(grace.venus.coveredMs,20000);
 assert.equal(grace.aio.inWh,5);
 assert(Math.abs(grace.venus.inWh-500*20/3600)<1e-9);
 assert(Math.abs(grace.grid.inWh-1400*20/3600)<1e-9);
 assert(grace.transitions.some(e=>e.hold==='stop-unconfirmed'));
 assert.equal(grace.nextObservedOperation.operation,'sale-1');
 assert.equal(exportWindow.plannedExportKwh,2.1);
 assert.equal(exportWindow.exportPricePence,22);
 assert.equal(exportWindow.maxRequestedDischargeW,300);
 assert.equal(exportWindow.grid.outWh,0);
});

test('fuller Venus carries steady demand up to the catch-up and device ceilings',()=>{
 const {ecoAllocation}=require('../lib/marstek/eco-allocation');
 const s=sample(36,55);
 const plan=(load,limit)=>ecoAllocation({gateway:{...s.gateway,aioDischargeW:load},venus:s.venus,aioCapacityKwh:13.5,venusCapacityKwh:5.12,aioReserve:10,venusReserve:10,maxDischargeW:limit});
 assert.equal(plan(1123,2500).targetW,1073);
 assert.equal(plan(3000,2500).targetW,1980);
 assert.equal(plan(3000,800).targetW,800);
 s.venus.socPercent=38;
 assert.equal(plan(1123,2500).catchingUp,false);
 // The E3 floor exceeds the 10% configured reserve.
 const usableShare=(5.12*.88)/(13.5*.90+5.12*.88);
 assert(Math.abs(plan(1123,2500).targetW-1123*usableShare)<1e-6);
});

test('Eco sheds measured spill on the next fresh Gateway pair and preserves stale/fallback handling', () => {
 for (const evidence of ['fresh', 'stale', 'aio']) {
  const s=sample(29,71), p=new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true});
  Object.assign(s.gateway,{siteMeterSource:'gateway',meterObservedAtMs:s.nowMs,aioDischargeW:550,gridExportW:0});
  Object.assign(s.venus,{deviceMode:'Passive',acDischargeW:1500});
  assert.equal(p.step(s).venusW,1800);
  s.nowMs+=8000;
  Object.assign(s.gateway,{observedAtMs:s.nowMs,meterObservedAtMs:s.nowMs-(evidence==='stale'?4000:0),aioDischargeW:550,gridExportW:600,siteMeterSource:evidence==='aio'?'aio':'gateway'});
  s.venus.observedAtMs=s.nowMs;
  const plan=p.step(s);
  assert.equal(plan.ecoSpillLimitW,evidence==='fresh'?850:undefined);
  assert.equal(plan.venusW,evidence==='fresh'?850:1400);
 }
});

test('fuller Venus recovers faster on a consistent Gateway pair and stays conservative on the recorded mismatch', () => {
 const {ProposalGuard}=require('../lib/marstek/proposal-guard');
 const s=sample(48,60), p=new SiteCoordinator({venusOutputW:2500,higherDischargeLimitConfirmed:true});
 const guard=new ProposalGuard();
 Object.assign(s.venus,{deviceMode:'Passive',acDischargeW:548});
 Object.assign(s.gateway,{siteMeterSource:'gateway',aioDischargeW:599,gridExportW:-726,householdLoadW:1300,solarW:3});
 function tick() {
  s.nowMs+=8000;
  s.gateway.observedAtMs=s.gateway.topologyObservedAtMs=s.gateway.meterObservedAtMs=s.venus.observedAtMs=s.nowMs;
  return guard.apply(p.step(s),s);
 }
 const mismatched=tick();
 assert.equal(mismatched.ecoCatchUpUntilMs,undefined);
 assert.equal(mismatched.venusW,848);
 // A settled 1.3 kW load with an independent meter reading in agreement.
 s.gateway.gridExportW=-153;
 const coherent=tick();
 assert(coherent.ecoCatchUpUntilMs>s.nowMs);
 assert.equal(coherent.venusW,1247);
 assert.equal(coherent.aioW,0);
 assert.equal(guard.apply(p.step(s),s).venusW,coherent.venusW);
 s.gateway.aioDischargeW=-500;
 assert.equal(tick().venusW,0);
});

test('corroborated catch-up advances after eight seconds and expired evidence keeps normal pacing',async()=>{
 const {LocalApiControlSession}=require('../lib/marstek/local-api-control-session');
 let now=100000,power=0;
 const client={async setTimedPower(w){power=w;return {result:{set_result:true}};},async getMode(){return {result:{mode:'Passive',ongrid_power:power}};},close(){}};
 const control=new LocalApiControlSession({maxChargeW:2500,maxDischargeW:2500},{client,qualified:true,now:()=>now});
 const sampleNow=()=>({gateway:{observedAtMs:now},venus:{observedAtMs:now,deviceMode:'Passive',acDischargeW:power},context:{localApiTimed:true}});
 const plan={controlKind:'eco',reason:'eco-house-support',venusW:600,aioW:0,availableKwh:3};
 try {
  await control.apply(plan,sampleNow());
  now+=8000;
  await control.apply({...plan,venusW:1200,ecoCatchUpUntilMs:now},sampleNow());
  assert.equal(power,600);
  await control.apply({...plan,venusW:1200,ecoCatchUpUntilMs:now+3000},sampleNow());
  assert.equal(power,1200);
  await control.apply({...plan,venusW:200},sampleNow());
  assert.equal(power,200);
 } finally {await control.close();}
});

test('21:21 flight-log replay keeps the fast ramp gated when Gateway and power balance disagree', () => {
 const s=sample(11,34), coordinator=new SiteCoordinator({aioReserve:4,venusReserve:0,venusOutputW:2500,higherDischargeLimitConfirmed:true});
 const {ProposalGuard}=require('../lib/marstek/proposal-guard');
 s.nowMs=Date.parse('2026-12-14T21:21:29Z');
 Object.assign(s.venus,{observedAtMs:s.nowMs,deviceMode:'Passive',identityQualified:true,acDischargeW:240});
 Object.assign(s.gateway,{observedAtMs:s.nowMs,meterObservedAtMs:s.nowMs,topologyObservedAtMs:s.nowMs,
  siteMeterSource:'gateway',aioDischargeW:432,gridExportW:-2,householdLoadW:247,solarW:0});
 const plan=new ProposalGuard().apply(coordinator.step(s),s);
 assert.equal(plan.ecoAllocation.catchingUp,true);
 assert.equal(plan.ecoAllocation.demandW,674);
 assert.equal(plan.ecoCatchUpUntilMs,undefined);
 assert.equal(plan.aioW,0);
});
