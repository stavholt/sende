'use strict';
// Downloads one big file over several connections at once, goes on where it stopped, and only keeps it when it's exactly right.
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const PIECE = 8 << 20;

const sha256 = async file => { const h = crypto.createHash('sha256'); for await (const d of fs.createReadStream(file, { highWaterMark: 1 << 20 })) h.update(d); return h.digest('hex'); };

/** { url, size, sha256, file }. progress(bytes) is told how much is there. signal ends it; what arrived stays for the next time. */
async function download({ url, size, sha256: want, file }, { lines = 12, progress = () => {}, signal, piece = PIECE, get = fetch } = {}) {
  const part = file + '.part', list = file + '.pieces', count = Math.ceil(size / piece);
  let done = new Set();
  try { const j = JSON.parse(await fsp.readFile(list, 'utf8')); if (j.size === size && j.piece === piece && j.sha256 === want && fs.existsSync(part)) done = new Set(j.done); } catch { /* from the start */ }
  const f = await fsp.open(part, fs.existsSync(part) ? 'r+' : 'w+');
  const long = i => Math.min(piece, size - i * piece);
  let have = [...done].reduce((n, i) => n + long(i), 0), saving = Promise.resolve();
  const save = () => saving = saving.then(() => fsp.writeFile(list, JSON.stringify({ size, piece, sha256: want, done: [...done] }))).catch(() => {});
  progress(have);
  const todo = Array.from({ length: count }, (_, i) => i).filter(i => !done.has(i));
  const stop = new AbortController(), end = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const one = async i => {
    for (let tries = 0; ; tries++) {
      let came = 0;
      try {
        const from = i * piece, r = await get(url, { headers: { range: `bytes=${from}-${from + long(i) - 1}`, 'user-agent': 'Sende' }, signal: AbortSignal.any([end, AbortSignal.timeout(120000)]) });
        // A whole file instead of a piece would be written over everything else.
        if (r.status !== 206) { await r.body?.cancel(); throw Object.assign(new Error(`The download site answered ${r.status}.`), { final: r.status === 404 || r.status === 200 }); }
        for await (const d of r.body) { if (came + d.length > long(i)) throw new Error('too much'); await f.write(d, 0, d.length, from + came); came += d.length; have += d.length; progress(have); }
        if (came !== long(i)) throw new Error('cut off');
        done.add(i); save(); return;
      } catch (e) {
        have -= came; progress(have);
        if (end.aborted || e.final || tries >= 6) throw e;
        await new Promise(r => setTimeout(r, Math.min(15000, 500 * 2 ** tries)));
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(lines, todo.length) }, async () => { while (todo.length && !end.aborted) await one(todo.shift()); }));
    if (signal?.aborted) throw new Error('Cancelled');
  } catch (e) { stop.abort(); await save(); throw signal?.aborted ? Object.assign(new Error('Cancelled'), { cancelled: true }) : e; } finally { await saving; await f.close().catch(() => {}); }
  if ((await fsp.stat(part)).size !== size || await sha256(part) !== want) { await fsp.rm(part, { force: true }); await fsp.rm(list, { force: true }); throw new Error('The download arrived damaged. Try again.'); }
  await fsp.rename(part, file); await fsp.rm(list, { force: true });
  return file;
}
module.exports = { download, sha256, PIECE };
