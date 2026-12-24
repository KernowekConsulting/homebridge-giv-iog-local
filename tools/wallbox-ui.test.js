'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {account}=require('../lib/wallbox-account');
const {register}=require('../homebridge-ui/wallbox');
function rig(t,opts={}){
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'wb-ui-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const config=path.join(dir,'config.json');
 const raw=JSON.stringify({platforms:[{platform:'GivHomeModbus',inverterSerial:'fixture',enableApplianceControl:true,applianceControlAcknowledgement:'ENABLE_GIVHOME_APPLIANCE_CONTROL',enableOctopusSmartWindows:true,enableIogEvidenceMvp:true,enableEvSmartWindowBatteryProtection:true,iogHomeBatteryProtectionMode:'charge',wallboxBatteryControl:true,iogCtIncludesEv:true,octopusApiKey:'fake',octopusAccountNumber:'fake'}]});
 fs.writeFileSync(config,raw);let send;const calls=[];
 register({homebridgeConfigPath:config,homebridgeStoragePath:dir,onRequest(route,fn){assert.equal(route,'/wallbox/control');send=fn}},async(url,o)=>{
  calls.push([url,o.method,o.redirect]);
  if(opts.error)throw Error('private-password');
  if(url.endsWith('signin'))return Response.json({data:{attributes:{token:'secret-token',refresh_token:'secret-refresh',ttl:Date.now()+500000}}});
  if(url.endsWith('groups'))return Response.json({result:{groups:[{chargers:opts.multiple?[{id:1},{id:2}]:[{id:1}]}]}});
  return Response.json({charger_id:opts.mismatch?2:1,status_id:164});
 });
 return {calls,dir,send,connect:()=>send({action:'connect',email:'a@b.invalid',password:'private-password'}),config,raw,store:account(dir,'fixture')};
}
test('UI-only setup saves tokens privately, leaves config untouched, reconnects and disconnects',async t=>{
 const r=rig(t);assert.equal((await r.send({action:'status'})).state,'off');assert.equal(r.calls.length,0);
 const v=await r.connect();assert.deepEqual(Object.keys(v).sort(),['state']);assert.equal(v.state,'connected');
 assert.equal(r.calls.length,3);assert(r.calls.every(([,method,redirect])=>method==='GET'&&redirect==='error'));
 assert.equal(fs.readFileSync(r.config,'utf8'),r.raw);
 const file=path.join(r.dir,fs.readdirSync(r.dir).find(f=>f.startsWith('.givhome')));
 assert.equal(fs.statSync(file).mode&511,384);assert(!/private-password|a@b/.test(fs.readFileSync(file,'utf8')));
 assert.equal((await r.send({action:'status'})).state,'connected');assert.equal(r.calls.length,3);
 assert.equal((await r.send({action:'disconnect'})).state,'off');assert(!fs.existsSync(file));
 await r.connect();assert.equal(r.store.current(Date.now()+8*86400000).control,true);assert(fs.existsSync(file));
});
for(const key of ['error','multiple','mismatch'])test('UI rejects '+key+' without retaining credentials or leaking errors',async t=>{
 const r=rig(t,{[key]:true}),v=await r.connect();assert(['selection','failed'].includes(v.state));assert(!JSON.stringify(v).includes('private'));assert.equal(r.store.current(),null);
});
test('disconnect during refresh prevents recreating credentials',async t=>{
 const r=rig(t);await r.connect();const v=r.store.current();
 await assert.rejects(require('../lib/wallbox-account').session(r.store,v.generation,()=>v.ttl,async()=>{
  r.store.remove();return {data:{attributes:{token:'new',refresh_token:'rotated',ttl:v.ttl+60000}}};
 }));
 assert.equal(r.store.current(),null);
});
for(const secure of [false,true])test('plugin tab private entry with secure context '+secure,async()=>{
 const els={},calls=[];const window={isSecureContext:secure},getElementById=id=>els[id]??={checkValidity:()=>true};
 const homebridge={request:async(route,p)=>{calls.push(p.action);return {state:p.action==='connect'?'connected':'off',end:Date.now()}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../homebridge-ui/public/wallbox-ui.js'),'utf8'),{window,document:{getElementById},homebridge});
 const ui=window.GivHomeWallbox.mount();assert.equal(calls.length,0);ui.show(true);await new Promise(r=>setImmediate(r));
 assert.equal(els['wallbox-login'].hidden,false);assert.equal(els['wallbox-password'].disabled,!secure);
 if(secure){els['wallbox-show'].onclick();assert.equal(els['wallbox-password'].type,'text');els['wallbox-show'].onclick();assert.equal(els['wallbox-password'].type,'password')}els['wallbox-password'].value='private';els['wallbox-email'].value='a@b.test';
 await els['wallbox-connect'].onclick();assert.deepEqual(calls,secure?['status','connect']:['status']);
 if(secure){assert.equal(els['wallbox-password'].value,'');await els['wallbox-disconnect'].onclick();assert.equal(calls.at(-1),'disconnect')}
 ui.show(false);assert.equal(els['wallbox-password'].value,'');
});
