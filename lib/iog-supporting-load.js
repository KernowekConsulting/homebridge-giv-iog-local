'use strict';
const {fresh}=require('./iog-qualification');
// Corroborate supplier EV power using Home/Load. This is not independent proof
// of EV consumption: it can include AC battery charging and other household use.
// Venus telemetry is deliberately not a prerequisite for IOG qualification.
function supportingLoad({nowMs,aio,includesEv=false}) {
 const result={includesEv,measuredAtMs:aio?.observedAtMs,loadW:null,reason:'home-load-unavailable'};
 if(!fresh(aio?.observedAtMs,nowMs,15000)||!Number.isFinite(aio?.householdLoadW)||aio.householdLoadW<0)return result;
 return {...result,loadW:aio.householdLoadW,reason:'home-load-corroboration'};
}
module.exports={supportingLoad};
