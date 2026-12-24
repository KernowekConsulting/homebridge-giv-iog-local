'use strict';
const {account,authenticate}=require('../lib/wallbox-account');
function register(server,request){
 let busy=false;
 server.onRequest('/wallbox/observation',async body=>{
  if(busy)return {state:'busy'};
  busy=true;
  try{
   const blocks=JSON.parse(require('node:fs').readFileSync(server.homebridgeConfigPath,'utf8')).platforms
    .filter(p=>p.platform==='GivHomeModbus');
   if(blocks.length!==1||!blocks[0].inverterSerial)return {state:'site'};
   const store=account(server.homebridgeStoragePath,blocks[0].inverterSerial);
   if(body.action==='disconnect'){store.remove();return {state:'off'}}
   const prior=store.current();
   if(prior)return {state:'connected',end:prior.end};
   if(body.action!=='connect')return {state:'off'};
   if(!require('../lib/appliance-integrated-control').buildApplianceControlConfig(blocks[0]).features.octopusSmartWindows||blocks[0].enableIogEvidenceMvp!==true)return {state:'iog'};
   const v=await authenticate(body,request);
   if(!v)return {state:'selection'};
   store.save(v);
   return {state:'connected',end:v.end};
  }catch{return {state:'failed'}}
  finally{busy=false}
 });
}
module.exports={register};
