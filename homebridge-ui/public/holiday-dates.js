'use strict';
(function(){
  const pad=n=>String(n).padStart(2,'0');
  // Old bookings included the whole last day. Convert via calendar arithmetic
  // so even a 23 or 25 hour last day finishes at the following midnight.
  function display(x,last=false){
    if(typeof x!=='string'||!/^20\d\d-\d\d-\d\d$/.test(x))return x;
    const d=new Date(x+'T00:00Z');
    if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==x)return x;
    if(last)d.setUTCDate(d.getUTCDate()+1);
    return '00:00 '+pad(d.getUTCDate())+'/'+pad(d.getUTCMonth()+1)+'/'+d.getUTCFullYear();
  }
  const uk=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  function parse(x,last){
    const value=display(x,last);
    const m=/^(\d\d):(\d\d) (\d\d)\/(\d\d)\/(20\d\d|2100)$/.exec(value);
    const label=last?'Return':'Departure';
    if(!m)throw Error(label+' needs a time and date, for example 10:30 06/01/2027.');
    const [,h,i,d,mo,y]=m,utc=Date.UTC(+y,mo-1,+d,+h,+i);
    const choices=[utc,utc-3600000].filter(t=>{
      const f=Object.fromEntries(uk.formatToParts(t).map(p=>[p.type,p.value]));
      return f.day===d&&f.month===mo&&f.year===y&&f.hour===h&&f.minute===i;
    });
    if(choices.length!==1)throw Error('Check '+label.toLowerCase()+'. Use a valid UK time and avoid the hour the clocks change.');
    return choices[0];
  }
  function range(c){
    const start=parse(c.holidayFrom,false),end=parse(c.holidayThrough,true);
    if(end<=start)throw Error('Return must be after departure.');
    return {start,end};
  }
  if(typeof module!=='undefined')module.exports={display,range};
  else window.GivHomeDates={display,range};
})();
