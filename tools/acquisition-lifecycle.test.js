'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./control-test-fixture'),{AioSession}=require('../lib/marstek/aio-session'),{GivHomeModbusPlatform}=require('../index'),{SiteHomebridge}=require('../lib/marstek/site-homebridge'),hap=require('@homebridge/hap-nodejs');
class Accessory extends hap.Accessory{constructor(n,id){super(n,id);this.context={};}}
function rig(t,{latency=600,drop=false,cancel=false,iog=false}={}){
 const f=fixture(t,{config:{enableCheapOvernightCharging:false}}),p=f.p;
 for(const key of ['withManualChargeTransportGate','enterQueuedCommandTransportGate'])p[key]=GivHomeModbusPlatform.prototype[key];p.scheduleCommandTruthReconciliation=()=>{};
 const aio=new AioSession(p,{qualified:true});p.marstekAioSession=aio;
 const api={hap,platformAccessory:Accessory,user:{storagePath:()=>f.directory},registerPlatformAccessories(){},unregisterPlatformAccessories(){}};
 const ui=new SiteHomebridge({},api,{marstekSitePreviewEnabled:true,marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'v',marstekDevices:[{id:'v',host:'127.0.0.1'}]},{onInvalidate:()=>{void aio.revoke();},canRecover:()=>!aio.applying&&!aio.owner});ui.start();t.after(()=>ui.stop());
 let sample,plan,lastRead=0,ops=0;const errors=[];
 p.marstekPolicyContext=()=>({iogEnabled:iog,iogActive:iog&&ops>5,iogFresh:true,iogFetchedAtMs:Date.now()});
 function observe(){const now=Date.now();sample={nowMs:now,gateway:{observedAtMs:now,onlineCount:1,units:[{socPercent:70}],gridExportW:-1000,aioDischargeW:1000},venus:{observedAtMs:now,socPercent:70,acDischargeW:0,acDirectionQualified:true},context:{ecoEnabled:true,priorityControlEnabled:true,...p.marstekPolicyContext()}};plan=ui.sample(sample);return plan;}
 function advance(){t.mock.timers.tick(latency);ops++;if(cancel&&ops===5){ui.onInvalidate();ui.state.cancel();ui.authority.hold('manual-cancel');}if(!drop&&!p.marstekTransportBusy(Date.now())&&Date.now()-lastRead>=1800){lastRead=Date.now();observe();void aio.apply(plan,sample,ui.state.intent).catch(e=>errors.push(e));}}
 const read=p.readHoldingRegisters,write=p.writeDirectRegister;
 p.readHoldingRegisters=async(...args)=>{advance();return read(...args);};
 p.writeDirectRegister=async(...args)=>{if(p.marstekActivationGuard&&!p.marstekActivationGuard())throw Error('Marstek activation revoked');advance();if(p.marstekActivationGuard&&!p.marstekActivationGuard())throw Error('Marstek activation revoked before payload');return write(...args);};
 observe();return {...f,aio,ui,errors,observe,get sample(){return sample;}};
}
for(const mode of ['charge','export'])test(mode+' delayed acquisition with real queue and non-blocking samples',async t=>{const r=rig(t);await r.ui.tiles[mode].level.handleSetRequest(mode==='charge'?90:47);await r.ui.tiles[mode].on.handleSetRequest(true);t.mock.timers.tick(2000);const plan=r.observe();assert(Math.abs(plan.aioW)>300);const result=await r.aio.apply(plan,r.sample,r.ui.state.intent);assert.equal(result.status,'owned');assert.equal(r.registers[mode==='charge'?96:59],1);assert.equal(r.ui.pending,null);assert.deepEqual(r.errors,[]);assert.equal(r.aio.transportActive,false);await r.ui.tiles[mode].on.handleSetRequest(false);await r.aio.tail;assert.equal(r.registers[mode==='charge'?96:59],0);assert.equal(r.aio.owner,null);});
for(const mode of ['charge','export'])test(mode+' stale preparation cannot enable',async t=>{const r=rig(t,{drop:true});await r.ui.tiles[mode].level.handleSetRequest(mode==='charge'?90:47);await r.ui.tiles[mode].on.handleSetRequest(true);const result=await r.aio.apply((t.mock.timers.tick(2000),r.observe()),r.sample,r.ui.state.intent);assert.equal(result.status,'revoked');assert(!r.writes.some(([a,v])=>a===(mode==='charge'?96:59)&&v===1));});
for(const condition of ['cancel','iog'])test('export '+condition+' during preparation prevents activation',async t=>{const r=rig(t,{[condition]:true});await r.ui.tiles.export.level.handleSetRequest(47);await r.ui.tiles.export.on.handleSetRequest(true);await r.aio.apply((t.mock.timers.tick(2000),r.observe()),r.sample,r.ui.state.intent);await r.aio.tail;assert(!r.writes.some(([a,v])=>a===59&&v===1));assert.equal(r.ui.state.intent,null);});
test('transient cleanup failure retries same owner and restores',async t=>{const r=rig(t,{latency:0});await r.ui.tiles.export.level.handleSetRequest(47);await r.ui.tiles.export.on.handleSetRequest(true);await r.aio.apply((t.mock.timers.tick(2000),r.observe()),r.sample,r.ui.state.intent);const cleanup=r.p.cleanupApplianceCommandFamily.bind(r.p);let attempts=0;r.p.cleanupApplianceCommandFamily=async(...args)=>{if(++attempts===1)throw Error('receive timed out');return cleanup(...args);};await r.aio.revoke();assert.equal(attempts,2);assert.equal(r.aio.owner,null);assert.equal(r.registers[59],0);});
test('unresolved cleanup retains owner and typed fault',async()=>{const s=new AioSession({cleanupApplianceCommandFamily:async()=>{throw Error('receive timed out');}},{qualified:true});s.owner={id:'owned'};s.mode='export';await assert.rejects(s.revoke(),e=>e.code==='AIO_STOP_UNCONFIRMED');assert(s.owner);assert.equal(s.phase,'stop-unconfirmed');});
test('unrelated AIO commands still defer Gateway',()=>{const p=Object.create(GivHomeModbusPlatform.prototype);p.commandTransportInFlight=true;p.marstekAioSession={transportActive:false};assert.equal(p.marstekTransportBusy(Date.now()),true);p.marstekAioSession.transportActive=true;assert.equal(p.marstekTransportBusy(Date.now()),false);});
test('cancelled activation sends no payload after connect',async t=>{const net=require('node:net');let bytes=0;const server=net.createServer(socket=>{socket.on('data',b=>bytes+=b.length);socket.on('error',()=>{});});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const {sendFunction06FrameOnce}=require('../lib/stage5-live-write-harness');await assert.rejects(sendFunction06FrameOnce({host:'127.0.0.1',port:server.address().port,enablePreSendGracefulContinuity:false,valid:()=>false,frame:Buffer.from([1,2,3])}),/revoked before payload/);await new Promise(r=>setImmediate(r));assert.equal(bytes,0);});
test('own-command post-hold cannot suppress fresh Gateway evidence',()=>{const p=Object.create(GivHomeModbusPlatform.prototype),now=Date.now();p.commandPollHoldUntilMs=now+5000;p.marstekAioSession={transportActive:false,gatewayReadUntilMs:now+6000};assert.equal(p.marstekTransportBusy(now+4000),false);p.commandPollHoldUntilMs=now+10000;assert.equal(p.marstekTransportBusy(now+7000),true);});
test('Gateway publication is atomic across meter and battery groups',async()=>{const {GatewayFeed}=require('../lib/marstek/gateway-feed');let now=10000,grid=100,release,blocked=false;const client={readInputRegisters:async(base,count)=>{if(base===1800&&blocked)await new Promise(r=>release=r);const values=Array(count).fill(0);if(base===1700)values[1]=1;if(base===1616)values[0]=grid;if(base===1800)values[1]=70;return {inverterSerial:'GW',deviceAddress:17,transparentFunction:4,baseRegister:base,values};}};const feed=new GatewayFeed({host:'sim',serial:'GW'},{client,now:()=>now});await feed.tick();assert.equal(feed.snapshot().gridExportW,100);now+=1000;grid=200;blocked=true;const pending=feed.tick();await new Promise(r=>setImmediate(r));assert.equal(feed.snapshot().gridExportW,100,'no half-updated pair');release();await pending;assert.equal(feed.snapshot().gridExportW,200);assert.equal(feed.snapshot().observedAtMs,now);});
test('failed Gateway battery group cannot publish a new meter with old membership',async()=>{const {GatewayFeed}=require('../lib/marstek/gateway-feed');let now=10000,fail=false;const feed=new GatewayFeed({host:'sim',serial:'GW'},{now:()=>now,client:{readInputRegisters:async(base,count)=>{if(fail&&base===1800)throw Error('receive timed out');const values=Array(count).fill(0);if(base===1700)values[1]=1;if(base===1800)values[1]=70;return {inverterSerial:'GW',deviceAddress:17,transparentFunction:4,baseRegister:base,values};}}});await feed.tick();const before=feed.snapshot();now+=2000;fail=true;await assert.rejects(feed.tick());assert.equal(feed.snapshot().observedAtMs,before.observedAtMs);now+=5000;assert.throws(()=>feed.snapshot(),/stale/);});
test('owned restoration reads outrank Gateway evidence; normal Giv-only options stay unchanged',()=>{const p=Object.create(GivHomeModbusPlatform.prototype);p.config={};p.deviceAddress=17;assert.equal(p.manualChargeClientOptions().givLeaseOptions,undefined);p.marstekAioSession={phase:'stopping'};assert.equal(p.manualChargeClientOptions().givLeaseOptions.priority,100);p.marstekAioSession.phase='preparing';assert.equal(p.manualChargeClientOptions().givLeaseOptions,undefined);});
test('Gateway feed uses established whole-site IR1702 even while individual AIO readings lag',async()=>{const {GatewayFeed}=require('../lib/marstek/gateway-feed'),{SiteCoordinator}=require('../lib/marstek/site-coordinator');let now=10000;const feed=new GatewayFeed({host:'sim',serial:'GW'},{now:()=>now,client:{readInputRegisters:async(base,count)=>{const values=Array(count).fill(0);if(base===1700){values[1]=1;values[2]=65536-4000;}if(base===1616)values[0]=3675;if(base===1800){values[1]=70;values[16]=65536-296;}return {inverterSerial:'GW',deviceAddress:17,transparentFunction:4,baseRegister:base,values};}}});await feed.tick();const g=feed.snapshot();assert.equal(g.aioDischargeW,4000);assert.equal(g.individualAioDischargeW,296);assert.equal(g.aioPowerSource,'IR1702');const result=new SiteCoordinator().step({gateway:g,venus:{observedAtMs:now,socPercent:70,acDischargeW:690,acDirectionQualified:true},nowMs:now,intent:{mode:'export',target:47,deadlineMs:now+60000}});assert.equal(result.aioW,6000,'lagging individual AC must not be mistaken for outside generation');});
test('joint export retries a pre-write connect timeout on the next fresh plan',async t=>{
 const r=rig(t,{latency:0});
 await r.ui.tiles.export.level.handleSetRequest(47);
 await r.ui.tiles.export.on.handleSetRequest(true);
 const read=r.p.readExportPrestate.bind(r.p);
 let failures=1;
 r.p.readExportPrestate=async(...args)=>{if(failures-->0)throw Error('connect timed out');return read(...args);};
 const attempt=()=>r.aio.apply((t.mock.timers.tick(2000),r.observe()),r.sample,r.ui.state.intent);
 assert.equal((await attempt()).status,'retrying');
 assert.equal(r.aio.exportConfirmed(r.ui.state.intent),false);
 assert.equal(r.writes.length,0);
 assert.equal((await attempt()).status,'owned');
 assert.equal(r.aio.exportConfirmed(r.ui.state.intent),true);
 await r.ui.tiles.export.on.handleSetRequest(false);
 await r.aio.tail;
 assert.equal(r.registers[59],0);
});

