'use strict';
const path=require('node:path');
module.exports=function(platform,directory){
  // Ownership/lifecycle scenarios model a physically charging EV during their planned slots.
  // Evidence rejection and no-EV paths are covered separately in iog-qualification.test.js.
  platform.config.enableIogEvidenceMvp=true;
  platform.config.iogCtIncludesEv=true;
  platform.config.iogCtExcludesBatteryCharging=true;
  platform.iogQualificationFile=path.join(directory,'iog-qualified.json');
  const update=platform.updateIogQualification.bind(platform);
  platform.updateIogQualification=nowMs=>{
    Object.assign(platform.config,{enableIogEvidenceMvp:true,iogCtIncludesEv:true,iogCtExcludesBatteryCharging:true});
    const slots=platform.octopusState.dispatches||[];
    const active=slots.some(d=>nowMs>=+d.start&&nowMs<+d.end);
    platform.octopusState.observation={dispatches:slots.map(d=>({startMs:+d.start,endMs:+d.end,type:'SMART'})),reading:{kw:active?7:0,measuredAtMs:nowMs},status:'SMART_CONTROL_IN_PROGRESS',suspended:false};
    platform.octopusState.capEvidence={mode:'ENABLED',checkedAtMs:nowMs,enabledSinceMs:nowMs-150000};
    platform.marstekAioEvidence={...platform.marstekAioEvidence,observedAtMs:nowMs,householdLoadW:7500};
    return update(nowMs);
  };
};
