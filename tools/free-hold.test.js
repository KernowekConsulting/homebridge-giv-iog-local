const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {SiteHomebridge}=require('../lib/marstek/site-homebridge');
for(const blocked of [false,true])test('Free idle recovery preserves all charging gates '+blocked,t=>{
 const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'hold-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const h=new SiteHomebridge({}, {},{marstekTimedApi:true});
 const state={hold:'external-owner'};
 Object.assign(h,{authority:{state,begin(){state.hold=null},finish(){},hold(x){state.hold=x}},planner:{step:()=>({combinedSoc:null,evidenceKind:'scheduled-battery',reason:'power-up-held',venusW:0})},planFile:dir+'/plan',guard:{apply:x=>x},state:{cancel(){}},refresh(){},resetContinuity(){},observeAio(){},recoverPending(){},expireTimed(){}});
 for(let i=0;i<3;i++){
  const n=Date.now()+8000*i;
  const r=h.sample({nowMs:n,context:{localApiTimed:true,externalOwner:blocked,free:{reason:'ready',validUntil:n+2500}},gateway:{onlineCount:1,meterObservedAtMs:n,topologyObservedAtMs:n,aioPowerSource:'IR1702'},venus:{observedAtMs:n,identityQualified:true,acDirectionQualified:true,deviceMode:'Passive',acDischargeW:0}});
  assert.equal(r.venusW,0);assert.equal(state.hold,i<2||blocked?'external-owner':null);
 }
});
