'use strict';
// Agrees on a key with a device never met before. Both screens then show the same 4-digit number.
// Speaks the same language as Handshake.kt and Pairing.kt.
const crypto = require('crypto');

const sha = (...b) => crypto.createHash('sha256').update(Buffer.concat(b.map(x => Buffer.from(x)))).digest();
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const unhex = s => { if (!/^([0-9a-f]{2})*$/.test(s || '')) throw fail(400, 'bad data'); return Buffer.from(s, 'hex'); };
const fail = (code, msg) => Object.assign(new Error(msg), { code });

class Hands {
  constructor() { this.ecdh = crypto.createECDH('prime256v1'); this.pub = this.ecdh.generateKeys(); this.nonce = crypto.randomBytes(16); this.commit = sha(this.pub, this.nonce); }
  /** Refuses a key that isn't on the curve. */
  secret(other) { try { return this.ecdh.computeSecret(other); } catch { throw fail(400, 'bad key'); } }
}
const check = (first, second, nonce, about) => String(sha(first, second, nonce, about).readBigUInt64BE() % 10000n).padStart(4, '0');
const pairKey = (secret, asker, asked) => Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), `sende pair|${asker}|${asked}`, 32));

const LIFE_MS = 90000;

/** "Make this one of my devices", on the side that gets asked. onPaired(id, name, key) */
class Pairing {
  constructor({ id, name, onPaired }) { Object.assign(this, { id, name, onPaired, asks: new Map() }); }

  waiting() { return [...this.asks.values()].find(a => a.check && a.answer === 'PENDING' && Date.now() - a.made < LIFE_MS); }
  answer(pair, yes) { const a = this.asks.get(pair); if (a) a.answer = yes ? 'ACCEPTED' : 'DECLINED'; }

  handle(q) {
    for (const [k, a] of this.asks) if (Date.now() - a.made > LIFE_MS) this.asks.delete(k);
    const a = this.asks.get(q.get('pair'));
    const step = q.get('step');
    if (step === '1') {
      if (this.asks.size >= 4) throw fail(429, 'Try again in a moment.');
      const n = { id: crypto.randomBytes(12).toString('hex'), peerId: String(q.get('id') || '').slice(0, 64), name: String(q.get('from') || '').slice(0, 60), commit: unhex(q.get('commit')), hands: new Hands(), check: '', answer: 'PENDING', made: Date.now() };
      if (!n.peerId) throw fail(400, 'bad data');
      this.asks.set(n.id, n);
      return { pair: n.id, pub: n.hands.pub.toString('hex'), id: this.id, name: this.name() };
    }
    if (step === '5') { this.asks.delete(q.get('pair')); return {}; }
    if (!a) throw fail(404, 'not found');
    if (step === '2') {
      const pub = unhex(q.get('pub')), nonce = unhex(q.get('nonce'));
      if (a.check || !sha(pub, nonce).equals(a.commit)) throw fail(403, 'bad key');
      a.key = pairKey(a.hands.secret(pub), a.peerId, this.id);
      a.check = check(pub, a.hands.pub, nonce, 'pair');
      return {};
    }
    if (step === '3') return { answer: a.answer };
    if (step === '4') {
      if (!a.key) throw fail(409, 'too early');
      if (a.answer !== 'ACCEPTED' || !same(q.get('mac'), hmac(a.key, 'done'))) throw fail(403, 'not paired');
      this.asks.delete(a.id);
      this.onPaired(a.peerId, a.name, a.key);
      return { ok: true };
    }
    throw fail(400, 'bad step');
  }
}

/** The asking side. call(step, params) sends one step and returns the answer. */
class PairRequest {
  constructor({ id, name, call }) { Object.assign(this, { id, name, send: call, hands: new Hands(), pair: '' }); }
  call(step, more = {}) { return this.send({ step, pair: this.pair, ...more }); }
  async begin() {
    const a = await this.call('1', { id: this.id, from: this.name, commit: this.hands.commit.toString('hex') });
    this.pair = a.pair; this.peerId = a.id; this.peerName = a.name;
    const pub = unhex(a.pub);
    this.key = pairKey(this.hands.secret(pub), this.id, this.peerId);
    await this.call('2', { pub: this.hands.pub.toString('hex'), nonce: this.hands.nonce.toString('hex') });
    return check(this.hands.pub, pub, this.hands.nonce, 'pair');
  }
  async finish() {
    let a;
    while ((a = (await this.call('3')).answer) === 'PENDING') await new Promise(r => setTimeout(r, 400));
    if (a !== 'ACCEPTED') return null;
    await this.call('4', { mac: hmac(this.key, 'done') });
    return { id: this.peerId, name: this.peerName, key: this.key };
  }
  cancel() { return this.call('5').catch(() => {}); }
}

module.exports = { Pairing, PairRequest, hmac, sha, same };
