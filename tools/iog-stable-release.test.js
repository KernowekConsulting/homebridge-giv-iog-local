'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {publicationDecision}=require('./verify-observation-qualification');
test('stable IOG promotion requires owner approval, matching evidence, guarded defaults and all simulation results',()=>{
 const pkg={version:'4.2.5',publishConfig:{tag:'latest'}};
 const record={
  version:'4.2.5',status:'release-validated',runtimeSha256:'4.2.5-fixture',evidence:'4.2.5 qualification',
  networkIsolationPassed:true,faultAndRetentionPassed:true,
  stableReadiness:{version:'4.2.5',authorisedBy:'project owner',authorisedOn:'2026-12-09',channel:'stable',
   scope:'iog-activation-and-deadline-safety',physicalControlValidationClaimed:false,resourceBudgetsClaimed:false,commissioningRequired:true},
  simulationValidation:{sourcePassed:true,packedPassed:true,nativeHapPassed:true,networkIsolationPassed:true,
   iogJourneyCases:44,iogTimingCases:14,node22Passed:true,node24Passed:true}
 };
 const input={pkg,record,runtimeSha256:record.runtimeSha256,schema:require('../config.schema.json'),foundation:require('../lib/solar-observation').emptyModel({})};
 assert.deepEqual(publicationDecision(input),{allowed:true,hardwareQualified:false});
 assert.equal(publicationDecision(input,true).allowed,false);
 for(const mutate of [
  x=>x.runtimeSha256='different',x=>x.pkg.publishConfig.tag='beta',
  x=>{x.pkg.version=x.record.version=x.record.stableReadiness.version='4.2.6';},
  x=>x.record.stableReadiness.authorisedOn='2026-12-10',
  x=>x.record.stableReadiness.physicalControlValidationClaimed=true,
  x=>x.record.simulationValidation.iogJourneyCases=0,
  x=>x.record.simulationValidation.iogTimingCases=0,
  x=>x.record.simulationValidation.node22Passed=false,
  x=>x.record.simulationValidation.packedPassed=false,
  x=>x.schema.schema.properties.enableIogEvidenceMvp.default=true,
  x=>x.record.faultAndRetentionPassed=false
 ]){const changed=structuredClone(input);mutate(changed);assert.equal(publicationDecision(changed).allowed,false);}
});


test('Venus recovery publication requires its own matching release evidence', () => {
 const pkg = {version:'4.2.6', publishConfig:{tag:'latest'}};
 const record = {
  version:'4.2.6', status:'release-validated', runtimeSha256:'426-runtime', evidence:'release tests',
  networkIsolationPassed:true, faultAndRetentionPassed:true,
  stableReadiness:{version:'4.2.6',authorisedBy:'project owner',authorisedOn:'2026-12-12',channel:'stable',
   scope:'venus-control-recovery',commissioningRequired:true,resourceBudgetsClaimed:false,physicalControlValidationClaimed:false},
  simulationValidation:{sourcePassed:true,packedPassed:true,nativeHapPassed:true,node22Passed:true,node24Passed:true},
 };
 const input = {pkg,record,runtimeSha256:'426-runtime',schema:require('../config.schema.json'),
  foundation:require('../lib/solar-observation').emptyModel({})};
 assert.deepEqual(publicationDecision(input), {allowed:true,hardwareQualified:false});
 assert.equal(publicationDecision(input,true).allowed, false);
 for (const key of Object.keys(record.simulationValidation)) {
  const changed = structuredClone(input);
  changed.record.simulationValidation[key] = false;
  assert.equal(publicationDecision(changed).allowed, false, key);
 }
 assert.equal(publicationDecision({...input,runtimeSha256:'different'}).allowed, false);
});
