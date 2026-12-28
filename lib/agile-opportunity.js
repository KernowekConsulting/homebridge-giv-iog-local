'use strict';
// Pure planning in AC kWh and p/kWh. No tariff fetches, timers or writes.
const MIN=60000, HALF=30*MIN, HOUR=60*MIN;
const mean=xs=>xs.reduce((sum,x)=>sum+x,0)/xs.length;
const median=xs=>xs.slice().sort((a,b)=>a-b)[Math.floor(xs.length/2)];
const clock=t=>{const d=new Date(t);return 2*d.getHours()+Math.floor(d.getMinutes()/30);};

// Only keep complete-enough past half-hours. One vote per minute, then one
// vote per day, so a fast polling day cannot dominate a slow one.
function observe(memory,t,watts){
  if(!Number.isSafeInteger(t)||!Number.isFinite(watts)||watts<0||watts>100000||t<=memory.last)return;
  const at=t-t%HALF,minute=t-t%MIN;
  memory.recent=(memory.recent||[]).filter(x=>x.at>t-HOUR&&x.at!==minute);
  memory.recent.push({at:minute,kw:watts/1000});
  memory.previous=memory.last;
  memory.last=t;
  if(memory.half===at)return false;
  const previous=memory.recent.filter(x=>x.at>=at-HALF&&x.at<at);
  memory.half=at;
  memory.history=(memory.history||[]).filter(x=>x.at<at&&x.at>=at-14*24*HOUR);
  if(previous.length<24)return false;
  memory.history.push({at:at-HALF,kw:mean(previous.map(x=>x.kw))});
  return true;
}

function forecast(memory,now,slots){
  const last=memory.recent?.filter(x=>x.at<=now&&x.at>now-HOUR)||[];
  if(!last.length||!(memory.last<=now&&now-memory.last<MIN))throw Error('No fresh demand');
  const recent=last.filter(x=>x.at>now-5*MIN).map(x=>x.kw);
  const live=last.at(-1).kw, short=mean(recent), base=median(last.map(x=>x.kw));
  // New load gets an immediate veto. Sustained changes also shift the rest
  // of the evening. Isolated short peaks decay as observations replace them.
  const lastQuarter=last.filter(x=>x.at>now-15*MIN);
  // Once the change persists through a majority of a quarter hour,
  // yesterday and the previous hour both become poor anchors.
  const shift=lastQuarter.length>=8?median(lastQuarter.map(x=>x.kw)):base;
  const anchor=(short+shift)/2;
  const history=memory.history||[];
  return slots.map((row,i)=>{
    const past=history.filter(x=>x.at+HALF<=now&&x.at>=now-14*24*HOUR&&clock(x.at)===clock(row.a)).map(x=>x.kw);
    const typical=past.length?median(past):anchor;
    const deviation=past.length?median(past.map(x=>Math.abs(x-typical))):0;
    const gap=Math.abs(typical-anchor);
    const weight=(past.length/(past.length+4))/(1+gap/(Math.min(anchor,typical)+deviation+.1));
    const estimate=anchor+(typical-anchor)*weight;
    const kw=i===0?Math.max(live,short):estimate;
    return {...row,kw,upper:Math.max(kw,short,estimate+deviation,estimate+Math.abs(short-shift)/2)};
  });
}

// Reproduce the normal evening eligibility steps for each counterfactual.
// Count imports when storage runs out, then value remaining usable energy
// once at its overnight AC replacement rate. Never assume a future refill.
function eveningValue(s,rows,energy,field){
  let value=0;
  const unit=s.capacity*Math.sqrt(s.eta)/100;
  const available=()=>Math.max(0,energy-s.eco*unit);
  const consume=load=>{
    const supplied=Math.min(available(),load);
    energy-=supplied;
    value-=(load-supplied)*s.peak;
  };
  for(const r of rows){
    let at=Math.max(s.evening,r.a);
    if(at>=r.b)continue;
    const until=Math.min(s.night,r.b)-2*MIN;
    const better=rows.reduce((n,q)=>n+(q.a>=r.b&&q.price>r.price?Math.max(0,Math.min(q.b,s.night)-q.a-2*MIN):0),0);
    while(at<Math.min(r.b,s.night)){
      const mins=(s.night-at)/MIN;
      const threshold=s.reserve+(Math.ceil(mins/s.step)-1)*s.power*s.step/60/s.capacity*100;
      const soc=Math.floor(energy/unit+1e-8);
      const room=better?Math.floor((soc-s.reserve)*s.capacity/100/s.power*60-better/MIN):Infinity;
      const duration=Math.min(s.step,room,(until-at)/MIN);
      if(mins>=5&&duration>=1&&soc>threshold&&r.price>s.floor){
        const h=duration/60;
        const used=Math.min(Math.max(0,energy-s.eveningFloor*unit),s.power*h);
        const load=r[field]*h;
        energy-=used;
        value+=Math.max(0,used-load)*r.price;
        consume(Math.max(0,load-used));
        at+=duration*MIN;
      }else{
        const h=Math.min(MIN,r.b-at,s.night-at);
        consume(r[field]*h/HOUR);
        at+=h;
      }
    }
  }
  return value+available()*s.replace;
}

