'use strict';
// Speech to text on this laptop: gets the voice model, keeps the helper (voice/voice.cpp) ready and lets go of it again.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { download } = require('./fetch');

const MODEL = { file: 'cohere-transcribe-2.0-Q4_K_M.gguf', size: 1404711296, sha256: '27ce7f9d9a69bf00353e8d69a17a4a79f070fad993a3e836ab76514589da8890', url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q4_K_M.gguf' };
const IDLE = 10 * 60000, RATE = 32000, LONGEST = 20 * 60 * RATE;

class Voice extends EventEmitter {
  constructor({ folder, dir = process.env.SENDE_VOICE || path.join(os.homedir(), '.sende-voice'), model = MODEL, exe }) {
    super();
    Object.assign(this, { folder, dir, model, exe: exe || [path.join(folder, 'voice', 'out', 'voice.exe')], got: 0, getting: null, error: '', child: null, device: '', wait: new Map(), n: 0, idle: null, turn: Promise.resolve() });
    this.file = path.join(dir, model.file);
  }
  /** The whole file is there. What it contains was checked when it arrived. */
  get ready() { try { return fs.statSync(this.file).size === this.model.size; } catch { return false; } }
  state() { return { ready: this.ready, getting: !!this.getting, got: this.got, size: this.model.size, error: this.error, on: !!this.device, device: this.device }; }

  async get() {
    if (this.getting || this.ready) return;
    const c = this.getting = new AbortController();
    this.error = ''; this.emit('change');
    let told = 0;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const s = await fs.promises.statfs(this.dir), there = await fs.promises.stat(this.file + '.part').then(x => x.size, () => 0);
      if (s.bavail * s.bsize < this.model.size - there + 1e9) throw new Error('There isn’t enough space on the disk. The voice model needs 2.5 GB free.');
      await download({ ...this.model, file: this.file }, { signal: c.signal, progress: n => { this.got = n; if (Date.now() - told > 400) { told = Date.now(); this.emit('change'); } } });
    } catch (e) { if (!e.cancelled) { this.error = /fetch failed|timeout|ENOTFOUND|network/i.test(e.message) ? 'The internet connection broke. Click Download to go on where it stopped.' : e.message; } }
    finally { this.getting = null; this.emit('change'); }
  }
  cancel() { this.getting?.abort(); }

  start() {
    if (this.child) return this.child;
    const [exe, ...before] = this.exe, c = this.child = spawn(exe, [...before, path.join(this.folder, 'voice', 'run'), this.file], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let rest = '';
    c.stdin.on('error', () => {});
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', d => { rest += d; const l = rest.split('\n'); rest = l.pop(); for (const x of l) this.said(x); });
    const end = () => { if (this.child !== c) return; this.child = null; this.device = ''; for (const w of this.wait.values()) w.reject(new Error('The voice helper stopped. Try again.')); this.wait.clear(); this.emit('change'); };
    c.on('exit', end); c.on('error', end);
    return c;
  }
  said(l) {
    const [what, id, ...more] = l.split(' ');
    if (what === 'ready') { this.device = [id, ...more].join(' '); this.emit('change'); return; }
    const w = this.wait.get(Number(id));
    if (what === 'text' && w) { this.wait.delete(Number(id)); w.resolve({ ms: Number(more[0]), text: Buffer.from(more[1] || '', 'hex').toString('utf8').trim() }); }
    else if (what === 'error') { const e = new Error('The voice model couldn’t start: ' + more.join(' ')); if (w) { this.wait.delete(Number(id)); w.reject(e); } else { this.error = e.message; this.emit('change'); } }
  }
  /** Gets ready, so the first words don't have to wait. */
  warm() { if (!this.ready) return; const cold = !this.child; this.start(); if (cold) this.child?.stdin.write('load\n'); this.rest(); }
  /** After a while without use, the memory is given back. */
  rest() { clearTimeout(this.idle); this.idle = setTimeout(() => { if (!this.wait.size) this.stop(); else this.rest(); }, IDLE); }

  /** pcm: 16-bit mono sound, 16000 a second. */
  async hear(pcm, clean = true) {
    if (!this.ready) throw new Error('Download the voice model first. The button is on the Voice page.');
    if (pcm.length < RATE * 0.25) return { ms: 0, text: '' };
    if (pcm.length > LONGEST) pcm = pcm.subarray(0, LONGEST);
    pcm = pcm.subarray(0, pcm.length & ~1);
    const id = ++this.n, c = this.start();
    this.rest();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.wait.delete(id); this.stop(); reject(new Error('That took too long. Try again.')); }, 60000 + pcm.length / RATE * 1000);
      this.wait.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
      c.stdin.write(`run ${id} ${pcm.length} ${clean ? 1 : 0}\n`); c.stdin.write(pcm);
    });
  }
  stop() { clearTimeout(this.idle); const c = this.child; this.child = null; this.device = ''; c?.stdin.end(); if (c) setTimeout(() => c.kill(), 1500).unref?.(); this.emit('change'); }
  close() { this.cancel(); this.stop(); this.child?.kill(); }
}
module.exports = { Voice, MODEL };
