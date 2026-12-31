'use strict';
// A direct link to the Sende app on an Android phone: no browser in between.
//   Sending: files go in 16 MB pieces, 4 at a time, and continue where they stopped.
//   Receiving: whatever the phone offers is saved, and continues after a dropped connection.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { safeName, uniquePath, expand, workFolder } = require('./names');

const LANES = 4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
class PhoneError extends Error { constructor(code, msg, json = {}) { super(msg); this.code = code; this.json = json; } }

class PhoneLink extends EventEmitter {
  /** phone: { id, name, address, port }. auth: { p: pin } or { k: key }. */
  constructor({ phone, auth, clientId, dest, autoSave = () => true, pollMs = 1500, retryMs = 2000, retries = 30 }) {
    super();
    Object.assign(this, { phone, auth, clientId, dest, autoSave, pollMs, retryMs, retries });
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
    this.transfers = [];
    this.texts = [];
    this.offered = [];
    this.online = false;
    this.closed = false;
    this.queue = [];
    this.taking = new Map();
  }

  open(method, route, params = {}, { headers = {}, signal } = {}) {
    const q = new URLSearchParams({ ...params, ...this.auth, c: this.clientId });
    return http.request({ host: this.phone.address, port: this.phone.port, method, path: `${route}?${q}`, agent: this.agent, headers: { 'User-Agent': 'Sende Windows', ...headers }, signal, timeout: 60000 });
  }