// Aggressive can always use a safer surplus sale if the extra volume
// would cost more than it earns. Never upgrade a running Standard sale.
function plan(s,rows,now,soc,running=false){
  const candidate=evaluate(s,rows,now,soc,running);
  if(s.mode!=='aggressive'||candidate.end||s.cold||
     !(rows[0]?.price>s.peak+s.margin))return candidate;
  const spare=evaluate({...s,mode:'standard'},rows,now,soc,running);
  return spare.end?spare:candidate;
}
function evaluate(s,rows,now,soc,running){
  const row=rows[0];
  if(!row||!(row.a<=now&&now<row.b)||![soc,s.capacity,s.power,s.peak,s.floor,s.eta,s.reserve,
    s.eveningFloor,s.eco,s.step,s.replace,s.evening,s.night,s.margin,now].every(Number.isFinite)||
    !(s.eta>0&&s.eta<=1&&s.step>=1&&s.capacity>0&&s.power>0&&s.reserve>=s.eveningFloor&&
      s.eveningFloor>=s.eco&&s.eco>=0&&soc<=100&&now<s.evening&&s.evening<s.night&&s.night-now<=24*HOUR)||
    rows.some((r,i)=>![r.price,r.kw,r.upper,r.a,r.b].every(Number.isFinite)||r.kw<0||r.upper<r.kw||
      r.b-r.a!==HALF||r.a%HALF||(i&&rows[i-1].b!==r.a))||rows.at(-1).b!==s.night)
    return {reason:'incomplete inputs'};
  if(row.price<=s.floor+1e-9)return {reason:'below Profit Guard'};
  // Aggressive falls back to surplus-only planning below the avoided import price.
  const surplusOnly=s.mode==='standard'||row.price<=s.peak+s.margin+1e-9;
  if((!s.mode||s.cold)&&surplusOnly)return {reason:'keep for home'};
  if(row.kw>=s.power)return {reason:'no export headroom'};
  const unit=s.capacity*Math.sqrt(s.eta)/100;
  const energy=soc*unit;
  // Keep battery energy for every better sale plus the intervening demand.
  // No assumed Venus output and no future solar or Power Up credit.
  let hold=0,needed=0;
  for(let i=1;i<rows.length;i++){
    const r=rows[i];
    if(r.price>row.price){
      needed+=s.power*(HALF-2*MIN)/HOUR;
      hold=needed;
      needed+=r.upper*2*MIN/HOUR;
    }else needed+=r.upper*HALF/HOUR;
  }
  if(surplusOnly){
    // Set aside the high demand estimate right through to Cheap Overnight.
    // A verified booking can free some of the *later sale* allowance only.
    // The house must still be covered if the entire refill disappears.
    hold=rows.reduce((n,r)=>n+r.upper*(r.b-Math.max(now,r.a))/HOUR,0);
    let before=0,after=0;
    for(const r of rows.slice(1)){
      if(r.price<=row.price)continue;
      const extra=Math.max(0,s.power-r.upper)*(HALF-2*MIN)/HOUR;
      if(s.refill&&r.a>=s.refill.end)after+=extra;
      else before+=extra;
    }
    const refill=s.refill?s.refill.kw*s.eta*(s.refill.end-s.refill.start-5*MIN)/HOUR:0;
    hold+=before+Math.max(0,after-refill);
    if(s.refill)hold=Math.max(hold,(100-s.reserve)*unit-refill);
  }
  const cap=Math.min(row.b,s.evening,s.deadline??Infinity)-2*MIN;
  // Include the residual demand between this sale ending and the next slot.
  const later=rows.some(r=>r.price>row.price);
  const allowed=energy-s.reserve*unit-hold;
  let stop=Math.floor(Math.min(cap,now+allowed/s.power*HOUR)/MIN)*MIN;
  if(later&&!surplusOnly){
    if(row.upper>=s.power)return {reason:'demand before higher price'};
    const hours=(allowed-row.upper*(row.b-now)/HOUR)/(s.power-row.upper);
    stop=Math.floor(Math.min(stop,now+hours*HOUR)/MIN)*MIN;
    hold+=row.upper*(row.b-stop)/HOUR;
  }
  const target=Math.ceil(s.reserve+hold/unit-1e-8);
  // The inverter stops at a whole-percent target. Do not schedule a timer
  // that assumes the fraction lost when rounding up is still available.
  stop=Math.min(stop,Math.floor((now+(soc-target)*unit/s.power*HOUR)/MIN)*MIN);
  if(stop-now<MIN||target>=soc)return {reason:'reserve or later opportunity'};
  // A later EEE step can lose its entire allocation when even a short
  // sale drops SOC through its trigger. Price that exposure only when the
  // step is reachable on a low-demand path. No fixed export price trigger.
  // Once committed, recheck marginal profit below. Re-charging the
  // full step against each remaining minute forces an early stop.
  const stepKwh=s.power*s.step/60;
  if(!running)for(const r of rows){
    if(r.b<=s.evening||r.price<=s.floor)continue;
    const steps=Math.floor((s.night-r.b)/MIN/s.step);
    const trigger=s.reserve+steps*stepKwh/s.capacity*100;
    if(soc<=trigger)continue;
    const volume=(s.power-row.kw)*(stop-now)/HOUR;
    const displaced=surplusOnly?s.replace:s.peak;
    const upside=volume*(row.price-Math.max(displaced,r.price)-s.margin);
    if(upside<=stepKwh*(r.price-s.replace))return {reason:'protect evening eligibility'};
  }
  // Test the alternative through the real evening window including the
  // chance that only the first minute of an export is delivered.
  let minimum=Infinity;
  for(const field of ['kw','upper']){
    const demand=rows.reduce((sum,r)=>sum+r[field]*Math.max(0,Math.min(r.b,s.evening)-Math.max(now,r.a))/HOUR,0);
    const balance=extra=>{
      const left=energy-demand-extra;
      return eveningValue(s,rows,Math.max(left,s.eco*unit),field)-Math.max(0,s.eco*unit-left)*s.peak;
    };
    const keep=balance(0);
    for(const duration of [MIN,stop-now]){
      const quantity=Math.min(energy-target*unit,s.power*duration/HOUR)-row[field]*duration/HOUR;
      if(quantity<=0)return {reason:'uncertain demand'};
      const gain=quantity*row.price+balance(quantity)-keep;
      if(!(gain>quantity*s.margin+1e-8))return {reason:'later sale at risk'};
      if(duration===stop-now)minimum=Math.min(minimum,gain);
    }
  }
  return {reason:'sell',surplusOnly,at:row.a,end:stop,target,price:row.price,minimumPence:minimum,
    expectedKwh:(s.power-row.kw)*(stop-now)/HOUR,loadKw:row.kw};
}
// In flight the physical target is binding. A fresh start test assumes
// another complete first minute and can oscillate as integer SOC ticks.
// Only change a running plan when the live evidence changes its economics.
function review(s,rows,t,soc,active){
  const row=rows[0];
  if(!row||row.price!==active.price||row.kw>=s.power||soc<=active.target||
    t>=active.end||active.end>Math.min(row.b,s.evening,s.deadline??Infinity)-2*MIN)return false;
  if(active.surplusOnly===false&&row.price<=s.peak+s.margin)return false;
  if(active.end-t<=MIN)return true;
  const unit=s.capacity*Math.sqrt(s.eta)/100;
  const revised=plan(active.surplusOnly?{...s,mode:'standard'}:s,rows,t,soc,true);
  if(revised.end){
    return revised.target<=active.target+1&&revised.end+MIN+unit*HOUR/s.power>=active.end;
  }
  if(revised.reason!=='reserve or later opportunity')return false;
  return (soc-active.target)*unit<=unit+s.power*MIN/HOUR;
}
module.exports={observe,forecast,plan,review,MIN,HALF,HOUR};
