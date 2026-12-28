'use strict';
// Match only past, same-device readings. Never interpret missing data as 0°C.
function forPower(model,transport,raw,prior,verified){
  const missing={batteryC:null,source:'unavailable',observedAtMs:null,ageMs:null};
  const at=model.observedAtMs;
  if(!verified||!Number.isSafeInteger(at)||at<=0)return missing;
  const api=transport==='local-api';
  let batteryC=api?raw?.bat_temp:model.temperatureC;
  let observedAtMs=at,source=api?'ES.GetMode':'Modbus';
  if(api&&batteryC===undefined&&prior?.mac&&prior.mac===String(model.binding?.mac||'').replace(/[:-]/g,'').toLowerCase()){
    ({batteryC,observedAtMs,source}=prior);
  }
  if(!Number.isFinite(batteryC)||batteryC< -40||batteryC>85||
     !Number.isSafeInteger(observedAtMs)||observedAtMs<=0||observedAtMs>at||
     at-observedAtMs>=300000)return missing;
  return {batteryC,source,observedAtMs,ageMs:at-observedAtMs};
}
module.exports={forPower};
