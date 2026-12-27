'use strict';
const fs=require('node:fs');
const path=require('node:path');
const holiday=require('./holiday-mode');
const dates=require('../homebridge-ui/public/holiday-dates');
const HALF=1800000;
const titles=['Holiday Mode','Free Electricity','Smart Charging','Profitable Export'];
function free(snapshot,t){
  if(!Number.isSafeInteger(snapshot?.at)||snapshot.at>t||t-snapshot.at>=300000||!Array.isArray(snapshot.events))return false;
  const active=snapshot.events.filter(e=>Number.isSafeInteger(e.start)&&Number.isSafeInteger(e.end)&&e.start<=t&&t<e.end);
  return active.length===1&&active[0].up===true;
}
function smart(p,t){
  const q=p.octopusState?.qualification,r=q?.record,start=t-t%HALF;
  if(!q?.active||!(q.endMs>t&&q.endMs<=start+HALF)||r?.dispatchType!=='SMART'||r.startMs!==start||
     !(r.measuredAtMs>=start&&r.measuredAtMs<=t&&r.kw>=0.5)||p.emergencyInFlight||p.emergencyHeld())return false;
  if(!p.config.wallboxBatteryControl)return true;
  const grant=p.wallboxMonitor?.decision?.();
  return grant?.earned===true&&grant.start===start&&t<grant.until;
}
function profitable(s,q,t){
  if(q?.key!==s.key||!(q.at<=t&&t-q.at<900000&&t<q.until)||!Number.isFinite(q.buy))return false;
  const sale=q.slots.find(x=>x.at===t-t%HALF);
  return Number.isFinite(sale?.price)&&sale.price>q.buy/s.eta+s.margin+1e-9;
}
// The price sensor has its own cache. It cannot authorise an export.
function price(p,state,t){
  let c=p.config;
  if(!holiday.selected(c,t)&&c.eveningImportTariff&&c.eveningAgileExportTariff){
    c={eveningImportTariff:c.eveningImportTariff,eveningAgileExportTariff:c.eveningAgileExportTariff,
       eveningEfficiencyPercent:c.eveningEfficiencyPercent,eveningProfitMarginPence:c.eveningProfitMarginPence};
  }
  const s=holiday.priceSettings({config:c,applianceControl:p.applianceControl},t);
  const cached=p.holidayPrices;
  if(cached?.key===s.key&&cached.at<=t&&t-cached.at<600000&&t<cached.until)state.quote=cached;
  if(!state.pending&&t>=state.retry&&(state.quote?.key!==s.key||t-state.quote.at>=600000||t>=state.quote.until)){
    state.retry=t+120000;
    state.pending=holiday.loadPrices(s,t).then(q=>{state.quote=q;},()=>{state.quote=null;})
      .finally(()=>{state.pending=null;});
  }
  return profitable(s,state.quote,t);
}
function switchTrip(p,file,on,t){
  const c=p.config;
  if(c.holidayEnabled!==true)throw Error('Enable Holiday Mode in GivHome first');
  const range=dates.range(c);
  if(on){
    holiday.limits(c);
    if(t>=range.end||!p.enableReadOnlyPolling||!p.applianceControl.masterGateSatisfied||
      !p.applianceControl.features.cheapOvernightCharging||!p.isChAioProfile()||p.controlStorageFault||
      p.emergencyHeld()||p.emergencyInFlight||Intl.DateTimeFormat().resolvedOptions().timeZone!=='Europe/London')
      throw Error('Check Holiday Mode settings and return time');
  }
  const next={...range,on};
  fs.writeFileSync(file+'.new',JSON.stringify(next),{mode:0o600});
  fs.renameSync(file+'.new',file);
  holiday.override(c,next);
  // The normal loop owns planning and checks all guards again before a write.
  if(!on)void holiday.supervise(p).catch(()=>p.log.warn('Holiday Mode stop awaiting normal supervision'));
}
function install(p,plugin,platform){
  const c=p.config,api=p.api,C=p.Characteristic,S=p.Service;
  const desired=new Map();
  const id=name=>api.hap.uuid.generate('givhome:trip:'+p.chargeTargetIdentity+':'+name);
  for(const title of titles)if(c['show'+title.replaceAll(' ','')+'Tile']===true)desired.set(id(title),title);
  const removed=p.accessories.filter(a=>a.context?.givHomeTile&&!desired.has(a.UUID));
  if(removed.length){
    api.unregisterPlatformAccessories(plugin,platform,removed);
    p.accessories=p.accessories.filter(a=>!removed.includes(a));
    for(const a of removed)p.accessoryByUUID.delete(a.UUID);
  }
  let file;
  if(c.holidayEnabled===true||c.showHolidayModeTile===true){
    file=path.join(p.getStoragePath(),id(titles[0])+'.holiday.json');
    try{
      const saved=JSON.parse(fs.readFileSync(file,'utf8'));
      if(typeof saved.on==='boolean')holiday.override(c,saved);
    }catch(e){
      if(e.code!=='ENOENT'){
        p.log.warn('Holiday Mode override unreadable. Check your dates.');
        try{holiday.override(c,{...dates.range(c),on:false});}catch{}
      }
    }
  }
  if(!desired.size)return;
  const state={retry:0},updates=[],created=[];
  // When battery control is off, keep joined sessions separate from control inputs.
  async function observe(t){
    if(!p.enableReadOnlyPolling||!c.showFreeElectricityTile||p.powerUpFeed||state.closed||
        state.checking||state.next>t||!p.applianceControl.octopusApiKey||!p.applianceControl.octopusAccountNumber)return;
    state.feed??=require('./power-up').createFeed(p,{end:Infinity});
    state.checking=true;
    state.next=t+120000;
    try{
      const o=p.octopusState;
      const token=p.applianceControl.features.octopusSmartWindows?
        (t-o.tokenRetrievedAt<55*60000&&o.token):await p.getOctopusToken();
      if(token&&!state.closed)await state.feed.refresh(token);
    }catch{state.feed.stop();state.feed=null;}
    finally{state.checking=false;}
  }
  const read=[
    t=>holiday.selected(c,t),
    t=>free((p.powerUpFeed||state.feed)?.snapshot(),t),
    t=>smart(p,t),
    t=>price(p,state,t)
  ];
  for(const [uuid,title] of desired){
    let a=p.accessoryByUUID.get(uuid);
    if(!a){
      a=new api.platformAccessory(title,uuid);
      p.accessories.push(a);
      p.accessoryByUUID.set(uuid,a);
      created.push(a);
    }
    a.context.givHomeTile=title;
    a.getService(S.AccessoryInformation).setCharacteristic(C.Manufacturer,'Kernowek Consulting')
      .setCharacteristic(C.Model,'GivHome '+title).setCharacteristic(C.SerialNumber,uuid);
    const i=titles.indexOf(title),type=i?S.OccupancySensor:S.Switch,key=i?C.OccupancyDetected:C.On;
    const service=a.getService(type)||a.addService(type,title);
    const ch=service.getCharacteristic(key);
    const value=()=>{
      try{const active=read[i](Date.now());return i?Number(active):active;}
      catch{return i?0:false;}
    };
    ch.onGet(value);
    if(!i)ch.onSet(on=>{switchTrip(p,file,Boolean(on),Date.now());});
    updates.push(()=>{const v=value();if(ch.value!==v)service.updateCharacteristic(key,v);});
  }
  if(created.length)api.registerPlatformAccessories(plugin,platform,created);
  function tick(){
    void observe(Date.now());
    for(const update of updates)update();
  }
  updates.forEach(update=>update());
  const timer=setInterval(tick,5000);
  timer.unref();
  api.on('shutdown',()=>{state.closed=true;clearInterval(timer);state.feed?.stop();});
}
module.exports={install,free,smart,profitable,switchTrip};
