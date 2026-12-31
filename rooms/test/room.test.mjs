// Runs against the real server code on this computer (wrangler dev). Nothing goes online.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { RoomLink, newCode, readCode } from '../public/link.js';

const PORT = 8799, WS = `ws://127.0.0.1:${PORT}`;
let dev;
const until = async (what, ms = 10000) => { const end = Date.now() + ms; while (!(await what())) { if (Date.now() > end) throw new Error('waited too long: ' + what); await new Promise(r => setTimeout(r, 15)); } };
before(async () => {
  dev = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--inspector-port', '0'], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  await until(() => fetch(`http://127.0.0.1:${PORT}/`).then(r => r.ok, () => false), 40000);
}, { timeout: 45000 });
after(() => { if (process.platform === 'win32') try { execFileSync('taskkill', ['/PID', String(dev.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } else dev.kill(); });

const open = (code, create, name) => new RoomLink({ server: WS, code, create, name, retryMs: 50 });
const raw = (code, role, me) => new Promise(r => { const w = new WebSocket(`${WS}/room/${code}?role=${role}&me=${me}`); const got = []; w.onmessage = e => got.push(e.data); w.onclose = e => r({ code: e.code, got }); w.onopen = () => setTimeout(() => r({ w, got }), 250); });

test('two devices meet, check the number, and send both ways', async () => {
  const code = newCode(), a = open(code, true, 'Ali');
  await until(() => a.phase === 'waiting');
  const b = open(code, false, 'Sara');
  await until(() => a.phase === 'check' && b.phase === 'check');
  assert.equal(a.check, b.check); assert.match(a.check, /^\d{4}$/); assert.deepEqual([a.peer, b.peer], ['Sara', 'Ali']);
  a.agree(true); b.agree(true);
  await until(() => a.phase === 'ready' && b.phase === 'ready');
  const big = crypto.getRandomValues(new Uint8Array(65536)), film = new File(Array(320).fill(big), 'film.mp4');
  a.send([film, new File([], 'empty.txt')]); a.sendText('سلام');
  await until(() => b.waiting());
  assert.deepEqual(b.waiting().files.map(f => f.size), [film.size, 0]); assert.equal(b.incoming.length, 0);
  b.answer(b.waiting(), true);
  b.ws.close(); // the connection drops
  await until(() => b.incoming.some(t => t.bytes > 3e6));
  a.ws.close(); // and again, in the middle
  await until(() => b.incoming.length === 2 && b.incoming.every(t => t.state === 'done') && a.outgoing.every(t => t.state === 'done'), 25000);
  assert.deepEqual(Buffer.from(await b.incoming[0].blob.arrayBuffer()), Buffer.from(await film.arrayBuffer()));
  assert.equal(b.notes[0], 'سلام');
  b.send([new File(['no'], 'no.txt')]);
  await until(() => a.waiting()); a.answer(a.waiting(), false);
  await until(() => b.outgoing[0].state === 'failed'); assert.equal(b.outgoing[0].declined, true);
  a.stop(); await until(() => b.phase === 'ended'); assert.equal(b.why, 'left');
});

test('codes: unknown, taken and full', async () => {
  const code = newCode();
  assert.equal((await raw(code, 'join', 'a'.repeat(24))).code, 4004);
  await raw(code, 'create', 'a'.repeat(24));
  assert.equal((await raw(code, 'create', 'b'.repeat(24))).code, 4009);
  await raw(code, 'join', 'b'.repeat(24));
  assert.equal((await raw(code, 'join', 'c'.repeat(24))).code, 4008);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/room/ABCDO`)).status, 404);
  assert.equal(readCode('ab cde'), 'ABCDE'); assert.equal(readCode('abcd1'), '');
});

test("a device can't pretend to be the server or send huge messages", async () => {
  const code = newCode(), a = await raw(code, 'create', 'a'.repeat(24)), b = await raw(code, 'join', 'b'.repeat(24));
  b.w.send('{"s":"left"}'); b.w.send('{"h":9}');
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(a.got, ['{"s":"waiting"}', '{"s":"ready"}', '{"h":9}']);
  const closed = new Promise(r => { b.w.onclose = e => r(e.code); });
  b.w.send(new Uint8Array(300 * 1024));
  assert.equal(await closed, 4000);
});
