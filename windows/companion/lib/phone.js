'use strict';
// Finds the phone, by cable or over Wi-Fi, also when the phone itself is the hotspot.
const { execFile, spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const { Tunnel } = require('./tunnel');

const PORT = Number(process.env.SENDE_OPEN_PORT) || 5555, sleep = ms => new Promise(r => setTimeout(r, ms));
/** Quotes one word for the phone's shell. */
const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const run = (file, args, opts = {}) => new Promise((resolve, reject) => execFile(file, args, { timeout: 15000, windowsHide: true, encoding: 'utf8', maxBuffer: 64 << 20, ...opts }, (e, out, err) => e ? reject(new Error(String(err || out || e.message).trim().split('\n').pop())) : resolve(out)));

/** The addresses this computer sends its internet traffic to. On a hotspot that's the phone. */
async function gateways() {
  const out = await run('route', ['print', '-4', '0.0.0.0']).catch(() => '');
  return [...new Set([...out.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s/gm)].map(m => m[1]))];
}
const answers = (host, port, ms = 900) => new Promise(r => { const s = net.connect({ host, port }); const end = ok => { s.destroy(); r(ok); }; s.setTimeout(ms, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false)); });
/** On the same network as this computer. */
const near = ip => Object.values(os.networkInterfaces()).flat().some(a => a.family === 'IPv4' && !a.internal && a.address.split('.').slice(0, 3).join() === ip.split('.').slice(0, 3).join());
const freePort = () => new Promise(r => { const t = net.createServer().listen(0, '127.0.0.1', () => { const { port } = t.address(); t.close(() => r(port)); }); });

/** Where the phone can be: behind the hotspot. */
const phones = async () => process.env.SENDE_PHONE ? [process.env.SENDE_PHONE] : gateways();
/**
 * Android's wireless debugging uses a random port from this range. Windows asks a closed port again for two seconds,
 * but an open one answers in milliseconds, so waiting briefly is enough. Only if nothing answers, more patiently.
 */
async function openPorts(host, wait = 180) {
  const [from, to] = (process.env.SENDE_PORTS || '30000-61000').split('-').map(Number), open = [];
  let next = from;
  await Promise.all(Array.from({ length: 500 }, async () => { while (next <= to) { const p = next++; if (await answers(host, p, wait)) open.push(p); } }));
  return open.length || wait > 180 ? open : openPorts(host, 500);
}

/** What went wrong, in words that help. */
const plain = m => /device .*(offline|not found)|no devices|error: closed|protocol fault|cannot connect to daemon|^\[\s*\d+%\]|connection reset|connect failed|^closed$/i.test(m) ? 'The connection to the phone broke for a moment. Try again.'
  : /unauthorized/i.test(m) ? 'Tap Allow on the phone.' : /No space left/i.test(m) ? 'There isn’t enough space.' : /Permission denied/i.test(m) ? 'Android doesn’t allow that here.' : m.replace(/^adb(\.exe)?: (error: )?/, '');

class Phone {
  /**
   * set: { serial, hosts: [], used, pin }. busy(): something is running that must not be interrupted.
   * me: this laptop's { key, cert }. trusted(): may Sende look for the phone on this network?
   * now is only ever a connection that is encrypted, or the cable. setup is the open one, which only puts the
   * app on the phone and pairs with it. trouble says why a known phone can't be reached: stopped, unpaired, taken, other.
   */
  constructor({ folder, set, save, changed, busy, me, trusted = () => true, note = () => {} }) {
    Object.assign(this, { set, save, changed, busy, me, trusted, note, now: null, setup: null, trouble: '', paused: false, waiting: '', arrived: [], left: [], wake: null, safeAt: '', host: '', appAt: '' });
    this.dir = path.join(folder, 'scrcpy');
    // Its own server port, so it doesn't disturb Android Studio.
    this.env = { ...process.env, ANDROID_ADB_SERVER_PORT: process.env.SENDE_ADB_PORT || '5040',
      // Doesn't wait for an answer after every piece. On a hotspot files go two to three times as fast.
      ADB_BURST_MODE: '1',
      // Android's test phone on this computer isn't the user's phone. It would even win, because it looks like a cable.
      ADB_LOCAL_TRANSPORT_MAX_PORT: '5553', ADB: path.join(this.dir, 'adb.exe') };
    this.turn = Promise.resolve();
  }

