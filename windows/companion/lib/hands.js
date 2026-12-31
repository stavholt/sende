'use strict';
// Keyboard, mouse and touchpad of this laptop (camera/pcinput.cpp, camera/touchpad.cpp), and what's in front.
const { spawn } = require('child_process');
const path = require('path');
const { EventEmitter } = require('events');

const hex = t => [...String(t)].flatMap(c => c.length === 2 ? [c.charCodeAt(0), c.charCodeAt(1)] : [c.charCodeAt(0)]).map(n => n.toString(16).padStart(4, '0')).join('');
const unhex = t => String(t || '').replace(/.{4}/g, x => String.fromCharCode(parseInt(x, 16)));

class Hands extends EventEmitter {
  constructor(folder, start = spawn) { super(); Object.assign(this, { dir: path.join(folder, 'camera', 'out', '64'), start, c: null, watching: false, front: { exe: '', title: '', high: false }, meeting: false, did: [], pad: null, padSize: '', stopped: false }); }

  line(l) {
    if (this.stopped) return;
    if (!this.c || this.c.exitCode !== null) {
      const c = this.c = this.start(path.join(this.dir, 'pcinput.exe'), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let rest = '';
      c.on('error', () => {}); c.stdin.on('error', () => {});
      c.stdout.setEncoding('utf8');
      c.stdout.on('data', d => { rest += d; const a = rest.split('\n'); rest = a.pop(); a.forEach(x => this.said(x.trim())); });
      c.on('exit', () => { if (this.c !== c) return; this.c = null; this.did.splice(0).forEach(f => f(false)); if (this.watching) setTimeout(() => this.line('watch'), 1000); });
      if (this.watching && l !== 'watch') c.stdin.write('watch\n');
    }
    this.c.stdin.write(l + '\n');
  }
  said(l) {
    const [what, a, b, c] = l.split(' ');
    if (what === 'front') { this.front = { exe: a, title: unhex(b), high: c === '1' || b === '1' }; this.emit('front', this.front); }
    else if (what === 'meeting') { const on = a === '1', first = this.known !== true; this.known = true; if (on === this.meeting) return; this.meeting = on; if (!first || on) this.emit('meeting', on); }
    else if (what === 'did') this.did.shift()?.(a === '1');
  }
  watch() { if (this.watching) return; this.watching = true; this.line('watch'); }

  type(t) { const s = String(t).replace(/\r\n?/g, '\n').slice(0, 100000); for (let i = 0; i < s.length; i += 4000) this.line('type ' + hex(s.slice(i, i + 4000))); }
  combo(k) { this.line('combo ' + k); }
  back(n) { if (n > 0) this.line('back ' + n); }
  ask(l) { return new Promise(r => { const f = v => { clearTimeout(t); r(v); }, t = setTimeout(() => { const i = this.did.indexOf(f); if (i >= 0) this.did.splice(i, 1); r(false); }, 4000); this.did.push(f); this.line(l); }); }
  bring(name) { return this.ask('switch ' + hex(name)); }
  closeWindow() { return this.ask('closewindow'); }

  /** The real touchpad. problem(text) says why it doesn't work. */
  openPad(w, h, problem) {
    const size = `${Math.round(w)} ${Math.round(h)}`;
    if (!/^\d{4,6} \d{4,6}$/.test(size)) return;
    if (this.pad && this.padSize === size) return;
    this.closePad();
    const c = this.pad = this.start(path.join(this.dir, 'touchpad.exe'), size.split(' '), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.padSize = size;
    c.stdin.on('error', () => {}); c.stdout.setEncoding('utf8');
    c.stdout.on('data', d => { const m = d.match(/^no (.+)$/m); if (m) { problem(m[1].trim()); if (this.pad === c) this.closePad(); } });
    c.on('error', () => { problem('Its helper is missing.'); if (this.pad === c) this.pad = null; }); c.on('exit', () => { if (this.pad === c) this.pad = null; });
  }
  fingers(f) { if (this.pad && /^[0-5]( -?\d{1,6}){0,15}$/.test(f)) this.pad.stdin.write(`f ${f}\n`); }
  closePad() { const c = this.pad; this.pad = null; this.padSize = ''; if (c) { c.stdin.end('f 0\n'); setTimeout(() => c.kill(), 800).unref?.(); } }
  stop() { this.stopped = true; this.closePad(); this.c?.stdin.end(); this.c?.kill(); }
}
module.exports = { Hands, hex, unhex };
