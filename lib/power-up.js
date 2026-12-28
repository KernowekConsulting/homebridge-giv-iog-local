'use strict';
// Joined events only. This feed never books sessions or changes IOG qualification.
const QUERY = `query GivHomeJoined($accountNumber:String!) {
 savingSessions { account(accountNumber:$accountNumber) {
 hasJoinedCampaign signedUpMeterPoint { regionId }
 joinedEvents { eventId startAt endAt eventType }
 } }
}`;
const LIMIT=15900, TTL=300000;
// Only fixed diagnostic categories leave the decoder. Never log response bodies,
// supplier messages, identifiers, account details or authentication headers.
class InvalidFeed extends Error {}
function instant(x){
 if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(x))throw new InvalidFeed('invalid-event-time');
 const day=x.slice(0,10);
 if(new Date(day).toISOString().slice(0,10)!==day||!Number.isFinite(Date.parse(x)))throw new InvalidFeed('invalid-event-date');
 return Date.parse(x);
}
function decode(body,at){
 const a=body?.data?.savingSessions?.account;
 if(body?.errors?.length)throw new InvalidFeed('graphql');
 if(!a)throw new InvalidFeed('account-missing');
 if(a.hasJoinedCampaign!==true)throw new InvalidFeed('campaign-unconfirmed');
 if(!String(a.signedUpMeterPoint?.regionId??'').trim())throw new InvalidFeed('meter-unconfirmed');
 if(!Array.isArray(a.joinedEvents))throw new InvalidFeed('joined-events-missing');
 const ids=new Set();
 const events=a.joinedEvents.map(e=>{
  if(!e)throw new InvalidFeed('missing-event');
  const start=instant(e.startAt),end=instant(e.endAt),id=String(e.eventId??'').trim();
  if(!id||ids.has(id)||end<=start)throw new InvalidFeed('ambiguous-event');
  ids.add(id);
  return {start,end,up:['TURN_UP','WEEKEND_HAPPY_HOUR'].includes(e.eventType)};
 });
 // Only consecutive, separately joined, unambiguous hours on the same day.
 // Recompute on every feed update. A missing neighbour shortens authority.
 const windows=[];
 for(const row of events.slice().sort((a,b)=>a.start-b.start)){
   const prev=windows.at(-1);
   if(row.up&&prev?.up&&prev.end===row.start&&row.end-prev.start<=10800000&&
      new Date(prev.start).toDateString()===new Date(row.end).toDateString()&&
      !events.some(x=>x!==row&&x.start<row.end&&x.end>row.start)&&
      events.filter(x=>x.start<prev.end&&x.end>prev.start).length===(prev.parts||1)){
     prev.end=row.end;prev.parts=(prev.parts||1)+1;
   }else windows.push({...row});
 }
 return {at,events:windows,joinedCount:events.length};
}
function project(snapshot,t,d,limits){
 const result=(reason,fields={})=>({reason,...fields});
 if(!Number.isSafeInteger(snapshot?.at)||!Number.isSafeInteger(t)||snapshot.at>t||t-snapshot.at>=TTL)return result('unknown');
 const rows=snapshot.events.filter(e=>e.start<=t&&t<e.end);
 if(!rows.length)return result('outside');
 if(rows.length!==1||!rows[0].up)return result('unconfirmed-or-conflicting');
 const {end}=rows[0];
 if(t>=end-30000)return result('stop-lead',{end});
 if(limits.overnight)return result('overnight-owner',{end});
 if(limits.hold||!d?.qualified||d.uncertain!==false||d.externalHeld!==false||d.error||d.venusMode!=='Passive')return result('held',{end});
 const times=[d.meterAtMs,d.aioAcAtMs,d.venusAtMs];
 if(d.meterSource!=='gateway'||!times.every(x=>Number.isSafeInteger(x)&&x<=t&&t-x<(limits.continuing?12000:6000))||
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
   {ceiling,base,aioW,venusW,end,validUntil:Math.min(end-30000,snapshot.at+TTL,Math.min(...times)+(limits.continuing?12000:6000))});
}
function createFeed(p,{end,clock=Date.now,request=global.fetch}){
 let snapshot,next=0,pending,closed=false;
 const live=()=>!closed&&clock()<end;
 const log=data=>{try{p.log.warn('GivHome Power Up feed: %s',JSON.stringify({...data}))}catch{}};
 async function refresh(token){
  const t=clock(),accountNumber=p.applianceControl.octopusAccountNumber;
  if(!live()||pending||t<next||!token||!accountNumber)return;
  next=t+120000;
  pending=new AbortController();
  let stage='request',httpStatus,codes;
  try{
   // savingSessions is served by Octopus, separate from Kraken IOG dispatches.
   const r=await request('https://api.backend.octopus.energy/v1/graphql/',{method:'POST',redirect:'error',
    headers:{Authorization:token,'Content-Type':'application/json'},
    body:JSON.stringify({query:QUERY,variables:{accountNumber}}),
    signal:AbortSignal.any([pending.signal,AbortSignal.timeout(8000)])});
   httpStatus=r.status;stage='http';
   if(r.status===429){
    const h=r.headers?.get('retry-after');
    next=Math.max(t+3600000,/^\d+$/.test(h)?t+Number(h)*1000:Date.parse(h)||0);
   }
   if(!r.ok)throw Error();
   stage='invalid-json';
   const body=await r.json();
   stage='invalid-response';
   if(Array.isArray(body?.errors))codes=body.errors.map(e=>e?.extensions?.errorCode)
     .filter(x=>typeof x==='string'&&/^(?:KT-[A-Z]{2}|OE)-[0-9]{4,5}$/.test(x)).slice(0,3);
   if(codes?.includes('KT-CT-1199'))next=Math.max(next,t+require('./octopus-budget').retryDelay(r,body));
   const decoded=decode(body,t);
   if(!live())return;
   snapshot=decoded;
   const upcoming=snapshot.events.filter(e=>e.up&&e.end>t).sort((a,b)=>a.start-b.start)[0];
   // Stay sparse outside sessions. An approaching event needs a recent check.
   const watch=p.config?.optimiserMode&&require('./agile-optimisation').watchSessions(p,t);
   if(!watch&&(!upcoming||upcoming.start>t+TTL)){
     const lead=p.config?.powerUpOptimise===true?10800000:120000;
     next=Math.max(next,Math.min(t+900000,(upcoming?.start??Infinity)-lead));
   }
   log({feed:'ok',at:t,httpStatus,joined:decoded.joinedCount,start:upcoming?.start,end:upcoming?.end});
  }catch(error){
   const reason=error instanceof InvalidFeed?error.message:error?.name==='TimeoutError'?'timeout':stage;
   if(snapshot)snapshot={...snapshot,at:null};
   if(live())log({feed:'unverified',at:t,reason,httpStatus,codes,retryAfter:next});
  }finally{pending=null}
 }
 return {refresh,snapshot:()=>live()?snapshot:null,stop(){closed=true;pending?.abort();snapshot=null}};
}
module.exports={createFeed,project,decode};
