'use strict';
const fs=require('node:fs'),path=require('node:path');
const {SiteCoordinator,TargetState}=require('./site-coordinator');
const {publish,SocContinuity}=require('./homekit-continuity');
const OWNER='givhome-site-shadow-v1';
const EXPORT_RECOVERY_ALLOWANCE_MS=30000;
class SiteHomebridge {
 constructor(log,api,config,{now=Date.now,onInvalidate=()=>{},canControl=()=>true,canRecover=()=>true,onRefresh=()=>{},aioEvidenceProvider=()=>null,exportConfirmed=()=>true}={}){Object.assign(this,{log,api,config,now,onInvalidate,canControl,canRecover,onRefresh,aioEvidenceProvider,exportConfirmed});this.cached=new Map();this.latest=null;this.socDisplay=new SocContinuity();this.aioSocDisplay=new SocContinuity();this.pending=null;this.sampleAgeMs=config.marstekTimedApi===true?30000:6000;}
 owns(a){return a.context?.siteOwner===OWNER;}
 configureAccessory(a){this.cached.set(a.UUID,a);}
 start(){
  if(!this.config.marstekSitePreviewEnabled){if(this.cached.size){this.api.unregisterPlatformAccessories?.('homebridge-giv-iog-local','GivHomeModbus',[...this.cached.values()]);this.cached.clear();}this.tiles={};return;}
  const directory=path.join(this.api.user.storagePath(),'givhome-site-preview');fs.mkdirSync(directory,{recursive:true});
  const siteSettings=require('./site-settings');
  this.authority=new (require('./action-authority').ActionAuthority)(path.join(directory,'authority.json'),siteSettings.identity(this.config),{legacyIdentityMatch:siteSettings.legacyIdentityMatches});
  this.guard=new (require('./proposal-guard').ProposalGuard)();
  this.state=new TargetState(path.join(directory,'targets.json'));
  if(['continuity-wait','restart-recovery'].includes(this.authority.state.hold))this.authority.hold('telemetry-stale');
  this.planFile=path.join(directory,'latest-plan.json');
  if(this.config.marstekIntegrationEnabled===true)this.operationEvidence=new (require('./operation-evidence').OperationEvidence)(directory,this.log);
  this.planner=new SiteCoordinator(siteSettings.settings(this.config));
  this.tiles={};const {Service:S,Characteristic:C,Perms}=this.api.hap;
  if(this.config.marstekReuseBatteryLevel){const id=this.api.hap.uuid.generate(OWNER+':soc'),old=this.cached.get(id);if(old){this.api.unregisterPlatformAccessories?.('homebridge-giv-iog-local','GivHomeModbus',[old]);this.cached.delete(id);}}
  const modes=this.config.marstekReuseBatteryLevel?['charge','export']:['soc','charge','export'];if(this.config.marstekIntegrationEnabled===true)modes.unshift('aioSoc');
  for(const mode of modes){
   const display=mode==='soc'||mode==='aioSoc',label=mode==='aioSoc'?'AIO SOC':mode==='soc'?'Combined SOC':mode==='charge'?'Charge To':'Export To';
   const uuid=this.api.hap.uuid.generate(OWNER+':'+mode),a=this.cached.get(uuid)||new this.api.platformAccessory(label,uuid);
   a.context.siteOwner=OWNER;
   const s=a.getService(S.Lightbulb)||a.addService(S.Lightbulb,a.displayName);
   if(a.context.siteNameRevision!==2){a.displayName=label;s.setCharacteristic(C.Name,label);a.getService(S.AccessoryInformation).setCharacteristic(C.Name,label);a.context.siteNameRevision=2;}
   for(const legacy of s.characteristics.filter(c=>c.UUID===C.ConfiguredName.UUID))s.removeCharacteristic(legacy);
   const on=s.getCharacteristic(C.On),level=s.getCharacteristic(C.Brightness);
   const fault=()=>{throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);};
   level.onGet(()=>{if(display){const v=mode==='aioSoc'?this.aioSocDisplay.value(this.now()):this.socLevel();if(v===null)return fault();return v;}return this.state.targets[mode];});
   on.onGet(()=>{if(display){if((mode==='aioSoc'?this.aioSocDisplay.value(this.now()):this.socLevel())===null)return fault();return true;}return this.tileActive(mode);});
   if(display){for(const c of [on,level]){c.setProps({perms:mode==='aioSoc'?[Perms.PAIRED_READ,Perms.PAIRED_WRITE,Perms.NOTIFY]:[Perms.PAIRED_READ,Perms.NOTIFY]});if(mode==='aioSoc')c.onSet(async()=>{});}}
   else {level.onSet(value=>{const target=Math.round(value);if(target===this.state.targets[mode])return;if(this.lastCompletion?.mode===mode)this.lastCompletion=null;const active=this.state.intent?.mode===mode&&!this.state.intent.tileKind;const fresh=this.latest&&this.now()-this.latest.at<=this.sampleAgeMs&&this.latest.result.combinedSoc!==null;if(active){this.onInvalidate();this.pending=null;this.authority.hold('target-edited');}this.state.set(mode,target,{preserveIntent:!active});if(active&&(fresh||this.socLevel()!==null)&&this.canControl()){this.token=this.authority.begin(mode,this.now());this.state.start(mode,this.now());if(!fresh)this.pauseIntent('target-edited-awaiting-readings');}this.refresh();});on.onSet(value=>{if(value){if(this.state.intent?.tileKind||!this.canControl())return fault();if(this.tileActive(mode))return;const fresh=this.latest&&this.now()-this.latest.at<=this.sampleAgeMs&&this.latest.result.combinedSoc!==null;if(!fresh&&this.socLevel()===null)return fault();this.pending=null;this.lastCompletion=null;this.token=this.authority.begin(mode,this.now());this.state.start(mode,this.now());if(!fresh)this.pauseIntent('await-fresh-readings');}else if(this.state.intent?.mode===mode&&!this.state.intent.tileKind){this.recordExportRecovery('ended','manual-cancel',this.now());this.onInvalidate();this.authority.hold('manual-cancel');this.state.cancel();this.pending=null;}this.refresh();});}
   if(!this.cached.has(uuid))this.api.registerPlatformAccessories('homebridge-giv-iog-local','GivHomeModbus',[a]);this.cached.set(uuid,a);this.tiles[mode]={on,level};
  }
  this.timer=setInterval(()=>{this.expireTimed(this.now());if(this.latest&&this.now()-this.latest.at>this.sampleAgeMs){this.latest=null;if(this.state.intent)this.pauseIntent('telemetry-stale');else if(this.authority.state.active){this.onInvalidate();this.authority.hold('telemetry-stale');}}this.expirePending(this.now());this.refresh();},1000);this.timer.unref?.();this.refresh();
 }
 startTimed(tile, {target, aioFloor, aioLimitW}){
  const now=this.now();
  if(this.state.intent||this.authority.state.hold||!this.canControl()||!this.canRecover())throw Error('Site control is held or busy');
  if(!this.latest||now-this.latest.at>this.sampleAgeMs||!Number.isFinite(this.latest.result.combinedSoc))throw Error('Fresh site readings required');
  this.pending=null;
  this.lastCompletion=null;
  this.resetContinuity();
  this.token=this.authority.begin(tile.family,now);
  try{this.state.startTimed(tile,now,{target,aioFloor,aioLimitW});}
  catch(error){this.authority.finish();throw error;}
  this.refresh();
 }
 endTimed(reason){
  this.authority.hold(reason);
  this.onInvalidate();
  this.state.cancel();
  this.pending=null;
  this.resetContinuity();
  this.refresh();
 }
 expireTimed(now){
  if(this.state.intent?.tileKind&&now>=this.state.intent.deadlineMs)this.endTimed('intent-expired');
 }
 timedTileActive(kind){
  const intent=this.state?.intent;
  return Boolean(intent?.tileKind===kind&&intent.deadlineMs>this.now()&&!this.pending&&!this.authority.state.hold&&
   (intent.mode!=='export'||this.exportConfirmed(intent)));
 }
 observeAio({gateway,nowMs,context={}}){if(!this.aioSocDisplay)return;if(gateway?.identityFault){this.aioSocDisplay.clear();return;}const a=require('./priority-policy').batteryEvidence({gateway,context,nowMs});if(a)this.aioSocDisplay.remember(a.socPercent,a.observedAtMs,nowMs);}
 socLevel(now=this.now()){return this.socDisplay.value(now);}
 pauseIntent(reason,sample){
  if(!this.state.intent||this.pending)return;
  if(this.authority.state.hold){this.onInvalidate();this.state.cancel();return;}
  this.onInvalidate({preserveNative:true});this.authority.hold('continuity-wait');this.resetContinuity();
  if(this.latest)this.latest={...this.latest,result:{...this.latest.result,aioW:0,venusW:0,reachable:false,complete:false,leaseUntilMs:this.now(),reason:'continuity-wait'}};
  this.pending={reason,until:Math.min(this.state.intent.deadlineMs,this.now()+(this.config?.marstekTimedApi===true?120000:30000)),lastPair:null,count:0,start:null};
  this.recordExportRecovery('paused',reason,this.now(),sample);
 }
 recordExportRecovery(event,cause,now,sample){
  const intent=this.state.intent,pending=this.pending;
  if(this.config?.marstekIntegrationEnabled!==true||intent?.mode!=='export'||!pending)return;
  const age=at=>Number.isFinite(at)?now-at:null;
  const g=sample?.gateway,v=sample?.venus;
  const evidence={atMs:now,event,cause,generation:this.token?.generation??null,targetSoc:intent.target,
   actionDeadlineMs:intent.deadlineMs,recoveryDeadlineMs:pending.until,originalRecoveryDeadlineMs:pending.originalUntil??pending.until,pairs:pending.count,
   lastPairAtMs:pending.lastAt??null,hold:this.authority.state.hold,
   ...(sample?{meterSource:g?.siteMeterSource??null,meterAgeMs:age(g?.meterObservedAtMs??g?.observedAtMs),
    gatewayUnavailable:g?.unavailable===true,venusAgeMs:age(v?.observedAtMs),venusUnavailable:!Number.isFinite(v?.observedAtMs)||v?.unavailable===true}:{})};
  try{this.log.info?.('[Marstek] Export recovery %s',JSON.stringify(evidence));}catch{}
 }
 expirePending(now){if(!this.pending)return;if(!this.state.intent){this.pending=null;return;}if(now>=this.pending.until){this.recordExportRecovery('ended',now>=this.state.intent.deadlineMs?'action-deadline':'recovery-deadline',now);this.onInvalidate();this.state.cancel();if(['continuity-wait','restart-recovery'].includes(this.authority.state.hold))this.authority.hold('telemetry-stale');this.pending=null;}}
 recoverPending(sample){
  if(!this.pending)return;this.expirePending(sample.nowMs);if(!this.pending)return;
  if(this.authority.state.hold!=='continuity-wait'){this.recordExportRecovery('ended','authority-changed',sample.nowMs,sample);this.state.cancel();this.pending=null;return;}
  const {gateway:g,venus:v,nowMs,context:c={}}=sample;
  const probe=this.planner.step({...sample,intent:null,context:{...c,ecoEnabled:false,nightActive:false,iogActive:false,exportActive:false}});
  const p=this.pending,safe=(probe.combinedSoc!==null||probe.evidenceKind==='aio-offline-eco')&&this.canControl()&&this.canRecover()&&!c.emergencyStop&&!c.automationHold&&!c.externalOwner&&(!c.iogEnabled||require('./priority-policy').iogCurrent(c,nowMs))&&!(this.state.intent?.mode==='export'&&c.iogEnabled&&c.iogActive);
  if(!safe){if(p.count)this.recordExportRecovery('progress-reset',probe.combinedSoc===null&&probe.evidenceKind!=='aio-offline-eco'?probe.reason:'recovery-gate-blocked',nowMs,sample);p.lastPair=null;p.count=0;p.start=null;return;}
  const pair=[require('./observation-clock').meterProgressAt(g,c,nowMs),v?.observedAtMs];
  if(!pair.every(Number.isFinite)||p.lastPair&&pair.some((t,i)=>t<p.lastPair[i])){if(p.count)this.recordExportRecovery('progress-reset','invalid-or-regressed-timestamp',nowMs,sample);p.lastPair=null;p.count=0;p.start=null;return;}
  const advancingPair=!p.lastPair||pair.every((t,i)=>t>p.lastPair[i]);
  if(advancingPair&&probe.combinedSoc!==null&&this.config?.marstekIntegrationEnabled===true&&this.config.marstekTimedApi===true&&this.state.intent?.mode==='export'&&!p.originalUntil&&nowMs>=p.until-EXPORT_RECOVERY_ALLOWANCE_MS){
   const extendedUntil=Math.min(p.until+EXPORT_RECOVERY_ALLOWANCE_MS,this.state.intent.deadlineMs);
   if(extendedUntil>p.until){
    p.originalUntil=p.until;
    p.until=extendedUntil;
    this.recordExportRecovery('extended','fresh-pair-near-deadline',nowMs,sample);
   }
  }
  if(!p.lastPair||nowMs-p.lastAt>this.sampleAgeMs){p.start=nowMs;p.count=1;p.lastPair=pair;p.lastAt=nowMs;this.recordExportRecovery('progress','first-fresh-pair',nowMs,sample);}
  else if(pair.every((t,i)=>t>p.lastPair[i])){p.count++;p.lastPair=pair;p.lastAt=nowMs;}
  if(p.count>=3&&nowMs-p.start>=6000){this.recordExportRecovery('requalified','fresh-pairs-confirmed',nowMs,sample);this.token=this.authority.begin(this.state.intent.mode,nowMs);this.pending=null;this.resetContinuity();}
 }
 observe({gateway,venus,nowMs,context={}}){
  this.observeAio({gateway,nowMs,context});
  if(!this.planner)return;
  // Freshness only: never issue a plan, renew an output lease or complete an action here.
  const result=this.planner.step({gateway,venus,nowMs,context:{...context,ecoEnabled:false,nightActive:false,iogActive:false,exportActive:false},intent:null});
  this.socDisplay.observe({at:nowMs,result},{gateway,venus,context,nowMs});
  if(result.combinedSoc===null)return;
  this.latest={at:nowMs,result:{...result,aioW:0,venusW:0,complete:false,reachable:false,leaseUntilMs:nowMs,reason:'continuity-stop-pending'}};
  this.refresh();
 }
 sample({gateway,venus,nowMs,context={}}){
  this.observeAio({gateway,nowMs,context});
  if(!this.planner)return null;
  this.expireTimed(nowMs);
  if(gateway?.identityFault||venus?.identityQualified===false){this.recordExportRecovery('ended',gateway?.identityFault?'gateway-identity-fault':venus.identityQualificationReason??'venus-identity-unqualified',nowMs,{gateway,venus});this.socDisplay.clear();this.pending=null;this.onInvalidate();this.state.cancel();this.authority.hold(venus?.identityQualificationReason==='identity-stale'&&!gateway?.identityFault?'qualification-stale':'identity-unqualified');}
  if(context.priorityControlEnabled&&context.iogEnabled&&context.iogActive&&this.state.intent?.mode==='export'){this.recordExportRecovery('ended','iog-preempted',nowMs,{gateway,venus});this.onInvalidate();this.state.cancel();this.pending=null;this.authority.finish();this.resetContinuity();}
  this.recoverPending({gateway,venus,nowMs,context});
  // Cancelled actions stay cancelled. Only normal operation may recover.
  const recoverable=new Set([...(this.config?.marstekTimedApi===true?['operator-hold','stop-unconfirmed','aio-stop-unconfirmed','aio-control-fault','qualification-stale','identity-unqualified','aio-offline']:[]),'telemetry-stale','telemetry-unavailable','target-reached','intent-expired','manual-cancel','external-owner']);
  if(recoverable.has(this.authority.state.hold)){
   const probe=this.planner.step({gateway,venus,nowMs,context,intent:null});
   // Only the previous external-owner hold may count verified idle observations.
   // No control output here. Actual charging still requires the independent scheduled evidence.
   const idleFree=this.authority.state.hold==='external-owner'&&!this.state.intent&&
     context.free?.reason==='ready'&&context.free.validUntil>nowMs&&context.localApiTimed&&
     gateway?.aioPowerSource==='IR1702'&&gateway.onlineCount===1&&!gateway.identityFault&&
     venus?.identityQualified===true&&venus.acDirectionQualified===true&&venus.deviceMode==='Passive'&&
     Math.abs(venus.acDischargeW)<=30&&[gateway.topologyObservedAtMs,gateway.meterObservedAtMs,venus.observedAtMs]
       .every(t=>Number.isFinite(t)&&t<=nowMs&&nowMs-t<6000);
   const stopRecovered=this.authority.state.hold!=='stop-unconfirmed'||venus?.deviceMode==='Passive'&&Number.isFinite(venus.acDischargeW)&&Math.abs(venus.acDischargeW)<=30;
   const identityRecovered=!['qualification-stale','identity-unqualified'].includes(this.authority.state.hold)||venus?.identityQualified===true;
   const safe=identityRecovered&&stopRecovered&&(idleFree||probe.combinedSoc!==null||probe.evidenceKind==='aio-offline-eco')&&!context.externalOwner&&!context.emergencyStop&&!context.automationHold&&this.canControl()&&this.canRecover();
   const pair=[idleFree?gateway.topologyObservedAtMs:probe.evidenceKind==='scheduled-battery'?probe.aioObservedAtMs:require('./observation-clock').meterProgressAt(gateway,context,nowMs),venus?.observedAtMs];
   if(!safe||!this.recovery||nowMs-this.recovery.lastAt>(this.config?.marstekTimedApi===true&&(gateway?.siteMeterSource==='aio'||['qualification-stale','identity-unqualified'].includes(this.authority.state.hold))?90000:this.sampleAgeMs)||pair.some((t,i)=>t<this.recovery.pair[i]))this.recovery=safe?{start:nowMs,lastAt:nowMs,count:1,pair}:null;
   else if(pair[1]>this.recovery.pair[1]&&(probe.evidenceKind==='scheduled-battery'?pair[0]>=this.recovery.pair[0]:pair[0]>this.recovery.pair[0])){this.recovery={...this.recovery,lastAt:nowMs,count:this.recovery.count+1,pair};}
   if(this.recovery?.count>=3&&nowMs-this.recovery.start>=6000){this.state.cancel();this.authority.begin('default-operation-recovered',nowMs);this.authority.finish();this.resetContinuity();this.recovery=null;}
  }else this.recovery=null;
  if(context.externalOwner||context.emergencyStop||context.automationHold){this.recordExportRecovery('ended',context.emergencyStop?'emergency-stop':context.externalOwner?'external-owner':'automation-hold',nowMs,{gateway,venus});this.lastCompletion=null;this.authority.hold(context.externalOwner?'external-owner':'operator-hold');this.state.cancel();this.pending=null;}
  const source=context.iogEnabled&&context.iogActive?'iog':context.overnightEnabled&&context.nightActive?'night':null;
  const end=source==='night'?context.nightEndAtMs:context.iogEndAtMs;
  const target=source==='night'?context.nightTargetSoc:context.iogTargetSoc;
  const key=!this.state.intent&&source?source+':'+end+':'+target:null;
  if(!this.state.intent&&key&&!this.authority.state.hold&&!this.authority.completed(key,nowMs)&&this.authority.state.active?.owner!==key)this.token=this.authority.begin(key,nowMs);
  if(!this.state.intent&&!key&&this.authority.state.active)this.authority.finish();
  const observedIntent=this.state.intent;
  let result=this.planner.step({gateway,venus,nowMs,context,intent:observedIntent});
  if(result.reason==='membership-or-readings-invalid'||gateway?.aioOfflineConfirmed===true)this.socDisplay.clear();
  if(this.state.intent&&(gateway?.aioOfflineConfirmed===true||['membership-or-readings-invalid','aio-offline','held','external-control-owner'].includes(result.reason))){this.onInvalidate();this.state.cancel();this.pending=null;this.authority.hold(gateway?.aioOfflineConfirmed===true?'aio-offline':result.reason);}
  if(this.state.intent&&['telemetry-unavailable','iog-stale'].includes(result.reason))this.pauseIntent(result.reason,{gateway,venus});
  if(this.authority.state.hold||this.state.intent&&!this.authority.allows(this.token)||key&&this.authority.completed(key,nowMs))result={...result,aioW:0,venusW:0,reason:this.pending?'continuity-wait':'authority-held',complete:false,reachable:false};
  result=this.guard.apply(result,{gateway,venus,nowMs,context,intent:this.state.intent});
  if(['eco-house-support','eco-venus-only'].includes(result.reason))this.lastCompletion=null;
  if(result.complete&&observedIntent?.tileKind){this.endTimed('target-reached');}
  else if(result.complete){this.lastCompletion={mode:this.state.intent?.mode||'charge'};if(key&&Number.isFinite(end)&&end>nowMs)this.authority.complete(key,end,nowMs);else this.authority.finish();}
  const signature=JSON.stringify([result.reason,result.aioW,result.venusW,result.complete,this.authority.state.hold]);
  if(signature!==this.savedPlanSignature||nowMs-(this.savedPlanAt??0)>=60000){fs.writeFileSync(this.planFile+'.tmp',JSON.stringify({at:nowMs,result},null,2),{mode:0o600});fs.renameSync(this.planFile+'.tmp',this.planFile);this.savedPlanSignature=signature;this.savedPlanAt=nowMs;}
  this.latest={at:nowMs,result,operation:!this.state.intent&&context.ecoEnabled&&!context.exportActive&&!context.nightActive&&!context.iogActive?'eco':null};this.socDisplay.observe(this.latest,{gateway,venus,context,nowMs});
  if(signature!==this.publicStatusSignature||nowMs-(this.publicStatusAt??0)>=5000){const status=this.state.intent?.mode==='export'&&!this.exportConfirmed(this.state.intent)&&!this.pending&&!this.authority.state.hold?{at:nowMs,title:'Starting export',detail:'Waiting for the AIO to confirm export.'}:{at:nowMs,...require('./user-status').userStatus(this.lastCompletion&&!this.state.intent?{...this.latest,result:{...result,complete:true}}:this.latest,nowMs)};const file=path.join(path.dirname(this.planFile),'status.json');fs.writeFileSync(file+'.tmp',JSON.stringify(status),{mode:0o600});fs.renameSync(file+'.tmp',file);this.publicStatusAt=nowMs;this.publicStatusSignature=signature;}
  if(this.state.intent&&result.complete){this.state.cancel();}
  if(this.state.intent&&(['held','external-control-owner','intent-expired','telemetry-unavailable','membership-or-readings-invalid','guard-time-regression'].includes(result.reason))){this.authority.hold(result.reason);this.state.cancel();this.pending=null;}
  try{this.operationEvidence?.record({gateway,venus,nowMs,context},result,observedIntent,this.authority.state.hold);}
  catch(error){this.log.warn?.('[Marstek] Battery evidence unavailable: %s',error.message);}
  this.refresh();return result;
 }

 // On represents an accepted request; physical confirmation is reported separately.
 tileActive(mode){return Boolean(!this.state.intent?.tileKind&&this.state.intent?.mode===mode&&this.state.intent.deadlineMs>this.now()&&(!this.authority.state.hold||this.pending&&this.authority.state.hold==='continuity-wait'));}
 refresh(){if(!this.tiles)return;try{const s=this.aioEvidenceProvider();if(s)this.observeAio(s);}catch{}for(const [mode,tile] of Object.entries(this.tiles)){if(mode==='soc'||mode==='aioSoc'){const v=mode==='aioSoc'?this.aioSocDisplay.value(this.now()):this.socLevel(),fault=()=>new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);publish(tile.on,v===null?fault():true);publish(tile.level,v===null?fault():v);}else{publish(tile.on,this.tileActive(mode));publish(tile.level,this.state.targets[mode]);}}this.onRefresh();}
 resetContinuity(){if(this.planner?.eco){this.planner.eco.last=null;this.planner.lastFallbackPair=null;}if(this.guard)this.guard.last=null;}
 stop(){clearInterval(this.timer);}
}
module.exports={SiteHomebridge};
