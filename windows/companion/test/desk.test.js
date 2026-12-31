'use strict';
const test = require('node:test'), assert = require('node:assert'), { EventEmitter } = require('events'), { Desk } = require('../lib/desk'), { Hands, hex, unhex } = require('../lib/hands');
function make(says = [], more = {}) {
  const log = [], hands = Object.assign(new EventEmitter(), { front: { exe: 'winword.exe', title: '', high: false }, type: t => log.push('type ' + t), combo: k => log.push('keys ' + k), back: n => log.push('back ' + n), line: l => log.push(l), bring: async n => n === 'word', closeWindow: async () => true, watch() {}, closePad() {}, openPad() {}, stop() {} });
  const set = { rules: [], reminders: [], ...more }, told = [], link = { open: true, ask: async (t, m) => { told.push([t, m]); return {}; } };
  let words = [{ write: 'Stavholt', heard: [] }];
  const d = new Desk({ hands, link, set, save: m => Object.assign(set, m), voice: { warm() {}, hear: async (_p, c) => { log.push('clean ' + c); const t = says.shift(); if (t instanceof Error) throw t; return { text: t }; }, close() {} }, words: () => words, setWords: w => { words = w; }, phrases: () => [{ name: 'My address', text: 'Street 1\nSpringfield' }], act: async w => log.push('act ' + w), direct: async w => log.push('direct ' + w), is: () => false, programs: async () => [{ name: 'Google Chrome' }], launch: p => log.push('launch ' + p.name), browse: u => log.push('browse ' + u), backup: async () => log.push('backup'), dot() {}, card: c => log.push('card ' + c.title), drop() {} });
  const say = async mode => { d.heard({ do: 'start' }); d.heard({ do: 'sound', pcm: Buffer.alloc(3200).toString('base64') }); await d.heard({ do: 'end', mode }); };
  return { d, log, told, set, say, last: () => told.filter(x => x[0] === 'heard').at(-1)[1], words: () => words, hands };
}
test('text is typed, with own words, and sentences don’t stick together', async () => {
  const x = make(['I work at Stav Holt.', 'It is good.']); await x.say('type'); await x.say('type'); assert.deepEqual(x.log, ['clean true', 'type I work at Stavholt.', 'clean true', 'type  It is good.']); assert.deepEqual(x.last(), { state: 'text', text: 'It is good.' });
});
test('delete that only right after typing', async () => {
  const x = make(['Hello.', 'Delete that.', 'Delete that', 'Hi.', 'Delete that']); await x.say('type'); await x.say('command'); assert.ok(x.log.includes('back 6')); await x.say('command'); assert.match(x.last().text, /Nothing to delete/); await x.say('type'); x.d.touched(); await x.say('command'); assert.equal(x.log.filter(l => /^back/.test(l)).length, 1);
});
test('a correction is put right on the laptop and learned', async () => {
  const x = make(['Ask Mohsen now.', 'Ask Mohsen again.']); await x.say('type'); x.d.correct({ heard: 'Mohsen', write: 'Muhsin', from: 4, to: 10 }); assert.deepEqual(x.log.slice(-2), ['back 15', 'type Ask Muhsin now.']); await x.say('type'); assert.equal(x.last().text, 'Ask Muhsin again.');
  x.d.touched(); x.d.correct({ heard: 'again', write: 'later', from: 11, to: 16 }); assert.match(x.last().text, /remembers/);
});
test('phrases, silence, errors and administrator windows', async () => {
  const x = make(['My address.', '', new Error('Broken'), 'Secret']); await x.say('type'); assert.ok(x.log.includes('type Street 1\nSpringfield')); await x.say('type'); assert.match(x.last().text, /heard nothing/); await x.say('type'); assert.deepEqual(x.last(), { state: 'error', text: 'Broken' }); x.hands.front.high = true; const n = x.log.length; await x.say('type'); assert.equal(x.last().state, 'error'); assert.ok(!x.log.slice(n).some(l => /^type/.test(l)));
  x.d.heard({ do: 'start' }); x.d.heard({ do: 'cancel' }); assert.equal(x.d.heard({ do: 'end', mode: 'type' }), undefined);
});
test('commands run, and unknown ones don’t', async () => {
  const x = make(['Open Chrome.', 'Open photoshop', 'Switch to Word', 'Format the disk', 'Start the webcam', 'Close the window', 'Open YouTube']); for (let i = 0; i < 7; i++) await x.say('command'); const l = x.log.filter(y => !/^clean/.test(y)); assert.deepEqual(l, ['launch Google Chrome', 'direct camera', 'browse https://www.youtube.com']);
});
test('reminders reach the phone, ring once, and can be undone', async () => {
  const x = make(['Remind me in 10 minutes to call Ali']); await x.say('command'); assert.match(x.last().text, /^Call Ali, /); await new Promise(r => setTimeout(r, 5)); assert.equal(x.set.reminders[0].phone, true); assert.ok(x.told.some(t => t[0] === 'remind' && t[1].what === 'Call Ali'));
  x.set.reminders[0].at = Date.now() - 1; x.d.tick(); x.d.tick(); assert.equal(x.log.filter(l => l === 'card Call Ali').length, 1); x.d.remind(Date.now() + 1e6, 'X'); x.d.unremind(x.set.reminders[0].id); assert.equal(x.set.reminders.length, 0);
});
test('buttons follow the program and never press an old one', async () => {
  const x = make(); x.d.page({ open: true }); x.hands.emit('front', { exe: 'zoom.exe', title: 'Zoom Meeting' }); assert.deepEqual(x.told.filter(t => t[0] === 'row').at(-1)[1].list, ['Mute', 'Camera', 'Share', 'Hand']); x.d.button({ n: 0, label: 'Mute' }); x.d.button({ n: 0, label: 'Undo' }); x.d.button({ n: 9, label: 'x' }); assert.deepEqual(x.log.filter(l => /^keys/.test(l)), ['keys alt+a']);
});
test('stickers start only what’s on the list', async () => { const x = make(); x.d.sticker({ action: 'webcam' }); x.d.sticker({ action: 'format' }); x.d.sticker({ action: 'phrase', arg: 'my address' }); await new Promise(r => setTimeout(r, 5)); assert.deepEqual(x.log, ['direct camera', 'type Street 1\nSpringfield']); });
test('letters survive the way to the helper', () => { for (const t of ['Hi “you”, 5€ – naïve 😀', 'a\nb']) assert.equal(unhex(hex(t)), t); const h = new Hands('x'); h.said('front winword.exe ' + hex('Doc “1”') + ' 0'); assert.deepEqual(h.front, { exe: 'winword.exe', title: 'Doc “1”', high: false }); h.said('front ?  1'); assert.equal(h.front.high, true); let m = []; h.on('meeting', v => m.push(v)); for (const l of ['0', '1', '1', '0']) h.said('meeting ' + l); assert.deepEqual(m, [true, false]); });
