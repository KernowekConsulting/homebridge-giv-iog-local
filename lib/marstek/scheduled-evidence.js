'use strict';
const {iogCurrent,scheduledWindow}=require('./priority-policy');
function ecoMeterNeeded(context,nowMs) {
 return context.ecoEnabled===true&&!context.exportActive&&!context.iogActive&&
  !context.emergencyStop&&!context.automationHold&&!context.externalOwner&&
  !(context.overnightEnabled&&context.nightActive)&&
  (!context.iogEnabled||iogCurrent(context,nowMs));
}

// Refresh existing inverter telemetry before its 30s safety bound expires.
// No independent client, altered freshness limit or extra command path.
function needsPoll({config,context,nowMs,evidence,lastAttemptAtMs,singleAio,aioReserve,ecoFallback=false}) {
 if(config.marstekIntegrationEnabled!==true||config.marstekControlEnabled!==true||!singleAio)return false;
 const window=scheduledWindow(context,nowMs);
 if(context.emergencyStop||context.automationHold||context.externalOwner)return false;
 const scheduled=window?.valid&&window.charge&&!window.suppressed&&Number.isFinite(window.end)&&window.end>nowMs;
 const reserveEco=context.ecoEnabled===true&&!context.exportActive&&!context.iogActive&&
  !(context.overnightEnabled&&context.nightActive)&&evidence?.identityVerified===true&&
  Number.isFinite(aioReserve)&&Number.isFinite(evidence.socPercent)&&evidence.socPercent>=0&&evidence.socPercent<=aioReserve;
 // Refresh the verified direct inverter meter before its existing lease
 // expires when Eco has lost the Gateway. Keep the normal cadence otherwise.
 const missingGatewayEco=ecoFallback&&ecoMeterNeeded(context,nowMs);
 if(!scheduled&&!reserveEco&&!missingGatewayEco)return false;
 if(Number.isFinite(lastAttemptAtMs)&&nowMs-lastAttemptAtMs<10000)return false;
 return !Number.isFinite(evidence?.observedAtMs)||evidence.observedAtMs>nowMs||nowMs-evidence.observedAtMs>=10000;
}
function ecoMeterLease(valid) {
 return {priority:30,valid};
}

module.exports={needsPoll,ecoMeterNeeded,ecoMeterLease};
