'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
assert.equal(require('../package.json').version,'4.2.4');
const notes=fs.readFileSync(path.join(__dirname,'../RELEASE_NOTES.md'),'utf8');
assert.match(notes,/^# ACTION REQUIRED/);assert.match(notes,/Why we are making this change/);assert.match(notes,/normal peak rate/);assert.match(notes,/off by default/);assert.match(notes,/Only turn IOG in GivHome back on/);assert.match(notes,/120 seconds/);assert.match(notes,/does not guarantee a discounted household rate/);
assert.equal(notes,fs.readFileSync(path.join(__dirname,'../docs/release-notes/4.2.4.md'),'utf8'));
console.log('PASS v4.2.4 owner-agreed action-required release notes');
