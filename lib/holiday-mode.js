'use strict';
const {covers,rates}=require('./agile-profit-guard');
const {getClockWindow}=require('./appliance-integrated-control');
const forecast=require('./predictive-power-up');
const SOURCE='Holiday Mode', MIN=60000, HALF=30*MIN, HOUR=2*HALF;
const dayKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const dates=require('../homebridge-ui/public/holiday-dates');
const overrides=new WeakMap();
function selected(c,now){
  if(c.holidayEnabled!==true)return false;
  const {start,end}=dates.range(c);
  const manual=overrides.get(c);
  if(now>=end)return false;
  return manual?.start===start&&manual.end===end?manual.on:now>=start;
}
function override(c,state){overrides.set(c,state);}
function limits(c){
  const code=x=>typeof x==='string'?x.trim().toUpperCase():'';
  const buy=code(c.holidayImportTariff||c.eveningImportTariff),sell=code(c.holidayExportTariff||c.eveningAgileExportTariff);
  if(![buy,sell].every(x=>/^E-1R-[A-Z0-9-]{2,75}-[A-P]$/.test(x))||buy.at(-1)!==sell.at(-1)||
      /OUTGOING|EXPORT/.test(buy)||!/OUTGOING|EXPORT/.test(sell))throw Error('Check import and export tariff codes and region');
  const load=c.holidayLoadW??400,eff=c.holidayEfficiencyPercent??c.eveningEfficiencyPercent??86,
    margin=c.holidayMarginPence??c.eveningProfitMarginPence??0,reserve=c.holidayReserveSoc??20;
  if(![load,eff,margin,reserve].every(Number.isFinite)||load<0||load>20000||eff<=0||eff>100||
    margin<0||reserve<5||reserve>100)throw Error('Check Holiday Mode limits');
  return {buy,sell,load,eff,margin,reserve};
}
function settings(p,t){
  if(!selected(p.config,t))throw Error('Outside dates');
  return {...priceSettings(p,t),returnAt:dates.range(p.config).end};
}
function priceSettings(p,t){
  const c=p.config,a=p.applianceControl,d=new Date(t);
  if(Intl.DateTimeFormat().resolvedOptions().timeZone!=='Europe/London')throw Error('Set Homebridge to Europe/London');
  const daytime=getClockWindow(d,a.cheapEnd,a.cheapStart);
  if(!daytime.active||dayKey(daytime.end)!==dayKey(d)||dayKey(daytime.start)!==dayKey(d))throw Error('Outside daytime');
  const start=+daytime.end, end=+getClockWindow(daytime.end,a.cheapStart,a.cheapEnd).end;
  if(!(end>start&&start>t)||start%HALF||end%HALF)throw Error('Check Cheap Overnight boundaries');
  const {buy,sell,load,eff,margin,reserve}=limits(c);
  return {buy,sell,start,end,load,eta:eff/100,margin,reserve:Math.max(reserve,a.eveningExportReserveSoc)+a.eveningExportMarginSoc,
    key:JSON.stringify([buy,sell,start,end,eff,margin,load,reserve])};
}
async function loadPrices(s,t,request=fetch){
  const from=t-t%HALF;
  let [sales,purchases]=await Promise.all([rates(s.sell,'standard',from,s.start,request),
    rates(s.buy,'standard',s.start,s.end,request)]);
  if(!purchases.length&&/^E-1R-(IOG|INTELLI)-/.test(s.buy)&&!s.buy.includes('FLUX')&&
    new Date(s.start).toTimeString().startsWith('23:30')&&new Date(s.end).toTimeString().startsWith('05:30'))
    purchases=await rates(s.buy,'night',s.start,s.end,request);
  const buy=Math.max(0,...covers(purchases,s.start,s.end).map(r=>r.price));
  // Agile often has no next-day prices yet. Only use a continuous published prefix.
  const agile=s.sell.includes('AGILE');
  const until=agile?Math.min(s.start,Math.max(...sales.map(r=>Date.parse(r.valid_to)))):s.start;
  const spans=covers(sales,from,until,agile);
  const slots=[];
  for(let at=from;at<until;at+=HALF){
    const span=spans.find(x=>x.a<=at&&x.b>=at+HALF);
    if(!span)throw Error('Incomplete half-hour');
    slots.push({at,price:span.price});
  }
  return {key:s.key,at:t,buy,slots,until};
}
function warm(p,s,t){
  if(p.holidayPending||p.holidayRetry>t||p.holidayPrices?.key===s.key&&t-p.holidayPrices.at<10*MIN&&t<p.holidayPrices.until)return;
  p.holidayRetry=t+MIN;
  p.holidayPending=loadPrices(s,t).then(q=>{p.holidayPrices=q;}).catch(e=>{
    p.log.warn('GivHome Holiday Mode prices unavailable: %s',e.message);
  }).finally(()=>{p.holidayPending=null;});
}
// Household demand is paid once over the whole horizon. Only incremental
// export consumes the remaining AC budget. Later ties preserve optionality.
function plan(s,q,t,soc,kwh,kw){
  if(!q||q.key!==s.key||t<q.at||t-q.at>=15*MIN||t>=q.until)throw Error('Waiting for fresh prices');
  if(![soc,kwh,kw,q.buy].every(Number.isFinite)||soc<0||soc>100||kw<=0||kwh<=0)throw Error('Invalid energy inputs');
  const floor=q.buy/(s.tradeEta??s.eta)+s.margin, perPoint=kwh*Math.sqrt(s.eta)/100;
  const house=s.load/1000, surplus=kw-house;
  const protectedKwh=s.reserve*perPoint+house*(s.start-t)/HOUR;
  let remaining=Math.max(0,soc*perPoint-protectedKwh);
  const result={floor,budget:remaining,allocations:[],netPence:0};
  if(surplus<=0)return result;
  const ranked=q.slots.filter(x=>x.price>floor&&x.at+HALF>t&&x.at+HALF<=s.start)
    .sort((a,b)=>b.price-a.price||b.at-a.at);
  for(const {at,price} of ranked){
    const begin=Math.max(at,t),limit=Math.min(at+HALF,s.returnAt??Infinity)-2*MIN;
    const end=Math.floor(Math.min(limit,begin+remaining/surplus*HOUR)/MIN)*MIN;
    if(end-begin<MIN)continue;
    const quantity=surplus*(end-begin)/HOUR;
    // Leave enough for all higher-ranked future sales and the home after this slot.
    const reservedSales=result.budget-remaining;
    const target=Math.ceil(s.reserve+(reservedSales+house*(s.start-end)/HOUR)/perPoint-1e-9);
    const slot={at,end,price,quantity,target,...(s.dual?{venusCreditW:s.credit,floor}: {})};
    if(at<=t&&target>=soc)continue;
    result.allocations.push(slot);
    remaining-=quantity;
    result.netPence+=quantity*(price-q.buy/(s.tradeEta??s.eta));
    if(at<=t)result.current=slot;
  }
  return result;
}