test('coordinated Export 120 keeps the native deadline and releases ownership on cancellation', async t => {
 const r=rig(t,{latency:0});
 Object.assign(r.p.config,{marstekIntegrationEnabled:true,marstekSitePreviewEnabled:true});
 Object.assign(r.p.applianceControl,{manualExportTargetSoc:35,timedExportPowerKw:5});
 r.p.sitePreview=r.ui;
 r.ui.exportConfirmed=intent=>r.aio.exportConfirmed(intent);
 await r.p.handleApplianceCommandSet('export120',true);
 const intent=r.ui.state.intent;
 assert.equal(intent.deadlineMs-Date.now(),120*60000);
 t.mock.timers.tick(2000);
 const plan=r.observe();
 assert.equal(plan.aioW,5000);
 const result=await r.aio.apply(plan,r.sample,intent);
 assert.equal(result.status,'owned');
 assert.equal(r.aio.owner.endAtMs,intent.deadlineMs);
 assert.equal(r.registers[293],35);
 assert.equal(r.registers[59],1);
 assert.equal(r.ui.tileActive('export'),false);
 assert.equal(await r.p.getApplianceCommandTruthState('export120'),true);
 await r.p.handleApplianceCommandSet('export120',false);
 await r.aio.tail;
 assert.equal(r.registers[59],0);
 assert.equal(r.ui.state.intent,null);
});
