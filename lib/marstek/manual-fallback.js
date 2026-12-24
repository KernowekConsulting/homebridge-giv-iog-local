'use strict';

const { load, save } = require('./commissioning');
const OUTAGE_MS = 4 * 60 * 60 * 1000;
const RECOVERY_MS = 30000;
const MAX_METER_AGE_MS = 30000;
const RETRY_MS = 60000;
const MAX_ATTEMPTS = 3;

function meterTime(gateway, now) {
  const at = gateway?.meterObservedAtMs ?? gateway?.observedAtMs;
  return !gateway?.unavailable && !gateway?.identityFault &&
    Number.isFinite(gateway?.gridExportW) && Number.isFinite(at) &&
    at <= now && now - at < MAX_METER_AGE_MS ? at : null;
}

class ManualFallback {
  constructor(file, { enabled, handover, onState = () => {} }) {
    Object.assign(this, { file, enabled, handover, onState });
    this.state = load(file) ?? {};
    this.recovery = null;
    this.lastPreflightAt = -Infinity;
  }

  persist(state) {
    save(this.file, state);
    this.state = state;
  }

  resetAfterCommissioning() {
    if (this.state.outageAt !== undefined || this.state.phase) this.persist({});
    this.recovery = null;
    this.lastPreflightAt = -Infinity;
  }

  observeMeter(gateway, now) {
    if (!this.enabled || this.state.phase) return;
    const at = meterTime(gateway, now);
    if (this.state.outageAt > now) this.persist({});
    if (at === null) {
      this.recovery = null;
      if (this.state.outageAt === undefined) this.persist({ outageAt: now });
      return;
    }
    if (this.state.outageAt === undefined) return;
    if (!this.recovery || at < this.recovery.last || at - this.recovery.last >= MAX_METER_AGE_MS) {
      this.recovery = { first: at, last: at, count: 1 };
    } else if (at > this.recovery.last) {
      this.recovery.last = at;
      this.recovery.count++;
    }
    if (this.recovery.count >= 3 && at - this.recovery.first >= RECOVERY_MS) {
      this.persist({});
      this.recovery = null;
    }
  }

  async step({ gateway, venus, nowMs }, valid) {
    if (this.state.phase === 'manual') return true;
    if (this.state.phase === 'pending' && venus.identityQualified && venus.deviceMode === 'Manual') {
      this.persist({ phase: 'manual', at: nowMs });
      this.onState('manual');
      return true;
    }
    const pending = this.state.phase === 'pending';
    if (!this.enabled || gateway?.identityFault || meterTime(gateway, nowMs) !== null ||
        !Number.isFinite(this.state.outageAt) || nowMs - this.state.outageAt < OUTAGE_MS ||
        !venus.identityQualified || venus.deviceMode !== 'Passive' || !valid() ||
        (this.state.attempts ?? 0) >= MAX_ATTEMPTS ||
        nowMs - Math.max(this.lastPreflightAt, this.state.lastAttemptAt ?? -Infinity) < RETRY_MS) return pending;

    this.lastPreflightAt = nowMs;
    try {
      const confirmed = await this.handover(valid, () => {
        this.persist({ ...this.state, phase: 'pending', lastAttemptAt: nowMs,
          attempts: (this.state.attempts ?? 0) + 1 });
        this.onState('pending');
      });
      if (confirmed) {
        this.persist({ phase: 'manual', at: nowMs });
        this.onState('manual');
      }
    } catch (error) {
      this.onState('unconfirmed', error);
    }
    return Boolean(this.state.phase);
  }
}

module.exports = { ManualFallback, OUTAGE_MS, meterTime };
