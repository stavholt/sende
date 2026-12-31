'use strict';
// The phone's camera as "Sende Camera" in other Windows apps.
const { spawn, execFile } = require('child_process');
const path = require('path');
const { sleep } = require('./phone');
const { RUN } = require('./scrcpy');

/** The phone's cameras, from scrcpy's list: [{ id, facing, sizes }]. */
function cameras(text) {
  return text.split(/--camera-id=/).slice(1).map(b => ({ id: b.match(/^\S+/)?.[0], facing: b.match(/\((\w+),/)?.[1] || '', sizes: [...b.matchAll(/^\s*- (\d+)x(\d+)/gm)].map(m => [+m[1], +m[2]]) })).filter(c => c.id);
}
/** Full HD if the camera has it, else the largest wide picture below it. */
function bestSize(sizes) {
  const ok = sizes.filter(([w, h]) => w <= 1920 && h <= 1080 && w % 4 === 0 && h % 4 === 0), area = ([w, h]) => w * h, wide = ok.filter(([w, h]) => Math.abs(w / h - 16 / 9) < 0.02);
  return (wide.length ? wide : ok).sort((a, b) => area(b) - area(a))[0] || null;
}

class Camera {
  constructor({ folder, phone, scrcpy, set, save, changed }) {
    Object.assign(this, { folder, phone, scrcpy, set, save, changed, cam: null, list: [], live: false, watching: false, fps: 0, starting: false, torch: false, zoom: 0, problem: '' });
    this.feeder = path.join(folder, 'camera', 'out', '64', 'feeder.exe');
  }

  /**
   * Adds "Sende Camera" for this Windows user, and again if Sende moved. Browsers read the list of cameras when they
   * start, so this happens as early as possible: when Sende is installed, and every time it starts.
   */
  register() {
    // A test copy must not take the place of the installed one.
    if (process.env.SENDE_DATA) return Promise.resolve();
    const dll = b => path.join(this.folder, 'camera', 'out', b, 'sendecamera.dll');
    return new Promise((r, x) => execFile(this.feeder, ['--register', dll('64'), dll('32')], { windowsHide: true }, e => e ? x(new Error('Windows didn’t accept the camera.')) : r()));
  }

  async start() {
    if (this.cam || this.starting) return;
    this.starting = true; this.problem = ''; this.changed();
    try {
      if (this.phone.now.sdk < 31) throw new Error('The webcam needs Android 12 or newer on the phone.');
      await this.register();
      await this.scrcpy.push();
      this.list = cameras(await this.phone.on('shell', ...RUN, 'list_camera_sizes=true'));
      const c = this.list.find(x => x.id === this.set.lens) || this.list.find(x => x.facing === (this.set.facing || 'back')) || this.list[0], size = c && bestSize(c.sizes);
      if (!size) throw new Error('This phone has no camera that can be used.');
      const [w, h] = size, s = await this.scrcpy.serve(['audio=false', 'control=true', 'clipboard_autosync=false', 'video_source=camera', `camera_id=${c.id}`, `camera_size=${w}x${h}`, 'camera_fps=30', `video_bit_rate=${h > 720 ? 16 : 8}000000`, 'send_stream_meta=false']);
      const cam = this.cam = { server: s, height: h, lens: c, asked: false };
      cam.feeder = spawn(this.feeder, [s.port, w, h].map(String), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      cam.feeder.stdin.on('error', () => {});
      this.look();
      let last = '';
      cam.feeder.stdout.on('data', d => {
        for (const l of String(d).split(/\r?\n/).filter(Boolean)) {
          last = l;
          if (l === 'dialed') this.steer(cam); else if (l === 'live') this.live = true; else if (l === 'watching') this.watching = true; else if (l === 'idle') this.watching = false; else if (l.startsWith('fps ')) this.fps = Number(l.slice(4));
        }
        this.changed();
      });
      const end = () => { if (this.cam !== cam) return; const asked = cam.asked; this.clean(); if (!asked) this.problem = last === 'busy' ? 'Sende Camera is already in use by another Sende.' : s.said.match(/ERROR: (.+)/)?.[1] || 'The phone stopped the camera. Start it again.'; this.changed(); };
      cam.feeder.on('exit', end); cam.feeder.on('error', end); s.child.on('exit', () => setTimeout(end, 400));
    } finally { this.starting = false; this.changed(); }
  }

  /** Torch and zoom go through scrcpy's second connection, after the picture's. */
  steer(cam) {
    const c = cam.control = require('net').connect(cam.server.port, '127.0.0.1');
    c.on('error', () => {}); c.resume();
    c.on('connect', async () => { if (this.torch) c.write(Buffer.from([18, 1])); for (let i = 0; i < Math.abs(this.zoom); i++) c.write(Buffer.from([this.zoom > 0 ? 19 : 20])); });
  }
  setTorch(on) { this.torch = on; this.cam?.control?.write(Buffer.from([18, on ? 1 : 0])); this.changed(); }
  zoomBy(step) { const z = Math.max(0, Math.min(40, this.zoom + step)); for (let i = 0; i < Math.abs(z - this.zoom); i++) this.cam?.control?.write(Buffer.from([step > 0 ? 19 : 20])); this.zoom = z; this.changed(); }
  /** Mirror and rotation, at once. */
  look() { this.cam?.feeder.stdin.write(`mirror ${this.set.mirror ? 1 : 0}\nturn ${this.set.turn || 0}\n`); }

  async change(more) { this.save(more); if (!this.cam) { this.changed(); return; } this.stop(); await sleep(900); await this.start(); }

  clean() { const c = this.cam; this.cam = null; this.live = this.watching = false; this.fps = 0; this.torch = false; this.zoom = 0; c?.control?.destroy(); c?.feeder?.kill(); c?.server.stop(); }
  stop() { if (!this.cam) return; this.cam.asked = true; this.clean(); this.changed(); }
}

module.exports = { Camera, cameras, bestSize };
