'use strict';

const MAX_PAIR_AGE_MS = 12000; // Existing Local API single-meter Eco limit.
const MAX_PAIR_GAP_MS = 20000; // Two opportunities at the direct-read fallback cadence.
const MAX_SAMPLE_SKEW_MS = 8000; // One Venus observation interval.
const EXPORT_DEADBAND_W = 50;

function isDirectSiteMeter(gateway) {
  return gateway?.siteMeterSource === 'aio' && gateway.aioPowerSource === 'aio-verified-poll' &&
    gateway.onlineCount === 1 && gateway.batteryEvidenceSource === 'aio';
}

function observeFallback(previous, gateway, venus, nowMs, allocation) {
  if (!allocation || !isDirectSiteMeter(gateway) || gateway.identityFault ||
      venus.identityQualified !== true || venus.acDirectionQualified !== true || venus.deviceMode !== 'Passive')
    return {pair: null};

  const meterAt = gateway.meterObservedAtMs, venusAt = venus.observedAtMs;
  const times = [meterAt, venusAt];
  if (meterAt !== gateway.unitsObservedAtMs ||
      !times.every(t => Number.isFinite(t) && t <= nowMs && nowMs - t < MAX_PAIR_AGE_MS) ||
      Math.abs(meterAt - venusAt) > MAX_SAMPLE_SKEW_MS) return {pair: null};

  // An export observation can shed measured spill and cannot qualify an increase.
  if (gateway.gridExportW > EXPORT_DEADBAND_W) {
    return {pair: null, spillLimitW: Math.max(0, venus.acDischargeW - gateway.gridExportW - allocation.importMarginW)};
  }
  const demandW = gateway.householdLoadW - gateway.solarW;
  if (!allocation.catchingUp || !Number.isFinite(demandW) || demandW <= 0 ||
      gateway.aioDischargeW <= 0 || venus.acDischargeW < 0) return {pair: null};

  if (previous && (meterAt < previous.meterAt || venusAt < previous.venusAt)) return {pair: null};
  if (previous && (meterAt === previous.meterAt || venusAt === previous.venusAt)) return {pair: previous};

  const pair = {meterAt, venusAt};
  const paired = previous && meterAt - previous.meterAt <= MAX_PAIR_GAP_MS &&
    venusAt - previous.venusAt <= MAX_PAIR_GAP_MS;
  return {pair, increaseUntilMs: paired ? Math.min(...times) + MAX_PAIR_AGE_MS : undefined};
}

module.exports = {isDirectSiteMeter, observeFallback};
