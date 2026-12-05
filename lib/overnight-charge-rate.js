'use strict';

const MINUTE = 60000;
const profiles = {
  gentle: { marginMinutes: 20, maxFraction: 0.75 },
  balanced: { marginMinutes: 45, maxFraction: 0.90 },
  strong: { marginMinutes: 75, maxFraction: 1 }
};

function deadlineChargeRate({soc, target, capacityKwh, nowMs, endAtMs, maxW, mode, stepW, catchUp = false, deliveryFraction = 1}) {
  if (![soc, target, capacityKwh, nowMs, endAtMs, maxW, stepW].every(Number.isFinite) ||
      soc < 0 || target > 100 || target <= soc || capacityKwh <= 0 ||
      maxW <= 0 || stepW <= 0 || endAtMs <= nowMs) return null;
  const profile = profiles[mode] || profiles.balanced;
  const minutes = (endAtMs - nowMs) / MINUTE;
  // Leave time to respond to reduced delivery and tapering near full.
  const margin = Math.min(profile.marginMinutes, minutes / 4);
  const gridKwh = capacityKwh * (target - soc) / 100 / 0.90;
  const delivery = Number.isFinite(deliveryFraction) ? Math.max(0.5, Math.min(1, deliveryFraction)) : 1;
  const requiredW = gridKwh * 60000 / (minutes - margin) / delivery;
  const deadlineMinimumW = gridKwh * 60000 / minutes / delivery;
  // The approach limits early charging. A short window can use more of the
  // existing ceiling when its target otherwise cannot be reached.
  const ceiling = catchUp ? maxW : Math.min(maxW, Math.max(maxW * profile.maxFraction, Math.ceil(deadlineMinimumW / stepW) * stepW));
  return {
    powerW: Math.floor(Math.min(ceiling, Math.ceil(requiredW / stepW) * stepW)),
    requiredW, deadlineMinimumW, gridKwh, feasible: deadlineMinimumW <= maxW,
    minutes, marginMinutes: margin
  };
}

function rateSample(previous, {watts, at, nowMs, appliedAt, requestedW}) {
  if (![watts, at, nowMs, appliedAt, requestedW].every(Number.isFinite) ||
      at < appliedAt + MINUTE / 2 || at > nowMs || nowMs - at >= MINUTE / 2 ||
      at <= (previous?.at ?? -Infinity)) return previous;
  const tolerance = Math.max(180, requestedW * 0.2);
  const outcome = watts > requestedW + tolerance ? 'above-requested' :
    watts < requestedW - tolerance ? 'below-requested' : 'within-request';
  return { at, watts, outcome, count: previous?.outcome === outcome ? previous.count + 1 : 1 };
}

module.exports = { deadlineChargeRate, rateSample };
