'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
assert.equal(require('../package.json').version,'4.2.4-beta.5');
const notes=fs.readFileSync(require('node:path').join(__dirname,'../RELEASE_NOTES.md'),'utf8');
assert.match(notes,/^# ACTION REQUIRED/);assert.match(notes,/Why we are making this change/);assert.match(notes,/normal rate/);assert.match(notes,/off by default/);assert.match(notes,/beta.4/);console.log('PASS beta.5 action-required release notes');
