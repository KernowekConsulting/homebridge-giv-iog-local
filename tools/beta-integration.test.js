'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Broker}=require('../lib/marstek/communications');
const {CommandClient}=require('../lib/marstek/command-client');
const {ControlSession,qualifiedBinding}=require('../lib/marstek/control-session');
const {VenusSim}=require('./beta-venus-simulator');
const {normaliseDevices}=require('../lib/marstek/venus-e3');
const {AioSession}=require('../lib/marstek/aio-session');
const {fixture}=require('./control-test-fixture');
const schema=require('../config.schema.json'),baseline=require('./fixtures/v413-config.schema.json');
test('Marstek section is last; prior layout survives except explicit Power Up and IOG additions',()=>{assert.equal(schema.schema.properties.graceMinutes.title,'Extra protection after EV charging stops (minutes)');const copy=structuredClone(schema);const controls=['wallboxBatteryControl','powerUpBatteryControl'];
for(const key of controls){
 assert.equal(schema.schema.properties[key].default,false);
 assert(JSON.stringify(schema.form.find(s=>s.title==='Intelligent Octopus Go')).includes('"'+key+'"'));
}
assert.equal(copy.form[0].title,'GivEnergy Setup');
assert.equal(baseline.form[0].title,'GivHome Setup');
copy.form[0].title=baseline.form[0].title;
const holiday=copy.form.findIndex(x=>x.title==='Holiday Mode');
assert.ok(holiday>=0);
assert.equal(copy.schema.properties.holidayEnabled.default,false);
assert.equal(copy.form[holiday].items[1].condition.functionBody,'return model.holidayEnabled === true;');
const inputs=copy.form[holiday].items[1].items;
const venus=inputs.at(-1);
assert.equal(copy.schema.properties.holidayVenusEnabled.default,false);
assert.deepEqual([...inputs.slice(0,-1).map(n=>n.key||n),venus.items[0],...venus.items[1].items],Object.keys(copy.schema.properties).filter(k=>k.startsWith('holiday')&&k!=='holidayEnabled'));
copy.form.splice(holiday,1);
const evening=copy.form.find(x=>x.title==='Evening Excess Export').items[1].items;
const guardIndex=evening.indexOf('eveningAgileProfitGuard');
assert.equal(guardIndex,evening.indexOf('eveningExportPowerKw')+1);
assert.equal(copy.schema.properties.eveningAgileProfitGuard.default,false);
assert.deepEqual(evening[guardIndex+1].items,['eveningAgileExportTariff','eveningImportTariff','eveningEfficiencyPercent','eveningProfitMarginPence',{key:'optimiserMode',required:true}]);
assert.equal(evening[guardIndex+1].condition.functionBody,'return model.eveningAgileProfitGuard === true;');
evening.splice(guardIndex,2);
const section=copy.form.findIndex(x=>x.title==='Octopus Power Up');
assert(section>=0 && copy.form[section+1].title==='Intelligent Octopus Go');
assert.equal(copy.form[section].items[0],'powerUpStandalone');
assert.equal(copy.form[section].expanded,false);
copy.form.splice(section,1);
const home=copy.form.find(n=>n.title==='Apple Home Controls');
assert.equal(home.description,'Choose what appears in Apple Home. Switches let you take action. Sensors show when a condition is met.');
const originalHome=baseline.form.find(n=>n.title==='Apple Home controls');
home.title=originalHome.title;
home.description=originalHome.description;
const additions=new Set([...controls,"showHolidayModeTile","showFreeElectricityTile","showSmartChargingTile","showProfitableExportTile",'enableIogEvidenceMvp','iogCtIncludesEv','iogCtExcludesBatteryCharging','iogDeviceId']);
function strip(nodes){
 return nodes.filter(n=>!additions.has(n)).map(n=>{
   if(n&&typeof n==='object'&&n.items)n.items=strip(n.items);
   return n;
 });
}
// Wording can change, but section order, conditions, defaults, types and
// every stored configuration key must still match the published contract.
function contract(x){
 return JSON.parse(JSON.stringify(x,(key,value)=>key==='description'?undefined:value));
}
assert.deepEqual(contract(strip(copy.form.slice(0,-1))),contract(baseline.form));
for(const [k,v] of Object.entries(baseline.schema.properties)){
 const actual=copy.schema.properties[k];
 if(v.title)assert.ok(actual.title?.trim(),k);
 assert.deepEqual(contract(actual),contract({...v,title:actual.title}),k);
}
const last=schema.form.at(-1);assert.equal(last.title,'Marstek Integration');assert.equal(last.expanded,false);assert.equal(last.items[1].condition.functionBody,'return model.marstekIntegrationEnabled === true;');assert.deepEqual(schema.schema.properties.marstekDevices.items.properties.dischargeLimitW.enum,[800,2500]);});
for(const limit of [800,2500])test('User output selection '+limit,()=>{const d=normaliseDevices([{id:'v',host:'127.0.0.1',dischargeLimitW:limit}])[0];assert.equal(d.maxDischargeW,limit);assert.equal(d.maxChargeW,2500);});
test('Unsupported output selection rejected',()=>assert.throws(()=>normaliseDevices([{id:'v',host:'x',dischargeLimitW:1500}])));
test('Physical endpoints cannot bypass commissioning',()=>{assert.equal(qualifiedBinding({host:'192.168.0.103',port:502}),false);assert.equal(qualifiedBinding({host:'localhost',port:15020}),false);});
test('Bounded queue gives stop priority and discards revoked/expired work',async()=>{let now=0;const b=new Broker({limit:3,now:()=>now}),release=await b.acquire('giv');let valid=true,order=[];const r=b.run('giv',()=>order.push('read'));const stale=b.run('giv',()=>assert.fail(),{valid:()=>valid}).catch(e=>e);const stop=b.run('giv',()=>order.push('stop'),{priority:100});await assert.rejects(b.acquire('giv'),/full/);valid=false;release();await Promise.all([r,stale,stop]);assert.deepEqual(order,['stop','read']);await assert.rejects(b.acquire('giv',{deadline:0}),/expired/);});
test('Independent Venus lane proceeds while Giv is occupied',async()=>{const b=new Broker(),r=await b.acquire('giv');try{assert.equal(await b.run('venus',()=>42),42);}finally{r();}});
async function rig(t,limit=800){const sim=await new VenusSim({dischargeLimitW:limit,simulatedUplift:limit===2500}).start();const device=normaliseDevices([{id:'sim',host:'127.0.0.1',port:sim.port,dischargeLimitW:limit}])[0];let now=Date.now();const client=new CommandClient({...device,timeoutMs:100});const session=new ControlSession(device,{client,qualified:true,now:()=>now});t.after(async()=>{await session.close();await sim.close();});const sample=()=>({gateway:{observedAtMs:now},venus:{observedAtMs:now,acDischargeW:0}});return {sim,session,client,sample,now:()=>now,advance:n=>{now+=n;}};}
for(const limit of [800,2500])test('Actual FC06 transport start, readback and cancellation at '+limit,async t=>{const r=await rig(t,limit);const result=await r.session.apply({venusW:3000,leaseUntilMs:r.now()+5000},r.sample());assert.equal(result.requestedW,limit);assert.equal(r.sim.demand,limit);await r.session.revoke();assert.equal(r.sim.demand,0);assert.equal(r.session.status,'stop-registers-confirmed');});
test('Expired site data causes stop, not renewal',async t=>{const r=await rig(t);await r.session.apply({venusW:800,leaseUntilMs:r.now()+5000},r.sample());r.advance(7000);await r.session.apply({venusW:800,leaseUntilMs:r.now()+5000},{gateway:{observedAtMs:r.now()-7000},venus:{observedAtMs:r.now()}});assert.equal(r.sim.demand,0);});
test('Permission false vetoes charge',async t=>{const r=await rig(t);const s=r.sample();s.venus.chargeAllowed=false;await r.session.apply({venusW:-2500,leaseUntilMs:r.now()+5000},s);assert.equal(r.sim.demand,0);});
test('Lost activation reply is not blindly retried',async t=>{const r=await rig(t);const write=r.client.write.bind(r.client);r.client.write=(a,v,o)=>{if(a===42010&&v===2)r.sim.fault='wrong-transaction';return write(a,v,o);};const result=await r.session.apply({venusW:800,leaseUntilMs:r.now()+5000},r.sample());assert(!result.requestedW);assert.equal(r.sim.demand,0);assert.equal(r.sim.commands.filter(c=>c.address===42010&&c.value===2).length,1);});
test('Wrong unit, wrong transaction and fragmented replies exercise packaged parser',async t=>{const r=await rig(t);for(const fault of ['wrong-unit','wrong-transaction']){r.sim.fault=fault;await assert.rejects(r.client.readHoldingRegisters(34002,1),/identity/);}r.sim.fault='fragment';assert.equal((await r.client.readHoldingRegisters(34002,1))[0],600);});
test('Read-only Gateway registers are not writable through Venus command API',async t=>{const r=await rig(t);await assert.rejects(r.client.write(1616,2500,{valid:()=>true}),/denied/);});
test('AIO adapter uses corrected 4.1.3 core and restores original state',async t=>{const f=fixture(t,{config:{enableCheapOvernightCharging:false}}),before={...f.registers},now=Date.now(),s=new AioSession(f.p,{qualified:true});const plan={aioW:-3000,venusW:0,reachable:true,leaseUntilMs:now+5000};await s.apply(plan,{gateway:{observedAtMs:now}},{mode:'charge',deadlineMs:now+60000});assert.equal(f.registers[96],1);await s.revoke();assert.deepEqual(f.registers,before);});
test('Queued activation revoked before transmission sends no enable',async t=>{const r=await rig(t);let valid=true;const release=await require('../lib/marstek/communications').broker.acquire('venus:'+r.client.host+':'+r.client.port);const pending=r.client.write(42010,2,{valid:()=>valid});valid=false;release();await assert.rejects(pending,/revoked/);assert.equal(r.sim.commands.length,0);});
test('Actual firmware stop refusal remains uncertain despite successful echoes',async t=>{const r=await rig(t);await r.session.apply({venusW:800,leaseUntilMs:r.now()+5000},r.sample());r.sim.ignoreStop=true;await r.session.revoke();assert.equal(r.session.status,'stop-registers-confirmed');assert(r.sim.demand>0,'The plant may still produce power despite register confirmation');});
test('Independent lease watchdog pauses without another sample',async t=>{const r=await rig(t);await r.session.apply({venusW:800,leaseUntilMs:r.now()+100},r.sample());r.advance(200);await new Promise(resolve=>setTimeout(resolve,300));assert.equal(r.sim.demand,0);});
test('Endpoint claim excludes another cooperating instance without touching its claim',t=>{const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{claim}=require('../lib/marstek/endpoint-ownership');const d=fs.mkdtempSync(path.join(os.tmpdir(),'givhome-lock-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const release=claim(['test:502'],{directory:d});assert.throws(()=>claim(['test:502'],{directory:d}),/already claimed/);release();claim(['test:502'],{directory:d})();});
test('Opt-in Giv identity check rejects another device response before use',async t=>{const {createGatewaySimulator}=require('./gateway-simulator'),{DirectLocalReadOnlyClient}=require('../lib/direct-modbus-client');const server=createGatewaySimulator();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeClients();await new Promise(resolve=>server.close(resolve));});const client=new DirectLocalReadOnlyClient({host:'127.0.0.1',port:server.address().port,expectedSerial:'CH2344G083',deviceAddress:17,enableGracefulContinuity:false});await assert.rejects(client.readInputRegisters(1600,20),/serial mismatch/);});
test('Legacy 2.5 kW preference migrates without mutating its input',()=>{const {migrateExistingConfig}=require('../homebridge-ui/public/config-migration'),input={marstekDevices:[{id:'v',host:'192.0.2.1',maxDischargeW:2500,higherDischargeLimitConfirmed:true}]},before=JSON.stringify(input),result=migrateExistingConfig(input);assert.equal(result.config.marstekDevices[0].dischargeLimitW,2500);assert.equal(JSON.stringify(input),before);});
test('Unqualified physical control session performs no network operations',async()=>{let calls=0;const client={write(){calls++;throw Error('must not write');},readHoldingRegisters(){calls++;throw Error('must not read');},close(){}};const session=new ControlSession({host:'192.0.2.1',maxChargeW:2500,maxDischargeW:2500},{client,qualified:false});try{const now=Date.now();const result=await session.apply({venusW:2500,leaseUntilMs:now+5000},{gateway:{observedAtMs:now},venus:{observedAtMs:now}});assert.equal(result.status,'commissioning-required');assert.equal(calls,0);}finally{await session.close();}});
test('AIO charge acquisition respects planned power and yields on reduced allowance',async t=>{const f=fixture(t,{config:{enableCheapOvernightCharging:false,maxBatteryChargePowerKw:6}}),before={...f.registers},now=Date.now(),s=new AioSession(f.p,{qualified:true}),sample={gateway:{observedAtMs:now}},intent={mode:'charge',deadlineMs:now+60000};await s.apply({aioW:-600,reachable:true,leaseUntilMs:now+5000},sample,intent);assert.equal(f.registers[111],10);await s.apply({aioW:-300,reachable:true,leaseUntilMs:now+5000},sample,intent);assert.deepEqual(f.registers,before);});

test('Import limit, duplicate clock and capacity inputs are absent from Marstek UI',()=>{const text=JSON.stringify(schema.form.at(-1));for(const key of ['marstekSiteImportLimitW','marstekInstallationTimeZone','marstekSiteAioCapacityKwh','marstekSiteVenusCapacityKwh'])assert(!text.includes(key),key);assert.match(schema.schema.properties.marstekAutomationHold.description,/cancels any active combined/);assert.match(schema.schema.properties.marstekDevices.items.properties.host.description,/router/);});
test('An unrelated active Venus controller is not overwritten at acquisition',async t=>{const r=await rig(t);r.sim.reg.set(42010,2);const before=r.sim.commands.length;const result=await r.session.apply({venusW:-800,leaseUntilMs:r.now()+5000},r.sample());assert.equal(result.status,'external-control-owner');assert.equal(r.sim.commands.length,before);});
test('A durable interrupted action reconciles stop before any new activation',async t=>{const r=await rig(t);r.sim.reg.set(42000,21930);r.sim.reg.set(42010,2);r.sim.reg.set(42021,800);r.sim.demand=800;r.session.uncertain=true;await r.session.apply({venusW:-800,leaseUntilMs:r.now()+5000},r.sample());assert.equal(r.sim.demand,0);assert(!r.sim.commands.some(c=>c.address===42010&&c.value===1));});
