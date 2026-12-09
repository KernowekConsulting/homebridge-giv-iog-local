'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {observeCap, MAX_AGE_MS} = require('../lib/iog-cap');
const {evaluate, HALF} = require('../lib/iog-qualification');
const {decode} = require('../lib/iog-api');
const start = Date.parse('2026-12-09T14:00:00Z');
const now = start + 600000;
const cap = {mode: 'ENABLED', checkedAtMs: now, enabledSinceMs: start};
const sample = changes => ({
  nowMs: now, enabled: true, cap,
  dispatches: [{startMs: start, endMs: start + 2 * HALF, type: 'SMART'}],
  reading: {kw: 6.2, measuredAtMs: now - 10000},
  ct: {includesEv: true, measuredAtMs: now, loadW: 6500}, ...changes
});

for (const mode of ['DISABLED', 'NOT_APPLICABLE', 'UNKNOWN', null, true, 'enabled']) {
  test(`cap ${mode} cannot grant new qualification despite actual charging`, () => {
    assert.equal(evaluate(sample({cap: observeCap(null, mode, now)})).active, false);
  });
}
test('enabled cap alone never establishes EV charging or cheap-rate eligibility', () => {
  for (const extra of [{reading: null}, {ct: null}, {dispatches: []}, {reading: {kw: 0, measuredAtMs: now}}]) {
    assert.equal(evaluate(sample(extra)).active, false);
  }
  assert.equal(evaluate(sample()).active, true);
});
test('missing, stale, future and malformed cap evidence refuses new qualification', () => {
  for (const value of [null, {...cap, checkedAtMs: now - MAX_AGE_MS - 1}, {...cap, checkedAtMs: now + 1}, {...cap, enabledSinceMs: NaN}, {...cap, enabledSinceMs: now + 1}]) {
    assert.equal(evaluate(sample({cap: value})).active, false);
  }
});
test('initial confirmation waits for a newer power sample', () => {
  const first = observeCap(null, 'ENABLED', now);
  assert.equal(evaluate(sample({cap: first})).reason, 'awaiting-ev-power-after-cap-confirmation');
  assert.equal(evaluate(sample({cap: first, reading: {kw: 6.2, measuredAtMs: now}})).active, true);
});
test('continuous timely enabled readings preserve the confirmation epoch', () => {
  const next = observeCap(cap, 'ENABLED', now + 120000);
  assert.equal(next.enabledSinceMs, start);
  assert.equal(evaluate(sample({cap: next, nowMs: now + 120000,
    reading: {kw: 6.2, measuredAtMs: now + 100000}, ct: {includesEv: true, measuredAtMs: now + 120000, loadW: 6500}})).active, true);
});
test('disable then re-enable cannot reuse pre-enable positive EV telemetry', () => {
  const off = observeCap(cap, 'DISABLED', now + 1000);
  const on = observeCap(off, 'ENABLED', now + 2000);
  assert.equal(evaluate(sample({cap: on, nowMs: now + 2000})).active, false);
  assert.equal(evaluate(sample({cap: on, nowMs: now + 2000, reading: {kw: 6.2, measuredAtMs: now + 2000}})).active, true);
});
test('stale gaps and failed-poll recovery require a new confirmation epoch', () => {
  for (const previous of [cap, null]) {
    const next = observeCap(previous, 'ENABLED', now + MAX_AGE_MS + 1);
    assert.equal(next.enabledSinceMs, now + MAX_AGE_MS + 1);
  }
});
test('cap off or unavailable preserves only a previously qualified half-hour', () => {
  const previous = JSON.parse(JSON.stringify(evaluate(sample()).record));
  for (const value of [null, observeCap(cap, 'DISABLED', now + 1000)]) {
    const result = evaluate(sample({previous, cap: value, nowMs: now + 1000}));
    assert.equal(result.active, true);
    assert.equal(result.grace, true);
    assert.equal(result.endMs, start + HALF);
    assert.equal(evaluate(sample({previous: result.record, cap: value, nowMs: start + HALF})).active, false);
  }
});
test('cap change cannot extend a shorter grace period or override emergency stop', () => {
  const previous = evaluate(sample()).record;
  const result = evaluate(sample({previous, cap: null, graceMinutes: 1}));
  assert.equal(result.endMs, now + 60000);
  assert.equal(evaluate(sample({previous: result.record, cap: null, nowMs: now + 60000, graceMinutes: 1})).active, false);
  assert.equal(evaluate(sample({previous, cap: null, blocked: true})).record, null);
});
test('beta.8 and incomplete beta.9 persisted records cannot bypass cap evidence', () => {
  const previous = evaluate(sample()).record;
  for (const invalid of [{...previous, version: 1}, {...previous, cap: null}, {...previous, qualifiedAtMs: now + 1}]) {
    assert.equal(evaluate(sample({previous: invalid, cap: null})).active, false);
  }
});
test('both device types decode whitelisted cap modes; missing is unknown, never enabled', () => {
  for (const kind of ['SmartFlexVehicle', 'SmartFlexChargePoint']) {
    for (const mode of ['ENABLED', 'DISABLED', 'NOT_APPLICABLE', null, 'private-supplier-text']) {
      const data = {devices: [{id: 'fixture', __typename: kind, preferences: {isChargingDurationCapped: mode}, status: {isSuspended: false}}], flexPlannedDispatches: []};
      assert.equal(decode(data, 'fixture').capMode, ['ENABLED', 'DISABLED', 'NOT_APPLICABLE'].includes(mode) ? mode : 'UNKNOWN');
      delete data.devices[0].preferences;
      assert.equal(decode(data, 'fixture').capMode, 'UNKNOWN');
    }
  }
});
test('runtime poll failure invalidates cap evidence and successful recovery reads only', async tst => {
  const {GivHomeModbusPlatform: P} = require('../index');
  let clock = now;
  tst.mock.method(Date, 'now', () => clock);
  const queries = [];
  let fails = false;
  tst.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    queries.push(body.query);
    if (fails) throw Error('offline');
    return {ok: true, status: 200, json: async () => ({data: {devices: [{id: 'fixture', __typename: 'SmartFlexChargePoint', preferences: {isChargingDurationCapped: 'ENABLED'}, status: {isSuspended: false, currentState: 'SMART_CONTROL_IN_PROGRESS', activePower: {value: '6.2', timestamp: new Date(clock - 10000).toISOString()}}}], flexPlannedDispatches: [{start: new Date(start).toISOString(), end: new Date(start + 2 * HALF).toISOString(), type: 'SMART'}]}})};
  });
  const p = Object.create(P.prototype);
  Object.assign(p, {config: {iogDeviceId: 'fixture'}, log: {warn() {}}, applianceControl: {features: {octopusSmartWindows: true}, octopusApiKey: 'fixture-key', octopusAccountNumber: 'fixture-account', octopusPollSeconds: 120}, octopusState: {lastPollMs: 0, capEvidence: cap}, getOctopusToken: async () => 'fixture-token'});
  await p.pollOctopusDispatches(true);
  assert.equal(p.octopusState.capEvidence.enabledSinceMs, start);
  fails = true; clock += 120000;
  await assert.rejects(p.pollOctopusDispatches(true));
  assert.equal(p.octopusState.capEvidence, null);
  fails = false; clock += 120000;
  await p.pollOctopusDispatches(true);
  assert.equal(p.octopusState.capEvidence.enabledSinceMs, clock);
  for (const q of queries) {
    assert.ok(q.includes('isChargingDurationCapped'));
    assert.ok(!q.includes('mutation'));
  }
});
