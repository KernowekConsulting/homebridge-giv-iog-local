'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const numeric = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const hardware = p => p && typeof p.hardware === 'string' && p.hardware.length > 0 && p.paired === true
  && numeric(p.hours) && p.hours >= 72 && p.noGrowingRetainedHeap === true && p.controlsResponsive === true
  && numeric(p.addedHeapMiB) && p.addedHeapMiB <= 8 && numeric(p.addedRssMiB) && p.addedRssMiB <= 16
  && numeric(p.addedOneCoreCpuPercent) && p.addedOneCoreCpuPercent < 1
  && numeric(p.addedLoopP95Ms) && p.addedLoopP95Ms < 5 && numeric(p.addedLoopP99Ms) && p.addedLoopP99Ms < 10;

function publicationDecision({ record, pkg, runtimeSha256, schema, foundation }, allowBeta = false) {
  const matches = record?.version === pkg?.version && record?.runtimeSha256 === runtimeSha256
    && record?.networkIsolationPassed === true && record?.faultAndRetentionPassed === true
    && typeof record?.evidence === 'string' && record.evidence.trim().length > 0;
  if (!matches) return { allowed: false, hardwareQualified: false };
  if (record.status === 'passed' && hardware(record.minimumPi) && hardware(record.busierPi)) {
    return { allowed: true, hardwareQualified: true };
  }
  const approval = record.betaPublication;
  // This explicit owner approval applies only to this default-on foundation beta, never a stable/automatic release.
  const optionalFoundation = schema?.schema?.properties?.enableSolarObservation?.default === true
    && schema?.schema?.properties?.enableEmergencyStopTile?.default === true
    && foundation?.automaticControl === false && foundation?.qualified === false;
  const approvedBeta = allowBeta && record.status === 'pending' && pkg.version === '4.0.3-beta.10'
    && approval?.version === pkg.version && approval?.authorizedBy === 'project owner'
    && approval?.authorizedOn === '2026-10-21'
    && approval?.observationDefaultEnabled === true && approval?.emergencyStopDefaultEnabled === true && approval?.channel === 'beta'
    && approval?.optIn === true && approval?.piSoakRequiredBeforeBetaPublication === false && optionalFoundation;
  const readiness = record.stableReadiness;
  const fieldObservedStable = !allowBeta && record.status === 'field-observed' && pkg.version === '4.1.1'
    && readiness?.version === pkg.version && readiness?.reviewedBy === 'project owner'
    && readiness?.reviewedOn === '2026-10-21' && readiness?.channel === 'stable'
    && readiness?.fieldInstallationOperational === true && readiness?.resourceBudgetsClaimed === false
    && readiness?.automaticSolarPlanningEnabled === false && optionalFoundation;
  // Version-scoped, explicitly authorised control patches. Neither claims field
  // validation; future versions still require their own reviewed release record.
  const simulation = record.simulationValidation;
  const patch413 = pkg.version === '4.1.3';
  const simulatedStable = !allowBeta && record.status === 'simulation-validated' && ['4.1.2', '4.1.3'].includes(pkg.version)
    && readiness?.version === pkg.version && readiness?.authorisedBy === 'project owner'
    && readiness?.authorisedOn === (patch413 ? '2026-11-08' : '2026-11-04') && readiness?.condition === 'simulation-passes' && readiness?.channel === 'stable'
    && readiness?.scope === (patch413 ? 'ce-ac-upgrade-regression' : 'ac-coupled-confirmations') && readiness?.resourceBudgetsClaimed === false
    && readiness?.automaticSolarPlanningEnabled === false && readiness?.physicalControlValidationClaimed === false
    && simulation?.sourcePassed === true && simulation?.packedPassed === true
    && simulation?.nativeHapPassed === true && simulation?.networkIsolationPassed === true
    && simulation?.bothAcModelsPassed === true && optionalFoundation;
  const marstekBeta = allowBeta && record.status === 'simulation-validated' && ['4.2.0-beta.1','4.2.0-beta.2','4.2.0-beta.7'].includes(pkg.version)
    && pkg.publishConfig?.tag === 'beta' && approval?.version === pkg.version
    && approval?.authorizedBy === 'project owner'
    && (pkg.version === '4.2.0-beta.1' ? approval?.authorizedOn === '2026-11-09' && approval?.scope === 'marstek-commissioning' : pkg.version === '4.2.0-beta.2' ? approval?.authorizedOn === '2026-11-14' && approval?.scope === 'marstek-local-api-reliability' : approval?.authorizedOn === '2026-11-15' && approval?.scope === 'ce-control-compatibility')
    && approval?.channel === 'beta'
    && approval?.condition === 'all-checks-pass' && approval?.physicalValidationClaimed === false
    && approval?.resourceBudgetsClaimed === false && approval?.commissioningRequired === true
    && schema?.schema?.properties?.marstekIntegrationEnabled?.default === false
    && simulation?.sourcePassed === true && simulation?.packedPassed === true
    && simulation?.nativeHapPassed === true && simulation?.networkIsolationPassed === true
    && simulation?.bothAcModelsPassed === true && optionalFoundation;
  const marstekStable = !allowBeta && record.status === 'release-validated' && ['4.2.0', '4.2.1', '4.2.2', '4.2.3'].includes(pkg.version)
    && pkg.publishConfig?.tag === 'latest' && readiness?.version === pkg.version
    && readiness?.authorisedBy === 'project owner' && readiness?.authorisedOn === (pkg.version === '4.2.3' ? '2026-11-29' : pkg.version === '4.2.2' ? '2026-11-19' : pkg.version === '4.2.1' ? '2026-11-18' : '2026-11-17')
    && readiness?.channel === 'stable' && readiness?.resourceBudgetsClaimed === false
    && readiness?.commissioningRequired === true
    && schema?.schema?.properties?.marstekIntegrationEnabled?.default === false && optionalFoundation;
  const observedExportBeta = allowBeta && ['4.2.4-beta.1','4.2.4-beta.2','4.2.4-beta.3','4.2.4-beta.4','4.2.4-beta.5','4.2.4-beta.6','4.2.4-beta.7','4.2.4-beta.8','4.2.4-beta.9'].includes(pkg.version)
    && pkg.publishConfig?.tag === 'beta' && record.status === 'simulation-validated'
    && approval?.version === pkg.version && approval?.scope === (['4.2.4-beta.5','4.2.4-beta.6','4.2.4-beta.7','4.2.4-beta.8','4.2.4-beta.9'].includes(pkg.version) ? 'iog-ev-evidence-and-qualified-grace' : pkg.version === '4.2.4-beta.4' ? 'iog-withdrawal-grace-gates' : pkg.version === '4.2.4-beta.3' ? 'battery-care-deadline' : pkg.version === '4.2.4-beta.2' ? 'venus-recovery-and-spill' : 'observed-export-support')
    && approval?.authorizedBy === 'project owner' && approval?.channel === 'beta'
    && approval?.physicalValidationClaimed === false && approval?.commissioningRequired === true
    && schema?.schema?.properties?.marstekIntegrationEnabled?.default === false
    && (!['4.2.4-beta.5','4.2.4-beta.6','4.2.4-beta.7','4.2.4-beta.8','4.2.4-beta.9'].includes(pkg.version) || schema?.schema?.properties?.enableIogEvidenceMvp?.default === false);
  const iogStable = !allowBeta && ['4.2.4', '4.2.5'].includes(pkg.version) && pkg.publishConfig?.tag === 'latest'
    && record.status === 'release-validated' && readiness?.version === pkg.version
    && readiness?.authorisedBy === 'project owner' && readiness?.authorisedOn === '2026-12-09'
    && readiness?.channel === 'stable' && readiness?.scope === (pkg.version === '4.2.5' ? 'iog-activation-and-deadline-safety' : 'iog-safety-and-solar-local-learning')
    && readiness?.physicalControlValidationClaimed === false && readiness?.resourceBudgetsClaimed === false
    && readiness?.commissioningRequired === true
    && simulation?.sourcePassed === true && simulation?.packedPassed === true
    && simulation?.nativeHapPassed === true && simulation?.networkIsolationPassed === true
    && (pkg.version !== '4.2.5' || simulation?.iogTimingCases >= 14)
    && simulation?.iogJourneyCases === 44 && simulation?.node22Passed === true && simulation?.node24Passed === true
    && schema?.schema?.properties?.enableIogEvidenceMvp?.default === false
    && schema?.schema?.properties?.marstekIntegrationEnabled?.default === false && optionalFoundation;
  const venusRecoveryStable = !allowBeta && ['4.2.6', '4.2.7', '4.2.8', '4.2.9','4.2.10','4.2.11','4.2.12','4.2.13','4.2.14'].includes(pkg.version)
    && pkg.publishConfig?.tag === 'latest' && record.status === 'release-validated'
    && readiness?.version === pkg.version && readiness?.authorisedBy === 'project owner'
    && readiness?.authorisedOn === (pkg.version === '4.2.14' ? '2026-12-25' : ['4.2.8','4.2.9','4.2.10','4.2.11','4.2.12','4.2.13'].includes(pkg.version) ? '2026-12-24' : pkg.version === '4.2.7' ? '2026-12-13' : '2026-12-12') && readiness?.channel === 'stable'
    && readiness?.scope === (pkg.version === '4.2.14' ? 'power-up-session-recovery' : ['4.2.9','4.2.10','4.2.11','4.2.12','4.2.13'].includes(pkg.version) ? 'optional-wallbox-bmw-power-up-control' : pkg.version === '4.2.8' ? 'optional-wallbox-bmw-iog-observation' : pkg.version === '4.2.7' ? 'venus-scheduled-charge-meter-continuity' : 'venus-control-recovery') && readiness?.physicalControlValidationClaimed === false
    && readiness?.commissioningRequired === true && readiness?.resourceBudgetsClaimed === false
    && simulation?.sourcePassed === true && simulation?.packedPassed === true
    && simulation?.nativeHapPassed === true && simulation?.node22Passed === true && simulation?.node24Passed === true
    && schema?.schema?.properties?.enableIogEvidenceMvp?.default === false
    && schema?.schema?.properties?.marstekIntegrationEnabled?.default === false && optionalFoundation;
  const holidayBeta = allowBeta && pkg.version==='4.3.0-beta.1' && pkg.publishConfig?.tag==='beta'
    && record.status==='simulation-validated' && approval?.version===pkg.version
    && approval.authorizedBy==='project owner' && approval.authorizedOn==='2026-12-28'
    && approval.channel==='beta' && approval.scope==='optimiser' && schema?.schema?.properties?.optimiserMode?.default==='off' && approval.commissioningRequired===true
    && approval.physicalValidationClaimed===false && approval.resourceBudgetsClaimed===false
    && ['sourcePassed','packedPassed','node22Passed','node24Passed','nativeHapPassed'].every(k=>simulation?.[k]===true)
    && ['holidayEnabled','holidayVenusEnabled','powerUpOptimise','powerUpAxle','powerUpStandalone',
        'marstekIntegrationEnabled','eveningAgileProfitGuard','wallboxBatteryControl','enableIogEvidenceMvp'].every(k=>schema?.schema?.properties?.[k]?.default===false)
    && optionalFoundation;
  return { allowed: Boolean(holidayBeta || venusRecoveryStable || iogStable || observedExportBeta || marstekStable || approvedBeta || fieldObservedStable || simulatedStable || marstekBeta), hardwareQualified: false };
}

