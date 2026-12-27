'use strict';
function boundary(value,fallback){
  if(value==null)return fallback;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d(?:T.*(?:Z|[+-]\d\d:\d\d))?$/.test(value)||!Number.isFinite(Date.parse(value)))
    throw Error('Invalid date');
  return Date.parse(value);
}
function activePair(data,account,t){
  if(!account||data?.number!==account||!Number.isFinite(t))throw Error('Check account');
  const homes=data.properties.filter(h=>boundary(h.moved_in_at,-Infinity)<=t&&t<boundary(h.moved_out_at,Infinity));
  if(homes.length!==1)throw Error('Select one property');
  const pair={};
  for(const point of homes[0].electricity_meter_points){
    for(const a of point.agreements){
      if(boundary(a.valid_from,Infinity)>t||boundary(a.valid_to,Infinity)<=t)continue;
      const code=a.tariff_code;
      if(typeof point.is_export!=='boolean'||typeof code!=='string'||!/^E-1R-[A-Z0-9-]{2,75}-[A-P]$/.test(code)||
        /OUTGOING|EXPORT/.test(code)!==point.is_export)throw Error('Unsupported tariff');
      const key=point.is_export?'sell':'buy';
      if(pair[key]&&pair[key]!==code)throw Error('Multiple tariffs');
      pair[key]=code;
    }
  }
  if(!pair.buy||!pair.sell||pair.buy.at(-1)!==pair.sell.at(-1))throw Error('No matching pair');
  return pair;
}
async function lookup({account,key},request=fetch){
  account=account.trim().toUpperCase();
  if(!/^A-[A-Z0-9]{5,16}$/.test(account)||!key.trim()||/[:\s]/.test(key.trim()))throw Error('Check details');
  const r=await request('https://api.octopus.energy/v1/accounts/'+account+'/',{
    headers:{Authorization:'Basic '+Buffer.from(key.trim()+':').toString('base64')},
    redirect:'error',signal:AbortSignal.timeout(8000)
  });
  if(!r.ok)throw Error('Account unavailable');
  return activePair(await r.json(),account,Date.now());
}
module.exports={lookup,activePair};
