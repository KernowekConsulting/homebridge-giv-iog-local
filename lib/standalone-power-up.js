'use strict';

// A single directly metered inverter is an explicit installation choice.
// Never infer it from a missing Gateway, a failed commission or a Venus timeout.
const FREE='Power Up';
const IOG='Intelligent Octopus Go Home Battery Protection';
const FRESH=6000;
function configured(p){
 const c=p.config,a=p.applianceControl;
 return c?.powerUpStandalone===true && c.powerUpWholeHome===true &&
   !c.marstekIntegrationEnabled && !c.marstekControlEnabled && !c.powerUpBatteryControl &&
   a?.masterGateSatisfied===true && Boolean(a.octopusApiKey&&a.octopusAccountNumber) &&
   ['ch-aio','ce-ac-coupled','ed-hybrid'].includes(p.controlProfile?.kind) &&
   (p.controlProfile.kind!=='ce-ac-coupled'||a.features.ceAcCoupledLiveWrites===true);
}
function windowAt(p,t){
 if(!configured(p)||p.powerUpClosed)return null;
 const snapshot=p.powerUpFeed?.snapshot();
 if(!Number.isSafeInteger(snapshot?.at)||snapshot.at>t||t-snapshot.at>=300000||
    !Array.isArray(snapshot.events))return null;
 const rows=snapshot.events.filter(e=>e.start<=t&&t<e.end);
 if(rows.length!==1||rows[0].up!==true)return null;
 const {start,end:joinedEnd}=rows[0];
 // Cap the physical slot itself at Cheap Overnight, even if Homebridge
 // goes away before the next watchdog tick.
 let end=joinedEnd;
 const a=p.applianceControl;
 if(a.features.cheapOvernightCharging){
  const clock=require('./appliance-integrated-control').getClockWindow(new Date(t),a.cheapStart,a.cheapEnd);
  if(!clock.start||clock.active)return null;
  const next=new Date(clock.start);
  if(+next<=t)next.setDate(next.getDate()+1);
  end=Math.min(end,+next);
 }
 if(!Number.isSafeInteger(joinedEnd)||!Number.isSafeInteger(start)||joinedEnd-start>10800000||!Number.isSafeInteger(end)||end%60000||
    new Date(t).toDateString()!==new Date(end).toDateString()||t>=end-30000)return null;
 if(end>require('./predictive-power-up').priority(p,t).deadline)return null;
 return {end,expires:Math.min(end-30000,snapshot.at+300000)};
}
function plan(p,t,cheap){
 const event=windowAt(p,t);
 if(!event)return null;
 const {end,expires}=event,a=p.applianceControl,c=p.config;
 const charge=p.currentControlOwner('charge');
 const continuing=charge?.source===FREE&&charge.phase==='active'&&charge.endAtMs===end;
 const hold=reason=>({standalone:true,reason,end,aioW:0,venusW:0});
 if(cheap.fallbackActive&&a.features.cheapOvernightCharging)return hold('overnight');
 if(p.controlStorageFault||p.powerStopPending||p.emergencyHeld()||p.emergencyInFlight||
    p.manualPauseIntent||p.currentControlOwner('pause')||p.currentControlOwner('export')||
    charge&&(charge.source!==FREE||charge.endAtMs!==end||!['active','starting'].includes(charge.phase))||
    p.occurrenceStopped(FREE,new Date(t),new Date(end))||p.occurrenceStopped(IOG,new Date(t),new Date(end))||
    p.occurrenceStopped('Wallbox protection',new Date(t),new Date(end)))return hold('protected');
 if(cheap.smartActive&&a.features.homeBatteryProtectionDuringSmartSlots&&
    a.iogHomeBatteryProtectionMode!=='charge')return hold('iog-protection');
 if(!continuing&&t>=end-90000)return hold('late-start');
 const d=p.freeDirectMeter;
 if(p.health?.state!=='online'||!d||d.serial!==p.inverterSerial||!d.serial||
    !Number.isSafeInteger(d.at)||d.at>t||t-d.at>=FRESH||
    !Number.isInteger(d.soc)||d.soc<0||d.soc>100||
    !Number.isInteger(d.grid)||Math.abs(d.grid)>30000||
    !Number.isInteger(d.load)||d.load<0||d.load>30000||
    !Number.isInteger(d.battery)||Math.abs(d.battery)>30000)return hold('direct-meter-unavailable');
 if(d.soc===100)return hold('target');
 const limit=c.powerUpSiteLimitW;
 const maxW=Math.ceil(a.maxBatteryChargePowerKw*1000);
 if(!Number.isInteger(limit)||limit<500||limit>15900||!Number.isSafeInteger(maxW)||maxW<500||maxW>20000||
    c.maxBatteryChargePowerKw!=null&&Number(c.maxBatteryChargePowerKw)!==a.maxBatteryChargePowerKw)return hold('limits');
 // Reserve one 7.4 kW EV unless explicitly confirmed absent. Never credit
 // an export, a forecast or unverified charger power. CT and load are
 // from the same inverter frame. Do not budget from a requested rate.
 const reserve=c.powerUpNoEv===true&&!a.features.octopusSmartWindows?0:7400;
 const base=Math.max(d.load,0,-d.grid+Math.max(0,d.battery));
 // While charging, the site load excludes the inverter's own charging.
 // Limit credit to measured DC charging and never infer it from a request.
 const charging=continuing?Math.max(0,-d.battery):0;
 const projected=Math.max(-d.grid,d.load+maxW,base+maxW-Math.min(charging,maxW));
 if(projected+reserve>limit-200)return hold('headroom');
 return {standalone:true,reason:'ready',end,validUntil:Math.min(expires,d.at+FRESH),
    aioW:maxW,venusW:0,limit,reserve,projected};
}