  get pin() { return this.set.pin || ''; }
  get link() { return this.tunnel ||= new Tunnel({ me: this.me, pin: Buffer.from(this.pin, 'base64'), note: why => { this.note('The connection ended: ' + why); setTimeout(() => this.look().catch(() => {}), 400); } }); }
  /** Remembers the phone's certificate, or forgets it. */
  setPin(cert) { this.tunnel?.close(); this.tunnel = null; this.safeAt = this.appAt = ''; this.trouble = ''; this.repaired = 0; this.save({ pin: cert || '', pinFor: cert ? (this.now || this.setup)?.id || '' : '' }); }

  adb(args, ms, more) { return run(this.env.ADB, args, { env: this.env, timeout: ms || 15000, ...more }).catch(e => { throw more?.signal?.aborted ? e : new Error(plain(e.message)); }); }
  /** A command for the phone that's connected now. */
  on(...a) { if (!this.now) return Promise.reject(new Error('The phone isn’t connected.')); return this.adb(['-s', this.now.serial, ...a]); }
  shell(line, ms) { if (!this.now) return Promise.reject(new Error('The phone isn’t connected.')); return this.adb(['-s', this.now.serial, 'shell', line], ms); }
  start(args, opts) { return spawn(this.env.ADB, ['-s', this.now.serial, ...args], { env: this.env, windowsHide: true, ...opts }); }

  /** Looks once. Calls wait for each other. */
  look() { return this.turn = this.turn.catch(() => {}).then(() => this.lookNow()); }

  /** How a connection is protected. "old" is one of our own that is no longer there. */
  kind(serial) { return serial === this.safeAt ? 'safe' : !/:\d+$|_adb-tls/.test(serial) ? 'cable' : serial.endsWith(':' + PORT) ? 'open' : serial.startsWith('127.0.0.1:') ? 'old' : 'android'; }

  async list() {
    return (await this.adb(['devices', '-l'])).split('\n').slice(1).map(l => l.trim().match(/^(\S+)\s+(device|unauthorized|offline)\b(.*)$/)).filter(m => m && !m[1].startsWith('emulator-'))
      .map(([, serial, state, more]) => ({ serial, state, model: (more.match(/model:(\S+)/)?.[1] || 'Phone').replace(/_/g, ' '), kind: this.kind(serial), cable: this.kind(serial) === 'cable' }));
  }

  async lookNow() {
    if (this.paused) return null;
    let list = await this.list();
    // An open connection that's left over is never used once the phone is paired.
    for (const d of list) if (!d.cable && (d.state === 'offline' || d.kind === 'old' || (d.kind === 'open' && this.pin))) await this.adb(['disconnect', d.serial]).catch(() => {});
    const usable = l => l.filter(d => d.state === 'device' && !['open', 'old'].includes(d.kind)), half = l => this.pin ? null : l.find(d => d.state === 'device' && d.kind === 'open') || null;
    let ready = usable(list), setup = half(list);
    if (!ready.length && !setup && this.set.used) { if (await this.dial()) { list = await this.list(); ready = usable(list); setup = half(list); } }
    if (this.paused) return null;
    const rank = { cable: 0, safe: 1, android: 2 };
    ready.sort((a, b) => rank[a.kind] - rank[b.kind]); // a cable wins, because it's steadier
    const p = ready.find(d => d.serial === this.now?.serial && this.busy()) || ready[0] || null;
    if (ready.length) setup = null;
    if (setup?.serial !== this.setup?.serial) { this.setup = setup; if (setup) await this.meet(setup); this.changed(); }
    this.waiting = p ? '' : list.some(d => d.state === 'unauthorized') ? 'Tap Allow on the phone' : '';
    if (p?.serial !== this.now?.serial) {
      const before = this.now;
      this.now = p;
      if (p) await this.meet(p);
      this.changed();
      if (before && !p) for (const f of this.left) f();
      if (p) for (const f of this.arrived) f();
    }
    if (p && p.kind !== 'safe' && !this.busy()) await this.prepare().catch(() => {});
    if (p) this.trouble = '';
    return this.now;
  }

  async meet(p) {
    const [sdk, id, name] = (await this.adb(['-s', p.serial, 'shell', 'getprop ro.build.version.sdk; getprop ro.serialno; settings get global device_name']).catch(() => '')).split('\n').map(x => x.trim());
    p.sdk = Number(sdk) || 0; p.id = id || p.serial;
    if (name && name !== 'null') p.model = name;
    if (this.set.serial !== p.id) this.save({ serial: p.id, prepared: '' });
    // Another phone than the one that was paired.
    if (this.pin && this.set.pinFor && this.set.pinFor !== p.id && p.kind !== 'safe') this.setPin('');
    this.save({ used: true });
  }

