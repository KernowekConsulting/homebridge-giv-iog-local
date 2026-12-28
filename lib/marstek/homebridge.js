'use strict';
const { normaliseDevices } = require('./venus-e3');
const { gatewayOptionsFromConfig } = require('./integration-config');
const fs = require('node:fs');
const path = require('node:path');
const { ShadowService } = require('./shadow-service');
const { ShadowJournal } = require('./shadow-journal');
const { readGateway } = require('./gateway-meter');
const { controllerOptionsFromConfig } = require('./integration-config');
const { VenusMonitor } = require('./monitor');
const {ControlSession,qualifiedBinding}=require('./control-session');
const PLUGIN = 'homebridge-giv-iog-local';
const PLATFORM = 'GivHomeModbus';
const OWNER = 'marstek-venus-e3-mvp-v1';

class MarstekHomebridge {
  constructor(log, api, config, { venusTransport='modbus', localApiClientFactory=options=>new (require('./local-api-client').LocalApiClient)({...options,localPort:options.host?.startsWith('127.')?undefined:(config.marstekLocalApiPort??30000)}), monitorFactory = device => new VenusMonitor(device), contextProvider = () => ({}), onSample = () => {}, onObservation = () => {}, onUnavailable = () => {}, isPlanValid=()=>true,gatewayReader=readGateway,claimEndpoints=require('./endpoint-ownership').claim,onCommissioning=async()=>{},onCommissioned=()=>{},fixtureQualified=qualifiedBinding,onControlFault=async()=>{} } = {}) {
    Object.assign(this, { log, api, config, venusTransport,localApiClientFactory,monitorFactory, contextProvider, onSample, onObservation, onUnavailable, isPlanValid,gatewayReader,claimEndpoints,onCommissioning,onCommissioned,fixtureQualified,onControlFault });
    if(venusTransport==='local-api'){const provider=this.contextProvider;this.contextProvider=(...args)=>({...provider(...args),localApiTimed:true});}
    this.cached = new Map(); this.entries = new Map(); this.started = false; this.timer = null;
  }
  owns(accessory) { return accessory.context?.marstekOwner === OWNER; }
  configureAccessory(accessory) { this.cached.set(accessory.UUID, accessory); }
  start() {
    if (this.started) return;
    if(this.venusTransport==='local-api'&&this.config.marstekIntegrationEnabled!==true){for(const a of this.cached.values())this.faultAccessory(a);return;}
    let devices;
    try { devices = normaliseDevices(this.config.marstekDevices); }
    catch (error) {
      this.log.error('[Marstek] Configuration rejected: %s. Cached accessories retained as unavailable.', error.message);
      for (const accessory of this.cached.values()) this.faultAccessory(accessory);
      return;
    }
    try { this.gatewayOptions = gatewayOptionsFromConfig(this.config); }
    catch (error) { this.gatewayOptions = null; this.log.warn('[Marstek] Gateway configuration unavailable: %s. Battery monitoring is independent.', error.message); }
    if(devices.length && this.config.marstekIntegrationEnabled === true) {
      try { this.releaseOwnership=this.claimEndpoints([...devices.flatMap(d=>this.venusTransport==='local-api'?[d.host+':'+d.port,d.host+':'+(this.config.marstekLocalApiPort??30000)]:[d.host+':'+d.port]),...([this.config.inverterHost,this.gatewayOptions?.host].filter(Boolean).map(h=>h+':8899'))]); }
      catch(error){this.log.error('[Marstek] %s',error.message);for(const a of this.cached.values())this.faultAccessory(a);return;}
    }
    this.started = true;
    if (this.config.marstekShadowEnabled === true && !devices.some(device => device.id === this.config.marstekShadowBatteryId)) {
      this.log.error('[Marstek Shadow] Not started: select the permanent ID of an enabled Venus battery.');
    }
    const expected = new Set();
    for (const device of devices) {
      const uuid = this.api.hap.uuid.generate(`${PLUGIN}:${OWNER}:${device.id.toLowerCase()}`);
      expected.add(uuid);
      const cached = this.cached.get(uuid);
      const accessory = cached || new this.api.platformAccessory(device.name, uuid);
      accessory.context.marstekOwner = OWNER;
      accessory.context.batteryId = device.id;
      // A configured ID gives stable HomeKit identity, not verified physical-device identity.
      accessory.context.hardwareQualified = false;
      accessory.displayName = device.name;
      const monitor = this.venusTransport==='local-api'?new (require('./local-api-monitor').LocalApiMonitor)({...device,pollIntervalSeconds:8,staleAfterSeconds:30},{port:this.config.marstekLocalApiPort??30000,readTimeoutMs:15000,clientFactory:this.localApiClientFactory}):this.config.marstekIntegrationEnabled===true ? new VenusMonitor(device,{clientFactory:options=>new (require('./command-client').CommandClient)(options)}) : this.monitorFactory(device);
      const entry = { device, accessory, monitor };
      this.entries.set(device.id, entry);
      this.bind(entry);
      monitor.on('state', state => {
        this.publish(entry, state);
        if(entry.telemetryStatus!==state.status){entry.telemetryStatus=state.status;this.log.info('[Marstek] %s: telemetry %s; age=%s ms; failures=%s; reason=%s; measured=%s W.',device.name,state.status,state.ageMs??'unknown',state.failures,state.lastError||'fresh-observation',state.sample?.model?.acSignedW??'unknown');}
        if(this.venusTransport==='local-api'&&this.config.marstekShadowBatteryId===device.id&&
            state.lastError?.startsWith('A different Venus answered')&&this.commissioning&&!this.commissioning.busy){
          this.controlDispatch?.clear();
          if(this.controlSession?.qualified){this.controlSession.qualified=false;this.controlSession.generation++;}
          this.commissioning.reportIdentityIssue('identity-mismatch');
        }
        if(this.venusTransport==='local-api'&&!this.shadow?.running&&!this.commissioning?.busy&&state.sample&&!state.stale&&!state.failures){
          const m=state.sample.model;let gateway;try{gateway=this.gatewayFeed?.snapshot();}catch(error){gateway={unavailable:true,identityFault:Boolean(error.identityFault),error:error.message};}
          this.onObservation({gateway:gateway||{unavailable:true},venus:{observedAtMs:m.observedAtMs,socPercent:m.socPercent,acDischargeW:m.acSignedW,identityQualified:Boolean(m.binding),acDirectionQualified:true},nowMs:Date.now(),context:this.contextProvider(Date.now())});
        }
        if (state.lastError) this.log.warn('[Marstek] %s: %s (%s); last observation retained.', device.name, state.lastError, state.status);
      });
      if (cached) this.api.updatePlatformAccessories?.([accessory]);
      else this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
      this.cached.set(uuid, accessory);
      for(const related of entry.related||[]){const a=related.accessory;expected.add(a.UUID);if(related.cached)this.api.updatePlatformAccessories?.([a]);else this.api.registerPlatformAccessories(PLUGIN,PLATFORM,[a]);this.cached.set(a.UUID,a);}
      this.publish(entry, monitor.state());
      const selected = this.config.marstekShadowEnabled === true && this.config.marstekShadowBatteryId === device.id;
      if (selected) {
        try {
          if (!this.gatewayOptions) throw new Error('Gateway IP and expected serial are required');
          const identity = `${this.gatewayOptions.serial}:${device.id}:${device.host}:${device.port}:${device.unitId}`+(this.venusTransport==='local-api'?`:api:${this.config.marstekLocalApiPort??30000}`:'');
          const directory = this.venusTransport==='local-api' ? path.join(this.api.user.storagePath(),'givhome-marstek-api-shadow',require('node:crypto').createHash('sha256').update(identity).digest('hex').slice(0,16)) : path.join(this.api.user.storagePath(),'givhome-marstek-shadow');
          fs.mkdirSync(directory, { recursive: true });
          const journal = new ShadowJournal(path.join(directory, `${device.id}.json`), identity, {
            recoverCorrupt: this.venusTransport === 'local-api',
          });
          if (journal.quarantinedFile) {
            this.log.warn('[Marstek Shadow] Corrupt diagnostic journal preserved for %s. Starting with fresh observations.', device.name);
          }
          const continuity=new (require('./continuity-receipt').ContinuityReceipt)(path.join(directory,`${device.id}-continuity.json`),identity);
          const options = controllerOptionsFromConfig(this.config, device.id);
          if(this.config.marstekControlEnabled === true) {
            const persistence=require(this.venusTransport==='local-api'?'./local-api-commissioning':'./commissioning'),controlFile=path.join(this.api.user.storagePath(),this.venusTransport==='local-api'?'givhome-venus-api-control.json':'givhome-venus-control.json'),sig=persistence.signature(this.config);
            const Session=this.venusTransport==='local-api'?require('./local-api-control-session').LocalApiControlSession:ControlSession;this.controlSession=new Session(device,{...(this.venusTransport==='local-api'?{client:this.localApiClientFactory({host:device.host,port:this.config.marstekLocalApiPort??30000}),currentContext:()=>this.contextProvider(Date.now())}:{}),qualified:this.fixtureQualified(device),onEvidence:event=>{continuity.record(event);if(event.phase==='venus-rate'&&event.rate.state==='below-requested')this.log.warn('[Marstek] Venus requested %s at %s W; measured %s W. Continuing within the existing time and power limits.',event.rate.requestedW<0?'charging':'discharging',Math.abs(event.rate.requestedW),Math.abs(event.rate.observedW));if(event.phase==='venus-rate-context'&&Number.isFinite(event.battery.reportedTemperatureC))this.log.info('[Marstek] Venus reports battery temperature %s°C during reduced-rate operation.',event.battery.reportedTemperatureC);},checkpoint:value=>persistence.save(controlFile,value?{...value,signature:sig}:null)});
            const interrupted=persistence.load(controlFile);if(interrupted?.active&&interrupted.signature===sig){this.controlSession.uncertain=true;this.controlSession.status='restart-reconciliation';}
          }
          const Commissioning=this.venusTransport==='local-api'?require('./local-api-commissioning').LocalApiCommissioning:require('./commissioning').Commissioning;this.commissioning = new Commissioning(this.config,this.api.user.storagePath(),{...(this.venusTransport==='local-api'?{clientFactory:d=>this.localApiClientFactory({host:d.host,port:this.config.marstekLocalApiPort??30000})}:{}),readGateway:()=>this.venusTransport==='local-api'&&this.gatewayReader===readGateway?require('./gateway-meter').readGatewayIdentity(this.gatewayOptions):this.gatewayReader(this.gatewayOptions),before:async action=>{this.controlDispatch?.clear();if(this.venusTransport==='local-api')monitor.pause();this.shadow?.stop();this.gatewayFeed?.stop();await Promise.allSettled([monitor.inFlight,this.shadow?.inFlight,this.gatewayFeed?.inFlight]);if(action==='check'){if(this.controlSession?.command||this.controlSession?.uncertain)throw Error('Pause the active GivHome battery action before checking connections.');return;}await this.onCommissioning();await this.controlSession?.revoke();if(this.controlSession)this.controlSession.qualified=false;},after:success=>{if(this.started)this.gatewayFeed?.start();if(success&&this.venusTransport==='local-api'){const certificate=require('./commissioning').load(this.commissioning.paths.certificate);monitor.seedIdentity(certificate.binding,certificate.bindingObservedAtMs??certificate.completedAt);}if(success&&this.controlSession){this.shadow?.manualFallback?.resetAfterCommissioning();this.controlSession.externalHeld=false;this.controlSession.command=0;this.controlSession.activeAttempt=false;this.controlSession.uncertain=false;this.controlSession.checkpoint(null);}this.onCommissioned(success);if(this.started&&(this.venusTransport!=='local-api'||success||this.apiCertificateMatches()))this.shadow?.start();else if(this.started&&this.venusTransport==='local-api')monitor.start();}});
          if(this.venusTransport==='local-api')monitor.expectIdentity(this.commissioning.referenceBinding());
          this.gatewayFeed=this.gatewayReader===readGateway?new (require('./gateway-feed').GatewayFeed)({...this.gatewayOptions,aioSerial:this.config.inverterSerial},{assumeSingleAio:this.venusTransport==='local-api'&&this.config.marstekAssumeSingleAio===true,initialTopology:this.venusTransport==='local-api'?require('./commissioning').load(path.join(this.api.user.storagePath(),'givhome-marstek-gateway.json')):null,metricsFile:path.join(directory,device.id+'-gateway-health.json'),aioEvidenceProvider:()=>this.venusTransport==='local-api'?this.contextProvider(Date.now()).aioEvidence:null,canPoll:()=>this.config.marstekControlEnabled===true||!this.contextProvider(Date.now()).givBusy,onEvidence:e=>{this.gatewayEvidence=e;}}):null;
          this.gatewayFeed?.start();
          const stopWarning='Battery stopping could not be confirmed. Check its connection and app before continuing.';
          const reconcileStopWarning=(plan,venus)=>{
            if(this.venusTransport!=='local-api'||!this.commissioned||this.commissioning.busy||
                !venus?.identityQualified||!plan||!this.isPlanValid(plan)||this.controlSession?.uncertain||
                !['stop-measured','effect-confirmed','timed-action-running','rate-limited','rate-pending'].includes(this.controlSession?.status))return;
            this.commissioning.recoverRuntimeStatus();
          };
          const recordPowerEvidence = (phase, plan, sample, outcome) => {
            if (!plan) return;
            const {gateway, venus, nowMs, context} = sample;
            const control = this.controlSession;
            const detail = {
              phase, sampleAtMs: nowMs, sequence: plan.sequence, reason: plan.reason,
              evidence: plan.evidenceKind, kind: plan.controlKind, exportSource: context.exportSource,
              meterSource: gateway.siteMeterSource ?? (gateway.aioPowerSource === 'IR1702' ? 'gateway' : null),
              meterAtMs: gateway.meterObservedAtMs ?? gateway.observedAtMs,
              aioPowerSource: gateway.aioPowerSource,
              aioAcAtMs: gateway.aioPowerSource === 'aio-verified-poll'
                ? gateway.unitsObservedAtMs ?? gateway.observedAtMs
                : gateway.topologyObservedAtMs ?? gateway.observedAtMs,
              iogEvPending:context.iogEvPending===true,
              meterUnavailable: gateway.unavailable ? {
                knownCount:this.gatewayFeed?.knownCount??null, identityFault:Boolean(gateway.identityFault),
                aioVerified:context.aioEvidence?.identityVerified===true, aioAtMs:context.aioEvidence?.observedAtMs??null,
                topologyAtMs:this.gatewayFeed?.topologySample?.observedAtMs??null,
                gridAtMs:this.gatewayFeed?.meterSample?.observedAtMs??null,
                sourceEligible:this.gatewayFeed?.aioMeterEligible?.(context.aioEvidence,nowMs,30000)??false
              } : undefined,
              ecoSocGap: plan.ecoAllocation?.socGap,
              ecoUsableGap: plan.ecoAllocation?.usableGap,
              ecoCatchUp: plan.ecoAllocation?.catchingUp,
              ecoFallbackIncreaseUntilMs: plan.ecoFallbackIncreaseUntilMs,
              ecoResidualCreditW: plan.ecoAllocation?.residualCreditW,
              ecoRawTargetW: plan.ecoAllocation?.targetW,
              ecoCatchUpUntilMs: plan.ecoCatchUpUntilMs,
              venusEfficiency: venus.efficiency,
              venusAtMs: venus.observedAtMs, gridExportW: gateway.gridExportW,
              loadW: gateway.householdLoadW, solarW: gateway.solarW,
              aioAcW: gateway.aioDischargeW, venusAcW: venus.acDischargeW,
              aioSoc: gateway.units?.map(unit => unit.socPercent), venusSoc: venus.socPercent,
              targetAioW: plan.aioW, targetVenusW: plan.venusW,
              commandVenusW: control?.command, leaseUntilMs: plan.leaseUntilMs,
              qualified: control?.qualified, uncertain: control?.uncertain, externalHeld: control?.externalHeld,
              controlStatus: control?.status, authorityGeneration: plan.authorityGeneration,
              outcome: outcome?.status, deliveredRequestW: outcome?.requestedW,
              deliveryObservedW: outcome?.observedW,
              deliveryEvidence: outcome?.deliveryEvidence, attempts: outcome?.attempts,
              error: outcome?.error, timedEvidence: outcome?.timedEvidence,
              venusMode: venus.deviceMode, identity: venus.identityQualificationReason,
              spillLimitW: plan.ecoSpillLimitW, overnightRateW: plan.overnightRate?.powerW, overnightRateFeasible: plan.overnightRate?.feasible,
            };

            try { this.log.debug?.('[Marstek] Power evidence %s', JSON.stringify(detail)); } catch {}
          };
          const controlOutcome=async (outcome, plan, sample)=>{recordPowerEvidence('dispatch',plan,sample,outcome);if(['external-control-owner','stop-unconfirmed'].includes(outcome?.status)){this.controlDispatch?.clear();this.commissioning.status('Check needed',outcome.status==='external-control-owner'?'Another controller changed the Venus settings. Pause it in the app, then run the checks again.':stopWarning,{runtimeFault:outcome.status,ready:false});await this.onControlFault(outcome.status);}};
          if(this.venusTransport==='local-api'&&this.controlSession)this.controlDispatch=new (require('./latest-control').LatestControl)(this.controlSession,{onResult:controlOutcome,onError:async error=>{this.controlDispatch.clear();this.log.warn('[Marstek] Venus action delivery failed: %s',error.message);await this.controlSession.revoke();await this.onControlFault('stop-unconfirmed');}});
          const fallbackFile = path.join(this.api.user.storagePath(),
            'givhome-venus-manual-fallback-' + require('node:crypto').createHash('sha256')
              .update(device.id).digest('hex').slice(0,16) + '.json');
          const fallbackEnabled = this.config.marstekManualFallback === true;
          const fallback = this.venusTransport === 'local-api' && this.controlSession && this.gatewayFeed &&
            (fallbackEnabled || fs.existsSync(fallbackFile)) ?
              new (require('./manual-fallback').ManualFallback)(fallbackFile, {
                enabled: fallbackEnabled,
                handover: (valid, beforeWrite) => {
                  this.controlDispatch?.clear();
                  const allowed = () => {
                    if (!valid() || !this.started || this.commissioning.busy) return false;
                    const now = Date.now(), context = this.contextProvider(now);
                    if (context.automationHold || context.emergencyStop || context.externalOwner) return false;
                    try {
                      const meter = this.gatewayFeed.snapshot({aioEvidence: context.aioEvidence, allowAioSiteFallback: true});
                      return require('./manual-fallback').meterTime(meter, now) === null;
                    } catch (error) { return !error.identityFault; }
                  };
                  return this.controlSession.handoverToManual(allowed, beforeWrite);
                },
                onState: (phase, error) => this.log.info('[Marstek] Venus Manual fallback %s%s.',
                  phase, error ? ': ' + error.message : '')
              }) : null;
          this.shadow = new ShadowService({ options, journal, continuityMs:this.venusTransport==='local-api'?30000:0, deadlineMs:this.venusTransport==='local-api'?45000:3000, periodMs: this.venusTransport==='local-api'?8000:device.pollIntervalSeconds * 1000,
            contextProvider: (now, sample) => {
              if(!sample||this.config.powerUpBatteryControl!==true)return this.contextProvider(now);
              const {gateway:g,venus:v}=sample;
              return this.contextProvider(now,{
                meterSource:g.siteMeterSource??(g.aioPowerSource==='IR1702'?'gateway':null),
                meterAtMs:g.meterObservedAtMs,aioAcAtMs:g.topologyObservedAtMs,venusAtMs:v.observedAtMs,
                gridExportW:g.gridExportW,aioAcW:g.aioDischargeW,venusAcW:v.acDischargeW,
                aioSoc:g.units?.map(u=>u.socPercent),venusSoc:v.socPercent,venusMode:v.deviceMode,
                qualified:g.onlineCount===1&&g.aioPowerSource==='IR1702'&&v.identityQualified===true&&v.acDirectionQualified===true,
                uncertain:this.controlSession?.uncertain,externalHeld:this.controlSession?.externalHeld
              });
            },
            manualFallback: fallback,
            refreshGateway:this.gatewayFeed?()=>{try{return this.gatewayFeed.snapshot(this.venusTransport==='local-api'?{aioEvidence:this.contextProvider(Date.now()).aioEvidence,allowAioSiteFallback:true}:undefined);}catch(error){return {unavailable:true,identityFault:Boolean(error.identityFault),error:error.message};}}:null,
            readRecovery:true,
            retryVenusStop:this.venusTransport==='local-api'&&this.controlSession
              ? (venus, valid, onAttempt) => this.controlSession.retryUnconfirmedStop(venus,
                () => valid() && this.started && !this.commissioning.busy, onAttempt)
              : null,
            onUnavailable:async()=>{
              this.controlDispatch?.clear();
              const session=this.controlSession,wasActive=Boolean(session&&(session.command||session.activeAttempt||session.uncertain));
              const results=await Promise.allSettled([Promise.resolve().then(()=>this.onUnavailable()),session?.revoke()]);
              const outcome={aio:results[0].status,venus:session?{wasActive,status:session.status,...(this.venusTransport==='local-api'?{measuredStopped:session.status==='stop-measured'}:{registersStopped:!session.command&&!session.uncertain&&!session.externalHeld})}:null};
              if(results[0].status==='rejected')await this.onControlFault('aio-stop-unconfirmed');
              if(session?.status==='stop-unconfirmed')await this.onControlFault('stop-unconfirmed');
              return outcome;
            },
            planProvider:this.config.marstekSitePreviewEnabled?async sample=>{if(!sample.gateway?.unavailable){const passiveFile=path.join(this.api.user.storagePath(),'givhome-marstek-gateway.json');fs.writeFileSync(passiveFile+'.tmp',JSON.stringify({host:this.gatewayOptions.host,...sample.gateway}),{mode:0o600});fs.renameSync(passiveFile+'.tmp',passiveFile);}await this.controlSession?.observeRecovery?.(sample.venus);const plan=await this.onSample(sample);recordPowerEvidence('plan',plan,sample);try{reconcileStopWarning(plan,sample.venus);}catch(error){this.log.warn('[Marstek] Could not save recovered control status: %s',error.message);}if(sample.gateway?.unavailable&&!plan?.venusW&&(this.controlSession?.command||this.controlSession?.activeAttempt))await this.shadow.requestStop('gateway-unavailable');if(this.controlSession){const observation={...sample,tokenValid:()=>{const c=this.contextProvider(Date.now());return this.isPlanValid(plan)&&!(plan.venusW>0&&c.iogEnabled&&(c.wallboxHold||c.free||c.iogActive||(plan.controlKind==='eco'&&c.iogEvPending)||!require('./priority-policy').iogCurrent(c,Date.now())));}};if(this.controlDispatch)void this.controlDispatch.submit(plan,observation);else await controlOutcome(await this.controlSession.apply(plan,observation),plan,observation);}return plan;}:null,
            readGateway: async continuity => {if(!this.gatewayFeed)return this.gatewayReader(this.gatewayOptions,{continuity});try{return this.gatewayFeed.snapshot(this.venusTransport==='local-api'?{aioEvidence:this.contextProvider(Date.now()).aioEvidence,allowAioSiteFallback:true}:undefined);}catch(error){return {unavailable:true,identityFault:Boolean(error.identityFault),error:error.message};}},
            readVenus: async ({remainingMs}={}) => {
              await monitor.pollOnce(Number.isFinite(remainingMs)?{expiresAtMs:Date.now()+remainingMs}:undefined); const state = monitor.state();
              if (!state.sample || state.stale || state.failures){const error=new Error(this.venusTransport==='local-api'?'Fresh Venus API sample unavailable: '+state.lastError:'Fresh Venus sample unavailable');error.code=state.failureCode;throw error;}
              const m = state.sample.model;
              if(m.modeAttempts===2)try{continuity.record({at:Date.now(),source:'venus',phase:'mode-read-recovered',observedAtMs:m.observedAtMs});}catch{}
              let certificate=null;const checkClient=this.venusTransport==='local-api'?null:new (require('./command-client').CommandClient)(device);try{certificate=await this.commissioning.qualification(checkClient,m);}catch(error){if(this.controlSession){this.controlSession.qualified=false;this.controlSession.generation++;}throw error;}finally{checkClient?.close();}
              const loopback=this.fixtureQualified(device);
              this.commissioned=Boolean(certificate);
              const lastQualification=this.commissioning.lastQualification?.reason;
              if(certificate){
                if(this.venusTransport==='local-api')monitor.client.releaseWrites?.();
                if(!this.commissioning.ready){
                  this.commissioning.ready=true;
                  const old=require('./commissioning').load(this.commissioning.paths.status);
                  if(old?.identityIssue||old?.detail==='Battery, firmware or settings changed. Run the connection and battery checks again.')
                    this.commissioning.status('Ready','Venus connection verified. GivHome can use your selected controls.',{ready:true});
                }
              }else if(lastQualification!=='identity-stale'&&require('./commissioning').load(this.commissioning.paths.certificate)){
                this.commissioning.ready=false;
                if(this.venusTransport==='local-api')this.commissioning.reportIdentityIssue(lastQualification);
                else this.commissioning.status('Check needed','Battery, firmware or settings changed. Run the connection and battery checks again.');
              }
              if(this.controlSession){
                if(!certificate&&!loopback){
                  if(this.controlSession.qualified)this.controlSession.generation++;
                  this.controlSession.qualified=false;
                }else this.controlSession.qualified=true;
              }
              const sign = certificate?.acDischargeSign || this.config.marstekAcDischargeSign;
              const efficiency=require('./temperature-evidence').forPower(m, this.venusTransport,
                state.sample.raw, monitor.client?.session?.batteryTemperature, Boolean(certificate||loopback));
              return { efficiency, observedAtMs: m.observedAtMs, socPercent: m.socPercent,
                acDischargeW: sign === 'negative' ? -m.acSignedW : m.acSignedW,
                identityQualified:Boolean(certificate||loopback),identityQualificationReason:this.commissioning.lastQualification?.reason,acDirectionQualified: sign === 'positive' || sign === 'negative',...(this.venusTransport==='local-api'?{deviceMode:m.deviceMode}: {}) };
            } });
          
          if (this.venusTransport === 'local-api' && this.controlSession?.status === 'restart-reconciliation') {
            this.shadow.requireMeasuredStop(Date.now());
          }
          this.shadow.on('observation',sample=>this.onObservation(sample));
          this.shadow.on('continuity',event=>{try{continuity.record(event);}catch(error){this.log.warn('[Marstek] Continuity receipt unavailable: %s',error.message);}if(['stop-requested','stop-action-result','stop-action-unresolved','stop-measured','recovery-ready','stop-retry','stop-retries-exhausted'].includes(event.phase))this.log.info('[Marstek] %s: recovery %s; reason=%s; evidence=%s.',device.name,event.phase,event.reason||'fresh-observations',JSON.stringify(event));});
          this.shadow.on('decision', record => {
            this.shadowStatus = record;
            const { reason, observedVenusW: watts, observedVenusMode: mode } = record.request;
            if (this.venusTransport === 'local-api' && reason === 'continuity-awaiting-stop' && Math.abs(watts) > 30 &&
                this.controlSession?.qualified && !this.commissioning.busy && !this.contextProvider(Date.now()).automationHold) {
              const label = watts > 0 ? 'discharging' : 'charging';
              const detail = `Venus still ${label} at ${Math.abs(Math.round(watts))} W (${mode || 'mode unknown'}). Stop unconfirmed.`;
              const at = Date.now();
              if (at - (this.lastUnconfirmedStopNoticeAt ?? -Infinity) >= 60000) {
                this.lastUnconfirmedStopNoticeAt = at;
                this.commissioning.status('Check needed', detail, { runtimeFault: 'stop-unconfirmed', ready: false });
              }
            }
            if (reason !== 'continuity-awaiting-stop' && !this.shadow?.pendingMeasuredStop) this.lastUnconfirmedStopNoticeAt = null;

            const signature = `${record.request.reason}:${record.request.source || ''}:${record.request.targetSoc ?? ''}`;
            if (signature !== this.shadowSignature||Date.now()-(this.shadowLogAt??0)>=60000) { this.shadowSignature = signature;this.shadowLogAt=Date.now();this.log.info('[Marstek] %s: plan %s W (%s); commanded=%s W; measured=%s W; Venus age=%s ms; meter age=%s ms; detail=%s.',device.name,record.request.powerW,record.request.reason,this.controlSession?.command??0,record.request.observedVenusW??'unknown',Number.isFinite(record.request.venusObservedAtMs)?Date.now()-record.request.venusObservedAtMs:'unknown',Number.isFinite(record.request.meterObservedAtMs)?Date.now()-record.request.meterObservedAtMs:'unknown',record.request.error||'none'); }
          });
          if(this.venusTransport!=='local-api'||this.fixtureQualified(device)||this.apiCertificateMatches())this.shadow.start();else monitor.start();
          this.commissioning.start();
        } catch(error) { this.log.error('[Marstek Shadow] Not started: %s', error.message); monitor.start(); }
      } else monitor.start();
    }
    const removed = [...this.cached.values()].filter(accessory => !expected.has(accessory.UUID));
    if (removed.length) {
      this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, removed);
      for (const accessory of removed) this.cached.delete(accessory.UUID);
    }
    if (devices.length) {
      this.log.info('[Marstek] %s Venus E 3.0 monitor(s) started; local reads only; hardware qualification pending.', devices.length);
      // Staleness advances even when a device hangs mid-poll.
      this.timer = setInterval(() => { for (const entry of this.entries.values()) this.publish(entry, entry.monitor.state()); }, 1000);
      this.timer.unref?.();
    }
  }
  bind(entry) {
    if(this.venusTransport==='local-api')return require('./local-api-homekit').bind(this,entry);
    const { api } = this; const { Service: S, Characteristic: C } = api.hap;
    const Perms = api.hap.Perms || C.Perms;
    const Formats = api.hap.Formats || C.Formats;
    const { accessory: a, device: d, monitor } = entry;
    a.getService(S.AccessoryInformation).setCharacteristic(C.Manufacturer, 'Marstek')
      .setCharacteristic(C.Model, 'Venus E 3.0 (unqualified MVP)')
      .setCharacteristic(C.SerialNumber, `configured-${d.id}`);
    const service = (Type, name, subtype) => a.getServiceById(Type, subtype) || a.addService(Type, name, subtype);
    const level = service(S.Lightbulb, `${d.name} Battery`, 'battery-level'); level.setPrimaryService(true);
    const battery = service(S.Battery || S.BatteryService, `${d.name} Battery Status`, 'battery-status');
    const temperature = service(S.TemperatureSensor, `${d.name} Temperature`, 'temperature');
    const charging = service(S.MotionSensor, `${d.name} Charging`, 'charging');
    const discharging = service(S.MotionSensor, `${d.name} Discharging`, 'discharging');
    const read = getter => {
      const state = monitor.state();
      if (state.stale) throw new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      return getter(state.sample.model);
    };
    const bind = (service, characteristic, getter) => {
      const value = service.getCharacteristic(characteristic);
      value.setProps({ perms: [Perms.PAIRED_READ, Perms.NOTIFY] });
      value.onGet(() => read(getter));
      return value;
    };
    entry.values = [
      [bind(level, C.On, () => true), () => true],
      [bind(level, C.Brightness, m => Math.round(m.socPercent)), m => Math.round(m.socPercent)],
      [bind(battery, C.BatteryLevel, m => Math.round(m.socPercent)), m => Math.round(m.socPercent)],
      [bind(battery, C.ChargingState, m => m.charging ? C.ChargingState.CHARGING : C.ChargingState.NOT_CHARGING), m => m.charging ? C.ChargingState.CHARGING : C.ChargingState.NOT_CHARGING],
      [bind(battery, C.StatusLowBattery, m => m.socPercent <= 20 ? 1 : 0), m => m.socPercent <= 20 ? 1 : 0],
      [bind(temperature, C.CurrentTemperature, m => m.temperatureC).setProps({ minValue: -40, maxValue: 100 }), m => m.temperatureC],
      [bind(charging, C.MotionDetected, m => m.charging), m => m.charging],
      [bind(discharging, C.MotionDetected, m => m.discharging), m => m.discharging]
    ];
    entry.faults = [temperature, charging, discharging].map(s => s.getCharacteristic(C.StatusFault));
    // Read-only numeric measurements visible in apps supporting custom characteristics.
    const extras = [
      ['Charge Power', 'D7AF3201-75F8-4E32-A720-EE89ED1B7101', 'chargePowerW', Formats.UINT16, 0, 10000, 'W'],
      ['Discharge Power', 'D7AF3202-75F8-4E32-A720-EE89ED1B7101', 'dischargePowerW', Formats.UINT16, 0, 10000, 'W'],
      ['AC Voltage', 'D7AF3203-75F8-4E32-A720-EE89ED1B7101', 'acVoltageV', Formats.FLOAT, 0, 300, 'V']
    ];
    let telemetry = a.services.find(service => service.UUID.toUpperCase() === 'D7AF3200-75F8-4E32-A720-EE89ED1B7101' && service.subtype === 'telemetry');
    if (!telemetry) telemetry = a.addService(new api.hap.Service(`${d.name} Measurements`, 'D7AF3200-75F8-4E32-A720-EE89ED1B7101', 'telemetry'));
    for (const [name, uuid, key, format, minValue, maxValue, unit] of extras) {
      let characteristic = telemetry.characteristics.find(c => c.UUID === uuid);
      if (!characteristic) {
        characteristic = new C(name, uuid, { format, minValue, maxValue, minStep: 0.1, unit, perms: [Perms.PAIRED_READ, Perms.NOTIFY] });
        telemetry.addCharacteristic(characteristic);
      }
      characteristic.onGet(() => read(m => m[key]));
      entry.values.push([characteristic, m => m[key]]);
    }
  }
  faultAccessory(accessory) {
    const { Characteristic: C, HapStatusError, HAPStatus } = this.api.hap;
    for (const service of accessory.services) for (const characteristic of service.characteristics) {
      if ([C.On.UUID, C.Brightness.UUID, C.BatteryLevel.UUID, C.CurrentTemperature.UUID, C.MotionDetected.UUID, C.ChargingState.UUID, C.StatusLowBattery.UUID].includes(characteristic.UUID) || characteristic.UUID.startsWith('D7AF320')) {
        characteristic.onGet(() => { throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE); });
        characteristic.updateValue(new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE));
      }
      if (characteristic.UUID === C.StatusFault.UUID) characteristic.updateValue(1);
    }
  }
  publish(entry, state) {
    if(this.venusTransport==='local-api')return require('./local-api-homekit').publish(this,entry,state);
    const { HapStatusError, HAPStatus, Characteristic: C } = this.api.hap;
    for (const [characteristic, getter] of entry.values) characteristic.updateValue(state.stale
      ? new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE) : getter(state.sample.model));
    for (const fault of entry.faults) fault.updateValue(state.stale ? 1 : 0);
    if (state.sample) {
      const fw = state.sample.model.firmware;
      entry.accessory.getService(this.api.hap.Service.AccessoryInformation).updateCharacteristic(C.FirmwareRevision, `${fw.ems}.${fw.vms}.${fw.bms}`);
    }
  }
  apiCertificateMatches(){const p=require('./local-api-commissioning'),c=p.load(this.commissioning.paths.certificate);return Boolean(c?.transport==='local-api'&&c.signature===p.signature(this.config));}
  isControlReady(){return this.config.marstekControlEnabled===true&&!this.controlDispatch?.closed&&Boolean(this.controlSession?.qualified)&&!this.controlSession.externalHeld&&!this.controlSession.uncertain&&!this.commissioning?.busy&&!this.shadow?.manualFallback?.state.phase;}
  stop() {
    this.shadow?.stop();this.controlDispatch?.stop();clearInterval(this.timer);
    this.gatewayFeed?.stop();
    for(const entry of this.entries.values())entry.monitor.stop();
    this.started=false;this.entries.clear();
    const release=this.releaseOwnership;this.releaseOwnership=null;
    this.stopping=(async()=>{await this.commissioning?.stop();await this.controlSession?.close();release?.();})();
    return this.stopping;
  }
}
module.exports = { MarstekHomebridge, OWNER };
