'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Hub } = require('../src/engine/hub');
const { Host, CHUNK } = require('../src/engine/host');
const { PhoneLink } = require('../src/engine/phone');
const { Finder } = require('../src/engine/find');
const { safeName, safeDir, tidy } = require('../src/engine/names');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sende-'));
const dir = n => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const file = (d, n, size) => { const p = path.join(d, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, crypto.randomBytes(size)); return p; };
const until = async (what, ms = 8000) => { const t = Date.now(); for (;;) { const v = await what(); if (v) return v; if (Date.now() - t > ms) throw new Error('waited too long for ' + what); await new Promise(r => setTimeout(r, 20)); } };
after(() => fs.rmSync(root, { recursive: true, force: true }));

// The page server speaks the phone's language, so it can stand in for a phone here.
const phones = [];
async function phone(dest, extra = {}) {
  const h = new Host({ dest: () => dest, pin: () => '123456', name: 'Test phone', id: 'phone-1', page: Buffer.from('<html>page</html>'), ...extra });
  await h.listen(0, '127.0.0.1');
  phones.push(h);
  return h;
}
after(() => Promise.all(phones.map(p => p.close())));
const link = (h, dest, extra = {}) => new PhoneLink({ phone: { id: 'phone-1', name: '?', address: '127.0.0.1', port: h.port }, auth: { p: '123456' }, clientId: 'pc1', dest: () => dest, pollMs: 40, retryMs: 50, ...extra });

test('names from other devices are safe on Windows', () => {
  assert.equal(safeName('../../evil.exe'), 'evil.exe');
  assert.equal(safeName('a<b>:c?.txt. '), 'a_b__c_.txt');
  assert.equal(safeName('CON.txt'), '_CON.txt');
  assert.equal(safeName('تصویر.jpg'), 'تصویر.jpg');
  assert.equal(safeName('...'), 'file');
  assert.equal(safeDir('../../Trip/./Day 1\\x'), 'Trip/Day 1/x');
});

test('sends files and folders to the phone, big ones in pieces', async () => {
  const from = dir('s1'), to = dir('p1');
  const big = file(from, 'big video.mp4', CHUNK * 2 + 777), a = file(from, 'Trip/a.jpg', 5000), b = file(from, 'Trip/Day 1/ü.jpg', 0);
  const l = link(await phone(to), dir('d1'));
  await l.connect();
  assert.equal(l.phone.name, 'Test phone');
  assert.equal(await l.send([big, path.join(from, 'Trip')]), 3);
  await until(() => l.transfers.length === 3 && l.transfers.every(t => t.state === 'done'));
  for (const [p, q] of [[big, 'big video.mp4'], [a, 'Trip/a.jpg'], [b, 'Trip/Day 1/ü.jpg']]) assert.equal(sha(fs.readFileSync(p)), sha(fs.readFileSync(path.join(to, q))));
  assert.equal(l.transfers[0].bytes, CHUNK * 2 + 777);
  await l.send([big]);
  await until(() => l.transfers[3]?.state === 'done');
  assert.equal(l.transfers[3].already, true);
  l.close();
});

test('an interrupted upload continues instead of starting over', async () => {
  const from = dir('s2'), to = dir('p2'), big = file(from, 'long.mov', CHUNK * 3 + 5);
  let h = await phone(to);
  const port = h.port, l = link(h, dir('d2'));
  await l.connect();
  l.send([big]);
  await until(() => l.transfers[0] && l.transfers[0].bytes > CHUNK * 1.2);
  await h.close();
  h = new Host({ dest: () => to, pin: () => '123456', name: 'Test phone', id: 'phone-1', page: Buffer.from('') });
  await h.listen(port, '127.0.0.1'); phones.push(h);
  // The receiving side kept its pieces on disk, so nobody has to press anything.
  await until(() => l.transfers[0].state === 'done');
  assert.equal(l.transfers.length, 1);
  assert.equal(sha(fs.readFileSync(big)), sha(fs.readFileSync(path.join(to, 'long.mov'))));
  l.close();
});

test('saves what the phone offers, and continues a half download', async () => {
  const from = dir('p3'), to = dir('d3');
  const v = file(from, 'clip.mp4', 3_000_000), empty = file(from, 'empty.txt', 0);
  file(from, 'Album/1.jpg', 4000); file(from, 'Album/in/2.jpg', 70000);
  const h = await phone(dir('x3'));
  await h.offer([v, empty, path.join(from, 'Album')]);
  h.offerText('https://example.com');
  // A piece of the clip is already here from last time.
  fs.mkdirSync(path.join(to, '.incoming')); fs.writeFileSync(path.join(to, '.incoming', 'clip.mp4.3000000.part'), fs.readFileSync(v).subarray(0, 1_000_000));
  const l = link(h, to);
  await l.connect();
  await until(() => l.transfers.length === 3 && l.transfers.every(t => t.state === 'done'));
  assert.equal(sha(fs.readFileSync(v)), sha(fs.readFileSync(path.join(to, 'clip.mp4'))));
  assert.equal(fs.statSync(path.join(to, 'empty.txt')).size, 0);
  assert.equal(l.texts[0].text, 'https://example.com');
  // Windows' own tool can open the ZIP.
  const un = dir('un3');
  execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', path.join(to, 'Album.zip'), '-C', un]);
  assert.equal(sha(fs.readFileSync(path.join(un, 'Album/in/2.jpg'))), sha(fs.readFileSync(path.join(from, 'Album/in/2.jpg'))));
  await until(() => h.transfers.filter(t => t.state === 'done').length === 3);
  l.close();
});

