'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ManualFallback, OUTAGE_MS } = require('../lib/marstek/manual-fallback');
const { LocalApiClient } = require('../lib/marstek/local-api-client');
const { LocalApiControlSession } = require('../lib/marstek/local-api-control-session');
const { ShadowService } = require('../lib/marstek/shadow-service');

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venus-manual-fallback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'handover.json');
  let now = 100000, attempts = 0;
  const make = () => new ManualFallback(file, { enabled: true, handover: async (valid, mark) => {
    assert(valid());
    mark();
    attempts++;
    return true;
  }, ...options });
  let fallback = make();
  const venus = { identityQualified: true, deviceMode: 'Passive', acDischargeW: 0 };
  const unavailable = { unavailable: true };
  const sample = (gateway = unavailable) => ({ gateway, venus, nowMs: now });
  return {
    venus, sample, attempts: () => attempts,
    restart: () => { fallback = make(); },
    reset: () => fallback.resetAfterCommissioning(),
    tick(delta, reading = unavailable, valid = () => true) {
      now += delta;
      const gateway = reading === 'fresh' ? { observedAtMs: now, gridExportW: -200 } : reading;
      fallback.observeMeter(gateway, now);
      return fallback.step(sample(gateway), valid);
    }
  };
}

test('a blip does not reset the four-hour outage and a successful handoff survives restart', async t => {
  const f = fixture(t);
  await f.tick(0);
  assert.equal(await f.tick(OUTAGE_MS - 1000), false);
  assert.equal(await f.tick(1000, 'fresh'), false);
  assert.equal(f.attempts(), 0);
  f.restart();
  assert.equal(await f.tick(8000), true);
  assert.equal(f.attempts(), 1);
  f.restart();
  f.venus.deviceMode = 'Auto'; // The app can take over with no GivHome write.
  assert.equal(await f.tick(8000, 'fresh'), true);
  assert.equal(f.attempts(), 1);
  f.reset();
  assert.equal(await f.tick(8000, 'fresh'), false);
});

test('sustained meter recovery clears the timer, duplicate readings do not', async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.tick(1000, 'fresh');
  await f.tick(15000, 'fresh');
  await f.tick(15000, 'fresh');
  assert.equal(await f.tick(OUTAGE_MS - 1), false);
  assert.equal(await f.tick(OUTAGE_MS - 1), false);
  assert.equal(await f.tick(1), true);

  f.reset();
  await f.tick(0);
  await f.tick(1000, 'fresh');
  const duplicate = { observedAtMs: f.sample().nowMs, gridExportW: 0 };
  await f.tick(15000, duplicate);
  await f.tick(15000, duplicate);
  assert.equal(await f.tick(OUTAGE_MS), true);
});

test('disabled, wrong identity, revoked or externally selected modes cannot start a handover', async t => {
  const disabled = fixture(t, { enabled: false });
  await disabled.tick(0);
  assert.equal(await disabled.tick(OUTAGE_MS), false);
  const f = fixture(t);
  await f.tick(0);
  f.venus.identityQualified = false;
  assert.equal(await f.tick(OUTAGE_MS), false);
  f.venus.identityQualified = true;
  assert.equal(await f.tick(1000, { unavailable: true, identityFault: true }), false);
  assert.equal(await f.tick(1000, undefined, () => false), false);
  f.venus.deviceMode = 'Manual';
  assert.equal(await f.tick(1000), false);
  assert.equal(f.attempts(), 0);
});

test('lost confirmation parks the controller and later Manual readback survives restart', async t => {
  let writes = 0;
  const f = fixture(t, { handover: async (_valid, mark) => {
    mark();
    writes++;
    throw Error('response lost');
  } });
  await f.tick(0);
  assert.equal(await f.tick(OUTAGE_MS), true);
  assert.equal(await f.tick(2000), true);
  f.restart();
  f.venus.deviceMode = 'Manual';
  assert.equal(await f.tick(2000, 'fresh'), true);
  assert.equal(writes, 1);
});

