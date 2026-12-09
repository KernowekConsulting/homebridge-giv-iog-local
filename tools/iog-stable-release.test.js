'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {publicationDecision}=require('./verify-observation-qualification');
test('stable IOG promotion requires owner approval, matching evidence, guarded defaults and all simulation results',()=>{
 const pkg=require('../package.json'),record=require('../docs/maintainer/OBSERVATION_QUALIFICATION.json');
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
