'use strict';
// Serves the Sende web page to phones that scan the QR code (iPhone or Android, no app needed).
// Speaks the same language as the Android app's TransferServer.kt.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { safeName, safeDir, uniquePath, expand, workFolder } = require('./names');
const { writeZip } = require('./zip');
const { Offers } = require('./offers');
const { hmac, sha, same } = require('./handshake');

const CHUNK = 16 * 1024 * 1024;
const MAX_SIZE = 2 ** 42;
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', m4a: 'audio/mp4', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', zip: 'application/zip' };
const typeOf = n => TYPES[path.extname(n).slice(1).toLowerCase()] || 'application/octet-stream';
const MAX_OFFER = 4_000_000, HIDDEN = 'hidden';
class HttpError extends Error { constructor(code, msg, more) { super(msg); this.code = code; this.more = more; } }

function deviceName(agent = '') {
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return 'Android phone';
  return 'Other device';
}

/**
 * rules: who may send, and whether to ask: { senderPin(), autoAccept(), open(), pairKey(id) }. Without them everything is saved.
 * inbox: { sid, pairing } for "nearby": there's no page and no code, only offers from other Sende apps.
 * opts: { dest(), pin(), name, id, page: Buffer, thumb(path) -> Buffer|null, onDone(t), onText(text, from) }
 */
