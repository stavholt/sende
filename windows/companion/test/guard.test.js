'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), { EventEmitter } = require('events');
const { Guard, Alarm, groupOf } = require('../lib/guard'), { History } = require('../lib/history'), { knows } = require('../lib/link');
const wait = ms => new Promise(r => setTimeout(r, ms));
const phone = answers => ({ open: true, said: [], ask(t, more) { this.said.push(more?.group || t); return Promise.resolve(t === 'approve' ? { yes: answers.shift() } : {}); } });

test('one finger is enough until it’s taken back', async () => {
  const link = phone([true, true]), g = new Guard({ link });
  await Promise.all([g.allow('messages'), g.allow('messages')]); await g.allow('messages');
  assert.deepEqual(link.said, ['messages']);
  g.forget(); await g.allow('messages'); assert.deepEqual(link.said, ['messages', 'revoke', 'messages']);
});
test('a refusal ends it, and isn’t asked again at once', async () => {
  const link = phone([false, true]), g = new Guard({ link });
  await assert.rejects(g.allow('files'), /Not allowed/); await assert.rejects(g.allow('files'), /Not allowed/); assert.equal(link.said.length, 1);
});
test('the phone decides what needs a finger', async () => {
  const link = phone([]), g = new Guard({ link }); g.learn({ asks: ['files'], given: ['files'] });
  await g.allow('messages'); await g.allow('files'); await g.allow(''); assert.equal(link.said.length, 0);
});
test('a short interruption keeps it, a long one doesn’t', () => {
  const g = new Guard({ link: phone([]) }); g.given.add('files'); g.left(); g.leftAt = Date.now() - 60000; g.back({ asks: ['files'], given: ['files'] }); assert.ok(g.given.has('files'));
  g.left(); g.leftAt = Date.now() - 6 * 60000; g.back({ asks: ['files'], given: [] }); assert.ok(!g.given.has('files'));
});
test('without a connection it says so', async () => { const g = new Guard({ link: { open: false } }); await assert.rejects(g.allow('camera'), /isn’t connected/); });
test('calls never wait for a finger', () => { for (const w of ['answer', 'hangup', 'silence', 'find', 'reply']) assert.equal(groupOf(w), ''); assert.equal(groupOf('dial'), 'messages'); });

test('the guard rings only for a locked laptop, and stops when it’s unlocked', async () => {
  const power = new EventEmitter(), rang = []; let on = true; new Alarm({ power, on: () => on, ring: x => rang.push(x), wait: 20 });
  power.emit('on-battery'); await wait(40); assert.deepEqual(rang, []);
  power.emit('lock-screen'); power.emit('on-battery'); await wait(5); power.emit('on-ac'); await wait(40); assert.deepEqual(rang, []);
  power.emit('on-battery'); await wait(40); assert.deepEqual(rang, [true]); power.emit('unlock-screen'); assert.deepEqual(rang, [true, false]);
  on = false; power.emit('lock-screen'); power.emit('on-battery'); await wait(40); assert.deepEqual(rang, [true, false]);
});

test('the history keeps kinds and times, for 90 days', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sende-h-')), 'h.json'), h = new History(f);
  h.list.push({ at: Date.now() - 91 * 864e5, what: 'old' }); h.add('Messages'); h.add('Messages');
  assert.deepEqual(h.now(['Webcam']), { began: ['Webcam'], ended: [] }); assert.deepEqual(h.now([]), { began: [], ended: ['Webcam'] });
  h.begin('Connected'); h.now([]); h.flush();
  const again = new History(f); assert.deepEqual(again.list.map(x => x.what), ['Messages', 'Webcam', 'Connected']); assert.ok(again.list[2].until >= again.list[2].at);
  h.clear(); assert.deepEqual(h.list.map(x => x.what), ['Connected']); h.flush();
  fs.writeFileSync(f, '{broken'); assert.deepEqual(new History(f).list, []);
});
test('versions', () => { assert.ok(knows('1.0.0') && knows('2.0') && knows('1.10')); assert.ok(!knows('0.9.4') && !knows('') && !knows(undefined)); });
