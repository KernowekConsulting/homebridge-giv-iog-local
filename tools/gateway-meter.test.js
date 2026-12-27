'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {GatewayMeterController:Controller,SimulatedVenusActuator:Actuator}=require('../lib/marstek/meter-controller');
const {readGateway}=require('../lib/marstek/gateway-meter');
const {simulate}=require('./gateway-meter-sim');
const sample=(o={})=>({nowMs:10000,gateway:{observedAtMs:10000,gridExportW:-1000,aioDischargeW:0},venus:{observedAtMs:10000,socPercent:60,acDischargeW:0,acDirectionQualified:true},...o});
test('import and surplus produce bounded opposite requests',()=>{assert.equal(new Controller().step(sample()).powerW,300);const s=sample();s.gateway.gridExportW=1000;assert.equal(new Controller().step(s).powerW,-300);});
test('reserve, ceiling and independent pauses constrain power',()=>{const s=sample();s.venus.socPercent=20;assert.equal(new Controller().step(s).powerW,0);s.venus.socPercent=100;s.gateway.gridExportW=1000;assert.equal(new Controller().step(s).powerW,0);assert.equal(new Controller().step(sample({pauseDischarge:true})).powerW,0);s.venus.socPercent=60;s.pauseCharge=true;assert.equal(new Controller().step(s).powerW,0);});
test('AIO discharge cannot be absorbed and its charging cannot be served',()=>{const s=sample();s.gateway.gridExportW=1000;s.gateway.aioDischargeW=2000;assert.equal(new Controller().step(s).powerW,0);s.gateway.gridExportW=-1000;s.gateway.aioDischargeW=-2000;assert.equal(new Controller().step(s).powerW,0);});
for(const [label,modify] of [['stale',s=>s.gateway.observedAtMs=0],['future',s=>s.venus.observedAtMs=10001],['skew',s=>s.venus.observedAtMs=8500],['NaN',s=>s.gateway.gridExportW=NaN],['direction',s=>s.venus.acDirectionQualified=false],['missing',s=>s.gateway=null],['disabled',s=>s.enabled=false],['emergency',s=>s.emergencyStop=true]])test(label+' halts immediately',()=>{const s=sample();modify(s);const r=new Controller().step(s);assert.equal(r.powerW,0);assert.equal(r.kind,'stop');});
test('duplicates do not ramp or renew leases',()=>{const c=new Controller(),s=sample(),a=c.step(s),b=c.step({...s,nowMs:11000});assert.equal(b.kind,'wait');assert.equal(b.leaseUntilMs,a.leaseUntilMs);s.gateway.observedAtMs=11000;s.venus.observedAtMs=11000;s.nowMs=11000;assert.equal(c.step(s).kind,'request');});
test('out of order telemetry halts',()=>{const c=new Controller();c.step(sample());const s=sample();s.gateway.observedAtMs--;s.nowMs++;assert.equal(c.step(s).reason,'time-regression');});
test('ramping and reversal pass through zero',()=>{const c=new Controller(),s=sample();assert.equal(c.step(s).powerW,300);s.nowMs+=100;s.gateway.observedAtMs+=100;s.venus.observedAtMs+=100;s.venus.acDischargeW=300;assert.equal(c.step(s).powerW,330);s.nowMs+=1000;s.gateway.observedAtMs+=1000;s.venus.observedAtMs+=1000;s.gateway.gridExportW=2000;s.venus.acDischargeW=0;assert.equal(c.step(s).powerW,30);s.nowMs+=1000;s.gateway.observedAtMs+=1000;s.venus.observedAtMs+=1000;assert.equal(c.step(s).powerW,0);});
test('export headroom blocks additional discharge',()=>{const s=sample();s.gateway.gridExportW=6000;s.gateway.aioDischargeW=6000;assert.equal(new Controller({mode:'house-support'}).step(s).powerW,0);});
test('actuator expires on host loss; wait does not extend expiry',()=>{const a=new Actuator(),r=new Controller().step(sample());a.accept(r);assert.equal(a.output(10001),300);a.accept({...r,kind:'wait',leaseUntilMs:999999});assert.equal(a.output(r.leaseUntilMs),0);assert.throws(()=>a.accept({...r,dryRun:false}),/Simulation/);});
test('invalid policies rejected',()=>{for(const o of [{gain:2},{maxDischargeW:9999},{leaseMs:1000},{reserveSoc:100},{mode:'live'},{exportMarginW:-1}])assert.throws(()=>new Controller(o));});
const map=()=>({1700:0,1701:1,1616:65136,1617:20,1618:600,1702:65336,1801:91,1816:65336});
function client(m,change=r=>r){return {async readInputRegisters(base,count){return change({inverterSerial:'GW2412G068',deviceAddress:17,transparentFunction:4,baseRegister:base,values:Array.from({length:count},(_,i)=>m[base+i]??0)});}};}
test('Gateway FC04 reader normalises actual owner single-AIO topology and signs',async()=>{const g=await readGateway({serial:'GW2412G068'},{client:client(map()),now:()=>10000});assert.equal(g.gridExportW,-400);assert.equal(g.aioDischargeW,200);assert.equal(g.units[0].socPercent,91);assert.equal(g.onlineCount,1);assert.equal(new Controller().step(sample({gateway:g})).powerW,200);});
test('dual/triple enum and explicit literal count remain separate',async()=>{for(const n of [2,3]){const m=map();m[1700]=n-1;m[1701]=n;m[1802]=50;m[1803]=60;const g=await readGateway({serial:'GW2412G068'},{client:client(m),now:()=>1});assert.equal(g.units.length,n);}const m=map();m[1700]=1;assert.equal((await readGateway({serial:'GW2412G068',topologyEncoding:'literal-count'},{client:client(m),now:()=>1})).units.length,1);});
test('wrong Gateway identity, topology, SOC and slow reads fail closed',async()=>{await assert.rejects(readGateway({serial:'GW2412G068'},{client:client(map(),r=>({...r,inverterSerial:'CH2344G083'})),now:()=>1}),/mismatch/);const m=map();m[1701]=0;await assert.rejects(readGateway({serial:'GW2412G068'},{client:client(m),now:()=>1}),/topology/);m[1701]=1;m[1801]=101;await assert.rejects(readGateway({serial:'GW2412G068'},{client:client(m),now:()=>1}),/SOC/);let t=0;await assert.rejects(readGateway({serial:'GW2412G068'},{client:client(map()),now:()=>t+=1000}),/span/);});
test('closed loop import/solar converge and modes allocate AIO load explicitly',()=>{assert.equal(simulate().at(-1).venusDischargeW,800);assert.equal(simulate().at(-1).gridExportW,-400);assert.ok(Math.abs(simulate({solarW:2000,loadW:500}).at(-1).gridExportW)<=50);const a=simulate({aioEco:true}).at(-1);assert.equal(a.venusDischargeW,0);assert.equal(a.aioDischargeW,1200);const b=simulate({aioEco:true,mode:'house-support'}).at(-1);assert.equal(b.venusDischargeW,800);assert.equal(b.aioDischargeW,400);assert.equal(b.gridExportW,0);});
test('lost telemetry halts simulated output',()=>{const rows=simulate({dropAt:20});assert.equal(rows.at(-1).venusDischargeW,0);assert.equal(rows.at(-1).reason,'stale-or-future-telemetry');});
test('reserve and pause stop already-running discharge without ramp-down delay',()=>{const c=new Controller(),s=sample();c.step(s);s.nowMs+=1000;s.gateway.observedAtMs+=1000;s.venus.observedAtMs+=1000;s.venus.acDischargeW=300;s.venus.socPercent=20;assert.equal(c.step(s).powerW,0);});
test('after host absence a fresh pair resumes from zero ramp rather than expired intent',()=>{const c=new Controller(),s=sample();for(let i=0;i<5;i++){s.nowMs=10000+i*1000;s.gateway.observedAtMs=s.nowMs;s.venus.observedAtMs=s.nowMs;s.venus.acDischargeW=i*300;c.step(s);}s.nowMs=30000;s.gateway.observedAtMs=s.nowMs;s.venus.observedAtMs=s.nowMs;s.venus.acDischargeW=0;assert.equal(c.step(s).powerW,300);});
test('seeded changing loads, PV and competing AIO modes retain directional and power bounds',()=>{
 let seed=42;const rnd=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296;};
 for(const mode of ['residual','house-support']){const c=new Controller({mode});let actual=0;
 for(let i=0;i<2000;i++){const t=10000+i*1000,soc=rnd()*100,aio=(rnd()-.5)*12000,grid=(rnd()-.5)*14000;
 const s={nowMs:t,gateway:{observedAtMs:t,gridExportW:grid,aioDischargeW:aio},venus:{observedAtMs:t,socPercent:soc,acDischargeW:actual,acDirectionQualified:true},pauseCharge:rnd()<.1,pauseDischarge:rnd()<.1};
 const r=c.step(s);assert.ok(r.powerW<=800 && r.powerW>=-2500);if(s.pauseCharge||soc>=100||aio>50)assert.ok(r.powerW>=0);if(s.pauseDischarge||soc<=20||aio< -50)assert.ok(r.powerW<=0);actual=r.powerW;
 }}
});
test('parallel Gateway returns one site reading and separate battery powers, rejects a lost unit',async()=>{
 const m={...map(),1700:1,1701:2,1616:65536-8700,1618:700,1702:8000,1801:54,1802:41,1816:5000,1817:3000};
 const read=()=>readGateway({serial:'GW2412G068'},{client:client(m),now:()=>10000});
 const data=await read();
 assert.equal(data.gridExportW,-8700);assert.equal(data.householdLoadW,700);
 assert.equal(data.aioDischargeW,-8000);
 assert.deepEqual(data.units.map(u=>[u.socPercent,u.acDischargeW]),[[54,-5000],[41,-3000]]);
 m[1701]=1;await assert.rejects(read(),/topology/);
});
