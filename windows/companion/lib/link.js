'use strict';
// Talks to Sende on the phone (LaptopLink.kt), one JSON message per line, through the USB debugging connection.
const net = require('net');
const { EventEmitter } = require('events');
const { freePort, sleep, quote } = require('./phone');

const PKG = 'com.stavholt.sende', LISTENER = `${PKG}/com.stavholt.sende.LaptopLink`;
const RIGHTS = ['READ_PHONE_STATE', 'READ_CALL_LOG', 'ANSWER_PHONE_CALLS', 'CALL_PHONE', 'READ_CONTACTS', 'READ_SMS', 'SEND_SMS', 'POST_NOTIFICATIONS', 'NEARBY_WIFI_DEVICES', 'CAMERA', 'RECORD_AUDIO', 'WRITE_SECURE_SETTINGS'];
/** From this version on, the phone app knows the encrypted link. */
const SAFE = [1, 0];
const knows = v => { const [a, b] = String(v || '').split('.').map(Number); return a > SAFE[0] || a === SAFE[0] && b >= SAFE[1]; };

class Link extends EventEmitter {
  /** me: this laptop's certificate and name, for pairing. */
  constructor(phone, apk, me = {}) { super(); phone.wake = at => this.wake(at); Object.assign(this, { phone, apk, me, version: '', socket: null, installed: null, open: false, wait: new Map(), n: 0, stopped: false }); this.loop(); }

  async loop() {
    while (!this.stopped) {
      try { if (!this.open && !this.phone.paused && (this.phone.now || this.phone.setup || this.phone.appAt)) await this.connect(); } catch { /* the phone went away; later again */ }
      await sleep(2500);
    }
  }

  async connect() {
    // Straight to the app if possible: that works after the phone was restarted, too.
    const at = this.phone.appAt;
    if (at && this.phone.pin && !(this.old && Date.now() - this.old < 60000)) {
      const s = await this.phone.link.app(at).catch(() => undefined);
      if (s) { this.old = 0; return this.talk(s, { serial: 'app', kind: 'safe', cable: false, direct: true }, () => {}); }
      if (s === null) this.old = Date.now(); // the app of 1.8
    }
    const p = this.phone.now || this.phone.setup;
    if (!p) return;
    if (this.checked !== p.serial || !this.installed) {
      // No answer isn't the same as "not there", so then it's asked again.
      const said = await this.at(p.serial, `pm path ${PKG} || echo none; dumpsys package ${PKG} | grep -m1 versionName=`), is = /package:/.test(said);
      if (!is && !/none/.test(said)) return;
      const version = said.match(/versionName=(\S+)/)?.[1] || '';
      if (is !== this.installed || version !== this.version) { this.installed = is; this.version = version; this.emit('change'); }
      this.checked = p.serial;
    }
    if (!this.installed) return;
    // The older app sends messages as soon as it's asked. That never happens over an open connection.
    if (!p.cable && !knows(this.version)) return;
    // An app that was installed from a file has no permissions yet. They're given once for each connection.
    if ((this.tries = (this.tries || 0) + 1) % 20 === 2 && this.allowed !== p.serial) { this.allowed = p.serial; await this.allow(p.serial); }
    const port = await freePort();
    await this.phone.adb(['-s', p.serial, 'forward', `tcp:${port}`, 'localabstract:sende']);
    return this.talk(net.connect(port, '127.0.0.1'), p, () => { this.phone.adb(['-s', p.serial, 'forward', '--remove', `tcp:${port}`]).catch(() => {}); });
  }

  /** Until the phone or Sende hangs up, or the phone says who it is. */
  async talk(s, p, after) {
    this.socket = s;
    s.setEncoding('utf8'); s.setNoDelay(true);
    let rest = '';
    s.on('data', d => { rest += d; const lines = rest.split('\n'); rest = lines.pop(); for (const l of lines) { let j; try { j = JSON.parse(l); } catch { continue; } if (j.t === 'hello') this.greet(j, p).catch(() => s.destroy()); else this.got(j); } });
    s.resume(); // the direct way waits until someone listens
    await new Promise(done => {
      const end = () => { if (this.socket === s) this.socket = null; const was = this.open; this.open = false; for (const w of this.wait.values()) w.reject(new Error('The phone disconnected.')); this.wait.clear(); after(); if (was) { this.emit('closed'); this.emit('change'); } done(); };
      s.on('error', () => {}); s.on('close', end);
      this.once('hello', done);
      s.once('close', () => this.off('hello', done));
    });
  }

  /** The first thing the phone says. Pairs if needed, and only then asks for messages and notifications. */
  async greet(j, p) {
    this.about = j; this.version = j.version;
    if (knows(j.version)) {
      if (j.stopped) { this.phone.trouble = 'stopped'; await sleep(8000); throw new Error('stopped'); }
      if (!this.phone.pin) {
        const r = await this.say('trust', { cert: this.me.cert, name: this.me.name }).catch(e => { this.phone.trouble = e.message; this.emit('change'); throw e; });
        this.phone.setPin(r.cert);
        this.emit('paired');
      }
      // Paired over the open connection: from here on, everything goes through the encrypted one.
      if (!p.direct && (this.phone.setup?.serial === p.serial || this.phone.now?.serial !== p.serial)) { this.socket?.destroy(); setTimeout(() => this.phone.look().catch(() => {}), 100); return; }
      this.guard = (await this.say('start')).guard;
    }
    this.open = true; this.tries = 0;
    this.emit('hello'); this.emit('change');
  }