function eligible(p,t,owner,kw=p.applianceControl.maxBatteryExportPowerKw){
  const a=p.applianceControl,m=p.latestModel;
  const age=t-Number(p.health.lastSuccessAt);
  if(forecast.priority(p,t).hold)throw Error('Axle priority or schedule unavailable');
  if(p.config.powerUpParallel===true||p.marstek?.gatewayFeed?.knownCount>1||p.holidayPair?.gateway?.onlineCount>1||
    !a.masterGateSatisfied||!a.features.cheapOvernightCharging||!p.isChAioProfile()||
    p.controlStorageFault||p.emergencyHeld()||p.emergencyInFlight||p.currentControlOwner('charge')||
    p.currentControlOwner('pause')||(p.currentControlOwner('export')?.id!==owner?.id)||
    p.autoChargeActive||p.activeExcessExportSlot||p.activeOctopusFluxExportSlot||p.activeOctopusAgileOutgoingSlot)
    throw Error('Control unavailable or occupied');
  if(!m||p.health.state!=='online'||!(age>=0&&age<60000)||!Number.isFinite(m.socPercent)||
    !Number.isFinite(m.pvPowerW)||!Number.isFinite(m.loadPowerW)||m.active?.batteryCharging||
    !(kw>0)||m.loadPowerW>=kw*1000||
    kw+Math.max(0,forecast.solar(p,t))/1000>a.maxGridExportPowerKw)
    throw Error('Check telemetry and export headroom');
  const w=p.currentCheapStateForStatusTiles(new Date(t)),b=require('./bonus-control').nowDecision(p);
  const joined=p.powerUpFeed?.snapshot()?.events?.some(e=>e.up&&e.start<=t&&t<e.end);
  if(+p.octopusState?.earlyTerminationGraceUntil>t||joined||w.cheapActive||w.fallbackActive||w.dispatchActive||w.smartActive||w.graceActive||b.free||b.protect||b.pending||
    require('./iog-pending').pendingEv(p.octopusState,t)||
    a.features.octopusSmartWindows&&!require('./marstek/iog-evidence').evidence(p.octopusState,{nowMs:t,active:false}).fresh)
    throw Error('Protected window or uncertain IOG');
}
function decide(p,t,owner){
  const s=settings(p,t);
  const a=p.applianceControl,e=forecast.booking(p,t,Math.min(s.start,s.returnAt));
  const kw=p.config.powerUpOptimise===true?forecast.power(a.maxBatteryExportPowerKw,a.maxGridExportPowerKw,forecast.solar(p,t)):a.maxBatteryExportPowerKw;
  eligible(p,t,owner,kw);
  warm(p,s,t);
  const adjusted=require('./holiday-venus').adjust(p,s,t);
  const result=forecast.optimise(plan,p.config.powerUpOptimise===true?forecast.hurdle(p.config,adjusted):adjusted,
    p.holidayPrices,t,p.latestModel.socPercent,a.batteryCapacityKwh,kw,e);
  if(result.current&&kw!==a.maxBatteryExportPowerKw)result.current.powerKw=kw;
  return result;
}
function report(p,text){
  if(p.lastHolidayReport===text)return;
  p.lastHolidayReport=text;
  p.log.info('GivHome Holiday Mode %s',text);
}
async function supervise(p){
  const o=p.currentControlOwner('export');
  if(o?.source!==SOURCE)return;
  const t=Date.now();
  try{
    let s=settings(p,t);
    const kw=p.config.powerUpOptimise===true||o.snapshot?.holidayRefill?o.expected[112]*p.applianceControl.maxBatteryExportPowerKw/100:undefined;
    eligible(p,t,o,kw);
    warm(p,s,t);
    const prior=o.snapshot?.holidayCreditW;
    s=require('./holiday-venus').adjust(p,s,t,prior);
    if(prior&&!s.dual)throw Error('Venus support unverified');
    const refill=o.snapshot?.holidayRefill;
    if(p.config.powerUpOptimise===true)s=forecast.hurdle(p.config,s);
    if(refill){
      const e=forecast.booking(p,t,Math.min(s.start,s.returnAt));
      if(!e||e.start!==refill.start||e.end!==refill.end||e.kw!==refill.kw||o.endAtMs>e.start-2*MIN)
        throw Error('Power Up changed or unavailable');
      s={...s,start:e.start,reserve:forecast.limits(s,t,p.applianceControl.batteryCapacityKwh,e)};
    }
    const q=p.holidayPrices,slot=q?.slots.find(x=>x.at===t-t%HALF);
    if(q?.key===s.key&&t<q.until&&q.at<=t&&t-q.at<15*MIN&&slot?.price>q.buy/(s.tradeEta??s.eta)+s.margin&&
      t<o.endAtMs&&o.endAtMs<=s.returnAt-2*MIN&&o.endAtMs<=slot.at+HALF-2*MIN&&p.latestModel.socPercent>o.expected[293]&&
      o.expected[293]>=s.reserve+s.load/1000*Math.max(0,s.start-o.endAtMs)/HOUR*100/
        (p.applianceControl.batteryCapacityKwh*Math.sqrt(s.eta)))return;
    throw Error('Price, time or reserve limit');
  }catch(e){
    report(p,'ending owned export. '+e.message);
    await p.cleanupApplianceCommandFamily('export',SOURCE+' protection',o.id);
  }
}
async function reconcile(p){
  if(p.config.holidayEnabled!==true)return false;
  const t=Date.now();
  let slot;
  try{
    if(!selected(p.config,t))return false;
    if(p.currentControlOwner('export'))return true;
    const result=decide(p,t);
    slot=result.current;
    if(!slot){
      report(p,JSON.stringify({half:t-t%HALF,floor:result.floor,next:result.allocations.map(x=>x.at).sort()[0]??null}));
      return true;
    }
  }catch(e){report(p,e.message);return true;}
  const key=String(slot.at),end=new Date(slot.end);
  if(p.holidayAttempt===key||p.occurrenceStopped(SOURCE,new Date(t),end,key))return true;
  await p.withManualChargeTransportGate('GivHome Holiday Mode',async()=>{
    if(p.holidayAttempt===key)return;
    function valid(){
      const now=Date.now(),owner=p.currentControlOwner('export');
      if(owner&&(owner.source!==SOURCE||owner.phase!=='starting'||owner.occurrence?.key!==key))return false;
      if(now<t||now>=slot.end-15000||p.occurrenceStopped(SOURCE,new Date(now),end,key))return false;
      const current=decide(p,now,owner).current;
      return current?.at===slot.at&&current.powerKw===slot.powerKw&&JSON.stringify(current.refill)===JSON.stringify(slot.refill)&&(current.venusCreditW??0)>=(slot.venusCreditW??0)-0.01&&current.target<=slot.target&&current.end>=slot.end;
    }
    if(!valid())return;
    p.holidayAttempt=key;
    const minutes=(slot.end-t)/MIN;
    report(p,JSON.stringify({slot,buy:p.holidayPrices.buy,action:'request'}));
    await p.startTimedExportCommand({displayName:SOURCE,minutes,kind:'holidayExport'},
      {automatic:true,label:SOURCE,startDate:new Date(t),endDate:end,occurrenceKey:key,
       powerKw:slot.powerKw??p.applianceControl.maxBatteryExportPowerKw,exportTargetSoc:slot.target,
       exportSource:'holiday-price-plan',holidayGuard:valid,holidayRefill:slot.refill,holidayCreditW:slot.venusCreditW});
    p.scheduleApplianceCommandCleanup('holidayExport','export',(slot.end-Date.now())/MIN);
  });
  return true;
}
module.exports={limits,priceSettings,override,SOURCE,selected,settings,loadPrices,plan,reconcile,supervise};
