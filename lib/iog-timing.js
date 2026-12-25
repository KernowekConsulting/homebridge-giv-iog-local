'use strict';

// Leave time for the existing identity, ownership and write/readback checks.
// This shortens charging authority; it never extends the qualified half-hour.
const STOP_LEAD_MS = 30000;
const SOURCE = 'Intelligent Octopus Go Home Battery Protection';
const TIMER = 'iog-charge-deadline';

module.exports = {
  iogChargeTimeAvailable(endAtMs, nowMs = Date.now()) {
    return Number.isFinite(endAtMs) && nowMs < endAtMs - STOP_LEAD_MS;
  },

  requestIogEvidenceReconciliation(aioArrived = false) {
    if (this.iogTimingStopped || !this.applianceControl?.features?.homeBatteryProtectionDuringSmartSlots ||
        this.health?.state !== 'online' || !this.octopusState?.observation) return;
    // Evaluate the original timestamps now, before another supervisor tick or
    // supplier poll can make a fresh Home/Load sample too old to use.
    const result = this.updateIogQualification(Date.now());
    // Only the actual AIO arrival can complete a pending Wallbox comparison.
    // Use this same automation pass, including the existing overnight owner.
    if (aioArrived && this.config?.wallboxBatteryControl === true && !this.octopusState.polling) {
      this.wallboxMonitor?.onHomeLoad?.();
    }
    if (!result.active && this.currentControlOwner('charge')?.source !== SOURCE &&
        !this.autoChargeLabel?.startsWith(SOURCE)) return;
    this.iogEvidenceReconcilePending = true;
    if (this.iogEvidenceReconcileInFlight) return this.iogEvidenceReconcileInFlight;
    const run = async () => {
      while (this.iogEvidenceReconcilePending && !this.iogTimingStopped) {
        this.iogEvidenceReconcilePending = false;
        // Coalesce arrivals while an existing automation pass owns the controls.
        // Re-evaluation in applyApplianceAutomation still enforces every gate.
        try { await this.applianceAutomationInFlight; } catch { /* Retry through normal guards. */ }
        if (!this.iogTimingStopped) await this.applyApplianceAutomation();
      }
    };
    this.iogEvidenceReconcileInFlight = Promise.resolve().then(run).catch(error => {
      this.log.warn('GivHome IOG evidence reconciliation deferred: %s', error.message);
    }).finally(() => {
      this.iogEvidenceReconcileInFlight = null;
      if (this.iogEvidenceReconcilePending && !this.iogTimingStopped) this.requestIogEvidenceReconciliation();
    });
    return this.iogEvidenceReconcileInFlight;
  },

  stopIogTiming() {
    this.iogTimingStopped = true;
    this.iogEvidenceReconcilePending = false;
    const timer = this.applianceCommandTimers.get(TIMER);
    if (timer) clearTimeout(timer);
    this.applianceCommandTimers.delete(TIMER);
    this.controlTimerOwners?.delete(TIMER);
  },

  scheduleIogChargeDeadline() {
    const owner = this.currentControlOwner('charge');
    if (this.iogTimingStopped || ![SOURCE,"Power Up"].includes(owner?.source) || !['active', 'cleanup'].includes(owner.phase) ||
        !Number.isFinite(owner.endAtMs)) return;
    const token = { id: owner.id, attempt: owner.attempt, endAtMs: owner.endAtMs };
    const current = () => {
      const next = this.currentControlOwner('charge');
      return !this.iogTimingStopped && next?.id === token.id && next.attempt === token.attempt &&
        next.endAtMs === token.endAtMs && next.source === owner.source;
    };
    const arm = delay => {
      const previous = this.applianceCommandTimers.get(TIMER);
      if (previous) clearTimeout(previous);
      this.controlTimerOwners ||= new Map();
      this.controlTimerOwners.set(TIMER, owner.id);
      const timer = setTimeout(() => {
        if (this.applianceCommandTimers.get(TIMER) !== timer || !current()) return;
        // Use the normal serialized command path and complete ownership checks.
        // Do not wait for healthy telemetry, a supplier poll, or the next tick.
        const stop = async () => {
          if (!current()) return;
          if (this.iogChargeTimeAvailable(token.endAtMs)) {
            arm(token.endAtMs - STOP_LEAD_MS - Date.now()); return;
          }
          this.log.warn('GivHome IOG deadline cleanup: qualifiedEnd=%s stopLeadMs=%s physicalStop=pending',
            new Date(token.endAtMs).toISOString(), STOP_LEAD_MS);
          await this.cleanupOwnedControl('charge', 'IOG half-hour deadline safety margin', token.id);
        };
        const free=owner.source==='Power Up';
        if(free&&this.powerStopPending){arm(1000);return;}
        if(free)this.powerStopPending=true;
        void this.withManualChargeTransportGate('GivHome IOG deadline cleanup', stop).catch(error => {
          this.log.warn('GivHome IOG deadline cleanup unconfirmed; recovery retained: %s', error.message);
          if (current()) arm(1000);
        }).finally(()=>{if(free)this.powerStopPending=false;});
      }, Math.max(0, Math.min(2147483647, delay)));
      timer.unref?.();
      this.applianceCommandTimers.set(TIMER, timer);
    };
    arm(owner.endAtMs - STOP_LEAD_MS - Date.now());
  }
};
