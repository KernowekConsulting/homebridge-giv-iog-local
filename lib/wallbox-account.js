'use strict';
// GivHome-only credentials. No password, e-mail or token enters plugin config.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const WEEK=7*86400000;
function account(root,serial){
 if(!root||typeof serial!=='string'||!serial.trim())throw Error('missing-site');
 const key=crypto.createHash('sha256').update(serial.trim().toUpperCase()).digest('hex');
 const file=path.join(root,'.givhome-wallbox-'+key+'.json');
 function load(){
  let fd;
  try{
   fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   const s=fs.fstatSync(fd);
   if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.size>16384)throw Error('unsafe-storage');
   const value=JSON.parse(fs.readFileSync(fd,'utf8'));
   if(!Number.isSafeInteger(value.end)||!Number.isSafeInteger(value.chargerId)||value.chargerId<=0||
     typeof value.generation!=='string'||!value.generation)throw Error('invalid-record');
   return value;
  }catch(e){if(e.code==='ENOENT')return null;throw e}
  finally{if(fd!==undefined)fs.closeSync(fd)}
 }
 function save(value){
  const tmp=file+'.'+crypto.randomUUID();
  try{
   fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});
   fs.renameSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true})}
 }
 function remove(){fs.rmSync(file,{force:true})}
 function current(now=Date.now()){
  const v=load();
  if(v&&now>=v.end){remove();return null}
  return v;
 }
 return {save,current,remove};
}
function tokens(a,now){
 if(typeof a?.token!=='string'||!a.token||typeof a.refresh_token!=='string'||!a.refresh_token||
   !Number.isFinite(a.ttl)||a.ttl<=now)throw Error('invalid-session');
 return {token:a.token,refresh:a.refresh_token,ttl:a.ttl};
}
async function authenticate({email,password},request=globalThis.fetch){
 if(typeof email!=='string'||!email.includes('@')||email.includes(':')||typeof password!=='string'||!password)throw Error('missing');
 const signal=AbortSignal.timeout(18000);
 async function get(url,headers){
  const res=await request(url,{method:'GET',headers,redirect:'error',signal});
  if(!res.ok)throw Error('unavailable');
  return res.json();
 }
 const auth=await get('https://user-api.wall-box.com/users/signin',{Partner:'wallbox',
   Authorization:'Basic '+Buffer.from(email.trim()+':'+password).toString('base64')});
 const session=tokens(auth.data.attributes,Date.now());
 const headers={Authorization:'Bearer '+session.token};
 const result=await get('https://api.wall-box.com/v3/chargers/groups',headers);
 const ids=new Set(result.result.groups.flatMap(g=>g.chargers.map(c=>String(c.id))));
 const [id]=ids;
 if(ids.size!==1||!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(Number(id)))return null;
 const d=await get('https://api.wall-box.com/chargers/status/'+id,headers);
 if((d.charger_id!=null&&String(d.charger_id)!==id)||!/^\d+$/.test(String(d.status_id)))throw Error('charger');
 return {...session,chargerId:Number(id),generation:crypto.randomUUID(),end:Date.now()+WEEK};
}
async function session(store,generation,clock,get){
 let v=store.current(clock());
 if(!v||v.generation!==generation)throw Error('ended');
 if(clock()+30000>=v.ttl){
  const a=await get('https://user-api.wall-box.com/users/refresh-token',{Partner:'wallbox',Authorization:'Bearer '+v.refresh});
  if(store.current(clock())?.generation!==generation)throw Error('ended');
  v={...v,...tokens(a.data.attributes,clock())};
  store.save(v);
 }
 return {chargerId:v.chargerId,token:v.token,until:Math.min(v.end,v.ttl)};
}
module.exports={account,authenticate,session};
