'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ChargingPolicy}=require('../lib/marstek/charging-policy');
const {clockWindow}=require('../lib/marstek/clock-window');
const {ShadowService}=require('../lib/marstek/shadow-service');
const {ShadowJournal,verifyObservation}=require('../lib/marstek/shadow-journal');
const {testGateway}=require('../lib/marstek/gateway-diagnostics');
function sample(context={}){return {nowMs:10000,gateway:{observedAtMs:10000,gridExportW:-2000,aioDischargeW:-1000},venus:{observedAtMs:10000,socPercent:50,acDischargeW:0,acDirectionQualified:true},context:{overnightEnabled:true,nightActive:true,nightEndAtMs:40000,nightTargetSoc:100,...context}};}
function advance(s,ms=2000){s.nowMs+=ms;s.gateway.observedAtMs=s.nowMs;s.venus.observedAtMs=s.nowMs;return s;}
test('night charging ramps towards input ceiling independently of 800 W output limit',()=>{const p=new ChargingPolicy(),s=sample();let r;for(let i=0;i<12;i++){r=p.step(s);advance(s);}assert.equal(r.powerW,-2500);assert.equal(r.source,'overnight');assert.equal(r.targetSoc,100);});
test('Night Target wins overlap, IOG target takes over after night',()=>{const p=new ChargingPolicy(),s=sample({nightTargetSoc:70,iogEnabled:true,iogFresh:true,iogFetchedAtMs:10000,iogActive:true,iogMode:'charge',iogTargetSoc:90,iogEndAtMs:50000});assert.equal(p.step(s).targetSoc,70);advance(s);s.context.nightActive=false;assert.equal(p.step(s).targetSoc,90);});
test('target reached holds through same occurrence, changed preference can request more',()=>{const p=new ChargingPolicy(),s=sample({nightTargetSoc:60});s.venus.socPercent=60;assert.equal(p.step(s).reason,'target-reached-protected');advance(s);s.venus.socPercent=59;assert.equal(p.step(s).powerW,0);advance(s);s.context.nightTargetSoc=80;assert.ok(p.step(s).powerW<0);});
test('night end, cancellation and fresh window are distinct',()=>{const p=new ChargingPolicy(),s=sample({nightSuppressed:true,iogEnabled:true,iogActive:true});assert.equal(p.step(s).reason,'overnight-occurrence-stopped');s.context.nightSuppressed=false;advance(s);assert.ok(p.step(s).powerW<0);advance(s);s.context.nightActive=false;s.context.iogEnabled=false;s.gateway.aioDischargeW=0;assert.ok(p.step(s).powerW>=0);});
test('IOG cannot discharge at target and does not renew from stale Octopus data',()=>{const s=sample({nightActive:false,iogEnabled:true,iogFresh:true,iogFetchedAtMs:10000,iogActive:true,iogMode:'charge',iogTargetSoc:50,iogEndAtMs:50000});const p=new ChargingPolicy();assert.equal(p.step(s).powerW,0);s.venus.socPercent=40;advance(s);s.context.iogFresh=false;assert.equal(p.step(s).reason,'iog-data-stale');});
test('fresh dispatch extension may extend intent; stopped dispatch stays suppressed',()=>{const p=new ChargingPolicy(),s=sample({nightActive:false,iogEnabled:true,iogFresh:true,iogFetchedAtMs:10000,iogActive:true,iogMode:'charge',iogTargetSoc:100,iogEndAtMs:11000});assert.equal(p.step(s).leaseUntilMs,11000);advance(s);s.context.iogEndAtMs=30000;s.context.iogFetchedAtMs=s.nowMs;assert.equal(p.step(s).leaseUntilMs,19000);s.context.iogSuppressed=true;assert.equal(p.step(advance(s)).reason,'iog-occurrence-stopped');});
for(const mode of ['pauseCharge','pauseDischarge','pauseBoth'])test('IOG '+mode+' honours explicit direction choices',()=>{const s=sample({nightActive:false,iogEnabled:true,iogFresh:true,iogFetchedAtMs:10000,iogActive:true,iogMode:mode,iogEndAtMs:50000});s.gateway.aioDischargeW=0;const r=new ChargingPolicy().step(s);if(mode==='pauseCharge'||mode==='pauseBoth')assert.ok(r.powerW>=0);if(mode==='pauseDischarge'||mode==='pauseBoth')assert.ok(r.powerW<=0);});
for(const [label,change] of [['stale',s=>s.venus.observedAtMs=0],['AIO supplying charge',s=>s.gateway.aioDischargeW=1000],['stop',s=>s.context.emergencyStop=true],['hold',s=>s.context.automationHold=true],['bad target',s=>s.context.nightTargetSoc=101],['ended',s=>s.context.nightEndAtMs=9000],['AC unverified',s=>s.venus.acDirectionQualified=false]])test('charging fails closed: '+label,()=>{const s=sample();change(s);assert.equal(new ChargingPolicy().step(s).powerW,0);});
test('duplicates never renew charging intent and clock regression stops it',()=>{const p=new ChargingPolicy(),s=sample(),r=p.step(s);s.nowMs++;assert.equal(p.step(s).leaseUntilMs,r.leaseUntilMs);s.gateway.observedAtMs--;assert.equal(p.step(s).reason,'time-regression');});
test('installation clock windows handle midnight and UK DST in both repeated hours',()=>{
 for(const instant of ['2026-01-02T01:00:00Z','2026-10-25T00:30:00Z','2026-10-25T01:30:00Z','2026-03-29T01:30:00Z'])assert.equal(clockWindow(Date.parse(instant),'23:30','05:30').active,true);
 assert.equal(clockWindow(Date.parse('2026-06-01T04:30:00Z'),'23:30','05:30').active,false);
 const w=clockWindow(Date.parse('2026-03-29T00:30:00Z'),'23:30','05:30');assert.equal(new Date(w.endAtMs).toISOString(),'2026-03-29T04:30:00.000Z');
 assert.equal(clockWindow(Date.parse('2026-10-25T00:30:00Z'),'23:30','05:30').occurrenceId,clockWindow(Date.parse('2026-10-25T01:30:00Z'),'23:30','05:30').occurrenceId);
 assert.throws(()=>clockWindow(0,'24:00','05:30'));assert.throws(()=>clockWindow(0,'01:00','01:00'));assert.throws(()=>clockWindow(0,'01:00','02:00','invalid-zone'));
});
function storage(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'givhome-shadow-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('journal recovery is identity-bound and never replays intent',t=>{const file=path.join(storage(t),'journal.json'),j=new ShadowJournal(file,'gw:venus'),r=new ChargingPolicy().step(sample());j.record(r,10000);assert.equal(new ShadowJournal(file,'gw:venus').sequence,1);assert.throws(()=>new ShadowJournal(file,'wrong'));fs.writeFileSync(file,'broken');assert.throws(()=>new ShadowJournal(file,'gw:venus'));});
test('persist failure prevents a successful proposal receipt',async t=>{const s=sample(),service=new ShadowService({readGateway:async()=>s.gateway,readVenus:async()=>s.venus,contextProvider:()=>s.context,now:()=>10000,journal:{record(){throw Error('disk full');}}});await service.tick();assert.equal(service.lastResult.request.reason,'journal-failure');assert.equal(service.lastResult.request.powerW,0);service.stop();});
test('acknowledgement is insufficient; verification requires correct fresh AC observation',()=>{const intent={identity:'v',recordedAtMs:10000,request:{powerW:-1000,leaseUntilMs:17000}};assert.equal(verifyObservation(intent,{identity:'v',observedAtMs:10001,acDischargeW:0,ack:true},10002).verified,false);assert.equal(verifyObservation(intent,{identity:'v',observedAtMs:10001,acDischargeW:-990},10002).verified,true);assert.equal(verifyObservation(intent,{identity:'wrong',observedAtMs:10001,acDischargeW:-1000},10002).verified,false);assert.equal(verifyObservation(intent,{identity:'v',observedAtMs:10001,acDischargeW:-1000},18000).verified,false);});
test('one in-flight sample cycle; slow sources stop intent and late results cannot revive it',async()=>{let release,calls=0;const wait=new Promise(r=>release=r),s=sample();const service=new ShadowService({readGateway:async()=>{calls++;await wait;return s.gateway;},readVenus:async()=>s.venus,contextProvider:()=>s.context,now:()=>10000,deadlineMs:15});const a=service.tick(),b=service.tick();assert.equal(a,b);await new Promise(r=>setTimeout(r,25));assert.equal(service.lastResult.request.reason,'collection-timeout');release();await a;assert.equal(calls,1);assert.equal(service.lastResult.request.powerW,0);service.stop();});
test('stop invalidates pending work before it can publish',async()=>{let release;const wait=new Promise(r=>release=r),s=sample();const service=new ShadowService({readGateway:async()=>{await wait;return s.gateway;},readVenus:async()=>s.venus,now:()=>10000});const tick=service.tick();service.stop();release();await tick;assert.equal(service.lastResult,null);});
test('read-only diagnostic test verifies serial, reports data, and rejects public destinations',async()=>{const payload={marstekGatewayHost:'192.168.0.103',marstekGatewaySerial:'GW2412G068'},read=async()=>({serial:'GW2412G068',observedAtMs:1,onlineCount:1});assert.equal((await testGateway(payload,{read})).verified,true);await assert.rejects(testGateway({...payload,marstekGatewayHost:'8.8.8.8'},{read}),/private/);await assert.rejects(testGateway(payload,{read:async()=>({serial:'wrong'})}),/identity/);});
test('delayed lossy plant reaches 100% overnight and a lower Night Target holds',()=>{const {simulateCharging}=require('./marstek-charging-sim');const full=simulateCharging();assert.equal(full.metrics.finalSoc,100);assert.ok(full.metrics.firstTargetSecond>6000&&full.metrics.firstTargetSecond<15000);const lower=simulateCharging({targetSoc:70});assert.ok(lower.metrics.finalSoc>=70&&lower.metrics.finalSoc<71);assert.equal(lower.metrics.maxRequestedChargeW,2500);});
test('short IOG window buys energy without promising a full battery, then returns to Eco support',()=>{const {simulateCharging}=require('./marstek-charging-sim');const r=simulateCharging({iog:true,seconds:2400,windowSeconds:1800});assert.ok(r.metrics.acChargeKWh>1&&r.metrics.acChargeKWh<1.4);assert.ok(r.series.some(x=>x.second>=1800&&x.requestW>=0));});
test('delayed plant stops charging through stale and repeated observations and can recover',()=>{const {simulateCharging}=require('./marstek-charging-sim');const r=simulateCharging({seconds:900,dropFrom:60,dropUntil:120});assert.ok(Math.abs(r.series.find(x=>x.second===100).venusACW)<1);assert.ok(r.series.find(x=>x.second===200).requestW<0);const repeat=simulateCharging({seconds:120,repeated:true});assert.ok(Math.abs(repeat.metrics.finalACW)<1);const slow=simulateCharging({seconds:120,lagSeconds:8});assert.ok(slow.series.filter(x=>x.second>20).every(x=>x.requestW===0));});
test('an early read failure cannot overlap the still pending other endpoint',async()=>{
 let release,calls=0;const pending=new Promise(resolve=>release=resolve),s=sample();
 const service=new ShadowService({readGateway:async()=>{calls++;throw Error('offline');},readVenus:async()=>{await pending;return s.venus;},now:()=>10000,deadlineMs:20});
 const first=service.tick();await new Promise(resolve=>setTimeout(resolve,5));assert.equal(service.tick(),first);assert.equal(calls,1);
 release();await first;assert.equal(service.lastResult.request.reason,'read-or-context-failure');service.stop();
});
test('real GivModbus and Venus TCP readers feed a persisted shadow charging proposal',async t=>{
 const {createGatewaySimulator}=require('./gateway-simulator'),{createSimulator}=require('./marstek-simulator');
 const {readGateway}=require('../lib/marstek/gateway-meter'),{ReadOnlyModbusTcpClient}=require('../lib/marstek/modbus-tcp');
 const {readSnapshot}=require('../lib/marstek/venus-e3');
 const gatewayRequests=[],venusRequests=[];
 const gateway=createGatewaySimulator({onRequest:r=>gatewayRequests.push(r)}),venus=createSimulator({onRequest:r=>venusRequests.push(r)});
 for(const server of [gateway,venus]){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});t.after(async()=>{server.closeClients();await new Promise(resolve=>server.close(resolve));});}
 const client=new ReadOnlyModbusTcpClient({host:'127.0.0.1',port:venus.address().port});t.after(()=>client.close());
 const journal=new ShadowJournal(path.join(storage(t),'wire.json'),'synthetic-gw:synthetic-venus');
 const service=new ShadowService({journal,readGateway:()=>readGateway({host:'127.0.0.1',port:gateway.address().port,serial:'GW2412G068'}),
  readVenus:async()=>{const {model:m}=await readSnapshot(client);return {observedAtMs:m.observedAtMs,socPercent:m.socPercent,acDischargeW:-m.acSignedW,acDirectionQualified:true};},
  contextProvider:now=>({overnightEnabled:true,nightActive:true,nightTargetSoc:100,nightEndAtMs:now+3600000})});t.after(()=>service.stop());
 await service.tick();assert.equal(service.lastResult.shadowOnly,true);assert.equal(service.lastResult.request.reason,'overnight-charge');assert.ok(service.lastResult.request.powerW<0);assert.equal(journal.sequence,1);
 assert.equal(gatewayRequests.length,3);assert.ok(gatewayRequests.every(r=>r[26]===17&&r[27]===4));assert.ok(venusRequests.length>0&&venusRequests.every(r=>r[7]===3));
});
test('4.1.2 context supplies shared Night Target and separate IOG preferences without device writes',()=>{
 const {GivHomeModbusPlatform}=require('../index');const now=Date.parse('2026-11-04T01:00:00Z');
 const platform={updateIogQualification(){},marstekTransportBusy:GivHomeModbusPlatform.prototype.marstekTransportBusy,config:{},applianceControl:{cheapStart:'23:30',cheapEnd:'05:30',features:{homeBatteryProtectionDuringSmartSlots:true},iogHomeBatteryProtectionMode:'charge',iogChargeTargetSoc:85,octopusPollSeconds:30},
  currentCheapStateForStatusTiles:()=>({smartActive:true,graceActive:false,protectedEnd:new Date(now+1800000)}),occurrenceStopped:()=>false,effectiveOvernightTarget:()=>70,
  octopusState:{lastPollOk:true,lastPollMs:now-1000},emergencyHeld:()=>false};
 const context=GivHomeModbusPlatform.prototype.marstekPolicyContext.call(platform,now);
 assert.equal(context.nightActive,true);assert.equal(context.nightTargetSoc,70);assert.equal(context.iogTargetSoc,85);assert.equal(context.iogActive,true);assert.equal(context.iogFresh,true);
 platform.config.enableCheapOvernightCharging=false;platform.config.marstekAutomationHold=true;platform.emergencyInFlight=true;
 const held=GivHomeModbusPlatform.prototype.marstekPolicyContext.call(platform,now);assert.equal(held.overnightEnabled,false);assert.equal(held.automationHold,true);assert.equal(held.emergencyStop,true);
});


test('a corrupt Local API diagnostic journal is preserved and starts without replaying a request', t => {
 const file = path.join(storage(t), 'journal.json');
 const corrupt = Buffer.alloc(401);
 fs.writeFileSync(file, corrupt);
 assert.throws(() => new ShadowJournal(file, 'gw:venus'), SyntaxError);
 const journal = new ShadowJournal(file, 'gw:venus', { recoverCorrupt: true });
 assert.deepEqual(fs.readFileSync(journal.quarantinedFile), corrupt);
 assert.equal(fs.existsSync(file), false);
 const record = journal.record({ powerW: 0 }, 20000);
 assert.equal(record.sequence, 1);
 assert.equal(new ShadowJournal(file, 'gw:venus').sequence, 1);
 assert.throws(() => new ShadowJournal(file, 'another-gateway', { recoverCorrupt: true }), /identity/);
});