test('with saving straight away turned off, files wait and the window is told', async () => {
  const h = await phone(dir('x7')), to = dir('d7');
  const l = link(h, to, { autoSave: () => false });
  await l.connect();
  await new Promise(r => setTimeout(r, 100));
  let told = 0;
  l.on('change', () => told++);
  await h.offer([file(dir('p7'), 'later.jpg', 2000)]);
  await until(() => told > 0);
  assert.equal(l.transfers.length, 0);
  l.save(l.offered[0].id);
  await until(() => l.transfers[0].state === 'done');
  assert.equal(fs.statSync(path.join(to, 'later.jpg')).size, 2000);
  l.close();
});

test('old half-received files are cleared, recent ones and other files are kept', async () => {
  const d = dir('d8'), w = path.join(d, '.incoming'), old = new Date(Date.now() - 20 * 864e5);
  fs.mkdirSync(w);
  for (const n of ['old.part', 'new.part', 'mine.txt']) fs.writeFileSync(path.join(w, n), 'x');
  fs.utimesSync(path.join(w, 'old.part'), old, old); fs.utimesSync(path.join(w, 'mine.txt'), old, old);
  await tidy(d);
  assert.deepEqual(fs.readdirSync(w).sort(), ['mine.txt', 'new.part']);
});

test('a transfer can be cancelled, and the next one still runs', async () => {
  const from = dir('s4'), to = dir('p4');
  const l = link(await phone(to), dir('d4'));
  await l.connect();
  await l.send([file(from, 'one.bin', CHUNK * 4), file(from, 'two.bin', 1000)]);
  l.cancel(l.transfers[0].id);
  await until(() => l.transfers[1].state === 'done');
  assert.equal(l.transfers[0].state, 'cancelled');
  l.close();
});

test('wrong codes are refused and then blocked', async () => {
  const h = await phone(dir('p5'));
  await assert.rejects(link(h, root, { auth: { p: '000000' } }).connect(), e => e.code === 403);
  await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(`http://127.0.0.1:${h.port}/api/ping?p=11111${i}`)));
  assert.equal((await fetch(`http://127.0.0.1:${h.port}/api/ping?p=123456`)).status, 403);
});

test('only real answers count as phones', async () => {
  const f = new Finder();
  const from = { address: '192.168.1.9' };
  for (const bad of ['', 'Sende?', '{"sende":1}', '{"sende":1,"id":"../x","port":80}', '{"sende":1,"id":"a","port":99999}', 'x'.repeat(700)]) f.heard(Buffer.from(bad), from);
  assert.equal(f.list().length, 0);
  f.heard(Buffer.from('{"sende":1,"id":"a-1","name":"A15","port":8775}'), from);
  assert.deepEqual(f.list().map(p => [p.id, p.name, p.address, p.port]), [['a-1', 'A15', '192.168.1.9', 8775]]);
});

