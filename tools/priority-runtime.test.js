'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./control-test-fixture'),{VenusSim}=require('./beta-venus-simulator');
const {MarstekHomebridge}=require('../lib/marstek/homebridge'),{SiteHomebridge}=require('../lib/marstek/site-homebridge');
const hap=require('@homebridge/hap-nodejs');
class Accessory extends hap.Accessory{constructor(n,id){super(n,id);this.context={};}}
const log=Object.fromEntries(['info','warn','debug','error'].map(k=>[k,()=>{}]));
const transports=['modbus'];if(fs.existsSync(path.join(__dirname,'../lib/marstek/local-api-client.js')))transports.push('local-api');
for(const transport of transports)for(const graceExpected of [true,false])test(transport+' managers handle '+(graceExpected?'eligible':'gated')+' withdrawal during Gateway loss, then return to Eco',async t=>{
 const f=fixture(t,{now:graceExpected?'2026-10-18T08:35:00+01:00':'2026-10-18T08:30:00+01:00',config:{marstekIntegrationEnabled:true,enableCheapOvernightCharging:false,enableOctopusSmartWindows:true,octopusApiKey:'simulation',octopusAccountNumber:'simulation',enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'charge',iogChargeTargetSoc:70,graceMinutes:graceExpected?10:0}});
 const isApi=transport==='local-api',sim=await (isApi?new (require('./local-api-simulator').ApiSimulator)():new VenusSim({responseTauMs:100})).start();
 const config={marstekIntegrationEnabled:true,marstekControlEnabled:true,marstekShadowEnabled:true,marstekSitePreviewEnabled:true,marstekGatewayHost:'127.0.0.1',marstekGatewaySerial:'GW2412G068',marstekShadowBatteryId:'v',marstekAcDischargeSign:'positive',marstekLocalApiPort:sim.port,marstekDevices:[{id:'v',host:'127.0.0.1',port:sim.port}]};
 const api={hap,platformAccessory:Accessory,user:{storagePath:()=>f.directory},registerPlatformAccessories(){},unregisterPlatformAccessories(){},updatePlatformAccessories(){}};
 const ui=new SiteHomebridge(log,api,config),context=now=>({...f.p.marstekPolicyContext(now),priorityControlEnabled:true,aioEvidence:{observedAtMs:now,identityVerified:true,singleAio:true,socPercent:60,acDischargeW:f.registers[96]===1?-3000:0},iogFresh:true,iogFetchedAtMs:now});ui.start();let missing=false;
 const manager=new MarstekHomebridge(log,api,config,{...(isApi?{venusTransport:transport,localApiClientFactory:o=>new (require('../lib/marstek/local-api-client').LocalApiClient)({...o,quietMs:0})}:{}),claimEndpoints:()=>()=>{},contextProvider:context,gatewayReader:async()=>{if(missing)throw Error('Simulated Gateway loss');return {observedAtMs:Date.now(),onlineCount:1,units:[{socPercent:60}],gridExportW:-1000,aioDischargeW:0};},onSample:s=>ui.sample(s)});
 manager.start();await manager.shadow.inFlight;manager.shadow.stop();
 t.after(async()=>{ui.stop();await manager.stop();await sim.close();});
 const tick=async()=>{t.mock.timers.tick(2000);if(!isApi)sim.tick(2000);await manager.shadow.tick();};
 await tick();assert((isApi?sim.output():sim.demand)>0,'Eco must initially serve load');
 const now=Date.now();f.p.octopusState.dispatches=[{start:new Date(now-1000),end:new Date('2026-10-18T09:00:00+01:00')}];await f.p.applyApplianceAutomation();assert.equal(f.registers[96],1,'Established AIO path must charge');missing=true;
 for(let n=0;n<3;n++)await tick();assert((isApi?sim.output():sim.demand)<0,'Venus must charge without Gateway');assert.equal(ui.latest.result.evidenceKind,'scheduled-battery');
 assert.equal(f.registers[96],1);
 await tick();
 assert((isApi?sim.output():sim.demand)<0,'Venus must be charging before the withdrawal');
 f.p.getOctopusToken=async()=> 'simulation';
 f.p.getOctopusIogObservation=async()=>({dispatches:[],reading:null,suspended:false,status:'SMART_CONTROL_IN_PROGRESS',fieldPresence:{},deviceKind:'SmartFlexChargePoint'});
 const reconcile=f.p.applyApplianceAutomation.bind(f.p);
 let withdrawal;
 f.p.applyApplianceAutomation=()=> (withdrawal=reconcile());
 await f.p.pollOctopusDispatches(true);
 await withdrawal;
 assert.equal(f.p.currentCheapStateForStatusTiles().graceActive,graceExpected);
 assert.equal(f.registers[96],graceExpected?1:0);
 if(graceExpected)assert.equal(f.registers[95],845,'Grace may shorten the existing AIO deadline');
 assert.equal(f.registers[318],0);
 for(let n=0;n<3;n++)await tick();
 assert.equal((isApi?sim.output():sim.demand)<0,graceExpected,'Venus may charge only inside eligible grace');
 t.mock.timers.tick(660000);await f.p.applyApplianceAutomation();missing=false;
 for(let n=0;n<3;n++)await tick();assert.equal(context(Date.now()).iogActive,false);assert.equal(f.registers[96],0);assert.equal(f.registers[318],0);assert((isApi?sim.output():sim.demand)>0,'Eco must return after protected period');
});