  /** Over Wi-Fi: the addresses that worked before, and the hotspot's own address. */
  async dial() {
    const eager = this.eager; this.eager = false; // the user clicked
    if (!this.trusted() && !eager) return false;
    const near = process.env.SENDE_ADB_PORT && !process.env.SENDE_PHONE ? [] : await phones();
    if (this.pin) { for (const h of new Set([...near, ...(this.set.hosts || []).map(x => x.split(':')[0])])) if (await this.secure(h, false, eager)) return true; }
    else for (const host of [...new Set([...near, ...(this.set.hosts || [])])]) {
      const at = host.includes(':') ? host : `${host}:${PORT}`, [h, p] = at.split(':');
      if (!(await answers(h, Number(p)))) continue;
      if (!/connected to/.test(await this.adb(['connect', at], 7000).catch(() => ''))) continue;
      // Someone else's phone or box may answer there. Only the one that was set up counts.
      const id = (await this.adb(['-s', at, 'shell', 'getprop ro.serialno'], 6000).catch(() => '')).trim();
      if (!id) return true; // waiting for "Allow" on the phone
      if (this.set.serial && id !== this.set.serial) { await this.adb(['disconnect', at]).catch(() => {}); continue; }
      this.remember(at);
      return true;
    }
    // After the phone restarted, only Wireless debugging is open, on a new port. Looking for it takes a moment, so not all the time.
    if (this.set.paired && (eager || (this.set.net && this.set.net === this.net?.())) && (eager || Date.now() - (this.joined || 0) > 120000)) { this.joined = Date.now(); for (const h of await phones()) if (await this.join(h)) { this.save({ net: this.net?.() || '' }); return true; } }
    return false;
  }
  /** The encrypted link to the phone at this address. */
  async secure(host, again, eager) {
    const is = await this.link.check(host);
    // The app on the phone can be talked to, even when Android's debugging is closed.
    if (is === 'ok' || is === 'inside') this.appAt = host; else if (this.appAt === host) this.appAt = '';
    if (is === 'inside') { if (this.trouble !== 'restarted') { this.trouble = 'restarted'; this.changed(); } return false; }
    if (is === 'ok') {
      const at = `127.0.0.1:${await this.link.start(host)}`;
      this.safeAt = at; this.host = host; this.trouble = ''; this.checkedAt = Date.now();
      return /connected to/.test(await this.adb(['connect', at], 9000).catch(() => ''));
    }
    // Something else answers with another key: this isn't the phone, whatever it says.
    if (is === 'other' || is === 'refused') { const t = is === 'other' ? 'other' : 'taken'; if (this.trouble !== t) this.note(t === 'other' ? 'Another device answered in the place of your phone. Sende didn’t connect.' : 'The phone is paired with another laptop.'); this.trouble = t; return false; }
    if (again || !this.wake || (!eager && Date.now() - (this.repaired || 0) < 25000) || !(await answers(host, PORT))) return false;
    // The phone is there, but its Sende app doesn't listen. It's started through the open connection, which carries nothing else.
    this.repaired = Date.now();
    const at = `${host}:${PORT}`;
    try {
      if (!/connected to/.test(await this.adb(['connect', at], 7000).catch(() => ''))) return false;
      const id = (await this.adb(['-s', at, 'shell', 'getprop ro.serialno'], 6000).catch(() => '')).trim();
      if (!id || (this.set.serial && id !== this.set.serial)) return false;
      this.trouble = await this.wake(at).catch(() => '');
    } finally { await this.adb(['disconnect', at]).catch(() => {}); this.changed(); }
    return this.trouble ? false : this.secure(host, true);
  }

  remember(at) { this.save({ hosts: [at, ...(this.set.hosts || []).filter(x => x !== at)].slice(0, 4) }); }

  /** Every address the phone has, except mobile data. */
  async addresses(serial) {
    const out = await this.adb(['-s', serial, 'shell', 'ip -4 -o addr'], 8000);
    return [...out.matchAll(/^\d+:\s+(\S+)\s+inet (\d+\.\d+\.\d+\.\d+)/gm)].filter(([, dev, ip]) => ip !== '127.0.0.1' && !/^(rmnet|ccmni|pdp|v4-|clat|tun|dummy|lo)/.test(dev)).map(m => m[2]);
  }

