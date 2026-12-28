'use strict';
// One-shot discharge protection while EV evidence is being confirmed.
// Only use the single CH's empty, disabled pause bank. Other schedules,
// including disabled customer windows, are never rewritten.
const HALF=1800000;
function windowFor(profile,original,end,now){
  if(profile?.kind!=='ch-aio'||!profile.pauseTimes||!profile.pause||
     original.HR318!==0||original.HR319!==0||original.HR320!==0||
     !Number.isSafeInteger(end)||end!==now-now%HALF+HALF||end-now<=30000)return null;
  const from=new Date(end-HALF),to=new Date(end);
  if(from.getTimezoneOffset()!==to.getTimezoneOffset())return null;
  const clock=d=>d.getHours()*100+d.getMinutes();
  return {318:2,319:clock(from),320:clock(to)};
}
function owned(profile,owner){
  if(owner?.source!=='Wallbox protection'||owner.family!=='pause'||owner.kind!=='wallbox-timed')return false;
  const window=windowFor(profile,{HR318:owner.before?.[318],HR319:owner.before?.[319],
    HR320:owner.before?.[320]},owner.endAtMs,owner.endAtMs-HALF);
  return !!window&&[318,319,320].every(r=>owner.expected?.[r]===window[r]);
}
async function start(p,original,end,expected){
  const owner=await p.beginControlAction('pause',original,expected,{
    source:'Wallbox protection',kind:'wallbox-timed',end});
  const valid=()=>{
    if(!owned(p.controlProfile,owner)||p.currentControlOwner('pause')!==owner||
       owner.phase!=='starting'||p.currentControlOwner('export')||p.currentControlOwner('charge')||
       p.manualPauseIntent||p.emergencyHeld()||p.emergencyInFlight||p.controlStorageFault||
       p.health?.state!=='online'||p.config.marstekAutomationHold||!p.applianceControl.masterGateSatisfied||
       Date.now()<+end-HALF||Date.now()>=+end-30000)return false;
    const policy=require('./bonus-control').nowDecision(p);
    return policy.protect&&!policy.free?.aioW;
  };
  const working={...original};
  try{
    // Arm last. The durable owner describes all intermediate states so a
    // timeout or restart can unwind just our writes with verified readback.
    for(const r of [319,320,318]){
      if(working['HR'+r]===expected[r])continue;
      if(!valid())throw Error('Wallbox protection no longer needed');
      await p.writeDirectRegister(r,expected[r],'Wallbox protection HR'+r,valid);
      working['HR'+r]=expected[r];
      const actual=await p.readPausePrestate();
      if([318,319,320].some(a=>actual['HR'+a]!==working['HR'+a]))
        throw Error('Wallbox pause readback changed');
    }
    if(!valid())throw Error('Wallbox protection superseded');
    p.finishControlActionStart('pause');
    p.wallboxFlow={owner:owner.id,at:Date.now(),count:0};
    p.log.warn('GivHome Wallbox discharge pause verified HR319=%s HR320=%s, awaiting measured power',expected[319],expected[320]);
    return true;
  }catch(error){
    if(!p.emergencyHeld()&&!p.emergencyInFlight)await p.cleanupOwnedControl('pause','Wallbox interrupted',owner.id);
    throw error;
  }
}
function observe(p,a,now){
  const flow=p.wallboxFlow;
  if(!flow||!a?.identityVerified||!Number.isSafeInteger(a.observedAtMs)||
     a.observedAtMs<=flow.at||a.observedAtMs>now||now-a.observedAtMs>15000||
     !Number.isFinite(a.acDischargeW))return;
  const owner=p.currentControlOwner('pause');
  if(owner?.id!==flow.owner||owner.phase!=='active'||now>=owner.endAtMs)return;
  flow.at=a.observedAtMs;
  flow.count=a.acDischargeW>100?flow.count+1:0;
  const outcome=flow.count>=2?'still-discharging':flow.count?'settling':'discharge-stopped';
  if(outcome!==flow.outcome){
    flow.outcome=outcome;
    p.log.warn('GivHome Wallbox pause flow %s',JSON.stringify({outcome,observedAtMs:flow.at,dischargeW:a.acDischargeW}));
  }
}
module.exports={windowFor,owned,start,observe};
