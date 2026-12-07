"use strict";
const HALF=1800000;
function fresh(at,now,max){return Number.isFinite(at)&&at<=now&&now-at<=max;}
function evaluate({nowMs,enabled=false,blocked=false,dispatches=[],reading=null,ct=null,previous=null,graceMinutes=30}){
 const start=Math.floor(nowMs/HALF)*HALF,end=start+HALF;
 const retained=previous?.version===1&&previous.startMs===start&&previous.endMs===end&&Number.isFinite(previous.measuredAtMs)&&previous.measuredAtMs>=start&&previous.measuredAtMs<=nowMs&&Number.isFinite(previous.kw)&&previous.kw>=0.5&&previous.kw<=100&&previous.dispatchType==='SMART'&&previous.dispatchStartMs<=previous.measuredAtMs&&previous.measuredAtMs<previous.dispatchEndMs&&Number.isFinite(previous.ctLoadW)&&previous.ctLoadW+500>=previous.kw*1000&&fresh(previous.ctMeasuredAtMs,previous.measuredAtMs+150000,300000);
 if(!enabled||blocked)return {active:false,reason:blocked?'stop-or-fault':'disabled',record:null};
 const power=reading?.kw,at=reading?.measuredAtMs;
 const dispatch=dispatches.find(d=>d.type==='SMART'&&Number.isFinite(d.startMs)&&Number.isFinite(d.endMs)&&d.startMs<=at&&at<d.endMs);
 let reason='no-smart-dispatch-at-measurement';
 if(dispatch){
  reason='ev-power-missing-stale-or-outside-half-hour';
  if(typeof power==='number'&&Number.isFinite(power)&&power>=0.5&&power<=100&&fresh(at,nowMs,150000)&&at>=start){
   reason='ct-unavailable-or-contradictory';
   // Only a declared whole-load measurement containing the EV may corroborate.
   // No import surge is required; PV and batteries can hide one. Site power never creates qualification.
   if(ct?.includesEv===true&&ct?.excludesBatteryCharging===true&&fresh(ct.measuredAtMs,nowMs,15000)&&Math.abs(ct.measuredAtMs-at)<=150000&&Number.isFinite(ct.loadW)&&ct.loadW>=0&&ct.loadW<=100000&&ct.loadW+500>=power*1000){
    const record={version:1,dispatchType:'SMART',startMs:start,endMs:end,measuredAtMs:at,kw:power,dispatchStartMs:dispatch.startMs,dispatchEndMs:dispatch.endMs,ctMeasuredAtMs:ct.measuredAtMs,ctLoadW:ct.loadW};
    return {active:true,reason:'charging-observed',record,endMs:end,grace:false};
   }
  }
 }
 if(retained){
  const cap=Math.max(0,Math.min(30,graceMinutes))*60000;
  const stopMs=previous.stopMs??nowMs;
  const until=Math.min(end,stopMs+cap);
  const record={...previous,stopMs};
  return {active:nowMs<until,reason:nowMs<until?'qualified-half-hour-grace':reason,record,endMs:until,grace:true};
 }
 return {active:false,reason,record:null};
}
module.exports={evaluate,fresh,HALF};