test('Manual API request can touch only the explicitly reserved disabled slot', async () => {
  let wire;
  const valid = () => true;
  await LocalApiClient.prototype.setManualFallback.call({ request(method, params, options) {
    wire = { method, params, options };
  } }, { valid });
  assert.deepEqual(wire, {
    method: 'ES.SetMode',
    params: { id: 0, config: { mode: 'Manual', manual_cfg: {
      time_num: 9, start_time: '00:00', end_time: '00:01', week_set: 127, power: 0, enable: 0
    } } },
    options: { valid }
  });
});

test('session requires two measured zero readings before Manual and confirms mode after a lost ACK', async t => {
  const calls = [];
  let mode = 'Passive', watts = 250;
  const client = {
    async getMode() { calls.push('read'); return { result: { mode, ongrid_power: watts } }; },
    async setManualFallback() { calls.push('manual'); mode = 'Manual'; watts = 265; throw Error('ACK lost'); },
    close() {}
  };
  const session = new LocalApiControlSession({}, { client, qualified: true });
  t.after(() => session.close());
  assert.equal(await session.handoverToManual(() => true, () => calls.push('journal')), false);
  assert.deepEqual(calls, ['read']);
  calls.length = 0;
  watts = 0;
  assert.equal(await session.handoverToManual(() => true, () => calls.push('journal')), true);
  assert.deepEqual(calls, ['read', 'read', 'journal', 'manual', 'read']);
});

test('ShadowService reaches the handover despite missing Gateway groups and does not dispatch after return', async t => {
  const f = fixture(t);
  await f.tick(0);
  let now = f.sample().nowMs + OUTAGE_MS, gateway = { unavailable: true }, plans = 0;
  const service = new ShadowService({
    now: () => now, continuityMs: 30000,
    readGateway: async () => gateway, readVenus: async () => f.venus,
    planProvider: async () => { plans++; return { venusW: 500 }; },
    manualFallback: { observeMeter() {}, step: () => f.tick(OUTAGE_MS) }
  });
  t.after(() => service.stop());
  await service.tick();
  assert.equal(service.lastResult.request.reason, 'venus-manual-fallback');
  assert.equal(f.attempts(), 1);
  gateway = { observedAtMs: ++now, gridExportW: 0 };
  await service.tick();
  assert.equal(plans, 0);
});

test('failed Manual requests are rate-limited and stop after three writes', async t => {
  let writes = 0;
  const f = fixture(t, { handover: async (_valid, mark) => {
    mark();
    writes++;
    return false;
  } });
  await f.tick(0);
  await f.tick(OUTAGE_MS);
  await f.tick(59000);
  assert.equal(writes, 1);
  await f.tick(1000);
  await f.tick(60000);
  f.restart();
  await f.tick(24 * 60 * 60 * 1000);
  assert.equal(writes, 3);
});

test('an owned timed discharge is stopped and measured before selecting Manual', async t => {
  let watts = 500, deviceMode = 'Passive';
  const calls = [];
  const client = {
    async setTimedPower(w) { calls.push(['power', w]); watts = w; return { result: { set_result: true } }; },
    async getMode() { calls.push(['read', watts]); return { result: { mode: deviceMode, ongrid_power: watts } }; },
    async setManualFallback() { calls.push(['mode', 'Manual']); deviceMode = 'Manual'; watts = 265; },
    close() {}
  };
  const session = new LocalApiControlSession({}, { client, qualified: true });
  t.after(() => session.close());
  session.command = 500;
  session.activeAttempt = true;
  assert.equal(await session.handoverToManual(() => true, () => calls.push(['journal'])), true);
  assert.deepEqual(calls, [['power', 0], ['read', 0], ['read', 0], ['read', 0],
    ['journal'], ['mode', 'Manual'], ['read', 265]]);
  await session.close();
  assert.deepEqual(calls.at(-1), ['read', 265]);
});
