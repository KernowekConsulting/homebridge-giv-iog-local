'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dates=require('../homebridge-ui/public/holiday-dates');
const h=require('../lib/holiday-mode'),tiles=require('../lib/home-tiles');
const {lookup,activePair}=require('../homebridge-ui/octopus-tariffs');
const buy='E-1R-IOG-26-01-01-A',sell='E-1R-AGILE-OUTGOING-19-05-13-A';
const config={holidayEnabled:true,holidayFrom:'10:30 06/01/2027',holidayThrough:'16:15 08/01/2027',holidayImportTariff:buy,holidayExportTariff:sell};
const {start,end}=dates.range(config);
test('UK boundaries, inclusive legacy days and clock changes',()=>{
 assert.equal(start,Date.parse('2027-01-06T10:30Z'));
 assert.deepEqual([start-1,start,end-1,end].map(t=>h.selected(config,t)),[false,true,true,false]);
 assert.equal(dates.display('2026-12-31',true),'00:00 01/01/2027');
 assert.equal(dates.range({holidayFrom:'2027-03-28',holidayThrough:'2027-03-28'}).end,Date.parse('2027-03-28T23:00Z'));
 for(const x of ['01:30 28/03/2027','01:30 31/10/2027','14:60 08/01/2027','00:00 31/02/2027',config.holidayFrom])
   assert.throws(()=>dates.range({...config,holidayThrough:x}));
});
test('return mid-slot caps sales and excludes more valuable later periods',()=>{
 const t=end-900000,s={key:'k',returnAt:end,start:t+18000000,load:240,eta:.86,margin:0,reserve:20};
 const q={key:s.key,at:t,until:s.start,buy:7,slots:[{at:t,price:15},{at:t+1800000,price:60}]};
 const plan=h.plan(s,q,t,100,13.5,6);
 assert.deepEqual(plan.allocations.map(x=>x.end),[end-120000]);
 assert(tiles.profitable(s,q,t));
 assert(!tiles.profitable(s,q,t+900000));
 assert(!tiles.profitable({...s,margin:9},q,t));
});
test('Octopus lookup returns only active matching tariffs and refuses ambiguity',async()=>{
 const account='A-12345678',points=[buy,sell].map((code,i)=>({is_export:!!i,agreements:[
  {valid_from:'2025-01-01',valid_to:'2026-01-01',tariff_code:'expired'},
  {valid_from:'2026-01-01',valid_to:null,tariff_code:code}]}));
 const data={number:account,properties:[{electricity_meter_points:points}]};
 const result=await lookup({account,key:'dummy'},async(url,options)=>{
   assert.equal(options.redirect,'error');assert.equal(url,'https://api.octopus.energy/v1/accounts/A-12345678/');
   return {ok:true,json:async()=>data};
 });
 assert.deepEqual(result,{buy,sell});
 assert.throws(()=>activePair(data,'A-99999999',start));
 points[1].agreements[1].tariff_code=sell.slice(0,-1)+'C';
 assert.throws(()=>activePair(data,account,start));
 points[1].agreements[1].tariff_code=sell;
 data.properties.push(data.properties[0]);
 assert.throws(()=>activePair(data,account,start));
});
test('joined sessions and earned smart charging expire, including Wallbox and grace',()=>{
 const feed={at:start,events:[{up:true,start,end:start+1800000}]};
 assert(tiles.free(feed,start));assert(!tiles.free(feed,start+300000));assert(!tiles.free({...feed,at:null},start));
 const p={config:{},emergencyHeld:()=>false,octopusState:{}};
 assert(!tiles.smart(p,start));
 p.octopusState.qualification={active:true,grace:true,endMs:start+60000,record:{dispatchType:'SMART',startMs:start,kw:7,measuredAtMs:start}};
 assert(tiles.smart(p,start));assert(!tiles.smart(p,start+60000));
 p.config.wallboxBatteryControl=true;
 assert(!tiles.smart(p,start));
 p.wallboxMonitor={decision:()=>({earned:true,start,until:start+30000})};
 assert(tiles.smart(p,start));assert(!tiles.smart(p,start+30000));
});
test('real HAP services, trip override survives restart, hidden accessories can return',async t=>{
 const hap=require('@homebridge/hap-nodejs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gh-trip-'));
 const stops=[];
 t.after(()=>{stops.forEach(f=>f());fs.rmSync(dir,{recursive:true,force:true});});
 const api={hap,platformAccessory:class extends hap.Accessory{context={};},on:(e,f)=>stops.push(f),
 registerPlatformAccessories(){},unregisterPlatformAccessories(){}};
 const p={api,Service:hap.Service,Characteristic:hap.Characteristic,accessories:[],accessoryByUUID:new Map(),
 chargeTargetIdentity:'test',config:{...config},getStoragePath:()=>dir,applianceControl:{masterGateSatisfied:true,features:{cheapOvernightCharging:true}},
 enableReadOnlyPolling:true,isChAioProfile:()=>true,currentControlOwner:()=>({source:'Manual Export'}),emergencyHeld:()=>false};
 const install=()=>tiles.install(p,'plugin','platform');
 install();assert.equal(p.accessories.length,0);
 const schema=require('../config.schema.json'),controls=schema.form.find(x=>x.title.toLowerCase()==='apple home controls');
 const keys=controls.items.filter(k=>typeof k==='string'&&k.startsWith('show')&&k.endsWith('Tile'));
 assert.equal(keys.length,4);
 for(const k of keys){assert.equal(schema.schema.properties[k].default,false);p.config[k]=true;}
 install();assert.equal(p.accessories.length,4);
 const ids=p.accessories.map(x=>x.UUID);
 const sw=p.accessories[0].getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On);
 assert.equal(typeof sw.setHandler,'function');
 for(const sensor of p.accessories.slice(1)){
   const ch=sensor.getService(hap.Service.OccupancySensor).getCharacteristic(hap.Characteristic.OccupancyDetected);
   assert.equal(ch.setHandler,undefined);
 }
 const file=path.join(dir,ids[0]+'.holiday.json');
 tiles.switchTrip(p,file,true,start-60000);
 assert(h.selected(p.config,start-60000));
 await sw.setHandler(false);
 assert(!h.selected(p.config,start));
 p.config={...p.config};
 for(const k of keys)p.config[k]=false;
 install();assert.equal(p.accessories.length,0);assert(!h.selected(p.config,start));
 for(const k of keys)p.config[k]=true;
 install();assert.deepEqual(p.accessories.map(x=>x.UUID),ids);
 assert.throws(()=>tiles.switchTrip(p,file,true,end));
 assert(h.selected({...p.config,holidayThrough:'16:00 09/01/2027'},start));
});
test('settings journey shows UK dates, fills both tariffs automatically and blocks invalid edits',async()=>{
 const vm=require('node:vm');
 const element=()=>({value:'',setAttribute(){},appendChild(){},querySelectorAll:()=>[{},{}],querySelector:()=>({})});
 const nodes={},get=id=>nodes[id]??=element(),forms=[],updates=[];
 let ready,disabled,getNativeEdit,queued;
 const homebridge={
   addEventListener:(e,f)=>ready=f,getPluginConfig:async()=>[{marstekIntegrationEnabled:true,marstekDevices:[{host:'192.0.2.2'}],holidayFrom:'2027-01-01',holidayThrough:'2027-01-31',extra:'keep'}],
   getPluginConfigSchema:async()=>structuredClone(require('../config.schema.json')),
   updatePluginConfig:async data=>updates.push(structuredClone(data[0])),
   request:async(route,payload)=>{assert.equal(route,'/octopus/tariffs');assert.equal(payload.key,'test');return {buy,sell};},
   createForm(schema,data){const f={schema,data,onChange(fn){this.edit=fn;},end(){}};forms.push(f);return f;},
   enableSaveButton(){disabled=false;},disableSaveButton(){disabled=true;},toast:{error:m=>{throw Error(m);}}
 };
 const context=vm.createContext({window:{addEventListener(){},GivHomeMarstekSettings:{mount:(read,edit)=>{getNativeEdit=data=>edit(data,{fromMarstek:true});return {valid:()=>true,setVisible(){}};}}},
   setTimeout:fn=>queued=fn,clearTimeout:()=>queued=null,homebridge,document:{getElementById:get,createElement:element,body:element()},setInterval:()=>1,clearInterval(){},
   GivHomeConfigMigration:require('../homebridge-ui/public/config-migration')});
 for(const file of ['holiday-dates','tariffs','ui'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/'+file+'.js'),'utf8'),context);
 await ready();
 const f=forms[0];
 assert.equal(f.data.holidayThrough,'00:00 01/02/2027');
 const venus=f.schema.form.find(x=>x.title==='Holiday Mode').items[1].items.at(-1).items[1];
 assert.equal(venus.expandable,true);
 assert.equal(venus.expanded,false);
 assert.equal(f.schema.schema.properties.holidayDualReserveSoc.type,'number');
 await getNativeEdit({...f.data,powerUpBatteryControl:true,powerUpStandalone:true});
 assert(disabled);assert.match(get('gh-invalid').textContent,/Two Power Up/);
 await getNativeEdit({...f.data,powerUpBatteryControl:true,powerUpStandalone:false});
 assert(!disabled);assert(get('gh-invalid').hidden);
 const trip={...f.data,holidayEnabled:true,holidayVenusEnabled:true,marstekIntegrationEnabled:true,marstekControlEnabled:true};
 for(const floor of [3,4,4.5,100,101,null]){
   await getNativeEdit({...trip,holidayDualReserveSoc:floor});
   assert.equal(disabled,[3,4.5,101].includes(floor));
 }
 await getNativeEdit(f.data);
 assert.equal(f.schema.schema.properties.holidayLoadW.maximum,20000);
 for(const key of ['targetSoc','holidayLoadW','holidayReserveSoc','graceMinutes','batteryCareMinimumWindowMinutes','powerUpSiteLimitW'])
   assert.equal(f.schema.schema.properties[key].type,'number',key);
 assert.equal(f.schema.schema.properties.maxGridExportPowerKw.multipleOf,undefined);
 for(const value of [0.4,0.5,6.1,6.15,20,21]){
   await f.edit({...f.data,maxGridExportPowerKw:value});
   assert.equal(disabled,[0.4,6.15,21].includes(value));
 }
 for(const value of [0,0.5,30,31]){
   await f.edit({...f.data,graceMinutes:value});
   assert.equal(disabled,value===0.5||value===31);
 }
 await f.edit({...f.data,holidayEnabled:true,holidayLoadW:240,holidayFrom:'12:30 32/01/2027'});
 assert(disabled);
 await f.edit({...f.data,holidayEnabled:true,holidayLoadW:240});
 assert(!disabled);
 assert(get('gh-finder').hidden);
 await f.edit({...f.data,holidayEnabled:true,holidayLoadW:240,octopusAccountNumber:'A-12345678',octopusApiKey:'test'});
 assert(!get('gh-finder').hidden);
 await queued();
 assert.equal(get('gh-buy').textContent,'Intelligent Octopus Go');
 assert.equal(get('gh-rates').hidden,false);
 assert.equal(get('gh-pair').textContent,'Select Save to keep these tariffs in GivHome.');
 const c=updates.at(-1);
 assert.equal(c.holidayImportTariff,buy);assert.equal(c.holidayExportTariff,sell);
 assert.equal(c.holidayLoadW,240);assert.equal(c.extra,'keep');
 assert.equal(c.eveningImportTariff,buy);assert.equal(c.eveningAgileExportTariff,sell);assert.equal(c.octopusApiKey,'test');
 assert.equal(forms.at(-1).data.holidayImportTariff,buy);
 const last=forms.at(-1);
 await last.edit({...last.data,octopusAccountNumber:'A-12345678',octopusApiKey:'test'});
 assert(!get('gh-finder').hidden);
 assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/index.html'),'utf8'),/gh-account|gh-key/);

 assert.equal(get('gh-sell').textContent,'Agile Outgoing');
 assert.equal(nodes['gh-change'],undefined);
 assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/index.html'),'utf8'),/gh-change|gh-find"|Use another account|Find my Octopus tariffs/i);
});
test('isolated HomeKit clients read three live conditions, boundary expiry and trip switch without a hardware path',async t=>{
 const hap=require('@homebridge/hap-nodejs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gh-hap-'));
 const stops=[];
 t.after(()=>{stops.forEach(f=>f());fs.rmSync(dir,{recursive:true,force:true});});
 const api={hap,platformAccessory:class extends hap.Accessory{context={};},on:(e,f)=>stops.push(f),
 registerPlatformAccessories(){},unregisterPlatformAccessories(){}};
 let clock=start-1800000;
 t.mock.method(Date,'now',()=>clock);
 const p={api,Service:hap.Service,Characteristic:hap.Characteristic,accessories:[],accessoryByUUID:new Map(),
  chargeTargetIdentity:'isolated',config:{...config,showHolidayModeTile:true,showFreeElectricityTile:true,showSmartChargingTile:true,showProfitableExportTile:true},
  getStoragePath:()=>dir,applianceControl:{masterGateSatisfied:true,features:{cheapOvernightCharging:true},cheapStart:'23:30',cheapEnd:'05:30',eveningExportReserveSoc:15,eveningExportMarginSoc:3},
  enableReadOnlyPolling:true,isChAioProfile:()=>true,currentControlOwner:()=>null,emergencyHeld:()=>false,
  powerUpFeed:{snapshot:()=>({at:start-1800000,events:[{up:true,start:start-1800000,end:start}]})},
  octopusState:{qualification:{active:true,endMs:start,record:{dispatchType:'SMART',startMs:clock,measuredAtMs:clock,kw:7}}}};
 const s=h.priceSettings(p,clock);
 p.holidayPrices={key:s.key,buy:8,at:clock,until:s.start,slots:[{at:clock,price:20}]};
 t.mock.method(h,'loadPrices',async()=>{throw Error('isolated');});
 tiles.install(p,'plugin','platform');
 const [sw,...sensors]=p.accessories.map((a,i)=>a.getService(i?hap.Service.OccupancySensor:hap.Service.Switch)
  .getCharacteristic(i?hap.Characteristic.OccupancyDetected:hap.Characteristic.On));
 const read=async()=>Promise.all([sw,...sensors].map(x=>x.handleGetRequest()));
 assert.deepEqual(await read(),[false,1,1,1]);
 await sw.handleSetRequest(true);
 assert.deepEqual(await read(),[true,1,1,1]);
 clock=start;
 assert.deepEqual(await read(),[true,0,0,0]);
 await sw.handleSetRequest(false);
 assert.deepEqual(await read(),[false,0,0,0]);
});
test('automatic tariffs respect existing settings, eligibility, failures and tab switches',async()=>{
 const vm=require('node:vm');
 for(const scenario of ['both','fixed','custom','error','region','stale','already']){
  let count=0,applies=0,resolve;
  const nodes={},state={octopusAccountNumber:'A-12345678',octopusApiKey:'test',holidayEnabled:false,eveningAgileProfitGuard:false};
  const fixed='E-1R-OUTGOING-FIX-24-01-01-A';
  if(scenario==='custom')state.holidayExportTariff=fixed;
  if(scenario==='already')Object.assign(state,{holidayImportTariff:buy,holidayExportTariff:sell,eveningImportTariff:buy,eveningAgileExportTariff:sell});
  const api={window:{},document:{getElementById:k=>nodes[k]??={}},clearTimeout,setTimeout,homebridge:{request:async()=>{
    count++;
    if(scenario==='error')throw Error('private');
    if(scenario==='stale')return new Promise(r=>resolve=r);
    return {buy,sell:scenario==='fixed'?fixed:scenario==='region'?sell.slice(0,-1)+'C':sell};
  }}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/tariffs.js'),'utf8'),api);
  const ui=api.window.GivHomeTariffs.mount(()=>state,async changes=>{applies++;Object.assign(state,changes);});
  ui.show(true);ui.show(false);ui.show(true);
  if(scenario==='stale'){state.octopusApiKey='';ui.edit(state,true);ui.reset();resolve({buy,sell});}
  await new Promise(r=>setImmediate(r));
  assert.equal(count,1);
  if(scenario==='already')assert.equal(nodes['gh-pair'].textContent,'');
  if(scenario==='stale')assert(nodes['gh-rates'].hidden);
  assert.equal(applies,['both','fixed','custom'].includes(scenario)?1:0,scenario);
  assert.equal(state.holidayEnabled,false);assert.equal(state.eveningAgileProfitGuard,false);
  if(scenario==='fixed'){assert.equal(state.holidayExportTariff,fixed);assert.equal(state.eveningImportTariff,undefined);}
  if(scenario==='custom'){assert.equal(state.holidayExportTariff,fixed);assert.match(nodes['gh-pair'].textContent,/differ/);}
  if(scenario==='both'){assert.equal(state.holidayImportTariff,buy);assert.equal(state.eveningAgileExportTariff,sell);const old={...state};ui.edit(state,true);assert.equal(state.holidayImportTariff,undefined);ui.edit(old,false);assert.equal(old.holidayImportTariff,undefined);}
  assert.doesNotMatch(nodes['gh-pair'].textContent,/private|12345678/);
 }
});
