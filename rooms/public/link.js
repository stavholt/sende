// The browser's side of a room. RoomLink.kt in the Android app speaks the same language: change both together.
export const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // without letters that look like another one
export const readCode = s => { const c = String(s).toUpperCase().replace(/[^A-Z0-9]/g, ''); return c.length === 5 && [...c].every(x => LETTERS.includes(x)) ? c : ''; };
export const newCode = () => { let c = ''; while (c.length < 5) { const n = crypto.getRandomValues(new Uint8Array(1))[0]; if (n < 253) c += LETTERS[n % 23]; } return c; };

const PIECE = 128 * 1024, WINDOW = 4 * 1024 * 1024, CHUNK = 16 * 1024 * 1024;
const text = new TextEncoder(), plain = new TextDecoder();
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = s => { if (!/^([0-9a-f]{2})*$/.test(s)) throw new Error('unsafe'); return Uint8Array.from(s.match(/../g) || [], x => parseInt(x, 16)); };
const join = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of a) { o.set(x, at); at += x.length; } return o; };
const random = n => crypto.getRandomValues(new Uint8Array(n));
const sha = async b => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const derive = async (secret, salt, info) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: text.encode(info) }, await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']), 256));
const aes = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const iv = n => { const b = new Uint8Array(12); new DataView(b.buffer).setBigUint64(4, BigInt(n)); return b; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function hands() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)), nonce = random(16);
  return {
    pub, nonce, commit: await sha(join(pub, nonce)),
    secret: async other => new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', other, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, pair.privateKey, 256)),
  };
}

const ENDS = { 4004: 'none', 4009: 'taken', 4008: 'full', 4010: 'time', 4011: 'much' };
class Dropped extends Error {}
class Refused extends Error {}
class NewVisitor extends Error {}

/**
 * onChange() after anything visible changes. disk (only Sende for Windows): where received files go instead of memory:
 * begin(t) gives { at, write(bytes), finish() }, with at < 0 for a file that's already there.
 */
export class RoomLink {
  constructor({ server, code, create, name, onChange = () => {}, disk = null, retryMs = 1500, patience = 120000 }) {
    Object.assign(this, { server, code, create, name, onChange, disk, retryMs, patience });
    this.me = hex(random(12)); this.phase = 'connecting'; this.why = ''; this.check = ''; this.peer = '';
    this.bond = new Uint8Array(); this.mine = this.theirs = false; this.visitor = 0;
    this.offers = []; this.incoming = []; this.outgoing = []; this.notes = []; this.queue = []; this.answers = [];
    this.now = null; this.stopped = false; this.last = Date.now(); this.needsPin = ''; this.wrongPin = false;
    this.connect(); this.sendAll();
  }

  connect() {
    if (this.stopped) return;
    const ws = this.ws = new WebSocket(`${this.server}/room/${this.code}?role=${this.create ? 'create' : 'join'}&me=${this.me}`);
    ws.binaryType = 'arraybuffer';
    let turn = Promise.resolve(), over = false;
    ws.onmessage = e => { this.last = Date.now(); turn = turn.then(() => { if (this.ws === ws && !this.stopped) return typeof e.data === 'string' ? this.open_(JSON.parse(e.data)) : this.sealed(new Uint8Array(e.data)); }).catch(x => { if (!(x instanceof Dropped)) this.end('unsafe'); }); };
    ws.onclose = e => turn.then(() => {
      if (over || this.stopped || this.ws !== ws) return;
      over = true; this.keys = null;
      if (ENDS[e.code]) return this.end(ENDS[e.code]);
      if (Date.now() - this.last > (this.bond.length ? this.patience : 20000)) return this.end('unreachable');
      if (this.bond.length) this.to('reconnecting');
      setTimeout(() => this.connect(), this.retryMs);
    });
  }

  to(phase) { this.phase = phase; this.onChange(); }

  stop() { if (this.stopped) return; const bye = this.tell({ t: 'bye' }).catch(() => {}); this.stopped = true; this.phase = 'ended'; bye.then(() => this.ws.close()); this.onChange(); }