class Host {
  constructor(opts) {
    this.o = { thumb: async () => null, onDone() {}, onText() {}, ...opts };
    this.offers = new Offers();
    this.nonces = new Set();
    this.outbox = []; // { id, name, size, path } or, for folders, { id, name, size, files: [...] }
    this.notes = [];
    this.transfers = [];
    this.clients = new Map();
    this.arriving = new Map();
    this.wrong = new Map();
    this.refused = new Set(); // cancelled here: client|file
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => {
      if (res.headersSent) return res.destroy();
      if (!res.socket || res.socket.destroyed) return; // (req itself counts as destroyed once it has been read)
      res.setHeader('Connection', 'close');
      this.json(res, Number.isInteger(e.code) ? e.code : 500, { error: e.message, ...e.more });
      req.resume();
    }));
    this.server.keepAliveTimeout = 30000;
    this.server.requestTimeout = 0; // big pieces on slow links must not be cut off
  }

  /** Uses the usual port, or any free one if another program has it. */
  listen(port = 8775, address = '0.0.0.0') {
    const go = p => new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(p, address, () => { this.server.removeListener('error', reject); resolve(this.port); }); });
    return go(port).catch(e => { if (e.code === 'EADDRINUSE' || e.code === 'EACCES') return go(0); throw e; });
  }
  get port() { return this.server.address()?.port || 0; }
  close() { this.server.closeAllConnections(); return new Promise(r => this.server.close(() => r())); }

  async offer(paths) {
    let n = 0;
    for (const p of paths) {
      const files = await expand([p]);
      if (!files.length) continue;
      n += files.length;
      const id = crypto.randomBytes(6).toString('hex');
      const st = await fsp.stat(p);
      if (st.isFile()) this.outbox.push({ id, name: path.basename(p), size: st.size, path: p, mtime: files[0].mtime });
      else this.outbox.push({ id, name: path.basename(p), size: files.reduce((a, f) => a + f.size, 0), files: files.map(f => ({ path: f.path, name: `${f.dir}/${f.name}`, size: f.size, mtime: f.mtime })) });
    }
    return n;
  }
  offerText(text) { this.notes.push({ id: 'n' + crypto.randomBytes(4).toString('hex'), text }); }

  /** Phones that asked for something in the last few seconds. */
  connected() { return [...this.clients.values()].filter(c => Date.now() - c.seen < 12000); }

  json(res, code, body) {
    const b = Buffer.from(JSON.stringify(body));
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': b.length, 'Cache-Control': 'no-store' });
    res.end(b);
  }

  async check(req, q) {
    const from = req.socket.remoteAddress, pin = String(this.o.pin()), given = q.get('p') || '';
    if (!given) throw new HttpError(403, 'not remembered');
    const tried = this.wrong.get(from) || new Set();
    if (tried.size >= 10) throw new HttpError(403, 'Too many wrong codes. Close Sende on the computer and open it again.');
    if (given.length === pin.length && crypto.timingSafeEqual(Buffer.from(given.padEnd(16).slice(0, 16)), Buffer.from(pin.padEnd(16).slice(0, 16)))) return;
    this.wrong.set(from, tried.add(given.slice(0, 32)));
    await new Promise(r => setTimeout(r, 1000)); // slow down guessing
    throw new HttpError(403, 'wrong PIN');
  }

  client(req, q) {
    const id = (q.get('c') || '').replace(/[^a-z0-9]/gi, '').slice(0, 32);
    if (!this.clients.has(id) && this.clients.size < 64) this.clients.set(id, { id, name: '', seen: 0 });
    const c = this.clients.get(id) || { id: '' };
    if (!c.name) {
      const kind = deviceName(req.headers['user-agent']), same = [...this.clients.values()].filter(x => x !== c && x.kind === kind).length;
      c.kind = kind; c.name = same ? `${kind} ${same + 1}` : kind;
    }
    c.seen = Date.now();
    return c;
  }

  track(t) { const x = { id: crypto.randomUUID(), bytes: 0, state: 'active', error: '', at: Date.now(), open: new Set(), ...t }; this.transfers.push(x); return x; }
  /** Stops one transfer at once, in either direction. The other device can't pick it up again unless it's sent anew. */
  cancel(id) {
    const t = this.transfers.find(x => x.id === id && x.state === 'active');
    if (!t) return false;
    t.state = 'cancelled';
    if (!t.out) {
      const key = `${t.client}|${t.key}`, s = this.arriving.get(key);
      this.refused.add(key);
      this.arriving.delete(key);
      s?.then(async x => { await x.writing.catch(() => {}); await new Promise(r => setTimeout(r, 300)); await fsp.rm(x.part, { force: true }); await fsp.rm(x.note, { force: true }); }).catch(() => {});
    }
    for (const o of t.open) o.destroy();
    return true;
  }
  /** Remembers what to hang up when it's cancelled. */
  hold(t, what) { t.open.add(what); what.once('close', () => t.open.delete(what)); }

  done(t) { if (t.state === 'done' || t.state === 'cancelled') return; t.state = 'done'; t.bytes = t.size; this.o.onDone(t); }

  going(item, c) {
    const old = this.transfers.findLast(t => t.out && t.item === item.id && t.client === c.id);
    if (old?.state === 'cancelled') throw new HttpError(410, 'Cancelled on the computer');
    return old || this.track({ out: true, item: item.id, client: c.id, peer: c.name, name: item.files ? item.name + '.zip' : item.name, size: item.size, path: item.path });
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x'), q = url.searchParams, p = url.pathname, route = `${req.method} ${p}`;
    if (!this.o.inbox && (route === 'GET /' || route === 'GET /index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': this.o.page.length, 'Cache-Control': 'no-store' });
      return res.end(this.o.page);
    }
    if (route === 'GET /favicon.ico') { res.writeHead(204); return res.end(); }
    if (this.o.inbox) return this.inbox(route, p, q, req, res);
    await this.check(req, q);
    const c = this.client(req, q);
    const find = id => this.outbox.find(f => f.id === id) || (() => { throw new HttpError(404, 'not found'); })();
    switch (route) {
      case 'GET /api/ping': return this.json(res, 200, { ok: true, mode: 'both', device: typeof this.o.name === 'function' ? this.o.name() : this.o.name, id: this.o.id, remembered: true });
      case 'GET /api/outbox': return this.json(res, 200, {
        files: this.outbox.filter(f => this.transfers.findLast(x => x.out && x.item === f.id && x.client === c.id)?.state !== 'cancelled').map(f => {
          const t = this.transfers.find(x => x.out && x.item === f.id && x.client === c.id), type = f.files ? 'application/zip' : typeOf(f.name);
          return { id: f.id, name: f.name, size: f.size, type, files: f.files ? f.files.length : 0, thumb: !f.files && /^(image|video)\//.test(type), heic: false, sent: t ? t.bytes : 0, done: !!t && t.state === 'done' };
        }),
        texts: this.notes,
      });
      case 'POST /api/offer': return this.json(res, 200, this.offered(await this.body(req, MAX_OFFER), q, c, req, '', false));
      case 'POST /api/text': {
        await this.takeText(req, c.name);
        return this.json(res, 200, { ok: true });
      }
      case 'POST /api/start': await this.gate(q, c, req, true); return this.json(res, 200, await this.start(q, c));
      case 'PUT /api/chunk': await this.gate(q, c, req, false); return this.json(res, 200, await this.chunk(q, c, req));
      case 'POST /api/finish': await this.gate(q, c, req, false); return this.json(res, 200, await this.finish(q, c));
      case 'GET /zip': {
        const ids = new Set((q.get('ids') || '').split(',')), items = this.outbox.filter(f => ids.has(f.id) && !f.files);
        if (!items.length) throw new HttpError(404, 'not found');
        const used = new Set();
        const files = items.map(i => { let n = i.name; for (let k = 1; used.has(n.toLowerCase()); k++) { const e = path.extname(i.name); n = `${i.name.slice(0, i.name.length - e.length)} (${k})${e}`; } used.add(n.toLowerCase()); const t = this.going(i, c); t.bytes = 0; t.state = 'active'; this.hold(t, res); return { path: i.path, name: n, mtime: i.mtime, t }; });
        this.zipHead(res, 'Sende files.zip');
        await writeZip(res, files, { onBytes: (f, n) => { f.t.bytes += n; }, onFile: f => this.done(f.t) });
        return res.end();
      }
    }
    if (p.startsWith('/api/offer/')) return this.offerState(p, req, res);
    if (req.method === 'GET' && p.startsWith('/thumb/')) {
      const f = find(p.slice(7)), b = f.path && await this.o.thumb(f.path);
      if (!b) throw new HttpError(404, 'no picture');
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': b.length, 'Cache-Control': 'max-age=3600' });
      return res.end(b);
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/dl/')) return this.download(req, res, find(decodeURIComponent(p.slice(4))), c, q.get('view') === '1');
    throw new HttpError(404, 'not found');
  }

  // ---------------------------------------------------------------- asking first

  async body(req, max) {
    const parts = []; let n = 0;
    for await (const b of req) { n += b.length; if (n > max) throw new HttpError(413, 'That is too much at once. Send it as a file or folder.'); parts.push(b); }
    return Buffer.concat(parts);
  }

  async takeText(req, from) {
    const text = (await this.body(req, 200000)).toString('utf8').trim();
    if (!text) throw new HttpError(400, 'no text');
    this.o.onText(text, from);
  }

  /** Everything another Sende app may ask while this computer is only waiting for files. */
  async inbox(route, p, q, req, res) {
    const r = this.o.rules;
    if (p.startsWith('/api/offer/')) return this.offerState(p, req, res);
    if (route === 'POST /api/offer') {
      const body = await this.body(req, MAX_OFFER), n = q.get('n') || '', key = r.pairKey(q.get('id') || '');
      const mine = !!key && n.length >= 16 && !this.nonces.has(n) && same(q.get('mac'), hmac(key, `offer|${this.o.inbox.sid}|${n}|${sha(body).toString('hex')}`));
      if (mine) this.nonces.add(n);
      if (!mine && !r.open()) throw new HttpError(403, HIDDEN);
      const c = this.client(req, q);
      c.name = String(q.get('from') || 'Sende').trim().slice(0, 60);
      const a = this.offered(body, q, c, req, c.name, mine);
      return this.json(res, 200, mine ? { ...a, mac: hmac(key, 'yes|' + n) } : a);
    }
    if (route === 'POST /api/pair') { if (!r.open()) throw new HttpError(403, HIDDEN); return this.json(res, 200, this.o.inbox.pairing.handle(q)); }
    const o = this.offers.find(q.get('o'));
    if (!o || o.answer !== 'ACCEPTED') throw new HttpError(403, 'not accepted');
    const c = this.clients.get(o.client) || { id: o.client, name: o.from };
    if (route === 'POST /api/text') { if (!o.texts) throw new HttpError(403, 'not accepted'); await this.takeText(req, o.from); return this.json(res, 200, { ok: true }); }
    if (!['POST /api/start', 'PUT /api/chunk', 'POST /api/finish'].includes(route)) throw new HttpError(404, 'not found');
    if (!this.offers.covers(o, this.args(q).key)) throw new HttpError(403, 'not accepted');
    return this.json(res, 200, route === 'POST /api/start' ? await this.start(q, c) : route === 'PUT /api/chunk' ? await this.chunk(q, c, req) : await this.finish(q, c));
  }

  offered(body, q, c, req, from, mine) {
    const r = this.o.rules;
    if (r && !mine) this.checkSenderPin(q, req);
    let j;
    try { j = JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'bad offer'); }
    const files = (Array.isArray(j.files) ? j.files : []).map(f => { const x = { dir: safeDir(f.d), name: safeName(f.n), size: Number(f.s) }; if (!Number.isSafeInteger(x.size) || x.size < 0) throw new HttpError(400, 'bad size'); x.key = `${x.dir}|${x.name}|${x.size}`; return x; });
    const texts = Math.min(200, Math.max(0, Number(j.texts) || 0));
    if (!files.length && !texts) throw new HttpError(400, 'bad offer');
    // Sending something again after it was cancelled is a new try, and asks again.
    const again = files.filter(f => this.refused.delete(`${c.id}|${f.key}`)).map(f => f.key);
    if (again.length) for (const o of this.offers.list) if (o.client === c.id) for (const k of again) o.keys.delete(k);
    // Choosing the same files again to continue doesn't ask twice.
    const before = this.offers.list.filter(o => o.client === c.id && o.answer === 'ACCEPTED');
    const accept = !r || (mine && r.autoAccept()) || (!this.o.inbox && !texts && files.every(f => before.some(o => this.offers.covers(o, f.key))));
    const o = this.offers.add({ client: c.id, from: from || c.name, mine, files, texts }, req.socket.remoteAddress, accept);
    return { id: o.id, answer: o.answer };
  }

  offerState(p, req, res) {
    const o = this.offers.find(p.split('/')[3]);
    if (!o) throw new HttpError(404, 'not found');
    if (req.method === 'POST' && p.endsWith('/cancel')) this.offers.gone(o.id);
    o.seen = Date.now();
    return this.json(res, 200, { id: o.id, answer: o.answer });
  }

  checkSenderPin(q, req) {
    const want = this.o.rules.senderPin(), given = q.get('s') || '', who = 'sender ' + req.socket.remoteAddress;
    if (!want || same(given, want)) return;
    const tried = this.wrong.get(who) || new Set();
    if (tried.size >= 10) throw new HttpError(403, 'Too many wrong PINs. Close Sende on the computer and open it again.');
    if (given) this.wrong.set(who, tried.add(given.slice(0, 32)));
    throw new HttpError(401, 'This computer asks senders for a PIN.', { pin: true });
  }

  /** Nothing is written unless it was accepted. A page from an older version doesn't ask, so its first file waits here. */
  async gate(q, c, req, mayAsk) {
    if (!this.o.rules) return;
    const a = this.args(q), mine = this.offers.list.filter(o => o.client === c.id);
    if (mine.some(o => o.answer === 'ACCEPTED' && this.offers.covers(o, a.key))) return;
    if (!mayAsk) throw new HttpError(403, 'not accepted');
    this.checkSenderPin(q, req);
    let o = mine.find(x => x.open && x.answer === 'PENDING');
    if (o) { if (!o.keys.has(a.key)) { o.keys.add(a.key); o.files.push(a); } } else o = this.offers.add({ client: c.id, from: c.name, mine: false, files: [a], open: true }, req.socket.remoteAddress, false);
    const answer = await this.offers.wait(o, 50000);
    if (answer !== 'ACCEPTED') throw new HttpError(403, answer === 'DECLINED' ? 'Declined on the computer' : 'Nobody accepted it on the computer. Try again.');
  }

  zipHead(res, name) { res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' }); }

  async download(req, res, item, c, view) {
    if (item.files) {
      const t = this.going(item, c);
      this.zipHead(res, item.name + '.zip');
      if (req.method === 'HEAD') return res.end();
      t.bytes = 0; t.state = 'active'; this.hold(t, res);
      await writeZip(res, item.files, { onBytes: (_f, n) => { t.bytes += n; } });
      res.end();
      return this.done(t);
    }
    const st = await fsp.stat(item.path).catch(() => null);
    if (!st || !st.isFile()) throw new HttpError(404, 'This file was moved or deleted on the computer.');
    const size = st.size;
    let start = 0, end = size - 1, code = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.range || '').trim());
    if (m && (m[1] || m[2]) && size) {
      if (m[1]) { start = Number(m[1]); end = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1); } else start = Math.max(0, size - Number(m[2]));
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0, Connection: 'close' }); return res.end(); }
      code = 206;
    }
    const t = view ? { size } : this.going(item, c);
    const h = { 'Content-Type': typeOf(item.name), 'Content-Disposition': view ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(item.name)}`, 'Accept-Ranges': 'bytes', 'Content-Length': size ? end - start + 1 : 0, 'Cache-Control': 'no-store' };
    if (code === 206) h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(code, h);
    if (req.method === 'HEAD') return res.end();
    if (!view) this.hold(t, res);
    if (!size) { res.end(); if (!view) this.done(t); return; }
    let at = start;
    const count = new Transform({ transform(b, _e, cb) { at += b.length; if (at > (t.bytes || 0)) t.bytes = at; cb(null, b); } });
    await pipeline(fs.createReadStream(item.path, { start, end, highWaterMark: 1 << 20 }), count, res).catch(() => {});
    if (!view && t.bytes >= size && at === end + 1) this.done(t);
  }

  // ---------------------------------------------------------------- receiving

  args(q) {
    if (!q.has('name') || !q.has('size')) throw new HttpError(400, 'missing name or size');
    const size = Number(q.get('size'));
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SIZE) throw new HttpError(400, 'bad size');
    const name = safeName(q.get('name')), dir = safeDir(q.get('dir'));
    return { name, dir, size, key: `${dir}|${name}|${size}` };
  }

  /** The half-received file, picked up from the last time if there is one. */
  session(a, c) {
    const key = `${c.id}|${a.key}`;
    if (!this.arriving.has(key)) {
      const first = ![...this.arriving.keys()].some(k => k.endsWith('|' + a.key));
      const p = this.load(a, c, first ? '' : '.' + (c.id || 'x').slice(0, 8));
      p.catch(() => this.arriving.delete(key));
      this.arriving.set(key, p);
    }
    return this.arriving.get(key);
  }

  async load(a, c, extra) {
    const tmp = await workFolder(this.o.dest());
    const base = path.join(tmp, crypto.createHash('sha1').update(a.key).digest('hex').slice(0, 16) + extra), part = base + '.part', note = base + '.json';
    let have = new Set();
    const st = await fsp.stat(part).catch(() => null);
    if (st && st.size === a.size) { try { const m = JSON.parse(await fsp.readFile(note, 'utf8')); if (m.chunk === CHUNK && m.key === a.key) have = new Set(m.have); } catch { /* start over */ } }
    if (!have.size) { const fh = await fsp.open(part, 'w'); await fh.truncate(a.size); await fh.close(); }
    const t = this.track({ out: false, client: c.id, peer: c.name, name: a.name, dir: a.dir, size: a.size, key: a.key });
    for (const i of have) t.bytes += Math.min(CHUNK, a.size - i * CHUNK);
    return { ...a, part, note, have, t, writing: Promise.resolve() };
  }

  target(a) { return path.join(this.o.dest(), ...a.dir.split('/').filter(Boolean), a.name); }

  async start(q, c) {
    const a = this.args(q);
    if (this.refused.has(`${c.id}|${a.key}`)) throw new HttpError(403, 'Cancelled on the computer');
    const st = await fsp.stat(this.target(a)).catch(() => null);
    if (!this.arriving.has(`${c.id}|${a.key}`) && st && st.isFile() && st.size === a.size) {
      const t = this.track({ out: false, client: c.id, peer: c.name, name: a.name, size: a.size, path: this.target(a), already: true });
      t.bytes = a.size; t.state = 'done';
      return { done: true };
    }
    const s = await this.session(a, c);
    return { done: false, chunk: CHUNK, have: [...s.have].sort((x, y) => x - y) };
  }

  async chunk(q, c, req) {
    const a = this.args(q);
    if (this.refused.has(`${c.id}|${a.key}`)) throw new HttpError(403, 'Cancelled on the computer');
    const i = Number(q.get('i')), length = Number(req.headers['content-length']);
    if (!(Number.isInteger(i) && i >= 0 && i < Math.ceil(a.size / CHUNK))) throw new HttpError(400, 'bad chunk index');
    if (length !== Math.min(CHUNK, a.size - i * CHUNK)) throw new HttpError(400, 'bad chunk length');
    const s = await this.session(a, c);
    this.hold(s.t, req.socket);
    let n = 0;
    const count = new Transform({ transform(b, _e, cb) { n += b.length; if (n > length) return cb(new HttpError(400, 'too much data')); s.t.bytes += b.length; cb(null, b); } });
    try {
      await pipeline(req, count, fs.createWriteStream(s.part, { flags: 'r+', start: i * CHUNK }));
      if (n !== length) throw new Error('upload interrupted');
    } catch (e) { s.t.bytes -= n; throw e; }
    if (s.have.has(i)) s.t.bytes -= n; else s.have.add(i);
    const note = JSON.stringify({ chunk: CHUNK, key: a.key, have: [...s.have] });
    s.writing = s.writing.then(() => fsp.writeFile(s.note, note)).catch(() => {});
    return { ok: true };
  }

  async finish(q, c) {
    const a = this.args(q);
    if (this.refused.has(`${c.id}|${a.key}`)) throw new HttpError(403, 'Cancelled on the computer');
    const key = `${c.id}|${a.key}`, s = await this.session(a, c);
    const missing = Math.ceil(a.size / CHUNK) - s.have.size;
    if (missing) return { ok: false, missing };
    await s.writing;
    this.arriving.delete(key);
    await fsp.mkdir(path.dirname(this.target(a)), { recursive: true });
    const to = await uniquePath(this.target(a));
    await fsp.rename(s.part, to);
    await fsp.rm(s.note, { force: true });
    const mtime = Number(q.get('mtime') || 0) / 1000;
    if (mtime > 0) await fsp.utimes(to, mtime, mtime).catch(() => {});
    s.t.path = to; s.t.savedAs = path.basename(to);
    this.done(s.t);
    return { ok: true, saved: path.basename(to) };
  }
}

module.exports = { Host, CHUNK };
