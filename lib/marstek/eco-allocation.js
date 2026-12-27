'use strict';
// The AIO retains its native fast Eco loop. Venus carries a steady capacity
// share near parity and prioritises steady load while Venus is fuller.
const CATCH_UP_CEILING_W=1980;
const PARITY_BAND_PERCENT=3;
// Eco only. Respect higher user reserves. Never write hardware limits.
const ecoFloors=(aio,venus)=>({aio:Math.max(4,aio),venus:Math.max(12,venus)});
const usablePercent=(soc,floor)=>100*Math.max(0,soc-floor)/(100-floor);
// For this single-AIO path LOAD_POWER can be the residual after Venus.
// Require measured power on both sides of the meter read. Never add a
// requested setpoint, or credit a rise that came after the meter sample.
function residualCredit(g,v,prior,nowMs,maxDischargeW){
 if(!prior||!require('./eco-aio-evidence').isDirectSiteMeter(g)||g.identityFault||
    g.units.length!==1||g.unitsObservedAtMs!==g.meterObservedAtMs||
    v.identityQualified!==true||v.acDirectionQualified!==true||v.deviceMode!=='Passive'||
    !(v.acDischargeW>0&&v.acDischargeW<=maxDischargeW&&prior.watts>0&&prior.watts<=maxDischargeW)||
    !(g.aioDischargeW>0&&g.gridExportW<=50&&g.solarW>=0&&g.solarW<=50))return 0;
 const t=g.meterObservedAtMs, end=v.observedAtMs;
 if(!(prior.at<=t&&t<=end&&end>prior.at&&end-prior.at<=12000&&
      nowMs>=end&&nowMs-prior.at<12000&&end-t<=8000&&t-prior.at<=8000))return 0;
 const net=g.householdLoadW-g.solarW, balance=g.aioDischargeW-g.gridExportW;
 const w=Math.min(prior.watts,v.acDischargeW);
 if(!(net>0&&Math.abs(net-balance)<=150&&Math.abs(net-balance)<Math.abs(net-balance-w)))return 0;
 return w;
}
function ecoAllocation({gateway:g,venus:v,prior,nowMs,aioCapacityKwh,venusCapacityKwh,aioReserve,venusReserve,maxDischargeW,holidayFirst=false}){
 const floors=ecoFloors(aioReserve,venusReserve);
 const aCap=aioCapacityKwh*g.units.length*(100-floors.aio)/100;
 const vCap=venusCapacityKwh*(100-floors.venus)/100;
 const aSoc=g.units.reduce((s,u)=>s+u.socPercent,0)/g.units.length;
 // Clamp each AIO independently so one depleted unit cannot cancel another.
 const aioUsable=g.units.reduce((s,u)=>s+usablePercent(u.socPercent,floors.aio),0)/g.units.length;
 const venusUsable=usablePercent(v.socPercent,floors.venus);
 const usableGap=venusUsable-aioUsable;
 const demandW=Math.max(0,g.aioDischargeW+v.acDischargeW-g.gridExportW);
 const share=vCap/(aCap+vCap);
 // When the AIO is fuller, progressively release load back to its native
 // Eco loop. Allow one rounded SOC step before reducing the Venus share.
 const resolution=Math.max(100/(100-floors.aio),100/(100-floors.venus));
 const quiet=Math.min(resolution,PARITY_BAND_PERCENT/2);
 const reduction=Math.min(1,Math.max(0,(-usableGap-quiet)/(PARITY_BAND_PERCENT-quiet)));
 const correctionW=-share*demandW*reduction;
 // Keep the original two-point trigger in usable units. Waiting for three
 // leaves no room for whole-percent SOC updates or 50 W command steps.
 const catchingUp=usableGap>2;
 // Leave a small AIO contribution to absorb variation; don't feed its charging.
 const aioAtReserve=g.units.every(u=>u.socPercent<=floors.aio);
 const importMarginW=aioAtReserve?0:50;
 // The direct AIO poll supplies battery-side watts. During catch-up,
 // bound that estimate with the independently reported household demand.
 const residualCreditW=catchingUp?residualCredit(g,v,prior,nowMs,maxDischargeW):0;
 // At the AIO floor its battery-side watts can include inverter overhead.
 // Support only measured import plus existing Venus output on the direct path.
 const directFloor=g.aioPowerSource==='aio-verified-poll'&&aioAtReserve;
 const fallbackDemandW=directFloor ? Math.max(0,v.acDischargeW-g.gridExportW)
  : g.aioPowerSource==='aio-verified-poll'&&catchingUp
  ? Math.max(0,g.householdLoadW-g.solarW+residualCreditW) : demandW;
 const headroomW=Math.max(0,Math.min(demandW,fallbackDemandW)-importMarginW);
 const reservePowerW=venusUsable/100*vCap*3600000*.94/120;
 let targetW=Math.max(0,share*demandW+correctionW);
 // The final usable points can fall inside the parity band while Venus
 // is carrying the house alone. Keep the same support ceiling there.
 if(aioAtReserve||catchingUp||holidayFirst)targetW=g.gridExportW-v.acDischargeW>importMarginW?0:Math.min(headroomW,CATCH_UP_CEILING_W);
 if(v.socPercent<=floors.venus||g.aioDischargeW< -50)targetW=0;
 return {directFloorLimitW:directFloor?headroomW:undefined,residualCreditW,targetW:Math.min(targetW,headroomW,maxDischargeW,reservePowerW),demandW,importMarginW,capacityShare:share,socGap:v.socPercent-aSoc,usableGap,correctionW,catchingUp};
}
module.exports={ecoAllocation,ecoFloors};
