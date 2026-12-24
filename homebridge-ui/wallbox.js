'use strict';
const {account,authenticate}=require('../lib/wallbox-account');
const nacl=require('./public/tweetnacl-1.0.3.min.js');
function register(server,request){
 let busy=false,key;
 function clear(){
  if(key){clearTimeout(key.timer);key.secretKey.fill(0);key=null}
 }
 function challenge(serial){
  clear();
  const pair=nacl.box.keyPair();
  key={...pair,serial,expires:Date.now()+30000,timer:setTimeout(clear,30000)};
  key.timer.unref();
  return {state:'ready',publicKey:Array.from(pair.publicKey)};
 }
 function bytes(a,n){
  if(!Array.isArray(a)||a.length!==n||!a.every(v=>Number.isInteger(v)&&v>=0&&v<=255))throw Error();
  return Uint8Array.from(a);
 }
 function open(body,serial){
  let plain;
  try{
   if(!key||key.serial!==serial||Date.now()>=key.expires||body.box?.length>8192)throw Error();
   plain=nacl.box.open(bytes(body.box,body.box.length),bytes(body.nonce,24),bytes(body.publicKey,32),key.secretKey);
   if(!plain)throw Error();
   return JSON.parse(new TextDecoder().decode(plain));
  }finally{plain?.fill(0);clear()}
 }
 server.onRequest('/wallbox/control',async body=>{
  if(busy)return {state:'busy'};
  busy=true;
  try{
   const blocks=JSON.parse(require('node:fs').readFileSync(server.homebridgeConfigPath,'utf8')).platforms
    .filter(p=>p.platform==='GivHomeModbus');
   if(blocks.length!==1||!blocks[0].inverterSerial)return {state:'site'};
   const c=blocks[0],store=account(server.homebridgeStoragePath,c.inverterSerial);
   if(body.action==='disconnect'){clear();store.remove();return {state:'off'}}
   const connected=()=>{
    const a=require('../lib/appliance-integrated-control').buildApplianceControlConfig(c);
    return {state:'connected',enabled:Boolean(a.features.octopusSmartWindows&&a.features.homeBatteryProtectionDuringSmartSlots&&
     a.iogHomeBatteryProtectionMode==='charge'&&c.enableIogEvidenceMvp===true&&c.iogCtIncludesEv===true&&c.wallboxBatteryControl===true)};
   };
   const prior=store.current();
   if(prior?.control===true)return connected();
   if(prior)store.remove();
   if(body.action==='challenge')return challenge(c.inverterSerial);
   if(body.action!=='connect')return {state:'off'};
   const v=await authenticate(open(body,c.inverterSerial),request);
   if(!v)return {state:'selection'};
   store.save(v);
   return connected();
  }catch{return {state:'failed'}}
  finally{busy=false}
 });
}
module.exports={register};
