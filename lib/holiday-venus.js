'use strict';
// Opt in separately from Holiday Mode. Only the normal site coordinator can
// ask Venus for power. This module cannot send commands or authorise charging.
const HOUR=3600000;
function enabled(p){
  return p.config?.holidayEnabled===true && p.config.holidayVenusEnabled===true &&
    p.config.marstekIntegrationEnabled===true && p.config.marstekSitePreviewEnabled===true &&
    p.marstek?.venusTransport==='local-api' && p.marstek.isControlReady?.()===true &&
    !p.config.marstekAutomationHold && !p.sitePreview?.authority?.state?.hold &&
    !p.sitePreview?.state?.intent && p.isChAioProfile();
}
function fresh(g,v,t){
  const times=[g?.meterObservedAtMs,g?.topologyObservedAtMs,g?.unitsObservedAtMs??g?.observedAtMs,v?.observedAtMs];
  return times.every(x=>Number.isFinite(x)&&x<=t&&t-x<15000)&&Math.max(...times)-Math.min(...times)<=8000&&
    (g.siteMeterSource==='gateway'||g.siteMeterSource===undefined)&&g.aioPowerSource==='IR1702'&&!g.identityFault&&
    g.onlineCount===1&&g.units?.length===1&&v.identityQualified===true&&v.deviceMode==='Passive'&&
    v.acDirectionQualified===true&&[v.socPercent,v.acDischargeW,g.gridExportW,g.aioDischargeW,
      g.householdLoadW,g.solarW,g.units[0]?.socPercent].every(Number.isFinite)&&
    v.socPercent<=100&&v.socPercent>12&&v.acDischargeW>=0&&v.acDischargeW<=2500&&
    g.units[0].socPercent>=0&&g.units[0].socPercent<=100&&g.solarW>=0&&g.householdLoadW>=0&&g.aioDischargeW>=-50;
}
function available(p,s,t){
  const q=p.holidayPrices,eta=(p.config.holidayVenusEfficiencyPercent??78)/100;
  if(!enabled(p)||!Number.isFinite(p.config.holidayVenusEfficiencyPercent??78)||!Number.isFinite(eta)||eta<=0||eta>1||!q||q.key!==s.key||
    t<q.at||t-q.at>=900000||t>=q.until)return false;
  const floor=q.buy/Math.min(s.eta,eta)+s.margin;
  return q.slots.some(x=>Math.min(x.at+1800000,s.returnAt??Infinity)-120000>Math.max(t,x.at)&&x.price>floor);
}
function prefer(p,t){
  if(!enabled(p))return false;
  try{return available(p,require('./holiday-mode').settings(p,t),t);}
  catch{return false;}
}
function adjust(p,s,t,provenW){
  if(!enabled(p))return s;
  // Protect the home even when the second battery has reached its floor.
  const live=p.latestModel?.loadPowerW;
  const fallback=Number.isFinite(live)&&live>s.load?{...s,load:live}:s;
  if(!available(p,s,t))return fallback;
  const {gateway:g,venus:v}=p.holidayPair||{};
  if(!fresh(g,v,t)||Math.abs(p.latestModel.socPercent-g.units[0].socPercent)>2)return fallback;
  const c=p.config;
  let site;
  try{site=require('./marstek/site-settings').settings(c);}catch{return s;}
  const eta=(c.holidayVenusEfficiencyPercent??78)/100;
  const floor=Math.max(12,site.venusReserve);
  const reserve=c.holidayDualReserveSoc??s.reserve;
  if(!Number.isFinite(site.aioReserve)||!Number.isInteger(reserve)||reserve<4||reserve>100||!Number.isFinite(floor)||
    !Number.isFinite(site.venusCapacityKwh)||site.venusCapacityKwh<=0||
    !(site.venusOutputW>0)||site.aioCapacityKwh!==p.applianceControl.batteryCapacityKwh)return s;
  // Keep a full SOC point for rounding and the existing 50 W Eco buffer.
  // Never credit a command. Only allow the measured part of house demand.
  const usable=(v.socPercent-floor-1)*site.venusCapacityKwh*Math.sqrt(eta)/100;
  // During this owned sale the site controller deliberately curtails Venus
  // near the grid limit. Preserve only the pre-sale estimate for AFTER the
  // slot, and only with fresh, matching evidence that headroom is exhausted.
  const limited=Number.isFinite(provenW)&&provenW>0&&g.aioDischargeW>0&&
    g.gridExportW>=site.exportLimitW-200-50&&g.gridExportW<=site.exportLimitW;
  // A higher live load (e.g. heating before returning home) must increase
  // the holdback. Never count today's solar as future generation.
  const demand=Math.max(s.load,g.householdLoadW,g.aioDischargeW+v.acDischargeW-g.gridExportW+g.solarW);
  const watts=limited?Math.min(provenW,site.venusOutputW,s.load-50):
    Math.min(1980,site.venusOutputW,v.acDischargeW,s.load-50,
      g.householdLoadW-g.solarW,g.aioDischargeW+v.acDischargeW-g.gridExportW);
  if(!(usable>0&&watts>=50))return fallback;
  const credit=Math.min(watts,usable*1000*HOUR/(s.start-t));
  return {...s,dual:true,credit,load:demand-credit,reserve:Math.max(4,site.aioReserve,reserve),
    tradeEta:Math.min(s.eta,eta)};
}
module.exports={fresh,prefer,adjust,available};
