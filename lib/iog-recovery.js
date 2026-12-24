'use strict';
// Only schedules full, read-only observations. Never returns a charging decision.
const HALF = 1800000;
function smart(o,t) {
  return o?.dispatches?.some(d=>d.type==='SMART' && d.startMs<=t && t<d.endMs);
}
function begin(state,now,period,force) {
  if (now < state.iogBackoffUntil) return null;
  const due = (state.lastPollMs || 0)+period;
  const extra = !force && now < due;
  if (extra && !(now >= state.iogRetryAtMs)) return null;
  const kind = extra ? state.iogRetryKind : 'regular';
  delete state.iogRetryAtMs;
  delete state.iogRetryKind;
  return {kind,due,extra,now,period};
}
function finish(state,attempt,tick,enabled,error,log) {
  const {now,period,kind,extra,due}=attempt;
  const recovered=state.iogOutage;
  const o=state.observation;
  let next,at;
  function schedule(label,when) {
    if (!enabled || when >= (extra ? due : now+period)) return;
    next=label;at=when;
    state.iogRetryAtMs=at;state.iogRetryKind=next;
  }
  if (error) {
    const outage=state.iogOutage ||= {since:now,count:0};
    outage.count++;
    if (error.retryAfterMs>0) state.iogBackoffUntil=Date.now()+error.retryAfterMs;
    else if (error.retryable) {
      if (!extra) schedule('first-retry',now+tick);
      else if (kind==='first-retry' && outage.count===2) {
        // One additional opportunity only in the first failed interval.
        // Double the tick spacing. Prefer the first tick across a boundary.
        const boundary=(Math.floor(outage.since/HALF)+1)*HALF;
        const crossing=boundary>now && boundary<due;
        if (crossing || outage.since%HALF<period || smart(o,now)) {
          schedule('slot-retry',crossing && boundary<=now+tick ? now+tick : now+2*tick);
        }
      }
    }
  } else {
    delete state.iogOutage;
    const check=now+2*tick;
    // 34/48 positive in-slot readings were <60s old vs 18/48 <30s.
    // Never carry a check beyond its dispatch or half-hour.
    if (recovered && o?.status==='SMART_CONTROL_IN_PROGRESS' && o.suspended===false &&
        state.capEvidence?.mode==='ENABLED' && !state.qualification?.active &&
        Number.isFinite(o.reading?.measuredAtMs) && o.reading.measuredAtMs<state.capEvidence.enabledSinceMs &&
        Math.floor(check/HALF)===Math.floor(now/HALF) &&
        o.dispatches.some(d=>d.type==='SMART' && d.startMs<=now && check<d.endMs)) {
      schedule('confirm-power',check);
    }
  }
  if (enabled && (error || recovered || extra || !state.iogPolicyLogged)) {
    state.iogPolicyLogged=true;
    log?.('GivHome IOG recovery v1: %s',JSON.stringify({kind,ok:!error,
      failures:state.iogOutage?.count || recovered?.count || 0,
      elapsedMs:state.iogOutage || recovered ? now-(state.iogOutage || recovered).since : 0,
      next:next || 'normal',extraDueMs:at,blockedUntil:state.iogBackoffUntil>now?state.iogBackoffUntil:undefined,
      qualification:error?'rejected':state.qualification?.reason}));
  }
}
module.exports={begin,finish};