function main() {
  const root = path.resolve(__dirname, '..');
  const files = ['index.js', 'config.schema.json', 'package.json',
    ...fs.readdirSync(path.join(root, 'lib')).filter(n => n.endsWith('.js')).map(n => `lib/${n}`),
    ...fs.readdirSync(path.join(root, 'homebridge-ui/public')).filter(n => /\.(?:html|js)$/.test(n)).map(n => `homebridge-ui/public/${n}`)].sort();
  if(['4.3.0-beta.1','4.2.10','4.2.11','4.2.12','4.2.13','4.2.14','4.2.9','4.2.8','4.2.7','4.2.6','4.2.5','4.2.4','4.2.4-beta.1','4.2.4-beta.2','4.2.4-beta.3','4.2.4-beta.4','4.2.4-beta.5','4.2.4-beta.6','4.2.4-beta.7','4.2.4-beta.8','4.2.4-beta.9','4.2.3','4.2.3-beta.8','4.2.2','4.2.1','4.2.0','4.2.0-beta.1','4.2.0-beta.2','4.2.0-beta.7'].includes(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version)){const walk=dir=>fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(dir+'/'+e.name):/\.(js|html)$/.test(e.name)?[dir+'/'+e.name]:[]);files.splice(0,files.length,...new Set(['index.js','config.schema.json','package.json','tools/verify-observation-qualification.js',...walk('lib'),...walk('homebridge-ui')]));files.sort();}
  const digest = crypto.createHash('sha256');
  for (const file of files) { digest.update(file + '\0'); digest.update(fs.readFileSync(path.join(root, file))); }
  const runtimeSha256 = digest.digest('hex');
  if (process.argv.includes('--runtime-hash')) { console.log(runtimeSha256); return; }
  const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const pkg = read('package.json');
  const decision = publicationDecision({ record: read('docs/maintainer/OBSERVATION_QUALIFICATION.json'), pkg,
    schema: read('config.schema.json'), foundation: require('../lib/solar-observation').emptyModel({}), runtimeSha256 },
  process.argv.includes('--beta-publication'));
  if (!decision.allowed) {
    console.error('BLOCKED: matching hardware qualification or a version-scoped release validation record is required.');
    console.error(`Runtime SHA-256: ${runtimeSha256}`); process.exitCode = 1; return;
  }
  console.log(pkg.version==='4.3.0-beta.1' ? 'PASS Optimiser beta only. Hardware qualification is outstanding.' : decision.hardwareQualified ? 'PASS matched 72-hour Pi qualification record.'
    : ['4.2.4-beta.1','4.2.4-beta.2','4.2.4-beta.3','4.2.4-beta.4','4.2.4-beta.5','4.2.4-beta.6','4.2.4-beta.7','4.2.4-beta.8','4.2.4-beta.9'].includes(pkg.version) ? 'PASS version-scoped beta validation record; physical validation is not claimed.'
    : ['4.1.2', '4.1.3'].includes(pkg.version)
      ? `PASS simulation-validated ${pkg.version} control patch; physical validation and formal resource budgets are not claimed.`
      : ['4.2.0', '4.2.1', '4.2.2', '4.2.3', '4.2.4', '4.2.5', '4.2.6', '4.2.7', '4.2.8', '4.2.9','4.2.10','4.2.11','4.2.12','4.2.13','4.2.14'].includes(pkg.version) ? `PASS owner-authorised ${pkg.version} stable release record; formal paired resource budgets are not claimed.`
      : pkg.version === '4.1.1'
      ? 'PASS field-observed 4.1.1 stable readiness; formal paired resource budgets are not claimed.'
      : ['4.2.0-beta.1','4.2.0-beta.2','4.2.0-beta.7'].includes(pkg.version) ? 'PASS owner-authorised Marstek beta; unattended field qualification and resource budgets are not claimed.' : 'PASS owner-authorised beta.10 publication; formal resource budgets remain unmeasured.');
}

module.exports = { publicationDecision };
if (require.main === module) main();
