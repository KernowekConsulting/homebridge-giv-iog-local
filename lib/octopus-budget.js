'use strict';

// Public tariff reads have their own failure budget. No account data or decisions
// are cached here. Only simultaneous, identical URLs can share a response body.
const clients=new WeakMap();
function retryDelay(response,body,now=Date.now()){
  const value=response?.headers?.get?.('retry-after')?.trim();
  if(value){
    const ms=/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-now;
    if(Number.isFinite(ms)&&ms>0)return ms;
  }
  return response?.status===429||body?.errors?.some?.(e=>e?.extensions?.errorCode==='KT-CT-1199')?3600000:0;
}
async function tariff(request,url){
  let client=clients.get(request);
  if(!client){client={until:0,pending:new Map()};clients.set(request,client);}
  if(Date.now()<client.until)throw Error('Octopus tariff retry deferred');
  if(client.pending.has(url))return client.pending.get(url);
  const job=(async()=>{
    const r=await request(url,{signal:AbortSignal.timeout(6000),headers:{Accept:'application/json'},redirect:'error'});
    if(!r.ok){
      const delay=retryDelay(r);
      if(delay)client.until=Math.max(client.until,Date.now()+delay);
      throw Error('Octopus HTTP '+r.status);
    }
    return r.json();
  })();
  client.pending.set(url,job);
  try{return await job;}finally{client.pending.delete(url);}
}
module.exports={retryDelay,tariff};
