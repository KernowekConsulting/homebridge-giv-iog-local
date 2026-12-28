'use strict';
const guard=require('./agile-profit-guard');
const {getClockWindow}=require('./appliance-integrated-control');
const {MIN,HALF,HOUR,observe,forecast,plan,review}=require('./agile-opportunity');
const {SOURCE}=guard;
const fs=require('node:fs');
const enabled=p=>['standard','aggressive'].includes(p.config?.optimiserMode)&&guard.enabled(p)&&
  p.applianceControl.features.eveningExcessExport&&p.eveningExcessExportArmed;
const owned=o=>o?.source===SOURCE&&o.snapshot?.agileOpportunity;
function settings(p,t){
  const a=p.applianceControl, date=new Date(t);
  const w=getClockWindow(date,a.cheapEnd,a.eveningExportStartTime);
  if(!w.active||w.startMinutes>=w.endMinutes||Intl.DateTimeFormat().resolvedOptions().timeZone!=='Europe/London')
    throw Error('outside early window');
  const s=guard.settings(p,+w.end);
  if(!(s.start>+w.end&&s.start-t<24*HOUR)||s.start%HALF||
    !getClockWindow(date,a.cheapEnd,a.cheapStart).active)throw Error('check overnight times');
  const refill=require('./predictive-power-up').booking(p,t,s.start);
  if(!refill&&date.getHours()<16)throw Error('waiting for afternoon or a joined Power Up');
  return {...s,evening:+w.end,refill};
}
// The joined-session feed normally sleeps for 15 minutes when idle.
// Keep its existing two-minute cadence around eligible early sales so
// its five-minute freshness test cannot interrupt a healthy export.
function watchSessions(p,t){
  if(!enabled(p))return false;
  for(const at of [t,t+15*MIN]){
    try{
      settings(p,at);
      if(!require('./holiday-mode').selected(p.config,at))return true;
    }catch{/* No early window at this time. */}
  }
  return false;
}
async function prices(s,t,request=fetch){
  const from=t-t%HALF;
  const q=await guard.load(s,t,request);
  const band=q.band==='night'?'day':'standard';
  const rows=await guard.rates(s.buy,band,from,s.start,request);
  const daytime=guard.covers(rows,from,s.start);
  return {...q,daytime};
}
function warm(p,s,t){
  const q=p.opportunityPrices;
  if(p.opportunityFetch||q?.key===s.key&&t>=q.at&&t-q.at<(q.error?MIN:10*MIN))return;
  p.opportunityFetch=prices(s,t).then(data=>{p.opportunityPrices=data;},
    e=>{p.opportunityPrices={key:s.key,at:t,error:true};p.log.warn('Optimiser prices unavailable: %s',e.message);})
    .finally(()=>{p.opportunityFetch=null;});
}
function learning(p){
  if(!p.opportunityDemand){
    const file=p.controlLedgerFile+'.demand';
    const history=[];
    try{
      if(fs.statSync(file).size<65536){
        const rows=JSON.parse(fs.readFileSync(file,'utf8'));
        if(Array.isArray(rows))for(const x of rows.slice(-672))
          if(Number.isSafeInteger(x?.at)&&x.at%HALF===0&&Number.isFinite(x.kw)&&x.kw>=0&&x.kw<=100)history.push(x);
      }
    }catch{/* Cold starts use current readings only. */}
    p.opportunityDemand={history,file};
  }
  return p.opportunityDemand;
}
// Use only existing successful polls. A stale or missing paired meter is
// never replaced with an estimate of how much Venus might be supplying.
function sample(p,t){
  const m=p.latestModel,e=p.marstekAioEvidence;
  if(p.health?.state!=='online'||!e?.identityVerified||e.serial!==p.inverterSerial||
     !Number.isSafeInteger(e.observedAtMs)||t<e.observedAtMs||t-e.observedAtMs>=30000||
     ![m?.loadPowerW,m?.socPercent,m?.pvPowerW,m?.gridExportPowerW,m?.gridImportPowerW,m?.batteryChargePowerW,m?.batteryDischargePowerW].every(Number.isFinite)||
     m.gridImportPowerW<0||m.gridExportPowerW<0||m.socPercent<0||m.socPercent>100||m.loadPowerW<0||m.pvPowerW<0)throw Error('fresh inverter readings needed');
  let load=m.loadPowerW,grid=m.gridExportPowerW-m.gridImportPowerW,solar=m.pvPowerW;
  let at=e.observedAtMs;
  if(p.config.marstekIntegrationEnabled&&p.config.marstekSitePreviewEnabled){
    const g=p.holidayPair?.gateway,v=p.holidayPair?.venus;
    if(!g||g.onlineCount!==1||g.identityFault||(g.siteMeterSource!==undefined&&g.siteMeterSource!=='gateway')||
      g.units?.length!==1||!(Math.abs(g.units[0]?.socPercent-m.socPercent)<=2)||g.aioPowerSource!=='IR1702'||
      ![g.solarW,g.gridExportW,g.householdLoadW,g.aioDischargeW,v?.acDischargeW].every(Number.isFinite)||
      ![g.meterObservedAtMs,g.topologyObservedAtMs,g.unitsObservedAtMs??g.observedAtMs,v?.observedAtMs].every(x=>Number.isSafeInteger(x)&&x<=t&&t-x<15000)||
      !v.identityQualified||!v.acDirectionQualified||v.acDischargeW< -50||g.solarW<0)
      throw Error('fresh site readings needed');
    grid=g.gridExportW;
    solar=Math.max(solar,g.solarW);
    load=Math.max(load,g.householdLoadW,g.aioDischargeW+v.acDischargeW-grid+g.solarW);
    at=Math.min(at,g.meterObservedAtMs);
  }
  if(load>100000)throw Error('invalid demand');
  return {load,solar,grid,at,soc:m.socPercent,discharge:m.batteryDischargePowerW};
}
function record(p,t){
  if(!enabled(p))return;
  try{
    const x=sample(p,t),memory=learning(p);
    if(!require('./holiday-mode').selected(p.config,t)&&observe(memory,x.at,x.load))
      require('./solar-aware-overnight').saveState(memory.file,memory.history);
    const o=p.currentControlOwner('export');
    if(!owned(o))return;
    if(x.at<Date.parse(o.capturedAt))return;
    const meter=p.opportunityMeter;
    if(!meter||meter.id!==o.id){
      p.opportunityMeter={id:o.id,at:x.at,grid:x.grid,kwh:0,covered:0};
    }else if(x.at>meter.at){
      const dt=x.at-meter.at;
      if(dt<=30000){
        meter.kwh+=(Math.max(0,x.grid)+Math.max(0,meter.grid))*dt/(2000*HOUR);
        meter.covered+=dt;
      }
      meter.at=x.at;meter.grid=x.grid;
      if(x.grid>0)meter.lastExport=x.at;
    }
  }catch{/* Learning and logging cannot interfere with polling. */}
}
function permissions(p,t,o){
  const a=p.applianceControl,w=p.currentCheapStateForStatusTiles(new Date(t));
  if(!enabled(p)||!a.masterGateSatisfied||!a.features.cheapOvernightCharging||
    !p.isChAioProfile()||p.config.powerUpParallel===true||p.marstek?.gatewayFeed?.knownCount>1||p.holidayPair?.gateway?.onlineCount>1||
    p.controlStorageFault||p.emergencyHeld()||p.emergencyInFlight||p.manualPauseIntent||p.autoChargeActive||(!o&&p.activeExcessExportSlot)||
    p.currentControlOwner('charge')||p.currentControlOwner('pause')||p.currentControlOwner('export')?.id!==o?.id||
    p.activeOctopusFluxExportSlot||p.activeOctopusAgileOutgoingSlot||p.sitePreview?.state?.intent||
    p.powerStopPending||require('./holiday-mode').selected(p.config,t)||
    require('./predictive-power-up').priority(p,t).hold)throw Error('priority or control unavailable');
  const state=p.octopusState;
  if(w.cheapActive||w.fallbackActive||w.smartActive||w.graceActive||w.dispatchActive||
    +state.earlyTerminationGraceUntil>t||require('./iog-pending').pendingEv(state,t)||
    a.features.octopusSmartWindows&&(!state.lastPollOk||
      !require('./marstek/iog-evidence').evidence(state,{nowMs:t,active:false,pollSeconds:a.octopusPollSeconds}).fresh))
    throw Error('IOG or overnight protection');
  const bonus=require('./bonus-control').nowDecision(p);
  if(bonus.free||bonus.pending||bonus.protect)throw Error('charging protected');
  const feed=p.powerUpFeed?.snapshot();
  if((p.config.powerUpStandalone||p.config.powerUpBatteryControl)&&
    (!Array.isArray(feed?.events)||!Number.isSafeInteger(feed.at)||feed.at>t||t-feed.at>=5*MIN))
    throw Error('Power Up unavailable');
  let deadline=Infinity;
  for(const row of [...(state.dispatches||[]),...(feed?.events||[])]){
    if(!Number.isFinite(+row.start)||!(+row.end>+row.start))throw Error('unverified schedule');
    if(+row.end<=t)continue;
    if(+row.start<=t)throw Error('protected session');
    deadline=Math.min(deadline,+row.start);
  }
  if(p.occurrenceStopped(SOURCE,new Date(t),new Date(t+HALF)))throw Error('stopped by user');
  return deadline;
}
function inputs(p,t,o){
  const s=settings(p,t),a=p.applianceControl,deadline=permissions(p,t,o);
  const x=sample(p,t),m=p.latestModel;
  const percent=Math.min(a.eveningExportPowerPercent,Math.floor(100*a.eveningExportPowerKw/a.maxBatteryExportPowerKw+1e-8));
  const power=a.maxBatteryExportPowerKw*percent/100;
  if(!Number.isFinite(power)||!(power>=0.1&&power<=a.maxBatteryExportPowerKw&&
      power+x.solar/1000<=a.maxGridExportPowerKw)||x.grid>a.maxGridExportPowerKw*1000||
      m.active?.batteryCharging||m.batteryChargePowerW>50||x.load>=power*1000||
      (!o&&x.grid>100))throw Error('load, charging or grid headroom');
  const q=p.opportunityPrices;
  if(!q||q.key!==s.key||q.error||!(q.at<=t&&t-q.at<15*MIN)||!Number.isFinite(q.buy)||q.buy<0)
    throw Error('waiting for fresh prices');
  const rows=q.sell.filter(r=>r.b>t);
  const peak=Math.max(...q.daytime.filter(r=>r.b>t).map(r=>r.price));
  const eta=s.efficiency/100;
  const eco=p.config.marstekIntegrationEnabled&&p.config.marstekSitePreviewEnabled?
    Math.max(4,p.config.marstekSiteAioReserve??20):4;
  const eveningFloor=Math.max(eco,a.eveningExportReserveSoc);
  const rules={mode:p.config.optimiserMode,refill:s.refill,power,eta,capacity:a.batteryCapacityKwh,peak,margin:s.margin,eco,eveningFloor,
    reserve:eveningFloor+a.eveningExportMarginSoc,step:a.eveningExportSlotMinutes,
    replace:q.buy/eta,floor:q.buy/eta+s.margin,deadline,evening:s.evening,night:s.start};
  if(!Number.isFinite(peak)||!Number.isFinite(rows[0]?.price)||rows[0].a>t||
     !(rows[0].price>rules.floor+1e-9))throw Error('keep for home or Profit Guard');
  return {x,rules,rows,key:s.key};
}
function decide(p,t,o){
  const {x,rules,rows,key}=inputs(p,t,o);
  const memory=learning(p);
  rules.cold=!(memory.recent?.filter(r=>r.at>t-15*MIN).length>=12);
  if(rules.cold&&(rules.mode==='standard'||rows[0].price<=rules.peak+rules.margin))
    return {reason:'learning household demand'};
  const old=p.controlLedger?.agileRun;
  const prior=old?.at===rows[0].a?old:null;
  if(prior&&(!prior.retry||prior.attempts>=3||!(x.at>prior.stopped&&memory.previous>prior.stopped&&memory.last===x.at&&x.at-memory.previous<MIN)))
    return {reason:'waiting for recovery evidence or run complete'};
  const soc=prior?Math.min(x.soc,prior.left):x.soc;
  const result=plan(rules,forecast(memory,t,rows),t,soc);
  return {...result,key,mode:rules.mode,refill:rules.refill,power:rules.power,soc,peak:rules.peak,floor:rules.floor,attempts:(prior?.attempts||0)+1};
}
function report(p,reason,data){
  const signature=reason+Math.floor(Date.now()/HALF);
  if(!data&&p.agileReport===signature)return;
  p.agileReport=signature;
  p.log.info('GivHome Optimiser %s %s',reason,data?JSON.stringify(data):'');
}
function retired(p,o,outcome){
  const s=owned(o);
  if(!s)return;
  const now=Date.now(),meter=p.opportunityMeter;
  // A missing interval is never credited as zero discharge. Bound the
  // remaining SOC by rated power over time AND the next reading. AIO
  // firmware can accept a low discharge setting but exceed it.
  const runtime=Math.max(0,now-Date.parse(o.capturedAt));
  const left=s.soc-100*s.maxPower*runtime/HOUR/(s.capacity*Math.sqrt(s.eta));
  const retry=enabled(p)&&!p.emergencyHeld()&&!p.emergencyInFlight&&outcome==='verified'&&now<o.endAtMs&&o.snapshot.agileInterrupted===true&&
    Number.isFinite(left)&&now>=Date.parse(o.capturedAt);
  p.controlLedger.agileRun={at:s.at,stopped:now,left,attempts:s.attempts,retry};
  report(p,retry?'interrupted':'ended',{outcome,attempt:s.attempts,elapsedMs:runtime,
    measuredKwh:meter?.id===o.id?meter.kwh:null,coveredMs:meter?.id===o.id?meter.covered:0});
}
async function supervise(p){
  const o=p.currentControlOwner('export'),s=owned(o);
  if(!s)return;
  const now=Date.now();
  try{
    const {x,rules,rows,key}=inputs(p,now,o);
    warm(p,settings(p,now),now);
    if(key!==s.key||rules.mode!==s.mode||JSON.stringify(rules.refill)!==JSON.stringify(s.refill)||
      rows[0].a!==s.at||rows[0].price!==s.price||rules.power!==s.power||
      o.endAtMs>Math.min(rows[0].b,rules.deadline,rules.evening)-2*MIN||
      x.soc<=s.target||s.target<rules.reserve||o.expected[293]!==s.target||now>=o.endAtMs)
      throw Error('price, target or time changed');
    const memory=learning(p);
    rules.cold=!(memory.recent?.filter(r=>r.at>now-15*MIN).length>=12);
    if(!review(rules,forecast(memory,now,rows),now,x.soc,s))
      throw Error('household forecast changed');
    const meter=p.opportunityMeter;
    const last=meter?.id===o.id&&meter.lastExport||Date.parse(o.capturedAt);
    if(now-last>2*MIN&&x.grid<=0)throw Error('no export observed');
    return;
  }catch(e){
    report(p,'pause '+e.message);
    o.snapshot.agileInterrupted=now<o.endAtMs&&!p.emergencyHeld()&&!p.emergencyInFlight&&enabled(p);
    await p.cleanupApplianceCommandFamily('export','Optimiser protection',o.id);
  }
}
async function reconcile(p){
  if(!enabled(p))return false;
  const t=Date.now();
  let s,slot;
  try{s=settings(p,t);}catch{return false;}
  try{
    warm(p,s,t);
    slot=decide(p,t);
    if(!slot.end){report(p,slot.reason);return true;}
  }catch(e){report(p,e.message);return true;}
  if(p.agileRetryAt>t)return true;
  await p.withManualChargeTransportGate('GivHome Optimiser',async()=>{
    function valid(){
      const now=Date.now(),owner=p.currentControlOwner('export');
      if(owner&&(!owned(owner)||owner.phase!=='starting'||owned(owner).at!==slot.at))return false;
      if(now<t||now>=slot.end-15000)return false;
      try{
        const next=decide(p,now,owner);
        return next.key===slot.key&&next.mode===slot.mode&&JSON.stringify(next.refill)===JSON.stringify(slot.refill)&&next.price===slot.price&&next.at===slot.at&&next.power===slot.power&&
          next.target<=slot.target&&next.end>=slot.end;
      }catch{return false;}
    }
    if(!valid())return;
    const minutes=(slot.end-t)/MIN;
    p.agileRetryAt=t+MIN;
    const opportunity={...slot,maxPower:p.applianceControl.maxBatteryExportPowerKw,capacity:p.applianceControl.batteryCapacityKwh,eta:s.efficiency/100};
    report(p,slot.attempts>1?'replan':'request',opportunity);
    await p.startTimedExportCommand({displayName:SOURCE,minutes,kind:'agileOpportunity'},
      {automatic:true,label:SOURCE,startDate:new Date(t),endDate:new Date(slot.end),powerKw:slot.power,
       exportTargetSoc:slot.target,exportSource:'agile-optimisation',opportunity,opportunityGuard:valid});
    p.agileRetryAt=0;
    p.scheduleApplianceCommandCleanup('agileOpportunity','export',(slot.end-Date.now())/MIN);
  });
  return true;
}
module.exports={enabled,watchSessions,settings,prices,record,decide,owned,retired,supervise,reconcile};
