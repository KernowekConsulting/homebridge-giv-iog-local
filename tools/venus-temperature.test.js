'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {ApiSimulator}=require('./local-api-simulator');
const {LocalApiClient}=require('../lib/marstek/local-api-client');
const {LocalApiMonitor}=require('../lib/marstek/local-api-monitor');
const {forPower}=require('../lib/marstek/temperature-evidence');
test('only verified, current, same-battery temperatures join power',()=>{
 const model={observedAtMs:400000,binding:{mac:'a'},temperatureC:12.5};
 const last={observedAtMs:100001,source:'Bat.GetStatus',mac:'a',batteryC:16};
 const pair=(raw={},prior=last,ok=true)=>forPower(model,'local-api',raw,prior,ok);
 assert.equal(pair().ageMs,299999);assert.equal(pair().batteryC,16);
 assert.equal(pair({bat_temp:0}).batteryC,0);
 assert.equal(pair({},last,false).batteryC,null);
 assert.equal(forPower(model,'modbus',null,null,true).batteryC,12.5);
 for(const override of [{mac:'B'},{observedAtMs:400001},{observedAtMs:100000},{batteryC:null},{batteryC:NaN}]){
   assert.equal(pair({},{...last,...override}).batteryC,null);
 }
 for(const bat_temp of ['20',null,NaN,Infinity,65535,-41,86])assert.equal(pair({bat_temp}).batteryC,null);
});
test('existing UDP mode and reduced-rate replies supply temperature with no extra packets',async t=>{
 const sim=await new ApiSimulator().start(),options={host:'127.0.0.1',port:sim.port,quietMs:0,timeoutMs:500};
 const read=new LocalApiClient(options),control=new LocalApiClient(options);
 const monitor=new LocalApiMonitor({host:options.host,staleAfterSeconds:30},{clientFactory:()=>read});
 t.after(async()=>{monitor.stop();control.close();await sim.close()});
 const send=sim.socket.send.bind(sim.socket);
 let temp;
 sim.socket.send=(data,...args)=>{
   const msg=JSON.parse(data);if(temp!==undefined)msg.result.bat_temp=temp;
   return send(Buffer.from(JSON.stringify(msg)),...args);
 };
 async function tick(){
   const {sample}=await monitor.pollOnce();
   return forPower(sample.model,'local-api',sample.raw,read.session.batteryTemperature,true);
 }
 assert.equal((await tick()).batteryC,null);
 temp=15.5;const current=await tick();assert.equal(current.batteryC,15.5);assert.equal(current.source,'ES.GetMode');
 temp=16.5;const rate=await control.getBatteryStatus();temp=undefined;
 const reused=await tick();assert.equal(reused.batteryC,16.5);
 assert.equal(reused.observedAtMs,rate.sentAtMs);assert.equal(reused.source,'Bat.GetStatus');
 control.holdWrites();assert.equal((await tick()).batteryC,null);
 assert.deepEqual(sim.requests.map(r=>r.method),['Marstek.GetDevice','ES.GetMode','ES.GetMode','Bat.GetStatus','ES.GetMode','ES.GetMode']);
});
