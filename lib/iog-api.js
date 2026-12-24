"use strict";
const DISCOVER=`query GivHomeDevices($accountNumber: String!) { devices(accountNumber: $accountNumber) { id __typename } }`;
const OBSERVE=`query GivHomeIogEvidence($accountNumber: String!, $deviceId: String!) {
 devices(accountNumber: $accountNumber, deviceId: $deviceId) { id __typename preferences { isChargingDurationCapped } status {
 currentState isSuspended
 ... on SmartFlexVehicleStatus { activePower { value timestamp } }
 ... on SmartFlexChargePointStatus { activePower { value timestamp } }
 } }
 flexPlannedDispatches(deviceId: $deviceId) { start end type energyAddedKwh }
}`;
async function request(fetcher,token,query,variables,log){
 const started=Date.now();
 let retryable=false,retryAfterMs=0;
 const operation=query.includes('GivHomeDevices')?'GivHomeDevices':'GivHomeIogEvidence';
 try {
  const response=await fetcher('https://api.octopus.energy/v1/graphql/',{method:'POST',headers:{'Content-Type':'application/json',Authorization:token},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(15000)});
  const wait=response.headers?.get?.('retry-after')?.trim();
  if(wait) {
    const delay=/^\d+$/.test(wait)?Number(wait)*1000:Date.parse(wait)-Date.now();
    if(Number.isFinite(delay) && delay>0)retryAfterMs=delay;
  }
  const body=await response.json();
  // Never log raw errors/messages: supplier text can contain identifiers or secrets.
  log?.({operation,httpStatus:response.status,elapsedMs:Date.now()-started,dataPresent:!!body?.data,dataFields:body?.data ? Object.keys(body.data).filter(k=>/^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(k)):[],errorCount:Array.isArray(body?.errors)?body.errors.length:0,errorCodes:(body?.errors||[]).map(e=>String(e?.extensions?.errorCode||'unknown')).filter(c=>/^KT-[A-Z]{2}-[0-9]+$/.test(c))});
  retryable=query===OBSERVE && require('./iog-pending').transient(response,body);
  if(!response.ok||body?.errors?.length||!body?.data)throw Error('IOG evidence response rejected');
  return body.data;
 }catch(error){log?.({operation,elapsedMs:Date.now()-started,requestFailed:true});throw Object.assign(Error('IOG evidence request failed'),{retryable,retryAfterMs});}
}
function decode(data,id){
 if(!Array.isArray(data.devices)||!Array.isArray(data.flexPlannedDispatches))throw Error('IOG evidence arrays missing');
 const matches=data.devices.filter(d=>d.id===id);
 if(matches.length!==1)throw Error('IOG device mismatch');
 const d=matches[0],s=d.status;
 if(!['SmartFlexVehicle','SmartFlexChargePoint'].includes(d.__typename)||!s)throw Error('IOG device status missing');
 const rows=data.flexPlannedDispatches.map(r=>({startMs:Date.parse(r.start),endMs:Date.parse(r.end),type:r.type}));
 if(rows.some(r=>!Number.isFinite(r.startMs)||!Number.isFinite(r.endMs)||r.endMs<=r.startMs))throw Error('IOG dispatch invalid');
 const raw=s.activePower;
 const value=raw?.value;
 const kw=(typeof value==='number'||typeof value==='string'&&value.trim()!=='')?Number(value):NaN;
 const capMode=['ENABLED','DISABLED','NOT_APPLICABLE'].includes(d.preferences?.isChargingDurationCapped)?d.preferences.isChargingDurationCapped:'UNKNOWN';
 return {capMode,dispatches:rows,reading:{kw,measuredAtMs:Date.parse(raw?.timestamp)},status:s.currentState,suspended:s.isSuspended!==false,fieldPresence:{activePower:raw!=null,value:value!=null,timestamp:raw?.timestamp!=null},statusFields:Object.keys(s).filter(k=>/^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(k)),deviceKind:d.__typename};
}
module.exports={DISCOVER,OBSERVE,request,decode};