  /** One request with a JSON answer. body is a Buffer, a string, or a stream with a length. */
  async call(method, route, params, { body, length, signal } = {}) {
    const size = length ?? (body ? Buffer.byteLength(body) : 0);
    const req = this.open(method, route, params, { headers: { 'Content-Length': size }, signal });
    const answer = new Promise((resolve, reject) => {
      req.on('response', resolve);
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('The phone stopped answering')));
    });
    answer.catch(() => {});
    if (body && typeof body.pipe === 'function') pipeline(body, req).catch(e => req.destroy(e));
    else req.end(body);
    const res = await answer;
    const parts = [];
    for await (const p of res) parts.push(p);
    let json = {};
    try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* not JSON */ }
    if (res.statusCode !== 200) throw new PhoneError(res.statusCode, json.error || `The other device answered ${res.statusCode}`, json);
    return json;
  }

  /** Throws a PhoneError with code 403 if the code or key is wrong. */
  async connect() {
    const r = await this.call('GET', '/api/ping');
    if (r.mode !== 'both') throw new PhoneError(409, 'On the phone, tap Connect a computer first.');
    if (r.device) this.phone.name = r.device;
    this.setOnline(true);
    this.poll();
  }

  /** Asks the phone to accept this computer without a code next time. Returns the key to keep. */
  async remember(name) {
    const key = crypto.randomBytes(24).toString('hex');
    await this.call('POST', '/api/trust', { key, name });
    this.auth = { k: key };
    return key;
  }

  setOnline(on) {
    if (on === this.online) return;
    this.online = on;
    this.emit('change');
  }

  async poll() {
    let misses = 0;
    while (!this.closed) {
      try {
        const r = await this.call('GET', '/api/outbox');
        misses = 0;
        this.setOnline(true);
        for (const n of r.texts || []) if (!this.texts.some(x => x.id === n.id)) { this.texts.push({ id: n.id, text: String(n.text), at: Date.now() }); this.emit('text', n.text); }
        const before = JSON.stringify(this.offered.map(f => [f.id, f.done]));
        this.offered = (r.files || []).filter(f => f && typeof f.id === 'string');
        if (JSON.stringify(this.offered.map(f => [f.id, f.done])) !== before) this.emit('change');
        if (this.autoSave()) this.saveAll();
      } catch (e) {
        if (this.closed) return;
        // The phone made a new session, so this one is over.
        if (e.code === 403 || e.code === 409) { this.close(); return; }
        if (++misses >= 3) this.setOnline(false);
      }
      await sleep(this.pollMs);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.online = false;
    for (const t of this.transfers) if (t.state === 'active' || t.state === 'waiting') { t.state = 'failed'; t.error = 'The phone disconnected'; t.stop.abort(); }
    this.agent.destroy();
    this.emit('closed');
  }

  add(t) {
    const x = { id: crypto.randomUUID(), bytes: 0, state: 'waiting', error: '', at: Date.now(), stop: new AbortController(), ...t };
    this.transfers.push(x);
    return x;
  }

  finish(t, state, error = '') {
    if (t.state === 'done' || t.state === 'cancelled') return;
    t.state = state;
    t.error = error;
    if (state === 'done') { t.bytes = t.size; this.emit('done', t); }
  }

  cancel(id) {
    const t = this.transfers.find(x => x.id === id);
    if (!t || (t.state !== 'active' && t.state !== 'waiting')) return;
    this.finish(t, 'cancelled');
    t.stop.abort();
  }

  // ---------------------------------------------------------------- sending

  async send(paths) {
    const files = await expand(paths);
    for (const f of files) this.queue.push(this.add({ out: true, ...f }));
    this.run();
    return files.length;
  }

  sendText(text) { return this.call('POST', '/api/text', {}, { body: text }); }

  async run() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length && !this.closed) {
      const batch = this.queue.splice(0).filter(t => t.state === 'waiting');
      if (!batch.length) continue;
      try { await this.ask(batch); }
      catch (e) { for (const t of batch) if (t.state === 'waiting') this.finish(t, 'failed', e.message); this.emit('refused', e); continue; }
      for (const t of batch) {
        if (t.state !== 'waiting') continue;
        t.state = 'active';
        try { await this.upload(t); this.finish(t, 'done'); }
        catch (e) { this.finish(t, 'failed', e.message); }
      }
    }
    this.running = false;
  }

  /** What goes with an offer, for the kinds of connection that need more. */
  async offerParams() { return {}; }
  offerAnswered() {}

  /** Says what's coming and waits for a yes. Nothing is sent before that. */
  async ask(batch) {
    const files = batch.filter(t => !t.text).map(t => ({ n: t.name, d: t.dir || '', s: t.size }));
    const body = JSON.stringify({ files, texts: batch.length - files.length }), me = { stop: { signal: { get aborted() { return batch.every(t => t.state !== 'waiting'); } } } };
    for (const t of batch) t.asking = true;
    try {
      let r, more;
      while (true) {
        try { more = await this.offerParams(body); r = await this.again(me, () => this.call('POST', '/api/offer', { ...more, ...(this.senderPin ? { s: this.senderPin } : {}) }, { body })); break; }
        catch (e) {
          if (e.code === 404 && !this.inbox) return; // Sende 1.5 on the phone doesn't ask
          if (!e.json?.pin) throw e;
          this.wrongPin = !!this.senderPin; this.needsPin = true; this.senderPin = ''; this.emit('change');
          while (this.needsPin) { if (this.closed || me.stop.signal.aborted) throw new Error('No PIN was typed'); await sleep(100); }
        }
      }
      this.offerAnswered(r, more);
      while (r.answer === 'PENDING') {
        if (me.stop.signal.aborted) { this.call('POST', `/api/offer/${r.id}/cancel`).catch(() => {}); return; }
        await sleep(400);
        r = { ...r, ...(await this.again(me, () => this.call('GET', '/api/offer/' + r.id))) };
      }
      if (r.answer !== 'ACCEPTED') throw new Error(`${this.phone.name} declined`);
      for (const t of batch) t.offer = r.id;
    } finally { for (const t of batch) t.asking = false; }
  }

  givePin(pin) { this.senderPin = String(pin); this.needsPin = false; this.emit('change'); }

  /** Tries again after a dropped connection, but not when the phone says no. */
  async again(t, work) {
    for (let n = 0; ; n++) {
      try { return await work(); }
      catch (e) {
        if (t.stop.signal.aborted || this.closed || e instanceof PhoneError || e.code === 'ENOENT' || n >= this.retries) throw e;
        await sleep(this.retryMs);
      }
    }
  }

  async upload(t) {
    const id = { name: t.name, size: t.size, ...(t.dir ? { dir: t.dir } : {}), ...(this.inbox ? { o: t.offer } : {}) };
    const signal = t.stop.signal;
    const s = await this.again(t, () => this.call('POST', '/api/start', id, { signal }));
    if (s.done) { t.already = true; return; }
    const C = s.chunk, have = new Set(s.have), todo = [];
    const sizeOf = i => Math.min(C, t.size - i * C);
    for (let i = 0; i < Math.ceil(t.size / C); i++) if (have.has(i)) t.bytes += sizeOf(i); else todo.push(i);
    const lane = async () => {
      while (todo.length) {
        const i = todo.shift();
        await this.again(t, async () => {
          let n = 0;
          const count = new Transform({ transform(b, _e, cb) { n += b.length; t.bytes += b.length; cb(null, b); } });
          const src = fs.createReadStream(t.path, { start: i * C, end: i * C + sizeOf(i) - 1, highWaterMark: 1 << 20 });
          src.on('error', e => count.destroy(e));
          try { await this.call('PUT', '/api/chunk', { ...id, i }, { body: src.pipe(count), length: sizeOf(i), signal }); }
          catch (e) { t.bytes -= n; src.destroy(); throw e; }
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(LANES, todo.length) }, lane));
    const r = await this.again(t, () => this.call('POST', '/api/finish', { ...id, mtime: t.mtime || 0 }, { signal }));
    if (!r.ok) throw new Error('Some pieces are missing. Send it again to continue.');
    t.savedAs = r.saved;
  }

  // ---------------------------------------------------------------- receiving

  saveAll() { for (const f of this.offered) if (!f.done) this.save(f.id); }

  save(id) {
    const f = this.offered.find(x => x.id === id);
    if (!f || this.taking.has(id)) return;
    const name = safeName(f.files > 0 ? `${f.name}.zip` : f.name);
    const t = this.add({ out: false, name, size: Number(f.size) || 0, files: f.files || 0, offer: id });
    this.taking.set(id, t);
    this.saving = (this.saving || Promise.resolve()).then(async () => {
      if (t.state !== 'waiting') return;
      t.state = 'active';
      try { t.path = await this.download(f, t); this.finish(t, 'done'); }
      catch (e) { this.finish(t, 'failed', e.message); }
      // May be tried again by hand.
      if (t.state !== 'done') setTimeout(() => { if (!this.autoSave()) this.taking.delete(id); }, 0);
    });
  }

  retry(transferId) {
    const t = this.transfers.find(x => x.id === transferId);
    if (!t || t.state !== 'failed' || this.closed) return;
    this.transfers.splice(this.transfers.indexOf(t), 1);
    if (t.out) { this.queue.push(this.add({ out: true, path: t.path, name: t.name, dir: t.dir, size: t.size, mtime: t.mtime })); this.run(); }
    else { this.taking.delete(t.offer); this.save(t.offer); }
  }

  async download(f, t) {
    const dest = this.dest();
    const tmp = await workFolder(dest);
    const same = await fsp.stat(path.join(dest, t.name)).catch(() => null);
    const folder = f.files > 0;
    if (!folder && same && same.isFile() && same.size === t.size && t.size > 0) {
      // Already here. Asking for the last byte tells the phone it's delivered.
      t.already = true;
      const req = this.open('GET', `/dl/${encodeURIComponent(f.id)}`, {}, { headers: { Range: `bytes=${t.size - 1}-` } });
      req.on('response', r => r.resume()); req.on('error', () => {}); req.end();
      return path.join(dest, t.name);
    }
    const part = path.join(tmp, `${t.name}.${t.size}.part`);
    if (folder) await fsp.rm(part, { force: true });
    await this.again(t, async () => {
      const have = folder ? 0 : (await fsp.stat(part).catch(() => ({ size: 0 }))).size;
      if (folder) await fsp.rm(part, { force: true });
      t.bytes = Math.min(have, t.size);
      if (!folder && have === t.size && t.size > 0) return;
      const req = this.open('GET', `/dl/${encodeURIComponent(f.id)}`, {}, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: t.stop.signal });
      const res = await new Promise((resolve, reject) => {
        req.on('response', resolve); req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('The phone stopped answering')));
        req.end();
      });
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); throw new PhoneError(res.statusCode, 'The phone no longer has this file'); }
      const from = res.statusCode === 206 ? have : 0;
      t.bytes = from;
      const count = new Transform({ transform(b, _e, cb) { t.bytes = Math.min(t.bytes + b.length, t.size); cb(null, b); } });
      await pipeline(res, count, fs.createWriteStream(part, { flags: from ? 'a' : 'w' }));
      if (!folder && (await fsp.stat(part)).size !== t.size) throw new Error('The connection dropped');
    });
    const target = await uniquePath(path.join(dest, t.name));
    await fsp.rename(part, target);
    return target;
  }
}

