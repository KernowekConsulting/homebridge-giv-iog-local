"use strict";
const DISCOVER=`query GivHomeDevices($accountNumber: String!) { devices(accountNumber: $accountNumber) { id __typename } }`;
const OBSERVE=`query GivHomeIogEvidence($accountNumber: String!, $deviceId: String!) {
 devices(accountNumber: $accountNumber, deviceId: $deviceId) { id __typename status {
 currentState isSuspended
 ... on SmartFlexVehicleStatus { activePower { value timestamp } }
 ... on SmartFlexChargePointStatus { activePower { value timestamp } }
 } }
 flexPlannedDispatches(deviceId: $deviceId) { start end type energyAddedKwh }
}`;
let requestSequence=0;
async function request(fetcher,token,query,variables,log){
 const started=Date.now(),sequence=requestSequence=(requestSequence+1)%1000000000;
 let failureKind="transport",httpStatus=null;
 const operation=query.includes('GivHomeDevices')?'GivHomeDevices':'GivHomeIogEvidence';
 try {
  const response=await fetcher('https://api.octopus.energy/v1/graphql/',{method:'POST',headers:{'Content-Type':'application/json',Authorization:token},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(15000)});
  httpStatus=response.status;
  failureKind='response-json';
  const body=await response.json();
  const malformedErrors=Boolean(body?.errors)&&!Array.isArray(body.errors);
  failureKind=!response.ok?'http':malformedErrors?'invalid-errors':body?.errors?.length?'graphql':!body?.data?'missing-data':null;
  const diagnostics=require('./iog-diagnostics');
  // Record structure and whitelisted error paths, never supplier messages or values.
  log?.({operation,requestSequence:sequence,startedAtMs:started,httpStatus,elapsedMs:Date.now()-started,outcome:failureKind?'rejected':'accepted',failureKind,dataPresent:!!body?.data,dataFields:['devices','flexPlannedDispatches'].filter(k=>body?.data&&Object.prototype.hasOwnProperty.call(body.data,k)),fieldState:diagnostics.data(body,variables?.deviceId),errorCount:Array.isArray(body?.errors)?body.errors.length:0,errorCodes:diagnostics.errors(body).map(e=>e.code).filter(c=>c!=='unknown'),errorDetails:diagnostics.errors(body)});
  if(failureKind)throw Error('IOG evidence response rejected');
  return body.data;
 }catch(error){log?.({operation,requestSequence:sequence,startedAtMs:started,httpStatus,elapsedMs:Date.now()-started,requestFailed:true,failureKind:failureKind||'diagnostic',errorClass:['AbortError','TimeoutError','SyntaxError','TypeError','Error'].includes(error?.name)?error.name:'unknown'});throw Error('IOG evidence request failed');}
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
 return {dispatches:rows,reading:{kw,measuredAtMs:Date.parse(raw?.timestamp)},status:s.currentState,suspended:s.isSuspended!==false,fieldPresence:{activePower:raw!=null,value:value!=null,timestamp:raw?.timestamp!=null},statusFields:Object.keys(s).filter(k=>/^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(k)),deviceKind:d.__typename};
}
module.exports={DISCOVER,OBSERVE,request,decode};
