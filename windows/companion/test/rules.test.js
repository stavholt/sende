'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { Rules, clean, READY } = require('../lib/rules'), { Voice } = require('../lib/voice');
test('only rules that are on, and back again after a meeting', async () => {
  const did = [], list = clean([{ ...READY[0], on: true }, { ...READY[2] }]), r = new Rules({ get: () => list, run: t => { did.push(t); } });
  await r.happened('meetingEnd'); assert.deepEqual(did, []); await r.happened('meeting'); await r.happened('leave'); await r.happened('meetingEnd'); await r.happened('meetingEnd'); assert.deepEqual(did, ['quiet', 'loud']);
});
test('once a day at its time, also a little late', () => {
  let t = new Date(2026, 0, 5, 8, 59); const did = [], list = clean([{ on: true, when: 'time', at: '09:00', then: ['work'] }]), r = new Rules({ get: () => list, run: x => { did.push(x); }, now: () => t });
  r.tick(); assert.equal(did.length, 0); t = new Date(2026, 0, 5, 9, 4); r.tick(); r.tick(); assert.equal(did.length, 1); t = new Date(2026, 0, 6, 11, 0); r.tick(); assert.equal(did.length, 1); t = new Date(2026, 0, 7, 9, 0); r.tick(); assert.equal(did.length, 2);
});
test('nonsense is left out', () => { assert.deepEqual(clean([null, { when: 'x', then: ['lock'] }, { when: 'time', at: '25:00', then: ['lock'] }, { when: 'leave', then: ['format'] }, { when: 'leave', then: [] }]), []); assert.deepEqual(clean('x'), []); assert.ok(READY.every(r => !r.on) && clean(READY).length === READY.length); });
test('the voice helper: text, errors, a crash, and stopping', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sende-v-')), fake = path.join(dir, 'fake.js');
  fs.writeFileSync(path.join(dir, 'm'), 'xx'); fs.writeFileSync(fake, `let b=Buffer.alloc(0);process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){const i=b.indexOf(10);if(i<0)return;const l=b.toString('utf8',0,i).split(' ');if(l[0]==='load'){console.log('ready Test card');b=b.subarray(i+1);continue}if(b.length<i+1+ +l[2])return;const s=b.subarray(i+1,i+1+ +l[2]);b=b.subarray(i+1+ +l[2]);if(s[0]===9)process.exit(1);console.log(s[0]===8?'error '+l[1]+' out of memory':'text '+l[1]+' 5 '+Buffer.from(' Größe '+s.length+' '+l[3]).toString('hex'))}});process.stdin.on('end',()=>process.exit())`);
  const v = new Voice({ folder: dir, dir, model: { file: 'm', size: 2 }, exe: [process.execPath, fake] });
  v.warm(); await new Promise(r => v.once('change', r)); assert.equal(v.device, 'Test card');
  assert.equal((await v.hear(Buffer.alloc(20001))).text, 'Größe 20000 1'); assert.equal((await v.hear(Buffer.alloc(100))).text, ''); await assert.rejects(v.hear(Buffer.alloc(9000, 8)), /out of memory/); await assert.rejects(v.hear(Buffer.alloc(9000, 9)), /stopped/);
  assert.match((await v.hear(Buffer.alloc(9000), false)).text, / 0$/); v.stop(); assert.equal(v.state().on, false); v.close();
  await assert.rejects(new Voice({ folder: dir, dir, model: { file: 'none', size: 2 } }).hear(Buffer.alloc(9000)), /Download/);
});
