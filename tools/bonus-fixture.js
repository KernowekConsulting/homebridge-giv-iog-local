'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=process.env.GIVHOME_RELEASE_ROOT||path.resolve(__dirname,'..');
const load=file=>require(path.join(root,file));
const {fixture}=load('tools/control-test-fixture');
const {GivHomeModbusPlatform}=load('index');
const {decode}=load('lib/iog-api');
const {observeCap}=load('lib/iog-cap');
const {SiteCoordinator}=load('lib/marstek/site-coordinator');
const {ProposalGuard}=load('lib/marstek/proposal-guard');

// Simulated devices only. The real policy and command adapters run unchanged.
// No socket, charger, inverter, credential, or production config is used.
class Plant {
 constructor(transport){this.transport=transport;this.power=0;this.end=0;this.writes=[];this.registers={42010:0,42020:0,42021:0,42011:100};}
 output(){return this.transport==='api'&&Date.now()>=this.end?0:this.power;}
 async readHoldingRegisters(a,n){return Array.from({length:n},(_,i)=>this.registers[a+i]||0);}
 async write(a,v,{valid}){assert(valid());this.writes.push([a,v]);this.registers[a]=v;this.power=this.registers[42010]===1?-this.registers[42020]:this.registers[42010]===2?this.registers[42021]:0;}
 async setTimedPower(w,{valid,endAtMs}){assert(valid());this.writes.push(['timed',w,endAtMs]);this.power=w;this.end=endAtMs;return {sentAtMs:Date.now(),result:{set_result:true}};}
 async setPower(w,{valid,expiresAtMs}){assert(valid());this.writes.push(['power',w,expiresAtMs]);this.power=w;this.end=expiresAtMs;return {result:{set_result:true}};}
 async getMode(){return {sentAtMs:Date.now(),result:{mode:'Passive',ongrid_power:this.output(),passive_cfg:{power:this.power,cd_time:Math.max(0,(this.end-Date.now())/1000)}}};}
 close(){}
}

function setup(t,transport,{clock='2026-12-09T14:01:00Z',night=false,grace=30,deviceKind='SmartFlexChargePoint'}={}){
 const f=fixture(t,{now:clock,config:{enableCheapOvernightCharging:night,enableBatteryCareCharging:false,enableOctopusSmartWindows:true,octopusApiKey:'simulation',octopusAccountNumber:'simulation',enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'charge',iogChargeTargetSoc:70,graceMinutes:grace,marstekIntegrationEnabled:true}});
 // Crucial: bypass the lifecycle helper that manufactures qualified EV readings.
 f.p.updateIogQualification=GivHomeModbusPlatform.prototype.updateIogQualification.bind(f.p);
 const p=f.p,plant=new Plant(transport),planner=new SiteCoordinator({venusInputW:2500,venusOutputW:800}),guard=new ProposalGuard();
 const Session=load(transport==='api'?'lib/marstek/local-api-control-session':'lib/marstek/control-session')[transport==='api'?'LocalApiControlSession':'ControlSession'];
 const session=new Session({maxChargeW:2500,maxDischargeW:800},{qualified:true,client:plant,now:()=>Date.now()});
 t.after(()=>session.close());
 let lastInput;
 function observe({mode='ENABLED',power=6.2,state='SMART_CONTROL_IN_PROGRESS',suspended=false,scheduled=true,measuredAt=Date.now()-10000,load=6500,loadAt=Date.now(),dispatchType='SMART',end=Date.now()+7200000}={}){
  const rows=scheduled?[{start:new Date(Date.now()-600000).toISOString(),end:new Date(end).toISOString(),type:dispatchType}]:[];
  const raw={devices:[{id:'sim',__typename:deviceKind,preferences:{isChargingDurationCapped:mode},status:{currentState:state,isSuspended:suspended,activePower:{value:power,timestamp:new Date(measuredAt).toISOString()}}}],flexPlannedDispatches:rows};
  lastInput=raw;p.octopusState.observation=decode(raw,'sim');p.octopusState.capEvidence=observeCap(p.octopusState.capEvidence,p.octopusState.observation.capMode,Date.now());
  p.octopusState.dispatches=rows.map(r=>({start:new Date(r.start),end:new Date(r.end)}));p.octopusState.lastSuccessfulPollMs=Date.now();p.octopusState.lastPollOk=true;
  p.marstekAioEvidence={observedAtMs:loadAt,householdLoadW:load,identityVerified:true,socPercent:40,acDischargeW:f.registers[96]===1?-3000:0};
 }
 async function step({venusFresh=true}={}){
  await p.applyApplianceAutomation();
  const now=Date.now(),context={...p.marstekPolicyContext(now),localApiTimed:transport==='api'};
  const sample={nowMs:now,context,gateway:{observedAtMs:now,onlineCount:1,units:[{socPercent:40}],aioDischargeW:f.registers[96]===1?-3000:0,gridExportW:-1000},venus:{observedAtMs:venusFresh?now:now-60000,socPercent:40,acDischargeW:plant.output(),acDirectionQualified:true,identityQualified:true,deviceMode:'Passive'}};
  const plan=guard.apply(planner.step(sample),sample);await session.apply(plan,sample);
  return {context,plan,aio:f.registers[96]===1,venus:plant.output(),q:p.octopusState.qualification};
 }
 const advance=ms=>t.mock.timers.tick(ms);
 async function settle(){let r=await step();if(r.aio&&r.venus===0){advance(2000);r=await step();}return r;}
 async function qualify(){observe({power:0});await step();advance(120000);observe();const r=await settle();assert(r.aio);assert(r.venus<0,JSON.stringify(r));return r;}
 return {...f,plant,session,observe,step,settle,advance,qualify,get lastInput(){return lastInput;}};
}
module.exports={setup};