// Separate Power Up authentication cadence for accounts without Smart slots.
// Share the existing authenticated poll when IOG is enabled.
async function refresh(p){
 if(!configured(p)||p.powerUpClosed||p.freeAuthPending||!p.powerUpFeed||
    Date.now()<(p.freeAuthAfter||0))return;
 // Long IOG poll intervals must not leave Power Up using a stale grant.
 // Only reuse a current token. Never compete with the IOG login or
 // mutate the dispatch state on a Power Up error.
 if(p.applianceControl.features.octopusSmartWindows){
   const state=p.octopusState;
   if(state.polling||!state.token||!(Date.now()-state.tokenRetrievedAt<55*60000))return;
 }
 p.freeAuthPending=true;
 p.freeAuthAfter=Date.now()+120000;
 try{
   const token=p.applianceControl.features.octopusSmartWindows?p.octopusState.token:await p.getOctopusToken();
   if(!p.powerUpClosed)await p.powerUpFeed.refresh(token);
 }
 catch{p.log.warn('GivHome Power Up authentication unavailable');}
 finally{p.freeAuthPending=false;}
}
async function meter(p,preEnable=false){
 const t=Date.now(),window=windowAt(p,t);
 if(!window||p.freeMeterPending||p.capabilityDiscoveryInFlight||p.emergencyInFlight||p.emergencyHeld()||
   p.controlStorageFault||p.powerStopPending||p.currentControlOwner('export')||p.currentControlOwner('pause')||
   !preEnable&&(p.pollInFlight||p.commandIntentPending||p.commandTransportInFlight||
   p.manualChargeSupervisorInFlight||p.applianceAutomationInFlight||t<(p.freeMeterAfter||0)||
   t-p.freeDirectMeter?.at<FRESH/2))return;
 const owner=p.currentControlOwner('charge');
 if(owner&&(owner.source!==FREE||(!preEnable&&owner.phase!=='active')))return;
 if(!preEnable&&p.occurrenceStopped(FREE,new Date(t),new Date(window.end)))return;
 const cheap=p.currentCheapStateForStatusTiles(new Date(t));
 if(cheap.fallbackActive&&p.applianceControl.features.cheapOvernightCharging)return;
 p.freeMeterPending=true;
 p.freeMeterAfter=t+FRESH/2;
 try{
  const sample=await p.readPowerUpMeter();
  if(!p.powerUpClosed&&(!p.freeDirectMeter||p.freeDirectMeter.at<=t))p.freeDirectMeter={...sample,at:t};
 }catch{
  if(!p.freeDirectMeter||p.freeDirectMeter.at<=t)p.freeDirectMeter=null;
 }finally{p.freeMeterPending=false;}
}
module.exports={configured,plan,meter,refresh};
