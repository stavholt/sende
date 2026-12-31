'use strict';
// The encrypted link to the phone (SecureLink.kt). adb connects to a port on this laptop, and everything goes on
// through TLS 1.3 to the Sende app on the phone. Both sides know each other's certificate, so nobody can take a place in between.
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { pem } = require('./cert');

const LINK = Number(process.env.SENDE_LINK_PORT) || 28556;
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

class Tunnel {
  /** me: { key, cert }. pin: the phone's certificate. note(text): a link that ended by itself, with the reason. */
  constructor({ me, pin, port = LINK, note = () => {} }) { Object.assign(this, { me, pin, port, note, server: null, host: '', open: new Set() }); }

  dial(host, ms = 6000, more = {}) {
    return new Promise((resolve, reject) => {
      const s = tls.connect({ host, port: this.port, key: this.me.key, cert: pem(this.me.cert), minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', rejectUnauthorized: false, checkServerIdentity: () => undefined, ...more });
      const fail = code => { s.destroy(); reject(Object.assign(new Error(code), { code })); };
      const late = setTimeout(() => fail('closed'), ms);
      s.setNoDelay(true); s.setKeepAlive(true, 10000);
      s.once('secureConnect', () => {
        clearTimeout(late);
        const c = s.getPeerCertificate();
        // Node's own check is off, because this one is stricter: exactly this phone, or nothing.
        if (!c?.raw || !same(c.raw, this.pin)) return fail('other');
        resolve(s);
      });
      s.on('error', e => { s.why = e; clearTimeout(late); fail('closed'); });
    });
  }

  /**
   * 'ok', 'inside' (it's the phone, but its debugging is closed, as after a restart), 'other' (something else answers
   * there), 'refused' (the phone doesn't accept this laptop) or 'closed'.
   */
  async check(host) {
    let s;
    try { s = await this.dial(host); } catch (e) { return e.code; }
    // In TLS 1.3 the phone's refusal arrives after the handshake looks finished here. When it accepts us, it says so with one byte.
    return new Promise(r => { const end = v => { clearTimeout(t); s.destroy(); r(v); }, t = setTimeout(() => end('closed'), 4000); s.once('data', d => end(d[0] === 1 ? 'ok' : 'inside'));
      // Refusing the certificate is an error in TLS. The app of 1.8 just hangs up when debugging is closed.
      s.once('close', () => end(s.why ? 'refused' : 'inside')); });
  }

  /** Straight to the Sende app on the phone, without debugging. Null when the app is too old for that. */
  async app(host) {
    const s = await this.dial(host, 6000, { ALPNProtocols: ['sende-app'] });
    if (s.alpnProtocol !== 'sende-app') { s.destroy(); return null; }
    return new Promise((r, x) => { const t = setTimeout(() => s.destroy(), 5000); s.once('close', () => { clearTimeout(t); x(new Error('closed')); }); s.once('data', d => { clearTimeout(t); s.pause(); s.removeAllListeners('close'); if (d[0] !== 1) { s.destroy(); return x(new Error('refused')); } if (d.length > 1) s.unshift(d.subarray(1)); r(s); }); });
  }

  /** Opens the port for adb. Only this laptop reaches it. */
  async start(host) {
    if (this.server && this.host === host) return this.server.address().port;
    this.close();
    this.host = host;
    const server = this.server = net.createServer(l => this.pass(l, host));
    await new Promise((r, x) => { server.once('error', x); server.listen(0, '127.0.0.1', r); });
    server.on('error', () => {});
    return server.address().port;
  }

  async pass(l, host) {
    const from = Date.now();
    l.setNoDelay(true); l.pause();
    let s = null, why = '';
    const pair = { l, end: () => { l.destroy(); s?.destroy(); } };
    this.open.add(pair);
    l.on('error', e => { why ||= 'this side ' + e.code; });
    l.on('close', () => { this.open.delete(pair); s?.destroy(); });
    try { s = await this.dial(host); } catch (e) { l.destroy(); return; }
    if (l.destroyed) return s.destroy();
    s.on('error', e => { why ||= e.code || e.message; });
    s.on('end', () => { why ||= 'the phone ended it'; });
    s.on('close', () => { if (!l.destroyed && !pair.asked) this.note(`${why || 'closed'} after ${Math.round((Date.now() - from) / 1000)} s`); l.destroy(); });
    // The phone's first byte only says that it accepts us.
    s.once('data', d => {
      if (d[0] !== 1) return s.destroy();
      if (d.length > 1) l.write(d.subarray(1));
      s.pipe(l); l.pipe(s); l.resume();
    });
  }

  close() { const server = this.server; this.server = null; this.host = ''; for (const p of this.open) { p.asked = true; p.end(); } this.open.clear(); server?.close(); }
}

module.exports = { Tunnel, LINK };
