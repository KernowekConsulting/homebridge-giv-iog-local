'use strict';
// Pure qualification policy. Never feed a Wallbox fetch time into supplier qualification.
const {evaluate,HALF,fresh}=require('./iog-qualification');
const {iogChargeTimeAvailable}=require('./iog-timing');
const {pendingEv}=require('./iog-pending');
const {capAllowsNewQualification}=require('./iog-cap');

function qualifyWallbox(p,d,previous={}){
 const s=p.octopusState, o=s.observation, q=s.qualification, c=p.applianceControl;
 const t=d.observedAtMs, start=Math.floor(t/HALF)*HALF, end=start+HALF;
 const state=previous.start===start&&previous.time<=t?{...previous}:{start};
 state.time=t;
 const result=(advice,why,until=null)=>({state,advice,why,until});
 const reset=()=>{delete state.earned;delete state.first;delete state.anchor};
 const stopped=p.emergencyInFlight||p.emergencyHeld()||p.config.marstekAutomationHold||
   q?.reason==='stop-or-fault'||!c.masterGateSatisfied||p.health?.state!=='online';
 if(stopped){reset();return result('hold','stop-or-unavailable')}
 if(d.proposal==='overnight-owner'){reset();return result('overnight','existing-owner')}
 if(!c.features.homeBatteryProtectionDuringSmartSlots||!c.features.octopusSmartWindows||
    p.config.enableIogEvidenceMvp!==true||c.iogHomeBatteryProtectionMode!=='charge'||
    p.occurrenceStopped('Intelligent Octopus Go Home Battery Protection',new Date(t),new Date(end))){
   reset();return result('hold','disabled-or-cancelled');
 }
 const w=d.wallbox==='charging'&&d.wallboxW>=500&&d.sameHalfHour&&fresh(d.checkedMs,t,119999);
 const guarding=w||pendingEv(s,t);
 const wait=why=>result(guarding?'protect-only':'keep-existing-guards',why);
 const expiry=Math.min(q?.endMs??0,end);
 if(!iogChargeTimeAvailable(end,t)){reset();return wait('stop-lead')}
 // A previously observed success can continue only with a still valid GivHome
 // record. Re-evaluate its original proof and grace, never create new grace.
 const retained=d.qualified&&q?.record?.startMs===start&&evaluate({enabled:true,
   nowMs:t,previous:q.record,graceMinutes:c.graceMinutes}).active;
 if(state.earned&&retained&&iogChargeTimeAvailable(expiry,t)){
   return result('continue',d.grace?'existing-grace':'successful-half-hour',expiry);
 }
 delete state.earned;
 if(!d.planned||!d.lastPollOk||!d.iogFresh||o?.suspended!==false||
    o.status!=='SMART_CONTROL_IN_PROGRESS'||o.deviceKind!=='SmartFlexChargePoint'){
   reset();return wait('no-current-smart-evidence');
 }
 if(!w){reset();return wait('no-supported-wallbox-draw')}
 const dispatch=o.dispatches.find(x=>x.type==='SMART'&&x.startMs<=d.checkedMs&&t<x.endMs);
 if(!dispatch){reset();return wait('outside-dispatch')}
 if(state.dispatch!==dispatch.startMs){reset();state.dispatch=dispatch.startMs}
 // Start counting session energy only inside this dispatch with cap and load evidence.
 if(!capAllowsNewQualification(s.capEvidence,t,d.checkedMs).allowed){
   reset();return wait('cap-not-confirmed');
 }
 // A collision between the AIO and supervisor timers can leave a gap.
 // Preserve earlier evidence only. Never count this observation until a
 // fresh, verified meter reading corroborates it. A contradiction resets it.
 if(!d.corroborated){
   if(d.awaitingHomeLoad)return wait('await-fresh-home-load');
   reset();return wait('no-supported-wallbox-draw');
 }
 if(state.anchor&&d.sessionKWh!=null&&d.sessionKWh<state.anchor.energy)delete state.first;
 if(!state.anchor||d.checkedMs<state.anchor.at||d.sessionKWh==null||d.sessionKWh<state.anchor.energy){
   state.anchor=d.sessionKWh==null?null:{at:d.checkedMs,energy:d.sessionKWh,power:d.wallboxW};
 }
 const proof=evaluate({enabled:true,nowMs:t,dispatches:[dispatch],reading:o.reading,cap:s.capEvidence,
   ct:{includesEv:p.config.iogCtIncludesEv===true,measuredAtMs:d.ctAtMs,loadW:d.homeW}});
 if(!proof.active||!retained||d.grace||!iogChargeTimeAvailable(expiry,t)||
    q.record.measuredAtMs!==o.reading.measuredAtMs){
   delete state.first;return wait('await-supplier-qualification');
 }
 // A pulse or repeated cached response must not alone earn the half-hour.
 // Require independent progress after the first joint observation.
 const at=o.reading.measuredAtMs;
 // Delayed cloud updates can make one short pulse look like two positive
 // reads. Compare delivered energy with the lower endpoint rate, allowing
 // the same 500 W tolerance as CT correlation. The rate is supporting evidence only.
 const span=state.anchor?d.checkedMs-state.anchor.at:0;
 const meanW=span>0?(d.sessionKWh-state.anchor.energy)*3600000000/span:null;
 const progressed=span>=30000&&meanW>=Math.max(500,Math.min(state.anchor.power,d.wallboxW)-500);
 if(span>=30000&&!progressed){
   state.anchor={at:d.checkedMs,energy:d.sessionKWh,power:d.wallboxW};
   return wait('insufficient-energy-progress');
 }
 if(!progressed){
   if(!state.first||at<state.first.at||d.checkedMs<state.first.checked){
     state.first={at,checked:d.checkedMs};
     return wait('first-joint-reading');
   }
   // If energy is reported but flat, do not count two reads of a frozen value.
   if(d.sessionKWh!=null||at-state.first.at<30000||d.checkedMs-state.first.checked<30000)
     return wait('await-distinct-readings');
 }
 state.earned=true;
 return result('start',progressed?'session-energy-increased':'both-readings-advanced',expiry);
}
// Early confirmation. Spend the remaining 30s of the 120s warning budget
// on one early status check, only when it can precede the normal stop lead.
function cadence(decision,now,lastHalf,accelerate){
 const {state,why}=decision;
 if(accelerate&&state.start!==lastHalf&&state.anchor&&
    now-state.anchor.at<30000&&now>=state.anchor.at&&
    (why==='first-joint-reading'||why==='await-supplier-qualification')&&
    iogChargeTimeAvailable(state.start+HALF,now+30000)){
   return {delay:30000,lastHalf:state.start};
 }
 return {delay:90000,lastHalf};
}
module.exports={qualifyWallbox,cadence};
