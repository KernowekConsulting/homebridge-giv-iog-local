'use strict';
const FIELDS=new Set(['devices','flexPlannedDispatches','status','currentState','isSuspended','activePower','value','timestamp','id','__typename','start','end','type','energyAddedKwh']);
const own=(o,k)=>o!=null&&typeof o==='object'&&Object.prototype.hasOwnProperty.call(o,k);
function shape(o,k){if(!own(o,k))return 'missing';const v=o[k];return v===null?'null':Array.isArray(v)?'array':typeof v;}
function path(p){return Array.isArray(p)?p.slice(0,12).map(x=>Number.isInteger(x)&&x>=0?'[]':FIELDS.has(x)?x:'[redacted]'):[];}
function errors(body){return (Array.isArray(body?.errors)?body.errors:[]).slice(0,8).map(e=>({code:/^KT-[A-Z]{2}-[0-9]{1,10}$/.test(e?.extensions?.errorCode)?e.extensions.errorCode:'unknown',path:path(e?.path)}));}
function data(body,deviceId){const d=body?.data;const devices=Array.isArray(d?.devices)?d.devices:null;const dispatches=Array.isArray(d?.flexPlannedDispatches)?d.flexPlannedDispatches:null;return {devices:shape(d,'devices'),dispatches:shape(d,'flexPlannedDispatches'),deviceCount:devices?Math.min(devices.length,10000):null,dispatchCount:dispatches?Math.min(dispatches.length,10000):null,devicesSample:(devices||[]).slice(0,3).map(v=>({selected:deviceId==null?null:v?.id===deviceId,status:shape(v,'status'),currentState:shape(v?.status,'currentState'),isSuspended:shape(v?.status,'isSuspended'),activePower:shape(v?.status,'activePower'),powerValue:shape(v?.status?.activePower,'value'),powerTimestamp:shape(v?.status?.activePower,'timestamp')}))};}
module.exports={errors,data};