  end(why) {
    if (this.stopped) return;
    this.stopped = true; this.why = why;
    for (const t of [...this.incoming, ...this.outgoing]) if (t.state === 'active') t.state = 'failed';
    this.offers = this.offers.filter(o => o.answer);
    try { this.ws.close(); } catch { /* already closed */ }
    this.to('ended');
  }

  async agree(yes) { if (!yes) return this.stop(); this.mine = true; this.tell({ t: 'ok' }).catch(() => {}); this.settle(); }
  settle() { if (this.mine) this.to(this.theirs ? 'ready' : 'theirTurn'); }

  // ---------------------------------------------------------------- the first messages, before there's a key

  async open_(j) {
    if (j.s === 'waiting' && !this.bond.length) this.to('waiting');
    if (j.s === 'left') { this.keys = null; this.to(this.bond.length ? 'reconnecting' : 'waiting'); }
    if (j.s === 'ready') { this.keys = null; this.hands = await hands(); if (this.create) this.ws.send(JSON.stringify({ h: 1, commit: hex(this.hands.commit), again: !!this.bond.length })); }
    const H = this.hands;
    if (j.h === 1 && !this.create) { this.commit = unhex(j.commit); this.again = j.again; this.ws.send(JSON.stringify({ h: 2, pub: hex(H.pub), again: !!this.bond.length })); }
    if (j.h === 2 && this.create && !this.keys) { this.again = j.again; this.ws.send(JSON.stringify({ h: 3, pub: hex(H.pub), nonce: hex(H.nonce) })); const pub = unhex(j.pub); await this.agreed(pub, H.pub, pub, H.nonce); }
    if (j.h === 3 && !this.create && !this.keys) {
      const pub = unhex(j.pub), nonce = unhex(j.nonce);
      if (hex(await sha(join(pub, nonce))) !== hex(this.commit)) throw new Error('unsafe');
      await this.agreed(pub, pub, H.pub, nonce);
    }
  }

  async agreed(their, first, second, nonce) {
    const same = !!this.bond.length && this.again;
    if (!same) { this.bond = new Uint8Array(); this.mine = this.theirs = false; this.visitor++; this.offers = this.offers.filter(o => o.answer === 'yes'); this.now = null; for (const o of this.offers) o.id = ''; }
    const secret = await this.hands.secret(their), salt = join(this.bond, text.encode(this.code));
    const one = await aes(await derive(secret, salt, 'sende room first')), two = await aes(await derive(secret, salt, 'sende room second'));
    this.keys = { send: this.create ? one : two, get: this.create ? two : one, sent: 0, got: 0, turn: Promise.resolve() };
    const h = await sha(join(first, second, nonce, text.encode(this.code)));
    this.check = String(new DataView(h.buffer).getBigUint64(0) % 10000n).padStart(4, '0');
    if (!same) this.bond = await derive(secret, salt, 'sende room bond');
    await this.tell({ t: 'hello', name: this.name, again: same });
  }

  // ---------------------------------------------------------------- locked messages

  tell(j) { return this.seal(0, text.encode(JSON.stringify(j))); }

