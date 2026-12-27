'use strict';
const {getClockWindow} = require('./appliance-integrated-control');
const HALF = 1800000, MIN = 60000, TTL = 15*MIN;
const SOURCE = 'Evening Excess Export';
const enabled = p => p.config?.eveningAgileProfitGuard === true;
function settings(p, now) {
  const c=p.config, a=p.applianceControl;
  const code = x => typeof x==='string' ? x.trim().toUpperCase() : '';
  const sell=code(c.eveningAgileExportTariff), buy=code(c.eveningImportTariff);
  const region=/^E-1R-AGILE-OUTGOING-\d{2}-\d{2}-\d{2}-([A-P])$/.exec(sell)?.[1];
  if (!region || !/^E-1R-[A-Z0-9-]{2,75}-[A-P]$/.test(buy) || !buy.endsWith('-'+region) ||
      /OUTGOING|EXPORT/.test(buy)) throw Error('check import and Agile Outgoing tariff codes and region');
  const efficiency=c.eveningEfficiencyPercent===undefined?86:c.eveningEfficiencyPercent;
  const margin=c.eveningProfitMarginPence===undefined?0:c.eveningProfitMarginPence;
  if (!Number.isFinite(efficiency)||efficiency<=0||efficiency>100||!Number.isFinite(margin)||margin<0)
    throw Error('invalid efficiency or margin');
  const window=getClockWindow(new Date(now),a.eveningExportStartTime,a.cheapStart);
  if (!window.active || !(window.end>now)) throw Error('outside evening window');
  const night=getClockWindow(window.end,a.cheapStart,a.cheapEnd);
  if (!night.active || !(night.end>window.end)) throw Error('invalid overnight window');
  const start=+window.end,end=+night.end;
  return {buy,sell,efficiency,margin,start,end,key:JSON.stringify([sell,buy,start,end,efficiency,margin])};
}
function covers(rows,start,end,halfHour=false) {
  if (!Array.isArray(rows)||!(end>start)) throw Error('missing tariff data');
  const spans=rows.map(r=>{
    if (!r || typeof r.valid_from!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(r.valid_from) ||
        !(r.valid_to===null&&!halfHour || typeof r.valid_to==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(r.valid_to)))
      throw Error('invalid rate time');
    const a=Date.parse(r.valid_from),b=r.valid_to===null?Infinity:Date.parse(r.valid_to);
    if (!(b>a) || !Number.isFinite(r.value_inc_vat) || (halfHour && (a%HALF||b-a!==HALF)))
      throw Error('invalid tariff interval or price');
    return {a,b,price:r.value_inc_vat};
  }).filter(r=>r.a<end&&r.b>start).sort((x,y)=>x.a-y.a);
  let cursor=start;
  for(const r of spans){
    if(Math.max(start,r.a)!==cursor)throw Error('missing or conflicting rates');
    cursor=Math.min(end,r.b);
  }
  if(cursor!==end)throw Error('incomplete tariff coverage');
  return spans;
}
async function rates(code,band,start,end,request) {
  const product=code.slice(5,-2);
  const query=new URLSearchParams({period_from:new Date(start).toISOString(),period_to:new Date(end).toISOString(),page_size:'1500'});
  const response=await request('https://api.octopus.energy/v1/products/'+product+'/electricity-tariffs/'+code+'/'+band+'-unit-rates/?'+query,
    {signal:AbortSignal.timeout(6000),headers:{Accept:'application/json'},redirect:'error'});
  if(!response.ok)throw Error('Octopus HTTP '+response.status);
  const body=await response.json();
  if(!Array.isArray(body?.results)||body.next||body.count!==body.results.length)throw Error('incomplete Octopus response');
  return body.results;
}
async function load(s,now,request=fetch){
  const from=Math.floor(now/HALF)*HALF;
  const [sell,standard]=await Promise.all([rates(s.sell,'standard',from,s.start,request),rates(s.buy,'standard',s.start,s.end,request)]);
  let prices=standard,band='standard';
  if(!prices.length && /^E-1R-(IOG|INTELLI)-/.test(s.buy) && !s.buy.includes('FLUX') &&
      new Date(s.start).getHours()===23 && new Date(s.start).getMinutes()===30 &&
      new Date(s.end).getHours()===5 && new Date(s.end).getMinutes()===30){
    prices=await rates(s.buy,'night',s.start,s.end,request);band='night';
  }
  const costs=covers(prices,s.start,s.end).map(x=>x.price);
  if(costs.some(x=>x<0)) throw Error('negative replacement price');
  const buy=Math.max(...costs);
  // The existing surplus ladder still governs when energy can be sold.
  return {key:s.key,at:now,band,buy,sell:covers(sell,from,s.start,true)};
}
// Never hold the command queue or IOG supervision open while waiting for HTTP.
function warm(p,now){
  if(!enabled(p)||!p.eveningExcessExportArmed||!p.applianceControl.features.eveningExcessExport)return;
  let s;
  try{s=settings(p,now);}catch{return;}
  const old=p.eveningPrices;
  if(p.eveningFetch || old?.key===s.key && now>=old.at && now-old.at<(old.error?MIN:10*MIN))return;
  p.eveningFetch=load(s,now).then(data=>{p.eveningPrices=data;
    const current=data.sell.find(x=>x.a<=now&&now<x.b);
    p.log.info('GivHome Agile Outgoing Profit Guard prices: sale=%sp import=%sp band=%s efficiency=%s%% margin=%sp floor=%sp tariff=%s replacement=%s',
      current.price,data.buy,data.band,s.efficiency,s.margin,(data.buy*100/s.efficiency+s.margin).toFixed(5),s.sell,s.buy);},err=>{
    p.eveningPrices={key:s.key,at:now,error:err.message};
    p.log.warn('GivHome Agile Outgoing Profit Guard prices unavailable: %s',err.message);
  }).finally(()=>{p.eveningFetch=null;});
}
function quote(p,now){
  const s=settings(p,now), data=p.eveningPrices;
  if(data?.key!==s.key||data.error||!Number.isFinite(data.at)||now<data.at||now-data.at>=TTL)
    throw Error(data?.error||'waiting for fresh Octopus prices');
  const r=data.sell.find(x=>x.a<=now&&now<x.b);
  const floor=data.buy*100/s.efficiency+s.margin;
  if(!r||!Number.isFinite(floor)||!Number.isFinite(r.price))throw Error('rate unavailable');
  // readDeviceTime permits an inverter up to two minutes behind Homebridge.
  const reason='sale='+r.price+'p import='+data.buy+'p efficiency='+s.efficiency+'% margin='+s.margin+'p floor='+floor.toFixed(5)+'p band='+data.band+' tariff='+s.sell+' replacement='+s.buy;
  if(!(r.price>floor+1e-9))throw Error('insufficient return '+reason);
  const betterMs=data.sell.filter(x=>x.a>=r.b&&x.price>r.price)
    .reduce((sum,x)=>sum+Math.max(0,Math.min(x.b,s.start)-x.a-2*MIN),0);
  return {key:s.key,until:Math.min(s.start,r.b)-2*MIN,from:r.a,betterMs,reason};
}
function limit(p,now,end,model){
  if(!enabled(p))return end;
  try{
    const q=quote(p,+now);
    // Reserve capacity for every later, better-paying period before selling now.
    // Never open a window earlier than the normal reserve ladder would allow.
    let available=Infinity;
    if(q.betterMs>0){
      const a=p.applianceControl;
      const spare=(model?.socPercent-a.eveningExportReserveSoc-a.eveningExportMarginSoc)*a.batteryCapacityKwh/100;
      available=spare*3600000/a.eveningExportPowerKw-q.betterMs;
      if(!Number.isFinite(available)||available<MIN)throw Error('saving energy for higher prices '+q.reason);
    }
    const stop=Math.floor(Math.min(+end,q.until,+now+available)/MIN)*MIN;
    if(stop-Number(now)<MIN)throw Error('less than one minute left');
    p.logEveningExcessExportDecision('Agile Outgoing Profit Guard passed '+q.reason);
    return new Date(stop);
  }catch(e){
    p.logEveningExcessExportDecision('Agile Outgoing Profit Guard held: '+e.message);
    return null;
  }
}
function check(p,start,end,now=Date.now()){
  const state=p.currentCheapStateForStatusTiles?.(new Date(now));
  if(state?.cheapActive||state?.smartActive||state?.graceActive||p.emergencyHeld?.()||p.emergencyInFlight)
    throw Error('charging protection or emergency stop active');
  const q=quote(p,now);
  if(!p.eveningExcessExportArmed||!p.applianceControl.features.eveningExcessExport||
    !(+start>=q.from&&+start<=now&&+end>now&&+end<=q.until))throw Error('Evening export price window expired');
}
module.exports={enabled,warm,limit,check,settings,load,quote,covers,rates,SOURCE};
