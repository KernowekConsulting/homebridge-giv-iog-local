'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const hb=require.resolve('homebridge');let entry;try{entry=require.resolve('@homebridge/hap-nodejs',{paths:[path.dirname(hb)]});}catch{entry=require.resolve('hap-nodejs',{paths:[path.dirname(hb)]});}const hap=require(entry),{SiteHomebridge}=require('../lib/marstek/site-homebridge');
function setup(t,dir){const directory=dir||fs.mkdtempSync(path.join(os.tmpdir(),'percentage-journey-'));class Accessory extends hap.Accessory{constructor(name,id){super(name,id);this.context={};}}const registered=[],removed=[];const ui=new SiteHomebridge({debug(){}},{hap,platformAccessory:Accessory,user:{storagePath:()=>directory},registerPlatformAccessories(_p,_a,a){registered.push(...a);},unregisterPlatformAccessories(_p,_a,a){removed.push(...a);}},{marstekSitePreviewEnabled:true,marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'sim-venus',marstekDevices:[{id:'sim-venus',host:'127.0.0.1'}],marstekSiteImportLimitW:12000});ui.start();t.after(()=>{ui.stop();if(!dir)fs.rmSync(directory,{recursive:true,force:true});});const sample=()=>{const now=Date.now();return {nowMs:now,gateway:{observedAtMs:now,onlineCount:1,units:[{socPercent:50}],gridExportW:0,aioDischargeW:0},venus:{observedAtMs:now,socPercent:50,acDischargeW:0,acDirectionQualified:true}};};ui.sample(sample());return {ui,sample,directory,registered,removed};}
test('percentage while Off saves target without arming',async t=>{const {ui}=setup(t);await ui.tiles.charge.level.handleSetRequest(85);assert.equal(ui.state.targets.charge,85);assert.equal(ui.state.intent,null);});
test('percentage then On starts with the displayed target',async t=>{const {ui}=setup(t);await ui.tiles.charge.level.handleSetRequest(85);await ui.tiles.charge.on.handleSetRequest(true);assert.equal(ui.state.intent.target,85);});
test('On then changed percentage retargets the action and fences its old token',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);const old=ui.token;await ui.tiles.charge.level.handleSetRequest(85);assert.equal(ui.state.intent.target,85);assert.equal(ui.authority.allows(old),false);assert.equal(ui.authority.state.hold,null);});
test('a redundant percentage echo does not cancel an active action',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);await ui.tiles.charge.level.handleSetRequest(100);assert.equal(ui.state.intent.mode,'charge');});
test('Off cancels and prevents overnight automatic takeover',async t=>{const {ui,sample}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);await ui.tiles.charge.on.handleSetRequest(false);const s=sample();s.context={overnightEnabled:true,nightActive:true,nightTargetSoc:100,nightEndAtMs:Date.now()+60000};assert.equal(ui.sample(s).reason,'authority-held');});
test('two clients competing for charge/export leave exactly one valid owner',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);const first=ui.token;await ui.tiles.export.on.handleSetRequest(true);assert.equal(ui.state.intent.mode,'export');assert.equal(ui.authority.allows(first),false);assert.equal(ui.authority.allows(ui.token),true);});
test('satisfied target completes and reports tile Off',async t=>{const {ui,sample}=setup(t);await ui.tiles.charge.level.handleSetRequest(40);await ui.tiles.charge.on.handleSetRequest(true);assert.equal(ui.sample(sample()).complete,true);assert.equal(ui.state.intent,null);assert.equal(await ui.tiles.charge.on.handleGetRequest(),false);});
test('missing membership faults combined SOC and refuses an action',async t=>{const {ui,sample}=setup(t);const s=sample();s.gateway.onlineCount=0;ui.sample(s);await assert.rejects(ui.tiles.soc.level.handleGetRequest());await assert.rejects(ui.tiles.charge.on.handleSetRequest(true));});
test('stale last observation queues the request without authorising power',async t=>{const {ui}=setup(t);ui.latest.at-=7000;await ui.tiles.charge.on.handleSetRequest(true);assert(ui.pending);assert.equal(ui.latest.result.aioW,0);assert.equal(ui.latest.result.venusW,0);assert.equal(ui.latest.result.reachable,false);assert.equal(ui.authority.allows(ui.token),false);});
test('restart restores target but never arms interrupted command',async t=>{const first=setup(t);await first.ui.tiles.charge.level.handleSetRequest(85);await first.ui.tiles.charge.on.handleSetRequest(true);first.ui.stop();const next=setup(t,first.directory);assert.equal(next.ui.state.targets.charge,85);assert.equal(next.ui.state.intent,null);assert.equal(next.ui.authority.state.hold,'telemetry-stale');assert.equal(await next.ui.tiles.charge.on.handleGetRequest(),false);assert.equal(await next.ui.tiles.export.on.handleGetRequest(),false);assert.equal(JSON.parse(fs.readFileSync(path.join(first.directory,'givhome-site-preview','targets.json'))).intent,null);});
test('disabling percentage preview removes only preview accessories',t=>{const {ui,removed}=setup(t);ui.stop();ui.config.marstekSitePreviewEnabled=false;ui.start();assert.equal(removed.length,3);assert.ok(removed.every(a=>a.context.siteOwner==='givhome-site-shadow-v1'));});
test('combined battery targets respect explicitly enabled timed tiles',t=>{const {GivHomeModbusPlatform}=require('../index');const directory=fs.mkdtempSync(path.join(os.tmpdir(),'percentage-migration-'));const log=Object.assign(()=>{},{info(){},warn(){},debug(){},error(){}});const config={marstekSitePreviewEnabled:true,marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'sim-venus',marstekDevices:[{id:'sim-venus',host:'127.0.0.1'}],enableTimedChargeTiles:true,enableTimedExportTiles:true,flightRecorderDir:directory};const platform=new GivHomeModbusPlatform(log,config,{hap,user:{storagePath:()=>directory},on(){}});t.after(()=>{clearInterval(platform.flightRecorder.timer);platform.marstek.stop();platform.sitePreview.stop();fs.rmSync(directory,{recursive:true,force:true});});assert.equal(platform.config.enableTimedChargeTiles,true);assert.equal(platform.config.enableTimedExportTiles,true);assert.equal(config.enableTimedChargeTiles,true);assert.equal(config.enableTimedExportTiles,true);});
test('held automatic target cannot be recorded as completed',t=>{const {ui,sample}=setup(t);ui.authority.hold('manual-cancel');const s=sample(),end=s.nowMs+60000;s.context={overnightEnabled:true,nightActive:true,nightTargetSoc:40,nightEndAtMs:end};assert.equal(ui.sample(s).complete,false);assert.equal(ui.authority.completed('night:'+end+':40',s.nowMs),false);});
test('completed overnight target cannot block an explicit manual Charge target',async t=>{const {ui,sample}=setup(t);const s=sample(),end=s.nowMs+60000;ui.authority.complete('night:'+end+':40',end,s.nowMs);await ui.tiles.charge.on.handleSetRequest(true);s.context={overnightEnabled:true,nightActive:true,nightTargetSoc:40,nightEndAtMs:end};assert.equal(ui.sample(s).reason,'charge-budgeted');});
test('editing the inactive Export target does not cancel an active Charge',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);const token=ui.token;await ui.tiles.export.level.handleSetRequest(35);assert.equal(ui.state.intent.mode,'charge');assert.equal(ui.state.targets.export,35);assert.equal(ui.authority.allows(token),true);});
test('retargeting stale telemetry retains only a pending request with zero authorised power',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);ui.latest.at-=7000;await ui.tiles.charge.level.handleSetRequest(80);assert.equal(ui.state.targets.charge,80);assert.equal(ui.state.intent.target,80);assert(ui.pending);assert.equal(ui.latest.result.aioW,0);assert.equal(ui.latest.result.venusW,0);assert.equal(ui.authority.allows(ui.token),false);});
test('Off after a retarget revokes the latest owner',async t=>{const {ui}=setup(t);await ui.tiles.charge.on.handleSetRequest(true);await ui.tiles.charge.level.handleSetRequest(90);const token=ui.token;await ui.tiles.charge.on.handleSetRequest(false);assert.equal(ui.authority.allows(token),false);assert.equal(ui.state.intent,null);});
test('short target names are assigned without changing accessory identities',t=>{const {ui,registered}=setup(t);assert.deepEqual(registered.map(a=>a.displayName),['Combined SOC','Charge To','Export To']);assert.ok(registered.every(a=>a.context.siteNameRevision===2));});