  got(j) {
    const w = j.id !== undefined && this.wait.get(j.id);
    if (w) { this.wait.delete(j.id); j.t === 'error' ? w.reject(Object.assign(new Error(j.text), { group: j.group })) : w.resolve(j); return; }
    this.emit('message', j);
  }

  /** Asks the phone something and waits for the answer. */
  ask(t, more = {}, ms = 15000) {
    if (!this.open) return Promise.reject(new Error('Sende on the phone isn’t connected yet.'));
    return this.say(t, more, ms);
  }
  say(t, more = {}, ms = 15000) {
    if (!this.socket) return Promise.reject(new Error('The phone disconnected.'));
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.wait.delete(id); reject(new Error('The phone didn’t answer.')); }, ms);
      this.wait.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
      this.socket.write(JSON.stringify({ t, id, ...more }) + '\n');
    });
  }

  /** Something hangs: start over. */
  drop() { this.socket?.destroy(); }

  at(serial, line, ms) { return this.phone.adb(['-s', serial, 'shell', line], ms); }

  /** Reads the phone app's first words and nothing else. Null when it doesn't answer. */
  async peek(serial) {
    const port = await freePort();
    await this.phone.adb(['-s', serial, 'forward', `tcp:${port}`, 'localabstract:sende']);
    try {
      return await new Promise(done => {
        let all = '';
        const s = net.connect(port, '127.0.0.1'), end = v => { clearTimeout(t); s.destroy(); done(v); }, t = setTimeout(() => end(null), 4000);
        s.setEncoding('utf8'); s.on('error', () => end(null)); s.on('close', () => end(null));
        s.on('data', d => { all += d; const i = all.indexOf('\n'); if (i >= 0) { try { end(JSON.parse(all.slice(0, i))); } catch { end(null); } } });
      });
    } finally { await this.phone.adb(['-s', serial, 'forward', '--remove', `tcp:${port}`]).catch(() => {}); }
  }
  /** The phone is there, but its app doesn't answer. Starts it, and says what else is wrong. */
  async wake(serial) {
    if (!/package:/.test(await this.at(serial, `pm path ${PKG} || echo none`))) { this.installed = false; return 'unpaired'; }
    let j = await this.peek(serial);
    if (!j) { await this.allow(serial); await sleep(2500); j = await this.peek(serial); }
    return !j ? '' : j.stopped ? 'stopped' : j.paired === false || !knows(j.version) ? 'unpaired' : '';
  }

  /** Puts the app on the phone and allows what it needs, so nothing has to be tapped there. */
  async install(version) {
    const p = this.phone.now || this.phone.setup;
    if (!p) throw new Error('setup');
    await this.phone.adb(['-s', p.serial, 'install', '-r', '-g', this.apk], 180000).catch(async e => {
      // The encrypted link goes through the app that's being replaced, so it breaks at the end of a good update too.
      if (p.kind === 'safe' && version && !/USER_RESTRICTED|INSTALL_/.test(e.message)) { for (let i = 0; i < 90; i++) { await sleep(500); if (this.open && this.about?.version === version) return; } throw new Error('The update broke off. Click Update again.'); }
      throw new Error(/USER_RESTRICTED|INSTALL_FAILED/.test(e.message) ? 'The phone refused the app. If it asks to allow installing over USB, tap Allow and try again.' : e.message);
    });
    if (p.kind === 'safe') { this.checked = null; this.installed = true; this.emit('change'); return; }
    this.checked = null;
    await this.allow(p.serial);
    this.installed = true; this.emit('change');
  }
  async allow(serial) {
    await this.at(serial, [
      `appops set ${PKG} ACCESS_RESTRICTED_SETTINGS allow 2>/dev/null`,
      ...RIGHTS.map(r => `pm grant ${PKG} android.permission.${r} 2>/dev/null`),
      `appops set ${PKG} GET_USAGE_STATS allow`, `appops set ${PKG} SYSTEM_ALERT_WINDOW allow`,
      // Android 15 and newer hides login codes from other apps.
      `appops set ${PKG} RECEIVE_SENSITIVE_NOTIFICATIONS allow 2>/dev/null`,
      `cmd deviceidle whitelist +${PKG} >/dev/null`,
      // Off and on again starts it, also after an update.
      `cmd notification disallow_listener ${LISTENER}`, `cmd notification allow_listener ${LISTENER}`,
    ].join('; '), 30000).catch(() => {});
  }

  stop() { this.stopped = true; this.socket?.destroy(); }
}

module.exports = { Link, PKG, quote, knows };
