'use strict';
// Only schedules full, read-only observations. Never returns a charging decision.
const HALF = 1800000;
function smart(o,t) {
  return o?.dispatches?.some(d=>d.type==='SMART' && d.startMs<=t && t<d.endMs);
}
// Keep the regular poll and the established outage retries. One extra observation
// at a billing boundary, then at most two checks for a smart start or delayed EV data.
// Only the standard two-minute schedule participates. No new timer or EV probe.
function opportunity(state,now,period,tick,pending) {
  const last=state.lastSuccessfulPollMs;
  if (!tick || period!==120000 || !state.lastPollOk || state.iogOutage ||
      !Number.isSafeInteger(last) || last<=0 || now-last<tick || now-last>=period ||
      state.iogRetryAtMs!=null) return;
  const start=now-now%HALF;
  if (last<start) return 'billing-boundary';
  const o=state.observation;
  if (state.iogOpportunity?.half===start && (state.iogOpportunity.count>=2 || now-state.iogOpportunity.at<tick)) return;
  if (o?.suspended!==false || state.capEvidence?.mode!=='ENABLED') return;
  const slot=o.dispatches?.find(d=>d.type==='SMART'&&d.startMs<=now&&now+tick<d.endMs);
  if (!slot || now+tick>=start+HALF) return;
  const edge=Math.max(start,slot.startMs);
  // A qualified supplier record can still be waiting for independent
  // Wallbox progress. Refresh before the *measurement* expires, within
  // the same two-check budget. Never move the regular deadline.
  const reading=o.reading;
  if (Number.isSafeInteger(pending)&&pending>=edge&&pending<=now&&now-pending<120000&&
      o.status==='SMART_CONTROL_IN_PROGRESS'&&o.deviceKind==='SmartFlexChargePoint'&&
      Number.isFinite(reading?.kw)&&reading.kw>=0.5&&reading.kw<=100&&
      Number.isSafeInteger(reading.measuredAtMs)&&reading.measuredAtMs>=edge&&reading.measuredAtMs<=now&&
      reading.measuredAtMs>=state.capEvidence.enabledSinceMs&&
      now+tick>=reading.measuredAtMs+require('./iog-cap').MAX_AGE_MS&&
      now+tick<start+HALF-30000) return 'wallbox-confirmation';
  if (state.qualification?.active) return;
  // A non-aligned start may have been announced by the preceding poll.
  if (last<edge) return 'smart-start';
  if (now-last<2*tick || o.status!=='SMART_CONTROL_IN_PROGRESS') return;
  const r=o.reading;
  // Only extend the short watch if the last response still predates the slot.
  // Allow a full supplier freshness interval plus the next confirmation tick.
  const delayed=Number.isFinite(r?.measuredAtMs)&&r.measuredAtMs<edge;
  if (now-edge>=(delayed?require('./iog-cap').MAX_AGE_MS+2*tick:period)) return;
  if (Number.isFinite(r?.measuredAtMs) && r.measuredAtMs>=edge &&
      r.measuredAtMs>=state.capEvidence.enabledSinceMs && r.measuredAtMs<=now &&
      r.kw>=0.5 && r.kw<=100) return;
  return 'smart-progress';
}
function begin(state,now,period,force,tick=0,pending=null) {
  if (now < state.iogBackoffUntil) return null;
  const due = (state.lastPollMs || 0)+period;
  const extra = !force && now < due;
  const kind = !extra ? 'regular' : now>=state.iogRetryAtMs ?
    state.iogRetryKind : opportunity(state,now,period,tick,pending);
  if (!kind) return null;
  if (kind==='smart-start'||kind==='smart-progress'||kind==='wallbox-confirmation') {
    const half=now-now%HALF;
    state.iogOpportunity={half,at:now,count:state.iogOpportunity?.half===half?state.iogOpportunity.count+1:1};
  }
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