const iogConfig={enableOctopusSmartWindows:true,octopusApiKey:'simulation',octopusAccountNumber:'simulation',
 enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'charge',graceMinutes:30};

for (const [name,now,end,enableCheapOvernightCharging,expectGrace] of [
 ['early stop after observed charge','21:00:30','21:30',false,true],
 ['late stop after observed charge','21:27:00','21:30',false,true],
 ['Cheap Overnight overlap','00:05:00','00:30',true,true]
]) test(name+' withdraws IOG charging without disturbing any Cheap Overnight owner',async t=>{
 const date=clock=>new Date('2026-12-05T'+clock+'Z');
 const f=fixture(t,{now:date(now),config:{...iogConfig,enableCheapOvernightCharging,enableBatteryCareCharging:true}});
 f.p.octopusState.dispatches=[{start:new Date(Date.now()-600000),end:date(end+':00')}];
 await f.p.applyApplianceAutomation();
 const owner=f.p.currentControlOwner('charge');
 assert.equal(owner.source,enableCheapOvernightCharging?'Cheap Overnight':'Intelligent Octopus Go Home Battery Protection');
 f.p.getOctopusToken=async()=> 'simulation';
 f.p.getOctopusIogObservation=async()=>({dispatches:[],reading:null,suspended:false,status:'SMART_CONTROL_IN_PROGRESS',fieldPresence:{},deviceKind:'SmartFlexChargePoint'});
 const reconcile=f.p.applyApplianceAutomation.bind(f.p);
 let withdrawal;
 f.p.applyApplianceAutomation=()=> (withdrawal=reconcile());
 await f.p.pollOctopusDispatches(true);
 await withdrawal;
 assert.equal(f.p.currentCheapStateForStatusTiles().graceActive,expectGrace);
 assert.equal(f.registers[96],1);
 assert.equal(f.registers[318],0);
 if(enableCheapOvernightCharging){
  assert.equal(f.p.currentControlOwner('charge').id,owner.id);
  assert.equal(f.registers[95],530);
 }
});

test('a planned slot with no observed EV charge never arms a stale schedule',async t=>{
 const f=fixture(t,{now:'2026-12-05T21:01:00Z',config:{...iogConfig,enableCheapOvernightCharging:false}});
 f.p.octopusState.dispatches=[{start:new Date('2026-12-05T20:30:00Z'),end:new Date('2026-12-05T21:30:00Z')}];
 f.p.updateIogQualification=require('../index').GivHomeModbusPlatform.prototype.updateIogQualification.bind(f.p);
 f.p.config.enableIogEvidenceMvp=true;f.p.config.iogCtIncludesEv=true;f.p.config.iogCtExcludesBatteryCharging=true;
 await f.p.applyApplianceAutomation();
 assert.equal(f.registers[96],0);assert(!f.writes.some(([r,v])=>r===96&&v===1));assert.equal(f.p.currentControlOwner('charge'),null);
});
