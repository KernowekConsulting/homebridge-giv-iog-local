'use strict';
// Independent GivHome observer. Fixed GET endpoints, private session managed through the plugin UI.
const states=new Map([[161,'Ready'],[162,'Ready'],[164,'Waiting'],[165,'Locked'],[209,'Locked'],[210,'Locked · car connected'],[177,'Scheduled'],[179,'Scheduled'],[178,'Paused'],[182,'Paused'],[180,'Waiting for car'],[181,'Waiting for car']]);
function reader(p,{request=globalThis.fetch,clock=Date.now,store,generation}={}){
 let session;
 return async signal=>{
  const get=async(url,headers)=>{
   const res=await request(url,{headers,signal,redirect:'error',method:'GET'});
   if(!res.ok){session=null;throw {status:res.status}}
   return res.json();
  };
  if(!session||clock()+30000>=session.until){
   session=await require('./wallbox-account').session(store,generation,clock,get);
  }
  if(store.current(clock())?.generation!==generation)throw Error('ended');
  const checked=clock(),id=session.chargerId;
  const d=await get('https://api.wall-box.com/chargers/status/'+id,{Authorization:'Bearer '+session.token});
  if(store.current(clock())?.generation!==generation)throw Error('ended');
  if(d.charger_id!=null&&String(d.charger_id)!==String(id))throw Error();
  const code=typeof d.status_id==='string'&&/^[0-9]+$/.test(d.status_id)?Number(d.status_id):d.status_id,charging=[193,194,195].includes(code);
  return {connected:true,checked,state:charging?'Charging':states.get(code)??'Unknown',
   kW:charging?d.charging_power:null,sessionKWh:charging?d.added_energy:null};
 };
}
module.exports={reader};
