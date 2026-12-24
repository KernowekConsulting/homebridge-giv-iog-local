'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {GivHomeModbusPlatform} = require('../index');
const {GatewayFeed} = require('../lib/marstek/gateway-feed');
const {needsPoll} = require('../lib/marstek/scheduled-evidence');
const baselineNeedsPoll = process.env.GIVHOME_ECO_BASELINE
  ? require(process.env.GIVHOME_ECO_BASELINE).needsPoll
  : input => needsPoll({...input, ecoFallback: false});
const {SiteCoordinator} = require('../lib/marstek/site-coordinator');
const {ProposalGuard} = require('../lib/marstek/proposal-guard');

const config = {marstekIntegrationEnabled: true, marstekControlEnabled: true};
const eco = {ecoEnabled: true, localApiTimed: true, priorityControlEnabled: true};
const aioSerial = 'CH-FIXTURE';
const gatewaySerial = 'GW-FIXTURE';
const firstMeterAt = Date.parse('2026-12-14T20:34:21.564Z');
const recordedRecoveryAt = Date.parse('2026-12-14T20:36:51.564Z');
const screenshotAt = Date.parse('2026-12-14T20:35:30Z');
const options = {aioReserve: 4, venusReserve: 0, venusOutputW: 2500, higherDischargeLimitConfirmed: true};

function inverter(observedAtMs, socPercent, acDischargeW, householdLoadW, gridExportW) {
  return {observedAtMs, socPercent, acDischargeW, householdLoadW,
    gridExportW: Math.max(0, gridExportW), gridImportW: Math.max(0, -gridExportW),
    solarW: 0, identityVerified: true, singleAio: true, serial: aioSerial};
}

function venus(observedAtMs, socPercent, acDischargeW) {
  return {observedAtMs, socPercent, acDischargeW, deviceMode: 'Passive',
    identityQualified: true, acDirectionQualified: true};
}

function replay(computePoll, respond) {
  let now = firstMeterAt, observedW = 299;
  let evidence = inverter(now, 14, 721, 652, 3);
  let lastAttempt = now, pending;
  const feed = new GatewayFeed({serial: gatewaySerial, aioSerial}, {now: () => now, assumeSingleAio: true, client: {}});
  const coordinator = new SiteCoordinator(options), guard = new ProposalGuard();
  const rows = [];
  for (; now < recordedRecoveryAt + 70000; now += 1000) {
    if (pending && now >= pending.due) {
      // Counterfactual successful extra reads use the incident's observed demand.
      evidence = inverter(pending.at, 14, Math.min(692, 586 - observedW), 586, 0);
      pending = null;
    }
    if (now >= recordedRecoveryAt && now < recordedRecoveryAt + 1000)
      evidence = inverter(recordedRecoveryAt, 14, 692, 586, 50);
    if (!pending && now % 5000 < 1000 && computePoll({config, context: eco, nowMs: now,
      evidence, lastAttemptAtMs: lastAttempt, singleAio: true, aioReserve: 4, ecoFallback: true})) {
      lastAttempt = now;
      if (respond) pending = {at: now, due: now + 5000};
    }
    if ((now - firstMeterAt) % 8000 !== 0) continue;
    let gateway;
    try { gateway = feed.snapshot({aioEvidence: evidence, allowAioSiteFallback: true}); } catch {}
    const sample = {gateway, venus: venus(now, 39, observedW), nowMs: now, context: eco};
    const plan = guard.apply(coordinator.step(sample), sample);
    observedW = Math.trunc(plan.venusW / 50) * 50;
    rows.push({at: now, watts: observedW, source: gateway?.siteMeterSource});
  }
  return rows;
}

test('20:35 flight-log replay retains Eco on fresh direct meter reads and stops when both sources fail', () => {
  const baseline = replay(baselineNeedsPoll, true);
  const repaired = replay(needsPoll, true);
  const bothUnavailable = replay(needsPoll, false);
  const point = rows => rows.find(r => r.at >= screenshotAt);
  assert.equal(point(baseline).watts, 0);
  assert.equal(point(bothUnavailable).watts, 0);
  assert.equal(point(repaired).source, 'aio');
  assert(point(repaired).watts >= 450 && point(repaired).watts <= 536);
  assert(repaired.filter(r => r.at >= screenshotAt && r.at < recordedRecoveryAt).every(r => r.watts > 0));
});

test('the runtime adds a bounded direct poll only for qualified single-AIO Local API Eco', () => {
  let polls = 0;
  const at = screenshotAt;
  const context = {...eco};
  const gateway = {knownCount: 1};
  const runtime = {config, marstek: {gatewayFeed: gateway, venusTransport: 'local-api', isControlReady: () => true},
    sitePreview: {state: {}}, marstekPolicyContext: () => context, pollOnce: () => polls++};
  const refresh = () => GivHomeModbusPlatform.prototype.refreshMarstekScheduledEvidence.call(runtime, at);
  assert(refresh());
  context.siteImportMeter = {source: 'gateway'};
  assert(!refresh());
  delete context.siteImportMeter;
  for (const key of ['exportActive', 'emergencyStop', 'automationHold', 'externalOwner', 'iogActive']) {
    context[key] = true;
    assert(!refresh(), key);
    delete context[key];
  }
  context.iogEnabled = true;
  assert(!refresh());
  delete context.iogEnabled;
  runtime.sitePreview.state.intent = {mode: 'export'};
  assert(!refresh());
  delete runtime.sitePreview.state.intent;
  gateway.identityFault = true;
  assert(!refresh());
  gateway.identityFault = false;
  gateway.knownCount = 2;
  assert(!refresh());
  gateway.knownCount = 1;
  runtime.marstekAioPollStartedAtMs = at - 9000;
  assert(!refresh());
  delete runtime.marstekAioPollStartedAtMs;
  runtime.marstek.venusTransport = 'modbus';
  assert(!refresh());
  assert.equal(polls, 1);
});

test('incident SOC levels recover to the three-point band under sustained measured demand', t => {
  let now = screenshotAt, aSoc = 14, vSoc = 39, output = 0;
  const load = 586, periodMs = 8000;
  const feed = new GatewayFeed({serial: gatewaySerial, aioSerial}, {now: () => now, assumeSingleAio: true, client: {}});
  const coordinator = new SiteCoordinator(options), guard = new ProposalGuard();
  let reached;
  for (let elapsed = 0; elapsed <= 4 * 3600000; elapsed += periodMs, now += periodMs) {
    if (Math.abs((vSoc - 12)/.88 - (aSoc - 4)/.96) <= 3) {
      assert(vSoc > 12 && aSoc > 4); reached = elapsed; break;
    }
    const aioW = Math.max(0, load - output);
    const evidence = inverter(now, Math.floor(aSoc), aioW + 100, load, 0);
    const gateway = feed.snapshot({aioEvidence: evidence, allowAioSiteFallback: true});
    const sample = {gateway, venus: venus(now, Math.floor(vSoc), output), nowMs: now, context: eco};
    const plan = guard.apply(coordinator.step(sample), sample);
    output = Math.trunc(plan.venusW / 50) * 50;
    assert(output >= 0 && output <= load - 50);
    vSoc -= output * periodMs / (5.12 * 36000000);
    aSoc -= (load - output) * periodMs / (13.5 * 36000000);
  }
  assert(reached > 0 && reached <= 4 * 3600000);
  t.diagnostic('Three-point band in ' + Math.ceil(reached / 60000) + ' simulated minutes at 586 W');
});