  /**
   * While the cable is in, opens the way over Wi-Fi for when it's taken out. The phone forgets this when
   * it restarts, so plugging it in for a moment is all that's needed then.
   */
  async prepare(force) {
    const p = this.now, boot = (await this.shell('cat /proc/sys/kernel/random/boot_id')).trim();
    if (!force && this.set.prepared === boot) return null;
    // Where it answers now is also the way for later.
    const here = p.serial.match(/^([\d.]+):\d+$/)?.[1];
    const find = async () => { for (const ip of [...(here ? [here] : []), ...await this.addresses(p.serial).catch(() => [])]) if (await answers(ip, PORT)) return ip; return null; };
    let ip = await find();
    if (!ip) {
      // Opening it restarts the phone's debugging, so only where this computer can use it, and once for each network.
      const ways = here ? [here] : (await this.addresses(p.serial)).filter(near), key = boot + ways.join();
      if (!ways.length || (!force && this.tried === key)) return null;
      this.tried = key;
      await this.adb(['-s', p.serial, 'tcpip', String(PORT)]);
      for (let i = 0; i < 12 && !ip; i++) { await sleep(700); ip = await find().catch(() => null); }
    }
    if (!ip) return null;
    this.remember(`${ip}:${PORT}`);
    this.save({ prepared: boot });
    return ip;
  }

  /** The button in "Set up". */
  async wireless() {
    await this.look();
    if (!this.now) throw new Error(this.waiting || 'Connect the phone first.');
    if (!this.now.cable) return this.now.serial;
    const ip = await this.prepare(true);
    if (!ip) throw new Error('The phone didn’t answer over Wi-Fi. Is this computer on the phone’s hotspot, or on the same Wi-Fi?');
    return ip;
  }

  /**
   * Without any cable: Developer options, Wireless debugging, "Pair device with pairing code" (Android 11 and newer).
   * The phone picks its ports at random, so they're looked up on the phone itself. Only the code is typed.
   */
  async pair(code, address = '') {
    if (!/^\d{6}$/.test(code)) throw new Error('The code has 6 digits.');
    const typed = address.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/);
    if (address && !typed) throw new Error('The address looks like 192.168.1.20:37123.');
    const hosts = [...new Set([...await phones(), ...(typed ? [typed[1]] : [])])];
    if (!hosts.length) throw new Error('This computer isn’t on the phone’s hotspot or Wi-Fi.');
    // Several attempts at once would each try to start it.
    await this.adb(['start-server'], 20000);
    let seen = false;
    for (const host of hosts) {
      const open = await openPorts(host);
      if (typed && !open.includes(Number(typed[2]))) open.unshift(Number(typed[2]));
      if (open.length) seen = true;
      // Other things on the phone may answer too; only the open pairing window knows the code.
      const paired = await Promise.any(open.map(async port => { if (!/Successfully paired/.test(await this.adb(['pair', `${host}:${port}`, code], 9000))) throw new Error('no'); return true; })).catch(() => false);
      if (paired) {
        this.save({ used: true, paired: true, serial: '', hosts: [] });
        if (!(await this.join(host))) throw new Error('Paired, but the phone didn’t answer. Leave Wireless debugging on and click Look again.');
        await this.look();
        return;
      }
    }
    throw new Error(seen ? 'The phone didn’t accept the code. Keep the window with the code open on the phone, and type the code it shows now.' : 'No phone found. Turn on Wireless debugging, and keep the window with the code open on the phone.');
  }

  /** Connects to a paired phone, whichever port it chose this time. */
  async join(host) {
    for (const port of await openPorts(host)) if (/connected to/.test(await this.adb(['connect', `${host}:${port}`], 7000).catch(() => ''))) return true;
    return false;
  }

  /** The phone stopped answering without saying goodbye, such as when it walked out of the hotspot. */
  async lost() { const p = this.now; if (p && !p.cable) await this.adb(['disconnect', p.serial]).catch(() => {}); if (p?.kind === 'safe') this.tunnel?.close(); await this.look().catch(() => {}); }

  /** The user's own break: nothing is connected until it's switched back on. */
  async pause(on) {
    this.paused = on;
    if (!on) { this.eager = true; await this.look(); return; }
    await this.turn.catch(() => {});
    await this.adb(['disconnect']).catch(() => {});
    this.tunnel?.close(); this.appAt = '';
    const had = this.now; this.now = this.setup = null; this.changed();
    if (had) for (const f of this.left) f();
  }

  stop() { this.tunnel?.close(); if (this.set.used) execFile(this.env.ADB, ['kill-server'], { env: this.env, windowsHide: true }, () => {}); }
}

module.exports = { Phone, PORT, openPorts, quote, run, sleep, freePort, gateways, answers };
