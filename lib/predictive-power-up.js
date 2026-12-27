'use strict';
const MIN=60000,H=60*MIN;
const automatic=new Set(['Holiday Mode','Evening Excess Export','Octopus Flux Export','Octopus Agile Export']);

// Optional local schedule mirror. No Axle credentials or control operations.
async function schedule(request=fetch){
  const signal=AbortSignal.timeout(4000);
  async function read(path){
    const r=await request('http://127.0.0.1:8799'+path,{signal,redirect:'error',cache:'no-store'});
    if(!r.ok)throw Error('Schedule unavailable');
    return r.json();
  }
  async function stamp(){
    const s=await read('/trial/axle-schedule');
    if(s.connected!==true||s.error!==false||!Number.isSafeInteger(s.checked))throw Error('Invalid status');
    return s.checked;
  }
  const checked=await stamp(),{events}=await read('/api/axle-meter');
  if(!Array.isArray(events)||await stamp()!==checked)throw Error('Inconsistent schedule');
  const rows=[];
  for(const e of events){
    if(!Number.isSafeInteger(e?.from)||!Number.isSafeInteger(e.to)||e.to<=e.from)throw Error('Invalid window');
    if(e.to+2*MIN<=checked||e.cancelled===true)continue;
    if(!['import','export'].includes(e.direction))throw Error('Unknown event');
    rows.push({from:e.from,to:e.to});
  }
  return {checked,rows};
}
function refresh(p,t){
  if(p.config?.powerUpAxle!==true||p.powerUpClosed||p.axlePending||p.axleNext>t)return;
  p.axleNext=t+MIN;
  p.axlePending=schedule().then(s=>{p.axleState=s;p.axleFailed=false;})
    .catch(()=>{p.axleFailed=true;}).finally(()=>{p.axlePending=null;});
}
function priority(p,t){
  if(p.config?.powerUpAxle!==true)return {};
  const s=p.axleState,stale=!s||p.axleFailed||s.checked>t||t-s.checked>=12*MIN;
  const rows=s?.rows.filter(e=>e.to+2*MIN>t)||[];
  // Retain confirmed windows through a mirror outage. Allow earlier Free
  // refills only if the physical charge timer ends before the handover.
  const deadline=Math.min(...rows.map(e=>e.from-2*MIN));
  return {hold:Boolean(stale||rows.length),active:t>=deadline,deadline:stale?t:deadline};
}
async function supervise(p,t){
  refresh(p,t);
  if(p.config?.powerUpAxle!==true)return;
  const o=p.currentControlOwner('export');
  const state=priority(p,t);
  const status=state.deadline===t?'unverified':state.active?'active':state.hold?'reserved':'clear';
  if(p.axleLogStatus!==status){
    p.axleLogStatus=status;
    p.log?.info?.('GivHome Axle schedule %s',status);
  }
  if(state.hold&&automatic.has(o?.source)){
    await p.cleanupApplianceCommandFamily('export','Axle priority or schedule unavailable',o.id);
  }
}
function booking(p,t,night){
  if(p.config.powerUpOptimise!==true||priority(p,t).hold)return;
  const a=p.applianceControl,c=p.config;
  if(c.eveningAgileProfitGuard===true){
    const code=x=>typeof x==='string'?x.trim().toUpperCase():'';
    if(!/^E-1R-AGILE-OUTGOING-\d{2}-\d{2}-\d{2}-[A-P]$/.test(code(c.eveningAgileExportTariff))||
       !code(c.eveningImportTariff)||c.holidayImportTariff&&code(c.holidayImportTariff)!==code(c.eveningImportTariff)||
       c.holidayExportTariff&&code(c.holidayExportTariff)!==code(c.eveningAgileExportTariff))return;
  }
  const dual=c.powerUpBatteryControl===true&&c.powerUpStandalone!==true&&
    require('./bonus-control').pairedReady(p)&&p.marstek?.controlSession?.qualified===true&&
    !p.marstek.controlSession.stopped&&!p.marstek.controlSession.externalHeld&&
    !p.marstek.gatewayFeed?.identityFault&&p.marstek.gatewayFeed?.knownCount===1&&!c.marstekAutomationHold;
  if(p.manualPauseIntent||p.powerStopPending)return;
  if(!dual&&!require('./standalone-power-up').configured(p))return;
  const f=p.powerUpFeed?.snapshot();
  if(!Number.isSafeInteger(f?.at)||f.at>t||t-f.at>=5*MIN||!Array.isArray(f.events))return;
  const rows=f.events.filter(e=>e.end>t).sort((x,y)=>x.start-y.start);
  const e=rows[0];
  if(!e||e.up!==true||!Number.isSafeInteger(e.start)||!Number.isSafeInteger(e.end)||
     e.start%(30*MIN)||e.end%(30*MIN)||e.start<=t+2*MIN||e.start>t+3*H||
     e.end<=e.start||e.end>night||e.end-e.start>3*H||rows.some(x=>x!==e&&x.start<e.end)||
     ['Power Up','Intelligent Octopus Go Home Battery Protection','Wallbox protection'].some(source=>
       p.occurrenceStopped(source,new Date(e.start),new Date(e.end))))return;
  const kw=Math.min(6,a.maxBatteryChargePowerKw);
  if(!dual){
    const limit=c.powerUpSiteLimitW,ev=c.powerUpNoEv===true&&!a.features.octopusSmartWindows?0:7400;
    if(!Number.isInteger(limit)||limit>15900||!(ev+a.maxBatteryChargePowerKw*1000+
      Math.max(c.holidayLoadW??400,p.latestModel?.loadPowerW)+200<=limit))return;
  }
  if(kw>0&&Number.isFinite(kw))return {start:e.start,end:e.end,kw};
}
function hurdle(c,s){
  if(c.eveningAgileProfitGuard!==true)return s;
  const eta=c.eveningEfficiencyPercent??86,margin=c.eveningProfitMarginPence??0;
  if(!Number.isFinite(eta)||eta<=0||eta>100||!Number.isFinite(margin)||margin<0)
    throw Error('Invalid Profit Guard settings');
  return {...s,tradeEta:Math.min(s.tradeEta??s.eta,eta/100),margin:Math.max(s.margin,margin)};
}
// An AC-coupled array may be invisible to the inverter. Do not use the
// AIO fallback as corroboration for its own reading.
function solar(p,t){
  const direct=p.latestModel?.pvPowerW;
  if(p.config.powerUpOptimise!==true||p.config.powerUpBatteryControl!==true)return direct;
  const g=p.holidayPair?.gateway;
  if(!Number.isFinite(direct)||direct<0||g?.onlineCount!==1||g.identityFault||
     g.siteMeterSource&&g.siteMeterSource!=='gateway'||g.aioPowerSource!=='IR1702'||
     !Number.isSafeInteger(g.meterObservedAtMs)||g.meterObservedAtMs>t||t-g.meterObservedAtMs>=6000||
     !Number.isFinite(g.solarW)||g.solarW<0)throw Error('Waiting for fresh Gateway solar');
  return Math.max(direct,g.solarW);
}
function power(max,grid,pv){
  if(![max,grid,pv].every(Number.isFinite)||max<=0||grid<=0||pv<0)return 0;
  if(max+pv/1000<=grid)return max;
  // Round down to a whole register step. Keep 200 W extra for PV movement.
  const percent=Math.floor(100*(grid-(pv+200)/1000)/max);
  return percent>0&&max*percent/100>=0.1?max*percent/100:0;
}
// Only sell space we can refill beyond existing empty capacity. Allow five
// minutes for acquisition and handback. Never borrow the home reserve.
function limits(s,t,kwh,e){
  const eta=Math.sqrt(s.eta),point=kwh*eta/100;
  const incoming=e.kw*((e.end-e.start-5*MIN)/H)*s.eta;
  const home=s.load/1000;
  return Math.max(s.reserve+home*(s.start-e.start)/H/point,100-incoming/point);
}
function optimise(plan,s,q,t,soc,kwh,kw,e){
  const normal=plan(s,q,t,soc,kwh,kw);
  if(!e||normal.current)return normal;
  const pre=plan({...s,start:e.start,reserve:limits(s,t,kwh,e)},q,t,soc,kwh,kw);
  if(!pre.current)return normal;
  pre.current.powerKw=kw;
  pre.current.refill=e;
  return pre;
}
module.exports={solar,hurdle,power,schedule,priority,supervise,booking,limits,optimise,automatic};
