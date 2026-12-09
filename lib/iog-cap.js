'use strict';

const MAX_AGE_MS = 150000;
const MODES = ['ENABLED', 'DISABLED', 'NOT_APPLICABLE'];
const fresh = (at, now) => Number.isFinite(at) && at <= now && now - at <= MAX_AGE_MS;

// checkedAtMs is our response-receipt time, not a timestamp supplied by Kraken.
// A cap preference is risk evidence, never an authoritative billing-rate flag.
function observeCap(previous, rawMode, checkedAtMs) {
  const mode = MODES.includes(rawMode) ? rawMode : 'UNKNOWN';
  const continuous = mode === 'ENABLED' && previous?.mode === 'ENABLED'
    && fresh(previous.checkedAtMs, checkedAtMs)
    && Number.isFinite(previous.enabledSinceMs) && previous.enabledSinceMs <= previous.checkedAtMs;
  return {
    mode,
    checkedAtMs,
    enabledSinceMs: mode === 'ENABLED' ? (continuous ? previous.enabledSinceMs : checkedAtMs) : null
  };
}

function capAllowsNewQualification(cap, nowMs, measuredAtMs) {
  if (!cap || !fresh(cap.checkedAtMs, nowMs)) return {allowed: false, reason: 'charge-cap-unavailable-or-stale'};
  if (cap.mode !== 'ENABLED') return {allowed: false, reason: cap.mode === 'DISABLED' ? 'charge-cap-disabled-allowance-unverified' : 'charge-cap-unavailable-or-unsupported'};
  // Do not reuse a delayed positive measurement from before initial confirmation,
  // re-enabling the cap, or recovery after a failed/stale observation.
  if (!Number.isFinite(cap.enabledSinceMs) || cap.enabledSinceMs > cap.checkedAtMs
      || !Number.isFinite(measuredAtMs) || measuredAtMs < cap.enabledSinceMs) {
    return {allowed: false, reason: 'awaiting-ev-power-after-cap-confirmation'};
  }
  return {allowed: true};
}

module.exports = {observeCap, capAllowsNewQualification, MAX_AGE_MS};
