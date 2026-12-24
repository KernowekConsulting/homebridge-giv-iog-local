'use strict';
// Read-only trial. No writes, registrations or updates to IOG state.
const QUERY = `query GivHomeJoined($accountNumber:String!) {
 savingSessions { account(accountNumber:$accountNumber) {
 hasJoinedCampaign signedUpMeterPoint { regionId }
 joinedEvents { eventId startAt endAt eventType }
 } }
}`;
const LIMIT=15900, TTL=300000;
function instant(x){
 if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(x))throw Error('time');
 const day=x.slice(0,10);
 if(new Date(day).toISOString().slice(0,10)!==day||!Number.isFinite(Date.parse(x)))throw Error('date');
 return Date.parse(x);
}
function decode(body,at){
 const a=body?.data?.savingSessions?.account;
 if(body?.errors?.length||a?.hasJoinedCampaign!==true||!String(a.signedUpMeterPoint?.regionId??'').trim()||
   !Array.isArray(a.joinedEvents))throw Error('unverified');
 const ids=new Set();
 const events=a.joinedEvents.map(e=>{
  const start=instant(e.startAt),end=instant(e.endAt),id=String(e.eventId??'').trim();
  if(!id||ids.has(id)||end<=start)throw Error('ambiguous');
  ids.add(id);
  return {start,end,up:['TURN_UP','WEEKEND_HAPPY_HOUR'].includes(e.eventType)};
 });
 return {at,events};
}
function project(snapshot,t,d,limits){
 const result=(reason,fields={})=>({shadowOnly:true,reason,...fields});
 if(!Number.isSafeInteger(snapshot?.at)||!Number.isSafeInteger(t)||snapshot.at>t||t-snapshot.at>=TTL)return result('unknown');
 const rows=snapshot.events.filter(e=>e.start<=t&&t<e.end);
 if(!rows.length)return result('outside');
 if(rows.length!==1||!rows[0].up)return result('unconfirmed-or-conflicting');
 const {end}=rows[0];
 if(t>=end-30000)return result('stop-lead',{end});
 if(limits.overnight)return result('overnight-owner',{end});
 if(limits.hold||!d?.qualified||d.uncertain!==false||d.externalHeld!==false||d.error||d.venusMode!=='Passive')return result('held',{end});
 const times=[d.meterAtMs,d.aioAcAtMs,d.venusAtMs];
 if(d.meterSource!=='gateway'||!times.every(x=>Number.isSafeInteger(x)&&x<=t&&t-x<6000)||
    Math.max(...times)-Math.min(...times)>2500||
    ![d.gridExportW,d.aioAcW,d.venusAcW].every(x=>Number.isFinite(x)&&Math.abs(x)<=30000)||
    !Array.isArray(d.aioSoc)||d.aioSoc.length!==1||![d.aioSoc[0],d.venusSoc].every(x=>Number.isFinite(x)&&x>=0&&x<=100))
   return result('unverified-meter-or-battery',{end});
 const {aio,venus,margin,site}=limits;
 if(![aio,venus,margin,site].every(x=>Number.isFinite(x)&&x>=0)||aio>6000||venus>2500)return result('limits',{end});
 const ceiling=Math.min(LIMIT,site||LIMIT);
 // Remove both signed battery flows from net import. EV is already in the CT.
 // Never budget from export or assume that discharge continues during charging.
 const base=Math.max(0,Math.ceil(-d.gridExportW+d.aioAcW+d.venusAcW));
 const available=-d.gridExportW>ceiling?0:Math.max(0,Math.floor(ceiling-margin-base));
 const aioW=d.aioSoc[0]<100?Math.min(available,Math.floor(aio)):0;
 const venusW=d.venusSoc<100?Math.min(available-aioW,Math.floor(venus)):0;
 return result(-d.gridExportW>ceiling?'over-limit':available?'joined':'no-headroom',
   {ceiling,base,aioW,venusW,end,validUntil:Math.min(end-30000,snapshot.at+TTL,Math.min(...times)+6000)});
}
function observer(p,{end,clock=Date.now,request=global.fetch}){
 let snapshot,next=0,pending,closed=false,last,prior;
 const live=()=>!closed&&clock()<end;
 const log=data=>{try{p.log.warn('GivHome Free observation v1: %s',JSON.stringify({shadowOnly:true,...data}))}catch{}};
 async function refresh(token){
  const t=clock(),accountNumber=p.applianceControl.octopusAccountNumber;
  if(!live()||pending||t<next||!token||!accountNumber)return;
  next=t+120000;
  pending=new AbortController();
  try{
   const r=await request('https://api.octopus.energy/v1/graphql/',{method:'POST',
    headers:{Authorization:token,'Content-Type':'application/json'},
    body:JSON.stringify({query:QUERY,variables:{accountNumber}}),
    signal:AbortSignal.any([pending.signal,AbortSignal.timeout(8000)])});
   if(r.status===429){
    const h=r.headers?.get('retry-after');
    next=Math.max(t+3600000,/^\d+$/.test(h)?t+Number(h)*1000:Date.parse(h)||0);
   }
   if(!r.ok)throw Error();
   const decoded=decode(await r.json(),t);
   if(!live())return;
   snapshot=decoded;
   const upcoming=snapshot.events.filter(e=>e.up&&e.end>t).sort((a,b)=>a.start-b.start)[0];
   // Stay sparse outside sessions. An approaching event needs a recent check.
   if(!upcoming||upcoming.start>t+TTL)next=Math.min(t+900000,(upcoming?.start??Infinity)-120000);
   log({feed:'ok',at:t,start:upcoming?.start,end:upcoming?.end});
  }catch{
   snapshot=null;
   if(live())log({feed:'unverified',at:t,retryAfter:next});
  }finally{pending=null}
 }
 function observe(d){
  if(!live()||d.phase!=='plan')return;
  const t=clock(),c=p.config,api=p.applianceControl;
  const event=snapshot?.events.find(e=>e.start<=t&&t<e.end);
  if(!event&&!prior)return;
  const device=c.marstekDevices?.find(v=>v.enabled!==false&&v.id===c.marstekShadowBatteryId);
  const owner=p.currentControlOwner('charge');
  const q=p.octopusState.qualification;
  const plan=project(snapshot,t,d,{
   overnight:api.features.cheapOvernightCharging&&p.currentCheapStateForStatusTiles(new Date(t)).fallbackActive,
   hold:p.health?.state!=='online'||!api.masterGateSatisfied||p.emergencyHeld()||p.emergencyInFlight||
    c.marstekAutomationHold||c.marstekControlEnabled!==true||c.iogCtIncludesEv!==true||p.marstek.gatewayFeed.identityFault||
    !device||(owner&&owner.source!=='Intelligent Octopus Go Home Battery Protection')||
    p.controlStorageFault||p.currentControlOwner('export')||p.currentControlOwner('pause')||
    (event&&p.occurrenceStopped('Power Up',new Date(t),new Date(event.end))),
   aio:(c.maxBatteryChargePowerKw??6)*1000,venus:device?.maxChargeW??2500,site:c.marstekSiteImportLimitW??0,margin:Math.max(200,c.marstekSiteMarginW??200)
  });
  const iog=q?.active===true&&t<q.endMs;
  const key=[plan.reason,plan.end,iog,plan.ceiling].join('/');
  if(key!==prior||t-last>=30000){log({...plan,at:t,iog,gridW:d.gridExportW});last=t}
  prior=event?key:null;
 }
 return {refresh,observe,stop(){closed=true;pending?.abort();snapshot=null}};
}
module.exports={observer,project,decode};
