'use strict';
// A supplier EV measurement can veto Venus Eco discharge. It cannot authorise
// charging, create grace, change an AIO setting or qualify the half hour.
function pendingEv(state, nowMs) {
  const o = state?.observation;
  const r = o?.reading;
  const at = r?.measuredAtMs;
  const fetched = state?.lastSuccessfulPollMs;
  if (o?.status !== 'SMART_CONTROL_IN_PROGRESS' || o.suspended !== false ||
      !Number.isFinite(fetched) || fetched > nowMs ||
      !Number.isFinite(at) || at > nowMs || at < fetched - 150000 ||
      !Number.isFinite(r.kw) || r.kw < 0.5 || r.kw > 100) return false;
  // Retain a stop only through the same dispatch. New observations replace it.
  // Expired supplier evidence is handled by the independent stale-data guard.
  return Array.isArray(o.dispatches) && o.dispatches.some(d => d?.type === 'SMART' &&
    Number.isFinite(d.startMs) && Number.isFinite(d.endMs) &&
    d.startMs <= at && nowMs < d.endMs);
}
function transient(response, body) {
  const codes = ['KT-CT-4339','KT-CT-4340','KT-CT-4360'];
  return response.status === 200 && !response.headers?.has?.('retry-after') &&
    Array.isArray(body?.errors) && body.errors.length > 0 &&
    body.errors.every(e => codes.includes(e?.extensions?.errorCode));
}
module.exports = {pendingEv, transient};
