'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { Hub } = require('../src/engine/hub');
const { make, read } = require('../src/engine/nearby');
const { Hands } = require('../src/engine/handshake');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sende-n-')), hubs = [];
after(async () => { for (const h of hubs) await h.stop(); fs.rmSync(root, { recursive: true, force: true }); });
const until = async (what, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await what(); if (v) return v; if (Date.now() > end) throw new Error('waited too long: ' + what); await new Promise(r => setTimeout(r, 20)); } };
const file = (n, size) => { const p = path.join(root, 'from', n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, crypto.randomBytes(size)); return p; };
const same = (a, b) => assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
async function hub(name, port, to, more = {}) {
  const h = new Hub({ data: path.join(root, name), downloads: path.join(root, name, 'dl'), name, page: Buffer.from('p'), finder: { port: 1, every: 60000 }, radio: { port, to, extra: () => ['127.0.0.1'], every: 80, forget: 600 }, link: { retryMs: 50 }, lock: s => 'L' + s, unlock: s => s.slice(1), ...more });
  hubs.push(h); await h.start(0); return h;
}

test('what is said to the Wi-Fi depends on who may find me', () => {
  const key = crypto.randomBytes(32), friend = [{ id: 'friend-01', name: 'Tablet', key }], base = { sid: 'sid-00000001', port: 5000, id: 'me-000001', name: 'Ali', mine: friend };
  assert.equal(read(make({ ...base, visibility: 'everyone', mine: [] }), 'x', 'other', []).name, 'Ali');
  const quiet = make({ ...base, visibility: 'mine' });
  assert.ok(!/Ali|me-0/.test(String(quiet))); assert.equal(read(quiet, 'x', 'other', []), null); assert.equal(read(quiet, 'x', 'other', friend).name, 'Tablet');
  assert.equal(make({ ...base, visibility: 'hidden' }), null); assert.equal(make({ ...base, visibility: 'mine', mine: [] }), null);
  for (const bad of ['', 'Sende?', '{"sende":2}', '{"sende":2,"sid":"../../../..","port":1}', '[]', 'null']) assert.equal(read(Buffer.from(bad), 'x', 'o', []), null);
  assert.throws(() => new Hands().secret(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)])));
});

test('two devices find each other, ask, pair, and then trust each other', async () => {
  const a = await hub('Ali', 28921, 28922), b = await hub('Sara', 28922, 28921);
  await new Promise(r => setTimeout(r, 250));
  assert.equal(a.state().near.length, 0, 'strangers stay invisible');
  b.setVisibility('everyone');
  const p = await until(() => a.state().newcomer); assert.equal(p.name, 'Sara');

  const big = file('film.mp4', 40e6);
  await a.sendNearby(p.sid, [big], 'hello');
  const ask = await until(() => b.state().ask?.texts && b.state().ask);
  assert.equal(ask.from, 'Ali');
  assert.ok(!fs.existsSync(path.join(root, 'Sara/dl/Sende')), 'nothing written yet');
  assert.ok(a.state().transfers.every(t => t.state === 'waiting') && a.state().transfers.some(t => t.asking));
  b.answer(ask.id, true);
  await until(() => { const s = b.state(); if (s.ask) b.answer(s.ask.id, true); return a.state().transfers.length === 2 && a.state().transfers.every(t => t.state === 'done'); });
  same(big, path.join(root, 'Sara/dl/Sende/film.mp4')); assert.equal(b.state().notes[0].text, 'hello');

  // A PIN, then no.
  b.setPin('2468'); assert.throws(() => b.setPin('12'));
  await a.sendNearby(p.sid, [file('no.txt', 9)]);
  await until(() => a.state().pinFor); a.givePin('1111'); await until(() => a.state().pinFor?.wrong); a.givePin('2468');
  b.answer((await until(() => b.state().ask)).id, false);
  await until(() => a.state().transfers.some(t => t.error === 'Sara declined'));
  assert.ok(!fs.existsSync(path.join(root, 'Sara/dl/Sende/no.txt')));

  // My own device: same number, both agree, no PIN and no question any more. Even when only my devices find me.
  await a.pair(p.sid);
  const inn = await until(() => b.state().pairIn); assert.equal(inn.check, a.state().pairOut.check);
  b.pairing.answer(inn.id, true); await a.pairAnswer(true);
  await until(() => b.state().mine.length === 1 && a.state().mine.length === 1);
  assert.match(fs.readFileSync(path.join(root, 'Ali/settings.json'), 'utf8'), /"key":"L[0-9a-f]{64}"/);
  b.setVisibility('mine');
  await until(() => a.state().near[0]?.mine && b.state().near[0]?.mine);
  const f = file('Trip/a.jpg', 5000);
  await a.sendNearby(a.state().near[0].sid, [path.dirname(f)]);
  await until(() => fs.existsSync(path.join(root, 'Sara/dl/Sende/Trip/a.jpg'))); same(f, path.join(root, 'Sara/dl/Sende/Trip/a.jpg'));
  b.setVisibility('hidden'); await until(() => a.state().near.length === 0);
  b.rename('Office'); assert.equal(b.state().name, 'Office'); b.rename(''); assert.equal(b.state().name, 'Sara');
});

test('a phone at the QR page is asked for too, and a room saves to disk', { skip: !require('fs').existsSync(path.join(__dirname, '../../rooms/node_modules')) && 'run npm ci in rooms first' }, async () => {
  const PORT = 8798, dir = path.join(__dirname, '../../rooms');
  const dev = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--inspector-port', '0'], { cwd: dir, stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  try {
    await until(() => fetch(`http://127.0.0.1:${PORT}/`).then(r => r.ok, () => false), 30000);
    const a = await hub('PC1', 28931, 28932, { rooms: `http://127.0.0.1:${PORT}` }), b = await hub('PC2', 28932, 28931, { rooms: `http://127.0.0.1:${PORT}` });
    const q = `p=${a.pin}&c=web`, base = `http://127.0.0.1:${a.host.port}`, post = (u, body) => fetch(base + u, { method: 'POST', body }).then(async r => ({ code: r.status, ...(await r.json()) }));
    const o = await post('/api/offer?' + q, JSON.stringify({ files: [{ n: 'x.txt', s: 3 }] })); assert.equal(o.answer, 'PENDING');
    assert.equal((await fetch(`${base}/api/chunk?${q}&name=x.txt&size=3&i=0`, { method: 'PUT', body: 'abc' })).status, 403);
    a.answer(o.id, true); assert.equal((await post(`/api/start?${q}&name=x.txt&size=3`)).done, false);

    const { newCode } = await import('../src/engine/link.mjs'), code = newCode();
    await a.openRoom(code, true); await until(() => a.state().room.phase === 'waiting'); await b.openRoom(code, false);
    await until(() => a.state().room.phase === 'check' && b.state().room.phase === 'check'); assert.equal(a.state().room.check, b.state().room.check);
    a.room.agree(true); b.room.agree(true); await until(() => a.state().devices[0]?.room && b.state().devices[0]?.room);
    const big = file('room.mp4', 50e6); await a.send([big], 'room');
    b.answer((await until(() => b.state().ask)).id, true);
    await until(() => b.room.incoming[0]?.bytes > 20e6); b.room.ws.close();
    await until(() => b.state().history.some(h => h.name === 'room.mp4'), 20000); same(big, path.join(root, 'PC2/dl/Sende/room.mp4'));
    assert.equal(b.room.incoming[0].blob, undefined, 'not kept in memory');
  } finally { if (process.platform === 'win32') try { execFileSync('taskkill', ['/PID', String(dev.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } else dev.kill(); }
}, { timeout: 60000 });
