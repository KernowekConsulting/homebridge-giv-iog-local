'use strict';
const {account,authenticate}=require('../lib/wallbox-account');
function register(server,request){
 let busy=false;
 server.onRequest('/wallbox/control',async body=>{
  if(busy)return {state:'busy'};
  busy=true;
  try{
   const blocks=JSON.parse(require('node:fs').readFileSync(server.homebridgeConfigPath,'utf8')).platforms
    .filter(p=>p.platform==='GivHomeModbus');
   if(blocks.length!==1||!blocks[0].inverterSerial)return {state:'site'};
   const store=account(server.homebridgeStoragePath,blocks[0].inverterSerial);
   if(body.action==='disconnect'){store.remove();return {state:'off'}}
   const prior=store.current();
   if(prior?.control===true)return {state:'connected'};
   if(prior)store.remove();
   if(body.action!=='connect')return {state:'off'};
   const c=blocks[0],a=require('../lib/appliance-integrated-control').buildApplianceControlConfig(c);
   if(!a.features.octopusSmartWindows||!a.features.homeBatteryProtectionDuringSmartSlots||a.iogHomeBatteryProtectionMode!=='charge'||
      c.enableIogEvidenceMvp!==true||c.iogCtIncludesEv!==true||c.wallboxBatteryControl!==true)return {state:'iog'};
   const v=await authenticate(body,request);
   if(!v)return {state:'selection'};
   store.save(v);
   return {state:'connected'};
  }catch{return {state:'failed'}}
  finally{busy=false}
 });
}
module.exports={register};