test('Combined SOC publishes changing native HomeKit values and notifications', async t=>{
 const {ui,sample}=setup(t),level=ui.tiles.soc.level,events=[];
 level.on('change',event=>events.push(event.newValue));
 for(const soc of [60,65,70]){const s=sample();s.gateway.units[0].socPercent=soc;s.venus.socPercent=soc;ui.sample(s);assert.equal(level.value,soc);assert.equal(await level.handleGetRequest(),soc);assert.equal(ui.tiles.soc.on.value,true);}
 assert.deepEqual(events,[60,65,70]);
 assert.ok(level.props.perms.includes(hap.Perms.NOTIFY));
 assert.ok(!level.props.perms.includes(hap.Perms.PAIRED_WRITE));
});

// Exercise the production accessory reconciliation with the real HomeKit classes.
test('timed Export tiles return after disable and re-enable with stable identities',()=>{
 const {GivHomeModbusPlatform}=require('../index');
 const registered=[],removed=[];
 const platform=Object.create(GivHomeModbusPlatform.prototype);
 Object.assign(platform,{name:'visibility-test',inverterSerial:'TEST',Service:hap.Service,Characteristic:hap.Characteristic,accessories:[],accessoryByUUID:new Map(),applianceCommandServices:new Map(),applianceControl:{features:{exportTiles:true}},log:{warn(){}},api:{hap,platformAccessory:hap.Accessory,registerPlatformAccessories(_p,_n,a){registered.push(...a);},unregisterPlatformAccessories(_p,_n,a){removed.push(...a);},updatePlatformAccessories(){}}});
 // Homebridge adds context to platform accessories.
 platform.api.platformAccessory=class extends hap.Accessory{constructor(n,u){super(n,u);this.context={};}};
 platform.ensureApplianceCommandAccessories();
 const ids=registered.map(a=>a.UUID);assert.equal(ids.length,4);
 platform.applianceControl.features.exportTiles=false;platform.ensureApplianceCommandAccessories();
 assert.equal(removed.length,4);assert.equal(platform.accessoryByUUID.size,0);
 platform.applianceControl.features.exportTiles=true;platform.ensureApplianceCommandAccessories();
 assert.deepEqual(registered.slice(4).map(a=>a.UUID),ids);
 assert.equal(platform.accessoryByUUID.size,4);
});
test('percentage tiles return on a fresh launch after disabling removed their cache',t=>{
 const first=setup(t);const ids=first.registered.map(a=>a.UUID);
 first.ui.stop();first.ui.config.marstekSitePreviewEnabled=false;first.ui.start();
 assert.deepEqual(first.removed.map(a=>a.UUID),ids);
 const next=setup(t,first.directory);
 assert.deepEqual(next.registered.map(a=>a.UUID),ids);
});

