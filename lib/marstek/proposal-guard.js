'use strict';
class ProposalGuard{
 constructor(){this.last=null;this.sequence=0;}
 apply(plan,sample){
 let {nowMs,gateway:g,venus:v}=sample;
 if(g)g={...g,observedAtMs:require('./observation-clock').meterProgressAt(g,sample.context,nowMs)};
 if(plan.evidenceKind==='scheduled-battery'){if(!require('./priority-policy').scheduledEvidence(plan,{...sample,nowMs})){this.last=null;return {...plan,aioW:0,venusW:0,leaseUntilMs:nowMs};}g={observedAtMs:plan.aioObservedAtMs};}const zero=reason=>{this.last=null;return {...plan,aioW:0,venusW:0,reason,shadowOnly:true,leaseUntilMs:nowMs,sequence:++this.sequence};};
 if(!Number.isFinite(nowMs)||!g||!v)return zero('guard-invalid');
 const meterSource=plan.evidenceKind==='aio-offline-eco'?'gateway-aio-offline':g.siteMeterSource??'gateway';
 if(this.last&&(nowMs<this.last.now||v.observedAtMs<this.last.v||meterSource===(this.last.meterSource??'gateway')&&g.observedAtMs<this.last.g))return zero('guard-time-regression');
 if(this.last&&meterSource!==(this.last.meterSource??'gateway'))this.last=null;
 if(this.last && (plan.evidenceKind==='observed-export') !== (this.last.plan.evidenceKind==='observed-export'))this.last=null;
 if(this.last&&(plan.chargeSource==='free')!==(this.last.plan.chargeSource==='free'))this.last=null;
 if(!plan.aioW&&!plan.venusW)return zero(plan.reason);
 if(plan.leaseUntilMs<=nowMs||plan.combinedSoc===null&&plan.evidenceKind!=='aio-offline-eco')return zero(plan.reason);
 if(this.last&&nowMs<this.last.plan.leaseUntilMs&&((plan.evidenceKind!=='scheduled-battery'&&g.observedAtMs===this.last.g)||v.observedAtMs===this.last.v))return {...this.last.plan,aioW:(plan.aioW*this.last.plan.aioW<0?0:Math.sign(plan.aioW))*Math.min(Math.abs(plan.aioW),Math.abs(this.last.plan.aioW)),venusW:(plan.venusW*this.last.plan.venusW<0?0:Math.sign(plan.venusW))*Math.min(Math.abs(plan.venusW),Math.abs(this.last.plan.venusW)),reason:'guard-await-fresh-pair',ecoCatchUpUntilMs:undefined,ecoFallbackIncreaseUntilMs:undefined};
 const active=this.last&&nowMs<this.last.plan.leaseUntilMs?this.last.plan:null;
 // A fresh Passive observation is a measured ramp baseline, even when an old
 // proposal expired between paced readings. It grants no new authority itself.
 const measuredEco=sample.context?.localApiTimed===true&&plan.controlKind==='eco'&&v.deviceMode==='Passive'&&Number.isFinite(v.acDischargeW)&&Math.abs(v.acDischargeW)<=2500&&Number.isFinite(v.observedAtMs)&&v.observedAtMs<=nowMs&&nowMs-v.observedAtMs<30000?v.acDischargeW:0;
 // Immediate reductions, slow increases, and no charge/discharge direction jump.
 const gate=(desired,prior,step=300)=>{if(!Number.isFinite(desired))return 0;if(prior*desired<0)return 0;return Math.sign(desired)*Math.min(Math.abs(desired),Math.abs(prior)+step);};
 // A Free session starts with the same 300 W trial. After measured
 // delivery, pace increases by elapsed seconds between independent
 // observations, capped by the existing rolling Free budget.
 let step=nowMs<plan.ecoCatchUpUntilMs&&plan.venusW>0?600:300;
 const f=sample.context?.free, grid=sample.gateway;
 if(plan.chargeSource==='free'&&plan.evidenceKind==='scheduled-battery'&&active?.chargeSource==='free'&&
    f?.ready&&f.reason==='ready'&&f.reserve===0&&sample.context.localApiTimed===true&&
    active.venusW<0&&plan.venusW<active.venusW&&v.deviceMode==='Passive'&&v.identityQualified===true&&
    v.acDirectionQualified===true&&v.acDischargeW<=-30&&Math.abs(v.acDischargeW-active.venusW)<=Math.abs(active.venusW)*0.2&&
    (grid?.siteMeterSource??'gateway')==='gateway'&&grid?.aioPowerSource==='IR1702'&&grid.onlineCount===1&&Number.isFinite(grid.gridExportW)&&Number.isFinite(grid.aioDischargeW)&&grid.aioDischargeW<0&&
    grid.aioDischargeW>=-6200&&grid.gridExportW<=0&&grid.gridExportW>=-30000&&
    [v.observedAtMs,grid.meterObservedAtMs,grid.topologyObservedAtMs].every(t=>Number.isSafeInteger(t)&&t<=nowMs&&nowMs-t<6000&&t>this.last.now)&&
    Math.max(v.observedAtMs,grid.meterObservedAtMs,grid.topologyObservedAtMs)-Math.min(v.observedAtMs,grid.meterObservedAtMs,grid.topologyObservedAtMs)<=2500&&
    -grid.gridExportW+Math.max(0,6000+grid.aioDischargeW)+2500<=Math.min(15900,f.limit)-Math.max(200,plan.scheduledImportMarginW)&&
    -plan.venusW<=Math.min(2500,f.venusW)){
   const elapsed=Math.min(8000,v.observedAtMs-this.last.now);
   step=Math.max(300,Math.floor(elapsed*require('./meter-controller').DEFAULTS.rampWPerSecond/1000));
 }
 const result={...plan,aioW:sample.intent?plan.aioW:gate(plan.aioW,active?.aioW||0),venusW:gate(plan.venusW,active?.venusW??measuredEco,step),sequence:++this.sequence,shadowOnly:true};
 this.last={now:nowMs,meterSource,g:g.observedAtMs,v:v.observedAtMs,plan:result};return result;
 }
}
module.exports={ProposalGuard};
