'use strict';

const fs = require('fs');
const path = require('path');
const { MarstekHomebridge } = require('./lib/marstek/homebridge');

const {
  DEFAULT_ADAPTER_SERIAL,
  DEFAULT_UNIT_ADDRESS,
  DEFAULT_POLL_INTERVAL_SECONDS,
  GENEROUS_CONNECT_TIMEOUT_MS,
  GENEROUS_READ_RESPONSE_TIMEOUT_MS,
  DEFAULT_STALE_AFTER_CONSECUTIVE_FAILURES,
  DIRECT_LOCAL_DEFAULT_PORT,
  INPUT_REGISTER_TELEMETRY_COUNT,
  INPUT_REGISTER_TELEMETRY_START,
  MAX_POLL_INTERVAL_SECONDS,
  MIN_POLL_INTERVAL_SECONDS,
  MAX_STALE_AFTER_CONSECUTIVE_FAILURES,
  MIN_STALE_AFTER_CONSECUTIVE_FAILURES,
  STAGE,
  STAGE_RUNTIME_MARKER
} = require('./lib/evidence-led-constants');
const { DirectLocalReadOnlyClient } = require('./lib/direct-modbus-client');
const { createInternalFlightRecorderLogger } = require('./lib/internal-flight-recorder');
const { decodeInputRegisters0To60 } = require('./lib/telemetry-decoder');
const { classifySerialPrefix } = require('./lib/profile-detector');
const { recogniseControlCapabilities } = require('./lib/control-capabilities');
const { controlProfile: recognisedControlProfile } = require('./lib/control-state');
const {
  capabilityStateSummaryLine,
  renderBlockLogLine,
  runCapabilityDiscovery
} = require('./lib/capability-discovery');
const {
  buildStage4SafetyFrameworkReport,
  renderStage4FrameworkLine,
  renderStage4GuardrailLine,
  renderStage4LifecyclePlanLine,
  renderStage4DryRunIntentLine,
  renderStage4DryRunWriteOrderLine,
  renderStage4PlannedRegisterLine,
  renderStage4KeyValuesLine,
  renderStage4SnapshotLine
} = require('./lib/stage4-safety-framework');
const {
  buildOfflineWriteSingleRegisterFrame,
  buildStage5OfflineWriteComposerReport,
  renderStage5OfflineComposerLine,
  renderStage5OfflineFramePlanLine,
  renderStage5OfflineFrameVerificationLine,
  verifyOfflineWriteFrame
} = require('./lib/stage5-offline-write-composer');
const {
  ACCESSORY_IDS,
  accessoryDefinitions,
  batteryLevelState,
  deriveTelemetryModel,
  solarBrightnessEvidence,
  telemetryBrightnessState
} = require('./lib/read-only-accessory-model');
const {
  buildManualChargeAccessoryGateStatus,
  buildManualChargeActualHomeKitBindingPlan,
  renderManualChargeAccessoryGateLine,
  renderManualChargeActualHomeKitBindingPlanLine
} = require('./lib/manual-charge-accessory-gate');
const {
  buildManualChargeStartPlan,
  buildManualChargeCancelPlan
} = require('./lib/manual-charge-command-core');
const {
  buildManualChargeSupervisorStatus,
  evaluateManualChargeExpiredSlot,
  renderManualChargeSupervisorStatusLine,
  renderManualChargeSupervisorEvaluationLine
} = require('./lib/manual-charge-supervisor');
const { sendFunction06FrameOnce } = require('./lib/stage5-live-write-harness');
const { renderExportLifecycleAuthorityLine } = require('./lib/stage8-export-lifecycle-authority');
const { renderOctopusSmartWindowAuthorityLine } = require('./lib/octopus-smart-window-authority');
const { renderBatteryCareAuthorityLine } = require('./lib/battery-care-authority');
const {
  COMMAND_TILES,
  COMMAND_KINDS,
  buildApplianceControlConfig,
  renderIntegratedControlLine,
  getMergedCheapState,
  getBatteryCarePlan,
  earlyTerminationGraceEnd,
  ceilToHalfHour,
  isCeAcCoupledSerial,
  getCommandTile,
  safeStorageName,
  loadJson,
  saveJson
} = require('./lib/appliance-integrated-control');
const {
  buildChargeTargetReconciliationPlan,
  verifyChargeTargetReconciliation,
  inferChargeTargetProfile
} = require('./lib/charge-target-reconciliation');
const { validateChargeTarget, loadChargeTarget, saveChargeTarget } = require('./lib/charge-target-setting');
const { PredictedSolarController, validateConfig: validatePredictedSolarConfig } = require('./lib/predicted-solar');
const {
  buildSlotPlan: buildAgileExportAutopilotSlotPlan,
  findCurrentSelectedSlot: findCurrentAgileExportAutopilotSlot,
  updateLearningState: updateAgileExportAutopilotLearningState
} = require('./lib/agile-export-autopilot');

const {combinedSocLevel}=require('./lib/marstek/combined-soc-display');
const PLUGIN_NAME = 'homebridge-giv-iog-local';
const PLATFORM_NAME = 'GivHomeModbus';
const MANUAL_CHARGE_ACCESSORY_ID = 'manual-charge-command';
const APPLIANCE_COMMAND_ACCESSORY_PREFIX = 'appliance-command';
const EVE_HISTORY_ACCESSORY_PREFIX = 'eve-history';
const PREDICTED_SOLAR_ACCESSORY_ID = 'predicted-solar';
const CHARGE_TARGET_ACCESSORY_ID = 'charge-target';
const READ_ONLY_ACCESSORY_UX_REVISION = 'givhome-1.1.0-agile-outgoing-status-lightbulb-ux-v2';
const DEFAULT_MANUAL_CHARGE_COMMAND_DURATION_MINUTES = 30;
const APPLIANCE_AUTOMATION_INTERVAL_MS = 30000;
const COMMAND_TRUTH_RECONCILE_INTERVAL_MS = 60000;
const COMMAND_TRUTH_RECONCILE_STARTUP_DELAY_MS = 250;
const COMMAND_TRUTH_RECONCILE_BUSY_RETRY_MS = 2000;
const COMMAND_TRANSPORT_WAIT_TIMEOUT_MS = 180000;
const COMMAND_TRANSPORT_HOLD_MS = 45000;
const COMMAND_TRANSPORT_DEFER_LOG_MS = 5000;
const COMMAND_TRANSPORT_QUEUE_HOLD_MS = 15000;
const COMMAND_RETRY_ATTEMPTS = 3;
const COMMAND_RETRY_GAP_MS = 1500;
const CANCEL_DISABLE_ATTEMPTS = 6;


const profitGuard = require('./lib/agile-profit-guard');
const agileOptimisation = require('./lib/agile-optimisation');
class GivHomeModbusPlatform {
  constructor(log, config, api, {venusTransport=require('./lib/marstek/build-profile').transport}={}) {
    this.config = config || {};
    if(this.config.marstekIntegrationEnabled===true && this.config.marstekDevices?.length) {
      const selected=this.config.marstekShadowBatteryId||this.config.marstekDevices.find(d=>d.enabled!==false)?.id;
      this.config={...this.config,marstekReuseBatteryLevel:true,marstekShadowBatteryId:selected,marstekShadowEnabled:Boolean(this.config.marstekGatewayHost&&this.config.marstekGatewaySerial),marstekSitePreviewEnabled:Boolean(this.config.marstekGatewayHost&&this.config.marstekGatewaySerial)};
    }
    if(this.config.marstekIntegrationEnabled===false)this.config={...this.config,marstekDevices:[],marstekShadowEnabled:false,marstekSitePreviewEnabled:false};
    const flight = createInternalFlightRecorderLogger(log, {
      baseDir: this.config.flightRecorderDir || '/var/lib/homebridge/givhome-flight-recorder',
      version: '4.3.0-beta.1',
      stage: 'GivHome 4.3.0-beta.1'
    });
    this.flightRecorder = flight.recorder;
    this.log = flight.log;
    this.api = api;

    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    this.accessories = [];
    this.accessoryByUUID = new Map();
    this.pollTimer = null;
    this.pollInFlight = false;
    this.latestModel = null;
    this.health = {
      state: 'starting',
      totalPolls: 0,
      totalFailures: 0,
      consecutiveFailures: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastErrorReason: '',
      lastResponseMeta: null
    };

    this.name = String(this.config.name || 'GivHome Modbus').trim() || 'GivHome Modbus';
    this.inverterHost = String(this.config.inverterHost || '').trim();
    this.inverterPort = Number.isInteger(this.config.inverterPort) ? this.config.inverterPort : DIRECT_LOCAL_DEFAULT_PORT;
    this.configuredModbusUnitAddress = Number.isInteger(this.config.modbusUnitAddress) ? this.config.modbusUnitAddress : null;
    this.engineeringModbusUnitOverride = this.config.enableEngineeringModbusUnitOverride === true
      && String(this.config.engineeringModbusUnitOverrideAcknowledgement || '').trim() === 'ENABLE_ENGINEERING_MODBUS_UNIT_OVERRIDE'
      && Number.isInteger(this.config.modbusUnitAddress)
      && this.config.modbusUnitAddress >= 1
      && this.config.modbusUnitAddress <= 247;
    this.deviceAddress = this.engineeringModbusUnitOverride ? this.config.modbusUnitAddress : DEFAULT_UNIT_ADDRESS;
    this.inverterSerial = String(this.config.inverterSerial || '').trim();
    this.enableReadOnlyPolling = this.config.enableReadOnlyPolling !== false;
    this.pollIntervalSeconds = normalisePollInterval(this.config.pollIntervalSeconds);
    this.staleAfterConsecutiveFailures = normaliseStaleAfterConsecutiveFailures(this.config.staleAfterConsecutiveFailures);
    this.advancedDiagnostics = this.config.advancedDiagnostics === true;
    this.enableReadOnlyCapabilityDiscovery = this.config.enableReadOnlyCapabilityDiscovery === true;
    this.capabilityDiscoveryLevel = normaliseCapabilityDiscoveryLevel(this.config.capabilityDiscoveryLevel);
    this.capabilityDiscoveryInFlight = false;
    this.capabilityDiscoveryComplete = false;
    this.enableStage4SafetyFrameworkReadback = this.config.enableStage4SafetyFrameworkReadback !== false;
    this.manualChargeAccessoryGateStatus = buildManualChargeAccessoryGateStatus(this.config);
    this.manualChargeCommandDurationMinutes = normaliseManualChargeCommandDurationMinutes(this.config.manualChargeCommandDurationMinutes);
    this.manualChargeOriginalSlot = null;
    this.manualChargeCommandInFlight = null;
    this.manualChargeSwitchService = null;
    this.manualChargeSupervisorStatus = buildManualChargeSupervisorStatus(this.config);
    this.manualChargeSupervisorTimer = null;
    this.manualChargeSupervisorInFlight = false;
    this.commandTransportInFlight = false;
    this.commandPollHoldUntilMs = 0;
    this.commandIntentPending = false;
    this.commandQueueDepth = 0;
    this.commandQueueTail = Promise.resolve();
    this.commandTransportSequence = 0;
    this.maxPvKw = Number.isFinite(this.config.maxPvKw) && this.config.maxPvKw > 0 ? this.config.maxPvKw : null;
    this.solarCalibrationWarned = false;
    this.applianceControl = buildApplianceControlConfig(this.config);
    if (Object.prototype.hasOwnProperty.call(this.config, 'enableCeAcCoupledLiveWrites')
      || Object.prototype.hasOwnProperty.call(this.config, 'ceAcCoupledLiveWriteAcknowledgement')) {
      this.log.warn('GivHome retired CE/AC engineering settings ignored: enabled controls use the main control switch, individual feature choices and fresh inverter validation; no writes sent by migration.');
    }
    this.configuredChargeTarget = this.applianceControl.targetSoc;
    this.chargeTargetIdentity = `${this.name}:${this.inverterSerial}`;
    this.chargeTargetFile = path.join(this.getStoragePath(), `givhome-charge-target-${this.api.hap.uuid.generate(this.chargeTargetIdentity)}.json`);
    this.chargeTargetTimer = null;
    this.chargeTargetReconcileInFlight = null;
    this.activeChargeTarget = null;
    this.chargeTargetError = null;
    try {
      if (this.chargeTargetTileEnabled()) {
        const targetSoc = loadChargeTarget(this.chargeTargetFile, this.chargeTargetIdentity, this.configuredChargeTarget);
        this.applianceControl = Object.freeze({ ...this.applianceControl, targetSoc });
      }
    } catch (err) {
      this.log.warn('Charge Target saved preference unavailable; using configured target: %s', err.message);
    }
    this.applianceCommandServices = new Map();
    this.applianceCommandTimers = new Map();
    this.applianceCommandInFlight = null;
    this.applianceSnapshots = new Map();
    this.octopusState = {
      token: null,
      tokenRetrievedAt: 0,
      lastPollMs: 0,
      lastPollOk: false,
      lastError: '',
      polling: false,
      dispatches: [],
      lastCheapUntil: null,
      earlyTerminationGraceUntil: null,
      earlyTerminationDispatchStart: null,
      earlyTerminationDispatchEnd: null
    };
    this.iogQualificationFile=path.join(this.getStoragePath(), `givhome-iog-qualification-${this.api.hap.uuid.generate(this.chargeTargetIdentity+':'+this.config.octopusAccountNumber+':'+(this.config.iogDeviceId||''))}.json`);
    try { this.octopusState.qualifiedRecord=JSON.parse(fs.readFileSync(this.iogQualificationFile,'utf8')); } catch {}
    this.applianceAutomationTimer = null;
    this.lastAutomationSignature = '';
    this.autoChargeActive = false;
    this.autoChargeLabel = '';
    this.autoChargeProtectedUntilMs = 0;
    this.manualPauseIntent = 0;
    this.iogPauseSuppressedUntilMs = 0;
    this.lastBatteryCarePlanLogSignature = '';
    this.lastBatteryCarePlanLogMs = 0;
    this.batteryCareIdleLogIntervalMs = 15 * 60 * 1000;
    this.applianceCommandTruthCache = new Map();
    this.applianceCommandTruthSnapshot = null;
    this.applianceCommandTruthSnapshotAtMs = 0;
    this.applianceCommandTruthSnapshotInFlight = null;
    this.applianceCommandTruthSnapshotTtlMs = 5000;
    this.commandTruthReconcileTimer = null;
    this.commandTruthReconcileRetryTimer = null;
    this.commandTruthReconcileInFlight = false;
    this.commandTruthReconcileStarted = false;
    this.commandTruthReconcileLastSuccessAtMs = 0;
    this.activeExcessExportSlot = null;
    this.excessEnergyExportActive = false;
    this.lastExcessExportDecisionSignature = '';
    this.lastExcessExportDecisionLogMs = 0;
    this.lastEveningExcessExportRecoveryAttemptMs = 0;
    this.eveningExcessExportRecoveryBaseBackoffMs = 5 * 60 * 1000;
    this.eveningExcessExportRecoveryMaxBackoffMs = 60 * 60 * 1000;
    this.eveningExcessExportRecoveryBackoffMs = this.eveningExcessExportRecoveryBaseBackoffMs;
    this.eveningExcessExportRecoveryConsecutiveFailures = 0;
    this.eveningExcessExportRecoveryFailedLast = false;
    this.readbackContinuityLogState = new Map();
    this.readbackContinuityLogIntervalMs = 15 * 60 * 1000;
    this.eveningExcessExportArmed = this.applianceControl.features.eveningExcessExport;
    this.loadEveningExcessExportMemory();
    this.activeOctopusFluxExportSlot = null;
    this.octopusFluxExportActive = false;
    this.octopusFluxExportObservedBatteryKwh = 0;
    this.octopusFluxExportObservedGridKwh = 0;
    this.octopusFluxExportLastObservedAtMs = 0;
    this.lastOctopusFluxObservedPowerLogMs = 0;
    this.octopusFluxExportArmed = this.applianceControl.features.octopusFluxExport;
    this.lastOctopusFluxExportDecisionSignature = '';
    this.lastOctopusFluxExportDecisionLogMs = 0;
    this.octopusFluxExportCompletedPeakKey = '';
    this.loadOctopusFluxExportMemory();
    this.activeOctopusAgileOutgoingSlot = null;
    this.octopusAgileOutgoingExportActive = false;
    this.octopusAgileOutgoingExportArmed = this.applianceControl.features.octopusAgileOutgoingExport;
    this.lastOctopusAgileOutgoingDecisionSignature = '';
    this.lastOctopusAgileOutgoingDecisionLogMs = 0;
    this.octopusAgileOutgoingPrices = { fetchedAtMs: 0, productCode: '', tariffCode: '', rates: [], error: '' };
    this.octopusAgileOutgoingLastFetchMs = 0;
    this.octopusAgileOutgoingFetchInFlight = null;
    this.octopusAgileOutgoingLastMonitorMs = 0;
    this.octopusAgileOutgoingObservedExportKwh = 0;
    this.octopusAgileOutgoingLastObservedAtMs = 0;
    this.octopusAgileOutgoingLastPlannerLogSignature = '';
    this.octopusAgileOutgoingLastPlannerLogMs = 0;
    this.octopusAgileOutgoingLastLearningSaveMs = 0;
    this.octopusAgileOutgoingDailyPlan = null;
    this.loadOctopusAgileOutgoingMemory();
    this.ceAcChargeSlotMemory = null;
    this.loadCeAcChargeSlotMemory();
    // Eve Energy: clean implementation based on the validated IOG 3.7.5 contract.
    // Bridge containment is retained: an Eve failure
    // must never be allowed to take down the child bridge or touch inverter controls.
    this.eveEnergyHistoryKinds = ['solar', 'import', 'export'];
    this.eveEnergyHistoryServices = new Map();
    this.eveEnergyRuntimeTotalsKwh = new Map();
    this.eveEnergyRuntimeTotalUpdatedMs = 0;
    this.lastEveEnergyHistoryEntryMs = 0;
    this.eveEnergyHistorySampleMinutes = 5;
    this.eveEnergyHistorySize = 12 * 24 * 365 * 5;
    this.lastEveEnergyHistorySkipSignature = '';
    this.filteredFakeGatoLogger = null;
    this._warnedMissingFakeGato = false;
    this.EveEnergyCharacteristic = this.createEveEnergyCharacteristics();
    this.FakeGatoHistoryService = null;
    let fakeGatoHistoryModule = null;
    try {
      fakeGatoHistoryModule = require('fakegato-history');
    } catch (err) {
      this.log.warn('[EveHistory] fakegato-history module load failed safely: %s', err && err.message ? err.message : String(err));
    }
    if (fakeGatoHistoryModule) {
      try {
        this.FakeGatoHistoryService = fakeGatoHistoryModule(this.api);
      } catch (err) {
        try {
          this.FakeGatoHistoryService = fakeGatoHistoryModule;
        } catch {
          this.log.warn('[EveHistory] fakegato-history initialisation failed safely: %s', err && err.message ? err.message : String(err));
        }
      }
    }
    this.loadEveEnergyRuntimeTotals();
    this.predictedSolarValidation = validatePredictedSolarConfig(this.config);
    this.predictedSolarController = null;
    this.predictedSolarService = null;
    this.predictedSolarLastResult = null;
    this.initialiseBetaControls();

    this.log.info(STAGE_RUNTIME_MARKER);
    if (this.flightRecorder) {
      const recorderStatus = this.flightRecorder.status();
      this.log.warn('GivHome evidence internal Flight Recorder active: schema=%s baseDir=%s lastFile=%s writeFailures=%s externalServiceDependency=no automaticMutationPath=absent', recorderStatus.schemaVersion, recorderStatus.baseDir, recorderStatus.lastFile || 'pending', recorderStatus.writeFailures);
    }
    this.log.info('%s', renderManualChargeAccessoryGateLine(this.manualChargeAccessoryGateStatus));
    if (!this.manualChargeAccessoryGateStatus.enabled) {
      this.log.warn('Manual Charge command accessory remains disabled: homeKitExposure=locked commandTiles=disabled liveWritesFromHomeKit=no automaticMutationPath=absent');
    } else if (!this.manualChargeAccessoryGateStatus.liveWriteGateSatisfied) {
      this.log.warn('Manual Charge command accessory gate requested: service shell may be exposed, but HomeKit live writes remain locked because the second gate is not satisfied.');
    } else {
      this.log.warn('Manual Charge command accessory dual gate satisfied: HomeKit Set handler will bind for explicit user-triggered Manual Charge start/cancel only. automaticMutationPath=absent');
    }
    this.log.warn('GivHome evidence Intelligent Octopus Go dynamic-slot enforcement: additional IOG control requires explicit beta opt-in and measured EV evidence; planned dispatches alone cannot activate control; grid flow split corrected (IR30 positive=export, negative=import); Intelligent Octopus Go dispatch windows are logged, home-battery protection is continuously re-enforced while smart windows or early-termination billing grace are active, SOC-at-target no longer suppresses protection, changed dispatch windows can update the active inverter charge window, and plugin-internal Flight Recorder records GivHome evidence without relying on the external tail service.');
    this.log.warn('GivHome evidence Advanced Modbus unit policy: normalUnitAddress=17 configuredModbusUnitAddress=%s engineeringOverride=%s activeUnitAddress=%s uiExposure=hidden-from-normal-config automaticMutationPath=absent', this.configuredModbusUnitAddress ?? 'unset', this.engineeringModbusUnitOverride ? 'yes' : 'no', this.deviceAddress);
    this.log.warn('GivHome evidence smart-window policy: graceMinutes=%s cheapStart=%s cheapEnd=%s octopusPollSeconds=%s scope=Intelligent-Octopus-Go-dispatch-plus-early-termination-billing-grace gracePolicy=qualified-half-hour-only normalDispatchEndExtended=no dynamicDispatchUpdates=yes batteryCareGracePeriodsExcluded=yes automaticMutationPath=absent', this.applianceControl.graceMinutes, this.applianceControl.cheapStart, this.applianceControl.cheapEnd, this.applianceControl.octopusPollSeconds);
    this.log.warn('GivHome evidence v3.7.5 parity policy: octopusAgileOutgoingAutonomousExport=yes octopusFluxPeakExportPlanner=yes eveningExcessExportConfigSection=yes eveningExcessExportLegacyAliases=yes eveningExcessExportPlannerIdleReasons=yes eveningExcessExportRecoverySharedSnapshot=yes eveningExcessExportRecovery=yes truthBackedCommandSwitches=yes ceAcPersistentChargeSlotMemory=yes ceAcCleanupReconcilesFutureSchedules=yes eveHistoryHardening=yes normalDispatchEndExtended=no automaticMutationPath=absent');
    this.log.warn('GivHome evidence Battery Care configuration: enabled=%s batteryCapacityKwh=%s maxBatteryChargePowerKw=%s batteryCareMode=%s minimumOvernightMinutes=%s targetSoc=%s rateRoute=AIO-HR313-other-profiles-HR111 scope=main-overnight-cheap-window-only excludes=short-IOG-dispatches,grace-periods,manual-tiles automaticMutationPath=%s', this.applianceControl.features.batteryCare ? 'yes' : 'no', this.applianceControl.batteryCapacityKwh, this.applianceControl.maxBatteryChargePowerKw, this.applianceControl.batteryCareMode, this.applianceControl.batteryCareMinimumWindowMinutes, this.applianceControl.targetSoc, this.applianceControl.automaticMutationPath);
    this.log.warn('GivHome evidence AC charge target reconciliation: establishedWrites=HR20,HR116 diagnosticOnly=HR242-on-CH-AIO noUnsafeSpeculativeWrites=yes preservesCustomerPrestate=yes logicalSlotMapping=model-aware');
    this.log.warn('GivHome evidence Octopus Agile Export Autopilot configuration: enabled=%s armed=%s stage=%s dryRun=%s slotSearchMode=%s allowedWindow=%s strategy=%s learningMode=%s dailyExportMode=%s region=%s product=%s tariff=%s daysPreset=%s daysToRun=%s minimumPricePence=%s minimumExtraRewardPence=%s energyCostBaselinePence=%s reserveSoc=%s reserveKwh=%s safetyMarginSoc=%s exportPowerKw=%s dailyExportCapKwh=%s automaticMutationPath=%s', this.applianceControl.features.octopusAgileOutgoingExport ? 'yes' : 'no', this.octopusAgileOutgoingExportArmed ? 'yes' : 'no', this.getOctopusAgileOutgoingExecutionStage(), this.applianceControl.octopusAgileOutgoingDryRun ? 'yes' : 'no', this.getOctopusAgileOutgoingSlotSearchMode(), this.formatOctopusAgileOutgoingAllowedWindow(), this.applianceControl.octopusAgileOutgoingStrategy, this.applianceControl.octopusAgileOutgoingLearningMode, this.applianceControl.octopusAgileOutgoingDailyExportMode, this.applianceControl.octopusAgileOutgoingRegionCode, this.applianceControl.octopusAgileOutgoingProductCode, this.getOctopusAgileOutgoingTariffCode(), this.applianceControl.octopusAgileOutgoingRunDaysPreset || 'legacy-list', this.formatOctopusAgileOutgoingDaysToRun(), this.applianceControl.octopusAgileOutgoingMinimumExportPricePence, this.applianceControl.octopusAgileOutgoingMinimumGrossMarginPence, this.applianceControl.octopusAgileOutgoingReferenceImportPence, this.applianceControl.octopusAgileOutgoingReserveSoc, this.applianceControl.octopusAgileOutgoingEveningReserveKwh, this.applianceControl.octopusAgileOutgoingSafetyMarginSoc, this.applianceControl.octopusAgileOutgoingExportPowerKw, this.applianceControl.octopusAgileOutgoingDailyExportCapKwh, this.applianceControl.automaticMutationPath);
    const fluxEligibleMinutes = clockWindowDurationMinutes(this.applianceControl.octopusFluxExportStartTime, this.applianceControl.octopusFluxExportEndTime);
    const fluxFullBandKwh = Number.isFinite(fluxEligibleMinutes) ? ((Number(this.applianceControl.octopusFluxExportPowerKw) || 0) * (fluxEligibleMinutes / 60)).toFixed(2) : 'n/a';
    this.log.warn('GivHome evidence Octopus Flux Export configuration: enabled=%s armed=%s mode=fixed-peak-window eligiblePeakWindow=%s-%s fullBandKwhAtRequestedPower=%s windowMeaning=eligible-peak-period actualRun=energy-budgeted-short-slots daysPreset=%s daysToRun=%s reserveSoc=%s reserveKwh=%s safetyMarginSoc=%s exportPowerKw=%s slotMinutes=%s minimumExportKwh=%s automaticMutationPath=%s', this.applianceControl.features.octopusFluxExport ? 'yes' : 'no', this.octopusFluxExportArmed ? 'yes' : 'no', this.applianceControl.octopusFluxExportStartTime, this.applianceControl.octopusFluxExportEndTime, fluxFullBandKwh, this.applianceControl.octopusFluxRunDaysPreset || 'legacy-list', this.formatOctopusFluxDaysToRun(), this.applianceControl.octopusFluxReserveSoc, this.applianceControl.octopusFluxEveningReserveKwh, this.applianceControl.octopusFluxSafetyMarginSoc, this.applianceControl.octopusFluxExportPowerKw, this.applianceControl.octopusFluxSlotMinutes, this.applianceControl.octopusFluxMinimumExportKwh, this.applianceControl.automaticMutationPath);
    this.log.warn('%s', renderExportLifecycleAuthorityLine());
    this.log.warn('%s', renderOctopusSmartWindowAuthorityLine());
    this.log.warn('%s', renderBatteryCareAuthorityLine());
    this.log.warn('%s', renderIntegratedControlLine(this.applianceControl));
    this.log.warn('GivHome evidence status tile policy: cheapRateTile=%s intelligentOctopusGoConfigured=%s smartWindowTile=%s gracePeriodTile=%s noIntelligentOctopusGoNoSmartTiles=yes', this.applianceControl.features.cheapOvernightCharging ? 'yes' : 'no', this.isIntelligentOctopusGoConfigured() ? 'yes' : 'no', this.isIntelligentOctopusGoConfigured() ? 'yes' : 'no', this.isIntelligentOctopusGoConfigured() ? 'yes' : 'no');
    this.log.warn('%s', renderManualChargeSupervisorStatusLine(this.manualChargeSupervisorStatus));

    if (this.inverterSerial) {
      const hint = classifySerialPrefix(this.inverterSerial);
      this.log.info('Configured serial: %s -> %s / %s', this.inverterSerial, hint.family, hint.kind);
    }

    if(this.config.marstekIntegrationEnabled === true) {
      const unregister = require('./lib/marstek/communications').registerGiv([this.inverterHost,this.config.marstekGatewayHost]);
      api.on('shutdown',unregister);
    }
    const loopbackControl = this.config.marstekControlEnabled === true && this.inverterHost === '127.0.0.1' && this.config.marstekGatewayHost === '127.0.0.1';
    this.marstekAioSession = new (require('./lib/marstek/aio-session').AioSession)(this,{qualified:loopbackControl,onFault:error=>{this.log.error('[Marstek] AIO restoration failed: %s',error.message);this.sitePreview.authority?.hold('aio-stop-unconfirmed');this.sitePreview.state?.cancel();this.sitePreview.refresh();void this.marstek.controlSession?.revoke();}});
    this.sitePreview = new (require('./lib/marstek/site-homebridge').SiteHomebridge)(this.log, api, {...this.config,marstekTimedApi:venusTransport==='local-api'}, {exportConfirmed:intent=>this.marstekAioSession.exportConfirmed(intent),canControl:()=>this.marstek?.isControlReady(),aioEvidenceProvider:()=>{let gateway;try{gateway=this.marstek?.gatewayFeed?.snapshot();}catch{}return {gateway,nowMs:Date.now(),context:{aioEvidence:this.marstekAioEvidence?{...this.marstekAioEvidence,singleAio:this.marstek?.gatewayFeed?.knownCount===1}:null}};},onRefresh:()=>{this.publishCombinedBatteryLevel();this.refreshTimedSiteTiles();},canRecover:()=>this.marstekAioSession.canRecover(),onInvalidate:(options={})=>{if(this.marstek?.controlSession) void this.marstek.controlSession.revoke();if(options.preserveNative)void this.marstekAioSession.holdForTelemetry().catch(error=>this.marstekAioSession.onFault(error));else void this.marstekAioSession.revoke().catch(error=>this.marstekAioSession.onFault(error));}});
    this.marstek = new MarstekHomebridge(this.log, api, this.config, { venusTransport,isPlanValid:plan=>plan?.authorityGeneration===this.sitePreview.authority?.state.generation&&!this.sitePreview.authority?.state.hold, contextProvider: (nowMs,pair) => {
      if(pair&&this.powerUpFeed)this.powerPair=pair;
      return this.marstekPolicyContext(nowMs);
    }, onControlFault:async reason=>{if(this.sitePreview.authority){this.sitePreview.authority.hold(reason);this.sitePreview.state.cancel();this.sitePreview.refresh();}await this.marstekAioSession.revoke();},onCommissioned:success=>{if(success&&this.sitePreview.authority?.state.hold==='commissioning'){this.sitePreview.authority.begin('commissioning-complete',Date.now());this.sitePreview.authority.finish();}},onCommissioning:async()=>{if(this.sitePreview.authority){this.sitePreview.authority.hold('commissioning');this.sitePreview.state.cancel();this.sitePreview.refresh();}await this.marstekAioSession.revoke();},onObservation:sample=>this.sitePreview.observe(sample),onUnavailable:()=>{this.holidayPair=null;this.sitePreview.resetContinuity();if(this.sitePreview.state?.intent){this.sitePreview.pauseIntent('telemetry-unavailable');return this.marstekAioSession.holdForTelemetry();}return this.marstekAioSession.revoke();}, onSample: async sample => {
      if(this.config.holidayVenusEnabled===true||this.config.powerUpOptimise===true||agileOptimisation.enabled(this))this.holidayPair={gateway:sample.gateway,venus:sample.venus};
      const plan=this.sitePreview.sample(sample);if(plan){this.marstekAioSession.qualified=this.marstek.isControlReady();const generation=this.sitePreview.authority.state.generation;void this.marstekAioSession.apply(plan,sample,this.sitePreview.state?.intent).catch(error=>{if(generation!==this.sitePreview.authority.state.generation)return;this.log.error('[Marstek] AIO action failed: %s',error.message);this.sitePreview.authority.hold(error.code==='AIO_STOP_UNCONFIRMED'?'aio-stop-unconfirmed':'aio-control-fault');this.sitePreview.state.cancel();this.sitePreview.refresh();void this.marstek.controlSession?.revoke();});if(generation!==this.sitePreview.authority.state.generation)return {...plan,venusW:0,leaseUntilMs:0};return {...plan,venusW:this.sitePreview.state.intent?.mode==='export'&&plan.aioW>0&&!this.marstekAioSession.exportConfirmed(this.sitePreview.state.intent)?0:plan.venusW,authorityGeneration:generation};}return plan;} });
    api.on('shutdown', () => {this.powerUpClosed=true;clearInterval(this.powerUpWatch);this.powerUpFeed?.stop();this.wallboxMonitor?.stop();this.stopIogTiming();this.marstek.stop();this.sitePreview.stop();void this.marstekAioSession.revoke().catch(error=>this.marstekAioSession.onFault(error));});

    api.on('didFinishLaunching', () => {
      this.didFinishLaunching();
    });
  }

  configureAccessory(accessory) {
    if(this.sitePreview.owns(accessory)){this.sitePreview.configureAccessory(accessory);return;}
    if(this.marstek.owns(accessory)){this.marstek.configureAccessory(accessory);return;}
    this.accessories.push(accessory);
    this.accessoryByUUID.set(accessory.UUID, accessory);
  }

  didFinishLaunching() {
    try { this.sitePreview.start(); this.marstek.start();if(this.marstekAioSession.interruptedOwners.length)void this.marstekAioSession.revoke().catch(error=>this.marstekAioSession.onFault(error)); }
    catch(error) { this.log.error('[Marstek] Startup failed: %s',error.message); this.marstek.stop(); }
    const validation = this.validateConfiguredTarget();
    if (!validation.ok) {
      this.log.warn('Not configured: %s', validation.reason);
      this.log.warn('No accessories or polling will be started until inverterHost and inverterSerial are configured.');
      this.unregisterCachedAccessories('not configured');
      return;
    }

    this.ensureReadOnlyAccessories();
    this.ensureManualChargeCommandAccessory();
    this.ensureApplianceCommandAccessories();
    this.ensureEveHistoryAccessories();
    this.ensurePredictedSolarAccessory();
    this.ensureChargeTargetAccessory();
    this.ensureBetaControlAccessories();
    require('./lib/home-tiles').install(this,PLUGIN_NAME,PLATFORM_NAME);
    this.startSolarObservation();
    this.startPredictedSolar();

    if (!this.enableReadOnlyPolling) {
      this.log.warn('Read-only polling is disabled in config. Accessories will stay idle.');
      return;
    }

    this.log.info(
      'Starting read-only IR0-60 polling: %s:%s unit=%s interval=%ss',
      this.inverterHost,
      this.inverterPort,
      this.deviceAddress,
      this.pollIntervalSeconds
    );

    this.pollOnce();
    this.pollTimer = setInterval(() => this.pollOnce(), this.pollIntervalSeconds * 1000);
    this.startMarstekScheduledEvidencePolling();
    this.startManualChargeSupervisor();
    this.startApplianceAutomationLoops();
    this.startCommandTruthReconciliation();

    if (this.enableReadOnlyCapabilityDiscovery) {
      this.log.info('GivHome capability read-only capability discovery is enabled: level=%s', this.capabilityDiscoveryLevel);
      setTimeout(() => this.runStage3CapabilityDiscovery(), 5000);
    }
  }

  marstekTransportBusy(nowMs) {
    // Interleave Gateway requests only through the existing global Giv broker.
    return !(this.marstekAioSession?.transportActive||nowMs<this.marstekAioSession?.gatewayReadUntilMs)&&Boolean(this.pollInFlight||this.manualChargeSupervisorInFlight||this.commandIntentPending||this.commandTransportInFlight||nowMs<this.commandPollHoldUntilMs);
  }

  marstekPolicyContext(nowMs) {
    const { clockWindow } = require('./lib/marstek/clock-window');
    const now = new Date(nowMs);
    const exportOwner=this.currentControlOwner?.('export');
    const chargeOwner=this.currentControlOwner?.('charge');
    const ownSiteCharge=chargeOwner?.source==='Marstek Charge To';
    const ownSiteExport=exportOwner?.source==='Marstek Export To';
    const cooperativeCharge=require('./lib/marstek/site-settings').chargeCooperation(chargeOwner);
    const plannedExport=exportOwner?.phase==='active' && ['Octopus Flux Export','Evening Excess Export','Octopus Agile Export','Holiday Mode'].includes(exportOwner.source);
    const exportPlan = exportOwner?.source === 'Octopus Agile Export' ? this.activeOctopusAgileOutgoingSlot :
      exportOwner?.source === 'Octopus Flux Export' ? this.activeOctopusFluxExportSlot : null;
    const night = clockWindow(nowMs, this.applianceControl.cheapStart, this.applianceControl.cheapEnd, Intl.DateTimeFormat().resolvedOptions().timeZone);
    this.updateIogQualification(nowMs);
    const cheap = this.currentCheapStateForStatusTiles(now);
    const bonus=require('./lib/bonus-control').decision(this,nowMs,cheap);
    const free=bonus.free?{...bonus.free,ready:chargeOwner?.source==='Power Up'&&chargeOwner.phase==='active'&&chargeOwner.endAtMs===bonus.free.end}:null;
    const iogEvidence=require('./lib/marstek/iog-evidence').evidence(this.octopusState,{nowMs,protectedEndAtMs:cheap.protectedEnd?.getTime(),active:Boolean(cheap.smartActive||cheap.graceActive),pollSeconds:this.applianceControl.octopusPollSeconds});
    const aioEvidence=this.marstekAioEvidence?{...this.marstekAioEvidence,singleAio:this.marstek?.gatewayFeed?.knownCount===1}:null;
    const holidayFirst=this.config.holidayVenusEnabled===true && !exportOwner && !chargeOwner &&
      !cheap.cheapActive&&!cheap.dispatchActive&&!cheap.graceActive&&!cheap.smartActive&&!bonus.free&&!bonus.pending&&
      !this.powerUpFeed?.snapshot()?.events?.some(e=>e.up&&e.start<=nowMs&&nowMs<e.end)&&
      require('./lib/holiday-venus').prefer(this,nowMs);
    return { holidayFirst,free,wallboxHold:bonus.protect, siteImportMeter:this.marstek?.gatewayFeed?.importMeter?.(aioEvidence), siteImportMeterFault:this.marstek?.gatewayFeed?.identityFault===true, givBusy:this.marstekTransportBusy(nowMs),priorityControlEnabled:this.config.marstekIntegrationEnabled === true,aioEvidence,ecoEnabled:this.config.marstekIntegrationEnabled === true,exportActive:Boolean(plannedExport),observeUnownedExport:!exportOwner&&!chargeOwner&&!this.currentControlOwner?.('pause'),exportSource:exportOwner?.phase==='active'?exportOwner.source:null,exportOccurrence:exportOwner?.phase==='active'?exportOwner.id:null,exportExpectedKwh:exportPlan?.expectedKwh??exportOwner?.snapshot?.expectedGridKwh,exportExpectedBatteryKwh:exportPlan?.expectedBatteryKwh,exportPricePence:exportPlan?.pricePence,cooperativeCharge,externalOwner:Boolean((!cheap.cheapActive&&!cheap.fallbackActive&&!cheap.smartActive&&!cheap.graceActive&&require('./lib/predictive-power-up').priority(this,nowMs).active)||(exportOwner&&!plannedExport&&!ownSiteExport)||(chargeOwner&&!cooperativeCharge&&!ownSiteCharge)),overnightEnabled: this.config.marstekOvernightEnabled !== false && this.config.enableCheapOvernightCharging !== false,
      nightActive: night.active, nightSuppressed: this.occurrenceStopped('Cheap Overnight', now, new Date(night.endAtMs || nowMs)), nightEndAtMs: night.endAtMs, occurrenceId: night.occurrenceId,
      nightTargetSoc: this.effectiveOvernightTarget(cheap, now),
      overnightBatteryCare: this.applianceControl.features.batteryCare ? {
        mode: this.applianceControl.batteryCareMode, minimumMinutes: this.applianceControl.batteryCareMinimumWindowMinutes
      } : null,
      iogEnabled: this.applianceControl.features.homeBatteryProtectionDuringSmartSlots,
      iogEvPending: this.config.enableIogEvidenceMvp===true && this.config.iogCtIncludesEv===true &&
        !cheap.smartActive && !cheap.graceActive && require('./lib/iog-pending').pendingEv(this.octopusState,nowMs),
      iogGraceActive: Boolean(cheap.graceActive),
      iogActive: !(bonus.night&&(bonus.wall||this.config.powerUpBatteryControl===true))&&Boolean(cheap.smartActive || cheap.graceActive), iogSuppressed: this.occurrenceStopped('Intelligent Octopus Go Home Battery Protection', now, cheap.protectedEnd), iogMode: bonus.allowed?this.applianceControl.iogHomeBatteryProtectionMode:"pauseDischarge",
      iogTargetSoc: this.applianceControl.iogChargeTargetSoc, iogEndAtMs: cheap.protectedEnd?.getTime(),
      iogFresh: iogEvidence.fresh, iogFetchedAtMs: iogEvidence.fetchedAtMs,
      iogFreshForMs: iogEvidence.freshForMs,
      emergencyStop: this.emergencyHeld() || Boolean(this.emergencyInFlight), automationHold: this.config.marstekAutomationHold === true || !this.applianceControl.masterGateSatisfied };
  }

  validateConfiguredTarget() {
    if (!this.inverterHost) {
      return { ok: false, reason: 'inverterHost is required' };
    }

    if (!this.inverterSerial) {
      return { ok: false, reason: 'inverterSerial is required so gateway/controller responders can be rejected' };
    }

    const serialProfile = classifySerialPrefix(this.inverterSerial);
    if (!serialProfile.isDirectInverterCandidate) {
      return { ok: false, reason: `configured serial is not a direct inverter candidate: ${this.inverterSerial} (${serialProfile.kind})` };
    }

    return { ok: true };
  }

  unregisterCachedAccessories(reason) {
    if (this.accessories.length === 0) return;
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.accessories);
    this.log.warn('Removed %s cached read-only accessor%s because the plugin is %s.', this.accessories.length, this.accessories.length === 1 ? 'y' : 'ies', reason);
    this.accessories = [];
    this.accessoryByUUID.clear();
  }

  isIntelligentOctopusGoConfigured() {
    return Boolean(this.applianceControl.features.intelligentOctopusGoConfigured);
  }

  isChAioProfile() {
    return classifySerialPrefix(this.inverterSerial).family === 'aio';
  }

  readOnlyAccessoryDefinitionOptions() {
    return {
      includeCheapRate: Boolean(this.applianceControl.features.cheapOvernightCharging),
      includeIntelligentOctopusGoTiles: this.isIntelligentOctopusGoConfigured()
    };
  }

  currentCheapStateForStatusTiles(now = new Date()) {
    return getMergedCheapState(now, this.octopusState.dispatches, this.applianceControl, this.octopusState);
  }

  ensureReadOnlyAccessories() {
    const definitions = accessoryDefinitions(this.name, this.readOnlyAccessoryDefinitionOptions());
    const expectedUUIDs = new Set();
    const created = [];

    for (const definition of definitions) {
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${READ_ONLY_ACCESSORY_UX_REVISION}:${definition.id}`);
      expectedUUIDs.add(uuid);

      let accessory = this.accessoryByUUID.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory(definition.displayName, uuid);
        accessory.context.definitionId = definition.id;
        accessory.context.readOnly = true;
        this.accessoryByUUID.set(uuid, accessory);
        created.push(accessory);
      }

      accessory.context.definitionId = definition.id;
      accessory.context.readOnly = true;
      accessory.context.displayName = definition.displayName;
      accessory.displayName = definition.displayName;
      this.configureAccessoryServices(accessory, definition);
      if (!isNew && typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
    }

    const stale = this.accessories.filter((accessory) => accessory.context && accessory.context.readOnly && !expectedUUIDs.has(accessory.UUID));
    if (stale.length > 0) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
      this.log.info('Removed %s stale read-only accessor%s.', stale.length, stale.length === 1 ? 'y' : 'ies');
    }

    if (this.octopusFluxExportTileEnabled()) {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT);
      let accessory = this.accessoryByUUID.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory('Flux Out', uuid);
        this.accessoryByUUID.set(uuid, accessory);
        this.accessories.push(accessory);
        created.push(accessory);
      }
      accessory.context.definitionId = `${APPLIANCE_COMMAND_ACCESSORY_PREFIX}:${COMMAND_KINDS.OCTOPUS_FLUX_EXPORT}`;
      accessory.context.commandAccessory = true;
      accessory.context.applianceCommandKind = COMMAND_KINDS.OCTOPUS_FLUX_EXPORT;
      accessory.displayName = 'Flux Out';
      this.configureOctopusFluxExportAccessory(accessory);
      if (!isNew && typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
      if (!isNew) {
        this.log.warn('GivHome evidence Octopus Flux Export accessory already registered: armed=%s', this.octopusFluxExportArmed ? 'yes' : 'no');
      }
    } else {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT);
      const existing = this.accessoryByUUID.get(uuid);
      if (existing) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existing]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
        this.log.warn('Removed Flux Out accessory because the feature or Apple Home tile is disabled.');
      }
    }

    if (this.applianceControl.features.octopusAgileOutgoingExport) {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT);
      let accessory = this.accessoryByUUID.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory('Agile Out', uuid);
        this.accessoryByUUID.set(uuid, accessory);
        this.accessories.push(accessory);
        created.push(accessory);
      }
      accessory.context.definitionId = `${APPLIANCE_COMMAND_ACCESSORY_PREFIX}:${COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT}`;
      accessory.context.commandAccessory = true;
      accessory.context.applianceCommandKind = COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT;
      accessory.displayName = 'Agile Out';
      this.configureOctopusAgileOutgoingExportAccessory(accessory);
      if (!isNew && typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
      if (!isNew) {
        this.log.warn('GivHome evidence Octopus Agile Export accessory already registered: armed=%s dryRun=%s', this.octopusAgileOutgoingExportArmed ? 'yes' : 'no', this.applianceControl.octopusAgileOutgoingDryRun ? 'yes' : 'no');
      }
    } else {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT);
      const existing = this.accessoryByUUID.get(uuid);
      if (existing) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existing]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
        this.log.warn('Removed Octopus Agile Export accessory because its GivHome command feature gate is disabled.');
      }
    }

    if (created.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, created);
      this.log.info('Registered %s read-only accessor%s.', created.length, created.length === 1 ? 'y' : 'ies');
    } else {
      this.log.info('Read-only accessories already registered.');
    }
  }


  octopusFluxExportTileEnabled() {
    return this.applianceControl.features.octopusFluxExport && this.config.showOctopusFluxExportTile !== false;
  }

  predictedSolarAccessoryUUID() {
    return this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${PREDICTED_SOLAR_ACCESSORY_ID}`);
  }

  chargeTargetTileEnabled() {
    const features = this.applianceControl.features;
    const profile = inferChargeTargetProfile({ serial: this.inverterSerial });
    return this.config.enableChargeTargetTile !== false && this.applianceControl.masterGateSatisfied
      && profile.establishedTargetRegisters.length > 0
      && (profile.profile !== 'ce-ac-coupled' || features.ceAcCoupledLiveWrites)
      && (features.cheapOvernightCharging || features.homeBatteryProtectionDuringSmartSlots || features.chargeTiles)
      && this.applianceControl.targetSoc >= 4;
  }

  ensureChargeTargetAccessory() {
    const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${CHARGE_TARGET_ACCESSORY_ID}`);
    let accessory = this.accessoryByUUID.get(uuid);
    if (!this.chargeTargetTileEnabled()) {
      if (accessory) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
      }
      return;
    }
    const created = !accessory;
    if (!accessory) {
      accessory = new this.api.platformAccessory('Night Target', uuid);
      this.accessoryByUUID.set(uuid, accessory);
      this.accessories.push(accessory);
    }
    accessory.context.definitionId = CHARGE_TARGET_ACCESSORY_ID;
    accessory.context.chargeTarget = true;
    accessory.displayName = 'Night Target';
    const service = accessory.getService(this.Service.Lightbulb) || accessory.addService(this.Service.Lightbulb, 'Night Target', CHARGE_TARGET_ACCESSORY_ID);
    service.setCharacteristic(this.Characteristic.Name, 'Night Target');
    service.getCharacteristic(this.Characteristic.On).onGet(() => true).onSet((value) => {
      if (value !== true) throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
    });
    service.getCharacteristic(this.Characteristic.Brightness)
      .updateValue(this.applianceControl.targetSoc)
      .setProps({ minValue: 4, maxValue: 100, minStep: 1 })
      .onGet(() => {
        if (this.chargeTargetError) throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        return this.applianceControl.targetSoc;
      })
      .onSet((value) => this.setChargeTargetFromHome(value));
    service.updateCharacteristic(this.Characteristic.On, true);
    service.updateCharacteristic(this.Characteristic.Brightness, this.applianceControl.targetSoc);
    const info = accessory.getService(this.Service.AccessoryInformation);
    if (info) info.setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'Night Target')
      .setCharacteristic(this.Characteristic.FirmwareRevision, require('./package.json').version);
    this.chargeTargetService = service;
    if (created) this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    else if (typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
  }

  setChargeTargetFromHome(value) {
    try { validateChargeTarget(value); }
    catch { throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST); }
    if (!this.chargeTargetTileEnabled()) throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE);
    // Home acknowledges a saved preference, not an unverified inverter limit.
    try { saveChargeTarget(this.chargeTargetFile, this.chargeTargetIdentity, this.configuredChargeTarget, value); }
    catch (err) {
      this.log.warn('Charge Target not saved; previous target retained: %s', err.message);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    this.applianceControl = Object.freeze({ ...this.applianceControl, targetSoc: value });
    this.chargeTargetService?.updateCharacteristic(this.Characteristic.Brightness, value);
    this.log.info('Charge Target saved: targetSoc=%s source=Apple-Home activeCharge=%s inverterVerification=pending-if-owned', value, this.activeChargeTarget ? 'yes' : 'no');
    if (this.chargeTargetTimer) clearTimeout(this.chargeTargetTimer);
    this.chargeTargetTimer = setTimeout(() => {
      this.chargeTargetTimer = null;
      this.reconcileActiveChargeTarget().catch((err) => this.log.warn('Charge Target update deferred: %s', err.message));
    }, 750);
    this.chargeTargetTimer.unref?.();
  }

  async reconcileActiveChargeTarget() {
    if (this.emergencyHeld()) return;
    if (this.chargeTargetReconcileInFlight) return this.chargeTargetReconcileInFlight;
    if (this.activeChargeTarget?.source !== 'Cheap Overnight' || (this.activeChargeTarget.targetSoc === this.effectiveOvernightTarget() && !this.chargeTargetError)
      || !this.overnightTargetReconciliationEnabled() || this.health.state !== 'online') return;
    const run = this.withManualChargeTransportGate('GivHome Charge Target update', async () => {
      const active = this.activeChargeTarget;
      let targetSoc = this.effectiveOvernightTarget();
      if (!this.overnightTargetReconciliationEnabled() || this.health.state !== 'online' || active?.source !== 'Cheap Overnight'
        || (active.targetSoc === targetSoc && !this.chargeTargetError) || this.applianceSnapshots.get('charge')?.source !== active.source) return;
      const ownerWindowOpen = () => {
        if (this.activeChargeTarget !== active || !this.overnightTargetReconciliationEnabled()
          || this.health.state !== 'online' || Date.now() >= active.endAtMs) return false;
        const cheapState = this.currentCheapStateForStatusTiles();
        return this.applianceControl.features.cheapOvernightCharging && cheapState.fallbackActive;
      };
      if (!ownerWindowOpen()) return;
      const before = await this.readChargePrestate();
      const owned = (state) => state.HR96 === 1 && state.HR94 === active.startHmm
        && state.HR95 === active.endHmm && state.HR111 === active.powerPercent;
      if (!owned(before) || !this.currentControlOwner('charge')
        || !this.ownedChargeTargetState(before) || ![0, 1].includes(before.HR20)
        || !Number.isInteger(before.HR116) || before.HR116 < 0 || before.HR116 > 100) {
        throw new Error('owned charge settings changed; no target writes sent');
      }
      if (!ownerWindowOpen()) return;
      targetSoc = this.effectiveOvernightTarget();
      const plan = buildChargeTargetReconciliationPlan(before, { serial: this.inverterSerial, targetSoc });
      if (!plan.mutationAllowed) throw new Error('unsupported charge target profile; no target writes sent');
      await this.updateOwnedChargeTarget(plan.expected);
      for (const write of plan.establishedWrites) await this.writeDirectRegister(write.register, write.value, `Charge Target ${write.label}`);
      const after = await this.readChargePrestate();
      if (!owned(after) || !verifyChargeTargetReconciliation(after, plan).ok) throw new Error('Charge Target readback failed; saved preference retained for retry');
      this.finishControlActionStart('charge');
      active.targetSoc = targetSoc;
      this.log.info('Charge Target verified: targetSoc=%s owner=%s HR20=%s HR116=%s HR242=%s slotLimit=diagnostic-only originalSnapshot=preserved', targetSoc, active.source, after.HR20, after.HR116, after.HR242 ?? 'n/a');
      return true;
    });
    this.chargeTargetReconcileInFlight = run;
    try {
      if (await run) this.chargeTargetError = null;
    } catch (err) {
      this.chargeTargetError = err;
      this.chargeTargetService?.getCharacteristic(this.Characteristic.Brightness)
        .updateValue(new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE));
      throw err;
    } finally {
      this.chargeTargetReconcileInFlight = null;
    }
    if (!this.chargeTargetError) this.chargeTargetService?.updateCharacteristic(this.Characteristic.Brightness, this.applianceControl.targetSoc);
  }

  ensurePredictedSolarAccessory() {
    const uuid = this.predictedSolarAccessoryUUID();
    let accessory = this.accessoryByUUID.get(uuid);
    const validation = this.predictedSolarValidation;
    if (!validation.enabled || !validation.ok) {
      if (accessory) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
      }
      if (validation.enabled && !validation.ok) this.log.warn('[PredictedSolar] accessory withheld safely: %s', validation.reason);
      return;
    }
    const created = !accessory;
    if (!accessory) {
      accessory = new this.api.platformAccessory('Solar 2mrw', uuid);
      this.accessoryByUUID.set(uuid, accessory);
      this.accessories.push(accessory);
    }
    accessory.context.definitionId = PREDICTED_SOLAR_ACCESSORY_ID;
    accessory.context.predictedSolar = true;
    accessory.displayName = 'Solar 2mrw';
    const service = accessory.getService(this.Service.Lightbulb) || accessory.addService(this.Service.Lightbulb, 'Solar 2mrw', PREDICTED_SOLAR_ACCESSORY_ID);
    service.setCharacteristic(this.Characteristic.Name, 'Solar 2mrw');
    service.getCharacteristic(this.Characteristic.On).onGet(() => Boolean(this.predictedSolarLastResult));
    service.getCharacteristic(this.Characteristic.Brightness).onGet(() => this.predictedSolarLastResult ? this.predictedSolarLastResult.brightness : 1);
    service.updateCharacteristic(this.Characteristic.On, Boolean(this.predictedSolarLastResult));
    service.updateCharacteristic(this.Characteristic.Brightness, this.predictedSolarLastResult ? this.predictedSolarLastResult.brightness : 1);
    const info = accessory.getService(this.Service.AccessoryInformation);
    if (info) info.setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting').setCharacteristic(this.Characteristic.Model, 'Predicted Solar').setCharacteristic(this.Characteristic.FirmwareRevision, '4.0.0');
    this.predictedSolarService = service;
    if (created) this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    else if (typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
  }

  startPredictedSolar() {
    const validation = this.predictedSolarValidation;
    if (!validation.enabled) { this.log.info('[PredictedSolar] disabled; no accessory and no network requests.'); return; }
    if (!validation.ok) { this.log.warn('[PredictedSolar] invalid configuration isolated; Modbus continues normally: %s', validation.reason); return; }
    try {
      const storagePath = this.api && this.api.user && typeof this.api.user.storagePath === 'function' ? this.api.user.storagePath() : '/var/lib/homebridge';
      this.predictedSolarController = new PredictedSolarController({
        config: this.config,
        log: this.log,
        storagePath,
        onObservationForecast: this.config.enableSolarObservation !== false ? (record) => {
          try { this.solarObservation?.forecast(record); } catch { /* Forecast observation is isolated. */ }
        } : undefined,
        onUpdate: (result) => {
          const forecastKwh = Number(result && result.kwh);
          const referenceKwh = Number(result && result.referenceKwh);
          const publishedBrightness = Number.isFinite(forecastKwh) && forecastKwh >= 0 && Number.isFinite(referenceKwh) && referenceKwh > 0
            ? Math.min(99, Math.max(1, Math.round((forecastKwh / referenceKwh) * 100)))
            : 1;
          this.predictedSolarLastResult = { ...result, brightness: publishedBrightness };
          this.rememberSolarForecast(result);
          if (this.predictedSolarService) {
            this.predictedSolarService.updateCharacteristic(this.Characteristic.On, true);
            this.predictedSolarService.updateCharacteristic(this.Characteristic.Brightness, publishedBrightness);
          }
          this.log.info('[PredictedSolar] Home publication forecast=%skWh reference=%skWh tile=%s%%', Number.isFinite(forecastKwh) ? forecastKwh.toFixed(2) : 'invalid', Number.isFinite(referenceKwh) ? referenceKwh.toFixed(2) : 'invalid', publishedBrightness);
        }
      });
      this.predictedSolarController.start();
    } catch (err) {
      this.log.warn('[PredictedSolar] startup isolated without failing child bridge: %s', err && err.message ? err.message : String(err));
    }
  }


  manualChargeAccessoryUUID() {
    return this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${MANUAL_CHARGE_ACCESSORY_ID}`);
  }

  ensureManualChargeCommandAccessory() {
    const uuid = this.manualChargeAccessoryUUID();
    let accessory = this.accessoryByUUID.get(uuid);

    if (!this.manualChargeAccessoryGateStatus.enabled) {
      if (accessory) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
        this.log.warn('Removed cached Manual Charge command accessory because the GivHome evidence accessory gate is disabled.');
      }
      this.log.warn('Manual Charge command accessory not registered: homeKitExposure=locked commandTiles=disabled liveWritesFromHomeKit=no');
      return;
    }

    const created = !accessory;
    if (!accessory) {
      accessory = new this.api.platformAccessory('Manual Charge', uuid);
      accessory.context.definitionId = MANUAL_CHARGE_ACCESSORY_ID;
      accessory.context.commandAccessory = true;
      this.accessoryByUUID.set(uuid, accessory);
      this.accessories.push(accessory);
    }

    accessory.context.definitionId = MANUAL_CHARGE_ACCESSORY_ID;
    accessory.context.commandAccessory = true;
    this.configureManualChargeCommandAccessory(accessory);

    if (created) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      this.log.warn('Registered GivHome evidence Manual Charge command accessory shell: liveWritesFromHomeKit=%s', this.manualChargeAccessoryGateStatus.liveWritesFromHomeKit ? 'yes' : 'no');
    } else {
      this.log.warn('GivHome evidence Manual Charge command accessory already registered: liveWritesFromHomeKit=%s', this.manualChargeAccessoryGateStatus.liveWritesFromHomeKit ? 'yes' : 'no');
    }

    const bindingPlan = buildManualChargeActualHomeKitBindingPlan(this.config, {
      startHmm: 1200,
      endHmm: 1201,
      powerPercent: 100,
      targetSoc: 100,
      originalStart: 0,
      originalEnd: 0
    });
    this.log.warn('%s', renderManualChargeActualHomeKitBindingPlanLine(bindingPlan));
  }


  applianceCommandUUID(kind) {
    return this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${APPLIANCE_COMMAND_ACCESSORY_PREFIX}:${kind}`);
  }

  eveHistoryUUID(kind) {
    return this.api.hap.uuid.generate(`${PLUGIN_NAME}:${this.name}:${EVE_HISTORY_ACCESSORY_PREFIX}:${kind}`);
  }

  ensureApplianceCommandAccessories() {
    const enabledCharge = this.applianceControl.features.chargeTiles;
    const enabledExport = this.applianceControl.features.exportTiles;
    const enabledPause = this.applianceControl.features.pauseTiles;
    const desired = new Set();
    const created = [];

    for (const tile of COMMAND_TILES) {
      const expose = (tile.family === 'charge' && enabledCharge) || (tile.family === 'export' && enabledExport) || (tile.family === 'pause' && enabledPause);
      const uuid = this.applianceCommandUUID(tile.kind);
      if (!expose) {
        const existing = this.accessoryByUUID.get(uuid);
        if (existing) {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existing]);
          this.accessoryByUUID.delete(uuid);
          this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
          this.log.warn('Removed GivHome evidence %s accessory because its feature gate is disabled.', tile.displayName);
        }
        continue;
      }
      desired.add(uuid);
      let accessory = this.accessoryByUUID.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory(tile.displayName, uuid);
        this.accessoryByUUID.set(uuid, accessory);
        this.accessories.push(accessory);
        created.push(accessory);
      }
      accessory.context.definitionId = `${APPLIANCE_COMMAND_ACCESSORY_PREFIX}:${tile.kind}`;
      accessory.context.commandAccessory = true;
      accessory.context.applianceCommandKind = tile.kind;
      accessory.displayName = tile.displayName;
      this.configureApplianceCommandAccessory(accessory, tile);
      if (!isNew && typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
      if (!isNew) {
        this.log.warn('GivHome evidence command accessory already registered: %s liveCapable=yes', tile.displayName);
      }
    }

    if (this.applianceControl.features.eveningExcessExport) {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.EVENING_EXCESS_EXPORT);
      let accessory = this.accessoryByUUID.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory('Excess Out', uuid);
        this.accessoryByUUID.set(uuid, accessory);
        this.accessories.push(accessory);
        created.push(accessory);
      }
      accessory.context.definitionId = `${APPLIANCE_COMMAND_ACCESSORY_PREFIX}:${COMMAND_KINDS.EVENING_EXCESS_EXPORT}`;
      accessory.context.commandAccessory = true;
      accessory.context.applianceCommandKind = COMMAND_KINDS.EVENING_EXCESS_EXPORT;
      accessory.displayName = 'Excess Out';
      this.configureEveningExcessExportAccessory(accessory);
      if (!isNew && typeof this.api.updatePlatformAccessories === 'function') this.api.updatePlatformAccessories([accessory]);
      if (!isNew) {
        this.log.warn('GivHome evidence Evening Excess Export accessory already registered: armed=%s', this.eveningExcessExportArmed ? 'yes' : 'no');
      }
    } else {
      const uuid = this.applianceCommandUUID(COMMAND_KINDS.EVENING_EXCESS_EXPORT);
      const existing = this.accessoryByUUID.get(uuid);
      if (existing) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existing]);
        this.accessoryByUUID.delete(uuid);
        this.accessories = this.accessories.filter((candidate) => candidate.UUID !== uuid);
        this.log.warn('Removed Evening Excess Export accessory because its GivHome command feature gate is disabled.');
      }
    }

    if (created.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, created);
      this.log.warn('Registered %s GivHome evidence appliance command accessor%s.', created.length, created.length === 1 ? 'y' : 'ies');
    }
  }

  configureApplianceCommandAccessory(accessory, tile) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Appliance Command')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '1.0.0');

    const service = accessory.getServiceById(this.Service.Switch, tile.kind) || accessory.addService(this.Service.Switch, tile.displayName, tile.kind);
    service.setCharacteristic(this.Characteristic.Name, tile.displayName);
    service.updateCharacteristic(this.Characteristic.On, false);
    this.applianceCommandServices.set(tile.kind, service);
    const onCharacteristic = service.getCharacteristic(this.Characteristic.On);
    if (typeof onCharacteristic.onGet === 'function') {
      onCharacteristic.onGet(() => Boolean(onCharacteristic.value));
    }
    if (typeof onCharacteristic.onSet === 'function') {
      onCharacteristic.onSet(async (value) => this.handleApplianceCommandSet(tile.kind, Boolean(value)));
    } else if (typeof onCharacteristic.on === 'function') {
      onCharacteristic.on('set', (value, callback) => {
        this.handleApplianceCommandSet(tile.kind, Boolean(value)).then(() => callback()).catch(callback);
      });
    }
  }

  configureEveningExcessExportAccessory(accessory) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Evening Excess Export')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '1.0.0');
    const service = accessory.getServiceById(this.Service.Switch, COMMAND_KINDS.EVENING_EXCESS_EXPORT)
      || accessory.addService(this.Service.Switch, 'Excess Out', COMMAND_KINDS.EVENING_EXCESS_EXPORT);
    service.setCharacteristic(this.Characteristic.Name, 'Excess Out');
    service.updateCharacteristic(this.Characteristic.On, Boolean(this.eveningExcessExportArmed));
    this.applianceCommandServices.set(COMMAND_KINDS.EVENING_EXCESS_EXPORT, service);
    const onCharacteristic = service.getCharacteristic(this.Characteristic.On);
    if (typeof onCharacteristic.onGet === 'function') {
      onCharacteristic.onGet(() => Boolean(onCharacteristic.value));
    }
    const handler = async (value) => {
      this.eveningExcessExportArmed = Boolean(value);
      service.updateCharacteristic(this.Characteristic.On, this.eveningExcessExportArmed);
      this.log.warn('Evening Excess Export %s from Apple Home: automaticMutationPath=%s', this.eveningExcessExportArmed ? 'armed' : 'disarmed', this.applianceControl.automaticMutationPath);
      if (this.eveningExcessExportArmed) this.allowStoppedOccurrence('Evening Excess Export');
      if (!this.eveningExcessExportArmed && this.currentControlOwner('export')?.source === 'Evening Excess Export') {
        await this.cleanupApplianceCommandFamily('export', 'Evening Excess Export disarmed');
      }
    };
    if (typeof onCharacteristic.onSet === 'function') onCharacteristic.onSet(handler);
    else if (typeof onCharacteristic.on === 'function') onCharacteristic.on('set', (value, callback) => handler(value).then(() => callback()).catch(callback));
  }

  configureOctopusFluxExportAccessory(accessory) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Octopus Flux Export')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '4.0.0');
    const service = accessory.getServiceById(this.Service.Switch, COMMAND_KINDS.OCTOPUS_FLUX_EXPORT)
      || accessory.addService(this.Service.Switch, 'Flux Out', COMMAND_KINDS.OCTOPUS_FLUX_EXPORT);
    service.setCharacteristic(this.Characteristic.Name, 'Flux Out');
    service.updateCharacteristic(this.Characteristic.On, Boolean(this.octopusFluxExportArmed));
    this.applianceCommandServices.set(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT, service);
    const onCharacteristic = service.getCharacteristic(this.Characteristic.On);
    if (typeof onCharacteristic.onGet === 'function') {
      onCharacteristic.onGet(() => Boolean(onCharacteristic.value));
    }
    const handler = async (value) => {
      this.octopusFluxExportArmed = Boolean(value);
      service.updateCharacteristic(this.Characteristic.On, this.octopusFluxExportArmed);
      this.log.warn('Octopus Flux Export %s from Apple Home: automaticMutationPath=%s', this.octopusFluxExportArmed ? 'armed' : 'disarmed', this.applianceControl.automaticMutationPath);
      if (this.octopusFluxExportArmed) this.allowStoppedOccurrence('Octopus Flux Export');
      if (!this.octopusFluxExportArmed && this.currentControlOwner('export')?.source === 'Octopus Flux Export') {
        await this.cleanupApplianceCommandFamily('export', 'Octopus Flux Export disarmed');
      }
    };
    if (typeof onCharacteristic.onSet === 'function') onCharacteristic.onSet(handler);
    else if (typeof onCharacteristic.on === 'function') onCharacteristic.on('set', (value, callback) => handler(value).then(() => callback()).catch(callback));
  }

  configureOctopusAgileOutgoingExportAccessory(accessory) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Octopus Agile Export')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '4.0.0');
    const service = accessory.getServiceById(this.Service.Switch, COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT)
      || accessory.addService(this.Service.Switch, 'Agile Out', COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT);
    service.setCharacteristic(this.Characteristic.Name, 'Agile Out');
    service.updateCharacteristic(this.Characteristic.On, Boolean(this.octopusAgileOutgoingExportArmed));
    this.applianceCommandServices.set(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT, service);
    const onCharacteristic = service.getCharacteristic(this.Characteristic.On);
    if (typeof onCharacteristic.onGet === 'function') {
      onCharacteristic.onGet(() => Boolean(onCharacteristic.value));
    }
    const handler = async (value) => {
      this.octopusAgileOutgoingExportArmed = Boolean(value);
      service.updateCharacteristic(this.Characteristic.On, this.octopusAgileOutgoingExportArmed);
      this.log.warn('Octopus Agile Export %s from Apple Home: autonomousExport=%s dryRun=%s automaticMutationPath=%s', this.octopusAgileOutgoingExportArmed ? 'armed' : 'disarmed', this.octopusAgileOutgoingExportArmed ? 'yes' : 'no', this.applianceControl.octopusAgileOutgoingDryRun ? 'yes' : 'no', this.applianceControl.automaticMutationPath);
      if (this.octopusAgileOutgoingExportArmed) this.allowStoppedOccurrence('Octopus Agile Export');
      if (!this.octopusAgileOutgoingExportArmed && this.currentControlOwner('export')?.source === 'Octopus Agile Export') {
        await this.cleanupApplianceCommandFamily('export', 'Octopus Agile Export disarmed');
      }
    };
    if (typeof onCharacteristic.onSet === 'function') onCharacteristic.onSet(handler);
    else if (typeof onCharacteristic.on === 'function') onCharacteristic.on('set', (value, callback) => handler(value).then(() => callback()).catch(callback));
  }

  createEveEnergyCharacteristics() {
    // Eve descriptors only. Do not subclass Homebridge/HAP Characteristic.
    // Constructing the custom subclass path can throw
    // "Class constructor Characteristic cannot be invoked without 'new'" on this host.
    // Construct the canonical HAP Characteristic base directly instead.
    return {
      Consumption: { name: 'Consumption', UUID: 'E863F10D-079E-48FF-8F27-9C2605A29F52', unit: 'W' },
      TotalConsumption: { name: 'Total Consumption', UUID: 'E863F10C-079E-48FF-8F27-9C2605A29F52', unit: 'kWh' },
      Voltage: { name: 'Voltage', UUID: 'E863F10A-079E-48FF-8F27-9C2605A29F52', unit: 'V' },
      Current: { name: 'Current', UUID: 'E863F126-079E-48FF-8F27-9C2605A29F52', unit: 'A' }
    };
  }

  getEveEnergyHistoryMeta(kind) {
    return ({
      solar: { kind: 'solar', displayName: 'Eve Solar History', valueKey: 'pvPowerW', description: 'Eve solar history' },
      import: { kind: 'import', displayName: 'Eve Import History', valueKey: 'gridImportPowerW', description: 'Eve import history' },
      export: { kind: 'export', displayName: 'Eve Export History', valueKey: 'gridExportPowerW', description: 'Eve export history' }
    })[kind] || null;
  }

  getDesiredEveEnergyHistoryKinds() {
    // Modbus already exposes PV telemetry on supported systems. Preserve the three deployed
    // pseudo-accessory identities to avoid another HomeKit identity migration.
    return ['solar', 'import', 'export'];
  }

  ensureEveHistoryAccessories() {
    if (!this.applianceControl.features.eveHistory) return;
    const created = [];
    for (const kind of this.getDesiredEveEnergyHistoryKinds()) {
      const meta = this.getEveEnergyHistoryMeta(kind);
      const uuid = this.eveHistoryUUID(kind);
      let accessory = this.accessoryByUUID.get(uuid);
      if (!accessory) {
        const category = this.api.hap.Categories && (this.api.hap.Categories.OUTLET || this.api.hap.Categories.SWITCH);
        accessory = new this.api.platformAccessory(meta.displayName, uuid, category);
        this.accessoryByUUID.set(uuid, accessory);
        this.accessories.push(accessory);
        created.push(accessory);
      }
      accessory.context.definitionId = `${EVE_HISTORY_ACCESSORY_PREFIX}:${kind}`;
      accessory.context.eveHistoryKind = kind;
      accessory.context.eveHistoryValueKey = meta.valueKey;
      accessory.displayName = meta.displayName;
      this.configureEveEnergyHistoryAccessorySafely(accessory, kind, meta.displayName);
    }
    if (created.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, created);
      this.log.info('[EveHistory] registered %s history accessor%s', created.length, created.length === 1 ? 'y' : 'ies');
    }

    // Restored platform accessories are already registered, so changing their
    // service/characteristic shape in memory is not enough. Explicitly publish the
    // reconfigured Modbus-owned Eve accessories back through Homebridge's platform API.
    // Newly-created accessories are persisted by registerPlatformAccessories above.
    const restored = this.getDesiredEveEnergyHistoryKinds()
      .map((kind) => this.accessoryByUUID.get(this.eveHistoryUUID(kind)))
      .filter((accessory) => accessory && !created.includes(accessory));
    if (restored.length > 0 && typeof this.api.updatePlatformAccessories === 'function') {
      this.api.updatePlatformAccessories(restored);
      this.log.info('[EveHistory] published updated service shape for %s restored history accessor%s', restored.length, restored.length === 1 ? 'y' : 'ies');
    }
  }

  configureEveEnergyHistoryAccessorySafely(accessory, kind, displayName) {
    try {
      this.configureEveEnergyHistoryAccessory(accessory, kind, displayName);
    } catch (err) {
      // Bridge containment is deliberate: Eve is optional monitoring. A malformed legacy cache
      // or history-store problem must not prevent the Modbus child bridge from starting.
      this.log.error('[EveHistory] accessory setup isolated without failing child bridge: kind=%s error=%s', kind, err && err.message ? err.message : String(err));
    }
  }

  configureEveEnergyHistoryAccessory(accessory, kind, displayName) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Eve History')
      .setCharacteristic(this.Characteristic.SerialNumber, `${this.inverterSerial || 'unconfirmed'}-${kind}`)
      .setCharacteristic(this.Characteristic.FirmwareRevision, '4.0.0');

    const service = accessory.getServiceById(this.Service.Outlet, kind)
      || accessory.addService(this.Service.Outlet, displayName, kind);
    service.setCharacteristic(this.Characteristic.Name, displayName);

    this.assertNoDuplicateEveEnergyCharacteristics(service, kind);
    this.prepareEveEnergyOutletService(service);
    service.getCharacteristic(this.Characteristic.On)
      .onGet(() => false)
      .onSet(async () => {});
    service.getCharacteristic(this.Characteristic.OutletInUse)
      .onGet(() => false);
    service.updateCharacteristic(this.Characteristic.On, false);
    service.updateCharacteristic(this.Characteristic.OutletInUse, false);
    this.ensureEveEnergyCharacteristics(service, kind);
    this.seedEveEnergyCharacteristics(service, kind);
    this.assertEveEnergyPublishedShape(service, kind);
    this.setupEveEnergyHistoryService(accessory, kind);
  }

  assertNoDuplicateEveEnergyCharacteristics(service, kind) {
    const wanted = new Set(Object.values(this.EveEnergyCharacteristic).map((C) => String(C.UUID).toUpperCase()));
    const counts = new Map();
    for (const characteristic of (Array.isArray(service.characteristics) ? service.characteristics : [])) {
      const uuid = String(characteristic && characteristic.UUID || '').toUpperCase();
      if (wanted.has(uuid)) counts.set(uuid, (counts.get(uuid) || 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
    if (duplicates.length) {
      throw new Error(`unsafe cached Eve characteristic duplication for ${kind}: ${duplicates.map(([uuid,count]) => `${uuid}x${count}`).join(',')}`);
    }
  }

  prepareEveEnergyOutletService(service) {
    // No optional-characteristic constructor registration. The four Eve
    // characteristics are attached as concrete base Characteristic instances by
    // getOrAddCharacteristic(), avoiding the failing custom subclass constructor path.
    return service;
  }

  getOrAddCharacteristic(service, descriptor) {
    if (!service || !descriptor) return null;
    const uuid = String(descriptor.UUID || '').toUpperCase();
    const existing = (Array.isArray(service.characteristics) ? service.characteristics : [])
      .find((characteristic) => String(characteristic && characteristic.UUID || '').toUpperCase() === uuid);
    if (existing) return existing;

    const Formats = (this.api && this.api.hap && this.api.hap.Formats) || this.Characteristic.Formats;
    const Perms = (this.api && this.api.hap && this.api.hap.Perms) || this.Characteristic.Perms;
    const props = {
      format: Formats.FLOAT,
      unit: descriptor.unit,
      minValue: 0,
      perms: [Perms.PAIRED_READ || Perms.READ, Perms.NOTIFY]
    };
    const characteristic = new this.Characteristic(descriptor.name, descriptor.UUID, props);
    characteristic.value = characteristic.getDefaultValue();
    service.addCharacteristic(characteristic);
    return characteristic;
  }

  assertEveEnergyPublishedShape(service, kind) {
    if (!service || !this.EveEnergyCharacteristic) return;
    const wanted = Object.values(this.EveEnergyCharacteristic)
      .map((CharacteristicClass) => String(CharacteristicClass.UUID || '').toUpperCase());
    const counts = new Map(wanted.map((uuid) => [uuid, 0]));
    for (const characteristic of (Array.isArray(service.characteristics) ? service.characteristics : [])) {
      const uuid = String(characteristic && characteristic.UUID || '').toUpperCase();
      if (counts.has(uuid)) counts.set(uuid, counts.get(uuid) + 1);
    }
    const bad = [...counts.entries()].filter(([, count]) => count !== 1);
    if (bad.length) {
      throw new Error(`Eve published characteristic shape invalid for ${kind}: ${bad.map(([uuid,count]) => `${uuid}x${count}`).join(',')}`);
    }
  }

  ensureEveEnergyCharacteristics(service, kind) {
    if (!service || !this.EveEnergyCharacteristic) return;
    const { Consumption, TotalConsumption, Voltage, Current } = this.EveEnergyCharacteristic;
    this.prepareEveEnergyOutletService(service);
    this.getOrAddCharacteristic(service, Consumption).onGet(() => this.getEveEnergyHistoryPower(kind));
    this.getOrAddCharacteristic(service, TotalConsumption).onGet(() => Math.max(0, Number((this.eveEnergyRuntimeTotalsKwh.get(kind) || 0).toFixed(3))));
    this.getOrAddCharacteristic(service, Voltage).onGet(() => Number(this.getEveEnergyVoltage().toFixed(1)));
    this.getOrAddCharacteristic(service, Current).onGet(() => this.getEveEnergyHistoryCurrent(kind));
  }

  seedEveEnergyCharacteristics(service, kind, model = null) {
    if (!service || !this.EveEnergyCharacteristic) return;
    const { Consumption, TotalConsumption, Voltage, Current } = this.EveEnergyCharacteristic;
    const power = this.getEveEnergyHistoryPower(kind, model);
    const totalKwh = this.eveEnergyRuntimeTotalsKwh.get(kind) || 0;
    this.getOrAddCharacteristic(service, Consumption).updateValue(Math.max(0, Number(power.toFixed ? power.toFixed(1) : power)));
    this.getOrAddCharacteristic(service, TotalConsumption).updateValue(Math.max(0, Number(totalKwh.toFixed(3))));
    this.getOrAddCharacteristic(service, Voltage).updateValue(Number(this.getEveEnergyVoltage(model).toFixed(1)));
    this.getOrAddCharacteristic(service, Current).updateValue(this.getEveEnergyHistoryCurrent(kind, model));
  }

  getEveEnergyVoltage(model = null) {
    const source = model || this.latestModel;
    const candidates = source ? [source.gridVoltageV, source.gridVoltage, source.acVoltageV, source.voltageV] : [];
    for (const value of candidates) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) return numeric;
    }
    return 230;
  }

  getEveEnergyHistoryPower(kind, model = null) {
    const meta = this.getEveEnergyHistoryMeta(kind);
    const source = model || this.latestModel;
    if (!meta || !source) return 0;
    const value = Number(source[meta.valueKey] || 0);
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
  }

  getEveEnergyHistoryCurrent(kind, model = null) {
    const voltage = this.getEveEnergyVoltage(model);
    if (!Number.isFinite(voltage) || voltage <= 0) return 0;
    return Number((this.getEveEnergyHistoryPower(kind, model) / voltage).toFixed(2));
  }

  createFilteredFakeGatoLogger() {
    if (this.filteredFakeGatoLogger) return this.filteredFakeGatoLogger;
    const shouldSuppress = (args) => /\*\*\s*Fakegato-history\s+read data from/i.test(args && args.length ? String(args[0]) : '');
    const wrap = (level) => (...args) => {
      if (shouldSuppress(args)) return;
      const target = typeof this.log[level] === 'function' ? this.log[level] : this.log.info;
      return target.apply(this.log, args);
    };
    this.filteredFakeGatoLogger = { info: wrap('info'), warn: wrap('warn'), error: wrap('error'), debug: wrap('debug'), log: wrap('info') };
    return this.filteredFakeGatoLogger;
  }

  setupEveEnergyHistoryService(accessory, kind) {
    if (!this.applianceControl.features.eveHistory || !this.FakeGatoHistoryService) {
      if (this.applianceControl.features.eveHistory && !this.FakeGatoHistoryService && !this._warnedMissingFakeGato) {
        this._warnedMissingFakeGato = true;
        this.log.error('[EveHistory] enabled but fakegato-history is unavailable; Eve history disabled without failing child bridge');
      }
      return null;
    }
    if (this.eveEnergyHistoryServices.has(kind)) return this.eveEnergyHistoryServices.get(kind);
    const fakeGatoLog = this.createFilteredFakeGatoLogger();
    accessory.log = fakeGatoLog;
    const service = accessory.getServiceById(this.Service.Outlet, kind);
    if (service) {
      this.prepareEveEnergyOutletService(service);
      this.ensureEveEnergyCharacteristics(service, kind);
      this.seedEveEnergyCharacteristics(service, kind);
      this.assertEveEnergyPublishedShape(service, kind);
    }
    try {
      const history = new this.FakeGatoHistoryService('energy', accessory, {
        size: this.eveEnergyHistorySize,
        storage: 'fs',
        disableRepeatLastData: false,
        log: fakeGatoLog
      });
      if (!history) throw new Error('fakegato constructor returned no history service');
      this.eveEnergyHistoryServices.set(kind, history);
      this.log.info('[EveHistory] fakegato enabled: kind=%s accessory=%s', kind, accessory.displayName || kind);
      return history;
    } catch (err) {
      this.log.error('[EveHistory] fakegato setup isolated without failing child bridge: kind=%s error=%s', kind, err && err.message ? err.message : String(err));
      return null;
    }
  }

  getStoragePath() {
    try {
      if (this.api && this.api.user && typeof this.api.user.storagePath === 'function') return this.api.user.storagePath();
    } catch { /* fall through */ }
    return process.cwd();
  }

  getEveEnergyTotalsStatePath() {
    const serial = String(this.inverterSerial || 'pending').replace(/[^a-z0-9._-]+/gi, '_');
    return path.join(this.getStoragePath(), `givhome_${serial}_eve_energy_totals.json`);
  }

  recoverEveEnergyTotalsFromFakegatoStorage() {
    const totals = {};
    const storagePath = this.getStoragePath();
    let files = [];
    try { files = fs.readdirSync(storagePath); } catch { return totals; }
    for (const kind of this.getDesiredEveEnergyHistoryKinds()) {
      const meta = this.getEveEnergyHistoryMeta(kind);
      const candidates = files.filter((file) => file.includes(meta.displayName) && file.endsWith('_persist.json'));
      for (const file of candidates) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(storagePath, file), 'utf8'));
          const history = Array.isArray(parsed && parsed.history) ? parsed.history : [];
          for (const entry of history) {
            const numeric = Number(entry && entry.totalConsumption);
            if (Number.isFinite(numeric) && numeric >= 0) totals[kind] = Math.max(totals[kind] || 0, numeric);
          }
        } catch { /* fakegato owns these files; ignore partial writes */ }
      }
    }
    return totals;
  }

  loadEveEnergyRuntimeTotals() {
    if (!this.applianceControl.features.eveHistory) return;
    const loaded = {};
    try {
      const statePath = this.getEveEnergyTotalsStatePath();
      if (fs.existsSync(statePath)) {
        const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const totals = parsed && parsed.totals && typeof parsed.totals === 'object' ? parsed.totals : {};
        for (const [kind, value] of Object.entries(totals)) {
          const numeric = Number(value);
          if (Number.isFinite(numeric) && numeric >= 0) loaded[kind] = numeric;
        }
      }
    } catch (err) {
      this.log.warn('[EveHistory] cumulative totals state load failed safely: %s', err && err.message ? err.message : String(err));
    }
    const recovered = this.recoverEveEnergyTotalsFromFakegatoStorage();
    for (const kind of this.getDesiredEveEnergyHistoryKinds()) {
      const best = Math.max(Number(loaded[kind] || 0), Number(recovered[kind] || 0));
      this.eveEnergyRuntimeTotalsKwh.set(kind, Number.isFinite(best) && best >= 0 ? best : 0);
    }
    this.persistEveEnergyRuntimeTotals();
  }

  persistEveEnergyRuntimeTotals() {
    if (!this.applianceControl.features.eveHistory) return;
    const totals = {};
    for (const [kind, value] of this.eveEnergyRuntimeTotalsKwh.entries()) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric >= 0) totals[kind] = Number(numeric.toFixed(6));
    }
    try {
      fs.writeFileSync(this.getEveEnergyTotalsStatePath(), JSON.stringify({
        version: '1.1.0-beta.24', updatedAt: new Date().toISOString(), totals
      }, null, 2));
    } catch (err) {
      this.log.warn('[EveHistory] cumulative totals persistence failed safely: %s', err && err.message ? err.message : String(err));
    }
  }

  updateEveEnergyHistoryAccessories(model = null) {
    if (!this.applianceControl.features.eveHistory) return;
    for (const kind of this.getDesiredEveEnergyHistoryKinds()) {
      const accessory = this.accessoryByUUID.get(this.eveHistoryUUID(kind));
      const service = accessory ? accessory.getServiceById(this.Service.Outlet, kind) : null;
      if (!service) continue;
      service.updateCharacteristic(this.Characteristic.On, false);
      service.updateCharacteristic(this.Characteristic.OutletInUse, false);
      this.seedEveEnergyCharacteristics(service, kind, model || this.latestModel);
    }
  }

  configureManualChargeCommandAccessory(accessory) {
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Manual Charge')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '1.0.0');

    const service = accessory.getService(this.Service.Switch) || accessory.addService(this.Service.Switch, 'Manual Charge');
    this.manualChargeSwitchService = service;
    accessory.displayName = 'Manual Charge';
    service.setCharacteristic(this.Characteristic.Name, 'Manual Charge');
    service.updateCharacteristic(this.Characteristic.On, false);

    if (!this.manualChargeAccessoryGateStatus.liveWriteGateSatisfied) {
      this.log.warn('Manual Charge command accessory service shell configured without live HomeKit Set handler: second gate not satisfied.');
      return;
    }

    const onCharacteristic = service.getCharacteristic(this.Characteristic.On);
    if (typeof onCharacteristic.onGet === 'function') {
      onCharacteristic.onGet(() => Boolean(onCharacteristic.value));
    }
    if (typeof onCharacteristic.onSet === 'function') {
      onCharacteristic.onSet(async (value) => this.handleManualChargeHomeKitSet(value));
    } else if (typeof onCharacteristic.on === 'function') {
      onCharacteristic.on('set', (value, callback) => {
        this.handleManualChargeHomeKitSet(value).then(() => callback()).catch(callback);
      });
    } else {
      this.log.error('Manual Charge command accessory could not bind HomeKit Set handler: unsupported HAP characteristic API.');
      return;
    }

    this.log.warn('Manual Charge HomeKit Set handler bound behind dual explicit gates: liveWritesFromHomeKit=yes automaticMutationPath=absent');
  }

  async handleManualChargeHomeKitSet(value) {
    if (!this.manualChargeAccessoryGateStatus.liveWriteGateSatisfied) {
      this.log.warn('Manual Charge HomeKit live write rejected because the GivHome evidence second gate is not satisfied');
      this.setManualChargeHomeKitState(false);
      return;
    }

    const desiredOn = value === true || value === 1;
    const requested = desiredOn ? 'on' : 'off';

    if (this.manualChargeCommandInFlight) {
      this.log.warn('Manual Charge HomeKit set coalesced: requested=%s inFlight=%s liveWritesFromHomeKit=yes automaticMutationPath=absent', requested, this.manualChargeCommandInFlight.kind);
      try {
        await this.manualChargeCommandInFlight.promise;
      } catch (err) {
        this.log.warn('Manual Charge HomeKit in-flight command ended uncertain before coalesced %s: %s', requested, err && err.message ? err.message : String(err));
      }
      if (!desiredOn) {
        await this.runManualChargeCommandSafely('cancel', () => this.cancelManualChargeFromHomeKit());
        this.setManualChargeHomeKitState(false);
        return;
      }
    }

    const kind = desiredOn ? 'start' : 'cancel';
    const promise = this.runManualChargeCommandSafely(kind, async () => {
      if (desiredOn) {
        await this.startManualChargeFromHomeKit();
        this.setManualChargeHomeKitState(true);
        return;
      }

      await this.cancelManualChargeFromHomeKit();
      this.setManualChargeHomeKitState(false);
    });

    this.manualChargeCommandInFlight = { kind, promise };
    try {
      await promise;
    } finally {
      if (this.manualChargeCommandInFlight && this.manualChargeCommandInFlight.promise === promise) {
        this.manualChargeCommandInFlight = null;
      }
    }
  }

  async runManualChargeCommandSafely(kind, fn) {
    try {
      await this.withManualChargeTransportGate(`Manual Charge HomeKit ${kind}`, fn);
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.log.warn('Manual Charge HomeKit %s failed without throwing to HomeKit: %s automaticMutationPath=absent', kind, message);
      try {
        await this.bestEffortManualChargeSafeState(`homekit-${kind}-failure`);
      } catch (cleanupErr) {
        this.log.warn('Manual Charge HomeKit %s cleanup uncertain: %s', kind, cleanupErr && cleanupErr.message ? cleanupErr.message : String(cleanupErr));
      }
      this.setManualChargeHomeKitState(false);
    }
  }

  async withManualChargeTransportGate(label, fn) {
    try { this.observeSolarControlChange?.(); } catch { /* Learning must never block a command. */ }
    const emergencyGeneration = this.emergencyGeneration || 0;
    const ticket = ++this.commandTransportSequence;
    const queuedAtMs = Date.now();
    const depthAtQueue = this.commandQueueDepth;
    this.commandQueueDepth += 1;
    this.commandIntentPending = true;
    this.commandPollHoldUntilMs = Math.max(this.commandPollHoldUntilMs, Date.now() + COMMAND_TRANSPORT_QUEUE_HOLD_MS);
    this.log.warn('GivHome evidence command queued: ticket=%s label=%s depthBefore=%s pollingHeld=yes queueHoldMs=%s automaticMutationPath=local-command-queue', ticket, label, depthAtQueue, COMMAND_TRANSPORT_QUEUE_HOLD_MS);

    const previous = this.commandQueueTail || Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      try {
        return await this.enterQueuedCommandTransportGate(label, async () => {
          if (label !== 'GivHome Emergency Stop' && (emergencyGeneration !== (this.emergencyGeneration || 0) || this.emergencyHeld())) throw new Error('command cancelled or held by Emergency Stop');
          return fn();
        }, ticket, queuedAtMs);
      } finally {
        this.commandQueueDepth = Math.max(0, this.commandQueueDepth - 1);
        this.commandIntentPending = this.commandQueueDepth > 0;
        if (!this.commandIntentPending && !this.commandTransportInFlight) {
          this.commandPollHoldUntilMs = Math.max(this.commandPollHoldUntilMs, Date.now() + 5000);
        }
      }
    });

    this.commandQueueTail = run.catch(() => undefined);
    return run;
  }

  async enterQueuedCommandTransportGate(label, fn, ticket, queuedAtMs) {
    const acquireStartedMs = Date.now();
    let nextDeferLogMs = acquireStartedMs;
    this.commandPollHoldUntilMs = Math.max(this.commandPollHoldUntilMs, Date.now() + COMMAND_TRANSPORT_QUEUE_HOLD_MS);

    while (this.pollInFlight || this.freeMeterPending || this.capabilityDiscoveryInFlight || this.commandTransportInFlight) {
      const waitedMs = Date.now() - acquireStartedMs;
      if (Date.now() >= nextDeferLogMs) {
        this.log.warn('GivHome evidence command deferred: ticket=%s label=%s waitedMs=%s pollInFlight=%s capabilityDiscoveryInFlight=%s commandTransportInFlight=%s automaticMutationPath=local-command-queue', ticket, label, waitedMs, this.pollInFlight ? 'yes' : 'no', this.capabilityDiscoveryInFlight ? 'yes' : 'no', this.commandTransportInFlight ? 'yes' : 'no');
        nextDeferLogMs = Date.now() + COMMAND_TRANSPORT_DEFER_LOG_MS;
      }
      if (waitedMs >= COMMAND_TRANSPORT_WAIT_TIMEOUT_MS) {
        throw new Error(`${label} queued transport timed out after ${waitedMs}ms waiting for direct Modbus transport idle`);
      }
      this.commandPollHoldUntilMs = Math.max(this.commandPollHoldUntilMs, Date.now() + COMMAND_TRANSPORT_QUEUE_HOLD_MS);
      await sleep(250);
    }

    this.commandTransportInFlight = true;
    this.commandPollHoldUntilMs = Date.now() + COMMAND_TRANSPORT_HOLD_MS;
    this.log.warn('GivHome evidence command started: ticket=%s label=%s queuedForMs=%s pollingHeld=yes holdMs=%s evidence=iOSLocalInverterTransportGate automaticMutationPath=local-command-queue', ticket, label, Date.now() - queuedAtMs, COMMAND_TRANSPORT_HOLD_MS);
    try {
      const result = await fn();
      this.log.warn('GivHome evidence command complete: ticket=%s label=%s result=success automaticMutationPath=local-command-queue', ticket, label);
      return result;
    } finally {
      this.commandPollHoldUntilMs = Date.now() + 5000;
      this.commandTransportInFlight = false;
      this.log.warn('GivHome evidence command released: ticket=%s label=%s pollingHoldAfterMs=5000 automaticMutationPath=local-command-queue', ticket, label);
      this.scheduleCommandTruthReconciliation('post-command', 5500);
    }
  }

  setManualChargeHomeKitState(value) {
    if (this.manualChargeSwitchService) {
      this.manualChargeSwitchService.updateCharacteristic(this.Characteristic.On, value === true);
    }
  }

  manualChargeClientOptions() {
    return {
      expectedSerial: this.config.marstekIntegrationEnabled === true ? this.inverterSerial : undefined,
      givLeaseOptions: this.marstekAioSession?.phase==='stopping'?{priority:100}:undefined,
      host: this.inverterHost,
      port: this.inverterPort,
      deviceAddress: this.deviceAddress,
      connectTimeoutMs: GENEROUS_CONNECT_TIMEOUT_MS,
      readTimeoutMs: GENEROUS_READ_RESPONSE_TIMEOUT_MS
    };
  }

  async readManualChargeCore() {
    const client = new DirectLocalReadOnlyClient(this.manualChargeClientOptions());
    const core = await client.readHoldingRegisters(94, 3);
    const powerTarget = await client.readHoldingRegisters(111, 6);
    return {
      HR94: core.values[0],
      HR95: core.values[1],
      HR96: core.values[2],
      HR111: powerTarget.values[0],
      HR116: powerTarget.values[5]
    };
  }

  async readManualChargeCoreWithRetry(label, attempts = COMMAND_RETRY_ATTEMPTS) {
    let lastErr = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await this.readManualChargeCore();
        if (attempt > 1) {
          this.log.warn('Manual Charge HomeKit retry recovered: phase=%s attempt=%s', label, attempt);
        }
        return result;
      } catch (err) {
        lastErr = err;
        this.log.warn('Manual Charge HomeKit retry: phase=%s attempt=%s result=fail error=%s', label, attempt, err && err.message ? err.message : String(err));
        await sleep(COMMAND_RETRY_GAP_MS);
      }
    }
    throw lastErr || new Error(`${label} failed`);
  }

  async startManualChargeFromHomeKit() {
    await this.startTimedChargeCommand({ kind: 'legacyManualCharge', displayName: 'Manual Charge', minutes: this.manualChargeCommandDurationMinutes });
    this.manualChargeOriginalSlot = this.applianceSnapshots.get('charge');
    this.scheduleApplianceCommandCleanup('legacyManualCharge', 'charge', this.manualChargeCommandDurationMinutes);
  }

  async cancelManualChargeFromHomeKit() {
    const owner = this.currentControlOwner('charge');
    if (owner?.kind === 'legacyManualCharge') await this.cleanupOwnedControl('charge', 'Manual Charge switched off', owner.id, true);
  }

  async bestEffortManualChargeSafeState(reason) {
    const owner = this.currentControlOwner('charge');
    if (owner?.kind === 'legacyManualCharge' && owner.phase !== 'active') await this.cleanupOwnedControl('charge', reason, owner.id);
  }

  async writeManualChargeRegisterWithRetry(register, value, label) {
    return this.writeManualChargeRegister(register, value, label);
  }

  async writeManualChargeRegister(register, value, label) {
    if (this.controlStorageFault) throw new Error('Control journal unavailable; no writes sent');
    if (this.emergencyHeld()) throw new Error('manual command held by Emergency Stop');
    const frame = buildOfflineWriteSingleRegisterFrame({
      deviceAddress: this.deviceAddress,
      register,
      value
    });
    const frameVerification = verifyOfflineWriteFrame(frame);
    if (!frameVerification.ok) {
      throw new Error(`${label} Function 06 frame verification failed before HomeKit live write`);
    }

    const writeResponse = await sendFunction06FrameOnce({
      host: this.inverterHost,
      port: this.inverterPort,
      responseTimeoutMs: 3000,
      enablePreSendGracefulContinuity: true,
      onPreSendContinuityEvent: (event) => {
        if (event.result === 'fail') {
          this.log.warn('Manual Charge HomeKit Graceful Continuity pre-send: phase=%s label=%s opportunity=%s result=fail error=%s noPayloadSent=yes', event.phase, label, event.opportunity, event.error || 'unknown');
        } else if (event.recovered) {
          this.log.warn('Manual Charge HomeKit Graceful Continuity pre-send recovered: label=%s opportunity=%s noPayloadSent=yes', label, event.opportunity);
        }
      },
      frame
    });

    if (!writeResponse.responseReceived) {
      this.log.warn('Manual Charge HomeKit Function 06 acknowledgement uncertain: label=%s payloadSent=%s postSendError=%s readbackReconciliation=required', label, writeResponse.payloadSent ? 'yes' : 'no', writeResponse.postSendError || 'none');
    }

    const client = new DirectLocalReadOnlyClient(Object.assign({}, this.manualChargeClientOptions(), {
      onGracefulContinuityEvent: (event) => {
        if (event.result === 'fail') {
          this.log.warn('Manual Charge HomeKit Graceful Continuity readback: label=%s register=HR%s opportunity=%s result=fail error=%s', label, register, event.opportunity, event.error || 'unknown');
        } else if (event.recovered) {
          this.log.warn('Manual Charge HomeKit Graceful Continuity readback recovered: label=%s register=HR%s opportunity=%s', label, register, event.opportunity);
        }
      }
    }));
    const readback = await client.readHoldingRegisters(register, 1);
    if (readback.values[0] !== value) {
      throw new Error(`${label} post-send readback reconciliation failed: requested=${value} readback=${readback.values[0]} noBlindResend=yes`);
    }
    this.log.warn('Manual Charge HomeKit Function 06 reconciled: label=%s HR%s=%s responseReceived=%s readback=verified physicalFlow=not-verified noBlindResend=yes', label, register, value, writeResponse.responseReceived ? 'yes' : 'no');
  }





  usesTimedSiteControl(tile) {
    return Boolean(this.config.marstekIntegrationEnabled && this.config.marstekSitePreviewEnabled &&
      (tile.family === 'charge' || tile.family === 'export'));
  }

  refreshTimedSiteTiles() {
    for (const tile of COMMAND_TILES) {
      if (!this.usesTimedSiteControl(tile) || !this.applianceCommandServices.has(tile.kind)) continue;
      const active = this.sitePreview.timedTileActive(tile.kind);
      if ((this.applianceCommandTruthCache.get(tile.kind) === true) !== active) {
        this.setApplianceCommandState(tile.kind, active);
      }
    }
  }

  handleTimedSiteSwitch(tile, value) {
    const site = this.sitePreview;
    if (!value) {
      if (site.state?.intent?.tileKind === tile.kind) site.endTimed('manual-cancel');
      return;
    }
    const now = Date.now();
    if (site.state?.intent?.tileKind === tile.kind && site.state.intent.deadlineMs > now) return;
    const context = this.marstekPolicyContext(now);
    if (context.externalOwner || context.automationHold || context.emergencyStop ||
        ['charge', 'export', 'pause'].some(family => this.currentControlOwner(family)) ||
        context.iogEnabled && (!require('./lib/marstek/priority-policy').iogCurrent(context, now) || context.iogActive)) {
      throw new Error('Timed site control is blocked by existing battery control');
    }
    const exporting = tile.family === 'export';
    const power = exporting ? this.buildExportPowerDecision(tile) : null;
    site.startTimed(tile, {
      target: exporting ? 0 : validPercentOrDefault(this.configuredChargeTarget, 100),
      aioFloor: exporting ? validPercentOrDefault(this.applianceControl.manualExportTargetSoc, 30) : undefined,
      aioLimitW: power ? power.requestedKw * 1000 : undefined
    });
  }

  async handleApplianceCommandSet(kind, value) {
    if (kind === COMMAND_KINDS.EVENING_EXCESS_EXPORT) return;
    const tile = getCommandTile(kind);
    if (!tile) return;
    if (this.usesTimedSiteControl(tile)) {
      try {
        if (value && !(tile.family === 'charge' ? this.applianceControl.features.chargeTiles : this.applianceControl.features.exportTiles)) return;
        this.handleTimedSiteSwitch(tile, value);
      } catch (error) {
        this.log.warn('GivHome %s could not start: %s', tile.displayName, error.message);
        throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
      return;
    }
    if (!value) {
      const owner = this.currentControlOwner(tile.family);
      const pauseMatch = tile.family === 'pause' && owner?.expected?.[318] === tile.pauseValue;
      if (owner && (owner.kind === tile.kind || pauseMatch)) {
        if (tile.family === 'pause') await this.cleanupManualPauseToEco(`${tile.displayName} switched off`);
        else await this.cleanupApplianceCommandFamily(tile.family, `${tile.displayName} switched off`, owner.id, true);
      } else this.log.info('GivHome %s Off: no matching action; existing controls preserved.', tile.displayName);
      return;
    }
    if (this.applianceCommandInFlight) {
      this.log.warn('GivHome command command rejected: %s requested while %s in flight', tile.displayName, this.applianceCommandInFlight);
      this.setApplianceCommandState(kind, false);
      return;
    }
    const featureEnabled = tile.family === 'charge' ? this.applianceControl.features.chargeTiles : (tile.family === 'export' ? this.applianceControl.features.exportTiles : this.applianceControl.features.pauseTiles);
    if (!featureEnabled) {
      this.log.warn('GivHome command command rejected: %s feature gate disabled', tile.displayName);
      this.setApplianceCommandState(kind, false);
      return;
    }
    this.applianceCommandInFlight = tile.kind;
    const priorAttempt = this.currentControlOwner(tile.family)?.attempt;
    try {
      await this.withManualChargeTransportGate(`GivHome command ${tile.displayName}`, async () => {
        if (tile.family === 'charge') {
          await this.startTimedChargeCommand(tile);
        } else if (tile.family === 'pause') {
          await this.startManualPauseCommand(tile);
        } else {
          await this.startTimedExportCommand(tile);
        }
      });
      this.setApplianceCommandState(kind, true);
      this.clearSiblingApplianceCommandStates(kind, tile.family);
      if (tile.family !== 'pause' && Number.isFinite(Number(tile.minutes))) this.scheduleApplianceCommandCleanup(tile.kind, tile.family, tile.minutes);
    } catch (err) {
      this.log.warn('GivHome command %s failed safely: %s', tile.displayName, err && err.message ? err.message : String(err));
      this.setApplianceCommandState(kind, false);
      try { if (this.currentControlOwner(tile.family)?.attempt !== priorAttempt) await this.cleanupApplianceCommandFamily(tile.family, `${tile.displayName} failed`); } catch (cleanupErr) { this.log.warn('GivHome command cleanup after %s failed/uncertain: %s', tile.displayName, cleanupErr && cleanupErr.message ? cleanupErr.message : String(cleanupErr)); }
    } finally {
      this.applianceCommandInFlight = null;
    }
  }

  setApplianceCommandState(kind, value) {
    this.applianceCommandTruthCache.set(kind, value === true);
    const service = this.applianceCommandServices.get(kind);
    if (service) service.updateCharacteristic(this.Characteristic.On, value === true);
  }

  clearSiblingApplianceCommandStates(activeKind, family) {
    for (const tile of COMMAND_TILES) {
      if (tile.family === family && tile.kind !== activeKind) this.setApplianceCommandState(tile.kind, false);
    }
  }

  scheduleApplianceCommandCleanup(kind, family, minutes) {
    const owner = this.currentControlOwner(family);
    if (!owner) return;
    if (this.applianceCommandTimers.has(kind)) clearTimeout(this.applianceCommandTimers.get(kind));
    this.controlTimerOwners ||= new Map(); this.controlTimerOwners.set(kind, owner.id);
    const timer = setTimeout(() => {
      if (this.applianceCommandTimers.get(kind) !== timer) return;
      this.applianceCommandTimers.delete(kind); this.controlTimerOwners.delete(kind);
      if (this.currentControlOwner(family)?.id !== owner.id) return;
      this.cleanupApplianceCommandFamily(family, `${kind} duration ended`, owner.id).then(result => {
        if (kind === COMMAND_KINDS.OCTOPUS_FLUX_EXPORT && result?.verified) this.markOctopusFluxExportCompleted('duration-ended-timer', new Date());
      }).catch(err => this.log.warn('GivHome cleanup retained for automatic recovery: %s', err.message));
    }, Math.max(1, minutes) * 60000 + 5000);
    timer.unref?.(); this.applianceCommandTimers.set(kind, timer);
  }

  stateFilePath(label) {
    const serial = safeStorageName(this.inverterSerial || 'pending');
    return `${process.cwd()}/givhome_modbus_${serial}_${label}.json`;
  }

  ceAcChargeSlotStatePath() {
    return this.stateFilePath('ce_ac_charge_slot_memory');
  }

  eveningExcessExportStatePath() {
    return this.stateFilePath('evening_excess_export_state');
  }

  octopusFluxExportStatePath() {
    return this.stateFilePath('octopus_flux_export_state');
  }

  isCeAcCoupledProfile() {
    return isCeAcCoupledSerial(this.inverterSerial);
  }

  persistCeAcChargeSlotSnapshot(snapshot, reason) {
    if (!this.isCeAcCoupledProfile() || !snapshot) return;
    const payload = {
      version: '1.0.0',
      stage: 'givhome-1.0.0-ce-ac-persistent-charge-slot-memory',
      serial: this.inverterSerial,
      capturedAt: new Date().toISOString(),
      reason: reason || 'temporary-charge-prestate',
      snapshot
    };
    try {
      saveJson(this.ceAcChargeSlotStatePath(), payload);
      this.ceAcChargeSlotMemory = payload;
      this.log.warn('GivHome evidence CE/AC charge-slot memory saved: HR94=%s HR95=%s HR96=%s HR111=%s HR116=%s reason=%s source=iOS-profile-router automaticMutationPath=absent', snapshot.HR94, snapshot.HR95, snapshot.HR96, snapshot.HR111, snapshot.HR116, payload.reason);
    } catch (err) {
      this.log.warn('GivHome evidence CE/AC charge-slot memory save failed: %s', err && err.message ? err.message : String(err));
    }
  }

  loadCeAcChargeSlotMemory() {
    const payload = loadJson(this.ceAcChargeSlotStatePath(), null);
    if (payload?.snapshot && payload.serial === this.inverterSerial) {
      this.ceAcChargeSlotMemory = payload;
      this.log.warn('GivHome evidence CE/AC charge-slot memory loaded: capturedAt=%s reason=%s automaticMutationPath=absent', payload.capturedAt || 'unknown', payload.reason || 'unknown');
    }
  }

  clearCeAcChargeSlotMemory() {
    this.ceAcChargeSlotMemory = null;
    try { fs.rmSync(this.ceAcChargeSlotStatePath(), { force: true }); } catch {}
  }

  persistEveningExcessExportMemory(slot, reason) {
    if (!slot) return;
    const payload = {
      version: '1.0.0',
      stage: 'givhome-1.0.0-evening-excess-export-recovery-repair',
      serial: this.inverterSerial,
      capturedAt: new Date().toISOString(),
      reason: reason || 'evening-excess-export-start',
      slot: {
        start: slot.start instanceof Date ? slot.start.toISOString() : slot.start,
        end: slot.end instanceof Date ? slot.end.toISOString() : slot.end,
        minutes: slot.minutes || slot.forceMinutes || null,
        profileKind: slot.profileKind || null,
        powerPercent: Number.isFinite(Number(slot.powerPercent)) ? Number(slot.powerPercent) : this.applianceControl.eveningExportPowerPercent,
        powerKw: Number.isFinite(Number(slot.powerKw)) ? Number(slot.powerKw) : this.applianceControl.eveningExportPowerKw,
        requestedPowerKw: Number.isFinite(Number(slot.requestedPowerKw)) ? Number(slot.requestedPowerKw) : this.applianceControl.eveningExportPowerKw,
        expectedGridExportKw: Number.isFinite(Number(slot.expectedGridExportKw)) ? Number(slot.expectedGridExportKw) : null,
        reserveSoc: slot.reserveSoc || this.applianceControl.eveningExportReserveSoc,
        source: slot.source || 'unknown'
      }
    };
    try {
      saveJson(this.eveningExcessExportStatePath(), payload);
      this.log.warn('GivHome evidence Evening Excess Export memory saved: start=%s end=%s reason=%s recovery=yes automaticMutationPath=absent', slot.start instanceof Date ? dateToDisplayHmm(slot.start) : String(slot.start || 'unknown'), slot.end instanceof Date ? dateToDisplayHmm(slot.end) : String(slot.end || 'unknown'), payload.reason);
    } catch (err) {
      this.log.warn('GivHome evidence Evening Excess Export memory save failed: %s', err && err.message ? err.message : String(err));
    }
  }

  loadEveningExcessExportMemory() {
    const payload = loadJson(this.eveningExcessExportStatePath(), null);
    if (!payload?.slot || payload.serial !== this.inverterSerial) return;
    const start = new Date(payload.slot.start);
    const end = new Date(payload.slot.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    this.activeExcessExportSlot = { ...payload.slot, start, end, recoveredFromMemory: true };
    if (end > new Date() && this.applianceControl.features.eveningExcessExport) this.eveningExcessExportArmed = true;
    this.log.warn('GivHome evidence Evening Excess Export memory loaded: start=%s end=%s activeNow=%s automaticMutationPath=absent', dateToDisplayHmm(start), dateToDisplayHmm(end), new Date() < end ? 'yes' : 'no');
  }

  clearEveningExcessExportMemory() {
    try { fs.rmSync(this.eveningExcessExportStatePath(), { force: true }); } catch {}
  }

  persistOctopusFluxExportMemory(slot, reason) {
    if (!slot) return;
    const payload = {
      version: '4.0.0',
      stage: 'givhome-v4-octopus-flux-export-observed-power-ratio-planner',
      serial: this.inverterSerial,
      capturedAt: new Date().toISOString(),
      reason: reason || 'octopus-flux-export-start',
      slot: {
        start: slot.start instanceof Date ? slot.start.toISOString() : slot.start,
        end: slot.end instanceof Date ? slot.end.toISOString() : slot.end,
        minutes: slot.minutes,
        profileKind: slot.profileKind,
        powerPercent: Number.isFinite(Number(slot.powerPercent)) ? Number(slot.powerPercent) : this.applianceControl.octopusFluxExportPowerPercent,
        powerKw: Number.isFinite(Number(slot.powerKw)) ? Number(slot.powerKw) : this.applianceControl.octopusFluxExportPowerKw,
        requestedPowerKw: Number.isFinite(Number(slot.requestedPowerKw)) ? Number(slot.requestedPowerKw) : this.applianceControl.octopusFluxExportPowerKw,
        effectivePlanningKw: Number.isFinite(Number(slot.effectivePlanningKw)) ? Number(slot.effectivePlanningKw) : this.applianceControl.maxBatteryExportPowerKw,
        expectedBatteryKwh: Number.isFinite(Number(slot.expectedBatteryKwh)) ? Number(slot.expectedBatteryKwh) : null,
        requestedEnergyBudgetKwh: Number.isFinite(Number(slot.requestedEnergyBudgetKwh || slot.expectedBatteryKwh)) ? Number(slot.requestedEnergyBudgetKwh || slot.expectedBatteryKwh) : null,
        effectivePhysicalKwhAtPlannedRuntime: Number.isFinite(Number(slot.effectivePhysicalKwhAtPlannedRuntime)) ? Number(slot.effectivePhysicalKwhAtPlannedRuntime) : null,
        observedBatteryKwh: Number.isFinite(Number(slot.observedBatteryKwh)) ? Number(slot.observedBatteryKwh) : 0,
        observedGridKwh: Number.isFinite(Number(slot.observedGridKwh)) ? Number(slot.observedGridKwh) : 0,
        reserveSoc: slot.reserveSoc || this.applianceControl.octopusFluxReserveSoc,
        reserveKwh: slot.reserveKwh,
        availableKwh: slot.availableKwh,
        powerRatioRegister: slot.powerRatioRegister || 'HR112',
        powerRatioAuthority: slot.powerRatioAuthority || 'write-readback-evidence-not-assumed-live-cap',
        source: slot.source || 'octopus-flux-peak-planner'
      }
    };
    try {
      saveJson(this.octopusFluxExportStatePath(), payload);
      this.log.warn('GivHome evidence Octopus Flux Export memory saved: start=%s end=%s reason=%s recovery=yes automaticMutationPath=absent', slot.start instanceof Date ? dateToDisplayHmm(slot.start) : String(slot.start || 'unknown'), slot.end instanceof Date ? dateToDisplayHmm(slot.end) : String(slot.end || 'unknown'), payload.reason);
    } catch (err) {
      this.log.warn('GivHome evidence Octopus Flux Export memory save failed: %s', err && err.message ? err.message : String(err));
    }
  }

  loadOctopusFluxExportMemory() {
    const payload = loadJson(this.octopusFluxExportStatePath(), null);
    if (!payload?.slot || payload.serial !== this.inverterSerial) return;
    const start = new Date(payload.slot.start);
    const end = new Date(payload.slot.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    this.activeOctopusFluxExportSlot = { ...payload.slot, start, end, recoveredFromMemory: true };
    this.octopusFluxExportObservedBatteryKwh = Number(payload.slot.observedBatteryKwh || 0);
    this.octopusFluxExportObservedGridKwh = Number(payload.slot.observedGridKwh || 0);
    this.octopusFluxExportLastObservedAtMs = 0;
    if (end > new Date() && this.applianceControl.features.octopusFluxExport) this.octopusFluxExportArmed = true;
    this.log.warn('GivHome evidence Octopus Flux Export memory loaded: start=%s end=%s activeNow=%s automaticMutationPath=absent', dateToDisplayHmm(start), dateToDisplayHmm(end), new Date() < end ? 'yes' : 'no');
  }

  clearOctopusFluxExportMemory() {
    this.octopusFluxExportActive = false;
    this.activeOctopusFluxExportSlot = null;
    this.octopusFluxExportObservedBatteryKwh = 0;
    this.octopusFluxExportObservedGridKwh = 0;
    this.octopusFluxExportLastObservedAtMs = 0;
    try { fs.rmSync(this.octopusFluxExportStatePath(), { force: true }); } catch {}
  }

  slotWindowFromHmm(startHmm, endHmm, now = new Date()) {
    const startMinutes = parseHmmIntegerToMinutes(startHmm);
    const endMinutes = parseHmmIntegerToMinutes(endHmm);
    if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) return null;
    const start = new Date(now);
    const end = new Date(now);
    start.setHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
    end.setHours(Math.floor(endMinutes / 60), endMinutes % 60, 0, 0);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    if (startMinutes > endMinutes) {
      if (nowMinutes >= startMinutes) end.setDate(end.getDate() + 1);
      else start.setDate(start.getDate() - 1);
    }
    return { start, end, startMinutes, endMinutes, durationMinutes: Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000)) };
  }

  eveningExportSlotWindowFromHmm(startHmm, endHmm, now = new Date()) {
    const startMinutes = parseHmmIntegerToMinutes(startHmm);
    const endMinutes = parseHmmIntegerToMinutes(endHmm);
    const eveningStartMinutes = clockTimeStringToMinutes(this.applianceControl.eveningExportStartTime);
    const cheapStartMinutes = clockTimeStringToMinutes(this.applianceControl.cheapStart);
    if (startMinutes === null || endMinutes === null || startMinutes === endMinutes || eveningStartMinutes === null || cheapStartMinutes === null) return null;

    const start = new Date(now);
    const end = new Date(now);
    start.setHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
    end.setHours(Math.floor(endMinutes / 60), endMinutes % 60, 0, 0);
    if (endMinutes <= startMinutes) end.setDate(end.getDate() + 1);

    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const eveningWindowCrossesMidnight = eveningStartMinutes > cheapStartMinutes;
    if (!eveningWindowCrossesMidnight) {
      if (nowMinutes < eveningStartMinutes && startMinutes >= eveningStartMinutes && endMinutes <= cheapStartMinutes) {
        start.setDate(start.getDate() - 1);
        end.setDate(end.getDate() - 1);
      }
    } else if (nowMinutes < cheapStartMinutes && startMinutes >= eveningStartMinutes) {
      start.setDate(start.getDate() - 1);
      end.setDate(end.getDate() - 1);
    }

    return { start, end, startMinutes, endMinutes, durationMinutes: Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000)) };
  }

  eveningExportSlotWindowFromPrestate(prestate, profileKind, now = new Date()) {
    if (profileKind === 'ch-aio') return this.eveningExportSlotWindowFromHmm(prestate?.HR291, prestate?.HR292, now);
    return this.eveningExportSlotWindowFromHmm(prestate?.HR56, prestate?.HR57, now);
  }

  sameSlotHmm(aStart, aEnd, bStart, bEnd) {
    if (!(aStart instanceof Date) || !(aEnd instanceof Date) || !(bStart instanceof Date) || !(bEnd instanceof Date)) return false;
    return dateToHmm(aStart) === dateToHmm(bStart) && dateToHmm(aEnd) === dateToHmm(bEnd);
  }

  slotWithinConfiguredEveningExportWindow(slotWindow) {
    if (!slotWindow) return false;
    const eveningStartMinutes = clockTimeStringToMinutes(this.applianceControl.eveningExportStartTime);
    const cheapStartMinutes = clockTimeStringToMinutes(this.applianceControl.cheapStart);
    if (eveningStartMinutes === null || cheapStartMinutes === null) return false;
    if (eveningStartMinutes <= cheapStartMinutes) {
      return slotWindow.startMinutes >= eveningStartMinutes && slotWindow.endMinutes <= cheapStartMinutes;
    }
    return slotWindow.startMinutes >= eveningStartMinutes || slotWindow.endMinutes <= cheapStartMinutes;
  }

  getEveningExcessExportMemorySlot() {
    const payload = loadJson(this.eveningExcessExportStatePath(), null);
    if (!payload?.slot || payload.serial !== this.inverterSerial) return null;
    const start = new Date(payload.slot.start);
    const end = new Date(payload.slot.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { ...payload.slot, start, end, reason: payload.reason || 'unknown' };
  }

  proveEveningExcessExportOwnership(truth, now = new Date()) {
    const owner = this.currentControlOwner('export');
    if (!owner || owner.source !== 'Evening Excess Export') return { owned: false, reason: 'no-durable-action-owner' };
    if (!require('./lib/control-state').sameValues(require('./lib/control-lifecycle').numeric(truth?.prestate || {}), owner.expected)) return { owned: false, reason: 'physical-settings-changed' };
    const slotWindow = truth?.eveningExportSlotWindow || this.eveningExportSlotWindowFromPrestate(truth?.prestate, truth?.profileKind, now);
    if (!truth?.enabled || !slotWindow) return { owned: false, reason: 'no-enabled-evening-slot' };

    const expectedDecision = this.buildExportPowerDecision(
      { displayName: 'Evening Excess Export' },
      {
        label: 'Evening Excess Export',
        powerKw: this.applianceControl.eveningExportPowerKw,
        powerPercent: this.applianceControl.eveningExportPowerPercent,
        exportFamily: 'evening-excess-export',
        exportSource: 'evening-excess-export-recovery-check'
      }
    );
    const hr112Matches = this.exportPowerMatchesDecision(truth.prestate?.HR112, expectedDecision, 1);

    if (this.activeExcessExportSlot?.start instanceof Date && this.activeExcessExportSlot?.end instanceof Date && this.sameSlotHmm(slotWindow.start, slotWindow.end, this.activeExcessExportSlot.start, this.activeExcessExportSlot.end)) {
      return { owned: true, reason: 'active-memory-match', expectedDecision, hr112Matches };
    }

    const persisted = this.getEveningExcessExportMemorySlot();
    if (persisted?.start instanceof Date && persisted?.end instanceof Date && this.sameSlotHmm(slotWindow.start, slotWindow.end, persisted.start, persisted.end)) {
      return { owned: true, reason: `persistent-memory-match:${persisted.reason || 'unknown'}`, expectedDecision, hr112Matches };
    }

    const durationMatches = durationMatchesMinutes(slotWindow.durationMinutes, this.applianceControl.eveningExportSlotMinutes, 2);
    const withinWindow = this.slotWithinConfiguredEveningExportWindow(slotWindow);
    const reserveMatches = truth.profileKind === 'ch-aio' && Number(truth.prestate?.HR293) === Number(this.applianceControl.eveningExportReserveSoc);
    if (truth.profileKind === 'ch-aio' && withinWindow && durationMatches && reserveMatches && hr112Matches) {
      return { owned: true, reason: 'ch-aio-configured-window-duration-reserve-power-match', expectedDecision, hr112Matches };
    }

    return { owned: false, reason: `unproved-ownership route=${truth.profileKind} withinWindow=${withinWindow ? 'yes' : 'no'} durationMatches=${durationMatches ? 'yes' : 'no'} reserveMatches=${reserveMatches ? 'yes' : 'no'} HR112=${truth.prestate?.HR112} expectedHR112=${expectedDecision.powerPercent} powerMatches=${hr112Matches ? 'yes' : 'no'}`, expectedDecision, hr112Matches };
  }


  async enforceEveningExcessExportPowerForOwnedSlot(truth, ownership, model, now = new Date()) {
    const decision = this.buildExportPowerDecision(
      { displayName: 'Evening Excess Export' },
      {
        label: 'Evening Excess Export',
        powerKw: this.applianceControl.eveningExportPowerKw,
        powerPercent: this.applianceControl.eveningExportPowerPercent,
        exportFamily: 'evening-excess-export',
        exportSource: 'evening-excess-export-recovery-repair'
      }
    );
    const expected = validPercentOrDefault(decision.powerPercent, this.applianceControl.eveningExportPowerPercent || 100);
    const actual = Number(truth?.prestate?.HR112);
    this.logExportPowerDecision(decision, expected, 'recovery-check');
    if (Number.isFinite(actual) && Math.abs(actual - expected) <= 1) {
      this.log.warn('GivHome evidence Evening Excess Export power recovery check: ownership=%s HR112=%s expectedHR112=%s action=preserve source=evening-excess-export-recovery-repair', ownership?.reason || 'unknown', actual, expected);
      return { repaired: false, expectedHR112: expected, actualHR112: actual, decision };
    }

    this.log.warn('GivHome evidence Evening Excess Export power repair required: ownership=%s HR112=%s expectedHR112=%s requestedExportKw=%s finalBatteryExportKw=%s source=evening-excess-export-recovery-repair', ownership?.reason || 'unknown', Number.isFinite(actual) ? actual : 'unknown', expected, decision.requestedKw, decision.estimatedBatteryKw);
    await this.withManualChargeTransportGate('GivHome evidence Evening Excess Export HR112 recovery repair', async () => {
      const { readNamespace, sameValues } = require('./lib/control-state');
      const owner = this.currentControlOwner('export');
      const fresh = await readNamespace(this.readHoldingRegisters.bind(this), this.controlProfile, 'export', 'EEE power ownership');
      if (!owner || owner.source !== 'Evening Excess Export' || !sameValues(fresh, owner.expected)) throw new Error('EEE power settings changed; no repair writes sent');
      owner.transitionFrom = { ...owner.expected }; owner.expected = { ...owner.expected, 112: expected }; owner.phase = 'starting'; this.saveControlLedger();
      await this.writeDirectRegister(112, expected, 'GivHome evidence EEE recovery repair HR112');
      const verified = await readNamespace(this.readHoldingRegisters.bind(this), this.controlProfile, 'export', 'EEE power verification');
      if (!sameValues(verified, owner.expected)) throw new Error('EEE power verification incomplete; recovery retained');
      this.finishControlActionStart('export');
    });
    const post = await this.readExportPrestate(truth?.profileKind || (this.isChAioProfile() ? 'ch-aio' : 'ce-ac'));
    if (Number(post.HR112) !== Number(expected)) {
      throw new Error(`Evening Excess Export HR112 repair failed: expected=${expected} actual=${post.HR112}`);
    }
    this.log.warn('GivHome evidence Evening Excess Export power repaired: HR112=%s expectedHR112=%s HR59=%s source=evening-excess-export-recovery-repair', post.HR112, expected, post.HR59);
    truth.prestate.HR112 = post.HR112;
    return { repaired: true, expectedHR112: expected, actualHR112: actual, decision };
  }



  pauseTruthFromPrestate(prestate, now = new Date()) {
    const mode = Number(prestate?.HR318 || 0);
    const active = [1, 2, 3].includes(mode);
    // GivHome 1.0.0: HR318-only pause control is retained without hidden pause timing writes.
    // HR319/HR320 are not required for Apple Home Pause tiles and are not used
    // to decide tile truth.  Apple Home automations own timing by switching the
    // tile On and Off; Off is Eco via HR318=0.
    return { mode, active, start: null, end: null, durationMinutes: active ? null : 0 };
  }

  setPauseTileStatesFromPrestate(prestate) {
    const truth = this.pauseTruthFromPrestate(prestate || { HR318: 0, HR319: 0, HR320: 0 });
    for (const tile of COMMAND_TILES.filter((t) => t.family === 'pause')) {
      this.setApplianceCommandState(tile.kind, Boolean(truth.active && Number(prestate?.HR318 || 0) === Number(tile.pauseValue)));
    }
  }

  async startManualPauseCommand(tile) {
    await this.verifyControlSupport('pause');
    const pauseModeValue = Number(tile.pauseValue || 0);
    if (![1, 2, 3].includes(pauseModeValue)) throw new Error(`pause start refused: unsupported mode for ${tile.displayName}`);
    const original = await this.readPausePrestate();
    await this.beginControlAction('pause', original, { 318: pauseModeValue }, { source: tile.displayName || 'Pause tile', kind: tile.kind, verifiedPauseProfile: this.controlProfile });
    this.manualPauseIntent = pauseModeValue;
    this.iogPauseSuppressedUntilMs = 0;
    this.log.warn('GivHome pause tile start executing: label=%s HR318=%s writePlan=HR318-only willNotWrite=HR319,HR320 previousHR318=%s previousHR319=%s previousHR320=%s offAction=Eco source=homekit-explicit', tile.displayName, pauseModeValue, original.HR318, original.HR319, original.HR320);
    await this.writeDirectRegister(318, pauseModeValue, `GivHome pause ${tile.kind} HR318 only`);
    const post = await this.readPausePrestate();
    if (Number(post.HR318) !== pauseModeValue) {
      throw new Error(`pause start readback mismatch: HR318=${post.HR318} expected=${pauseModeValue} HR319=${post.HR319} HR320=${post.HR320}`);
    }
    this.finishControlActionStart('pause');
    this.setPauseTileStatesFromPrestate(post);
    this.log.warn('GivHome pause tile active: label=%s HR318=%s HR319=%s HR320=%s timing=AppleHomeAutomation offAction=Eco writePlan=HR318-only source=homekit-explicit', tile.displayName, post.HR318, post.HR319, post.HR320);
  }

  async cleanupManualPauseToEco(reason) {
    const owner = this.currentControlOwner('pause');
    if (!owner) return;
    await this.cleanupApplianceCommandFamily('pause', reason, owner.id, true);
    this.manualPauseIntent = 0;
    this.setPauseTileStatesFromPrestate(await this.readPausePrestate());
  }

  slotTruthFromPrestate(prestate, startKey, endKey, enableKey, now = new Date()) {
    const enabled = Number(prestate?.[enableKey]) === 1;
    const window = this.slotWindowFromHmm(prestate?.[startKey], prestate?.[endKey], now);
    if (!enabled || !window) return { enabled, active: false, start: null, end: null, durationMinutes: 0 };
    const toleranceMs = 5 * 60000;
    const active = now.getTime() >= window.start.getTime() - toleranceMs && now.getTime() <= window.end.getTime() + toleranceMs;
    return { enabled, active, start: window.start, end: window.end, durationMinutes: window.durationMinutes };
  }

  beta9PerfNowMs() {
    return Number(process.hrtime.bigint()) / 1e6;
  }

  async beta9TimedHomeGet(label, fn) {
    const started = this.beta9PerfNowMs();
    try {
      const value = await fn();
      this.log.info('[Beta9Perf] homeGet label=%s durationMs=%s result=%s', label, (this.beta9PerfNowMs() - started).toFixed(1), value === true ? 'on' : 'off');
      return value;
    } catch (err) {
      this.log.warn('[Beta9Perf] homeGet label=%s durationMs=%s error=%s', label, (this.beta9PerfNowMs() - started).toFixed(1), err && err.message ? err.message : String(err));
      throw err;
    }
  }

  invalidateCommandTruthSnapshot(reason = 'live-write') {
    this.applianceCommandTruthSnapshot = null;
    this.applianceCommandTruthSnapshotAtMs = 0;
    this.log.info('GivHome evidence truth switch snapshot invalidated: reason=%s source=live-write-readback-cache-control', reason);
  }

  async readCommandTruthSnapshot(reason = 'homekit-onget', options = {}) {
    const perfStarted = this.beta9PerfNowMs();
    const forceFresh = options?.forceFresh === true;
    const nowMs = Date.now();
    if (!forceFresh && this.applianceCommandTruthSnapshot && nowMs - this.applianceCommandTruthSnapshotAtMs <= this.applianceCommandTruthSnapshotTtlMs) {
      this.log.info('[Beta9Perf] truthSnapshot reason=%s path=cache-hit ageMs=%s durationMs=%s', reason, nowMs - this.applianceCommandTruthSnapshotAtMs, (this.beta9PerfNowMs() - perfStarted).toFixed(1));
      return this.applianceCommandTruthSnapshot;
    }
    if (!forceFresh && this.applianceCommandTruthSnapshotInFlight) {
      const value = await this.applianceCommandTruthSnapshotInFlight;
      this.log.info('[Beta9Perf] truthSnapshot reason=%s path=join-inflight durationMs=%s', reason, (this.beta9PerfNowMs() - perfStarted).toFixed(1));
      return value;
    }
    if (!forceFresh && (this.pollInFlight || this.capabilityDiscoveryInFlight || this.commandTransportInFlight) && this.applianceCommandTruthSnapshot) {
      this.log.info('GivHome evidence truth switch snapshot reused: reason=%s ageMs=%s pollInFlight=%s capabilityDiscoveryInFlight=%s commandTransportInFlight=%s transportFanOut=no source=single-shared-register-snapshot', reason, nowMs - this.applianceCommandTruthSnapshotAtMs, this.pollInFlight ? 'yes' : 'no', this.capabilityDiscoveryInFlight ? 'yes' : 'no', this.commandTransportInFlight ? 'yes' : 'no');
      this.log.info('[Beta9Perf] truthSnapshot reason=%s path=transport-reuse ageMs=%s durationMs=%s', reason, nowMs - this.applianceCommandTruthSnapshotAtMs, (this.beta9PerfNowMs() - perfStarted).toFixed(1));
      return this.applianceCommandTruthSnapshot;
    }

    this.applianceCommandTruthSnapshotInFlight = (async () => {
      const snapshotStarted = this.beta9PerfNowMs();
      const timedRead = async (address, count, label) => {
        const started = this.beta9PerfNowMs();
        try {
          const value = await this.readHoldingRegisters(address, count, label);
          this.log.info('[Beta9Perf] truthRead label=%s address=%s count=%s durationMs=%s status=ok', label, address, count, (this.beta9PerfNowMs() - started).toFixed(1));
          return value;
        } catch (err) {
          this.log.warn('[Beta9Perf] truthRead label=%s address=%s count=%s durationMs=%s status=error error=%s', label, address, count, (this.beta9PerfNowMs() - started).toFixed(1), err && err.message ? err.message : String(err));
          throw err;
        }
      };
      const profileKind = this.isChAioProfile() ? 'ch-aio' : 'ce-ac';
      const chargeCore = await timedRead(94, 3, 'truth-switch-charge-core');
      const exportCore = await timedRead(56, 4, 'truth-switch-export-core');
      const exportPower = await timedRead(111, 6, 'truth-switch-export-power');
      const pauseCore = await timedRead(318, 3, 'truth-switch-pause-core');
      let slot8 = [null, null, null];
      let slot8Status = 'not-needed';
      if (profileKind === 'ch-aio') {
        try {
          slot8 = await timedRead(291, 3, 'truth-switch-export-slot8');
          slot8Status = 'ok';
        } catch (err) {
          slot8Status = 'failed';
          this.log.warn('GivHome evidence truth switch slot8 snapshot unavailable: reason=%s error=%s fallback=last-known-or-off transportFanOut=no', reason, err && err.message ? err.message : String(err));
        }
      }
      const snapshot = {
        capturedAtMs: Date.now(),
        reason,
        profileKind,
        charge: { HR94: chargeCore[0], HR95: chargeCore[1], HR96: chargeCore[2] },
        export: { HR56: exportCore[0], HR57: exportCore[1], HR59: exportCore[3], HR112: exportPower[1], HR291: slot8[0], HR292: slot8[1], HR293: slot8[2], slot8Status },
        pause: { HR318: pauseCore[0], HR319: pauseCore[1], HR320: pauseCore[2] }
      };
      this.applianceCommandTruthSnapshot = snapshot;
      this.applianceCommandTruthSnapshotAtMs = snapshot.capturedAtMs;
      const chargeWindowState = snapshot.charge.HR96 === 0 && (Number(snapshot.charge.HR94) !== 0 || Number(snapshot.charge.HR95) !== 0)
        ? 'stored-window-disabled'
        : (snapshot.charge.HR96 === 0 ? 'empty-disabled' : 'enabled');
      this.log.info('GivHome truth switch snapshot read: reason=%s profile=%s HR94=%s HR95=%s HR96=%s chargeWindowState=%s HR56=%s HR57=%s HR59=%s HR112=%s HR291=%s HR292=%s HR293=%s HR318=%s HR319=%s HR320=%s slot8Status=%s transportFanOut=no source=single-shared-register-snapshot', reason, profileKind, snapshot.charge.HR94, snapshot.charge.HR95, snapshot.charge.HR96, chargeWindowState, snapshot.export.HR56, snapshot.export.HR57, snapshot.export.HR59, snapshot.export.HR112, snapshot.export.HR291, snapshot.export.HR292, snapshot.export.HR293, snapshot.pause.HR318, snapshot.pause.HR319, snapshot.pause.HR320, slot8Status);
      this.log.info('[Beta9Perf] truthSnapshot reason=%s path=fresh-read durationMs=%s', reason, (this.beta9PerfNowMs() - snapshotStarted).toFixed(1));
      return snapshot;
    })();

    try {
      return await this.applianceCommandTruthSnapshotInFlight;
    } finally {
      this.applianceCommandTruthSnapshotInFlight = null;
    }
  }

  startCommandTruthReconciliation() {
    if (this.commandTruthReconcileStarted) return;
    this.commandTruthReconcileStarted = true;
    this.log.warn('GivHome command truth hybrid reconciliation started: HomeKitReads=cached-fast authoritativeBackground=yes intervalSeconds=%s startupDelayMs=%s source=single-shared-register-snapshot', Math.round(COMMAND_TRUTH_RECONCILE_INTERVAL_MS / 1000), COMMAND_TRUTH_RECONCILE_STARTUP_DELAY_MS);
    this.scheduleCommandTruthReconciliation('startup', COMMAND_TRUTH_RECONCILE_STARTUP_DELAY_MS);
    this.commandTruthReconcileTimer = setInterval(() => {
      this.scheduleCommandTruthReconciliation('periodic', 0);
    }, COMMAND_TRUTH_RECONCILE_INTERVAL_MS);
  }

  scheduleCommandTruthReconciliation(reason = 'scheduled', delayMs = 0) {
    if (this.commandTruthReconcileRetryTimer) return;
    this.commandTruthReconcileRetryTimer = setTimeout(() => {
      this.commandTruthReconcileRetryTimer = null;
      this.reconcileCommandTruthFromInverter(reason).catch((err) => {
        this.log.warn('GivHome command truth background reconciliation failed: reason=%s error=%s HomeKitReadsRemainCached=yes failClosed=no-write', reason, err && err.message ? err.message : String(err));
      });
    }, Math.max(0, Number(delayMs) || 0));
  }

  async reconcileCommandTruthFromInverter(reason = 'background') {
    if (this.commandTruthReconcileInFlight) return { status: 'in-flight' };
    if (this.pollInFlight || this.capabilityDiscoveryInFlight || this.commandTransportInFlight || this.manualChargeSupervisorInFlight || this.commandIntentPending || Date.now() < this.commandPollHoldUntilMs) {
      this.scheduleCommandTruthReconciliation(`${reason}-busy-retry`, COMMAND_TRUTH_RECONCILE_BUSY_RETRY_MS);
      return { status: 'deferred-busy' };
    }

    this.commandTruthReconcileInFlight = true;
    try {
      // Authoritative means a fresh inverter snapshot, never a cached truth snapshot.
      // Invalidate only after the transport is known idle so this cannot create command/poll fan-out.
      this.invalidateCommandTruthSnapshot(`background-reconcile-${reason}`);
      const snapshot = await this.readCommandTruthSnapshot(`background-reconcile-${reason}`);
      const now = new Date();
      const changed = [];
      const publish = (kind, value) => {
        const next = value === true;
        const previous = this.applianceCommandTruthCache.get(kind) === true;
        this.setApplianceCommandState(kind, next);
        if (previous !== next) changed.push(`${kind}:${previous ? 'on' : 'off'}->${next ? 'on' : 'off'}`);
      };

      const manualTruth = this.slotTruthFromPrestate(snapshot.charge, 'HR94', 'HR95', 'HR96', now);
      const manualValue = Boolean(manualTruth.enabled && manualTruth.active);
      const previousManual = this.applianceCommandTruthCache.get('Manual_Charge') === true;
      this.applianceCommandTruthCache.set('Manual_Charge', manualValue);
      this.setManualChargeHomeKitState(manualValue);
      if (previousManual !== manualValue) changed.push(`Manual_Charge:${previousManual ? 'on' : 'off'}->${manualValue ? 'on' : 'off'}`);

      for (const tile of COMMAND_TILES) {
        if (this.usesTimedSiteControl(tile)) {
          publish(tile.kind, this.sitePreview.timedTileActive(tile.kind));
          continue;
        }
        let value = false;
        if (tile.family === 'charge') {
          const truth = this.slotTruthFromPrestate(snapshot.charge, 'HR94', 'HR95', 'HR96', now);
          value = Boolean(truth.enabled && truth.active && durationMatchesMinutes(truth.durationMinutes, tile.minutes));
        } else if (tile.family === 'pause') {
          const truth = this.pauseTruthFromPrestate(snapshot.pause || { HR318: 0, HR319: 0, HR320: 0 }, now);
          value = Boolean(truth.active && Number(snapshot.pause?.HR318 || 0) === Number(tile.pauseValue));
        } else if (tile.family === 'export') {
          const truth = snapshot.profileKind === 'ch-aio'
            ? this.slotTruthFromPrestate(snapshot.export, 'HR291', 'HR292', 'HR59', now)
            : this.slotTruthFromPrestate(snapshot.export, 'HR56', 'HR57', 'HR59', now);
          value = Boolean(truth.enabled && truth.active && durationMatchesMinutes(truth.durationMinutes, tile.minutes));
        }
        publish(tile.kind, value);
      }

      // Automation tiles retain their existing ownership/armed semantics. A foreign live
      // export must never be claimed merely because HR59 is active.
      const exportTruth = snapshot.profileKind === 'ch-aio'
        ? this.slotTruthFromPrestate(snapshot.export, 'HR291', 'HR292', 'HR59', now)
        : this.slotTruthFromPrestate(snapshot.export, 'HR56', 'HR57', 'HR59', now);
      const excessMemoryActive = Boolean(this.activeExcessExportSlot?.end instanceof Date && now < this.activeExcessExportSlot.end);
      const fluxMemoryActive = Boolean(this.activeOctopusFluxExportSlot?.end instanceof Date && now < this.activeOctopusFluxExportSlot.end);
      const agileMemoryActive = Boolean(this.activeOctopusAgileOutgoingSlot?.end instanceof Date && now < this.activeOctopusAgileOutgoingSlot.end);
      if (this.applianceControl.features.eveningExcessExport) {
        publish(COMMAND_KINDS.EVENING_EXCESS_EXPORT, Boolean(this.eveningExcessExportArmed || excessMemoryActive || (exportTruth.enabled && exportTruth.active && this.activeExcessExportSlot)));
      }
      if (this.applianceControl.features.octopusFluxExport) {
        publish(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT, Boolean(this.octopusFluxExportArmed || fluxMemoryActive || (exportTruth.enabled && exportTruth.active && this.activeOctopusFluxExportSlot)));
      }
      if (this.applianceControl.features.octopusAgileOutgoingExport) {
        publish(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT, Boolean(this.octopusAgileOutgoingExportArmed || agileMemoryActive || (exportTruth.enabled && exportTruth.active && this.activeOctopusAgileOutgoingSlot)));
      }

      this.commandTruthReconcileLastSuccessAtMs = Date.now();
      this.log.info('GivHome command truth background reconciliation ok: reason=%s changed=%s HomeKitReads=cached-fast authoritativeBackground=yes writes=no source=single-shared-register-snapshot', reason, changed.length ? changed.join(',') : 'none');
      return { status: 'ok', changed, snapshot };
    } finally {
      this.commandTruthReconcileInFlight = false;
    }
  }

  async getManualChargeTruthState() {
    try {
      const snapshot = await this.readCommandTruthSnapshot('manual-charge-onget');
      const pre = snapshot.charge;
      const truth = this.slotTruthFromPrestate(pre, 'HR94', 'HR95', 'HR96');
      const value = Boolean(truth.enabled && truth.active);
      this.applianceCommandTruthCache.set('Manual_Charge', value);
      this.setManualChargeHomeKitState(value);
      this.log.info('GivHome evidence truth switch readback: kind=Manual_Charge HR94=%s HR95=%s HR96=%s active=%s source=single-shared-register-snapshot', pre.HR94, pre.HR95, pre.HR96, value ? 'yes' : 'no');
      return value;
    } catch (err) {
      const fallback = this.applianceCommandTruthCache.get('Manual_Charge') === true;
      this.log.warn('GivHome evidence truth switch readback failed: kind=Manual_Charge fallback=%s error=%s', fallback ? 'yes' : 'no', err && err.message ? err.message : String(err));
      return fallback;
    }
  }

  async getApplianceCommandTruthState(kind) {
    if (kind === COMMAND_KINDS.EVENING_EXCESS_EXPORT) return this.getEveningExcessExportTruthState();
    if (kind === COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT) return this.getOctopusAgileOutgoingTruthState();
    const tile = getCommandTile(kind);
    if (!tile) return false;
    if (this.usesTimedSiteControl(tile)) return this.sitePreview.timedTileActive(kind);
    try {
      const snapshot = await this.readCommandTruthSnapshot(`${kind}-onget`);
      let value = false;
      if (tile.family === 'charge') {
        const pre = snapshot.charge;
        const truth = this.slotTruthFromPrestate(pre, 'HR94', 'HR95', 'HR96');
        value = Boolean(truth.enabled && truth.active && durationMatchesMinutes(truth.durationMinutes, tile.minutes));
        this.log.info('GivHome truth switch readback: kind=%s family=charge HR94=%s HR95=%s HR96=%s duration=%s expected=%s active=%s source=single-shared-register-snapshot', kind, pre.HR94, pre.HR95, pre.HR96, truth.durationMinutes, tile.minutes, value ? 'yes' : 'no');
      } else if (tile.family === 'pause') {
        const pre = snapshot.pause || { HR318: 0, HR319: 0, HR320: 0 };
        const truth = this.pauseTruthFromPrestate(pre);
        value = Boolean(truth.active && Number(pre.HR318) === Number(tile.pauseValue));
        this.log.info('GivHome truth switch readback: kind=%s family=pause HR318=%s HR319=%s HR320=%s mode=%s active=%s source=single-shared-register-snapshot', kind, pre.HR318, pre.HR319, pre.HR320, truth.mode, value ? 'yes' : 'no');
      } else {
        const profileKind = snapshot.profileKind;
        const pre = snapshot.export;
        const truth = profileKind === 'ch-aio'
          ? this.slotTruthFromPrestate(pre, 'HR291', 'HR292', 'HR59')
          : this.slotTruthFromPrestate(pre, 'HR56', 'HR57', 'HR59');
        value = Boolean(truth.enabled && truth.active && durationMatchesMinutes(truth.durationMinutes, tile.minutes));
        this.log.info('GivHome evidence truth switch readback: kind=%s family=export route=%s start=%s end=%s HR59=%s HR112=%s duration=%s expected=%s active=%s source=single-shared-register-snapshot', kind, profileKind, profileKind === 'ch-aio' ? pre.HR291 : pre.HR56, profileKind === 'ch-aio' ? pre.HR292 : pre.HR57, pre.HR59, pre.HR112, truth.durationMinutes, tile.minutes, value ? 'yes' : 'no');
      }
      this.applianceCommandTruthCache.set(kind, value);
      return value;
    } catch (err) {
      const fallback = this.applianceCommandTruthCache.get(kind) === true;
      this.log.warn('GivHome evidence truth switch readback failed: kind=%s fallback=%s error=%s', kind, fallback ? 'yes' : 'no', err && err.message ? err.message : String(err));
      return fallback;
    }
  }

  async getEveningExcessExportTruthState() {
    if (!this.applianceControl.features.eveningExcessExport) return false;
    try {
      const snapshot = await this.readCommandTruthSnapshot('evening-excess-export-onget');
      const profileKind = snapshot.profileKind;
      const pre = snapshot.export;
      const truth = profileKind === 'ch-aio'
        ? this.slotTruthFromPrestate(pre, 'HR291', 'HR292', 'HR59')
        : this.slotTruthFromPrestate(pre, 'HR56', 'HR57', 'HR59');
      const memoryActive = Boolean(this.activeExcessExportSlot?.end instanceof Date && new Date() < this.activeExcessExportSlot.end);
      const value = Boolean(this.eveningExcessExportArmed || memoryActive || (truth.enabled && truth.active && this.activeExcessExportSlot));
      this.applianceCommandTruthCache.set(COMMAND_KINDS.EVENING_EXCESS_EXPORT, value);
      this.log.info('GivHome evidence truth switch readback: kind=Evening_Excess_Export armed=%s liveExportActive=%s memoryActive=%s HR59=%s HR112=%s value=%s source=single-shared-register-snapshot', this.eveningExcessExportArmed ? 'yes' : 'no', truth.active ? 'yes' : 'no', memoryActive ? 'yes' : 'no', pre.HR59, pre.HR112, value ? 'yes' : 'no');
      return value;
    } catch (err) {
      const fallback = this.eveningExcessExportArmed === true;
      this.log.warn('GivHome evidence truth switch readback failed: kind=Evening_Excess_Export fallback=%s error=%s', fallback ? 'yes' : 'no', err && err.message ? err.message : String(err));
      return fallback;
    }
  }

  async getOctopusFluxExportTruthState() {
    if (!this.applianceControl.features.octopusFluxExport) return false;
    try {
      const snapshot = await this.readCommandTruthSnapshot('octopus-flux-export-onget');
      const profileKind = snapshot.profileKind;
      const pre = snapshot.export;
      const truth = profileKind === 'ch-aio'
        ? this.slotTruthFromPrestate(pre, 'HR291', 'HR292', 'HR59')
        : this.slotTruthFromPrestate(pre, 'HR56', 'HR57', 'HR59');
      const memoryActive = Boolean(this.activeOctopusFluxExportSlot?.end instanceof Date && new Date() < this.activeOctopusFluxExportSlot.end);
      const value = Boolean(this.octopusFluxExportArmed || memoryActive || (truth.enabled && truth.active && this.activeOctopusFluxExportSlot));
      this.setApplianceCommandState(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT, value);
      this.log.info('GivHome evidence truth switch readback: kind=Octopus_Flux_Export armed=%s liveExportActive=%s memoryActive=%s HR59=%s HR112=%s value=%s source=single-shared-register-snapshot', this.octopusFluxExportArmed ? 'yes' : 'no', truth.active ? 'yes' : 'no', memoryActive ? 'yes' : 'no', pre.HR59, pre.HR112, value ? 'yes' : 'no');
      return value;
    } catch (err) {
      const fallback = this.octopusFluxExportArmed === true;
      this.log.warn('GivHome evidence Octopus Flux Export truth readback failed: %s fallback=%s', err && err.message ? err.message : String(err), fallback ? 'armed' : 'off');
      return fallback;
    }
  }

  async getOctopusAgileOutgoingTruthState() {
    if (!this.applianceControl.features.octopusAgileOutgoingExport) return false;
    try {
      const snapshot = await this.readCommandTruthSnapshot('octopus-agile-outgoing-onget');
      const profileKind = snapshot.profileKind;
      const pre = snapshot.export;
      const truth = profileKind === 'ch-aio'
        ? this.slotTruthFromPrestate(pre, 'HR291', 'HR292', 'HR59')
        : this.slotTruthFromPrestate(pre, 'HR56', 'HR57', 'HR59');
      const memoryActive = Boolean(this.activeOctopusAgileOutgoingSlot?.end instanceof Date && new Date() < this.activeOctopusAgileOutgoingSlot.end);
      const value = Boolean(this.octopusAgileOutgoingExportArmed || memoryActive || (truth.enabled && truth.active && this.activeOctopusAgileOutgoingSlot));
      this.setApplianceCommandState(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT, value);
      this.log.info('GivHome evidence truth switch readback: kind=Octopus_Agile_Outgoing armed=%s liveExportActive=%s memoryActive=%s HR59=%s HR112=%s value=%s dryRun=%s source=single-shared-register-snapshot', this.octopusAgileOutgoingExportArmed ? 'yes' : 'no', truth.active ? 'yes' : 'no', memoryActive ? 'yes' : 'no', pre.HR59, pre.HR112, value ? 'yes' : 'no', this.applianceControl.octopusAgileOutgoingDryRun ? 'yes' : 'no');
      return value;
    } catch (err) {
      const fallback = this.octopusAgileOutgoingExportArmed === true;
      this.log.warn('GivHome evidence Octopus Agile Export truth readback failed: %s fallback=%s', err && err.message ? err.message : String(err), fallback ? 'armed' : 'off');
      return fallback;
    }
  }

  async readCurrentExportTruth(now = new Date()) {
    const snapshot = await this.readCommandTruthSnapshot('evening-excess-export-recovery', { forceFresh: true });
    const profileKind = snapshot.profileKind;
    const pre = snapshot.export;
    const truth = profileKind === 'ch-aio'
      ? this.slotTruthFromPrestate(pre, 'HR291', 'HR292', 'HR59', now)
      : this.slotTruthFromPrestate(pre, 'HR56', 'HR57', 'HR59', now);
    const eveningExportSlotWindow = this.eveningExportSlotWindowFromPrestate(pre, profileKind, now);
    return { ...truth, profileKind, prestate: pre, eveningExportSlotWindow };
  }

  async recoverEveningExcessExportFromInverter(model, cheapState, now = new Date()) {
    if (this.currentControlOwner('export')?.source !== 'Evening Excess Export') return null;
    if (!this.applianceControl.features.eveningExcessExport || !this.eveningExcessExportArmed) return null;
    if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) return null;

    const nowMs = Date.now();
    const memoryActive = Boolean(this.activeExcessExportSlot?.end instanceof Date && now < this.activeExcessExportSlot.end);
    if (!memoryActive && this.lastEveningExcessExportRecoveryAttemptMs && nowMs - this.lastEveningExcessExportRecoveryAttemptMs < this.eveningExcessExportRecoveryBackoffMs) {
      return null;
    }
    this.lastEveningExcessExportRecoveryAttemptMs = nowMs;

    let truth;
    try {
      truth = await this.readCurrentExportTruth(now);
      if (this.eveningExcessExportRecoveryConsecutiveFailures > 0 || this.eveningExcessExportRecoveryBackoffMs !== this.eveningExcessExportRecoveryBaseBackoffMs) {
        this.log.info('GivHome evidence Evening Excess Export recovery readback recovered: previousFailures=%s nextRetrySeconds=%s transportFanOut=no source=single-shared-register-snapshot', this.eveningExcessExportRecoveryConsecutiveFailures, Math.round(this.eveningExcessExportRecoveryBaseBackoffMs / 1000));
      }
      this.eveningExcessExportRecoveryConsecutiveFailures = 0;
      this.eveningExcessExportRecoveryBackoffMs = this.eveningExcessExportRecoveryBaseBackoffMs;
      this.eveningExcessExportRecoveryFailedLast = false;
    } catch (err) {
      this.eveningExcessExportRecoveryFailedLast = true;
      this.eveningExcessExportRecoveryConsecutiveFailures += 1;
      const nextBackoff = Math.min(
        this.eveningExcessExportRecoveryMaxBackoffMs,
        this.eveningExcessExportRecoveryBaseBackoffMs * Math.pow(2, Math.max(0, this.eveningExcessExportRecoveryConsecutiveFailures - 1))
      );
      this.eveningExcessExportRecoveryBackoffMs = nextBackoff;
      this.log.warn('GivHome evidence Evening Excess Export recovery readback deferred: error=%s retryAfterSeconds=%s consecutiveFailures=%s transportFanOut=no source=single-shared-register-snapshot backoff=adaptive', err && err.message ? err.message : String(err), Math.round(this.eveningExcessExportRecoveryBackoffMs / 1000), this.eveningExcessExportRecoveryConsecutiveFailures);
      return null;
    }

    if (!truth.enabled) {
      if (this.activeExcessExportSlot?.end instanceof Date && now >= this.activeExcessExportSlot.end) {
        this.activeExcessExportSlot = null;
        this.excessEnergyExportActive = false;
        this.clearEveningExcessExportMemory();
        this.log.warn('GivHome evidence Evening Excess Export recovery: no enabled export slot; expired memory cleared automaticMutationPath=absent');
      }
      return null;
    }

    const cheapStart = getMergedCheapState(now, [], { cheapStart: this.applianceControl.eveningExportStartTime, cheapEnd: this.applianceControl.cheapStart, graceMinutes: 0 }, {}).cheapWindowEnd;
    const ownership = this.proveEveningExcessExportOwnership(truth, now);
    const interpretedEnd = truth.eveningExportSlotWindow?.end instanceof Date ? truth.eveningExportSlotWindow.end : truth.end;
    const stale = interpretedEnd instanceof Date && now > addMinutes(interpretedEnd, 1);

    if (truth.active && truth.end instanceof Date && cheapStart instanceof Date && truth.end <= cheapStart) {
      if (!ownership.owned) {
        this.log.warn('GivHome evidence Evening Excess Export active slot observed but not claimed: start=%s end=%s route=%s HR59=%s HR112=%s ownership=%s duplicateWrite=no preserve=yes', dateToDisplayHmm(truth.start), dateToDisplayHmm(truth.end), truth.profileKind, truth.prestate?.HR59, truth.prestate?.HR112, ownership.reason);
        return null;
      }
      let powerRepair;
      try {
        powerRepair = await this.enforceEveningExcessExportPowerForOwnedSlot(truth, ownership, model, now);
      } catch (err) {
        this.log.warn('GivHome evidence Evening Excess Export active slot recovery refused: start=%s end=%s route=%s ownership=%s repairFailed=yes error=%s preserve=yes noNewExportWrites=yes', dateToDisplayHmm(truth.start), dateToDisplayHmm(truth.end), truth.profileKind, ownership.reason, err && err.message ? err.message : String(err));
        return null;
      }
      const slot = {
        start: truth.start,
        end: truth.end,
        minutes: truth.durationMinutes,
        profileKind: truth.profileKind,
        recoveredFromInverter: true,
        powerPercent: powerRepair?.expectedHR112,
        powerKw: powerRepair?.decision?.estimatedBatteryKw,
        requestedPowerKw: powerRepair?.decision?.requestedKw,
        expectedGridExportKw: powerRepair?.decision?.expectedGridExportKw,
        reserveSoc: this.applianceControl.eveningExportReserveSoc,
        source: 'inverter-truth-recovered-and-power-enforced'
      };
      this.activeExcessExportSlot = slot;
      this.excessEnergyExportActive = true;
      this.persistEveningExcessExportMemory(slot, 'recovered-active-inverter-slot-power-enforced');
      this.setApplianceCommandState(COMMAND_KINDS.EVENING_EXCESS_EXPORT, true);
      this.log.warn('GivHome evidence Evening Excess Export active slot recovered: start=%s end=%s route=%s soc=%s ownership=%s HR59=%s HR112=%s expectedHR112=%s repaired=%s source=inverter-truth automaticMutationPath=%s', dateToDisplayHmm(truth.start), dateToDisplayHmm(truth.end), truth.profileKind, Number.isFinite(model?.socPercent) ? model.socPercent : 'unknown', ownership.reason, truth.prestate?.HR59, truth.prestate?.HR112, powerRepair?.expectedHR112, powerRepair?.repaired ? 'yes' : 'no', this.applianceControl.automaticMutationPath);
      return slot;
    }

    if (stale) {
      if (!ownership.owned) {
        this.log.warn('GivHome evidence Evening Excess Export stale export slot preserved: route=%s start=%s end=%s HR59=%s ownership=%s cleanup=no preserveNonEeeSlot=yes', truth.profileKind, truth.eveningExportSlotWindow ? dateToDisplayHmm(truth.eveningExportSlotWindow.start) : dateToDisplayHmm(truth.start), truth.eveningExportSlotWindow ? dateToDisplayHmm(truth.eveningExportSlotWindow.end) : dateToDisplayHmm(truth.end), truth.prestate?.HR59, ownership.reason);
        return null;
      }
      const cleanupSnapshot = { ...truth.prestate, profileKind: truth.profileKind, source: 'Evening Excess Export stale-slot cleanup eee-managed' };
      this.log.warn('GivHome evidence Evening Excess Export stale-slot cleanup queued: route=%s start=%s end=%s HR59=%s ownership=%s currentTime=%s outsideActiveWindow=yes automaticMutationPath=%s', truth.profileKind, truth.eveningExportSlotWindow ? dateToDisplayHmm(truth.eveningExportSlotWindow.start) : dateToDisplayHmm(truth.start), truth.eveningExportSlotWindow ? dateToDisplayHmm(truth.eveningExportSlotWindow.end) : dateToDisplayHmm(truth.end), truth.prestate?.HR59, ownership.reason, dateToDisplayHmm(now), this.applianceControl.automaticMutationPath);
      await this.withManualChargeTransportGate('GivHome Evening Excess Export stale-slot cleanup', async () => {
        await this.cleanupEveningExcessExportNeutralised(cleanupSnapshot, 'Evening Excess Export stale-slot cleanup');
      });
      return { staleCleanup: true, ownership: ownership.reason };
    }

    return null;
  }

  async cleanupApplianceCommandFamily(family, reason, expectedOwnerId, userRequested = false) {
    if (!['charge', 'export', 'pause'].includes(family)) return;
    const owner = this.currentControlOwner(family);
    if (!owner || expectedOwnerId && owner.id !== expectedOwnerId) return { noOwner: true };
    return this.withManualChargeTransportGate(`GivHome command ${family} cleanup`, async () => {
      const result = await this.cleanupOwnedControl(family, reason, owner.id, userRequested);
      if (result.verified || result.superseded) for (const tile of COMMAND_TILES.filter(t => t.family === family)) this.setApplianceCommandState(tile.kind, false);
      return result;
    });
  }

  async readHoldingRegisters(start, count, label = '') {
    const client = new DirectLocalReadOnlyClient(Object.assign({}, this.manualChargeClientOptions(), {
      onGracefulContinuityEvent: (event) => {
        if (event.result === 'fail' && this.advancedDiagnostics) {
          this.logGracefulContinuityReadbackFailure(label, event);
        }
      }
    }));
    const result = await client.readHoldingRegisters(start, count);
    if (result.inverterSerial !== this.inverterSerial) {
      throw new Error('Control readback identity does not match the configured inverter');
    }
    return result.values;
  }

  async readControlIdentity() {
    const client = new DirectLocalReadOnlyClient(this.manualChargeClientOptions());
    const model = await client.readHoldingRegisters(0, 1);
    const firmware = await client.readHoldingRegisters(21, 1);
    if (model.inverterSerial !== this.inverterSerial || firmware.inverterSerial !== this.inverterSerial) {
      throw new Error('Control identity does not match the configured inverter; no writes sent');
    }
    return { serial: model.inverterSerial, modelCode: model.values?.length === 1 ? model.values[0] : null,
      armFirmware: firmware.values?.length === 1 ? firmware.values[0] : null };
  }

  async verifyControlSupport(family, { cleanup = false } = {}) {
    if (!cleanup && !this.applianceControl.masterGateSatisfied) throw new Error('Appliance control is disabled');
    if (!cleanup && this.isCeAcCoupledProfile() && !this.applianceControl.features.ceAcCoupledLiveWrites) {
      throw new Error('CE/AC control is explicitly disabled in configuration');
    }
    const identity = await this.readControlIdentity();
    const capabilities = recogniseControlCapabilities(identity);
    if (identity.serial !== this.inverterSerial || !capabilities.commandSupported) {
      throw new Error('Control requires matching inverter identity, supported model and firmware; no writes sent');
    }
    const profile = recognisedControlProfile(this.inverterSerial, capabilities);
    // Old journals may hold a pause acquired by an earlier release. Permit only
    // its verified cleanup; optional pause support is never created by a UI flag.
    const legacyPause = Boolean(this.currentControlOwner('pause') || this.controlLedger?.deferred.some(item => item.family === 'pause'));
    if (legacyPause) profile.pause = true;
    if (family === 'pause' && !capabilities.pause.mode && !(cleanup && legacyPause)) {
      throw new Error('Pause control is not supported by this model/firmware; charging remains available');
    }
    this.controlCapabilities = capabilities;
    this.controlProfile = profile;
    if (this.controlLedger && JSON.stringify(this.controlLedger.identity) !== JSON.stringify(identity)) {
      this.controlLedger.identity = identity; this.saveControlLedger();
    }
    this.log.info('GivHome control preflight: family=%s model=%s layout=%s slots=%s pauseMode=%s pauseTimes=%s power=HR%s/HR%s additionalAcLimitWrites=no identity=matched',
      family, identity.modelCode.toString(16), capabilities.slots.layout, capabilities.slots.count,
      capabilities.pause.mode, capabilities.pause.times, capabilities.power.charge, capabilities.power.discharge);
  }

  logGracefulContinuityReadbackFailure(label, event) {
    const key = `${label || 'unlabelled'}:${event.phase || 'unknown'}:${event.opportunity || 'unknown'}:${event.error || 'unknown'}`;
    const nowMs = Date.now();
    const lastMs = this.readbackContinuityLogState.get(key) || 0;
    if (lastMs && nowMs - lastMs < this.readbackContinuityLogIntervalMs) return;
    this.readbackContinuityLogState.set(key, nowMs);
    this.log.warn('GivHome command readback Graceful Continuity: label=%s phase=%s opportunity=%s result=fail error=%s throttled=yes nextLogAfterSeconds=%s', label, event.phase, event.opportunity, event.error || 'unknown', Math.round(this.readbackContinuityLogIntervalMs / 1000));
  }

  async readPowerUpMeter() {
    // The same direct inverter frame as Homebridge, without publishing it
    // as a new IOG or Wallbox observation. Serial must match on every read.
    const client = new DirectLocalReadOnlyClient({
      ...this.manualChargeClientOptions(), expectedSerial:this.inverterSerial,
      adapterSerial:DEFAULT_ADAPTER_SERIAL,connectTimeoutMs:1500,readTimeoutMs:2500
    });
    const response=await client.readInputRegisters(INPUT_REGISTER_TELEMETRY_START, INPUT_REGISTER_TELEMETRY_COUNT);
    const raw=decodeInputRegisters0To60(response.values);
    return {serial:response.inverterSerial,grid:raw.gridSignedPowerW,load:raw.loadPowerW,
      battery:raw.batterySignedPowerW,soc:raw.socPercent};
  }

  async readChargePrestate(withAcRate = Number.isInteger(this.currentControlOwner('charge')?.before?.[313]), freeCore = false) {
    const chargeTargetEnable = await this.readHoldingRegisters(20, 1, 'charge-target-enable');
    // One coherent CH core bank for Free. Keep the original reads on other paths.
    let bank;
    if(freeCore && this.isChAioProfile()){
      try {
        const block=await this.readHoldingRegisters(94,23,'power-up-core');
        if(block?.length===23)bank=block;
      } catch(err) {
        if (err?.code!=='ILLEGAL_DATA_ADDRESS')throw err;
      }
    }
    const core = bank || await this.readHoldingRegisters(94, 3, 'charge-core');
    const powerTarget = bank ? bank.slice(17,23) : await this.readHoldingRegisters(111, 6, 'charge-power-target');
    let slot1Target = null;
    if (this.isChAioProfile()) {
      try {
        slot1Target = (await this.readHoldingRegisters(242, 1, 'charge-slot1-target-diagnostic'))[0];
      } catch (err) {
        this.log.warn('GivHome AC charge target reconciliation: HR242 diagnostic read failed profile=ch-aio error=%s action=continue-established-HR20-HR116-only', err && err.message ? err.message : String(err));
      }
    }
    const rate = withAcRate ? { HR313: (await this.readHoldingRegisters(313, 1, 'overnight AC charge rate'))[0] } : {};
    return { HR20: chargeTargetEnable[0], HR94: core[0], HR95: core[1], HR96: core[2], HR111: powerTarget[0], HR116: powerTarget[5], HR242: slot1Target, ...rate };
  }

  async readPausePrestate() {
    const mode = await this.readHoldingRegisters(318, 1, 'pause-mode');
    const times = this.controlProfile?.pauseTimes ? await this.readHoldingRegisters(319, 2, 'pause-window') : [null, null];
    return { HR318: mode[0], HR319: times[0], HR320: times[1] };
  }

  async verifyOwnedCeIogPause(end, { dischargeObserved = false } = {}) {
    const owner = this.currentControlOwner('pause');
    if (owner?.source !== 'Intelligent Octopus Go Home Battery Protection' || owner.phase !== 'active') return false;
    await this.verifyControlSupport('pause');
    const { HR318 } = await this.readPausePrestate();
    if (HR318 !== owner.expected[318]) {
      // A mode change has no ownership marker on the inverter. Preserve it.
      // Suppress reacquisition for this dispatch, including after restart.
      this.rememberStoppedOccurrence(owner.occurrence);
      this.retireControlOwner('pause', owner.id, 'superseded');
      this.log.warn('GivHome CE IOG protection lost: HR318=%s expected=%s action=preserve-observed-mode', HR318, owner.expected[318]);
      return false;
    }
    if (owner.endAtMs !== end.getTime()) {
      owner.endAtMs = end.getTime();
      owner.occurrence = this.controlOccurrence(owner.source, new Date(), end);
      this.saveControlLedger();
      this.autoChargeProtectedUntilMs = owner.endAtMs;
    }
    if (dischargeObserved) this.log.warn('GivHome CE IOG HR318 verified but battery discharge is still reported; effective protection unconfirmed');
    return !dischargeObserved;
  }

  async startIogPauseProtectionCommand(options = {}) {
    await this.verifyControlSupport('pause');
    if (this.controlProfile.kind === 'ce-ac-coupled' && (this.currentControlOwner('charge') || this.currentControlOwner('export'))) {
      this.log.warn('GivHome CE IOG pause deferred: an owned charge or export is still active');
      return false;
    }
    const mode = String(options.mode || this.applianceControl.iogHomeBatteryProtectionMode || 'pauseDischarge');
    // Preserve the requested charge pause while also protecting the AIO from discharge.
    const aioPauseBoth = this.controlProfile.kind === 'ch-aio' && mode === 'pauseCharge';
    const modeText = aioPauseBoth ? 'Pause Both' : this.applianceControl.iogHomeBatteryProtectionModeText || mode;
    const pauseModeValue = options.label==='Wallbox protection' ? 2 : aioPauseBoth ? 3 : Number(this.applianceControl.iogHomeBatteryProtectionPauseValue || 0);
    if (![1, 2, 3].includes(pauseModeValue)) throw new Error(`pause protection refused: unsupported pause mode ${mode}`);
    const end = options.endDate instanceof Date ? options.endDate : null;
    const original = await this.readPausePrestate();
    if(options.label==='Wallbox protection'){
      if(original.HR318!==0)return false;
      const timed=require('./lib/wallbox-pause');
      const window=timed.windowFor(this.controlProfile,original,+end,Date.now());
      if(window)return timed.start(this,original,end,window);
      if(this.controlProfile.pauseTimes&&original.HR319===0&&original.HR320===0)return false;
    }
    if ([1, 2, 3].includes(Number(original.HR318)) && Number(original.HR318) !== pauseModeValue && (this.manualPauseIntent || this.controlProfile.kind === 'ce-ac-coupled' && !this.currentControlOwner('pause'))) {
      this.log.warn('GivHome Intelligent Octopus Go pause protection preserved manual pause: requestedMode=%s currentHR318=%s manualPauseIntent=%s source=iog-home-battery-protection', modeText, original.HR318, this.manualPauseIntent);
      return false;
    }
    await this.beginControlAction('pause', original, { 318: pauseModeValue }, { source: options.label || 'Intelligent Octopus Go Home Battery Protection', end });
    this.log.warn('GivHome Intelligent Octopus Go pause protection start executing: mode=%s HR318=%s writePlan=HR318-only willNotWrite=HR319,HR320 currentHR318=%s currentHR319=%s currentHR320=%s source=iog-home-battery-protection automaticMutationPath=%s', modeText, pauseModeValue, original.HR318, original.HR319, original.HR320, this.applianceControl.automaticMutationPath);
    await this.writeDirectRegister(318, pauseModeValue, `GivHome IOG pause HR318 only ${mode}`);
    const post = await this.readPausePrestate();
    if (post.HR318 !== pauseModeValue) {
      throw new Error(`pause protection readback mismatch: HR318=${post.HR318} expected=${pauseModeValue} HR319=${post.HR319} HR320=${post.HR320}`);
    }
    this.finishControlActionStart('pause');
    this.log.warn('GivHome Intelligent Octopus Go pause register verified: mode=%s HR318=%s HR319=%s HR320=%s protectedUntil=%s slotPolicy=reactive-live-Octopus-poll writePlan=HR318-only returnToPreviousPauseStateAfterWindow=yes', modeText, post.HR318, post.HR319, post.HR320, end ? dateToDisplayHmm(end) : 'live-poll');
    return true;
  }

  async cleanupPauseFromSnapshot(snapshot, reason) {
    await this.cleanupOwnedControl('pause', reason, snapshot?.controlActionId);
    return this.readPausePrestate();
  }

  async readExportPrestate(profileKind = 'ch-aio') {
    const core = await this.readHoldingRegisters(56, 4, 'export-core');
    const power = await this.readHoldingRegisters(112, 1, 'export-power');
    const slot8 = profileKind === 'ch-aio' ? await this.readHoldingRegisters(291, 3, 'export-slot8') : [null, null, null];
    return { HR56: core[0], HR57: core[1], HR59: core[3], HR112: power[0], HR291: slot8[0], HR292: slot8[1], HR293: slot8[2] };
  }

  async writeDirectRegister(register, value, label, freeEnableGuard) {
    if(this.marstekActivationGuard && !this.marstekActivationGuard()) throw new Error('Marstek activation revoked');
    if (this.controlStorageFault) throw new Error('Control journal unavailable; no writes sent');
    if (this.emergencyHeld() && !(this.emergencyWriting && label.startsWith('Emergency Stop '))) throw new Error('command held by Emergency Stop');
    const frame = buildOfflineWriteSingleRegisterFrame({ deviceAddress: this.deviceAddress, register, value });
    const frameVerification = verifyOfflineWriteFrame(frame);
    if (!frameVerification.ok) throw new Error(`${label} Function 06 frame verification failed before live write`);
    const writeResponse = await sendFunction06FrameOnce({
      host: this.inverterHost,
      port: this.inverterPort,
      responseTimeoutMs: 3000,
      enablePreSendGracefulContinuity: true,
      valid: typeof freeEnableGuard==='function' ? ()=>{
        try { return !this.emergencyHeld()&&!this.emergencyInFlight&&!this.controlStorageFault&&
          (!this.marstekActivationGuard||this.marstekActivationGuard())&&freeEnableGuard()===true; }
        catch { return false; }
      } : this.marstekActivationGuard || undefined,
      givPriority: this.marstekAioSession?.phase==='stopping'?100:10,
      onPreSendContinuityEvent: (event) => {
        if (event.result === 'fail') this.log.warn('GivHome command Graceful Continuity pre-send: label=%s opportunity=%s result=fail error=%s noPayloadSent=yes', label, event.opportunity, event.error || 'unknown');
      },
      frame
    });
    this.log.info('GivHome write response: label=%s HR%s=%s payloadSent=%s responseBytesReceived=%s protocolAcknowledgement=not-validated readback=pending', label, register, value, writeResponse.payloadSent ? 'yes' : 'no', writeResponse.responseReceived ? 'yes' : 'no');
    if (!writeResponse.responseReceived) {
      this.log.warn('GivHome command Function 06 acknowledgement uncertain: label=%s payloadSent=%s postSendError=%s readbackReconciliation=required', label, writeResponse.payloadSent ? 'yes' : 'no', writeResponse.postSendError || 'none');
    }
    const valueBack = await require('./lib/marstek/readback-settle').settleReadback(async()=>(await this.readHoldingRegisters(register, 1, label))[0], {expected:value,enabled:typeof this.marstekActivationGuard==='function',valid:()=>Boolean(this.marstekActivationGuard?.())&&!this.emergencyHeld()});
    if (valueBack !== value) throw new Error(`${label} readback failed: requested=${value} readback=${valueBack} noBlindResend=yes`);
    this.invalidateCommandTruthSnapshot(`${label} HR${register}`);
    this.log.warn('GivHome command Function 06 reconciled: label=%s HR%s=%s responseReceived=%s readback=verified physicalFlow=not-verified noBlindResend=yes', label, register, value, writeResponse.responseReceived ? 'yes' : 'no');
  }


  async startTimedChargeCommand(tileOrPlan, options = {}) {
    const minutes = Math.max(1, Number(tileOrPlan.minutes || options.minutes || 30));
    const now = options.startDate instanceof Date ? options.startDate : new Date();
    const end = options.endDate instanceof Date ? options.endDate : addMinutes(now, minutes);
    const startHmm = dateToHmm(now);
    const endHmm = dateToHmm(end);
    const source = options.label || tileOrPlan.displayName || 'Charge';
    const carePlan = options.batteryCarePlan;
    const freeLimit=source==='Power Up'&&[55,70].includes(options.freeLimit)&&this.isChAioProfile();
    if(options.freeLimit&&!freeLimit)return false;
    const useAcRate = freeLimit || source === 'Cheap Overnight' && this.isChAioProfile() && carePlan?.active === true;
    const original = await this.readChargePrestate(useAcRate || undefined,source==='Power Up');
    if(freeLimit&&(!Number.isInteger(original.HR313)||original.HR313<1||original.HR313>100))return false;
    const acRate = freeLimit ? {percent:Math.min(options.freeLimit,original.HR313)} : useAcRate ? this.overnightAioRate(carePlan, original.HR313) : null;
    if (useAcRate && !acRate) throw new Error('Battery Care AIO rate preflight did not confirm the AC charge limit');
    const powerPercent = freeLimit ? original.HR111 : !useAcRate && carePlan?.active ? carePlan.chargeRatePercent : validPercentOrDefault(options.powerPercent ?? original.HR111, 100);
    const ownerTarget = source === 'Cheap Overnight' ? this.effectiveOvernightTarget()
      : source === 'Intelligent Octopus Go Home Battery Protection' ? this.applianceControl.iogChargeTargetSoc ?? 100
        : this.configuredChargeTarget ?? 100;
    const targetSoc = validPercentOrDefault(options.targetSoc ?? ownerTarget, 100);
    const targetPlan = buildChargeTargetReconciliationPlan(original, {
      serial: this.inverterSerial,
      targetSoc
    });
    if (!targetPlan.mutationAllowed) throw new Error(`charge start refused: target writes are not supported for ${targetPlan.profile}`);
    if (![0, 1].includes(original.HR20) || ![0, 1].includes(original.HR96)
      || ![original.HR94, original.HR95].every((value) => Number.isInteger(value) && value >= 0 && value <= 2359 && value % 100 <= 59)
      || ![original.HR111, original.HR116].every((value) => Number.isInteger(value) && value >= 0 && value <= 100)) {
      throw new Error('charge start refused: fresh charge settings are incomplete or invalid');
    }
    // Only Free may wait for the next independent paired reading. No cached grant.
    const freeStart=source==='Power Up';
    const generation=this.emergencyGeneration;
    const freeSafe=id=>generation===this.emergencyGeneration &&
      (id ? this.currentControlOwner('charge')?.id===id && this.currentControlOwner('charge').phase==='starting'
          : !this.currentControlOwner('charge')) && options.chargeAuthority?.();
    const awaitPair=async id=>{
      // One 8s Venus cycle plus 2.5s for gateway alignment. Check cached evidence only.
      for(let tick=0;tick<42;tick++){
        if(freeSafe(id))return true;
        const f=require('./lib/bonus-control').nowDecision(this).free;
        if(generation!==this.emergencyGeneration || this.emergencyHeld() || this.emergencyInFlight ||
          this.currentControlOwner('pause') || this.currentControlOwner('export') ||
          f?.end!==end.getTime() || f.reason!=='unverified-meter-or-battery')return false;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      return freeSafe(id);
    };
    if(options.directFree)await require('./lib/standalone-power-up').meter(this,true);
    if(freeStart && (original.HR96!==0 || (!freeSafe() && !await awaitPair()) || !freeSafe()))return false;
    const action = await this.beginControlAction('charge', original,
      { HR20: targetPlan.expected.HR20, HR94: startHmm, HR95: endHmm, HR96: 1, HR111: powerPercent, HR116: targetSoc,
        ...(acRate ? { HR313: acRate.percent } : {}) },
      { source, kind: tileOrPlan.kind, end });
    if (this.isCeAcCoupledProfile()) this.persistCeAcChargeSlotSnapshot(action.snapshot, source);
    this.log.warn('GivHome command charge start executing: label=%s HR111=%s HR20=%s HR116=%s HR242=%s HR94=%s HR95=%s HR96=1 route=core batteryCare=%s targetProfile=%s diagnosticOnly=%s automaticMutationPath=%s', options.label || tileOrPlan.displayName || 'Charge', powerPercent, targetPlan.expected.HR20, targetPlan.expected.HR116, original.HR242 === null ? 'n/a' : original.HR242, startHmm, endHmm, carePlan?.active ? 'yes' : 'no', targetPlan.profile, targetPlan.unsafeSpeculativeWrites.join(',') || 'none', options.automatic ? this.applianceControl.automaticMutationPath : 'homekit-explicit');
    if (original.HR96 === 1) await this.writeDirectRegister(96, 0, 'GivHome command charge prepare owned namespace');
    if (acRate) {
      if (original.HR313 !== acRate.percent) await this.writeDirectRegister(313, acRate.percent, 'GivHome Battery Care AC charge limit');
    } else if(!freeStart||original.HR111!==powerPercent) await this.writeDirectRegister(111, powerPercent, 'GivHome command charge HR111');
    for (const write of targetPlan.establishedWrites) {
      await this.writeDirectRegister(write.register, write.value, `GivHome command charge target ${write.label}`);
    }
    await this.writeDirectRegister(94, startHmm, 'GivHome command charge HR94');
    await this.writeDirectRegister(95, endHmm, 'GivHome command charge HR95');
    const pre = await this.readChargePrestate(undefined,freeStart);
    const targetVerification = verifyChargeTargetReconciliation(pre, targetPlan);
    if (pre.HR94 !== startHmm || pre.HR95 !== endHmm || pre.HR111 !== powerPercent || acRate && pre.HR313 !== acRate.percent || !targetVerification.ok) throw new Error(`charge pre-enable readback did not match target=${JSON.stringify(targetVerification.mismatches)}`);
    if (targetVerification.unsafeSpeculativeWrites.length > 0) {
      this.log.warn('GivHome AC charge target diagnostic: label=%s profile=%s mismatch=%s action=no-unsafe-speculative-write establishedControlsVerified=yes', options.label || tileOrPlan.displayName || 'Charge', targetPlan.profile, targetVerification.unsafeSpeculativeWrites.join(','));
    }
    if(freeStart){
      if(options.directFree)await require('./lib/standalone-power-up').meter(this,true);
      let ok=pre.HR96===0;
      if(ok&&!freeSafe(action.id)){
        ok=await awaitPair(action.id);
        if(ok){
          const check=await this.readChargePrestate(freeLimit,true);
          ok=(!freeLimit||check.HR313===acRate.percent)&&check.HR96===0 && check.HR94===startHmm && check.HR95===endHmm &&
             check.HR111===powerPercent && verifyChargeTargetReconciliation(check,targetPlan).ok;
        }
        this.log.warn('GivHome Free pre-enable recheck settings=%s',ok);
      }
      if(!ok||!freeSafe(action.id)){
        await this.cleanupOwnedControl('charge','Power Up settings or fresh authority unavailable',action.id);
        return false;
      }
    } else if (options.chargeAuthority && !options.chargeAuthority()) {
      await this.cleanupOwnedControl('charge', 'IOG dispatch no longer authorises charging', action.id);
      return false;
    }
    await this.writeDirectRegister(96, 1, 'GivHome command charge HR96',freeStart?()=>freeSafe(action.id):undefined);
    const post = await this.readChargePrestate(undefined,freeStart);
    if (post.HR96 !== 1 || post.HR94 !== startHmm || post.HR95 !== endHmm
      || post.HR111 !== powerPercent || acRate && post.HR313 !== acRate.percent || !verifyChargeTargetReconciliation(post, targetPlan).ok) {
      throw new Error('charge enable readback did not confirm the complete charge settings');
    }
    this.log.warn('GivHome command charge start complete: label=%s durationMinutes=%s', options.label || tileOrPlan.displayName || 'Charge', minutes);
    this.finishControlActionStart('charge');
    if(options.directFree&&!options.chargeAuthority()){
      await this.cleanupOwnedControl('charge','Power Up expired during enable',action.id);
      return false;
    }
    this.activeChargeTarget = { source, targetSoc, startHmm, endHmm, powerPercent, endAtMs: end.getTime() };
    if (acRate&&!freeLimit) this.recordOvernightAioRate(action, acRate);
  }

  overnightAioRate(carePlan, priorPercent) {
    const maxW = this.applianceControl.maxBatteryChargePowerKw * 1000;
    if (!Number.isFinite(maxW) || maxW <= 0 || !Number.isInteger(priorPercent) || priorPercent < 1 || priorPercent > 100) return null;
    const plan = require('./lib/overnight-charge-rate').deadlineChargeRate({
      soc: carePlan.targetSoc - carePlan.socGap, target: carePlan.targetSoc,
      capacityKwh: this.applianceControl.batteryCapacityKwh,
      nowMs: Date.now(), endAtMs: carePlan.endAtMs, maxW: maxW * priorPercent / 100,
      mode: this.applianceControl.batteryCareMode, stepW: maxW / 100,
      catchUp: carePlan.catchUp, deliveryFraction: carePlan.deliveryFraction
    });
    if (!plan) return null;
    const percent = Math.min(priorPercent, Math.max(1, Math.ceil(Math.max(300, plan.powerW) / maxW * 100 - 1e-8)));
    return { percent, watts: Math.round(maxW * percent / 100), feasible: plan.feasible };
  }

  recordOvernightAioRate(owner, rate) {
    this.overnightAioRateState = { id: owner.id, at: Date.now(), percent: rate.percent, watts: rate.watts };
    this.log.info('GivHome Battery Care AIO requested: HR313=%s requestedW=%s deadlineFeasible=%s verification=pending-measured-power',
      rate.percent, rate.watts, rate.feasible ? 'yes' : 'no');
  }

  async reviewOvernightAioRate(owner, carePlan, nowMs, targetSoc) {
    const evidence = this.marstekAioEvidence;
    if (owner?.source !== 'Cheap Overnight' || owner.phase !== 'active' || !Number.isInteger(owner.before[313]) ||
        !Number.isInteger(owner.expected[313]) || !evidence?.identityVerified || !Number.isFinite(evidence.socPercent) || !Number.isFinite(evidence.observedAtMs) ||
        evidence.observedAtMs > nowMs || nowMs - evidence.observedAtMs >= 30000 || nowMs >= owner.endAtMs) return;
    if (evidence.socPercent >= targetSoc) return;

    const { rateSample } = require('./lib/overnight-charge-rate');
    const rate = this.overnightAioRateState?.id === owner.id ? this.overnightAioRateState :
      { id: owner.id, percent: owner.expected[313], at: nowMs,
        watts: Math.round(this.applianceControl.maxBatteryChargePowerKw * 10 * owner.expected[313]) };
    // The direct inverter battery reading is available on AIO-only sites too.
    // Prefer fresh Gateway AC watts when one AIO is positively identified.
    let gateway;
    try { gateway = this.marstek?.gatewayFeed?.snapshot({aioEvidence:{...evidence,singleAio:this.marstek?.gatewayFeed?.knownCount===1}}); } catch {}
    const useAc = gateway?.onlineCount === 1 && gateway?.aioPowerSource === 'IR1702' &&
      Number.isFinite(gateway.aioDischargeW) && Number.isFinite(gateway.topologyObservedAtMs) &&
      nowMs - gateway.topologyObservedAtMs < 6000;
    const actual = useAc ? { watts: -gateway.aioDischargeW, at: gateway.topologyObservedAtMs, source: 'gateway-ac' } :
      { watts: Number.isFinite(evidence.acDischargeW) ? -evidence.acDischargeW : null,
        at: evidence.observedAtMs, source: 'aio-battery' };
    const previous = rate.readings?.[actual.source];
    const observed = rateSample(previous, { ...actual, nowMs, appliedAt:rate.at, requestedW:rate.watts });
    this.overnightAioRateState = { ...rate, readings:{ ...rate.readings, [actual.source]:observed } };
    if (observed?.count === 2 && observed !== previous) {
      this.log.info('GivHome Battery Care AIO measured: source=%s requestedW=%s deliveredW=%s result=%s',
        actual.source, rate.watts, observed.watts, observed.outcome);
    }
    if (observed?.outcome === 'above-requested' && observed.count >= 2) {
      await this.withManualChargeTransportGate('GivHome Battery Care rate mismatch', async () => {
        if (this.currentControlOwner('charge') !== owner) return;
        this.rememberStoppedOccurrence(owner.occurrence);
        await this.cleanupOwnedControl('charge', 'Battery Care measured watts exceeded the requested rate', owner.id);
      });
      return;
    }
    const catchUp = owner.endAtMs - nowMs < this.applianceControl.batteryCareMinimumWindowMinutes * 60000;
    if ((!carePlan?.active && carePlan?.reason !== 'not-enough-time') ||
        nowMs - rate.at < (catchUp ? 60000 : 300000) || !observed || observed.outcome === 'above-requested') return;
    const deliveryFraction = observed.outcome === 'below-requested' && observed.count >= 2 && observed.watts > 0
      ? observed.watts / rate.watts : 1;
    const next = this.overnightAioRate({ targetSoc, socGap: targetSoc - evidence.socPercent,
      endAtMs: owner.endAtMs, catchUp, deliveryFraction }, owner.before[313]);
    if (next && !next.feasible && !rate.deadlineRisk) {
      this.overnightAioRateState.deadlineRisk = true;
      this.log.warn('GivHome Battery Care AIO deadline at risk: target=%s%% observed=%s%% maximumW=%s',
        targetSoc, evidence.socPercent, Math.round(this.applianceControl.maxBatteryChargePowerKw * 10 * owner.before[313]));
    }
    if (!next || (catchUp ? next.percent <= owner.expected[313] : Math.abs(next.percent - owner.expected[313]) < 3)) return;

    await this.withManualChargeTransportGate('GivHome Battery Care progress adjustment', async () => {
      const windowStillOwned = () => {
        const now = new Date(), window = this.currentCheapStateForStatusTiles(now);
        return this.currentControlOwner('charge') === owner && !this.emergencyHeld() &&
          this.applianceControl.features.batteryCare && window.fallbackActive && !window.smartActive && !window.graceActive &&
          window.fallbackWindowEnd?.getTime() === owner.endAtMs &&
          this.effectiveOvernightTarget(window, now) === targetSoc && !this.occurrenceStopped('Cheap Overnight', now, window.fallbackWindowEnd);
      };
      if (!windowStillOwned() || !this.ownedChargeTargetState(await this.readChargePrestate()) || !windowStillOwned()) return;
      await this.updateOwnedChargeTarget({ HR313: next.percent });
      await this.writeDirectRegister(313, next.percent, 'GivHome Battery Care AC rate adjustment');
      if (!this.ownedChargeTargetState(await this.readChargePrestate())) throw new Error('Battery Care AC rate readback failed; control recovery retained');
      this.finishControlActionStart('charge');
      this.recordOvernightAioRate(owner, next);
    });
  }

  async cleanupChargeFromSnapshot(snapshot, reason) {
    return this.cleanupOwnedControl('charge', reason, snapshot?.controlActionId);
  }

  buildExportPowerDecision(tileOrPlan = {}, options = {}) {
    const label = String(options.label || tileOrPlan.displayName || 'Export');
    const labelLower = label.toLowerCase();
    const isEvening = options.exportFamily === 'evening-excess-export' || labelLower.includes('evening excess export');
    const source = String(options.exportSource || (isEvening ? 'evening-excess-export-slider' : 'timed-export-slider'));
    const maxBatteryExportKw = Math.max(0.1, Number(this.applianceControl.maxBatteryExportPowerKw || 6));
    const maxGridExportKw = Math.max(0.1, Number(this.applianceControl.maxGridExportPowerKw || maxBatteryExportKw));
    const configuredKw = isEvening ? this.applianceControl.eveningExportPowerKw : this.applianceControl.timedExportPowerKw;
    const configuredPercent = isEvening ? this.applianceControl.eveningExportPowerPercent : this.applianceControl.timedExportPowerPercent;
    const explicitKw = Number(options.powerKw);
    const explicitPercent = Number(options.powerPercent);
    const requestedKw = Number.isFinite(explicitKw) && explicitKw > 0
      ? explicitKw
      : (Number.isFinite(configuredKw) && configuredKw > 0
        ? configuredKw
        : (Number.isFinite(explicitPercent) && explicitPercent > 0
          ? (maxBatteryExportKw * explicitPercent) / 100
          : (maxBatteryExportKw * Math.max(1, configuredPercent || 100)) / 100));

    const model = this.latestModel || {};
    const pvKw = Number.isFinite(Number(model.pvPowerW)) ? Math.max(0, Number(model.pvPowerW) / 1000) : null;
    const loadKw = Number.isFinite(Number(model.loadPowerW)) ? Math.max(0, Number(model.loadPowerW) / 1000) : null;
    const liveGridCeilingBatteryKw = pvKw !== null && loadKw !== null
      ? Math.max(0.1, maxGridExportKw + loadKw - pvKw)
      : maxGridExportKw;

    const unclampedBatteryKw = Math.max(0.1, requestedKw);
    const batteryClampedKw = Math.min(unclampedBatteryKw, maxBatteryExportKw);
    const gridClampedBatteryKw = Math.min(batteryClampedKw, liveGridCeilingBatteryKw);
    const finalBatteryKw = Math.max(0.1, gridClampedBatteryKw);
    const powerPercent = Math.max(1, Math.min(100, Math.round((finalBatteryKw / maxBatteryExportKw) * 100)));
    const estimatedBatteryKw = (maxBatteryExportKw * powerPercent) / 100;
    const expectedGridExportKw = pvKw !== null && loadKw !== null ? Math.max(0, estimatedBatteryKw + pvKw - loadKw) : null;
    const clampReasons = [];
    if (unclampedBatteryKw > maxBatteryExportKw + 0.0001) clampReasons.push('battery-ceiling');
    if (batteryClampedKw > liveGridCeilingBatteryKw + 0.0001) clampReasons.push('grid-ceiling-live-pv-load');
    if (clampReasons.length === 0) clampReasons.push('none');

    return {
      label,
      source,
      isEvening,
      requestedKw: roundOneDecimalPlace(requestedKw),
      requestedBatteryKw: roundOneDecimalPlace(requestedKw),
      finalBatteryKw: roundOneDecimalPlace(finalBatteryKw),
      estimatedBatteryKw: roundOneDecimalPlace(estimatedBatteryKw),
      maxBatteryExportKw: roundOneDecimalPlace(maxBatteryExportKw),
      maxGridExportKw: roundOneDecimalPlace(maxGridExportKw),
      pvKw: pvKw === null ? null : roundOneDecimalPlace(pvKw),
      loadKw: loadKw === null ? null : roundOneDecimalPlace(loadKw),
      liveGridCeilingBatteryKw: roundOneDecimalPlace(liveGridCeilingBatteryKw),
      expectedGridExportKw: expectedGridExportKw === null ? null : roundOneDecimalPlace(expectedGridExportKw),
      powerPercent,
      clampReason: clampReasons.join('+')
    };
  }

  logExportPowerDecision(powerDecision, powerPercent, phase = 'pre-enable') {
    this.log.warn('GivHome evidence export power decision: phase=%s label=%s requestedExportKw=%s finalBatteryExportKw=%s maxBatteryExportKw=%s maxGridExportKw=%s pvKw=%s loadKw=%s expectedGridExportKw=%s HR112=%s clamp=%s source=%s enforcement=write-readback-before-HR59', phase, powerDecision.label, powerDecision.requestedKw, powerDecision.estimatedBatteryKw, powerDecision.maxBatteryExportKw, powerDecision.maxGridExportKw, powerDecision.pvKw === null ? 'n/a' : powerDecision.pvKw, powerDecision.loadKw === null ? 'n/a' : powerDecision.loadKw, powerDecision.expectedGridExportKw === null ? 'n/a' : powerDecision.expectedGridExportKw, powerPercent, powerDecision.clampReason, powerDecision.source);
  }

  exportPowerMatchesDecision(currentHr112, decision, tolerance = 1) {
    const actual = Number(currentHr112);
    const expected = Number(decision?.powerPercent);
    return Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= tolerance;
  }


  async startTimedExportCommand(tileOrPlan, options = {}) {
    const profileKind = this.isChAioProfile() ? 'ch-aio' : 'ce-ac';
    if (this.isCeAcCoupledProfile() && !this.applianceControl.features.ceAcCoupledLiveWrites) {
      throw new Error('CE/AC control is explicitly disabled in configuration');
    }
    const minutes = Math.max(1, Number(tileOrPlan.minutes || options.minutes || 30));
    const now = options.startDate instanceof Date ? options.startDate : new Date();
    const end = options.endDate instanceof Date ? options.endDate : addMinutes(now, minutes);
    const startHmm = dateToHmm(now);
    const endHmm = dateToHmm(end);
    const label = options.label || tileOrPlan.displayName || 'Export';
    const axleGuard=options.automatic===true&&this.config.powerUpAxle===true?
      ()=>!require('./lib/predictive-power-up').priority(this,Date.now()).hold:undefined;
    if(axleGuard&&!axleGuard())throw Error('Axle priority');
    const isEvening = String(label).toLowerCase().includes('evening excess export');
    if (options.opportunity && (!options.opportunityGuard?.() || label!==profitGuard.SOURCE || !profitGuard.enabled(this))) throw Error('Optimiser sale withdrawn');
    const guarded = options.automatic === true && label === profitGuard.SOURCE && profitGuard.enabled(this) && !options.opportunity;
    if (guarded) profitGuard.check(this, now, end);
    const exportTargetSoc = validPercentOrDefault(options.exportTargetSoc ?? this.applianceControl.manualExportTargetSoc, 30);
    const decisionOptions = Object.assign({}, options, {
      exportFamily: options.exportFamily || (isEvening ? 'evening-excess-export' : 'timed-export'),
      exportSource: options.exportSource || (isEvening ? 'evening-excess-export-slider' : 'timed-export-slider')
    });
    const powerDecision = this.buildExportPowerDecision(tileOrPlan, decisionOptions);
    const powerPercent = validPercentOrDefault(powerDecision.powerPercent, this.applianceControl.manualExportPowerPercent || 100);
    let original;
    try {
      original = await this.readExportPrestate(profileKind);
    } catch (error) {
      if (tileOrPlan.kind === 'marstek-export' && /connect timed out|ECONNREFUSED|ECONNRESET/i.test(error.message)) {
        throw Object.assign(new Error(error.message, { cause: error }), { code: 'AIO_EXPORT_PREWRITE_CONNECT' });
      }
      throw error;
    }
    if (guarded) profitGuard.check(this, now, end);
    if (options.opportunity && (original.HR59!==0 || !options.opportunityGuard())) throw Error('Optimiser preflight withdrawn');
    if (options.holidayGuard && (original.HR59 !== 0 || !options.holidayGuard())) throw Error('Holiday export no longer eligible');
    await this.beginControlAction('export', {
      ...original, profileKind, source: label, exportSource: powerDecision.source,
      ...(options.opportunity?{agileOpportunity:options.opportunity}:{}),
      ...(options.holidayRefill?{holidayRefill:options.holidayRefill}:{}),
      ...(options.holidayCreditW?{holidayCreditW:options.holidayCreditW}:{}),
      expectedGridKwh: Number.isFinite(powerDecision.expectedGridExportKw) ? powerDecision.expectedGridExportKw * minutes / 60 : null
    },
      profileKind === 'ch-aio' ? { 291: startHmm, 292: endHmm, 293: exportTargetSoc, 112: powerPercent, 59: 1 } : { 56: startHmm, 57: endHmm, 112: powerPercent, 59: 1 },
      { source: label, kind: tileOrPlan.kind, end, occurrenceKey: options.occurrenceKey });
    if (original.HR59 === 1) await this.writeDirectRegister(59, 0, 'GivHome command export prepare owned namespace');
    this.logExportPowerDecision(powerDecision, powerPercent, 'pre-write');
    this.log.warn('GivHome evidence export start executing: label=%s route=%s start=%s end=%s targetSoc=%s HR112=%s requestedKw=%s estimatedBatteryKw=%s expectedGridExportKw=%s writeOrder=slot,HR112-readback,HR59 automaticMutationPath=%s source=%s actionId=%s', label, profileKind === 'ch-aio' ? 'slot8' : 'core', startHmm, endHmm, exportTargetSoc, powerPercent, powerDecision.requestedKw, powerDecision.estimatedBatteryKw, powerDecision.expectedGridExportKw === null ? 'n/a' : powerDecision.expectedGridExportKw, options.automatic ? this.applianceControl.automaticMutationPath : 'homekit-explicit', powerDecision.source, this.currentControlOwner('export')?.id);
    if (profileKind === 'ch-aio') {
      await this.writeDirectRegister(291, startHmm, 'GivHome command export HR291');
      await this.writeDirectRegister(292, endHmm, 'GivHome command export HR292');
      await this.writeDirectRegister(293, exportTargetSoc, 'GivHome command export HR293');
    } else {
      await this.writeDirectRegister(56, startHmm, 'GivHome command export HR56');
      await this.writeDirectRegister(57, endHmm, 'GivHome command export HR57');
    }
    await this.writeDirectRegister(112, powerPercent, `GivHome evidence export HR112 ${powerDecision.source}`);
    const preEnable = await this.readExportPrestate(profileKind);
    const slotMatches = profileKind === 'ch-aio'
      ? Number(preEnable.HR291) === Number(startHmm) && Number(preEnable.HR292) === Number(endHmm) && Number(preEnable.HR293) === Number(exportTargetSoc)
      : Number(preEnable.HR56) === Number(startHmm) && Number(preEnable.HR57) === Number(endHmm);
    if (!slotMatches || Number(preEnable.HR112) !== Number(powerPercent)) {
      throw new Error(`export pre-enable readback failed: slotMatches=${slotMatches ? 'yes' : 'no'} HR112=${preEnable.HR112} expectedHR112=${powerPercent}; HR59 not enabled`);
    }
    this.log.warn('GivHome evidence export power enforced: label=%s source=%s HR112=%s readback=%s HR59=not-yet-enabled route=%s', label, powerDecision.source, powerPercent, preEnable.HR112, profileKind);
    if (guarded) profitGuard.check(this, now, end);
    if(axleGuard&&!axleGuard())throw Error('Axle priority before enable');
    if (options.opportunity && (preEnable.HR59!==0 || !options.opportunityGuard())) throw Error('Optimiser activation cancelled');
    if (options.holidayGuard && (preEnable.HR59 !== 0 || !options.holidayGuard())) throw Error('Holiday activation cancelled');
    await this.writeDirectRegister(59, 1, `GivHome evidence export HR59 enable after HR112 ${powerDecision.source}`, options.opportunityGuard||options.holidayGuard||axleGuard);
    const post = await this.readExportPrestate(profileKind);
    if (post.HR59 !== 1 || !require('./lib/control-state').sameValues(require('./lib/control-lifecycle').numeric(post), this.currentControlOwner('export').expected)) throw new Error('export enable readback did not confirm the complete owned settings');
    if (Number(post.HR112) !== Number(powerPercent)) throw new Error(`export post-enable HR112 mismatch: expected=${powerPercent} actual=${post.HR112}`);
    this.log.warn('GivHome evidence export start complete: label=%s durationMinutes=%s route=%s HR59=%s HR112=%s source=%s start=%s end=%s actionId=%s', label, minutes, profileKind, post.HR59, post.HR112, powerDecision.source, profileKind === 'ch-aio' ? post.HR291 : post.HR56, profileKind === 'ch-aio' ? post.HR292 : post.HR57, this.currentControlOwner('export')?.id);
    this.finishControlActionStart('export');
    if (isEvening) {
      const slot = { start: now, end, minutes, profileKind, powerPercent, powerKw: powerDecision.estimatedBatteryKw, requestedPowerKw: powerDecision.requestedKw, expectedGridExportKw: powerDecision.expectedGridExportKw, reserveSoc: exportTargetSoc, source: 'started-by-givhome-modbus', exportSource: powerDecision.source };
      this.activeExcessExportSlot = slot;
      this.excessEnergyExportActive = true;
      this.persistEveningExcessExportMemory(slot, 'started');
    }
  }


  async cleanupExportFromSnapshot(snapshot, reason) {
    return this.cleanupOwnedControl('export', reason, snapshot?.controlActionId);
  }

  hasOtherLiveSharedExportOwner(reason) {
    const text = `${reason || ''}`.toLowerCase();
    const now = new Date();
    const fluxIsThisOwner = text.includes('octopus flux') || text.includes('octopus-flux') || text.includes('flux-managed');
    const agileIsThisOwner = text.includes('octopus agile') || text.includes('agile-outgoing') || text.includes('octopus-agile');
    const eeeIsThisOwner = text.includes('evening excess export') || text.includes('evening_excess_export') || text.includes('eee-managed');
    const fluxLive = !fluxIsThisOwner && this.activeOctopusFluxExportSlot?.end instanceof Date && now < this.activeOctopusFluxExportSlot.end;
    const agileLive = !agileIsThisOwner && this.activeOctopusAgileOutgoingSlot?.end instanceof Date && now < this.activeOctopusAgileOutgoingSlot.end;
    const eeeLive = !eeeIsThisOwner && this.activeExcessExportSlot?.end instanceof Date && now < this.activeExcessExportSlot.end;
    return Boolean(fluxLive || agileLive || eeeLive);
  }

  async cleanupSharedExportRouteNeutralised(snapshot, reason, ownerLabel) {
    const owner = this.currentControlOwner('export');
    if (owner?.source === ownerLabel) await this.cleanupOwnedControl('export', reason, owner.id);
    return this.readExportPrestate(this.controlProfile.route === 'ch-aio' ? 'ch-aio' : 'ce-ac');
  }

  isOctopusAgileOutgoingCleanupReason(reason, snapshot) {
    const text = `${reason || ''} ${snapshot?.source || ''} ${snapshot?.exportSource || ''}`.toLowerCase();
    return text.includes('octopus agile') || text.includes('agile-outgoing') || text.includes('octopus-agile');
  }

  isOctopusFluxExportCleanupReason(reason, snapshot) {
    const text = `${reason || ''} ${snapshot?.source || ''} ${snapshot?.exportSource || ''}`.toLowerCase();
    return text.includes('octopus flux') || text.includes('octopus-flux') || text.includes('flux-managed');
  }

  isEveningExcessExportCleanupReason(reason, snapshot) {
    const text = `${reason || ''} ${snapshot?.source || ''}`.toLowerCase();
    return text.includes('evening excess export') || text.includes('evening_excess_export') || text.includes('eee-managed');
  }

  async cleanupEveningExcessExportNeutralised(snapshot, reason) {
    const owner = this.currentControlOwner('export');
    if (owner?.source === 'Evening Excess Export') await this.cleanupOwnedControl('export', reason, owner.id);
    return this.readExportPrestate(this.controlProfile.route === 'ch-aio' ? 'ch-aio' : 'ce-ac');
  }

  retryFreeOnFreshEvidence() {
    const pending=this.currentControlOwner('charge');
    if(pending?.source==='Power Up' && pending.phase!=='active' && !this.powerStopPending &&
       !this.commandTransportInFlight && !this.commandIntentPending && !this.applianceAutomationInFlight &&
       !this.controlRecoveryInFlight && !this.emergencyHeld()){
      void this.recoverControlLifecycle().catch(err=>this.log.warn('Free recovery deferred: %s',err.message));
      return;
    }
    const stamp=this.config.powerUpStandalone===true?this.freeDirectMeter?.at:this.powerPair?.venusAtMs;
    if(!Number.isFinite(stamp)||stamp===this.freeRetryStamp||this.powerStopPending||
      this.applianceAutomationInFlight||this.commandIntentPending||this.currentControlOwner('charge')||
      this.currentControlOwner('pause')||this.currentControlOwner('export')||
      !this.powerUpFeed?.snapshot()?.events?.some(e=>e.up&&e.start<=Date.now()&&Date.now()<e.end-30000))return;
    this.freeRetryStamp=stamp;
    const f=require('./lib/bonus-control').nowDecision(this).free;
    if(!(f?.aioW>0)||f.reason!=='ready'||Date.now()<(this.freeRetryAfter||0))return;
    this.freeRetryAfter=Date.now()+30000;
    this.log.warn('GivHome Free fresh evidence retry via normal automation');
    void this.applyApplianceAutomation().catch(err=>this.log.warn('GivHome Free retry failed, awaiting normal recovery: %s',err.message));
  }

  startApplianceAutomationLoops() {
    if (this.applianceAutomationTimer) return;
    this.scheduleIogChargeDeadline();
    const standalone=require('./lib/standalone-power-up');
    const directPowerUp=standalone.configured(this);
    if(directPowerUp||this.config.powerUpBatteryControl===true&&this.applianceControl.features.octopusSmartWindows){
      this.powerUpFeed=require('./lib/power-up').createFeed(this,{end:Infinity});
      if(directPowerUp)void standalone.refresh(this);
      this.powerUpWatch=setInterval(()=>{
        if(directPowerUp){
          void standalone.refresh(this);
          void standalone.meter(this).catch(()=>{this.freeDirectMeter=null;});
        }
        require('./lib/bonus-control').cancelIfUnsafe(this);
        try{this.retryFreeOnFreshEvidence()}catch{ /* No retry without verified evidence. */ }
      },1000);
      this.powerUpWatch.unref?.();
    }
    if (this.applianceControl.features.octopusSmartWindows) {
      this.pollOctopusDispatches(true).catch((err) => this.log.warn('Intelligent Octopus Go initial poll failed: %s', err && err.message ? err.message : String(err)));
    }
    const syncWallbox = () => {
      if (!this.applianceControl.features.octopusSmartWindows||this.config.wallboxBatteryControl!==true) return;
      try {
        const store=require('./lib/wallbox-account').account(this.getStoragePath(),this.inverterSerial);
        const record=store.current();
        if(record&&!record.control){store.remove();this.wallboxMonitor?.stop();this.wallboxMonitor=undefined;this.wallboxGeneration=undefined;return}
        if (this.wallboxGeneration===record?.generation) return;
        this.wallboxMonitor?.stop();
        this.wallboxMonitor=undefined;
        this.wallboxGeneration=undefined;
        if (!record) return;
        const read=require('./lib/wallbox-status').reader(this,{store,generation:record.generation});
        this.wallboxMonitor=require('./lib/iog-wallbox-monitor').createMonitor(this,{read,end:record.end});
        this.wallboxGeneration=record.generation;
        this.wallboxMonitor.start();
      } catch {
        this.wallboxMonitor?.stop();
        this.wallboxMonitor=undefined;
        this.wallboxGeneration=undefined;
      }
    };

    syncWallbox();
    this.applianceAutomationTimer = setInterval(() => {
      syncWallbox();
      this.pollOctopusDispatches(false).catch((err) => this.log.warn('Intelligent Octopus Go poll failed: %s', err && err.message ? err.message : String(err)));
      try { if (this.health.state === 'online') this.updateOctopusAgileOutgoingLearning(this.latestModel); }
      catch (err) { this.log.warn('Agile local learning deferred: %s', err.message); }
      this.applyApplianceAutomation().catch((err) => this.log.warn('GivHome command appliance automation failed safely: %s', err && err.message ? err.message : String(err)));
      this.recordEveHistory(false).catch((err) => this.log.warn('GivHome command Eve history record failed safely: %s', err && err.message ? err.message : String(err)));
    }, APPLIANCE_AUTOMATION_INTERVAL_MS);
  }

  updateIogQualification(nowMs) {
    const observation=this.octopusState.observation;
    const a=this.marstekAioEvidence;
    if(this.wallboxFlow)require('./lib/wallbox-pause').observe(this,a,nowMs);
    const ct=require('./lib/iog-supporting-load').supportingLoad({nowMs,aio:a,includesEv:this.config.iogCtIncludesEv===true});
    const enabled=this.config.enableIogEvidenceMvp===true && this.applianceControl.features.homeBatteryProtectionDuringSmartSlots;
    const blocked=Boolean(this.emergencyHeld() || this.emergencyInFlight || this.config.marstekAutomationHold || !this.applianceControl.masterGateSatisfied);
    const result=require('./lib/iog-qualification').evaluate({nowMs,enabled,blocked,dispatches:observation?.dispatches,reading:observation?.suspended || observation?.status!=='SMART_CONTROL_IN_PROGRESS'?null:observation?.reading,ct,cap:this.octopusState.capEvidence,previous:this.octopusState.qualifiedRecord,graceMinutes:this.applianceControl.graceMinutes});
    const old=JSON.stringify(this.octopusState.qualifiedRecord||null),next=JSON.stringify(result.record);
    if(old!==next){
      try {fs.writeFileSync(this.iogQualificationFile+'.tmp',next,{mode:0o600});fs.renameSync(this.iogQualificationFile+'.tmp',this.iogQualificationFile);this.octopusState.qualifiedRecord=result.record;}
      catch {result.active=false;result.reason='qualification-storage-failed';this.octopusState.qualifiedRecord=null;}
    }
    this.octopusState.qualification=result;
    const signature=JSON.stringify({active:result.active,reason:result.reason,endMs:result.endMs});
    if(signature!==this.iogQualificationSignature)this.log.warn('GivHome IOG supporting load evidence: %s',JSON.stringify({reason:ct.reason,homeLoadW:ct.loadW,venusTelemetryRequired:false,measuredAtMs:ct.measuredAtMs}));
    if(signature!==this.iogQualificationSignature){this.iogQualificationSignature=signature;this.log.warn('GivHome IOG qualification evidence: %s',signature);}
    return result;
  }

  async getOctopusIogObservation(token) {
      const api=require('./lib/iog-api');
      const capture=fields=>this.log.warn('GivHome Kraken message evidence: %s',JSON.stringify(fields));
      let deviceId=this.config.iogDeviceId || this.octopusState.deviceId;
      if(!deviceId){
        const data=await api.request(fetch,token,api.DISCOVER,{accountNumber:this.applianceControl.octopusAccountNumber},capture);
        if(!Array.isArray(data.devices))throw Error('IOG discovery invalid');
        const devices=data.devices.filter(d=>['SmartFlexVehicle','SmartFlexChargePoint'].includes(d.__typename));
        if(devices.length!==1)throw Error('IOG requires explicit device selection');
        deviceId=devices[0].id;
      }
      this.octopusState.deviceId=deviceId;
      const data=await api.request(fetch,token,api.OBSERVE,{accountNumber:this.applianceControl.octopusAccountNumber,deviceId},capture);
      return api.decode(data,deviceId);
  }

  async pollOctopusDispatches(force) {
    if (!this.applianceControl.features.octopusSmartWindows) return;
    if (!this.applianceControl.octopusApiKey || !this.applianceControl.octopusAccountNumber) return;
    if (this.octopusState.polling) return;
    const nowMs = Date.now();
    const previousPollMs = this.octopusState.lastPollMs;
    const recovery = require('./lib/iog-recovery');
    const enhanced = this.config.enableIogEvidenceMvp===true &&
      this.applianceControl.features.homeBatteryProtectionDuringSmartSlots &&
      this.applianceControl.octopusPollSeconds*1000 > APPLIANCE_AUTOMATION_INTERVAL_MS;
    const c=this.applianceControl;
    // A failed speculative poll can invalidate Charge Cap evidence. Keep direct
    // Octopus customers on their existing cadence, including ordinary retries.
    const wallboxDaytime=enhanced && c.octopusPollSeconds===120 &&
      this.config.wallboxBatteryControl===true && this.wallboxMonitor &&
      this.octopusState.observation?.deviceKind==='SmartFlexChargePoint' &&
      !require('./lib/appliance-integrated-control').getClockWindow(new Date(nowMs),
        c.cheapStart||'23:30',c.cheapEnd||'05:30').active;
    const attempt = recovery.begin(this.octopusState,nowMs,c.octopusPollSeconds*1000,force,
      wallboxDaytime ? APPLIANCE_AUTOMATION_INTERVAL_MS : 0,
      wallboxDaytime ? this.wallboxMonitor.pendingAt?.() : null);
    if (!attempt) return;
    const finish = error => recovery.finish(this.octopusState,attempt,APPLIANCE_AUTOMATION_INTERVAL_MS,enhanced,error,
      (format,data)=>this.log?.warn?.(format,data));
    this.octopusState.polling = true;
    try {
      const token = await this.getOctopusToken();
      const pollNow = new Date();
      const capture=fields=>this.log.warn('GivHome Kraken message evidence: %s',JSON.stringify(fields));
      // Independent supplier feeds share authentication, not success.
      this.powerUpFeed?.refresh(token).catch(()=>{});
      const observation=await this.getOctopusIogObservation(token);
      this.octopusState.observation=observation;
      this.octopusState.capEvidence=require('./lib/iog-cap').observeCap(this.octopusState.capEvidence,observation.capMode,Date.now());
      const dispatches=observation.dispatches.map(d=>({start:new Date(d.startMs),end:new Date(d.endMs)}));
      capture({operation:'IOG decoded evidence',chargeCap:this.octopusState.capEvidence,deviceKind:observation.deviceKind,fieldPresence:observation.fieldPresence,statusFields:observation.statusFields,status:observation.status,suspended:observation.suspended,dispatches:observation.dispatches,reading:{kw:Number.isFinite(observation.reading?.kw)?observation.reading?.kw:null,measuredAtMs:Number.isFinite(observation.reading?.measuredAtMs)?observation.reading?.measuredAtMs:null},retrievedAtMs:Date.now()});
      this.octopusState.dispatches = dispatches;
      this.octopusState.lastPollMs = nowMs;
      this.octopusState.lastPollOk = true;
      this.octopusState.lastSuccessfulPollMs = nowMs;
      this.octopusState.lastError = '';
      if(this.health?.state==='online')this.updateIogQualification(Date.now());
      const windows = renderDispatchWindowsForLog(dispatches);
      const state = getMergedCheapState(pollNow, dispatches, this.applianceControl, this.octopusState);
      this.log.warn('GivHome evidence Intelligent Octopus Go poll ok: dispatchCount=%s windows=%s smartActive=%s graceActive=%s protectedUntil=%s nextWindow=%s gracePolicy=qualified-half-hour-only normalDispatchEndExtended=no networkCalls=yes automaticMutationPath=%s', dispatches.length, windows || 'none', state.smartActive ? 'yes' : 'no', state.graceActive ? 'yes' : 'no', state.protectedEnd ? dateToDisplayHmm(state.protectedEnd) : 'none', renderSingleDispatchWindowForLog(state.nextDispatchStart, state.nextDispatchEnd) || 'none', this.applianceControl.automaticMutationPath);
      await this.requestIogEvidenceReconciliation();
      if (attempt.extra && attempt.kind!=='first-retry') this.octopusState.lastPollMs=previousPollMs;
      finish(null);

    } catch (err) {
      this.octopusState.lastPollMs = nowMs;
      this.octopusState.lastPollOk = false;
      this.octopusState.capEvidence = null; // A rejected poll cannot establish current cap protection.
      this.octopusState.lastError = err && err.message ? err.message : String(err);
      if (attempt.extra && err?.retryable) this.octopusState.lastPollMs=previousPollMs;
      if (!err?.retryable || !enhanced) this.octopusState.token=null;
      finish(err);
      throw err;
    } finally {
      this.octopusState.polling = false;
      this.wallboxMonitor?.reconcile();
    }
  }

  async getOctopusToken() {
    if (this.octopusState.token && Date.now() - this.octopusState.tokenRetrievedAt < 55 * 60 * 1000) return this.octopusState.token;
    if (Date.now() < this.octopusState.authBlockedUntil)
      throw Object.assign(Error('Octopus authentication deferred'),{retryAfterMs:this.octopusState.authBlockedUntil-Date.now()});
    const response = await fetch('https://api.octopus.energy/v1/graphql/', {
      signal: AbortSignal.timeout(15000), redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'mutation obtainKrakenToken($input: ObtainJSONWebTokenInput!) { obtainKrakenToken(input: $input) { token } }', variables: { input: { APIKey: this.applianceControl.octopusApiKey } } })
    });
    const body = await response.json().catch(()=>null);
    const retryAfterMs = require('./lib/octopus-budget').retryDelay(response,body);
    if (retryAfterMs && (!response.ok || body?.errors?.length || !body?.data?.obtainKrakenToken?.token)) {
      this.octopusState.authBlockedUntil=Date.now()+retryAfterMs;
      throw Object.assign(Error('Octopus authentication deferred'),{retryAfterMs});
    }
    if (!response.ok) throw new Error(`Intelligent Octopus Go token HTTP ${response.status}`);
    const token = body?.data?.obtainKrakenToken?.token;
    this.log.warn('GivHome Kraken authentication evidence: operation=obtainKrakenToken httpStatus=%s tokenPresent=%s errorCount=%s credentialsLogged=no', response.status, Boolean(token), Array.isArray(body?.errors)?body.errors.length:0);
    if (!token) throw new Error('Intelligent Octopus Go token response missing token');
    this.octopusState.token = token;
    this.octopusState.tokenRetrievedAt = Date.now();
    return token;
  }

  async getOctopusPlannedDispatches(token) {
    const response = await fetch('https://api.octopus.energy/v1/graphql/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: token },
      body: JSON.stringify({ query: 'query getPlannedDispatches($accountNumber: String!) { plannedDispatches(accountNumber: $accountNumber) { startDt endDt } }', variables: { accountNumber: this.applianceControl.octopusAccountNumber } })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`Intelligent Octopus Go dispatch HTTP ${response.status}`);
    if (body?.errors?.length) throw new Error(body.errors[0]?.message || 'Intelligent Octopus Go dispatch GraphQL error');
    const rows = Array.isArray(body?.data?.plannedDispatches) ? body.data.plannedDispatches : [];
    return rows.map((row) => ({ start: new Date(row.startDt), end: new Date(row.endDt) })).filter((row) => !Number.isNaN(row.start.getTime()) && !Number.isNaN(row.end.getTime()) && row.end > row.start).sort((a, b) => a.start - b.start);
  }

  overnightTopUpAllowed(endAtMs, target, model, nowMs) {
    const completion = this.controlLedger?.overnightTargetReached;
    if (!completion || completion.endAtMs !== endAtMs || completion.target !== target) {
      this.overnightTopUpReading = null;
      return true;
    }
    const at = this.marstekAioEvidence?.observedAtMs;
    if (!Number.isFinite(model.socPercent) || model.socPercent > target - 2 ||
        !Number.isFinite(at) || at > nowMs || nowMs - at >= 30000) {
      this.overnightTopUpReading = null;
      return false;
    }
    const previous = this.overnightTopUpReading;
    if (!previous || previous.endAtMs !== endAtMs || previous.target !== target || at < previous.lastAt ||
        at - previous.lastAt >= 30000) {
      this.overnightTopUpReading = { endAtMs, target, firstAt: at, lastAt: at };
      return false;
    }
    previous.lastAt = at;
    return at - previous.firstAt >= 60000;
  }

  async applyApplianceAutomation() {
    if (this.applianceAutomationInFlight) return;
    this.applianceAutomationInFlight = this.reconcileApplianceAutomation();
    try {
      await this.applianceAutomationInFlight;
    } finally {
      this.applianceAutomationInFlight = null;
    }
  }

  async reconcileApplianceAutomation() {
    if (this.emergencyHeld()) await this.recoverEmergencyStopIfNeeded();
    if (this.emergencyHeld()) { this.updateIogQualification(Date.now()); return; }
    await this.recoverControlLifecycle();
    if (this.controlStorageFault || Object.values(this.controlLedger?.owners || {}).some(o => o.phase !== 'active')) return;
    await require('./lib/predictive-power-up').supervise(this,Date.now());
    if (agileOptimisation.owned(this.currentControlOwner('export'))) await agileOptimisation.supervise(this);
    await require('./lib/holiday-mode').supervise(this);
    const model = this.latestModel;
    if (!model || this.health.state !== 'online') return;
    await this.reconcileActiveChargeTarget();
    const now = new Date();
    this.updateIogQualification(now.getTime());
    const cheapState = getMergedCheapState(now, this.octopusState.dispatches, this.applianceControl, this.octopusState);
    if(await require('./lib/bonus-control').reconcile(this,now,cheapState))return;
    // Only measured EV evidence qualifies a billing half-hour; schedule changes never create grace.
    if (cheapState.dispatchActive && cheapState.protectedEnd) this.octopusState.lastCheapUntil = cheapState.protectedEnd;

    const overnightTarget = this.effectiveOvernightTarget(cheapState, now);
    const batteryCarePlanForEvidence = getBatteryCarePlan({ model, cheapState, config: { ...this.applianceControl, targetSoc: overnightTarget }, now });
    const signature = JSON.stringify({ cheap: cheapState.cheapActive, fallback: cheapState.fallbackActive, smart: cheapState.smartActive, grace: cheapState.graceActive, source: cheapState.source, soc: model.socPercent, auto: this.autoChargeActive, autoLabel: this.autoChargeLabel, exportArmed: this.eveningExcessExportArmed });
    const signatureChanged = signature !== this.lastAutomationSignature;
    this.lastAutomationSignature = signature;

    /*
     * GivHome evidence: do not use the signature as a command suppressor.
     * The 2026-08-21 failure audit showed the fallback cheap window was configured
     * and visible in readData, but enableCharge remained disabled all night.  A
     * cheap-window supervisor must therefore re-evaluate on every automation tick
     * and retry safely until HR96/charging is confirmed or a specific refusal is logged.
     */
    this.logBatteryCarePlan(batteryCarePlanForEvidence, cheapState, model, now, signatureChanged ? 'automation-evaluation' : 'automation-supervisor-repeat');

    const socBelowTarget = Number.isFinite(model.socPercent) && model.socPercent < overnightTarget;
    const aio = this.controlProfile?.kind === 'ch-aio';
    const overnightEnd = cheapState.fallbackWindowEnd;
    const hasWindowEnd = overnightEnd instanceof Date && !Number.isNaN(overnightEnd.getTime());
    const iogProtectedEnd = cheapState.protectedEnd instanceof Date && !Number.isNaN(cheapState.protectedEnd.getTime()) ? cheapState.protectedEnd : null;
    const smartProtectionActive = Boolean(this.applianceControl.features.homeBatteryProtectionDuringSmartSlots && cheapState.smartActive && iogProtectedEnd && (this.applianceControl.iogHomeBatteryProtectionMode !== 'charge' || this.iogChargeTimeAvailable(iogProtectedEnd.getTime(), now.getTime())) && !this.occurrenceStopped('Intelligent Octopus Go Home Battery Protection', now, iogProtectedEnd));
    const cheapOvernightWindowConfigured = Boolean(this.applianceControl.features.cheapOvernightCharging && cheapState.fallbackActive);
    const cheapOvernightOwnsWindow = cheapOvernightWindowConfigured && !this.occurrenceStopped('Cheap Overnight', now, overnightEnd);
    const overnightTopUpAllowed = cheapOvernightOwnsWindow && hasWindowEnd &&
      (aio || this.overnightTopUpAllowed(overnightEnd.getTime(), overnightTarget, model, now.getTime()));
    const chargeEnd = smartProtectionActive ? iogProtectedEnd : cheapState.cheapWindowEnd;
    const minutes = chargeEnd instanceof Date ? Math.max(1, Math.ceil((chargeEnd.getTime() - now.getTime()) / 60000)) : 0;
    // Restore the automatic owner from the journal after a child bridge restart.
    // Do not cycle an already enabled slot just to reconstruct in-memory state.
    if (aio && !this.autoChargeActive) {
      const owner = this.currentControlOwner('charge');
      if (owner?.phase === 'active' && (owner.source === 'Cheap Overnight' ||
          (owner.source === 'Intelligent Octopus Go Home Battery Protection' && smartProtectionActive &&
            !cheapOvernightOwnsWindow))) {
        const observed = await this.readChargePrestate();
        if (!this.ownedChargeTargetState(observed)) {
          this.log.warn('GivHome AIO automatic charge settings differ from the saved owner; discharge protection is unconfirmed');
          return;
        }
        this.autoChargeActive = true;
        this.autoChargeLabel = owner.source;
        this.autoChargeProtectedUntilMs = owner.endAtMs;
        this.activeChargeTarget = { source: owner.source, targetSoc: observed.HR116, startHmm: observed.HR94,
          endHmm: observed.HR95, powerPercent: observed.HR111, endAtMs: owner.endAtMs };
      }
    }
    const iogPauseOwner = this.currentControlOwner('pause');
    if (!this.autoChargeActive && iogPauseOwner?.source === 'Intelligent Octopus Go Home Battery Protection') {
      this.autoChargeActive = true;
      this.autoChargeLabel = 'Intelligent Octopus Go Home Battery Protection Pause';
      this.autoChargeProtectedUntilMs = iogPauseOwner.endAtMs;
    }
    const iogChargeOwner = this.currentControlOwner('charge');
    const ownedIogCharge = iogChargeOwner?.source === 'Intelligent Octopus Go Home Battery Protection';
    let isIogAutoCharge = this.autoChargeActive && this.autoChargeLabel === 'Intelligent Octopus Go Home Battery Protection';
    let isIogAutoPause = this.autoChargeActive && this.autoChargeLabel === 'Intelligent Octopus Go Home Battery Protection Pause';
    const isIogAutoProtection = isIogAutoCharge || isIogAutoPause;
    const batteryDischargeW = Number.isFinite(model.batteryDischargePowerW) ? model.batteryDischargePowerW : 0;
    const evSizedLoadW = Number.isFinite(model.loadPowerW) ? model.loadPowerW : 0;
    const protectedUntilChanged = Boolean(isIogAutoProtection && iogProtectedEnd && this.autoChargeProtectedUntilMs &&
      (iogProtectedEnd.getTime() > this.autoChargeProtectedUntilMs + 60000 ||
        (cheapState.graceActive && iogProtectedEnd.getTime() !== this.autoChargeProtectedUntilMs)));
    const repairBecauseDischarging = Boolean(smartProtectionActive && batteryDischargeW >= 250 && evSizedLoadW >= 2000);

    if (ownedIogCharge && !isIogAutoCharge && (!smartProtectionActive || cheapOvernightOwnsWindow)) {
      await this.cleanupApplianceCommandFamily('charge', 'Intelligent Octopus Go charge authority ended');
    }

    if (this.autoChargeActive) {
      if (isIogAutoProtection) {
        if (cheapOvernightOwnsWindow || !smartProtectionActive) {
          const reason = cheapOvernightOwnsWindow ? 'Cheap Overnight took command ownership' : 'Intelligent Octopus Go smart/grace window ended';
          const protectionFamily = isIogAutoPause ? 'pause' : 'charge';
          this.log.warn('GivHome evidence Intelligent Octopus Go restore queued: reason=%s protectionMode=%s family=%s cheapOvernightOwnsWindow=%s automaticMutationPath=%s', reason, this.applianceControl.iogHomeBatteryProtectionModeText || 'Charge mode', protectionFamily, cheapOvernightOwnsWindow ? 'yes' : 'no', this.applianceControl.automaticMutationPath);
          await this.cleanupApplianceCommandFamily(protectionFamily, reason);
          isIogAutoCharge = false;
          isIogAutoPause = false;
          this.log.warn('GivHome evidence Intelligent Octopus Go restore verified: family=%s reason=%s handoff=%s automaticMutationPath=%s', protectionFamily, reason, cheapOvernightOwnsWindow ? 'cheap-overnight' : 'eco-or-next-control', this.applianceControl.automaticMutationPath);
          if (!cheapOvernightOwnsWindow && !smartProtectionActive) return;
        }
      } else if (!cheapOvernightOwnsWindow || (!aio && !socBelowTarget)) {
        const reason = !cheapOvernightOwnsWindow ? 'configured overnight window ended' : 'target SOC reached';
        this.log.warn('GivHome evidence Cheap Overnight restore queued: reason=%s autoChargeLabel=%s automaticMutationPath=%s', reason, this.autoChargeLabel || 'unknown', this.applianceControl.automaticMutationPath);
        await this.cleanupApplianceCommandFamily('charge', reason);
        if (cheapOvernightOwnsWindow && hasWindowEnd && Number.isFinite(model.socPercent) &&
            model.socPercent >= overnightTarget && this.controlLedger) {
          this.controlLedger.overnightTargetReached = { endAtMs: overnightEnd.getTime(), target: overnightTarget };
          this.overnightTopUpReading = null;
          this.saveControlLedger();
        }
        this.log.warn('GivHome evidence Cheap Overnight restore verified: future schedules reconciled=yes reason=%s handoff=%s automaticMutationPath=%s', reason, smartProtectionActive ? 'intelligent-octopus-go' : 'eco', this.applianceControl.automaticMutationPath);
        if (!smartProtectionActive) return;
      }
    }

    if (aio && cheapOvernightOwnsWindow && this.autoChargeLabel === 'Cheap Overnight') {
      await this.reviewOvernightAioRate(this.currentControlOwner('charge'), batteryCarePlanForEvidence, now.getTime(), overnightTarget);
    }

    // The AIO's native charge slot uses its SOC target to stop charging.
    // Keep the slot armed even when already at target so Eco cannot take over.
    if (overnightTopUpAllowed && (aio || socBelowTarget) && !this.autoChargeActive) {
      const carePlan = getBatteryCarePlan({ model, cheapState, config: { ...this.applianceControl, targetSoc: overnightTarget }, now });
      // A full AIO still needs the native overnight slot for discharge protection.
      // Set a low rate for any subsequent one-point top-up in that same window.
      const holdCare = aio && carePlan.reason === 'soc-at-or-above-target' && Number.isFinite(model.socPercent)
        ? getBatteryCarePlan({ model: { socPercent: overnightTarget - 1 }, cheapState,
          config: { ...this.applianceControl, targetSoc: overnightTarget }, now }) : null;
      const lateCare = aio && carePlan.reason === 'not-enough-time' && Number.isFinite(model.socPercent)
        ? { active: true, targetSoc: overnightTarget, socGap: Math.max(1, overnightTarget - model.socPercent), catchUp: true } : null;
      const cheapMinutes = Math.max(1, Math.ceil((overnightEnd.getTime() - now.getTime()) / 60000));
      this.logCheapOvernightPlan({ active: true, reason: cheapState.smartActive || cheapState.graceActive ? 'user-configured-cheap-overnight-owns-iog-overlap' : 'main-overnight-cheap-window', cheapState, model, minutes: cheapMinutes, carePlan, trigger: 'fallback-cheap-window-supervisor' });
      await this.withManualChargeTransportGate('GivHome Cheap Overnight fallback charge', async () => {
        this.log.warn('GivHome evidence Cheap Overnight command started: source=fallback-cheap-window minutes=%s batteryCare=%s smartActive=%s graceActive=%s iogCommandWritesSuppressed=yes automaticMutationPath=%s', cheapMinutes, carePlan.active ? 'yes' : 'no', cheapState.smartActive ? 'yes' : 'no', cheapState.graceActive ? 'yes' : 'no', this.applianceControl.automaticMutationPath);
        await this.startTimedChargeCommand({ displayName: 'Cheap Overnight', minutes: cheapMinutes }, { automatic: true, label: 'Cheap Overnight', startDate: now, endDate: overnightEnd, targetSoc: overnightTarget, batteryCarePlan: { ...(holdCare || lateCare || carePlan), endAtMs: overnightEnd.getTime() } });
      });
      this.autoChargeActive = true;
      this.autoChargeLabel = 'Cheap Overnight';
      this.autoChargeProtectedUntilMs = overnightEnd.getTime();
      const verify = await this.readChargePrestate();
      this.log.warn('GivHome evidence Cheap Overnight command verified: HR20=%s HR94=%s HR95=%s HR96=%s HR111=%s HR116=%s HR242=%s minutes=%s source=fallback-cheap-window iogObservesOnlyDuringCheapOvernight=yes automaticMutationPath=%s', verify.HR20, verify.HR94, verify.HR95, verify.HR96, verify.HR111, verify.HR116, verify.HR242 === null ? 'n/a' : verify.HR242, cheapMinutes, this.applianceControl.automaticMutationPath);
      if (verify.HR96 !== 1) throw new Error(`Cheap Overnight verification failed: expected HR96=1 actual=${verify.HR96}`);
      this.log.warn('GivHome evidence Cheap Overnight charging requested: source=fallback-cheap-window soc=%s targetSoc=%s chargeRatePercent=%s estimatedChargeKw=%s windowEnd=%s automaticMutationPath=%s', model.socPercent, overnightTarget, carePlan.active ? carePlan.chargeRatePercent : 'prestate-or-default', carePlan.active && Number.isFinite(carePlan.estimatedChargeKw) ? carePlan.estimatedChargeKw.toFixed(2) : 'n/a', overnightEnd.toISOString(), this.applianceControl.automaticMutationPath);
      return;
    }

    const iogPauseManualSuppressed = Boolean(
      this.iogPauseSuppressedUntilMs
      && iogProtectedEnd
      && now.getTime() < this.iogPauseSuppressedUntilMs
      && this.applianceControl.iogHomeBatteryProtectionMode !== 'charge'
    );

    if (smartProtectionActive && iogPauseManualSuppressed) {
      this.log.warn('GivHome Intelligent Octopus Go pause protection suppressed by manual Eco override until current smart/grace window ends: suppressedUntil=%s protectionMode=%s source=iog-home-battery-protection', dateToDisplayHmm(new Date(this.iogPauseSuppressedUntilMs)), this.applianceControl.iogHomeBatteryProtectionModeText || 'Pause mode');
      return;
    }

    if (!smartProtectionActive && this.iogPauseSuppressedUntilMs && now.getTime() >= this.iogPauseSuppressedUntilMs) {
      this.iogPauseSuppressedUntilMs = 0;
    }

    if (smartProtectionActive && cheapOvernightWindowConfigured) {
      this.log.warn('GivHome evidence Intelligent Octopus Go observes only: smartActive=%s graceActive=%s protectedUntil=%s CheapOvernightActive=yes commandWrites=no handoffAtCheapEnd=yes automaticMutationPath=%s', cheapState.smartActive ? 'yes' : 'no', cheapState.graceActive ? 'yes' : 'no', iogProtectedEnd ? dateToDisplayHmm(iogProtectedEnd) : 'none', this.applianceControl.automaticMutationPath);
      return;
    }

    if (smartProtectionActive && isIogAutoPause && this.isCeAcCoupledProfile()) {
      await this.withManualChargeTransportGate('GivHome CE IOG pause verification', () =>
        this.verifyOwnedCeIogPause(iogProtectedEnd, { dischargeObserved: repairBecauseDischarging }));
      return;
    }

    if (smartProtectionActive && (!(isIogAutoCharge || isIogAutoPause) || protectedUntilChanged || repairBecauseDischarging)) {
      const carePlan = { active: false, reason: 'home-battery-protection-not-battery-care' };
      const trigger = !isIogAutoProtection ? 'smart-slot-home-battery-protection-start' : protectedUntilChanged ? 'smart-slot-home-battery-protection-extend' : 'smart-slot-home-battery-protection-repair-discharge';
      const protectionMode = this.applianceControl.iogHomeBatteryProtectionMode || 'charge';
      const protectionModeText = this.applianceControl.iogHomeBatteryProtectionModeText || 'Charge mode';
      this.logBatteryCarePlan(getBatteryCarePlan({ model, cheapState, config: this.applianceControl, now }), cheapState, model, now, trigger);
      this.log.warn('GivHome evidence Intelligent Octopus Go protection decision: trigger=%s protectionMode=%s smartActive=%s graceActive=%s soc=%s targetSoc=%s batteryDischargeW=%s loadW=%s protectedUntil=%s previousProtectedUntil=%s willQueue=yes reason=continuous-enforcement automaticMutationPath=%s', trigger, protectionModeText, cheapState.smartActive ? 'yes' : 'no', cheapState.graceActive ? 'yes' : 'no', model.socPercent, this.applianceControl.iogChargeTargetSoc ?? 100, batteryDischargeW, evSizedLoadW, iogProtectedEnd ? dateToDisplayHmm(iogProtectedEnd) : 'none', this.autoChargeProtectedUntilMs ? dateToDisplayHmm(new Date(this.autoChargeProtectedUntilMs)) : 'none', this.applianceControl.automaticMutationPath);
      if (protectionMode === 'charge') {
        const chargeAuthority = () => {
          this.updateIogQualification(Date.now());
          const refreshed = getMergedCheapState(new Date(), this.octopusState.dispatches, this.applianceControl, this.octopusState);
          const bonus=require('./lib/bonus-control').nowDecision(this);
          return bonus.allowed&&!bonus.free&&!(bonus.night&&(bonus.wall||this.config.powerUpBatteryControl===true))&&refreshed.smartActive && refreshed.protectedEnd?.getTime() === iogProtectedEnd.getTime() && this.iogChargeTimeAvailable(iogProtectedEnd.getTime());
        };
        const started = await this.withManualChargeTransportGate('GivHome evidence smart-slot home-battery protection charge-mode enforce', async () => {
          if (!chargeAuthority()) return false;
          return this.startTimedChargeCommand({ displayName: 'Intelligent Octopus Go Home Battery Protection', minutes }, { automatic: true, label: 'Intelligent Octopus Go Home Battery Protection', startDate: now, endDate: iogProtectedEnd, targetSoc: this.applianceControl.iogChargeTargetSoc ?? 100, powerPercent: 100, batteryCarePlan: carePlan, chargeAuthority });
        });
        if (started === false) return;
        this.autoChargeLabel = 'Intelligent Octopus Go Home Battery Protection';
      } else {
        const verified = await this.withManualChargeTransportGate('GivHome evidence smart-slot home-battery protection pause-mode enforce', async () => {
          return this.startIogPauseProtectionCommand({ mode: protectionMode, automatic: true, label: 'Intelligent Octopus Go Home Battery Protection', startDate: now, endDate: iogProtectedEnd, minutes });
        });
        if (verified === false && (aio || this.isCeAcCoupledProfile())) return;
        this.autoChargeLabel = 'Intelligent Octopus Go Home Battery Protection Pause';
      }
      this.autoChargeActive = true;
      this.autoChargeProtectedUntilMs = iogProtectedEnd.getTime();
      this.log.warn('GivHome evidence Intelligent Octopus Go home-battery protection active: mins=%s source=%s protectionMode=%s protectedUntil=%s returnToPreviousStateAfterWindow=yes graceMinutes=%s enforcement=continuous', minutes, cheapState.source, protectionModeText, dateToDisplayHmm(iogProtectedEnd), this.applianceControl.graceMinutes);
      return;
    }

    if (cheapState.fallbackActive && !cheapState.smartActive && !cheapState.graceActive && !this.autoChargeActive) {
      this.logCheapOvernightPlan({ active: false, reason: !this.applianceControl.features.cheapOvernightCharging ? 'cheap-overnight-disabled' : !socBelowTarget ? 'soc-at-or-above-target' : !hasWindowEnd ? 'cheap-window-end-unavailable' : cheapOvernightOwnsWindow && !overnightTopUpAllowed ? 'waiting-for-sustained-soc-drop' : 'conditions-not-met', cheapState, model, minutes, carePlan: batteryCarePlanForEvidence, trigger: 'fallback-cheap-window-supervisor' });
    }

    if (agileOptimisation.owned(this.currentControlOwner('export'))) return;
    profitGuard.warm(this, +now);
    const eveningOwner = profitGuard.enabled(this) && this.currentControlOwner('export');
    if (profitGuard.enabled(this) && eveningOwner?.source === profitGuard.SOURCE) {
      try {
        profitGuard.check(this, new Date(eveningOwner.capturedAt), eveningOwner.endAtMs);
      } catch (error) {
        this.logEveningExcessExportDecision('Agile Outgoing Profit Guard stopping owned export: ' + error.message);
        await this.cleanupApplianceCommandFamily('export', 'Evening Excess Export price protection', eveningOwner.id);
        return;
      }
    }
    if (require('./lib/predictive-power-up').priority(this,Date.now()).hold) return;
    const eeeRecovered = await this.recoverEveningExcessExportFromInverter(model, cheapState, now);
    if (eeeRecovered) return;

    if (await require('./lib/holiday-mode').reconcile(this)) return;
    const agileHandled = await this.applyOctopusAgileOutgoingAutoExport(model, cheapState, now);
    if (agileHandled) return;

    await this.recoverOctopusFluxExportFromInverter(model, cheapState, now);
    const flux = this.evaluateOctopusFluxExport(model, cheapState, now);
    if (flux?.stopReason) {
      this.log.warn('GivHome evidence Octopus Flux Export stop queued: reason=%s observedBatteryKwh=%s expectedBatteryKwh=%s requestedEnergyBudgetKwh=%s effectivePlanningKw=%s automaticMutationPath=%s', flux.stopReason, flux.observed?.observedBatteryKwh?.toFixed ? flux.observed.observedBatteryKwh.toFixed(3) : 'unknown', Number(this.activeOctopusFluxExportSlot?.expectedBatteryKwh || 0).toFixed(3), Number(this.activeOctopusFluxExportSlot?.requestedEnergyBudgetKwh || this.activeOctopusFluxExportSlot?.expectedBatteryKwh || 0).toFixed(3), flux.observed?.effectivePlanningKw?.toFixed ? flux.observed.effectivePlanningKw.toFixed(1) : 'unknown', this.applianceControl.automaticMutationPath);
      this.markOctopusFluxExportCompleted(flux.stopReason, now);
      await this.cleanupApplianceCommandFamily('export', `Octopus Flux Export ${flux.stopReason}`);
      return;
    }
    if (flux?.start && !this.occurrenceStopped('Octopus Flux Export', now, flux.end)) {
      await this.withManualChargeTransportGate('GivHome Octopus Flux Export', async () => {
        await this.startTimedExportCommand({ displayName: 'Octopus Flux Export', minutes: flux.minutes }, { automatic: true, label: 'Octopus Flux Export', startDate: flux.start, endDate: flux.end, powerKw: this.applianceControl.octopusFluxExportPowerKw, powerPercent: this.applianceControl.octopusFluxExportPowerPercent, exportTargetSoc: flux.reserveSoc, exportFamily: 'octopus-flux-export', exportSource: 'octopus-flux-peak-planner' });
      });
      this.octopusFluxExportObservedBatteryKwh = 0;
      this.octopusFluxExportObservedGridKwh = 0;
      this.octopusFluxExportLastObservedAtMs = 0;
      this.activeOctopusFluxExportSlot = { start: flux.start, end: flux.end, minutes: flux.minutes, profileKind: this.isChAioProfile() ? 'ch-aio' : 'ce-ac', powerPercent: flux.powerDecision?.powerPercent || this.applianceControl.octopusFluxExportPowerPercent, powerKw: this.applianceControl.octopusFluxExportPowerKw, requestedPowerKw: flux.requestedPowerKw, effectivePlanningKw: flux.effectivePlanningKw, expectedBatteryKwh: flux.expectedBatteryKwh, requestedEnergyBudgetKwh: flux.requestedEnergyBudgetKwh || flux.expectedBatteryKwh, effectivePhysicalKwhAtPlannedRuntime: flux.effectivePhysicalKwhAtPlannedRuntime, observedBatteryKwh: 0, observedGridKwh: 0, reserveSoc: flux.reserveSoc, reserveKwh: flux.reserveKwh, availableKwh: flux.availableKwh, powerRatioRegister: 'HR112', powerRatioAuthority: flux.powerRatioAuthority, energyBudgetAuthority: 'requested-power-kwh-budget-observed-discharge-metering', source: 'octopus-flux-peak-planner' };
      this.octopusFluxExportActive = true;
      this.persistOctopusFluxExportMemory(this.activeOctopusFluxExportSlot, 'planner-started');
      this.scheduleApplianceCommandCleanup(COMMAND_KINDS.OCTOPUS_FLUX_EXPORT, 'export', flux.minutes);
      this.log.warn('GivHome evidence Octopus Flux Export command queued: start=%s end=%s minutes=%s reserveSoc=%s reserveKwh=%s availableKwh=%s requestedPowerKw=%s effectivePlanningKw=%s expectedBatteryKwh=%s requestedEnergyBudgetKwh=%s energyBudgetAuthority=requested-power-kwh-budget-observed-discharge-metering memorySaved=yes automaticMutationPath=%s', dateToHmm(flux.start), dateToHmm(flux.end), flux.minutes, flux.reserveSoc, flux.reserveKwh.toFixed(2), flux.availableKwh.toFixed(2), flux.requestedPowerKw.toFixed(1), flux.effectivePlanningKw.toFixed(1), flux.expectedBatteryKwh.toFixed(2), Number(flux.requestedEnergyBudgetKwh || flux.expectedBatteryKwh).toFixed(2), this.applianceControl.automaticMutationPath);
      return;
    }

    if (eveningOwner && eveningOwner.source !== profitGuard.SOURCE) return;
    if (agileOptimisation.enabled(this) && await agileOptimisation.reconcile(this)) return;
    const eee = this.evaluateEveningExcessExport(model, cheapState, now);
    if (eee?.start && !this.occurrenceStopped('Evening Excess Export', now, eee.end)) {
      await this.withManualChargeTransportGate('GivHome Evening Excess Export', async () => {
        await this.startTimedExportCommand({ displayName: 'Evening Excess Export', minutes: eee.minutes }, { automatic: true, label: 'Evening Excess Export', startDate: eee.start, endDate: eee.end, powerKw: this.applianceControl.eveningExportPowerKw, powerPercent: this.applianceControl.eveningExportPowerPercent, exportTargetSoc: this.applianceControl.eveningExportReserveSoc, exportFamily: 'evening-excess-export', exportSource: 'evening-excess-export-slider' });
      });
      this.activeExcessExportSlot = { start: eee.start, end: eee.end, minutes: eee.minutes, profileKind: this.isChAioProfile() ? 'ch-aio' : 'ce-ac', powerPercent: this.applianceControl.eveningExportPowerPercent, powerKw: this.applianceControl.eveningExportPowerKw, reserveSoc: this.applianceControl.eveningExportReserveSoc, source: 'planner' };
      this.excessEnergyExportActive = true;
      this.persistEveningExcessExportMemory(this.activeExcessExportSlot, 'planner-started');
      this.scheduleApplianceCommandCleanup(COMMAND_KINDS.EVENING_EXCESS_EXPORT, 'export', eee.minutes);
      this.log.warn('GivHome evidence Evening Excess Export command queued: start=%s end=%s minutes=%s memorySaved=yes automaticMutationPath=%s', dateToHmm(eee.start), dateToHmm(eee.end), eee.minutes, this.applianceControl.automaticMutationPath);
    }
  }

  logCheapOvernightPlan({ active, reason, cheapState, model, minutes, carePlan, trigger }) {
    const estimatedChargeKw = carePlan && Number.isFinite(carePlan.estimatedChargeKw) ? carePlan.estimatedChargeKw.toFixed(2) : 'n/a';
    const chargeRatePercent = carePlan && Number.isFinite(carePlan.chargeRatePercent) ? carePlan.chargeRatePercent : 'n/a';
    this.log.warn('GivHome evidence Cheap Overnight plan: trigger=%s active=%s reason=%s source=fallback-cheap-window fallbackActive=%s smartActive=%s graceActive=%s cheapStart=%s cheapEnd=%s remainingMinutes=%s soc=%s targetSoc=%s batteryCare=%s calculatedHr111Percent=%s estimatedChargeKw=%s enableCheapOvernightCharging=%s returnToEcoAfterWindow=yes automaticMutationPath=%s',
      trigger || 'unknown',
      active ? 'yes' : 'no',
      reason || 'unknown',
      cheapState?.fallbackActive ? 'yes' : 'no',
      cheapState?.smartActive ? 'yes' : 'no',
      cheapState?.graceActive ? 'yes' : 'no',
      this.applianceControl.cheapStart,
      this.applianceControl.cheapEnd,
      Number.isFinite(minutes) ? minutes : 'n/a',
      model?.socPercent ?? 'unknown',
      this.effectiveOvernightTarget(cheapState),
      carePlan?.active ? 'yes' : 'no',
      chargeRatePercent,
      estimatedChargeKw,
      this.applianceControl.features.cheapOvernightCharging ? 'yes' : 'no',
      this.applianceControl.automaticMutationPath
    );
  }

  logBatteryCarePlan(plan, cheapState, model, now, trigger) {
    const batteryCareEnabled = this.applianceControl.features.batteryCare === true;
    const batteryCareActive = plan?.active === true;
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    if (!batteryCareActive) {
      const signature = [
        'disabled',
        plan?.reason || 'unknown',
        cheapState?.source || 'unknown',
        cheapState?.fallbackActive ? 'fallback' : 'no-fallback',
        cheapState?.smartActive ? 'smart' : 'no-smart',
        cheapState?.graceActive ? 'grace' : 'no-grace',
        this.applianceControl.cheapStart,
        this.applianceControl.cheapEnd,
        this.applianceControl.graceMinutes
      ].join('|');
      if (signature === this.lastBatteryCarePlanLogSignature && nowMs - this.lastBatteryCarePlanLogMs < this.batteryCareIdleLogIntervalMs) {
        return;
      }
      this.lastBatteryCarePlanLogSignature = signature;
      this.lastBatteryCarePlanLogMs = nowMs;
    } else {
      this.lastBatteryCarePlanLogSignature = '';
      this.lastBatteryCarePlanLogMs = 0;
    }

    const remainingMinutes = plan && Number.isFinite(plan.remainingMinutes) ? plan.remainingMinutes : 'n/a';
    const requiredAverageKw = plan && Number.isFinite(plan.requiredAverageKw) ? plan.requiredAverageKw.toFixed(2) : 'n/a';
    const calculatedHr111Percent = plan && Number.isFinite(plan.chargeRatePercent) ? plan.chargeRatePercent : 'n/a';
    const estimatedChargeKw = plan && Number.isFinite(plan.estimatedChargeKw) ? plan.estimatedChargeKw.toFixed(2) : 'n/a';
    const energyNeededKwh = plan && Number.isFinite(plan.energyNeededKwh) ? plan.energyNeededKwh.toFixed(2) : 'n/a';
    const socGap = plan && Number.isFinite(plan.socGap) ? plan.socGap : 'n/a';
    this.log.warn('GivHome evidence Battery Care plan: trigger=%s enabled=%s active=%s reason=%s source=%s fallbackActive=%s smartActive=%s graceActive=%s cheapStart=%s cheapEnd=%s graceMinutes=%s soc=%s targetSoc=%s socGap=%s remainingMinutes=%s batteryCapacityKwh=%s maxBatteryChargePowerKw=%s batteryCareMode=%s minimumOvernightMinutes=%s energyNeededKwh=%s requiredAverageKw=%s legacyHr111EstimatePercent=%s legacyEstimatedChargeKw=%s route=profile-dependent scope=main-overnight-cheap-window-only excludes=short-IOG-dispatches,grace-periods,manual-tiles automaticMutationPath=%s',
      trigger || 'unknown',
      this.applianceControl.features.batteryCare ? 'yes' : 'no',
      plan?.active ? 'yes' : 'no',
      plan?.active ? 'active' : (plan?.reason || 'unknown'),
      cheapState?.source || 'unknown',
      cheapState?.fallbackActive ? 'yes' : 'no',
      cheapState?.smartActive ? 'yes' : 'no',
      cheapState?.graceActive ? 'yes' : 'no',
      this.applianceControl.cheapStart,
      this.applianceControl.cheapEnd,
      this.applianceControl.graceMinutes,
      Number.isFinite(model?.socPercent) ? model.socPercent : 'unknown',
      this.effectiveOvernightTarget(cheapState),
      socGap,
      remainingMinutes,
      this.applianceControl.batteryCapacityKwh,
      this.applianceControl.maxBatteryChargePowerKw,
      this.applianceControl.batteryCareMode,
      this.applianceControl.batteryCareMinimumWindowMinutes,
      energyNeededKwh,
      requiredAverageKw,
      calculatedHr111Percent,
      estimatedChargeKw,
      this.applianceControl.automaticMutationPath);
  }

  octopusAgileOutgoingStatePath() {
    return this.stateFilePath('octopus_agile_outgoing_auto_export_state');
  }

  getOctopusAgileOutgoingTariffCode() {
    const configured = String(this.applianceControl.octopusAgileOutgoingTariffCode || '').trim().toUpperCase();
    if (configured) return configured;
    const product = String(this.applianceControl.octopusAgileOutgoingProductCode || 'AGILE-OUTGOING-19-05-13').trim().toUpperCase();
    const region = String(this.applianceControl.octopusAgileOutgoingRegionCode || '').trim().toUpperCase();
    const safeRegion = /^[A-P]$/.test(region) ? region : 'J';
    return `E-1R-${product}-${safeRegion}`;
  }

  isOctopusAgileOutgoingLiveEnabled() {
    if (this.config?.marstekIntegrationEnabled === true || this.applianceControl.octopusAgileOutgoingDryRun) return false;
    return String(this.applianceControl.octopusAgileOutgoingLiveAcknowledgement || '').trim() === 'ENABLE_AGILE_OUTGOING_LIVE_EXPORT';
  }

  localDayKey(date = new Date()) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  loadOctopusAgileOutgoingState() {
    const fallback = { version: '4.0.0', serial: this.inverterSerial, dayKey: this.localDayKey(), daily: { plannedKwh: 0, observedInverterKwh: 0, estimatedValuePence: 0 }, slots: [], activeSlot: null };
    const payload = loadJson(this.octopusAgileOutgoingStatePath(), fallback) || fallback;
    if (payload.serial && payload.serial !== this.inverterSerial) return fallback;
    if (payload.dayKey !== this.localDayKey()) {
      return { ...fallback, learning: payload.learning || fallback.learning || {}, previousDay: { dayKey: payload.dayKey, daily: payload.daily || {}, slots: payload.slots || [], plan: payload.plan || null } };
    }
    payload.version = payload.version || '1.1.0-beta.11';
    payload.serial = this.inverterSerial;
    payload.daily = payload.daily || { plannedKwh: 0, observedInverterKwh: 0, estimatedValuePence: 0 };
    payload.slots = Array.isArray(payload.slots) ? payload.slots : [];
    return payload;
  }

  saveOctopusAgileOutgoingState(payload) {
    const state = payload || this.loadOctopusAgileOutgoingState();
    state.version = '1.1.0-beta.11';
    state.serial = this.inverterSerial;
    state.dayKey = this.localDayKey();
    state.updatedAt = new Date().toISOString();
    saveJson(this.octopusAgileOutgoingStatePath(), state);
    return state;
  }

  persistOctopusAgileOutgoingMemory(slot, reason) {
    const state = this.loadOctopusAgileOutgoingState();
    const activeSlot = {
      start: slot.start instanceof Date ? slot.start.toISOString() : slot.start,
      end: slot.end instanceof Date ? slot.end.toISOString() : slot.end,
      minutes: slot.minutes,
      profileKind: slot.profileKind,
      powerPercent: slot.powerPercent,
      powerKw: slot.powerKw,
      reserveSoc: slot.reserveSoc,
      reserveKwh: slot.reserveKwh,
      availableKwh: slot.availableKwh,
      pricePence: slot.pricePence,
      expectedKwh: slot.expectedKwh,
      expectedValuePence: slot.expectedValuePence,
      observedInverterKwh: Number(slot.observedInverterKwh || 0),
      source: slot.source || 'octopus-agile-export-autopilot',
      reason: reason || 'agile-outgoing-export-start'
    };
    state.activeSlot = activeSlot;
    const exists = state.slots.some((candidate) => candidate.start === activeSlot.start && candidate.end === activeSlot.end && candidate.source === activeSlot.source);
    if (!exists) state.slots.push(activeSlot);
    state.daily.plannedKwh = Number((Number(state.daily.plannedKwh || 0) + Number(activeSlot.expectedKwh || 0)).toFixed(4));
    state.daily.estimatedValuePence = Number((Number(state.daily.estimatedValuePence || 0) + Number(activeSlot.expectedValuePence || 0)).toFixed(2));
    this.saveOctopusAgileOutgoingState(state);
    this.log.warn('GivHome evidence Octopus Agile Export memory saved: start=%s end=%s pricePence=%s expectedKwh=%s expectedValuePence=%s reason=%s automaticMutationPath=absent', activeSlot.start ? dateToDisplayHmm(new Date(activeSlot.start)) : 'unknown', activeSlot.end ? dateToDisplayHmm(new Date(activeSlot.end)) : 'unknown', activeSlot.pricePence, activeSlot.expectedKwh, activeSlot.expectedValuePence, activeSlot.reason);
  }

  loadOctopusAgileOutgoingMemory() {
    const payload = this.loadOctopusAgileOutgoingState();
    const slot = payload.activeSlot;
    if (!slot) return;
    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    this.activeOctopusAgileOutgoingSlot = { ...slot, start, end, recoveredFromMemory: true };
    this.octopusAgileOutgoingObservedExportKwh = Number(slot.observedInverterKwh || 0);
    this.octopusAgileOutgoingLastObservedAtMs = Date.now();
    if (end > new Date() && this.applianceControl.features.octopusAgileOutgoingExport) this.octopusAgileOutgoingExportArmed = true;
    this.log.warn('GivHome evidence Octopus Agile Export memory loaded: start=%s end=%s activeNow=%s observedGridExportKwh=%s automaticMutationPath=absent', dateToDisplayHmm(start), dateToDisplayHmm(end), new Date() < end ? 'yes' : 'no', this.octopusAgileOutgoingObservedExportKwh.toFixed(3));
  }

  clearOctopusAgileOutgoingMemory() {
    const state = this.loadOctopusAgileOutgoingState();
    state.activeSlot = null;
    this.octopusAgileOutgoingExportActive = false;
    this.activeOctopusAgileOutgoingSlot = null;
    this.octopusAgileOutgoingObservedExportKwh = 0;
    this.octopusAgileOutgoingLastObservedAtMs = 0;
    try { this.saveOctopusAgileOutgoingState(state); } catch {}
  }

  async fetchOctopusAgileOutgoingRates(force = false, now = new Date()) {
    if (!this.applianceControl.features.octopusAgileOutgoingExport) return [];
    const productCode = String(this.applianceControl.octopusAgileOutgoingProductCode || 'AGILE-OUTGOING-19-05-13').trim().toUpperCase();
    const tariffCode = this.getOctopusAgileOutgoingTariffCode();
    const cacheAgeMs = Date.now() - Number(this.octopusAgileOutgoingPrices.fetchedAtMs || 0);
    if (!force && this.octopusAgileOutgoingPrices.productCode === productCode && this.octopusAgileOutgoingPrices.tariffCode === tariffCode && Array.isArray(this.octopusAgileOutgoingPrices.rates) && this.octopusAgileOutgoingPrices.rates.length > 0 && cacheAgeMs < 15 * 60 * 1000) {
      return this.octopusAgileOutgoingPrices.rates.map((rate) => ({ ...rate, start: new Date(rate.start), end: new Date(rate.end) }));
    }
    if (this.octopusAgileOutgoingFetchInFlight) return this.octopusAgileOutgoingFetchInFlight;

    this.octopusAgileOutgoingFetchInFlight = (async () => {
      const periodFrom = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
      const periodTo = new Date(now.getTime() + 36 * 60 * 60 * 1000).toISOString();
      const url = `https://api.octopus.energy/v1/products/${encodeURIComponent(productCode)}/electricity-tariffs/${encodeURIComponent(tariffCode)}/standard-unit-rates/?period_from=${encodeURIComponent(periodFrom)}&period_to=${encodeURIComponent(periodTo)}&page_size=1500`;
      const body = await require('./lib/octopus-budget').tariff(fetch,url);
      const rows = Array.isArray(body?.results) ? body.results : [];
      const rates = rows.map((row) => {
        const start = new Date(row.valid_from);
        const end = new Date(row.valid_to);
        const price = Number.isFinite(Number(row.value_inc_vat)) ? Number(row.value_inc_vat) : Number(row.value_exc_vat);
        return { start, end, pricePence: price };
      }).filter((rate) => rate.start instanceof Date && rate.end instanceof Date && !Number.isNaN(rate.start.getTime()) && !Number.isNaN(rate.end.getTime()) && rate.end > rate.start && Number.isFinite(rate.pricePence)).sort((a, b) => a.start - b.start);
      this.octopusAgileOutgoingPrices = { fetchedAtMs: Date.now(), productCode, tariffCode, rates: rates.map((rate) => ({ start: rate.start.toISOString(), end: rate.end.toISOString(), pricePence: rate.pricePence })), error: '' };
      this.log.warn('GivHome evidence Octopus Agile Export price poll ok: product=%s tariff=%s rates=%s periodFrom=%s periodTo=%s source=octopus-public-tariff-api', productCode, tariffCode, rates.length, periodFrom, periodTo);
      return rates;
    })();

    try {
      return await this.octopusAgileOutgoingFetchInFlight;
    } catch (err) {
      this.octopusAgileOutgoingPrices.error = err && err.message ? err.message : String(err);
      this.log.warn('GivHome evidence Octopus Agile Export price poll failed: product=%s tariff=%s error=%s failClosed=yes', productCode, tariffCode, this.octopusAgileOutgoingPrices.error);
      return [];
    } finally {
      this.octopusAgileOutgoingFetchInFlight = null;
    }
  }

  getOctopusAgileOutgoingDayCode(date = new Date()) {
    const codes = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    return codes[date.getDay()] || 'unknown';
  }

  getOctopusAgileOutgoingDayLabel(date = new Date()) {
    const labels = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
    return labels[this.getOctopusAgileOutgoingDayCode(date)] || 'Unknown';
  }

  formatOctopusAgileOutgoingDaysToRun() {
    const days = Array.isArray(this.applianceControl.octopusAgileOutgoingDaysToRun) ? this.applianceControl.octopusAgileOutgoingDaysToRun : [];
    return days.length ? days.join(',') : 'none';
  }

  isOctopusAgileOutgoingRunDay(date = new Date()) {
    const days = Array.isArray(this.applianceControl.octopusAgileOutgoingDaysToRun) ? this.applianceControl.octopusAgileOutgoingDaysToRun : [];
    return days.includes(this.getOctopusAgileOutgoingDayCode(date));
  }

  formatOctopusFluxDaysToRun() {
    const days = Array.isArray(this.applianceControl.octopusFluxDaysToRun) ? this.applianceControl.octopusFluxDaysToRun : [];
    return days.length ? days.join(',') : 'none';
  }

  isOctopusFluxRunDay(date = new Date()) {
    const days = Array.isArray(this.applianceControl.octopusFluxDaysToRun) ? this.applianceControl.octopusFluxDaysToRun : [];
    return days.includes(this.getOctopusAgileOutgoingDayCode(date));
  }

  getOctopusAgileOutgoingSlotSearchMode() {
    return String(this.applianceControl.octopusAgileOutgoingSlotSearchMode || 'anyHighValue');
  }

  formatOctopusAgileOutgoingAllowedWindow() {
    const mode = this.getOctopusAgileOutgoingSlotSearchMode();
    if (mode === 'anyHighValue') return 'any-high-value-slot';
    if (mode === 'daytimeOnly') return 'daytime-only-06:00-22:00';
    if (mode === 'eveningFocus') return 'evening-focus-16:00-23:30';
    return `custom-${this.applianceControl.octopusAgileOutgoingAllowedStartTime}-${this.applianceControl.octopusAgileOutgoingAllowedEndTime}`;
  }

  isWithinClockWindow(date, startMinutes, endMinutes) {
    if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) return false;
    const minutes = date.getHours() * 60 + date.getMinutes();
    if (startMinutes < endMinutes) return minutes >= startMinutes && minutes < endMinutes;
    return minutes >= startMinutes || minutes < endMinutes;
  }

  isWithinOctopusAgileAllowedWindow(date) {
    const mode = this.getOctopusAgileOutgoingSlotSearchMode();
    if (mode === 'anyHighValue') return true;
    if (mode === 'daytimeOnly') return this.isWithinClockWindow(date, 6 * 60, 22 * 60);
    if (mode === 'eveningFocus') return this.isWithinClockWindow(date, 16 * 60, 23 * 60 + 30);
    const start = clockTimeStringToMinutes(this.applianceControl.octopusAgileOutgoingAllowedStartTime);
    const end = clockTimeStringToMinutes(this.applianceControl.octopusAgileOutgoingAllowedEndTime);
    return this.isWithinClockWindow(date, start, end);
  }

  rateIsAllowedForOctopusAgile(rate) {
    if (!rate?.start || !rate?.end) return false;
    const midpoint = new Date((rate.start.getTime() + rate.end.getTime()) / 2);
    return this.isWithinOctopusAgileAllowedWindow(midpoint);
  }

  getCurrentAgileRate(rates, now = new Date()) {
    return rates.find((rate) => now >= rate.start && now < rate.end) || null;
  }

  updateOctopusAgileOutgoingLearning(model, now = new Date()) {
    if (!this.applianceControl.features.octopusAgileOutgoingExport) return null;
    if (this.applianceControl.octopusAgileOutgoingLearningMode === 'off') return null;
    if (!model) return null;
    const state = this.loadOctopusAgileOutgoingState();
    state.learning = updateAgileExportAutopilotLearningState(state.learning || {}, model, now, { alpha: 0.16 });
    state.learningMode = this.applianceControl.octopusAgileOutgoingLearningMode;
    const sinceSaveMs = Date.now() - Number(this.octopusAgileOutgoingLastLearningSaveMs || 0);
    if (sinceSaveMs > 5 * 60 * 1000 || !state.learningLastLoggedAt) {
      state.learningLastLoggedAt = now.toISOString();
      this.octopusAgileOutgoingLastLearningSaveMs = Date.now();
      try { this.saveOctopusAgileOutgoingState(state); } catch {}
      const sample = state.learning.lastSample || {};
      this.log.info('GivHome evidence Octopus Agile Export learning sample: mode=%s samples=%s halfHour=%s soc=%s pvKw=%s loadKw=%s gridExportKw=%s batteryDischargeKw=%s source=local-telemetry noInverterWrites=yes',
        this.applianceControl.octopusAgileOutgoingLearningMode,
        state.learning.samples || 0,
        state.learning && state.learning.lastSample ? dateToDisplayHmm(now) : 'unknown',
        sample.soc === null ? 'n/a' : sample.soc,
        Number.isFinite(Number(sample.pvKw)) ? Number(sample.pvKw).toFixed(3) : 'n/a',
        Number.isFinite(Number(sample.loadKw)) ? Number(sample.loadKw).toFixed(3) : 'n/a',
        Number.isFinite(Number(sample.gridExportKw)) ? Number(sample.gridExportKw).toFixed(3) : 'n/a',
        Number.isFinite(Number(sample.batteryDischargeKw)) ? Number(sample.batteryDischargeKw).toFixed(3) : 'n/a');
    }
    return state.learning;
  }

  getOctopusAgileOutgoingExecutionStage() {
    return String(this.applianceControl.octopusAgileOutgoingExecutionStage || 'plannerOnly');
  }

  octopusAgileOutgoingStageAllowsLiveExecution() {
    const stage = this.getOctopusAgileOutgoingExecutionStage();
    return stage === 'singleSlot' || stage === 'multiSlot' || stage === 'adaptive';
  }

  octopusAgileOutgoingStageAllowsMultipleSlots() {
    const stage = this.getOctopusAgileOutgoingExecutionStage();
    return stage === 'multiSlot' || stage === 'adaptive';
  }

  countOctopusAgileOutgoingExecutedSlots(state) {
    const slots = Array.isArray(state?.slots) ? state.slots : [];
    return slots.filter((slot) => slot && slot.source === 'octopus-agile-export-autopilot' && (slot.startedAt || slot.reason === 'planner-started')).length;
  }

  persistOctopusAgileOutgoingDailyPlan(plan, now = new Date()) {
    const state = this.loadOctopusAgileOutgoingState();
    const selected = Array.isArray(plan?.selected) ? plan.selected.map((slot) => ({
      start: slot.start instanceof Date ? slot.start.toISOString() : slot.start,
      end: slot.end instanceof Date ? slot.end.toISOString() : slot.end,
      pricePence: slot.pricePence,
      expectedKwh: slot.expectedKwh,
      expectedValuePence: slot.expectedValuePence,
      batteryKw: slot.batteryKw,
      expectedGridExportKw: slot.expectedGridExportKw,
      pvKw: slot.pvKw,
      loadKw: slot.loadKw,
      source: slot.source
    })) : [];
    state.plan = {
      version: '4.0.0',
      builtAt: now.toISOString(),
      localDay: this.localDayKey(now),
      mode: 'agile-export-autopilot',
      executionStage: this.getOctopusAgileOutgoingExecutionStage(),
      slotSearchMode: this.getOctopusAgileOutgoingSlotSearchMode(),
      strategy: this.applianceControl.octopusAgileOutgoingStrategy,
      learningMode: this.applianceControl.octopusAgileOutgoingLearningMode,
      saleableKwh: plan?.saleable?.saleableKwh || 0,
      saleableConfidence: plan?.saleable?.confidence || 'unknown',
      thresholdPence: plan?.threshold || 0,
      selected,
      plannedKwh: plan?.plannedKwh || 0,
      plannedValuePence: plan?.plannedValuePence || 0,
      reason: plan?.reason || 'unknown'
    };
    this.octopusAgileOutgoingDailyPlan = state.plan;
    try { this.saveOctopusAgileOutgoingState(state); } catch {}
    return state.plan;
  }

  buildOctopusAgileOutgoingPlan(model, cheapState, rates, now = new Date()) {
    if (!this.octopusAgileOutgoingExportArmed) return { start: false, reason: 'switch-off' };
    if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) return { start: false, reason: `protected-window cheap=${cheapState.cheapActive ? 'yes' : 'no'} smart=${cheapState.smartActive ? 'yes' : 'no'} grace=${cheapState.graceActive ? 'yes' : 'no'}` };
    if (!this.isOctopusAgileOutgoingRunDay(now)) return { start: false, reason: `day-not-enabled day=${this.getOctopusAgileOutgoingDayLabel(now)} daysToRun=${this.formatOctopusAgileOutgoingDaysToRun()} failClosed=yes` };
    if (!Number.isFinite(model.socPercent)) return { start: false, reason: 'soc-unavailable' };
    if (model.active?.batteryCharging) return { start: false, reason: `battery-charging-${Math.round(model.batteryChargePowerW || 0)}W` };

    const state = this.loadOctopusAgileOutgoingState();
    const learning = this.applianceControl.octopusAgileOutgoingLearningMode === 'off' ? {} : (state.learning || {});
    const plan = buildAgileExportAutopilotSlotPlan({
      model,
      learning,
      config: this.applianceControl,
      rates,
      now,
      isRunDay: (date) => this.isOctopusAgileOutgoingRunDay(date),
      isWithinAllowedWindow: (date) => this.isWithinOctopusAgileAllowedWindow(date)
    });
    this.persistOctopusAgileOutgoingDailyPlan(plan, now);

    const selectedTimes = (plan.selected || []).slice(0, 12).map((slot) => `${dateToDisplayHmm(slot.start)}-${dateToDisplayHmm(slot.end)}@${Number(slot.pricePence).toFixed(1)}p/${Number(slot.expectedKwh).toFixed(2)}kWh`).join(',') || 'none';
    const signature = JSON.stringify({ day: this.localDayKey(now), stage: this.getOctopusAgileOutgoingExecutionStage(), strategy: plan.strategy, selected: selectedTimes, saleable: plan.saleable?.saleableKwh, reason: plan.reason });
    const nowMs = Date.now();
    if (signature !== this.octopusAgileOutgoingLastPlannerLogSignature || (nowMs - Number(this.octopusAgileOutgoingLastPlannerLogMs || 0)) > 15 * 60 * 1000) {
      this.octopusAgileOutgoingLastPlannerLogSignature = signature;
      this.octopusAgileOutgoingLastPlannerLogMs = nowMs;
      this.log.warn('GivHome evidence Octopus Agile Export Autopilot plan: mode=slot-trader stage=%s slotSearchMode=%s allowedWindow=%s strategy=%s learningMode=%s saleableKwh=%s confidence=%s thresholdPence=%s candidateSlots=%s selectedSlots=%s selectedLocal=%s plannedKwh=%s plannedValuePence=%s reserveSoc=%s reserveKwh=%s safetyKwh=%s maxGridExportKw=%s dnoLimitBasis=pv-plus-battery-minus-load reason=%s noInverterWrites=%s',
        this.getOctopusAgileOutgoingExecutionStage(),
        this.getOctopusAgileOutgoingSlotSearchMode(),
        this.formatOctopusAgileOutgoingAllowedWindow(),
        plan.strategy,
        this.applianceControl.octopusAgileOutgoingLearningMode,
        Number(plan.saleable?.saleableKwh || 0).toFixed(2),
        plan.saleable?.confidence || 'unknown',
        Number(plan.threshold || 0).toFixed(2),
        plan.candidateCount || 0,
        Array.isArray(plan.selected) ? plan.selected.length : 0,
        selectedTimes,
        Number(plan.plannedKwh || 0).toFixed(2),
        Number(plan.plannedValuePence || 0).toFixed(1),
        plan.saleable?.reserveSoc ?? this.applianceControl.octopusAgileOutgoingReserveSoc,
        Number(plan.saleable?.reserveKwh || 0).toFixed(2),
        Number(plan.saleable?.safetyKwh || 0).toFixed(2),
        this.applianceControl.maxGridExportPowerKw,
        plan.reason || 'unknown',
        this.getOctopusAgileOutgoingExecutionStage() === 'plannerOnly' || !this.isOctopusAgileOutgoingLiveEnabled() ? 'yes' : 'no');
    }

    const currentSelected = findCurrentAgileExportAutopilotSlot(plan, now);
    if (!currentSelected) {
      const next = (plan.selected || []).find((slot) => slot.start > now);
      return { start: false, reason: `waiting-for-selected-slot saleableKwh=${Number(plan.saleable?.saleableKwh || 0).toFixed(2)} selectedSlots=${Array.isArray(plan.selected) ? plan.selected.length : 0} next=${next ? dateToDisplayHmm(next.start) : 'none'} reason=${plan.reason}` };
    }

    const stage = this.getOctopusAgileOutgoingExecutionStage();
    if (stage === 'plannerOnly') {
      return { start: false, reason: `planner-only current-slot-selected ${dateToDisplayHmm(currentSelected.start)}-${dateToDisplayHmm(currentSelected.end)} price=${currentSelected.pricePence}p expectedKwh=${currentSelected.expectedKwh} noInverterWrites=yes` };
    }
    if (!this.isOctopusAgileOutgoingLiveEnabled()) {
      return { start: false, reason: `dry-run/live-gate current-slot-selected ${dateToDisplayHmm(currentSelected.start)}-${dateToDisplayHmm(currentSelected.end)} price=${currentSelected.pricePence}p expectedKwh=${currentSelected.expectedKwh} noInverterWrites=yes` };
    }
    if (stage === 'singleSlot' && this.countOctopusAgileOutgoingExecutedSlots(state) >= 1) {
      return { start: false, reason: 'single-slot-stage-already-used-today failClosed=yes' };
    }

    const reserveSoc = Math.min(95, Math.max(5, Number(plan.saleable?.reserveSoc || this.applianceControl.octopusAgileOutgoingReserveSoc)));
    const powerDecision = this.buildExportPowerDecision({ displayName: 'Octopus Agile Export' }, { label: 'Octopus Agile Export', powerKw: currentSelected.batteryKw, exportFamily: 'octopus-agile-outgoing-export', exportSource: 'octopus-agile-export-autopilot', occurrenceKey: plan.currentRate.start.toISOString() });
    const minutes = Math.max(1, Math.round((currentSelected.end.getTime() - now.getTime()) / 60000));
    return {
      start: true,
      startDate: now,
      endDate: currentSelected.end,
      minutes,
      reserveSoc,
      reserveKwh: plan.saleable?.reserveKwh || 0,
      safetyKwh: plan.saleable?.safetyKwh || 0,
      availableKwh: plan.saleable?.saleableKwh || 0,
      currentRate: { start: currentSelected.start, end: currentSelected.end, pricePence: currentSelected.pricePence },
      pricePence: Number(currentSelected.pricePence),
      grossMarginPence: Number(currentSelected.pricePence) - Number(this.applianceControl.octopusAgileOutgoingReferenceImportPence || 0),
      powerDecision,
      expectedKwh: Number(currentSelected.expectedKwh || 0),
      expectedValuePence: Number(currentSelected.expectedValuePence || 0),
      selectedCount: Array.isArray(plan.selected) ? plan.selected.length : 0,
      bestPricePence: Math.max(...(plan.selected || [currentSelected]).map((slot) => Number(slot.pricePence) || 0)),
      plan,
      selectedSlot: currentSelected
    };
  }

  logOctopusAgileOutgoingDecision(message, force = false) {
    const nowMs = Date.now();
    if (!force && message === this.lastOctopusAgileOutgoingDecisionSignature && (nowMs - this.lastOctopusAgileOutgoingDecisionLogMs) < 10 * 60 * 1000) return;
    this.lastOctopusAgileOutgoingDecisionSignature = message;
    this.lastOctopusAgileOutgoingDecisionLogMs = nowMs;
    this.log.info('GivHome evidence Octopus Agile Export decision: %s', message);
  }

  async applyOctopusAgileOutgoingAutoExport(model, cheapState, now = new Date()) {
    if (!this.applianceControl.features.octopusAgileOutgoingExport) return false;
    if (this.activeOctopusAgileOutgoingSlot?.end instanceof Date) {
      await this.monitorOctopusAgileOutgoingExport(model, cheapState, now);
      if (this.activeOctopusAgileOutgoingSlot) return true;
    }
    const rates = await this.fetchOctopusAgileOutgoingRates(false, now);
    if (!rates.length) { this.logOctopusAgileOutgoingDecision('idle: no Agile Outgoing prices available failClosed=yes'); return false; }
    const plan = this.buildOctopusAgileOutgoingPlan(model, cheapState, rates, now);
    if (!plan.start) { this.logOctopusAgileOutgoingDecision(`idle: ${plan.reason}`); return false; }
    if (this.occurrenceStopped('Octopus Agile Export', now, plan.endDate, plan.currentRate.start.toISOString())) return false;
    this.log.warn('GivHome evidence Octopus Agile Export Autopilot intent: start=%s end=%s minutes=%s pricePence=%s bestPricePence=%s selectedSlots=%s grossMarginPence=%s soc=%s availableKwh=%s reserveKwh=%s reserveSoc=%s safetyKwh=%s exportKw=%s HR112=%s expectedGridExportKw=%s expectedKwh=%s expectedValuePence=%s dryRun=%s willQueue=%s source=octopus-agile-export-autopilot', dateToDisplayHmm(plan.startDate), dateToDisplayHmm(plan.endDate), plan.minutes, plan.pricePence.toFixed(2), plan.bestPricePence.toFixed(2), plan.selectedCount, plan.grossMarginPence.toFixed(2), model.socPercent, plan.availableKwh.toFixed(2), plan.reserveKwh.toFixed(2), plan.reserveSoc, plan.safetyKwh.toFixed(2), plan.powerDecision.estimatedBatteryKw, plan.powerDecision.powerPercent, plan.powerDecision.expectedGridExportKw === null ? 'n/a' : plan.powerDecision.expectedGridExportKw, plan.expectedKwh.toFixed(2), plan.expectedValuePence.toFixed(1), this.applianceControl.octopusAgileOutgoingDryRun ? 'yes' : 'no', this.isOctopusAgileOutgoingLiveEnabled() ? 'yes' : 'no');
    if (!this.isOctopusAgileOutgoingLiveEnabled()) {
      this.logOctopusAgileOutgoingDecision('dry-run/live-gate: plan calculated but inverter writes withheld; set dryRun=false and acknowledgement=ENABLE_AGILE_OUTGOING_LIVE_EXPORT for unattended live export', true);
      return false;
    }
    await this.withManualChargeTransportGate('GivHome Octopus Agile Export Autopilot', async () => {
      await this.startTimedExportCommand({ displayName: 'Octopus Agile Export', minutes: plan.minutes }, { automatic: true, label: 'Octopus Agile Export', startDate: plan.startDate, endDate: plan.endDate, powerKw: plan.powerDecision.estimatedBatteryKw, powerPercent: plan.powerDecision.powerPercent, exportTargetSoc: plan.reserveSoc, exportFamily: 'octopus-agile-outgoing-export', exportSource: 'octopus-agile-export-autopilot', occurrenceKey: plan.currentRate.start.toISOString() });
    });
    this.activeOctopusAgileOutgoingSlot = { start: plan.startDate, end: plan.endDate, minutes: plan.minutes, profileKind: this.isChAioProfile() ? 'ch-aio' : 'ce-ac', powerPercent: plan.powerDecision.powerPercent, powerKw: plan.powerDecision.estimatedBatteryKw, reserveSoc: plan.reserveSoc, reserveKwh: plan.reserveKwh, availableKwh: plan.availableKwh, pricePence: plan.pricePence, expectedKwh: Number(plan.expectedKwh.toFixed(4)), expectedValuePence: Number(plan.expectedValuePence.toFixed(2)), observedInverterKwh: 0, source: 'octopus-agile-export-autopilot' };
    this.octopusAgileOutgoingExportActive = true;
    this.octopusAgileOutgoingObservedExportKwh = 0;
    this.octopusAgileOutgoingLastObservedAtMs = Date.now();
    this.persistOctopusAgileOutgoingMemory(this.activeOctopusAgileOutgoingSlot, 'planner-started');
    this.scheduleApplianceCommandCleanup(COMMAND_KINDS.OCTOPUS_AGILE_OUTGOING_EXPORT, 'export', plan.minutes);
    this.log.warn('GivHome evidence Octopus Agile Export Autopilot command queued: start=%s end=%s minutes=%s pricePence=%s reserveSoc=%s reserveKwh=%s expectedKwh=%s expectedValuePence=%s memorySaved=yes automaticMutationPath=%s', dateToHmm(plan.startDate), dateToHmm(plan.endDate), plan.minutes, plan.pricePence.toFixed(2), plan.reserveSoc, plan.reserveKwh.toFixed(2), plan.expectedKwh.toFixed(2), plan.expectedValuePence.toFixed(1), this.applianceControl.automaticMutationPath);
    return true;
  }

  async monitorOctopusAgileOutgoingExport(model, cheapState, now = new Date()) {
    const slot = this.activeOctopusAgileOutgoingSlot;
    if (!slot) return false;
    this.recordOctopusAgileOutgoingObservedExport(model, now);
    const soc = Number(model?.socPercent);
    const gridExportW = Number.isFinite(Number(model?.gridExportPowerW)) ? Number(model.gridExportPowerW) : 0;
    const batteryDischargeW = Number.isFinite(Number(model?.batteryDischargePowerW)) ? Number(model.batteryDischargePowerW) : 0;
    const ageMinutes = Math.max(0, (now.getTime() - slot.start.getTime()) / 60000);
    let stopReason = '';
    if (!this.isOctopusAgileOutgoingRunDay(now)) stopReason = `configured no-run day ${this.getOctopusAgileOutgoingDayLabel(now)}`;
    else if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) stopReason = 'protected cheap/smart/grace window began';
    else if (slot.end instanceof Date && now >= slot.end) stopReason = 'Agile Outgoing slot ended';
    else if (Number.isFinite(soc) && soc <= Number(slot.reserveSoc || this.applianceControl.octopusAgileOutgoingReserveSoc)) stopReason = `reserve reached soc=${soc}`;
    else if (ageMinutes >= 3 && gridExportW < 250 && batteryDischargeW < 250) stopReason = `physical export not detected gridExportW=${Math.round(gridExportW)} batteryDischargeW=${Math.round(batteryDischargeW)}`;

    this.logOctopusAgileOutgoingDecision(`active: ${dateToDisplayHmm(slot.start)}-${dateToDisplayHmm(slot.end)} price=${slot.pricePence}p observedGridExportKwh=${this.octopusAgileOutgoingObservedExportKwh.toFixed(3)} gridExportW=${Math.round(gridExportW)} batteryDischargeW=${Math.round(batteryDischargeW)} soc=${Number.isFinite(soc) ? soc : 'unknown'}`, false);
    if (!stopReason) return true;

    this.log.warn('GivHome evidence Octopus Agile Export stop queued: reason=%s observedGridExportKwh=%s expectedKwh=%s pricePence=%s automaticMutationPath=%s', stopReason, this.octopusAgileOutgoingObservedExportKwh.toFixed(3), Number(slot.expectedKwh || 0).toFixed(3), slot.pricePence, this.applianceControl.automaticMutationPath);
    await this.cleanupApplianceCommandFamily('export', `Octopus Agile Export ${stopReason}`);
    return true;
  }

  recordOctopusAgileOutgoingObservedExport(model, now = new Date()) {
    const slot = this.activeOctopusAgileOutgoingSlot;
    if (!slot) return;
    const nowMs = now.getTime();
    if (!this.octopusAgileOutgoingLastObservedAtMs) {
      this.octopusAgileOutgoingLastObservedAtMs = nowMs;
      return;
    }
    const elapsedHours = Math.max(0, Math.min(5 * 60, (nowMs - this.octopusAgileOutgoingLastObservedAtMs) / 1000)) / 3600;
    this.octopusAgileOutgoingLastObservedAtMs = nowMs;
    const gridExportW = Number.isFinite(Number(model?.gridExportPowerW)) ? Math.max(0, Number(model.gridExportPowerW)) : 0;
    const addKwh = (gridExportW / 1000) * elapsedHours;
    this.octopusAgileOutgoingObservedExportKwh = Number((this.octopusAgileOutgoingObservedExportKwh + addKwh).toFixed(6));
    slot.observedInverterKwh = this.octopusAgileOutgoingObservedExportKwh;
    const state = this.loadOctopusAgileOutgoingState();
    state.daily.observedInverterKwh = Number((Number(state.daily.observedInverterKwh || 0) + addKwh).toFixed(6));
    if (state.activeSlot) state.activeSlot.observedInverterKwh = slot.observedInverterKwh;
    for (const candidate of state.slots || []) {
      if (candidate.start === slot.start.toISOString() && candidate.end === slot.end.toISOString()) candidate.observedInverterKwh = slot.observedInverterKwh;
    }
    try { this.saveOctopusAgileOutgoingState(state); } catch {}
  }

  logOctopusFluxExportDecision(message, force = false) {
    const nowMs = Date.now();
    if (!force && message === this.lastOctopusFluxExportDecisionSignature && (nowMs - this.lastOctopusFluxExportDecisionLogMs) < 10 * 60 * 1000) return;
    this.lastOctopusFluxExportDecisionSignature = message;
    this.lastOctopusFluxExportDecisionLogMs = nowMs;
    this.log.info('GivHome evidence Octopus Flux Export decision: %s', message);
  }

  getOctopusFluxEffectivePlanningPowerKw(model, powerDecision = {}) {
    const requestedKw = Math.max(0.1, Number(powerDecision.estimatedBatteryKw || this.applianceControl.octopusFluxExportPowerKw || 4));
    const maxBatteryExportKw = Math.max(requestedKw, Number(this.applianceControl.maxBatteryExportPowerKw || requestedKw));
    const observedDischargeKw = Number.isFinite(Number(model?.batteryDischargePowerW)) ? Math.max(0, Number(model.batteryDischargePowerW) / 1000) : 0;
    const observedExportKw = Number.isFinite(Number(model?.gridExportPowerW)) ? Math.max(0, Number(model.gridExportPowerW) / 1000) : 0;
    const route = this.isChAioProfile() ? 'ch-aio' : 'ce-ac';
    const observedOverRequest = observedDischargeKw > requestedKw + 0.5 || observedExportKw > requestedKw + 0.5;
    const useObservedFullPower = route === 'ch-aio';
    const observedCandidate = observedOverRequest ? observedDischargeKw : 0;
    const effectivePlanningKw = useObservedFullPower
      ? Math.max(requestedKw, observedCandidate, maxBatteryExportKw)
      : requestedKw;
    return {
      route,
      requestedKw,
      observedDischargeKw,
      observedExportKw,
      effectivePlanningKw: Math.max(0.1, effectivePlanningKw),
      powerRatioAuthority: useObservedFullPower ? 'HR112-write-readback-observed-not-live-cap-for-CH-AIO-slot-export' : 'HR112-write-readback-live-cap-assumed-for-non-CH-AIO',
      energyBudgetAuthority: 'requested-power-kwh-budget-observed-discharge-metering',
      hr112Obeyed: !observedOverRequest
    };
  }

  recordOctopusFluxExportObservedEnergy(model, now = new Date()) {
    const slot = this.activeOctopusFluxExportSlot || {};
    const effective = this.getOctopusFluxEffectivePlanningPowerKw(model, { estimatedBatteryKw: Number(slot.requestedPowerKw || slot.powerKw || this.applianceControl.octopusFluxExportPowerKw), powerPercent: slot.powerPercent });
    const nowMs = now.getTime();
    if (!this.octopusFluxExportLastObservedAtMs) {
      this.octopusFluxExportLastObservedAtMs = nowMs;
      return { observedBatteryKwh: this.octopusFluxExportObservedBatteryKwh, observedGridKwh: this.octopusFluxExportObservedGridKwh, ...effective };
    }
    const elapsedHours = Math.max(0, Math.min(5 * 60, (nowMs - this.octopusFluxExportLastObservedAtMs) / 1000)) / 3600;
    this.octopusFluxExportLastObservedAtMs = nowMs;
    const batteryDischargeW = Number.isFinite(Number(model?.batteryDischargePowerW)) ? Math.max(0, Number(model.batteryDischargePowerW)) : 0;
    const gridExportW = Number.isFinite(Number(model?.gridExportPowerW)) ? Math.max(0, Number(model.gridExportPowerW)) : 0;
    this.octopusFluxExportObservedBatteryKwh = Number((this.octopusFluxExportObservedBatteryKwh + (batteryDischargeW / 1000) * elapsedHours).toFixed(6));
    this.octopusFluxExportObservedGridKwh = Number((this.octopusFluxExportObservedGridKwh + (gridExportW / 1000) * elapsedHours).toFixed(6));
    if (this.activeOctopusFluxExportSlot) {
      this.activeOctopusFluxExportSlot.observedBatteryKwh = this.octopusFluxExportObservedBatteryKwh;
      this.activeOctopusFluxExportSlot.observedGridKwh = this.octopusFluxExportObservedGridKwh;
      try { this.persistOctopusFluxExportMemory(this.activeOctopusFluxExportSlot, 'observed-running'); } catch {}
    }
    const nowLog = Date.now();
    if (!effective.hr112Obeyed && nowLog - this.lastOctopusFluxObservedPowerLogMs > 5 * 60 * 1000) {
      this.lastOctopusFluxObservedPowerLogMs = nowLog;
      this.log.warn('GivHome evidence Octopus Flux Export HR112 observed ratio: requestedKw=%s HR112=%s observedBatteryDischargeKw=%s observedGridExportKw=%s effectivePlanningKw=%s HR112PowerRatioObeyed=no action=measure-by-observed-power-stop-at-requested-energy-budget source=octopus-flux-peak-planner', effective.requestedKw.toFixed(1), slot.powerPercent || 'unknown', effective.observedDischargeKw.toFixed(1), effective.observedExportKw.toFixed(1), effective.effectivePlanningKw.toFixed(1));
    }
    return { observedBatteryKwh: this.octopusFluxExportObservedBatteryKwh, observedGridKwh: this.octopusFluxExportObservedGridKwh, ...effective };
  }


  octopusFluxPeakKey(now = new Date()) {
    return this.localDayKey(now) + ':' + this.applianceControl.octopusFluxExportStartTime + '-' + this.applianceControl.octopusFluxExportEndTime;
  }

  markOctopusFluxExportCompleted(reason, now = new Date()) {
    this.octopusFluxExportCompletedPeakKey = this.octopusFluxPeakKey(now);
    this.log.warn('GivHome evidence Octopus Flux Export peak budget marked complete: key=%s reason=%s noFurtherFluxStartsThisPeak=yes automaticMutationPath=%s', this.octopusFluxExportCompletedPeakKey, reason || 'unknown', this.applianceControl.automaticMutationPath);
  }

  async recoverOctopusFluxExportFromInverter(model, cheapState, now = new Date()) {
    if (this.currentControlOwner('export')?.source !== 'Octopus Flux Export') return false;
    if (!this.applianceControl.features.octopusFluxExport || !this.octopusFluxExportArmed) return false;
    if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) return false;

    const existingMemoryActive = Boolean(
      this.activeOctopusFluxExportSlot?.start instanceof Date
      && this.activeOctopusFluxExportSlot?.end instanceof Date
      && now >= this.activeOctopusFluxExportSlot.start
      && now < this.activeOctopusFluxExportSlot.end
    );
    if (existingMemoryActive) return false;

    const fluxWindow = getMergedCheapState(now, [], {
      cheapStart: this.applianceControl.octopusFluxExportStartTime,
      cheapEnd: this.applianceControl.octopusFluxExportEndTime,
      graceMinutes: 0
    }, {});
    if (!fluxWindow.fallbackActive || !(fluxWindow.cheapWindowEnd instanceof Date)) return false;

    let truth;
    try {
      truth = await this.readCurrentExportTruth(now);
    } catch (err) {
      this.log.warn('GivHome evidence Octopus Flux Export active-route recovery deferred: truthReadback=failed error=%s preserve=yes', err && err.message ? err.message : String(err));
      return false;
    }

    if (!truth?.enabled || !truth.active) return false;

    const pre = truth.prestate || {};
    const slotWindow = truth.profileKind === 'ch-aio'
      ? this.slotWindowFromHmm(pre.HR291, pre.HR292, now)
      : this.slotWindowFromHmm(pre.HR56, pre.HR57, now);
    if (!slotWindow || !(now >= slotWindow.start && now < slotWindow.end)) return false;

    const peakStartMinutes = clockTimeStringToMinutes(this.applianceControl.octopusFluxExportStartTime);
    const peakEndMinutes = clockTimeStringToMinutes(this.applianceControl.octopusFluxExportEndTime);
    let withinPeak = false;
    if (peakStartMinutes !== null && peakEndMinutes !== null) {
      withinPeak = peakStartMinutes < peakEndMinutes
        ? slotWindow.startMinutes >= peakStartMinutes && slotWindow.endMinutes <= peakEndMinutes
        : slotWindow.startMinutes >= peakStartMinutes || slotWindow.endMinutes <= peakEndMinutes;
    }

    const reserveSoc = Math.min(95, Math.max(5, Number(this.applianceControl.octopusFluxReserveSoc || 35)));
    const powerDecision = this.buildExportPowerDecision(
      { displayName: 'Octopus Flux Export' },
      {
        label: 'Octopus Flux Export',
        powerKw: this.applianceControl.octopusFluxExportPowerKw,
        powerPercent: this.applianceControl.octopusFluxExportPowerPercent,
        exportFamily: 'octopus-flux-export',
        exportSource: 'octopus-flux-peak-planner-recovery'
      }
    );
    const expectedHr112 = Number(powerDecision.powerPercent);
    const actualHr112 = Number(pre.HR112);
    const hr112Matches = Number.isFinite(actualHr112) && Number.isFinite(expectedHr112) && Math.abs(actualHr112 - expectedHr112) <= 1;
    const reserveMatches = truth.profileKind !== 'ch-aio' || Number(pre.HR293) === Number(reserveSoc);

    if (!withinPeak || !hr112Matches || !reserveMatches) {
      this.log.warn('GivHome evidence Octopus Flux Export active slot observed but not claimed: route=%s start=%s end=%s HR59=%s HR112=%s expectedHR112=%s HR293=%s expectedReserveSoc=%s withinPeak=%s preserve=yes duplicateWrite=no',
        truth.profileKind,
        dateToHmm(slotWindow.start),
        dateToHmm(slotWindow.end),
        pre.HR59,
        pre.HR112,
        expectedHr112,
        pre.HR293,
        reserveSoc,
        withinPeak ? 'yes' : 'no'
      );
      return false;
    }

    const requestedKw = Math.max(0.1, Number(this.applianceControl.octopusFluxExportPowerKw || powerDecision.requestedKw || 4));
    const configuredMinutes = Math.max(1, Number(this.applianceControl.octopusFluxSlotMinutes || slotWindow.durationMinutes || 1));
    const requestedEnergyBudgetKwh = requestedKw * (configuredMinutes / 60);
    const effective = this.getOctopusFluxEffectivePlanningPowerKw(model, {
      estimatedBatteryKw: requestedKw,
      powerPercent: expectedHr112
    });

    const elapsedHours = Math.max(0, Math.min(configuredMinutes * 60, (now.getTime() - slotWindow.start.getTime()) / 1000)) / 3600;
    const observedBatteryDischargeKw = Number.isFinite(Number(model?.batteryDischargePowerW)) ? Math.max(0, Number(model.batteryDischargePowerW) / 1000) : effective.effectivePlanningKw;
    const observedGridExportKw = Number.isFinite(Number(model?.gridExportPowerW)) ? Math.max(0, Number(model.gridExportPowerW) / 1000) : 0;
    const seededBatteryKwh = Number((observedBatteryDischargeKw * elapsedHours).toFixed(6));
    const seededGridKwh = Number((observedGridExportKw * elapsedHours).toFixed(6));

    this.octopusFluxExportObservedBatteryKwh = seededBatteryKwh;
    this.octopusFluxExportObservedGridKwh = seededGridKwh;
    this.octopusFluxExportLastObservedAtMs = now.getTime();

    this.activeOctopusFluxExportSlot = {
      start: slotWindow.start,
      end: slotWindow.end,
      minutes: slotWindow.durationMinutes,
      profileKind: truth.profileKind,
      powerPercent: expectedHr112,
      powerKw: requestedKw,
      requestedPowerKw: requestedKw,
      effectivePlanningKw: effective.effectivePlanningKw,
      expectedBatteryKwh: requestedEnergyBudgetKwh,
      requestedEnergyBudgetKwh,
      effectivePhysicalKwhAtPlannedRuntime: effective.effectivePlanningKw * (slotWindow.durationMinutes / 60),
      observedBatteryKwh: seededBatteryKwh,
      observedGridKwh: seededGridKwh,
      reserveSoc,
      reserveKwh: this.applianceControl.octopusFluxEveningReserveKwh,
      availableKwh: null,
      powerRatioRegister: 'HR112',
      powerRatioAuthority: effective.powerRatioAuthority,
      energyBudgetAuthority: 'requested-power-kwh-budget-observed-discharge-metering-recovered-active-route',
      source: 'octopus-flux-peak-planner-recovered-active-route'
    };
    this.octopusFluxExportActive = true;
    this.persistOctopusFluxExportMemory(this.activeOctopusFluxExportSlot, 'recovered-active-inverter-slot');

    this.log.warn('GivHome evidence Octopus Flux Export active slot recovered: start=%s end=%s route=%s HR59=%s HR112=%s HR293=%s requestedKw=%s configuredSlotMinutes=%s requestedEnergyBudgetKwh=%s seededObservedBatteryKwh=%s observedBatteryDischargeKw=%s observedGridExportKw=%s HR112PowerRatioObeyed=%s duplicateWrite=no source=inverter-truth',
      dateToHmm(slotWindow.start),
      dateToHmm(slotWindow.end),
      truth.profileKind,
      pre.HR59,
      pre.HR112,
      pre.HR293,
      requestedKw.toFixed(1),
      configuredMinutes,
      requestedEnergyBudgetKwh.toFixed(3),
      seededBatteryKwh.toFixed(3),
      observedBatteryDischargeKw.toFixed(1),
      observedGridExportKw.toFixed(1),
      effective.hr112Obeyed ? 'yes' : 'no'
    );

    return true;
  }

  evaluateOctopusFluxExport(model, cheapState, now = new Date()) {
    if (!this.applianceControl.features.octopusFluxExport) return null;
    if (!this.octopusFluxExportArmed) { this.logOctopusFluxExportDecision('idle: Octopus Flux Export switch is off'); return null; }
    if (!Number.isFinite(this.applianceControl.batteryCapacityKwh) || this.applianceControl.batteryCapacityKwh <= 0) { this.logOctopusFluxExportDecision('idle: Battery Capacity is missing or invalid'); return null; }
    if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) { this.logOctopusFluxExportDecision(`idle: protected cheap/smart window active cheap=${cheapState.cheapActive ? 'true' : 'false'} smart=${cheapState.smartActive ? 'true' : 'false'} grace=${cheapState.graceActive ? 'true' : 'false'}`); return null; }
    if (!this.isOctopusFluxRunDay(now)) { this.logOctopusFluxExportDecision(`idle: day-not-enabled day=${this.getOctopusAgileOutgoingDayLabel(now)} daysToRun=${this.formatOctopusFluxDaysToRun()} failClosed=yes`); return null; }
    if (!Number.isFinite(model.socPercent)) { this.logOctopusFluxExportDecision('idle: SOC unavailable'); return null; }
    if (model.active?.batteryCharging) { this.logOctopusFluxExportDecision(`idle: battery is currently charging (${Math.round(model.batteryChargePowerW || 0)}W)`); return null; }

    const fluxWindow = getMergedCheapState(now, [], { cheapStart: this.applianceControl.octopusFluxExportStartTime, cheapEnd: this.applianceControl.octopusFluxExportEndTime, graceMinutes: 0 }, {});
    if (!fluxWindow.fallbackActive || !(fluxWindow.cheapWindowEnd instanceof Date)) { this.logOctopusFluxExportDecision(`idle: outside Octopus Flux eligible peak period ${this.applianceControl.octopusFluxExportStartTime}-${this.applianceControl.octopusFluxExportEndTime}`); return null; }
    const peakEnd = fluxWindow.cheapWindowEnd;
    const peakKey = this.octopusFluxPeakKey(now);
    if (this.octopusFluxExportCompletedPeakKey === peakKey) { this.logOctopusFluxExportDecision(`idle: Octopus Flux peak budget already completed key=${peakKey} noFurtherFluxStartsThisPeak=yes`); return null; }
    const minutesUntilPeakEnd = Math.max(0, Math.floor((peakEnd.getTime() - now.getTime()) / 60000));
    if (minutesUntilPeakEnd < 5) { this.logOctopusFluxExportDecision('idle: too close to Octopus Flux peak export window end'); return null; }

    const memoryActive = Boolean(this.activeOctopusFluxExportSlot?.start instanceof Date && this.activeOctopusFluxExportSlot?.end instanceof Date && now >= this.activeOctopusFluxExportSlot.start && now < this.activeOctopusFluxExportSlot.end && this.activeOctopusFluxExportSlot.end <= peakEnd);
    if (memoryActive) {
      const observed = this.recordOctopusFluxExportObservedEnergy(model, now);
      const expected = Number(this.activeOctopusFluxExportSlot.requestedEnergyBudgetKwh || this.activeOctopusFluxExportSlot.expectedBatteryKwh || 0);
      const reserveFloorSoc = Math.min(95, Number(this.activeOctopusFluxExportSlot.reserveSoc || this.applianceControl.octopusFluxReserveSoc) + Number(this.applianceControl.octopusFluxSafetyMarginSoc || 0));
      const stopThresholdKwh = expected > 0 ? Math.max(0.05, expected * 0.98) : 0;
      const stopByEnergy = expected > 0 && observed.observedBatteryKwh >= stopThresholdKwh;
      const stopByReserve = Number.isFinite(Number(model.socPercent)) && Number(model.socPercent) <= reserveFloorSoc;
      this.logOctopusFluxExportDecision(`active: retained existing Octopus Flux Export slot ${dateToHmm(this.activeOctopusFluxExportSlot.start)}-${dateToHmm(this.activeOctopusFluxExportSlot.end)} observedBatteryKwh=${observed.observedBatteryKwh.toFixed(3)} expectedBatteryKwh=${expected ? expected.toFixed(3) : 'n/a'} requestedEnergyBudgetKwh=${expected ? expected.toFixed(3) : 'n/a'} stopThresholdKwh=${stopThresholdKwh ? stopThresholdKwh.toFixed(3) : 'n/a'} effectivePlanningKw=${observed.effectivePlanningKw.toFixed(1)} requestedKw=${observed.requestedKw.toFixed(1)} HR112PowerRatioObeyed=${observed.hr112Obeyed ? 'yes' : 'no'} energyBudgetAuthority=requested-power-kwh-budget-observed-discharge-metering`, true);
      if (stopByEnergy || stopByReserve) {
        return { stopReason: stopByEnergy ? 'observed-energy-budget-reached' : 'reserve-floor-reached', observed };
      }
      return null;
    }
    if (this.activeOctopusFluxExportSlot?.end instanceof Date && now >= this.activeOctopusFluxExportSlot.end) {
      this.markOctopusFluxExportCompleted('scheduled-slot-ended', now);
      this.log.warn('GivHome evidence Octopus Flux Export active memory ended: start=%s end=%s observedBatteryKwh=%s requestedEnergyBudgetKwh=%s noFurtherFluxStartsThisPeak=yes', dateToHmm(this.activeOctopusFluxExportSlot.start), dateToHmm(this.activeOctopusFluxExportSlot.end), Number(this.octopusFluxExportObservedBatteryKwh || 0).toFixed(3), Number(this.activeOctopusFluxExportSlot.requestedEnergyBudgetKwh || this.activeOctopusFluxExportSlot.expectedBatteryKwh || 0).toFixed(3));
      this.clearOctopusFluxExportMemory();
      return null;
    }

    const batteryCapacityKwh = Number(this.applianceControl.batteryCapacityKwh);
    const socEnergyKwh = (Number(model.socPercent) / 100) * batteryCapacityKwh;
    const reserveFromSocKwh = (this.applianceControl.octopusFluxReserveSoc / 100) * batteryCapacityKwh;
    const reserveKwh = Math.max(reserveFromSocKwh, this.applianceControl.octopusFluxEveningReserveKwh);
    const reserveSoc = Math.min(95, Math.max(this.applianceControl.octopusFluxReserveSoc, Math.ceil((reserveKwh / batteryCapacityKwh) * 100)));
    const safetyKwh = (this.applianceControl.octopusFluxSafetyMarginSoc / 100) * batteryCapacityKwh;
    const availableKwh = Math.max(0, socEnergyKwh - reserveKwh - safetyKwh);
    const slotMinutes = Math.min(this.applianceControl.octopusFluxSlotMinutes, minutesUntilPeakEnd);
    const powerDecision = this.buildExportPowerDecision({ displayName: 'Octopus Flux Export' }, { label: 'Octopus Flux Export', powerKw: this.applianceControl.octopusFluxExportPowerKw, powerPercent: this.applianceControl.octopusFluxExportPowerPercent, exportFamily: 'octopus-flux-export', exportSource: 'octopus-flux-peak-planner' });
    const requestedKw = Math.max(0.1, Number(powerDecision.estimatedBatteryKw || this.applianceControl.octopusFluxExportPowerKw));
    const effective = this.getOctopusFluxEffectivePlanningPowerKw(model, powerDecision);
    const effectivePlanningKw = effective.effectivePlanningKw;
    const requestedEnergyBudgetKwh = requestedKw * (slotMinutes / 60);
    const energyBudgetKwh = Math.min(availableKwh, requestedEnergyBudgetKwh);
    const effectivePhysicalKwhThisSlot = effectivePlanningKw * (slotMinutes / 60);
    const minExportKwh = Math.max(this.applianceControl.octopusFluxMinimumExportKwh, Math.min(0.5, requestedEnergyBudgetKwh));

    if (availableKwh < minExportKwh) { this.logOctopusFluxExportDecision(`idle: available ${availableKwh.toFixed(2)}kWh below minimum ${minExportKwh.toFixed(2)}kWh after reserve ${reserveKwh.toFixed(2)}kWh and margin ${safetyKwh.toFixed(2)}kWh`); return null; }

    const budgetedMinutesAtEffectivePower = Math.max(1, Math.floor((energyBudgetKwh / effectivePlanningKw) * 60));
    const end = addMinutes(now, Math.max(1, Math.min(slotMinutes, budgetedMinutesAtEffectivePower)));
    if (end > peakEnd) end.setTime(peakEnd.getTime());
    const minutes = Math.max(1, Math.round((end.getTime() - now.getTime()) / 60000));
    const pvTodayRaw = model?.counters?.pvGenerationTodayRaw;
    const selectedSlotKwh = energyBudgetKwh;
    const effectivePhysicalKwhAtPlannedRuntime = effectivePlanningKw * (minutes / 60);
    const fullBandMinutes = clockWindowDurationMinutes(this.applianceControl.octopusFluxExportStartTime, this.applianceControl.octopusFluxExportEndTime);
    const fullBandKwhAtRequestedPower = Number.isFinite(fullBandMinutes) ? (requestedKw * (fullBandMinutes / 60)).toFixed(2) : 'n/a';
    const fullBandKwhAtEffectivePower = Number.isFinite(fullBandMinutes) ? (effectivePlanningKw * (fullBandMinutes / 60)).toFixed(2) : 'n/a';
    this.log.warn('GivHome evidence Octopus Flux Export intent: eligiblePeakWindow=%s-%s selectedWindow=%s-%s plannedMinutes=%s mode=fixed-peak-window daysToRun=%s soc=%s availableKwh=%s fullBandKwhAtRequestedPower=%s fullBandKwhAtEffectivePower=%s requestedEnergyBudgetKwh=%s effectivePhysicalKwhAtPlannedRuntime=%s plannedSlotKwh=%s energyBudgetBasis=requested-power-energy-budget-with-observed-discharge-stop reserveKwh=%s reserveSoc=%s marginSoc=%s batteryCapacityKwh=%s maxPvKw=%s pvNowW=%s pvTodayRaw=%s requestedExportKw=%s effectivePlanningKw=%s powerRatioRegister=HR112 powerRatioValue=%s powerRatioAuthority=%s HR112PowerRatioObeyed=%s expectedGridExportKw=%s source=octopus-flux-peak-planner willQueue=yes', this.applianceControl.octopusFluxExportStartTime, this.applianceControl.octopusFluxExportEndTime, dateToHmm(now), dateToHmm(end), minutes, this.formatOctopusFluxDaysToRun(), model.socPercent, availableKwh.toFixed(2), fullBandKwhAtRequestedPower, fullBandKwhAtEffectivePower, requestedEnergyBudgetKwh.toFixed(2), effectivePhysicalKwhAtPlannedRuntime.toFixed(2), selectedSlotKwh.toFixed(2), reserveKwh.toFixed(2), reserveSoc, this.applianceControl.octopusFluxSafetyMarginSoc, batteryCapacityKwh, this.maxPvKw || 'n/a', Number.isFinite(model.pvPowerW) ? Math.round(model.pvPowerW) : 'n/a', Number.isFinite(Number(pvTodayRaw)) ? pvTodayRaw : 'n/a', requestedKw.toFixed(1), effectivePlanningKw.toFixed(1), powerDecision.powerPercent, effective.powerRatioAuthority, effective.hr112Obeyed ? 'yes' : 'no', powerDecision.expectedGridExportKw === null ? 'n/a' : powerDecision.expectedGridExportKw);
    return { start: now, end, minutes, reserveSoc, reserveKwh, availableKwh, powerDecision, requestedPowerKw: requestedKw, effectivePlanningKw, expectedBatteryKwh: selectedSlotKwh, requestedEnergyBudgetKwh: selectedSlotKwh, effectivePhysicalKwhAtPlannedRuntime, powerRatioAuthority: effective.powerRatioAuthority };
  }

  logEveningExcessExportDecision(message, force = false) {
    const nowMs = Date.now();
    if (!force && message === this.lastExcessExportDecisionSignature && (nowMs - this.lastExcessExportDecisionLogMs) < 10 * 60 * 1000) return;
    this.lastExcessExportDecisionSignature = message;
    this.lastExcessExportDecisionLogMs = nowMs;
    this.log.info('GivHome evidence Evening Excess Export decision: %s', message);
  }

  evaluateEveningExcessExport(model, cheapState, now = new Date()) {
    if (!this.applianceControl.features.eveningExcessExport) {
      return null;
    }
    if (!this.eveningExcessExportArmed) {
      this.logEveningExcessExportDecision('idle: Evening Excess Export switch is off');
      return null;
    }
    if (!Number.isFinite(this.applianceControl.batteryCapacityKwh) || this.applianceControl.batteryCapacityKwh <= 0) {
      this.logEveningExcessExportDecision('idle: Battery Capacity is missing or invalid');
      return null;
    }
    if (cheapState.cheapActive || cheapState.smartActive || cheapState.graceActive) {
      this.logEveningExcessExportDecision(`idle: protected cheap/smart window active cheap=${cheapState.cheapActive ? 'true' : 'false'} smart=${cheapState.smartActive ? 'true' : 'false'} grace=${cheapState.graceActive ? 'true' : 'false'}`);
      return null;
    }
    if (!Number.isFinite(model.socPercent)) {
      this.logEveningExcessExportDecision('idle: SOC unavailable');
      return null;
    }
    if (model.active?.batteryCharging) {
      this.logEveningExcessExportDecision(`idle: battery is currently charging (${Math.round(model.batteryChargePowerW || 0)}W)`);
      return null;
    }

    const startWindow = getMergedCheapState(now, [], { cheapStart: this.applianceControl.eveningExportStartTime, cheapEnd: this.applianceControl.cheapStart, graceMinutes: 0 }, {});
    if (!startWindow.cheapActive) {
      this.logEveningExcessExportDecision(`idle: outside evening sell-off window ${this.applianceControl.eveningExportStartTime}-${this.applianceControl.cheapStart}`);
      return null;
    }
    const cheapStart = startWindow.cheapWindowEnd;
    if (!(cheapStart instanceof Date)) {
      this.logEveningExcessExportDecision('idle: invalid Evening Excess Export time configuration');
      return null;
    }
    const minutesUntilCheap = Math.max(0, Math.floor((cheapStart.getTime() - now.getTime()) / 60000));
    if (minutesUntilCheap < 5) {
      this.logEveningExcessExportDecision('idle: too close to cheap window start');
      return null;
    }

    const memoryActive = Boolean(this.activeExcessExportSlot?.start instanceof Date && this.activeExcessExportSlot?.end instanceof Date && now >= this.activeExcessExportSlot.start && now < this.activeExcessExportSlot.end && this.activeExcessExportSlot.end <= cheapStart);
    if (memoryActive) {
      this.logEveningExcessExportDecision(`active: retained existing Evening Excess Export slot ${dateToHmm(this.activeExcessExportSlot.start)}-${dateToHmm(this.activeExcessExportSlot.end)}`, true);
      return null;
    }

    const slotMinutes = Math.min(this.applianceControl.eveningExportSlotMinutes, minutesUntilCheap);
    const kwhPerSlot = this.applianceControl.eveningExportPowerKw * (this.applianceControl.eveningExportSlotMinutes / 60);
    const socDropPerSlot = (kwhPerSlot / this.applianceControl.batteryCapacityKwh) * 100;
    const slotsRemaining = Math.max(1, Math.ceil(minutesUntilCheap / this.applianceControl.eveningExportSlotMinutes));
    const minSocTarget = this.applianceControl.eveningExportReserveSoc + ((slotsRemaining - 1) * socDropPerSlot);
    const triggerSoc = minSocTarget + this.applianceControl.eveningExportMarginSoc;

    if (minSocTarget >= 100) {
      this.logEveningExcessExportDecision(`idle: ladder reserve above 100% this early in window target=${minSocTarget.toFixed(1)}% minsUntilCheap=${minutesUntilCheap}`);
      return null;
    }
    if (model.socPercent <= triggerSoc) {
      this.logEveningExcessExportDecision(`idle: SOC ${Number(model.socPercent).toFixed(1)}% <= trigger ${triggerSoc.toFixed(1)}% (reserve ladder ${minSocTarget.toFixed(1)}%)`);
      return null;
    }

    const end = profitGuard.limit(this, now, addMinutes(now, slotMinutes), model);
    if (!end) return null;
    if (end > cheapStart) end.setTime(cheapStart.getTime());
    this.log.warn('GivHome evidence Evening Excess Export intent: %s-%s soc=%s trigger=%s reserve=%s ladder=%s slotsRemaining=%s powerPercent=%s powerKw=%s configSection=yes willQueue=yes', dateToHmm(now), dateToHmm(end), model.socPercent, triggerSoc.toFixed(1), this.applianceControl.eveningExportReserveSoc, minSocTarget.toFixed(1), slotsRemaining, this.applianceControl.eveningExportPowerPercent, Number.isFinite(this.applianceControl.eveningExportPowerKw) ? this.applianceControl.eveningExportPowerKw : 'n/a');
    return { start: now, end, minutes: Math.max(1, (profitGuard.enabled(this) ? Math.ceil : Math.round)((end.getTime() - now.getTime()) / 60000)), minSocTarget, triggerSoc, slotsRemaining };
  }

  async recordEveHistory(force = false) {
    if (!this.applianceControl.features.eveHistory || !this.latestModel || this.health.state !== 'online') return;
    if (!this.FakeGatoHistoryService) {
      if (!this._warnedMissingFakeGato) {
        this._warnedMissingFakeGato = true;
        this.log.error('[EveHistory] enabled but fakegato-history is unavailable; no samples recorded');
      }
      return;
    }
    const now = Date.now();
    const minimumMs = this.eveEnergyHistorySampleMinutes * 60 * 1000;
    if (!force && now - this.lastEveEnergyHistoryEntryMs < minimumMs) return;
    const modelAgeMs = this.latestModel.lastUpdatedISO ? now - new Date(this.latestModel.lastUpdatedISO).getTime() : 0;
    const maxAgeMs = Math.max(this.pollIntervalSeconds * 3 * 1000, minimumMs);
    if (Number.isFinite(modelAgeMs) && modelAgeMs > maxAgeMs) {
      const ageBucket = Math.floor(modelAgeMs / Math.max(60000, minimumMs));
      const signature = `stale:${ageBucket}`;
      if (signature !== this.lastEveEnergyHistorySkipSignature) {
        this.lastEveEnergyHistorySkipSignature = signature;
        this.log.warn('[EveHistory] skipped stale telemetry: ageSeconds=%s', Math.round(modelAgeMs / 1000));
      }
      return;
    }
    this.lastEveEnergyHistorySkipSignature = '';
    const elapsedHours = this.eveEnergyRuntimeTotalUpdatedMs > 0 ? Math.max(0, (now - this.eveEnergyRuntimeTotalUpdatedMs) / 3600000) : 0;
    const recorded = [];
    for (const kind of this.getDesiredEveEnergyHistoryKinds()) {
      const accessory = this.accessoryByUUID.get(this.eveHistoryUUID(kind));
      if (!accessory) continue;
      const history = this.setupEveEnergyHistoryService(accessory, kind);
      if (!history || typeof history.addEntry !== 'function') continue;
      const power = this.getEveEnergyHistoryPower(kind, this.latestModel);
      const previous = Math.max(0, Number(this.eveEnergyRuntimeTotalsKwh.get(kind) || 0));
      const next = previous + (elapsedHours > 0 ? Math.max(0, power * elapsedHours / 1000) : 0);
      this.eveEnergyRuntimeTotalsKwh.set(kind, next);
      const service = accessory.getServiceById(this.Service.Outlet, kind);
      if (service) this.seedEveEnergyCharacteristics(service, kind, this.latestModel);
      const totalKwh = Math.max(0, Number(next.toFixed(3)));
      try {
        history.addEntry({ time: Math.round(now / 1000), power, totalConsumption: totalKwh });
        recorded.push(`${kind}=${power}W total=${totalKwh}kWh`);
      } catch (err) {
        this.log.warn('[EveHistory] addEntry failed safely: kind=%s error=%s', kind, err && err.message ? err.message : String(err));
      }
    }
    this.eveEnergyRuntimeTotalUpdatedMs = now;
    if (recorded.length > 0) {
      this.persistEveEnergyRuntimeTotals();
      this.lastEveEnergyHistoryEntryMs = now;
      this.updateEveEnergyHistoryAccessories(this.latestModel);
      this.log.info('[EveHistory] recorded %s', recorded.join(' | '));
    }
  }

  combinedBatteryDisplayLevel(){
    if(this.marstek?.venusTransport==='local-api'){
      const entry=this.marstek.entries?.get(this.config.marstekShadowBatteryId),planner=this.sitePreview?.planner;
      const value=require('./lib/marstek/combined-soc-display').independentSocLevel({gateway:this.marstek.gatewayFeed,aio:this.marstekAioEvidence,venus:entry?.monitor.state(),serial:this.inverterSerial,aioCapacityKwh:planner?.aioCapacityKwh,venusCapacityKwh:planner?.venusCapacityKwh});
      if(value!==null)return value;
    }
    return this.sitePreview?.socLevel?this.sitePreview.socLevel():combinedSocLevel(this.sitePreview?.latest);
  }

  publishCombinedBatteryLevel(){
    if(!this.config.marstekReuseBatteryLevel)return;
    const level=this.combinedBatteryDisplayLevel(),fault=()=>new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    for(const a of this.accessoryByUUID.values()){
      if(a.context.definitionId!==ACCESSORY_IDS.BATTERY_LEVEL)continue;
      const service=a.getService(this.Service.Lightbulb);if(!service)continue;
      require('./lib/marstek/homekit-continuity').publish(service.getCharacteristic(this.Characteristic.On),level===null?fault():true);
      require('./lib/marstek/homekit-continuity').publish(service.getCharacteristic(this.Characteristic.Brightness),level===null?fault():level);
    }
  }

  configureAccessoryServices(accessory, definition) {
    const displayName=definition.id===ACCESSORY_IDS.BATTERY_LEVEL&&this.config.marstekReuseBatteryLevel?'Battery SOC':definition.displayName;
    if(definition.id===ACCESSORY_IDS.BATTERY_LEVEL&&this.config.marstekReuseBatteryLevel){accessory.displayName=displayName;accessory.getService(this.Service.AccessoryInformation)?.setCharacteristic(this.Characteristic.Name,displayName);}
    const info = accessory.getService(this.Service.AccessoryInformation) || accessory.addService(this.Service.AccessoryInformation);
    info
      .setCharacteristic(this.Characteristic.Manufacturer, 'Kernowek Consulting')
      .setCharacteristic(this.Characteristic.Model, 'GivHome Direct Modbus')
      .setCharacteristic(this.Characteristic.SerialNumber, this.inverterSerial || 'unconfirmed')
      .setCharacteristic(this.Characteristic.FirmwareRevision, '1.0.0');

    // Evidence rebase: energy/status tiles use Lightbulb, matching the original
    // Homebridge plugin UX. Remove the Stage 2/5 OccupancySensor/Battery/Temperature
    // surfaces if they exist on a reused cached accessory.
    for (const legacy of [
      accessory.getService(this.Service.OccupancySensor),
      accessory.getService(this.Service.Battery),
      accessory.getService(this.Service.TemperatureSensor)
    ]) {
      if (legacy) accessory.removeService(legacy);
    }

    const service = accessory.getServiceById(this.Service.Lightbulb, definition.subtype)
      || accessory.addService(this.Service.Lightbulb, displayName, definition.subtype);
    service.setCharacteristic(this.Characteristic.Name, displayName);

    if(definition.id===ACCESSORY_IDS.BATTERY_LEVEL&&this.config.marstekReuseBatteryLevel){
      const current=()=>{const value=this.combinedBatteryDisplayLevel();if(value===null)throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);return value;};
      service.getCharacteristic(this.Characteristic.On).onGet(()=>{current();return true;});
      service.getCharacteristic(this.Characteristic.Brightness).onGet(current);
    }
    service.getCharacteristic(this.Characteristic.On)
      .onSet(async () => {});

    if (definition.brightnessKind) {
      service.getCharacteristic(this.Characteristic.Brightness)
        .onSet(async () => {});
    }
  }



  startManualChargeSupervisor() {
    if (!this.manualChargeSupervisorStatus.monitorEnabled) return;
    if (this.manualChargeSupervisorTimer) return;

    const intervalMs = this.manualChargeSupervisorStatus.pollSeconds * 1000;
    this.log.warn('Manual Charge always-on supervisor started: pollSeconds=%s liveRepairEnabled=%s graceMinutes=%s automaticMutationPath=%s', this.manualChargeSupervisorStatus.pollSeconds, this.manualChargeSupervisorStatus.liveRepairEnabled ? 'yes' : 'no', this.manualChargeSupervisorStatus.graceMinutes, this.manualChargeSupervisorStatus.automaticMutationPath);
    this.manualChargeSupervisorTimer = setInterval(() => {
      this.runManualChargeExpiredSlotSupervisorOnce('timer').catch((err) => {
        this.log.warn('Manual Charge always-on supervisor failed: %s', err && err.message ? err.message : String(err));
      });
    }, intervalMs);
  }

  async runManualChargeExpiredSlotSupervisorOnce(reason) {
    if (this.manualChargeSupervisorInFlight || this.commandTransportInFlight || this.pollInFlight || this.capabilityDiscoveryInFlight || this.commandIntentPending) return;
    if (!this.controlProfile || this.emergencyHeld()) return;
    this.manualChargeSupervisorInFlight = true;
    const snapshotStart = Date.now();
    this.chargeSnapshotStartedAtMs = snapshotStart;
    try {
      const { readNamespace, readDeviceTime, inWindow } = require('./lib/control-state');
      const read = this.readHoldingRegisters.bind(this);
      const now = await readDeviceTime(read);
      const state = await readNamespace(read, this.controlProfile, 'charge', 'Charge safeguard');
      this.chargeSnapshotStartedAtMs = null;
      if (this.controlProfile.slots.some(slot => slot.family === 'charge' && state[96] === 1 && inWindow(state[slot.pair[0]], state[slot.pair[1]], now))) return;
      const owner = this.currentControlOwner('charge');
      if (!owner || !owner.endAtMs || now.getTime() <= owner.endAtMs + this.manualChargeSupervisorStatus.graceMinutes * 60000) return;
      if (!this.manualChargeSupervisorStatus.liveRepairEnabled) return;
      await this.withManualChargeTransportGate('Manual Charge always-on expired-slot failsafe', async () => {
        const freshTime = await readDeviceTime(read);
        const fresh = await readNamespace(read, this.controlProfile, 'charge', 'Charge safeguard queued recheck');
        if (this.currentControlOwner('charge')?.id !== owner.id || this.controlProfile.slots.some(slot => slot.family === 'charge' && fresh[96] === 1 && inWindow(fresh[slot.pair[0]], fresh[slot.pair[1]], freshTime))) return;
        await this.cleanupOwnedControl('charge', `expired owned action ${reason}`, owner.id);
      });
    } finally {
      this.chargeSnapshotStartedAtMs = null;
      this.manualChargeSupervisorInFlight = false;
      if (this.marstek?.venusTransport === 'local-api' && this.config.marstekControlEnabled === true)
        this.log.debug?.('[Marstek] Charge safeguard finished %s', JSON.stringify({snapshotStart, elapsedMs: Date.now()-snapshotStart}));
    }
  }

  async runStage3CapabilityDiscovery() {
    if (this.capabilityDiscoveryInFlight || this.capabilityDiscoveryComplete) return;
    if (this.commandIntentPending || this.commandTransportInFlight) {
      this.log.warn('GivHome evidence capability discovery deferred/skipped because a command intent is pending: commandIntentPending=%s commandTransportInFlight=%s automaticMutationPath=local-command-queue', this.commandIntentPending ? 'yes' : 'no', this.commandTransportInFlight ? 'yes' : 'no');
      return;
    }

    this.capabilityDiscoveryInFlight = true;

    try {
      const waitUntil = Date.now() + 5000;
      while (this.pollInFlight && Date.now() < waitUntil) {
        await sleep(250);
      }

      if (this.pollInFlight) {
        this.log.warn('GivHome capability capability discovery skipped because a telemetry poll did not release the transport window.');
        return;
      }

      this.pollInFlight = true;
      const client = new DirectLocalReadOnlyClient({
        host: this.inverterHost,
        port: this.inverterPort,
        deviceAddress: this.deviceAddress,
        adapterSerial: DEFAULT_ADAPTER_SERIAL,
        connectTimeoutMs: GENEROUS_CONNECT_TIMEOUT_MS,
        readTimeoutMs: GENEROUS_READ_RESPONSE_TIMEOUT_MS
      });

      const report = await runCapabilityDiscovery(client, {
        expectedSerial: this.inverterSerial,
        level: this.capabilityDiscoveryLevel
      });

      for (const block of report.blocks) {
        this.log.info('%s', renderBlockLogLine(block));
      }

      this.log.info(
        'GivHome capability capability discovery complete: directInverter=%s serial=%s requiredOk=%s requiredFailed=%s advisoryOk=%s advisoryWarn=%s commandExposure=%s',
        report.directInverter ? 'yes' : 'no',
        report.serial || 'unknown',
        report.summary.okRequiredBlocks,
        report.summary.failedRequiredBlocks,
        report.summary.okAdvisoryBlocks,
        report.summary.failedAdvisoryBlocks,
        report.commandExposureAllowed ? 'candidate' : 'locked'
      );

      const acAioLimits = report.keyRegisters && report.keyRegisters.acAioPowerPercentLimits ? report.keyRegisters.acAioPowerPercentLimits : {};
      const readOrUnread = (value) => Number.isInteger(value) ? value : 'unread';
      this.log.info(
        'GivHome capability register evidence: HR313 battery_charge_limit_ac=%s HR314 battery_discharge_limit_ac=%s HR318 battery_pause_mode=%s',
        readOrUnread(acAioLimits.HR313),
        readOrUnread(acAioLimits.HR314),
        readOrUnread(acAioLimits.HR318)
      );
      this.log.info(
        'GivHome capability AC/AIO registry evidence: HR311 export_priority=%s HR313 battery_charge_limit_ac=%s HR314 battery_discharge_limit_ac=%s HR317 enable_eps=%s HR318 battery_pause_mode=%s commandExposure=locked',
        readOrUnread(acAioLimits.HR311),
        readOrUnread(acAioLimits.HR313),
        readOrUnread(acAioLimits.HR314),
        readOrUnread(acAioLimits.HR317),
        readOrUnread(acAioLimits.HR318)
      );

      const drilldown = report.capabilities && report.capabilities.dashboardDrilldownTelemetry ? report.capabilities.dashboardDrilldownTelemetry.evidence : {};
      this.log.info(
        'GivHome capability dashboard drilldown evidence: IR1 pv1VoltageRaw=%s IR8 pv1CurrentRaw=%s IR5 gridVoltageRaw=%s IR13 gridFrequencyRaw=%s IR41 inverterTempRaw=%s IR56 batteryTempRaw=%s commandExposure=locked',
        readOrUnread(drilldown.IR1),
        readOrUnread(drilldown.IR8),
        readOrUnread(drilldown.IR5),
        readOrUnread(drilldown.IR13),
        readOrUnread(drilldown.IR41),
        readOrUnread(drilldown.IR56)
      );

      const acSweep = report.keyRegisters && report.keyRegisters.acAioRegistryOpportunitySweep ? report.keyRegisters.acAioRegistryOpportunitySweep : {};
      this.log.info(
        'GivHome capability AC/AIO opportunity sweep: HR300 enable_plant_mode=%s HR301 plant_role=%s HR308 battery_nominal_power=%s HR310 battery_max_charge_pct=%s HR319 battery_pause_slot_1_start=%s HR320 battery_pause_slot_1_end=%s HR322 tariff_battery_logic=%s HR333 enable_ev_charger=%s HR343 enable_generator=%s HR351 inverter_operating_mode=%s commandExposure=locked',
        readOrUnread(acSweep.HR300),
        readOrUnread(acSweep.HR301),
        readOrUnread(acSweep.HR308),
        readOrUnread(acSweep.HR310),
        readOrUnread(acSweep.HR319),
        readOrUnread(acSweep.HR320),
        readOrUnread(acSweep.HR322),
        readOrUnread(acSweep.HR333),
        readOrUnread(acSweep.HR343),
        readOrUnread(acSweep.HR351)
      );

      this.log.info(
        'GivHome capability family guardrails: currentSerial=%s serialFamily=%s hr0Family=%s deviceKind=%s currentTargetOnly=yes familyGeneralisation=disabled presentAbsentUnreadWarnRecorded=yes commandExposure=locked',
        report.serial || 'unknown',
        report.profile && report.profile.family ? report.profile.family : 'unknown',
        report.familyFromHr0 || 'unknown',
        report.profile && report.profile.kind ? report.profile.kind : 'unknown'
      );

      const smartLoad = report.keyRegisters && report.keyRegisters.smartLoadSchedule ? report.keyRegisters.smartLoadSchedule : {};
      const rtc = report.keyRegisters && report.keyRegisters.duplicateRealTimeControl ? report.keyRegisters.duplicateRealTimeControl : {};
      const highBank = report.keyRegisters && report.keyRegisters.highBankForceChargeExport ? report.keyRegisters.highBankForceChargeExport : {};
      const ems = report.keyRegisters && report.keyRegisters.plantEmsSchedule ? report.keyRegisters.plantEmsSchedule : {};
      this.log.info(
        'GivHome capability opportunity evidence: HR554 smart_load_slot_1_start=%s HR573 smart_load_slot_10_end=%s HR166 rtc=%s HR1005 rtc_duplicate=%s HR1108 highbank_discharge_rate=%s HR1110 highbank_charge_rate=%s HR1122 force_discharge=%s HR1123 force_charge=%s HR2040 plant_ems_control=%s HR2070 ems_export_soc_3=%s commandExposure=locked',
        readOrUnread(smartLoad.HR554),
        readOrUnread(smartLoad.HR573),
        readOrUnread(rtc.HR166),
        readOrUnread(rtc.HR1005),
        readOrUnread(highBank.HR1108),
        readOrUnread(highBank.HR1110),
        readOrUnread(highBank.HR1122),
        readOrUnread(highBank.HR1123),
        readOrUnread(ems.HR2040),
        readOrUnread(ems.HR2070)
      );

      this.log.info('GivHome capability capability states: %s', capabilityStateSummaryLine(report.capabilities));
      this.log.info('GivHome capability capability safety: commandExposure=locked writes=disabled commandTiles=disabled');

      if (this.enableStage4SafetyFrameworkReadback) {
        const stage4 = buildStage4SafetyFrameworkReport(report);
        this.log.info('%s', renderStage4FrameworkLine(stage4));
        this.log.info('%s', renderStage4SnapshotLine(stage4));
        this.log.info('%s', renderStage4KeyValuesLine(stage4));
        this.log.info('%s', renderStage4GuardrailLine(stage4));
        this.log.info('%s', renderStage4LifecyclePlanLine(stage4));
        this.log.info('%s', renderStage4PlannedRegisterLine(stage4));
        this.log.info('%s', renderStage4DryRunIntentLine(stage4));
        this.log.info('%s', renderStage4DryRunWriteOrderLine(stage4));
        const stage5 = buildStage5OfflineWriteComposerReport(stage4);
        this.log.info('%s', renderStage5OfflineComposerLine(stage5));
        this.log.info('%s', renderStage5OfflineFramePlanLine(stage5));
        this.log.info('%s', renderStage5OfflineFrameVerificationLine(stage5));
      }

      if (this.advancedDiagnostics) {
        for (const [name, detail] of Object.entries(report.capabilities)) {
          this.log.info('GivHome capability capability %s=%s present=%s', name, detail.state, detail.present ? 'yes' : 'no');
        }
      }
    } catch (err) {
      this.log.warn('GivHome capability capability discovery failed: %s', err && err.message ? err.message : String(err));
    } finally {
      this.pollInFlight = false;
      this.capabilityDiscoveryInFlight = false;
      this.capabilityDiscoveryComplete = true;
    }
  }


  startMarstekScheduledEvidencePolling() {
    if (this.config.marstekIntegrationEnabled !== true || this.config.marstekControlEnabled !== true || !this.enableReadOnlyPolling) return;
    this.marstekEvidenceTimer = setInterval(() => this.refreshMarstekScheduledEvidence(), 5000);
    this.marstekEvidenceTimer.unref?.();
    this.api.on('shutdown', () => clearInterval(this.marstekEvidenceTimer));
  }

  refreshMarstekScheduledEvidence(nowMs = Date.now()) {
    const needsPoll = require('./lib/marstek/scheduled-evidence').needsPoll;
    if (this.pollInFlight || this.commandIntentPending || this.commandTransportInFlight || nowMs < this.commandPollHoldUntilMs) return false;
    // Only the read-only part of the expired-slot check may share the broker.
    // Ordinary polls, queued repairs and command quiet windows stay exclusive.
    if (this.manualChargeSupervisorInFlight && !this.canShareChargeSnapshot?.()) return false;
    const context = this.marstekPolicyContext(nowMs);
    const gateway = this.marstek?.gatewayFeed;
    const ecoFallback = GivHomeModbusPlatform.prototype.marstekEcoMeterNeeded.call(this,context,nowMs);
    if (this.manualChargeSupervisorInFlight && !ecoFallback) return false;
    if (!needsPoll({config:this.config,context,nowMs,evidence:this.marstekAioEvidence,
      lastAttemptAtMs:this.marstekAioPollStartedAtMs,singleAio:gateway?.knownCount===1,
      aioReserve:this.sitePreview?.planner?.aioReserve,ecoFallback})) return false;
    void this.pollOnce({ecoMeterRefresh:ecoFallback});
    return true;
  }

  canShareChargeSnapshot() {
    return Number.isFinite(this.chargeSnapshotStartedAtMs) &&
      this.config.marstekIntegrationEnabled === true && this.config.marstekControlEnabled === true &&
      this.marstek?.venusTransport === 'local-api' && !this.capabilityDiscoveryInFlight &&
      require('./lib/marstek/communications').isRegistered(this.inverterHost);
  }

  marstekEcoMeterNeeded(context, nowMs) {
    return this.config.marstekIntegrationEnabled===true&&this.marstek?.venusTransport==='local-api'&&
      this.marstek.isControlReady?.()===true&&this.marstek.gatewayFeed?.knownCount===1&&
      !this.marstek.gatewayFeed.identityFault&&!this.sitePreview?.state?.intent&&
      context.siteImportMeter?.source!=='gateway'&&require('./lib/marstek/scheduled-evidence').ecoMeterNeeded(context,nowMs);
  }

  async pollOnce({ecoMeterRefresh}={}) {
    if (this.freeMeterPending || this.pollInFlight) return;
    const sharingSnapshot = this.manualChargeSupervisorInFlight && ecoMeterRefresh === true &&
      this.canShareChargeSnapshot?.();
    if (this.manualChargeSupervisorInFlight && !sharingSnapshot) {
      if (this.advancedDiagnostics) {
        this.log.info('poll skipped during Manual Charge supervisor snapshot: automaticMutationPath=absent supervisorOverlapGuard=yes');
      }
      return;
    }
    if (this.commandIntentPending || this.commandTransportInFlight || Date.now() < this.commandPollHoldUntilMs) {
      if (this.advancedDiagnostics) {
        this.log.info('poll skipped during command transport quiet window: GivHome command queue/transport quiet window commandIntentPending=%s commandTransportInFlight=%s automaticMutationPath=local-command-queue', this.commandIntentPending ? 'yes' : 'no', this.commandTransportInFlight ? 'yes' : 'no');
      }
      return;
    }
    this.pollInFlight = true;

    const started = Date.now();
    let refreshRevoked = false;
    const priorityEcoRead = ecoMeterRefresh ?? (this.marstek?.venusTransport==='local-api'&&
      this.marstekEcoMeterNeeded(this.marstekPolicyContext(started),started));
    this.marstekAioPollStartedAtMs = started;

    try {
      if (priorityEcoRead) this.log.debug?.('[Marstek] Eco meter start %s', JSON.stringify({
        snapshotAgeMs: sharingSnapshot ? started - this.chargeSnapshotStartedAtMs : null,
        evidenceAgeMs: Number.isFinite(this.marstekAioEvidence?.observedAtMs) ? started - this.marstekAioEvidence.observedAtMs : null
      }));
      const client = new DirectLocalReadOnlyClient({
        host: this.inverterHost,
        port: this.inverterPort,
        deviceAddress: this.deviceAddress,
        adapterSerial: DEFAULT_ADAPTER_SERIAL,
        // A fallback read outranks background reads and can never preempt a stop.
        givLeaseOptions: priorityEcoRead ? () => {
          const valid = () => {
            if (this.commandIntentPending || this.commandTransportInFlight) return false;
            if (!sharingSnapshot) return true;
            return Date.now() >= this.commandPollHoldUntilMs && !this.capabilityDiscoveryInFlight &&
              !this.emergencyInFlight && !this.emergencyHeld() &&
              (!this.manualChargeSupervisorInFlight || this.canShareChargeSnapshot());
          };
          // A queued repair waits for pollInFlight. Never queue a fresh retry ahead of it.
          const authorised = () => {
            if (sharingSnapshot && !valid()) refreshRevoked = true;
            return sharingSnapshot ? !refreshRevoked : valid();
          };
          if (sharingSnapshot && !authorised()) throw Error('Eco meter refresh revoked');
          return require('./lib/marstek/scheduled-evidence').ecoMeterLease(authorised);
        } : undefined,
        onGracefulContinuityEvent:priorityEcoRead?event=>{
          if(event.result==='fail')this.log.debug?.('[Marstek] Eco meter attempt %s',JSON.stringify(event));
        }:undefined,
        onTransportEvent:priorityEcoRead?event=>this.log.debug?.('[Marstek] Eco meter transport %s',JSON.stringify(event)):undefined,
        connectTimeoutMs: GENEROUS_CONNECT_TIMEOUT_MS,
        readTimeoutMs: GENEROUS_READ_RESPONSE_TIMEOUT_MS
      });

      const response = await client.readInputRegisters(INPUT_REGISTER_TELEMETRY_START, INPUT_REGISTER_TELEMETRY_COUNT);
      const profile = classifySerialPrefix(response.inverterSerial);

      if (!profile.isDirectInverterCandidate) {
        throw new Error(`responder is not a direct inverter: ${response.inverterSerial} (${profile.kind})`);
      }

      if (this.inverterSerial && response.inverterSerial !== this.inverterSerial) {
        throw new Error(`serial mismatch: expected ${this.inverterSerial}, got ${response.inverterSerial}`);
      }

      const decoded = decodeInputRegisters0To60(response.values);
      const model = deriveTelemetryModel(decoded, new Date());
      const receivedAt = Date.now();
      const sentAt = response.requestSentAtMs;
      const observedAtMs = priorityEcoRead&&Number.isFinite(sentAt)&&sentAt>=started&&sentAt<=receivedAt?sentAt:started;
      this.handlePollSuccess({ response, model, observedAtMs, durationMs: receivedAt - started });
    } catch (err) {
      if (refreshRevoked) this.log.debug?.('[Marstek] Eco meter refresh cancelled during charge safeguard');
      else this.handlePollFailure(err);
    } finally {
      this.pollInFlight = false;
    }
  }

  recordStandaloneExportEvidence(model, observedAtMs) {
    const owner = this.currentControlOwner('export');
    const active = owner?.phase === 'active';
    if (!active && !this.standaloneExportWasActive) return;
    if (!this.standaloneExportEvidence) {
      const directory = path.join(this.getStoragePath(), 'givhome-export-evidence');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const { OperationEvidence } = require('./lib/marstek/operation-evidence');
      this.standaloneExportEvidence = new OperationEvidence(directory, this.log);
    }
    const plan = owner?.source === 'Octopus Agile Export' ? this.activeOctopusAgileOutgoingSlot :
      owner?.source === 'Octopus Flux Export' ? this.activeOctopusFluxExportSlot : null;
    const gateway = {
      observedAtMs,
      siteMeterSource: 'aio',
      aioPowerSource: 'aio',
      units: [{ socPercent: model.socPercent }],
      aioDischargeW: model.batterySignedPowerW,
      gridExportW: Number.isFinite(model.gridExportPowerW) && Number.isFinite(model.gridImportPowerW) ?
        model.gridExportPowerW - model.gridImportPowerW : null
    };
    this.standaloneExportEvidence.record({ gateway, nowMs: observedAtMs, context: {
      exportActive: active, exportSource: owner?.source, exportOccurrence: owner?.id,
      exportExpectedKwh: plan?.expectedKwh ?? owner?.snapshot?.expectedGridKwh, exportExpectedBatteryKwh: plan?.expectedBatteryKwh,
      exportPricePence: plan?.pricePence
    } }, { reason: active ? 'export-active' : 'export-ended' }, null, null);
    this.standaloneExportWasActive = active;
  }

  handlePollSuccess({ response, model, observedAtMs = Date.now(), durationMs }) {
    if(this.config?.powerUpStandalone===true&&(!this.freeDirectMeter||observedAtMs>=this.freeDirectMeter.at)){
      this.freeDirectMeter={at:observedAtMs,serial:response.inverterSerial,grid:model.gridRawPowerW,
        load:model.loadPowerW,battery:model.batterySignedPowerW,soc:model.socPercent};
    }
    this.marstekAioEvidence={observedAtMs,identityVerified:Boolean(this.inverterSerial&&response.inverterSerial===this.inverterSerial),serial:response.inverterSerial,socPercent:model.socPercent,acDischargeW:Number.isFinite(model.batterySignedPowerW)?model.batterySignedPowerW:null,gridExportW:model.gridExportPowerW,gridImportW:model.gridImportPowerW,gridRawPowerW:model.gridRawPowerW,solarW:model.pvPowerW,householdLoadW:model.loadPowerW};
    if (this.config?.marstekIntegrationEnabled !== true && this.marstekAioEvidence.identityVerified) {
      try { this.recordStandaloneExportEvidence?.(model, observedAtMs); }
      catch (error) { this.log.warn?.('GivHome export evidence unavailable: %s', error.message); }
    }
    const previousFailures = this.health.consecutiveFailures;

    this.latestModel = model;
    this.health.state = 'online';
    this.health.totalPolls += 1;
    this.health.consecutiveFailures = 0;
    this.health.lastSuccessAt = new Date();
    agileOptimisation.record(this, Date.now());
    this.health.lastErrorReason = '';
    this.health.lastResponseMeta = response.lastUnexpectedResponse || null;

    const publishStarted = this.beta9PerfNowMs();
    const publishStats = this.updateAccessories(model);
    const publishDurationMs = this.beta9PerfNowMs() - publishStarted;
    try { this.observeSolarTelemetry(model); } catch { /* Learning must never change poll success. */ }
    this.log.info('[Beta9Perf] poll modbusMs=%s publishMs=%s characteristicUpdates=%s', durationMs, publishDurationMs.toFixed(1), publishStats?.attempts ?? 'unknown');
    this.requestIogEvidenceReconciliation(true);

    if (this.advancedDiagnostics || previousFailures > 0) {
      this.log.info(
        'poll ok %sms serial=%s soc=%s pv=%sW gridRaw=%sW import=%sW export=%sW load=%sW batteryRaw=%sW charge=%sW discharge=%sW%s',
        durationMs,
        response.inverterSerial,
        model.socPercent,
        model.pvPowerW,
        model.gridRawPowerW,
        model.gridImportPowerW,
        model.gridExportPowerW,
        model.loadPowerW,
        model.batteryRawPowerW,
        model.batteryChargePowerW,
        model.batteryDischargePowerW,
        previousFailures > 0 ? ` recoveredAfterFailures=${previousFailures}` : ''
      );
    }

    if (this.advancedDiagnostics && response.lastUnexpectedResponse) {
      this.log.warn('ignored non-matching frame before successful poll: %s', response.lastUnexpectedResponse.summary);
    }
  }

  handlePollFailure(err) {
    try { this.solarObservation?.breakChain('poll-failure'); } catch { /* Observation cannot affect telemetry health. */ }
    this.health.totalPolls += 1;
    this.health.totalFailures += 1;
    this.health.consecutiveFailures += 1;
    this.health.lastErrorAt = new Date();
    this.health.lastErrorReason = err && err.message ? err.message : String(err);
    this.health.lastResponseMeta = err && err.givEnergyFrameMeta ? err.givEnergyFrameMeta : null;

    const count = this.health.consecutiveFailures;
    const threshold = this.staleAfterConsecutiveFailures;
    const hasLastGoodTelemetry = this.latestModel !== null;

    if (count < threshold && hasLastGoodTelemetry) {
      this.health.state = 'retrying';
      this.log.warn(
        'read retry (%s/%s, keeping last good telemetry): %s',
        count,
        threshold,
        this.health.lastErrorReason
      );
      if (this.advancedDiagnostics && this.health.lastResponseMeta) {
        this.log.warn('last non-matching frame: %s', this.health.lastResponseMeta.summary);
      }
      return;
    }

    this.health.state = 'stale';
    this.log.warn(
      'read-only telemetry stale after %s consecutive failure%s: %s',
      count,
      count === 1 ? '' : 's',
      this.health.lastErrorReason
    );
    if (this.advancedDiagnostics && this.health.lastResponseMeta) {
      this.log.warn('last non-matching frame before stale: %s', this.health.lastResponseMeta.summary);
    }
    this.markAccessoriesInactive();
  }

  updateAccessories(model) {
    let attempts = 0;
    const publish = (service, characteristic, value) => { attempts += 1; service.updateCharacteristic(characteristic, value); };
    const cheapState = this.currentCheapStateForStatusTiles(new Date());
    this.latestCheapState = cheapState;

    for (const accessory of this.accessoryByUUID.values()) {
      const id = accessory.context.definitionId;
      if (!id) continue;
      if (id === MANUAL_CHARGE_ACCESSORY_ID || id === PREDICTED_SOLAR_ACCESSORY_ID) continue;

      const service = accessory.getService(this.Service.Lightbulb);
      if (!service) continue;

      if (id === CHARGE_TARGET_ACCESSORY_ID) {
        publish(service, this.Characteristic.On, true);
        continue;
      }

      if (id === ACCESSORY_IDS.BATTERY_LEVEL) {
        if(this.config.marstekReuseBatteryLevel){this.publishCombinedBatteryLevel();continue;}
        const level = batteryLevelState(model);
        publish(service, this.Characteristic.On, true);
        publish(service, this.Characteristic.Brightness, level);
        continue;
      }

      if (id === ACCESSORY_IDS.TELEMETRY_STATUS) {
        publish(service, this.Characteristic.On, this.health.state === 'online');
        publish(service, this.Characteristic.Brightness, telemetryBrightnessState(this.health));
        continue;
      }

      if (id === ACCESSORY_IDS.SOLAR_POWER) {
        const solarEvidence = solarBrightnessEvidence(model, this.maxPvKw);
        publish(service, this.Characteristic.On, model.active.solar);
        publish(service, this.Characteristic.Brightness, solarEvidence.brightness);
        if (!solarEvidence.maxPvConfigured && !this.solarCalibrationWarned) {
          this.solarCalibrationWarned = true;
          this.log.warn('Solar Generating brightness held at %s because maxPvKw is not configured; pvPowerW=%s active=%s source=%s fakeSolarBrightness100=no', solarEvidence.brightness, solarEvidence.pvPowerW, solarEvidence.active ? 'yes' : 'no', solarEvidence.source);
        }
        continue;
      }

      const state = this.lightbulbStateFor(id, model, cheapState);
      publish(service, this.Characteristic.On, state);
    }
    return { attempts };
  }

  markAccessoriesInactive() {
    for (const accessory of this.accessoryByUUID.values()) {
      const id = accessory.context.definitionId;
      if (!id || id === MANUAL_CHARGE_ACCESSORY_ID || id === PREDICTED_SOLAR_ACCESSORY_ID || id === CHARGE_TARGET_ACCESSORY_ID || id === ACCESSORY_IDS.BATTERY_LEVEL) continue;
      const service = accessory.getService(this.Service.Lightbulb);
      if (!service) continue;
      service.updateCharacteristic(this.Characteristic.On, false);
      if (id === ACCESSORY_IDS.TELEMETRY_STATUS || id === ACCESSORY_IDS.SOLAR_POWER) {
        service.updateCharacteristic(this.Characteristic.Brightness, 1);
      }
    }
  }


  lightbulbStateFor(id, model, cheapState = null) {
    switch (id) {
      case ACCESSORY_IDS.GRID_IMPORT:
        return model.active.gridImport;
      case ACCESSORY_IDS.GRID_EXPORT:
        return model.active.gridExport;
      case ACCESSORY_IDS.BATTERY_CHARGING:
        return model.active.batteryCharging;
      case ACCESSORY_IDS.BATTERY_DISCHARGING:
        return model.active.batteryDischarging;
      case ACCESSORY_IDS.ONLINE:
        return this.health.state === 'online';
      case ACCESSORY_IDS.CHEAP_RATE:
        return Boolean(cheapState && cheapState.cheapActive);
      case ACCESSORY_IDS.SMART_WINDOW:
        return Boolean(cheapState && cheapState.cheapActive);
      case ACCESSORY_IDS.GRACE_PERIOD:
        return Boolean(cheapState && cheapState.graceActive);
      default:
        return false;
    }
  }

  powerFor(id, model) {
    switch (id) {
      case ACCESSORY_IDS.SOLAR_POWER:
        return model.pvPowerW;
      case ACCESSORY_IDS.GRID_IMPORT:
        return model.gridImportPowerW;
      case ACCESSORY_IDS.GRID_EXPORT:
        return model.gridExportPowerW;
      case ACCESSORY_IDS.BATTERY_CHARGING:
        return model.batteryChargePowerW;
      case ACCESSORY_IDS.BATTERY_DISCHARGING:
        return model.batteryDischargePowerW;
      default:
        return 0;
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normaliseCapabilityDiscoveryLevel(value) {
  const text = String(value || 'core').toLowerCase();
  if (text === 'opportunity') return 'opportunity';
  if (text === 'extended') return 'extended';
  return 'core';
}

function normalisePollInterval(value) {
  const numeric = Number.isInteger(value) ? value : DEFAULT_POLL_INTERVAL_SECONDS;
  return Math.max(MIN_POLL_INTERVAL_SECONDS, Math.min(MAX_POLL_INTERVAL_SECONDS, numeric));
}

function normaliseStaleAfterConsecutiveFailures(value) {
  const numeric = Number.isInteger(value) ? value : DEFAULT_STALE_AFTER_CONSECUTIVE_FAILURES;
  return Math.max(MIN_STALE_AFTER_CONSECUTIVE_FAILURES, Math.min(MAX_STALE_AFTER_CONSECUTIVE_FAILURES, numeric));
}


function normaliseManualChargeCommandDurationMinutes(value) {
  const numeric = Number.isInteger(value) ? value : DEFAULT_MANUAL_CHARGE_COMMAND_DURATION_MINUTES;
  return Math.max(1, Math.min(120, numeric));
}


function clockTimeStringToMinutes(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function clockWindowDurationMinutes(startText, endText) {
  const start = clockTimeStringToMinutes(startText);
  const end = clockTimeStringToMinutes(endText);
  if (start === null || end === null || start === end) return null;
  return end > start ? end - start : (24 * 60 - start) + end;
}

function parseHmmIntegerToMinutes(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.max(0, Math.round(n));
  const hours = Math.floor(rounded / 100);
  const minutes = rounded % 100;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function durationMatchesMinutes(actualMinutes, expectedMinutes, toleranceMinutes = 5) {
  if (!Number.isFinite(Number(actualMinutes)) || !Number.isFinite(Number(expectedMinutes))) return false;
  return Math.abs(Number(actualMinutes) - Number(expectedMinutes)) <= Math.max(0, Number(toleranceMinutes));
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function dateToHmm(date) {
  return date.getHours() * 100 + date.getMinutes();
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dateToDisplayHmm(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'none';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function renderSingleDispatchWindowForLog(start, end) {
  if (!(start instanceof Date) || !(end instanceof Date) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';
  return `${dateToDisplayHmm(start)}-${dateToDisplayHmm(end)}`;
}

function renderDispatchWindowsForLog(dispatches = []) {
  if (!Array.isArray(dispatches) || dispatches.length === 0) return '';
  return dispatches
    .filter((d) => d && d.start instanceof Date && d.end instanceof Date && !Number.isNaN(d.start.getTime()) && !Number.isNaN(d.end.getTime()))
    .map((d) => renderSingleDispatchWindowForLog(d.start, d.end))
    .join(',');
}

function validPercentOrDefault(value, fallback) {
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : fallback;
}

function roundOneDecimalPlace(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return numeric;
  return Math.round(numeric * 10) / 10;
}

Object.assign(GivHomeModbusPlatform.prototype, require('./lib/beta-controls'));
Object.assign(GivHomeModbusPlatform.prototype, require('./lib/control-lifecycle'));
Object.assign(GivHomeModbusPlatform.prototype, require('./lib/iog-timing'));
Object.assign(GivHomeModbusPlatform.prototype, require('./lib/emergency-lifecycle'));
Object.assign(GivHomeModbusPlatform.prototype, require('./lib/solar-observation-platform'));

module.exports = (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, GivHomeModbusPlatform);
};

module.exports.PLUGIN_NAME = PLUGIN_NAME;
module.exports.PLATFORM_NAME = PLATFORM_NAME;
module.exports.GivHomeModbusPlatform = GivHomeModbusPlatform;
module.exports.normalisePollInterval = normalisePollInterval;
module.exports.normaliseStaleAfterConsecutiveFailures = normaliseStaleAfterConsecutiveFailures;
module.exports.normaliseManualChargeCommandDurationMinutes = normaliseManualChargeCommandDurationMinutes;
