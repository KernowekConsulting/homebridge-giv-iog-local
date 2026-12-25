'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup}=require('./bonus-fixture');
const {createMonitor}=require('../lib/iog-wallbox-monitor');
const {cancelIfUnsafe}=require('../lib/bonus-control');
function rig(t,options={}){
 const s=setup(t,'api',options),p=s.p;
 Object.assign(p.config,{wallboxBatteryControl:true,powerUpBatteryControl:true,marstekControlEnabled:true,marstekSitePreviewEnabled:true});
 const g={knownCount:1,importMeter:()=>({source:'gateway',observedAtMs:p.powerPair.meterAtMs,gridExportW:p.powerPair.gridExportW})};
 p.marstek={venusTransport:'local-api',controlSession:s.session,gatewayFeed:g};
 const start=Date.now()-60000,end=start+3600000;
 let events=[];
 p.powerUpFeed={snapshot:()=>({at:Date.now(),events})};
 const setFree=(on=true,stop=end)=>{events=on?[{start,end:stop,up:true}]:[]};
 const pair=(grid=-600,aio=600,venus=0)=>{
  const now=Date.now();
  p.powerPair={qualified:true,uncertain:false,externalHeld:false,venusMode:'Passive',meterAtMs:now,venusAtMs:now,aioAcAtMs:now,meterSource:'gateway',gridExportW:grid,aioAcW:aio,venusAcW:venus,aioSoc:[40],venusSoc:40};
 };
 let reading;
 p.wallboxMonitor=createMonitor(p,{read:async()=>reading});
 t.after(()=>p.wallboxMonitor.stop());
 async function ev(kW,energy,source=kW){
  s.observe({power:source,load:Math.max(7000,kW*1000+300)});
  p.octopusState.observation.dispatches[0].startMs=start; p.updateIogQualification(Date.now());
  reading={connected:true,state:kW?'Charging':'Paused',checked:Date.now(),kW:kW||null,sessionKWh:energy};
  await p.wallboxMonitor.tick();await p.applianceAutomationInFlight;
  return s.step();
 }
 pair();
 return {...s,pair,ev,setFree,end};
}
test('15:09:41 88 percent replay, same CT as last logged frame',async t=>{
 const s=rig(t);s.setFree();await s.ev(0,0);s.observe({power:0,scheduled:false});
 const p=s.p,f=()=>require('../lib/bonus-control').nowDecision(p).free;
 s.session.command=-300;s.advance(61000);s.pair(-6919,-5997,-298);
 Object.assign(p.powerPair,{aioSoc:[88],venusSoc:85});
 const d=p.powerPair;d.meterAtMs-=475;d.aioAcAtMs-=224;d.venusAtMs-=106;
 const prior=f();s.advance(8445);s.pair(-8783,-5996,-2454);s.session.command=-2500;
 const x=p.powerPair;x.meterAtMs-=4919;x.aioAcAtMs-=6669;x.venusAtMs-=2245;x.aioSoc=[88];x.venusSoc=85;
 assert.equal(f().aioW,6000);assert.equal(f().venusW,2500);
 assert.equal(f().validUntil,prior.validUntil);s.advance(3080);assert.equal(f().aioW,0);
});