test('finds a phone, connects with the code once, then by itself', async () => {
  // A stand-in phone that also remembers computers.
  const keys = new Set(); let answer = true;
  const h = await phone(dir('p6'));
  const plain = h.check.bind(h);
  h.check = async (req, q) => { if (q.get('k')) { if (!keys.has(q.get('k'))) { const e = new Error('no'); throw Object.assign(e, {}); } return; } return plain(req, q); };
  const handle = h.handle.bind(h);
  h.handle = async (req, res) => { const u = new URL(req.url, 'http://x'); if (u.pathname === '/api/trust') { await h.check(req, u.searchParams); keys.add(u.searchParams.get('key')); return h.json(res, 200, { ok: true }); } return handle(req, res); };
  const radio = dgram.createSocket('udp4');
  radio.on('message', (m, r) => { if (answer && String(m) === 'Sende?') radio.send(JSON.stringify({ sende: 1, id: 'phone-1', name: 'A15', port: h.port }), r.port, r.address); });
  await new Promise(r => radio.bind(0, '127.0.0.1', r));
  const make = () => new Hub({ data: dir('data6'), downloads: dir('dl6'), name: 'My PC', page: Buffer.from('p'), finder: { port: radio.address().port, extra: () => ['127.0.0.1'], every: 50, forget: 400 }, link: { pollMs: 40, retryMs: 50 }, lock: s => 'locked:' + s, unlock: s => s.slice(7) });
  let hub = make();
  await hub.start(0);
  await until(() => hub.state().nearby.length === 1);
  assert.equal(hub.state().nearby[0].known, false);
  await assert.rejects(hub.connect('phone-1', '999999'), /code isn't right/);
  await hub.connect('phone-1', '123456');
  assert.equal(hub.state().devices[0].name, 'Test phone');
  assert.match(fs.readFileSync(path.join(root, 'data6/settings.json'), 'utf8'), /locked:/);
  await hub.send([file(dir('s6'), 'hello.txt', 10)], 'phone-1');
  await until(() => hub.state().history.length === 1);
  assert.deepEqual([hub.state().history[0].name, hub.state().history[0].incoming, hub.state().history[0].peer], ['hello.txt', false, 'Test phone']);
  await hub.stop();
  // Opened again: no code needed.
  hub = make();
  await hub.start(0);
  await until(() => hub.state().devices.length === 1);
  assert.equal(hub.state().history.length, 1);
  hub.disconnect('phone-1');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(hub.state().devices.length, 0, 'stays disconnected when asked to');
  answer = false;
  await until(() => hub.state().nearby.length === 0);
  await hub.stop();
  radio.close();
});

test('anything can be cancelled here, also what goes through the phone\'s browser', async () => {
  const to = dir('p9'), h = await phone(to), q = 'p=123456&c=web', base = `http://127.0.0.1:${h.port}`;
  file(dir('s9'), 'Big/one.bin', 30e6); file(dir('s9'), 'Big/two.bin', 30e6);
  await h.offer([path.join(root, 's9/Big')]);
  const list = async () => (await (await fetch(base + '/api/outbox?' + q)).json()).files;
  const [f] = await list(), r = (await fetch(`${base}/dl/${f.id}?${q}`)).body.getReader();
  await r.read();
  const t = h.transfers.find(x => x.out);
  assert.equal(h.cancel(t.id), true);
  await assert.rejects(async () => { while (!(await r.read()).done); });
  assert.equal(t.state, 'cancelled');
  assert.equal((await fetch(`${base}/dl/${f.id}?${q}`)).status, 410);
  assert.equal((await list()).length, 0, 'gone from the phone\'s page');
  // Receiving: the half file disappears, and the same file may be sent again.
  const u = `${q}&name=in.bin&size=${CHUNK + 5}`;
  await fetch(`${base}/api/start?${u}`, { method: 'POST' }); await fetch(`${base}/api/chunk?${u}&i=1`, { method: 'PUT', body: Buffer.alloc(5) });
  assert.equal(h.cancel(h.transfers.find(x => !x.out).id), true);
  assert.equal((await fetch(`${base}/api/chunk?${u}&i=0`, { method: 'PUT', body: Buffer.alloc(CHUNK) }).catch(() => ({ status: 403 }))).status, 403);
  await until(() => fs.readdirSync(path.join(to, '.incoming')).length === 0);
  await fetch(`${base}/api/offer?${q}`, { method: 'POST', body: JSON.stringify({ files: [{ n: 'in.bin', s: CHUNK + 5 }] }) });
  assert.deepEqual((await (await fetch(`${base}/api/start?${u}`, { method: 'POST' })).json()).have, []);
});

test('a phone that scanned the code is connected to, nobody else', async () => {
  const hub = new Hub({ data: dir('data10'), downloads: dir('dl10'), name: 'PC', page: Buffer.from('p'), finder: { port: 1, every: 60000 }, radio: { port: 28940, every: 60000 }, link: { pollMs: 40 } });
  await hub.start(0);
  const h = await phone(dir('p10'));
  const plain = h.handle.bind(h); h.handle = async (req, res) => { if (req.url.startsWith('/api/trust')) return h.json(res, 200, { ok: true }); return plain(req, res); };
  const url = new URL(hub.codeUrl('10.0.0.5')); const [sid, key] = url.hash.slice(7).split('.');
  assert.match(url.href, /^http:\/\/10\.0\.0\.5:\d+\/\?pin=\d{6}#sende=[0-9a-f]{16}\.[0-9a-f]{32}$/);
  const lock = (k, pin) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-128-gcm', Buffer.from(k, 'hex'), iv); return Buffer.concat([iv, c.update(pin), c.final(), c.getAuthTag()]).toString('hex'); };
  const say = box => hub.finder.heard(Buffer.from(JSON.stringify({ sende: 1, id: 'phone-1', name: 'A15', port: h.port, to: sid, box })), { address: '127.0.0.1' });
  say(lock('00'.repeat(16), '123456')); await new Promise(r => setTimeout(r, 150)); assert.equal(hub.links.size, 0);
  let met = ''; hub.on('met', id => { met = id; });
  say(lock(key, '123456')); await until(() => met); assert.equal(hub.state().devices[0].name, 'Test phone');
  await hub.stop();
});
