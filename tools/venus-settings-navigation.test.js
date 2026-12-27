'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
async function harness(config){
 const element=()=>({hidden:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;},appendChild(){},querySelectorAll:()=>[{},{}],querySelector:()=>({})});
 const ids=Object.fromEntries(['givhome-config-status','givhome-settings-tabs','givhome-main-tab','givhome-marstek-tab'].map(id=>[id,element()])),forms=[],updates=[],sections=[];let ready,native;
 const window={GivHomeMarstekSettings:{mount:(get,on)=>native={get,on,setVisible(){},valid:()=>true}},addEventListener(){},GivHomeCommissioning:{mount:()=>({setSectionActive:v=>sections.push(v),update(){}})}};
 const homebridge={addEventListener:(_e,f)=>ready=f,getPluginConfig:async()=>[structuredClone(config)],getPluginConfigSchema:async()=>structuredClone(require('../config.schema.json')),updatePluginConfig:async c=>updates.push(structuredClone(c)),createForm:(schema,data)=>{const form={schema,data:structuredClone(data),onChange(f){this.change=f;},end(){this.ended=true;}};forms.push(form);return form;},disableSaveButton(){},enableSaveButton(){},toast:{error:m=>{throw Error(m);}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/ui.js'),'utf8'),{window,document:{getElementById:id=>ids[id],createElement:element,body:{appendChild(){}}},homebridge,GivHomeConfigMigration:require('../homebridge-ui/public/config-migration'),setInterval:()=>1,clearInterval(){}});await ready();return {ids,forms,updates,sections,native};
}
test('Opening normal settings hides Marstek setup even with an installed Venus; tab changes do not save settings',async()=>{
 const h=await harness({platform:'GivHomeModbus',marstekIntegrationEnabled:true,marstekDevices:[{id:'v',host:'192.0.2.2'}]});
 assert.equal(h.forms.length,1);assert(!h.forms[0].schema.form.some(s=>s.title==='Marstek Integration'));assert.deepEqual(h.sections,[false]);const saves=h.updates.length;
 h.ids['givhome-marstek-tab'].onclick();assert(h.forms[0].ended);assert.equal(h.forms.length,1,'Marstek must not create another nested schema form');assert.equal(h.sections.at(-1),true);assert.equal(h.updates.length,saves);
 h.ids['givhome-main-tab'].onclick();assert.equal(h.sections.at(-1),false);assert.equal(h.ids['givhome-main-tab'].attributes['aria-pressed'],'true');assert.equal(h.updates.length,saves);
});
test('Editing across the two views preserves both configurations and unknown owner settings',async()=>{
 const h=await harness({platform:'GivHomeModbus',inverterSerial:'CH2344G083',targetSoc:80,marstekIntegrationEnabled:true,marstekDevices:[{id:'v',host:'192.0.2.2',maxChargeW:1000}],ownerSetting:{keep:true}});
 await h.forms[0].change({...h.forms[0].data,targetSoc:90});h.ids['givhome-marstek-tab'].onclick();assert.equal(h.native.get().targetSoc,90);
 await h.native.on({...h.native.get(),marstekDevices:[{id:'v',host:'192.0.2.2',maxChargeW:1100}]},{fromMarstek:true});h.ids['givhome-main-tab'].onclick();
 assert.equal(h.forms[1].data.targetSoc,90);assert.equal(h.forms[1].data.marstekDevices[0].maxChargeW,1100);assert.deepEqual(h.updates.at(-1)[0].ownerSetting,{keep:true});
});

test('Main form cannot erase hidden Venus addresses or permanent IDs',async()=>{const h=await harness({marstekIntegrationEnabled:true,marstekDevices:[{id:'permanent',host:'192.0.2.2',dischargeLimitW:2500}]});await h.forms[0].change({...h.forms[0].data,marstekDevices:[{name:'incomplete renderer value'}]});assert.equal(h.updates.at(-1)[0].marstekDevices[0].host,'192.0.2.2');assert.equal(h.updates.at(-1)[0].marstekDevices[0].id,'permanent');});
test('GivEnergy alone has no Venus options, including after removing or disabling Venus',async()=>{
 const active={marstekIntegrationEnabled:true,marstekDevices:[{host:'192.0.2.2'}]};
 for(const c of [{},{...active,marstekIntegrationEnabled:false},{...active,marstekDevices:[{host:' '}]},{...active,marstekDevices:[{host:'192.0.2.2',enabled:false}]}]){
  const h=await harness({...c,holidayDualReserveSoc:12,powerUpBatteryControl:true});
  const f=h.forms[0];
  assert.equal(h.ids['givhome-marstek-tab'].textContent,'Add-ons');
  assert.doesNotMatch(JSON.stringify(f.schema.form),/venus|marstek|"powerUpBatteryControl"/i);
  assert.doesNotMatch(f.schema.schema.properties.powerUpStandalone.description,/venus/i);
  await f.change({...f.data,holidayDualReserveSoc:5,powerUpBatteryControl:false,targetSoc:80});
  assert.equal(h.native.get().holidayDualReserveSoc,12);
  assert.equal(h.native.get().powerUpBatteryControl,true);
  await h.native.on({...h.native.get(),...active},{fromMarstek:true});
  h.ids['givhome-main-tab'].onclick();
  assert.equal(h.ids['givhome-marstek-tab'].textContent,'Marstek');
  assert.match(JSON.stringify(h.forms.at(-1).schema.form),/"holidayVenusEnabled"/);
  await h.native.on({...h.native.get(),marstekDevices:[]},{fromMarstek:true});
  h.ids['givhome-main-tab'].onclick();
  assert.doesNotMatch(JSON.stringify(h.forms.at(-1).schema.form),/venus|marstek|"powerUpBatteryControl"/i);
 }
});
test('One shared Octopus login appears immediately before IOG for all setups',async()=>{
 for(const settings of [{},{powerUpStandalone:true},{enableOctopusSmartWindows:true,powerUpStandalone:true,marstekIntegrationEnabled:true,marstekDevices:[{host:'192.0.2.2'}]}]){
  const h=await harness({...settings,inverterHost:'192.0.2.1',inverterSerial:'CH2344G083',octopusAccountNumber:'A-12345678',octopusApiKey:'test'});
  const f=h.forms[0],sections=f.schema.form;
  assert.equal(sections[0].expanded,false);
  assert.equal(sections[1].title,'Octopus account');
  assert.equal(sections[1].expanded,false);
  assert.equal(sections[2].title,'Intelligent Octopus Go');
  assert.equal(sections[1].items[1].type,'password');
  for(const k of ['octopusAccountNumber','octopusApiKey'])assert.equal(JSON.stringify(sections).split('"'+k+'"').length,2);
  await f.change({...f.data,enableOctopusSmartWindows:false});
  assert.equal(h.native.get().octopusApiKey,'test');
 }
});
test('Power Up shows only the relevant meter and charger options, retaining hidden settings',async()=>{
 const paired={marstekIntegrationEnabled:true,marstekDevices:[{host:'192.0.2.2'}],enableOctopusSmartWindows:true,powerUpWholeHome:true,powerUpSiteLimitW:12000};
 for(const cfg of [{},paired,{...paired,powerUpStandalone:true}]){
  const h=await harness(cfg),f=h.forms[0];
  const power=f.schema.form.find(x=>x.title==='Octopus Power Up');
  const items=JSON.stringify(power.items);
  assert.equal(f.schema.form[0].title,'GivEnergy Setup');
  assert.equal(items.includes('"powerUpWholeHome"'),!cfg.marstekIntegrationEnabled);
  assert.equal(items.includes('"powerUpStandalone"'),!cfg.marstekIntegrationEnabled);
  assert.equal(items.includes('"powerUpBatteryControl"'),!!cfg.marstekIntegrationEnabled);
  assert(!JSON.stringify(f.schema.form.find(x=>x.title==='Intelligent Octopus Go')).includes('"powerUpBatteryControl"'));
  if(cfg.marstekIntegrationEnabled){
   await f.change({...f.data,powerUpWholeHome:false,powerUpSiteLimitW:4000,powerUpStandalone:false});
   assert.equal(h.native.get().powerUpWholeHome,true);
   assert.equal(h.native.get().powerUpSiteLimitW,12000);
   assert.equal(h.native.get().powerUpStandalone,cfg.powerUpStandalone);
  }
 }
});
test('Solar and specialist controls stay discoverable without duplicating settings',async()=>{
 for(const cfg of [{},{marstekIntegrationEnabled:true,marstekDevices:[{host:'192.0.2.2'}],powerUpAxle:true}]){
  const sections=(await harness(cfg)).forms[0].schema.form;
  const panels=sections.find(x=>x.title==='Predicted Solar').items.find(i=>i.title==='Panels and location');
  assert.match(panels.condition.functionBody,/enablePredictedSolar/);
  assert.equal(JSON.stringify(sections).split('"predictedSolarLocation"').length,2);
  const power=sections.find(x=>x.title==='Octopus Power Up');
  assert.equal(power.items.find(x=>x.title==='Axle events').expanded,!!cfg.powerUpAxle);
  assert.equal(JSON.stringify(sections).split('"powerUpAxle"').length,2);
  if(cfg.marstekIntegrationEnabled)assert.match(JSON.stringify(power),/Parallel All-in-Ones/);
 }
});
test('Power Up replaces the opposite choice in both directions, including a stale renderer and a legacy conflict',async()=>{
 for(const paired of [true,false]){
  const [visible,hidden]=paired?['powerUpBatteryControl','powerUpStandalone']:['powerUpStandalone','powerUpBatteryControl'];
  for(const both of [false,true]){
   const h=await harness({marstekIntegrationEnabled:paired,marstekDevices:[{host:'192.0.2.2'}],enableOctopusSmartWindows:true,[visible]:both,[hidden]:true,powerUpOptimise:true});
   const f=h.forms[0];
   const rule=f.schema.form.find(s=>s.title==='Octopus Power Up').items.find(i=>i.items?.includes('powerUpOptimise')).condition;
   assert.equal(new Function('model',rule.functionBody)({holidayEnabled:true,[hidden]:true,[visible]:false}),false);
   await f.change({...f.data,targetSoc:90});
   assert.equal(h.native.get()[hidden],true);
   for(const enabled of (both?[false,true,true,false]:[true,true,false])){
    await f.change({...f.data,[visible]:enabled,targetSoc:85});
    const c=h.updates.at(-1)[0];
    assert.equal(c[visible],enabled);assert.equal(c[hidden],false);assert.equal(c.powerUpOptimise,true);
   }
  }
 }
});