  /** One after another, because every message has its own number. */
  seal(kind, data) {
    const k = this.keys, ws = this.ws;
    if (!k) return Promise.reject(new Dropped());
    return k.turn = k.turn.catch(() => {}).then(async () => {
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(k.sent++) }, k.send, join(Uint8Array.of(kind), data));
      if (this.keys !== k || ws.readyState !== 1) throw new Dropped();
      ws.send(sealed);
    });
  }

  async sealed(m) {
    const k = this.keys;
    if (!k) return;
    const b = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv(k.got++) }, k.get, m));
    if (b[0] === 1) return this.data(b.subarray(1));
    const j = JSON.parse(plain.decode(b.subarray(1)));
    if (j.t === 'hello') {
      this.peer = String(j.name || 'Sende').slice(0, 40);
      if (this.mine) await this.tell({ t: 'ok' });
      this.to(this.mine ? (this.theirs ? 'ready' : 'theirTurn') : 'check');
      for (const o of this.offers) if (o.answer && o.id) await this.tell({ t: 'answer', id: o.id, ok: o.answer === 'yes' });
      return;
    }
    if (j.t === 'bye') return this.end('left');
    if (j.t === 'ok') { this.theirs = true; return this.settle(); }
    if (!this.mine) return;
    if (['answer', 'have', 'saved', 'no'].includes(j.t)) this.answers.push(j);
    if (j.t === 'ack') this.acked = j.n;
    if (j.t === 'offer') this.offered(j);
    if (j.t === 'start') await this.begin(j);
    if (j.t === 'end') await this.finish(j);
    if (j.t === 'text' && this.offers.some(o => o.id === j.id && o.answer === 'yes' && o.texts) && this.notes.length < 200) { this.notes.push(String(j.text).slice(0, 60000)); this.onChange(); }
  }

  // ---------------------------------------------------------------- receiving

  offered(j) {
    const old = this.offers.find(o => o.id === j.id);
    if (old) { if (old.answer) this.tell({ t: 'answer', id: old.id, ok: old.answer === 'yes' }).catch(() => {}); return; }
    this.offers.push({ id: String(j.id), texts: j.texts || 0, answer: '', files: (j.files || []).slice(0, 20000).map(f => ({ dir: String(f.d || ''), name: String(f.n).split(/[\\/]/).pop() || 'file', size: Number(f.s) || 0 })) });
    this.onChange();
  }

  waiting() { return this.offers.find(o => !o.answer); }
  answer(o, yes) { o.answer = yes ? 'yes' : 'no'; this.tell({ t: 'answer', id: o.id, ok: yes }).catch(() => {}); this.onChange(); }

  async begin(j) {
    this.now = null; this.got = this.since = 0;
    const o = this.offers.find(x => x.id === j.id && x.answer === 'yes'), f = o?.files[j.i], reply = { t: 'have', id: j.id, i: j.i };
    if (!f) return this.tell({ ...reply, t: 'no' });
    let t = this.incoming.find(x => x.slot === j.id + '|' + j.i);
    if (!t) this.incoming.push(t = { slot: j.id + '|' + j.i, name: f.name, dir: f.dir, size: f.size, bytes: 0, state: 'active', parts: [], loose: [], m: j.m || 0 });
    if (t.state === 'done') return this.tell({ ...reply, at: -1 });
    if (this.disk && !t.sink) {
      t.sink = await this.disk.begin(t);
      if (t.sink.at < 0) { t.bytes = t.size; t.state = 'done'; t.already = true; this.onChange(); return this.tell({ ...reply, at: -1 }); }
      t.bytes = t.sink.at;
    }
    this.now = t; t.state = 'active';
    await this.tell({ ...reply, at: t.bytes });
    this.onChange();
  }

  async data(b) {
    const t = this.now;
    this.got += b.length; this.since += b.length;
    if (t && t.bytes + b.length <= t.size) {
      t.bytes += b.length;
      if (t.sink) await t.sink.write(b);
      else {
        t.loose.push(b.slice());
        // The browser can move finished parts out of memory.
        if (t.bytes % CHUNK < b.length) { t.parts.push(new Blob(t.loose)); t.loose = []; }
      }
    }
    if (this.since >= PIECE * 2) { this.since = 0; this.tell({ t: 'ack', n: this.got }).catch(() => {}); this.onChange(); }
  }

  async finish(j) {
    const t = this.now, reply = { id: j.id, i: j.i };
    this.now = null;
    if (!t || t.slot !== j.id + '|' + j.i || t.bytes !== t.size) return this.tell({ ...reply, t: 'no' });
    if (t.sink) { t.path = await t.sink.finish(); t.savedAs = t.path.split(/[\\/]/).pop(); } else t.blob = new Blob([...t.parts, ...t.loose]);
    t.parts = t.loose = null; t.state = 'done';
    await this.tell({ ...reply, t: 'saved', name: t.savedAs || t.name });
    this.onChange();
  }

  // ---------------------------------------------------------------- sending

  send(files) { this.queue.push(...files.map(f => ({ file: f.file || f, dir: f.dir || '' }))); this.onChange(); }
  sendText(s) { this.queue.push({ note: s }); }
  givePin(p) { const id = this.needsPin; this.needsPin = ''; this.tell({ t: 'pin', id, pin: p }).catch(() => {}); this.onChange(); }

  async ready() { while (this.phase !== 'ready') { if (this.stopped) throw new Refused(); await sleep(100); } }

  async reply(id, i, ...kinds) {
    while (true) {
      if (this.stopped) throw new Refused();
      if (this.phase !== 'ready') throw new Dropped();
      const n = this.answers.findIndex(a => kinds.includes(a.t) && a.id === id && (i < 0 || a.i === i));
      if (n >= 0) return this.answers.splice(n, 1)[0];
      await sleep(15);
    }
  }

  async sendAll() {
    while (!this.stopped) {
      if (this.phase !== 'ready' || !this.queue.length) { await sleep(100); continue; }
      const items = this.queue.splice(0);
      const rows = items.filter(x => x.file).map(x => x.row || (x.row = { name: x.file.name, size: x.file.size, bytes: 0, state: 'active', asking: true }));
      for (const r of rows) if (!this.outgoing.includes(r)) this.outgoing.push(r);
      this.onChange();
      try { await this.batch(items.filter(x => x.file), items.filter(x => x.note)); }
      catch (e) { if (e instanceof NewVisitor) this.queue.unshift(...items.filter(x => x.note || x.row.state === 'active')); else for (const r of rows) if (r.state === 'active') { r.state = 'failed'; r.declined = e.message === 'declined'; } }
      this.onChange();
    }
  }

  async batch(items, notes) {
    const who = this.visitor, id = hex(random(8));
    /** Does a step again after a dropped connection, as long as it's still the same device. */
    const steady = async work => {
      while (true) {
        await this.ready();
        if (this.visitor !== who) throw new NewVisitor();
        try { return await work(); } catch (e) { if (!(e instanceof Dropped)) throw e; await sleep(100); }
      }
    };
    await steady(async () => {
      await this.tell({ t: 'offer', id, texts: notes.length, files: items.map(x => ({ n: x.file.name, d: x.dir, s: x.file.size })) });
      while (true) {
        const a = await this.reply(id, -1, 'answer');
        if (a.pin) { this.wrongPin = !!a.wrong; this.needsPin = id; this.onChange(); continue; }
        if (!a.ok) throw new Refused('declined');
        return;
      }
    });
    for (const x of items) x.row.asking = false;
    for (const x of notes) await steady(() => this.tell({ t: 'text', id, text: x.note }));
    for (const [i, x] of items.entries()) {
      try { await steady(() => this.one(id, i, x.file, x.row)); x.row.bytes = x.row.size; x.row.state = 'done'; }
      catch (e) { if (e instanceof NewVisitor || this.stopped) throw e; x.row.state = 'failed'; }
      this.onChange();
    }
  }

  async one(id, i, file, row) {
    this.answers = this.answers.filter(a => a.t === 'answer');
    await this.tell({ t: 'start', id, i, m: file.lastModified || 0 });
    const have = await this.reply(id, i, 'have', 'no');
    if (have.t === 'no') throw new Refused();
    let at = have.at, sent = 0;
    if (at < 0) return;
    this.acked = 0;
    while (at < file.size) {
      const b = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
      if (!b.length) throw new Refused();
      // Not too far ahead of the other side, so nothing piles up on the server.
      while (sent - this.acked > WINDOW) { if (this.stopped) throw new Refused(); if (this.phase !== 'ready') throw new Dropped(); await sleep(5); }
      await this.seal(1, b);
      at += b.length; sent += b.length; row.bytes = at;
      if (sent % (PIECE * 4) < PIECE) this.onChange();
    }
    await this.tell({ t: 'end', id, i });
    if ((await this.reply(id, i, 'saved', 'no')).t === 'no') throw new Dropped();
  }
}
