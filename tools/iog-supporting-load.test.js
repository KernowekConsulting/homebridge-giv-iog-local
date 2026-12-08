'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {supportingLoad}=require('../lib/iog-supporting-load');
const {evaluate}=require('../lib/iog-qualification');
const at=Date.parse('2026-12-08T14:08:00Z');
function input(ac=-2500){return {nowMs:at,aio:{observedAtMs:at,householdLoadW:9500},includesEv:true,devices:[{id:'v'}],entries:new Map([['v',{monitor:{state:()=>({stale:false,sample:{model:{observedAtMs:at,acSignedW:ac,binding:{model:'Venus'}}}})}}]]),localApi:true};}
function qualify(ct,kw=6.5){return evaluate({nowMs:at,enabled:true,ct,reading:{kw,measuredAtMs:at},dispatches:[{type:'SMART',startMs:at-60000,endMs:at+60000}]});}
test('AIO and Venus charging qualify after subtracting AC input',()=>{const ct=supportingLoad(input());assert.equal(ct.loadW,7000);assert.equal(ct.venusChargeW,2500);assert.equal(qualify(ct).active,true);});
test('battery charging cannot corroborate insufficient household load',()=>{const i=input();i.aio.householdLoadW=7000;assert.equal(qualify(supportingLoad(i)).active,false);});
test('Venus discharge is not added to Home/Load',()=>assert.equal(supportingLoad(input(2500)).loadW,9500));
test('missing stale future or invalid Venus readings cannot qualify',()=>{for(const delta of [-6001,1]){const i=input();i.nowMs=at-delta;assert.equal(qualify(supportingLoad(i)).active,false);}const i=input();i.entries.clear();assert.equal(qualify(supportingLoad(i)).active,false);});
test('all configured Venus inputs are removed, disabled batteries ignored',()=>{const i=input();i.devices.push({id:'v2'},{id:'off',enabled:false});i.entries.set('v2',i.entries.get('v'));assert.equal(supportingLoad(i).loadW,4500);});
test('AIO-only installation needs no battery exclusion declaration',()=>{const i=input();i.devices=[];assert.equal(qualify(supportingLoad(i)).active,true);});
test('unverified Modbus AC direction refuses qualification',()=>{const i=input();i.localApi=false;assert.equal(qualify(supportingLoad(i)).active,false);i.acDischargeSign='positive';assert.equal(supportingLoad(i).loadW,7000);});
test('site load alone never establishes charging',()=>{const ct=supportingLoad(input());assert.equal(qualify(ct,0).active,false);assert.equal(qualify({...ct,includesEv:false}).active,false);});