test('percentage tiles re-register after disable and re-enable in the same instance',t=>{
 const {ui,registered,removed}=setup(t);const ids=registered.map(a=>a.UUID);
 ui.stop();ui.config.marstekSitePreviewEnabled=false;ui.start();
 assert.equal(ui.cached.size,0);assert.deepEqual(ui.tiles,{});
 ui.start();assert.equal(removed.length,3);
 ui.config.marstekSitePreviewEnabled=true;ui.start();
 assert.deepEqual(registered.slice(3).map(a=>a.UUID),ids);
 assert.equal(ui.cached.size,3);
});

test('accepted percentage export stays On before physical confirmation and through recovery',async t=>{
 const {ui}=setup(t);ui.exportConfirmed=()=>false;
 await ui.tiles.export.on.handleSetRequest(true);
 ui.refresh();
 assert.equal(await ui.tiles.export.on.handleGetRequest(),true);
 assert.equal(ui.tiles.export.on.value,true);
 ui.pauseIntent('telemetry-stale');ui.refresh();
 assert(ui.pending);assert.equal(await ui.tiles.export.on.handleGetRequest(),true);
 await ui.tiles.export.on.handleSetRequest(false);
 assert.equal(await ui.tiles.export.on.handleGetRequest(),false);
});
test('repeated On does not replace an accepted export generation or deadline',async t=>{
 const {ui}=setup(t);await ui.tiles.export.on.handleSetRequest(true);
 const intent=ui.state.intent,token=ui.token;
 await ui.tiles.export.on.handleSetRequest(true);
 assert.equal(ui.state.intent,intent);assert.equal(ui.token,token);
 ui.pauseIntent('telemetry-stale');const pending=ui.pending;
 await ui.tiles.export.on.handleSetRequest(true);
 assert.equal(ui.pending,pending);assert.equal(ui.token,token);
});
test('terminal hold is Off while an export request awaits fault cleanup',async t=>{
 const {ui}=setup(t);await ui.tiles.export.on.handleSetRequest(true);
 ui.authority.hold('aio-control-fault');ui.refresh();
 assert.equal(await ui.tiles.export.on.handleGetRequest(),false);
});

test('percentage export acknowledges promptly and emits no false Off while starting or retargeting',async t=>{
 const {ui}=setup(t);ui.exportConfirmed=()=>false;
 const changes=[];ui.tiles.export.on.on('change',e=>changes.push(e.newValue));
 const before=performance.now();await ui.tiles.export.on.handleSetRequest(true);
 assert(performance.now()-before<100,'HomeKit acknowledgement must not wait for inverter I/O');
 await ui.tiles.export.level.handleSetRequest(35);ui.refresh();
 assert.equal(ui.state.intent.target,35);assert.equal(ui.tiles.export.on.value,true);
 assert(changes.every(v=>v===true),'Accepted export must not publish a contradictory Off');
});
test('percentage export completion and recovery expiry turn the accepted request Off',async t=>{
 const {ui,sample}=setup(t);ui.exportConfirmed=()=>false;
 await ui.tiles.export.level.handleSetRequest(55);await ui.tiles.export.on.handleSetRequest(true);
 ui.sample(sample());assert.equal(await ui.tiles.export.on.handleGetRequest(),false);
 await ui.tiles.export.level.handleSetRequest(35);await ui.tiles.export.on.handleSetRequest(true);
 ui.pauseIntent('telemetry-stale');ui.expirePending(ui.pending.until);ui.refresh();
 assert.equal(ui.state.intent,null);assert.equal(await ui.tiles.export.on.handleGetRequest(),false);
});
