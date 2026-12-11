'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ShadowService } = require('../lib/marstek/shadow-service');
const { LocalApiControlSession } = require('../lib/marstek/local-api-control-session');

function rig(t, { alwaysFail = false } = {}) {
  let now = 100000, watts = 300, mode = 'Passive', gatewayAvailable = true, held = false;
  let drop = true, qualified = true, plans = 0, attempts = 0;
  const seen = [], writes = [];
  const client = {
    async setTimedPower(power) {
      writes.push(power);
      if (drop || alwaysFail) throw Error('Simulated lost stop reply and unapplied write');
      mode = 'Passive';
      watts = 0;
      return { result: { set_result: true }, sentAtMs: now };
    },
    async getMode() {
      if (drop) throw Error('Simulated Venus timeout');
      return { result: { mode, ongrid_power: watts }, sentAtMs: now };
    },
    close() {}
  };
  const session = new LocalApiControlSession({}, { qualified: true, now: () => now, client,
    currentContext: () => ({ automationHold: held }) });
  session.timed.sleep = async () => {};
  session.command = 300;
  session.timed.active = { power: 300, endAtMs: now + 120000 };
  const shadow = new ShadowService({
    now: () => now, continuityMs: 30000, deadlineMs: 1000,
    readGateway: async () => gatewayAvailable ? { observedAtMs: now, units: [{ socPercent: 100 }] } : { unavailable: true },
    readVenus: async () => ({ observedAtMs: now, acDischargeW: watts, deviceMode: mode,
      identityQualified: qualified, acDirectionQualified: true }),
    onUnavailable: async () => {
      await session.revoke();
      return { venus: { wasActive: true, measuredStopped: session.status === 'stop-measured' } };
    },
    retryVenusStop: (sample, valid, onAttempt) => session.retryUnconfirmedStop(sample, valid, () => { attempts++; onAttempt(); }),
    planProvider: async ({ gateway }) => { assert.equal(gateway.units[0].socPercent, 100); plans++; return { venusW: 0 }; }
  });
  shadow.on('continuity', event => seen.push(event));
  t.after(() => { shadow.stop(); clearInterval(session.timer); });
  return { shadow, session, seen, writes, advance: ms => { now += ms; },
    set: (power, nextMode) => { watts = power; mode = nextMode; },
    restoreLink: () => { drop = false; }, gateway: b => { gatewayAvailable = b; },
    qualify: b => { qualified = b; }, hold: b => { held = b; },
    plans: () => plans, attempts: () => attempts,
    async tick() { await shadow.tick(); await new Promise(setImmediate); await session.tail; await new Promise(setImmediate); }
  };
}
test('Friday replay with a full AIO: lost stop, Manual 1994 W, zero-only retry and two distinct zeros before Eco', async t => {
  const r = rig(t);
  await r.shadow.requestStop('observation-expired');
  assert.equal(r.session.status, 'stop-unconfirmed');
  assert.equal(r.plans(), 0);
  r.set(1994, 'Manual');
  r.restoreLink();
  r.gateway(false);
  r.advance(8000);
  await r.tick();
  assert.equal(r.attempts(), 1, 'the Venus-only retry does not need Gateway or AIO input');
  assert.equal(r.session.status, 'stop-measured');
  assert.equal(r.plans(), 0);
  assert(r.shadow.pendingMeasuredStop);
  r.gateway(true);
  r.advance(8000);
  await r.tick();
  await r.tick();
  assert.equal(r.plans(), 0, 'duplicate reading must not re-arm Eco');
  r.advance(8000);
  await r.tick();
  assert.equal(r.plans(), 1);
  assert(r.writes.length > 1 && r.writes.every(w => w === 0));
  assert(r.seen.some(e => e.phase === 'stop-retry' && e.mode === 'Manual' && e.observedVenusW === 1994));
});

test('three retries exhaust the stop budget without rearming Eco', async t => {
  const r = rig(t, { alwaysFail: true });
  await r.shadow.requestStop('observation-expired');
  r.set(1994, 'Manual');
  r.restoreLink();
  for (let i = 0; i < 5; i++) {
    r.advance(20000);
    await r.tick();
    r.advance(1000);
    await r.tick();
  }
  assert.equal(r.attempts(), 3);
  assert.equal(r.plans(), 0);
  assert.equal(r.seen.filter(e => e.phase === 'stop-retries-exhausted').length, 1);
  assert(r.writes.every(w => w === 0));
});

test('identity qualification and an explicit automation hold both prevent recovery writes', async t => {
  const r = rig(t);
  await r.shadow.requestStop('observation-expired');
  const initialWrites = r.writes.length;
  r.set(1994, 'Manual');
  r.restoreLink();
  r.qualify(false);
  r.advance(1000);
  await r.tick();
  r.qualify(true);
  r.hold(true);
  r.advance(1000);
  await r.tick();
  assert.equal(r.attempts(), 0);
  assert.equal(r.writes.length, initialWrites);
  assert.equal(r.plans(), 0);
});

test('a return to Manual between two zero readings restarts verification', async t => {
  const r = rig(t);
  await r.shadow.requestStop('observation-expired');
  r.restoreLink();
  r.set(1994, 'Manual');
  r.advance(1000);
  await r.tick();
  r.advance(1000);
  await r.tick();
  r.set(1994, 'Manual');
  r.advance(20000);
  await r.tick();
  assert.equal(r.attempts(), 2);
  assert.equal(r.plans(), 0);
  r.advance(1000);
  await r.tick();
  assert.equal(r.plans(), 0);
  r.advance(1000);
  await r.tick();
  assert.equal(r.plans(), 1);
});

test('an interrupted stop checkpoint is reconciled before a restart can plan output', async t => {
  const r = rig(t);
  r.shadow.requireMeasuredStop(100000);
  r.session.status = 'restart-reconciliation';
  r.session.uncertain = true;
  r.restoreLink();
  r.set(1994, 'Manual');
  r.advance(1000);
  await r.tick();
  assert.deepEqual(r.writes, [0]);
  assert.equal(r.plans(), 0);
  r.advance(1000);
  await r.tick();
  assert.equal(r.plans(), 0);
  r.advance(1000);
  await r.tick();
  assert.equal(r.plans(), 1);
});