const { hmac, sha, same } = require('./handshake');

/** Straight to another device's Sende that was found nearby: phone or computer. */
class PeerLink extends PhoneLink {
  /** me: { id, name }. pairKey: for one of my own devices. */
  constructor({ peer, me, pairKey, ...more }) {
    super({ phone: peer, auth: {}, clientId: crypto.randomBytes(12).toString('hex'), dest: () => '', ...more });
    Object.assign(this, { inbox: true, me, pairKey, online: true });
  }

  sendText(text) { this.queue.push(this.add({ out: true, text, name: text.slice(0, 60), size: Buffer.byteLength(text) })); this.run(); }

  async offerParams(body) {
    const n = crypto.randomBytes(12).toString('hex');
    return { from: this.me.name, id: this.me.id, n, ...(this.pairKey ? { mac: hmac(this.pairKey, `offer|${this.phone.sid}|${n}|${sha(body).toString('hex')}`) } : {}) };
  }

  /** One of my own devices has to prove it, so nobody else can take its place. */
  offerAnswered(r, { n }) { if (this.phone.mine && !(this.pairKey && same(r.mac, hmac(this.pairKey, 'yes|' + n)))) throw new Error('This is not your own device'); }

  async upload(t) { if (t.text) await this.again(t, () => this.call('POST', '/api/text', { o: t.offer }, { body: t.text })); else await super.upload(t); }
}

module.exports = { PhoneLink, PhoneError, PeerLink };
