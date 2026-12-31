'use strict';
// Everything that runs through scrcpy: the phone's screen, single apps in their own windows, sound, recording, clipboard.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const { freePort, sleep } = require('./phone');

const VERSION = '5.2', SERVER = '/data/local/tmp/sende-scrcpy-server.jar';
const RUN = [`CLASSPATH=${SERVER}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', VERSION, 'cleanup=false'];

class Scrcpy {
  constructor(phone, changed) { Object.assign(this, { phone, changed, running: new Map(), mine: new Set(), turn: Promise.resolve() }); }

  /** The numbers of everything scrcpy runs on the phone. */
  async ids() { return [...(await this.phone.shell('ps -A -o ARGS 2>/dev/null | grep -o "scid=[0-9a-f]*"').catch(() => '')).matchAll(/scid=([0-9a-f]+)/g)].map(m => m[1]); }

  /** key tells what it is, such as "control" or "app:com.whatsapp". Only one of each. */
  open(key, args, { ended } = {}) {
    const r = { key, child: null, said: '', scid: '', asked: false };
    this.running.set(key, r);
    this.changed();
    // One after another, because scrcpy doesn't say which number it got on the phone. That's needed to end it properly.
    const go = async () => {
      const p = this.phone.now, before = await this.ids();
      if (!p || r.asked) { this.running.delete(key); this.changed(); return; }
      const c = r.child = spawn(path.join(this.phone.dir, 'scrcpy.exe'), ['-s', p.serial, '--verbosity=debug', ...args], { env: this.phone.env, cwd: this.phone.dir, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const o of [c.stdout, c.stderr]) o.on('data', d => { r.said = (r.said + d).slice(-8000); });
      const end = code => { if (this.running.get(key) !== r) return; this.running.delete(key); const why = code && !r.asked ? r.said.match(/ERROR: (.+)/)?.[1] || '' : ''; ended?.(why, r); this.changed(); };
      // Windows tells about the end before the last lines were read.
      c.on('close', end); c.on('error', () => end(1));
      for (let i = 0; i < 40 && !r.scid && this.running.get(key) === r; i++) { await sleep(200); if (/Server connected/.test(r.said)) r.scid = (await this.ids()).find(x => !before.includes(x) && !this.mine.has(x)) || ''; }
    };
    this.turn = this.turn.then(go).catch(() => { this.running.delete(key); this.changed(); });
    return r;
  }

  has(key) { return this.running.has(key); }

  /** Ends the phone's side first, so a recording is finished properly. */
  async close(key) {
    const r = this.running.get(key);
    if (!r) return;
    r.asked = true;
    for (let i = 0; i < 40 && r.child && !r.scid && this.running.get(key) === r; i++) await sleep(100);
    if (r.scid) { await this.phone.shell(`pkill -f scid=${r.scid}`).catch(() => {}); for (let i = 0; i < 40 && this.running.get(key) === r; i++) await sleep(100); }
    if (this.running.get(key) === r) r.child?.kill();
  }

  closeAll() { for (const r of this.running.values()) { r.asked = true; r.child?.kill(); } }

  // ---------------------------------------------------------------- without scrcpy's own window

  async push() { if (this.pushed === this.phone.now.serial) { if (/jar/.test(await this.phone.shell(`ls ${SERVER} 2>/dev/null`).catch(() => ''))) return; } await this.phone.on('push', path.join(this.phone.dir, 'scrcpy-server'), SERVER); this.pushed = this.phone.now.serial; }

  /** Starts the phone's side and gives the port to connect to. */
  async serve(options) {
    await this.push();
    const id = (Math.random() * 0x7fffffff >>> 0).toString(16).padStart(8, '0'); this.mine.add(id);
    const port = await freePort(), serial = this.phone.now.serial;
    await this.phone.on('forward', `tcp:${port}`, `localabstract:scrcpy_${id}`);
    const child = this.phone.start(['shell', ...RUN, `scid=${id}`, 'log_level=info', 'tunnel_forward=true', 'send_device_meta=false', ...options], { stdio: ['ignore', 'pipe', 'pipe'] });
    const s = { port, child, said: '', stop: () => { child.kill(); this.phone.adb(['-s', serial, 'shell', `pkill -f scid=${id}`]).catch(() => {}); this.phone.adb(['-s', serial, 'forward', '--remove', `tcp:${port}`]).catch(() => {}); } };
    child.on('error', e => { s.said += '\nERROR: ' + e.message; });
    for (const o of [child.stdout, child.stderr]) o.on('data', d => { s.said = (s.said + d).slice(-6000); });
    return s;
  }

  /** The tunnel accepts us before the phone is ready, so try until the first byte arrives. */
  async dial(port, tries = 80) {
    for (let i = 0; i < tries; i++) {
      const s = net.connect(port, '127.0.0.1');
      const ok = await new Promise(r => { s.once('error', () => r(null)); s.once('close', () => r(null)); s.once('data', d => { s.pause(); r(d); }); });
      if (ok) { s.removeAllListeners('close'); s.on('error', () => {}); if (ok.length > 1) s.unshift(ok.subarray(1)); return s; }
      s.destroy();
      await sleep(100);
    }
    throw new Error('The phone didn’t start it.');
  }
}

// ---------------------------------------------------------------- shared clipboard

const MAX = 200_000;

class Clip {
  /**
   * clipboard: Electron's, where everything answers with a promise. ignore(text): true for something that must stay
   * here, such as a login code. secret(): true when a password manager marked what's on the clipboard.
   */
  constructor({ scrcpy, clipboard, ignore = () => false, secret = async () => false }) { Object.assign(this, { scrcpy, clipboard, ignore, secret, last: null, on: false }); }

  async start() {
    if (this.on) return;
    this.on = true;
    try {
      const s = this.server = await this.scrcpy.serve(['video=false', 'audio=false', 'control=true', 'clipboard_autosync=true', 'power_on=false']);
      const c = await this.scrcpy.dial(s.port);
      // Switched off while it was starting.
      if (!this.on || this.server !== s) { c.destroy(); s.stop(); return; }
      this.socket = c;
      let buf = Buffer.alloc(0);
      c.on('data', d => {
        buf = Buffer.concat([buf, d]);
        while (buf.length) {
          if (buf[0] === 0) { if (buf.length < 5) return; const n = buf.readUInt32BE(1); if (buf.length < 5 + n) return; this.fromPhone(buf.toString('utf8', 5, 5 + n)); buf = buf.subarray(5 + n); }
          else if (buf[0] === 1) { if (buf.length < 9) return; buf = buf.subarray(9); }
          else { this.stop(); return; }
        }
      });
      c.resume();
      c.on('close', () => { if (this.socket === c) this.stop(); });
      // What's on the laptop now stays there; only new things travel.
      this.last = await this.clipboard.readText();
      this.watch(c);
    } catch (e) { this.stop(); throw e; }
  }

  /** Looks again and again while this connection lasts. One failed look, such as when another app holds the clipboard, isn't the end. */
  async watch(c) { while (this.socket === c) { await sleep(700); if (this.socket === c) await this.fromLaptop().catch(() => {}); } }

  fromPhone(text) { if (!text || text === this.last) return; this.last = text; this.clipboard.writeText(text).catch(() => {}); }

  async fromLaptop() {
    const text = await this.clipboard.readText();
    if (!text || text === this.last) return;
    this.last = text;
    if (text.length > MAX || this.ignore(text) || await this.secret()) return;
    this.send(text);
  }

  send(text) {
    const b = Buffer.from(text, 'utf8'), head = Buffer.alloc(14);
    head[0] = 9; head.writeUInt32BE(b.length, 10);
    this.socket?.write(Buffer.concat([head, b]));
  }

  /** The phone's own screen, while everything keeps running. */
  screen(on) { this.socket?.write(Buffer.from([10, on ? 1 : 0])); }

  stop() { this.on = false; const s = this.socket; this.socket = null; s?.destroy(); this.server?.stop(); this.server = null; }
}

module.exports = { Scrcpy, Clip, RUN };
