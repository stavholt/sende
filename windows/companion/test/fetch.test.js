'use strict';
const test = require('node:test'), assert = require('node:assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { download } = require('../lib/fetch');
const data = crypto.randomBytes(1_234_567), hash = crypto.createHash('sha256').update(data).digest('hex');
async function site(t, twist = () => {}) {
  const s = http.createServer((q, r) => { const m = q.headers.range.match(/(\d+)-(\d+)/), body = data.subarray(+m[1], +m[2] + 1); s.asked = (s.asked || 0) + 1; if (twist(s.asked, r, body)) return; r.writeHead(206); r.end(body); });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); });
  return { s, url: `http://127.0.0.1:${s.address().port}/`, size: data.length, sha256: hash, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sende-f-')), 'm.bin') };
}
test('arrives whole over several connections', async t => { const w = await site(t); let last = 0; await download(w, { piece: 100_000, progress: n => { last = n; } }); assert.ok(fs.readFileSync(w.file).equals(data)); assert.equal(last, data.length); assert.equal(fs.readdirSync(path.dirname(w.file)).length, 1); });
test('a broken connection is tried again', async t => { const w = await site(t, (n, r, b) => { if (n % 4 === 1) { r.writeHead(206); r.write(b.subarray(0, 500)); setTimeout(() => r.destroy(), 5); return true; } }); await download(w, { piece: 200_000, lines: 3 }); assert.ok(fs.readFileSync(w.file).equals(data)); });
test('cancelled, it goes on where it stopped', async t => { const w = await site(t), c = new AbortController(); await assert.rejects(download(w, { piece: 50_000, lines: 2, signal: c.signal, progress: n => { if (n > 400_000) c.abort(); } }), /Cancelled/); const before = w.s.asked; await download(w, { piece: 50_000 }); assert.ok(w.s.asked - before < 20); assert.ok(fs.readFileSync(w.file).equals(data)); });
test('a damaged file is thrown away', async t => { const w = await site(t); await assert.rejects(download({ ...w, sha256: 'x' }, { piece: 300_000 }), /damaged/); assert.deepEqual(fs.readdirSync(path.dirname(w.file)), []); });
test('a site that ignores the piece isn’t trusted', async t => { const w = await site(t, (n, r) => { r.writeHead(200); r.end(data); return true; }); await assert.rejects(download(w, { piece: 300_000 }), /answered 200/); });
