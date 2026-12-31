'use strict';
// The phone's side of Sende: control, apps, calls, messages, files, webcam and more.
// Everything goes through USB debugging (by cable or over the hotspot) and scrcpy (Apache License 2.0).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, powerMonitor, safeStorage, screen, shell } = require('electron');
const os = require('os');
const { Phone, run, sleep, gateways } = require('./lib/phone');
const { identity } = require('./lib/cert');
const { Guard, Alarm, groupOf } = require('./lib/guard');
const { History } = require('./lib/history');
const { checks, tidyKey } = require('./lib/checks');
const { Link, knows } = require('./lib/link');
const { Scrcpy, Clip } = require('./lib/scrcpy');
const { Camera } = require('./lib/camera');
const { Files, free, safe } = require('./lib/files');
const { Cable, PAGE } = require('./lib/cable');
const { Hands } = require('./lib/hands');
const { Voice } = require('./lib/voice');
const { Desk, clean: cleanRules } = require('./lib/desk');
const { WHEN, THEN, READY } = require('./lib/rules');
const { SETS, keys: shortcut } = require('./lib/buttons');
const { plain } = require('./lib/words');
const { codeIn, hide } = require('./lib/codes');

const KEYS = { answer: ['Control+Alt+A', 'Answer the call'], hangup: ['Control+Alt+D', 'Reject or end the call'], whatsapp: ['Control+Alt+W', 'Open WhatsApp'], control: ['Control+Alt+P', 'Control the phone'], shot: ['Control+Alt+S', 'Phone screenshot'], find: ['Control+Alt+F', 'Find my phone'], work: ['Control+Alt+M', 'Work mode'] };
const DEFAULTS = { words: [], phrases: '', rules: null, buttons: {}, reminders: [], unremind: [], cleanText: true, pin: '', pinFor: '', me: null, places: null, refused: [], stay: true, login: true, told: false, alarm: false, privatePopups: true, serial: '', hosts: [], used: false, facing: 'back', lens: '', mirror: false, turn: 0, popups: true, muted: [], clip: true, screenOff: false, favourites: [], limitGB: 0, warned: '', backup: false, backupTo: '', mark: 0, keys: false, leave: false, lock: '', lockAfter: 10, work: { quiet: true, screenOff: true, saver: false, apps: [] } };
/** "1.7" is older than "1.7.2". */
const older = (a, b) => { const [x, y] = [a, b].map(v => String(v || '0').split('.').map(Number)); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
const WHATSAPP = ['com.whatsapp', 'com.whatsapp.w4b'];

function start({ folder, data, changed, window }) {
  const file = path.join(data, 'companion.json');
  let set = { ...DEFAULTS, backupTo: path.join(process.env.SENDE_DATA || app.getPath('pictures'), 'Phone photos') };
  try { const old = JSON.parse(fs.readFileSync(file, 'utf8')); if (old.wifi) old.hosts = [old.wifi]; set = { ...set, ...old, work: { ...DEFAULTS.work, ...old.work } }; } catch { /* first time */ }
  const save = more => { Object.assign(set, more); try { fs.writeFileSync(file + '.tmp', JSON.stringify(set)); fs.renameSync(file + '.tmp', file); } catch { /* only preferences */ } changed(); };
  // Tests keep away from the user's own folders.
  const place = what => process.env.SENDE_DATA ? path.join(process.env.SENDE_DATA, what) : app.getPath(what);
  const s = { status: null, wifi: null, notes: new Map(), call: null, working: !!set.working, ringing: false, locked: !!set.lock, problem: '', installing: false, mic: null, silent: 0, checks: {}, card: '' };
  const bundled = (() => { try { return JSON.parse(fs.readFileSync(path.join(folder, 'app.json'), 'utf8')).version; } catch { return ''; } })();

  // This laptop's own key, made once and encrypted for this Windows user.
  const me = (() => {
    try { if (set.me) return { key: safeStorage.decryptString(Buffer.from(set.me.key, 'base64')), cert: Buffer.from(set.me.cert, 'base64') }; } catch { /* another Windows user, or a copied folder: start over */ }
    const m = identity(os.hostname());
    Object.assign(set, { me: { key: safeStorage.encryptString(m.key).toString('base64'), cert: m.cert.toString('base64') }, pin: '', pinFor: '' });
    return m;
  })();
  // The hotspot that was used until now is trusted. Everything else is asked once.
  if (!set.places) set.places = set.net ? [set.net] : [];
  const history = new History(path.join(data, 'used.json')), network = () => process.env.SENDE_WIFI ?? s.wifi?.name ?? '';
  /** May Sende look for the phone here? Setting it up for the first time is a decision of its own. */
  const trusted = () => set.places.includes(network()) || s.once === network() || !set.pin;

  const busy = () => scrcpy.running.size > 0 || !!camera.cam || !!s.mic || !!files.busy;
  const phone = new Phone({ folder, set, save, changed, busy, me, trusted, note: t => history.add(t) });
  const link = new Link(phone, path.join(folder, 'Sende.apk'), { cert: me.cert.toString('base64'), name: os.hostname() });
  /** Android lets only the debugging connection open something on the phone's screen while another app is in front. */
  const guard = new Guard({ link, open: () => phone.shell('input keyevent 224; am start -n com.stavholt.sende/com.stavholt.sende.ApproveActivity') });
  guard.on('asking', group => { window()?.webContents.send('extra', { finger: group }); changed(); });
  const scrcpy = new Scrcpy(phone, changed);
  const camera = new Camera({ folder, phone, scrcpy, set, save, changed });
  const files = new Files({ phone, set, save, changed, tell: (t, x) => popup.show({ key: 'files', title: t, text: x }) });
  const cable = new Cable(app.getPath('downloads'));
  let ownCopy = '';
  const helper = path.join(folder, 'camera', 'out', '64', 'pcinput.exe');
  const secret = () => run(helper, ['--private'], { timeout: 3000 }).then(o => !o.includes('shared'), () => true);
  const clip = new Clip({ scrcpy, clipboard, ignore: t => t === ownCopy, secret });
  // Tests bring a keyboard that only writes down what it would press.
  const hands = process.env.SENDE_HANDS ? new Hands(folder, (exe, a, o) => require('child_process').spawn('node', [process.env.SENDE_HANDS, path.basename(exe), ...a], o)) : new Hands(folder), pc = line => hands.line(line);
  const voice = new Voice({ folder });
  voice.on('change', () => changed());
  // Tests speak from a file, because the simulated phone has no microphone.
  if (process.env.SENDE_SAY) { const hear = voice.hear.bind(voice); voice.hear = (pcm, c) => { try { pcm = fs.readFileSync(process.env.SENDE_SAY).subarray(44); } catch { /* what really came */ } return hear(pcm, c); }; }
  if (!set.rules) set.rules = READY; // ready-made, all of them off
  // Saved phrases can hold an address or a number, so they're encrypted for this Windows user.
  const phrases = () => { try { return set.phrases ? JSON.parse(safeStorage.decryptString(Buffer.from(set.phrases, 'base64'))) : []; } catch { return []; } };
  const setPhrases = l => save({ phrases: safeStorage.encryptString(JSON.stringify(l.slice(0, 200))).toString('base64') });
  /** Everything in the Start menu, looked up at most every ten minutes. */
  let menu = { at: 0, list: null };
  const programs = () => { if (!menu.list || Date.now() - menu.at > 600000) menu = { at: Date.now(), list: run('powershell', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress'], { timeout: 20000 }).then(o => [JSON.parse(o)].flat().map(a => ({ name: String(a.Name), id: String(a.AppID) })), e => { menu.at = 0; throw e; }) }; return menu.list; };

  phone.net = () => s.wifi?.name || '';

  async function need() {
    save({ used: true });
    if (!phone.now) await phone.look();
    if (!phone.now) throw new Error(phone.waiting || (phone.trouble === 'restarted' ? 'Turn on Wireless debugging on the phone first. The Phone page explains it.' : phone.paused ? 'The connection is paused.' : phone.setup ? 'Finish setting up the phone first. The button is on the Phone page.' : 'setup'));
    return phone.now;
  }

  // ---------------------------------------------------------------- pop-up cards at the edge of the screen

  const popup = {
    win: null, cards: new Map(),
    show(card, stay) {
      const c = { ...card, id: card.key, until: stay ? Infinity : Date.now() + 9000 };
      this.cards.delete(c.id); this.cards.set(c.id, c);
      while (this.cards.size > 4) this.cards.delete(this.cards.keys().next().value);
      this.draw();
    },
    drop(id) { if (this.cards.delete(id)) this.draw(); },
    draw() {
      if (s.stopped) return;
      if (!this.cards.size) { this.win?.hide(); return; }
      if (!this.win || this.win.isDestroyed()) {
        this.win = new BrowserWindow({ width: 384, height: 120, frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, webPreferences: { preload: path.join(folder, 'ui', 'popup-preload.js'), contextIsolation: true, sandbox: true } });
        this.win.setAlwaysOnTop(true, 'screen-saver');
        // Others don't see them in a shared screen or a recording.
        this.win.setContentProtection(!!set.privatePopups);
        this.win.loadFile(path.join(folder, 'ui', 'popup.html'));
        this.win.webContents.on('did-finish-load', () => this.draw());
        this.win.on('closed', () => { this.win = null; });
        return;
      }
      this.win.webContents.send('cards', [...this.cards.values()].map(c => ({ ...c, until: undefined })));
    },
  };
  const sweep = setInterval(() => { let gone = false; for (const [k, c] of popup.cards) if (c.until < Date.now() && !popup.held) { popup.cards.delete(k); gone = true; } if (gone) popup.draw(); }, 500);
  ipcMain.on('sende-popup', async (e, what, ...a) => {
    if (!popup.win || e.sender !== popup.win.webContents) return;
    if (what === 'size') { const area = screen.getPrimaryDisplay().workArea, h = Math.min(area.height, Math.ceil(a[0])); popup.win.setBounds({ x: area.x + area.width - 384, y: area.y + area.height - h, width: 384, height: h }); if (!popup.win.isVisible() && !process.env.SENDE_HIDE) popup.win.showInactive(); return; }
    if (what === 'hold') { popup.held = !!a[0]; if (!a[0]) for (const c of popup.cards.values()) if (c.until < Date.now() + 3000) c.until = Date.now() + 3000; return; }
    if (what === 'close') { popup.drop(a[0]); return; }
    try { await act(what, ...a); if (what !== 'copyCode') popup.drop(a[0]); } catch (x) { popup.show({ key: 'problem', title: 'That didn’t work', text: x.message }); }
  });

  // ---------------------------------------------------------------- what the phone says

  const clean = n => ({ ...n, code: undefined, hasCode: !!n.code, title: s.locked ? n.app : n.title, text: s.locked ? 'Unlock Sende to read it' : hide(n.text, n.code) });

  link.on('paired', () => { const n = network(); if (n && !set.places.includes(n)) save({ places: [...set.places, n], refused: set.refused.filter(x => x !== n) }); history.add('Paired with the phone'); popup.drop('setup'); });
  link.on('hello', () => { if (knows(link.version)) guard.back(link.guard); else guard.asks = []; s.notes.clear(); s.call = null; refresh(); if (set.clip) clip.start().catch(() => {}); collectScans(); files.backup().catch(() => {}); });
  link.on('change', changed);
  link.on('message', j => {
    if (j.t === 'notification') {
      const before = s.notes.get(j.key);
      j.code = codeIn(`${j.title} ${j.text}`);
      s.notes.delete(j.key); s.notes.set(j.key, j);
      while (s.notes.size > 200) s.notes.delete(s.notes.keys().next().value);
      const again = before && before.text === j.text && before.title === j.title;
      // An ordinary call has its own card, with the caller's name.
      if (!j.old && !again && set.popups && !set.muted.includes(j.pkg) && !(j.call && s.call)) popup.show(clean(j), j.call);
      if (j.call && s.call) popup.drop(j.key);
    } else if (j.t === 'gone') { s.notes.delete(j.key); popup.drop(j.key); }
    else if (j.t === 'call') {
      if (j.state === 'idle') { s.call = null; popup.drop('call'); }
      else {
        s.call = { state: j.state, number: j.number || s.call?.number || '', name: j.name || s.call?.name || '' };
        // The phone's own call notification says the same.
        for (const [k, c] of popup.cards) if (c.call) popup.cards.delete(k);
        popup.show({ key: 'call', app: s.call.state === 'ringing' ? 'Incoming call' : 'On a call', title: s.call.name || s.call.number || 'Unknown number', text: s.call.name ? s.call.number : '', phone: s.call.state }, true);
      }
    } else if (j.t === 'changed') { if (j.what === 'status') refresh(); else window()?.webContents.send('extra', { sms: true }); }
    else if (j.t === 'scan') fetchScan(j.path).catch(e => popup.show({ key: 'scan', title: 'The scan didn’t arrive', text: e.message }));
    else if (j.t === 'pad') { pad(j); if (!['page', 'button'].includes(j.do)) return; }
    else if (j.t === 'voice') { Promise.resolve(desk.heard(j)).catch(() => {}); return; }
    else if (j.t === 'learn') desk.correct(j);
    else if (j.t === 'start') { history.add('A sticker'); desk.sticker(j); }
    else if (j.t === 'sign') sign(j).catch(e => popup.show({ key: 'sign', title: 'The signature didn’t arrive', text: e.message }));
    changed();
  });

  function pad(j) {
    if (['click', 'key', 'type'].includes(j.do)) desk.touched();
    if (j.do === 'fingers') { hands.fingers(String(j.f)); return; }
    if (j.do === 'page') { desk.page(j); return; }
    if (j.do === 'button') { desk.button(j); return; }
    if (j.do === 'dot') { if (j.on === false) dot(null); else if (j.on) dot(0, 0, true); else dot(Number(j.x) || 0, Number(j.y) || 0); return; }
    if (j.do === 'move') pc(`move ${j.dx} ${j.dy}`); else if (j.do === 'scroll') pc(`scroll ${j.dy * 3}`);
    else if (j.do === 'click') pc('click ' + (j.right ? 'right' : 'left')); else if (j.do === 'key') pc('key ' + String(j.key).replace(/\W/g, ''));
    else if (j.do === 'type') pc('type ' + [...String(j.text).slice(0, 4000)].flatMap(c => c.length === 2 ? [c.charCodeAt(0), c.charCodeAt(1)] : [c.charCodeAt(0)]).map(n => n.toString(16).padStart(4, '0')).join(''));
    else if (j.do === 'lock') pc('lock');
  }

  /** A red dot over everything, which others see in a shared screen. The mouse stays where it is. */
  const spot = { win: null, x: 0, y: 0, on: false };
  function dot(dx, dy, begin) {
    if (dx === null) { if (spot.on) { spot.on = false; spot.win?.hide(); } return; }
    if (begin) {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
      spot.on = true; spot.x = spot.y = 0.5; spot.shape = area.height / area.width;
      if (!spot.win || spot.win.isDestroyed()) {
        spot.win = new BrowserWindow({ ...area, frame: false, transparent: true, resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, webPreferences: { preload: path.join(folder, 'ui', 'popup-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
        spot.win.setAlwaysOnTop(true, 'screen-saver'); spot.win.setIgnoreMouseEvents(true);
        spot.win.loadFile(path.join(folder, 'ui', 'dot.html')); spot.win.on('closed', () => { spot.win = null; });
        spot.win.webContents.on('did-finish-load', () => spot.win?.webContents.send('cards', { x: spot.x, y: spot.y }));
      } else spot.win.setBounds(area);
      if (!process.env.SENDE_HIDE) spot.win.showInactive();
    } else { if (!spot.on) return; spot.x = Math.max(0, Math.min(1, spot.x + dx * 1.7)); spot.y = Math.max(0, Math.min(1, spot.y + dy * 1.7 / spot.shape)); }
    if (spot.win && !spot.win.isDestroyed()) spot.win.webContents.send('cards', { x: spot.x, y: spot.y });
  }

  /** Puts the signature where the cursor is. What was copied before comes back afterwards. */
  async function sign(j) {
    const b = Buffer.from(String(j.png || ''), 'base64');
    if (b.length < 100 || b.length > 4e6 || b.readUInt32BE(0) !== 0x89504e47) throw new Error('That isn’t a picture.');
    const picture = nativeImage.createFromBuffer(b);
    if (picture.isEmpty()) throw new Error('That isn’t a picture.');
    if (hands.front.high) throw new Error('The program in front runs as administrator, and Windows doesn’t let Sende paste there.');
    if (process.env.SENDE_HANDS) { fs.writeFileSync(path.join(data, 'signature.png'), b); hands.combo('ctrl+v'); return; } // a test leaves the clipboard alone
    const before = await clipboard.readText().catch(() => '');
    await clipboard.writeImage(picture);
    desk.touched(); hands.combo('ctrl+v'); history.add('Signature');
    setTimeout(async () => { if (before) { clip.last = before; await clipboard.writeText(before); } else await clipboard.clear(); }, 2500);
  }

  // ---------------------------------------------------------------- battery, signal, data

  async function refresh() {
    if (!link.open) return;
    const d = new Date(), day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    try { s.status = await link.ask('status', { day, month }, 10000); s.silent = 0; }
    catch { if (link.open && ++s.silent >= 2) { s.silent = 0; link.drop(); phone.lost(); } else if (link.open) setTimeout(refresh, 1000); return; }
    const { battery, charging } = s.status;
    if (charging || battery > 25) s.lowTold = 0;
    else for (const at of [10, 20]) if (battery <= at && !(s.lowTold && s.lowTold <= at)) { s.lowTold = at; popup.show({ key: 'battery', title: `Phone battery ${battery}%`, text: 'Your hotspot stops when it’s empty. Connect the charger.' }, true); break; }
    if (set.limitGB && s.status.month != null) {
      const part = s.status.month / (set.limitGB * 1e9), level = part >= 1 ? 100 : part >= 0.8 ? 80 : 0, mark = `${month}:${level}`;
      if (level && set.warned !== mark && !(level === 80 && set.warned === `${month}:100`)) { save({ warned: mark }); popup.show({ key: 'data', title: level === 100 ? 'Mobile data limit reached' : '80% of your mobile data is used', text: `${(s.status.month / 1e9).toFixed(1)} of ${set.limitGB} GB this month.` }, true); }
    }
    changed();
  }

  async function wifi() {
    const out = await run('netsh', ['wlan', 'show', 'interfaces']).catch(() => ''), get = k => out.match(new RegExp(`^\\s*${k}\\s*:\\s*(.+?)\\s*$`, 'mi'))?.[1] || '';
    const name = get('Profile') || get('SSID'), cost = name ? await run('netsh', ['wlan', 'show', 'profile', `name=${name}`]).catch(() => '') : '';
    s.wifi = name ? { name, band: get('Band'), rate: Number(get('Receive rate \\(Mbps\\)')) || 0, signal: get('Signal'), saver: /^\s*Cost\s*:\s*(Fixed|Variable)/mi.test(cost) } : null;
    // The phone's own hotspot. Only there Sende may look for the phone by itself after it restarted.
    if (name && name !== set.net && phone.now && !phone.now.cable && (await gateways()).some(g => phone.now?.kind === 'safe' ? phone.host === g : phone.now?.serial.startsWith(g + ':'))) save({ net: name });
    askPlace();
    changed();
  }
  /** A network Sende doesn't know yet: asked once, and until then it stays away. */
  function askPlace() {
    const n = network();
    if (s.once && s.once !== n) s.once = '';
    if (s.card && s.card !== n) { popup.drop('place'); s.card = ''; }
    if (!n || !set.used || trusted() || set.refused.includes(n) || s.card === n || phone.now) return;
    s.card = n;
    popup.show({ key: 'place', title: `Use Sende on “${n}”?`, text: 'Sende looks for your phone only on networks you trust.', choices: [['Trust', 'go', 'trustPlace', n], ['Only now', '', 'oncePlace', n], ['No', 'no', 'refusePlace', n]] }, true);
  }

  async function saver(on) { if (!s.wifi) throw new Error('This computer isn’t on Wi-Fi.'); await run('netsh', ['wlan', 'set', 'profileparameter', `name=${s.wifi.name}`, `cost=${on ? 'Fixed' : 'Unrestricted'}`]).catch(() => { throw new Error('Windows didn’t allow it. You can set “Metered connection” in Windows’ Wi-Fi settings.'); }); await wifi(); }

  // ---------------------------------------------------------------- scans, pictures, recordings

  const documents = path.join(place('documents'), 'Sende scans'), pictures = path.join(place('pictures'), 'Sende phone'), stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
  const SCANS = '/sdcard/Android/data/com.stavholt.sende/files/scans';

  async function fetchScan(from) {
    if (!from.includes('/com.stavholt.sende/files/scans/') || from.includes('..')) return;
    fs.mkdirSync(documents, { recursive: true });
    const to = await free(path.join(documents, safe(path.posix.basename(from))));
    await phone.adb(['-s', phone.now.serial, 'pull', from, to], 300000);
    const size = Number(await phone.shell(`stat -c %s '${from.replace(/'/g, '')}'`));
    if (fs.statSync(to).size !== size) throw new Error('It arrived incomplete.');
    await phone.shell(`rm -f '${from.replace(/'/g, '')}'`);
    popup.show({ key: 'scan', title: 'Scan saved', text: path.basename(to), file: to }, true);
  }
  /** Scans made while the laptop was away. */
  async function collectScans() { const l = await phone.shell(`ls ${SCANS} 2>/dev/null`).catch(() => ''); for (const n of l.split('\n').map(x => x.trim()).filter(x => x.endsWith('.pdf'))) await fetchScan(`${SCANS}/${n}`).catch(() => {}); }

  async function shot() {
    await need();
    fs.mkdirSync(pictures, { recursive: true });
    const to = await free(path.join(pictures, `Screenshot ${stamp()}.png`)), b = await phone.adb(['-s', phone.now.serial, 'exec-out', 'screencap', '-p'], 15000, { encoding: 'buffer' });
    if (b.length < 1000 || b[0] !== 0x89) throw new Error('The phone gave no picture.');
    fs.writeFileSync(to, b);
    popup.show({ key: 'shot', title: 'Screenshot saved', text: path.basename(to), file: to });
  }

  async function record(key, args, dir, name) {
    if (scrcpy.has(key)) return scrcpy.close(key);
    await need();
    fs.mkdirSync(dir, { recursive: true });
    const to = await free(path.join(dir, name));
    scrcpy.open(key, [...args, '--no-window', `--record=${to}`], { ended: why => { if (fs.existsSync(to) && fs.statSync(to).size > 1000) popup.show({ key, title: 'Recording saved', text: path.basename(to), file: to }, true); else if (why) { s.problem = why; } } });
  }

  // ---------------------------------------------------------------- windows

  const view = () => ['--stay-awake', '--video-bit-rate=16M', '--max-fps=60'];
  async function control() { if (scrcpy.has('control')) return scrcpy.close('control'); const p = await need(); s.problem = ''; scrcpy.open('control', [`--window-title=${p.model}`, ...view(), ...(set.screenOff ? ['--turn-screen-off'] : [])], { ended: w => { s.problem = w; } }); }

  /** An app in its own window, on a screen of its own, so the phone stays free. */
  async function openApp(pkg, name) {
    if (!/^[\w.]+$/.test(pkg)) throw new Error('Unknown app');
    const key = 'app:' + pkg;
    if (scrcpy.has(key)) return;
    const p = await need();
    if (p.sdk < 30) throw new Error('Apps in their own windows need Android 11 or newer.');
    s.problem = '';
    scrcpy.open(key, [`--window-title=${name || pkg}`, '--new-display=520x920/200', '--flex-display', '--no-vd-system-decorations', '--keep-active', `--start-app=${pkg}`, '--video-bit-rate=12M', '--no-audio'], { ended: w => { s.problem = w; } });
  }

  async function work(on) {
    if (on) await need();
    s.working = on; save({ working: on });
    const w = set.work;
    if (w.quiet) await link.ask('quiet', { on }).catch(() => {});
    if (w.saver) await saver(on).catch(() => {});
    if (on) for (const a of w.apps) { await openApp(a.pkg, a.name).catch(() => {}); await sleep(600); }
    else for (const a of w.apps) await scrcpy.close('app:' + a.pkg);
    if (w.screenOff) { if (clip.on) clip.screen(!on); else if (phone.now?.sdk >= 35) await phone.shell(`cmd display power-${on ? 'off' : 'on'} 0`).catch(() => {}); }
    changed();
  }

  // ---------------------------------------------------------------- the phone's microphone in other apps

  async function mic() {
    if (s.mic) { const m = s.mic; s.mic = null; m.socket?.destroy(); m.server.stop(); window()?.webContents.send('extra', { mic: 'stop' }); changed(); return; }
    if ((await need()).sdk < 30) throw new Error('This needs Android 11 or newer.');
    const server = await scrcpy.serve(['video=false', 'audio=true', 'control=false', 'audio_source=mic-voice-communication', 'audio_codec=raw', 'send_frame_meta=false', 'send_stream_meta=false']);
    const m = s.mic = { server };
    changed();
    try { m.socket = await scrcpy.dial(server.port); } catch (e) { server.stop(); s.mic = null; changed(); throw e; }
    window()?.webContents.send('extra', { mic: 'start' });
    m.socket.on('data', d => window()?.webContents.send('extra', { mic: new Uint8Array(d) }));
    m.socket.on('close', () => { if (s.mic === m) mic(); });
    m.socket.resume();
  }

  // ---------------------------------------------------------------- lock

  const hash = pin => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pin, salt, 32).toString('hex'); };
  const right = pin => { const [salt, h] = set.lock.split(':'); return crypto.timingSafeEqual(crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32), Buffer.from(h, 'hex')); };
  let wrong = 0;

  // ---------------------------------------------------------------- everything the window can ask for

  const note = key => { const n = s.notes.get(key); if (!n) throw new Error('That notification is gone.'); return n; };
  const actions = {
    look: () => { phone.eager = true; return phone.look(); },
    pause: async () => { await phone.pause(!phone.paused); changed(); },
    // A phone app that was put on again, or a phone that was given to another laptop.
    pairAgain: async () => { phone.setPin(''); phone.eager = true; await phone.look(); },
    trustPlace: n => { s.card = ''; popup.drop('place'); save({ places: [...new Set([...set.places, String(n)])], refused: set.refused.filter(x => x !== n) }); return phone.look(); },
    oncePlace: n => { s.card = ''; s.once = String(n); popup.drop('place'); return phone.look(); },
    refusePlace: n => { s.card = ''; popup.drop('place'); save({ refused: [...new Set([...set.refused, String(n)])].slice(-50) }); },
    forgetPlace: async n => { save({ places: set.places.filter(x => x !== n), refused: set.refused.filter(x => x !== n) }); if (n === network() && phone.now && !phone.now.cable) await phone.lost(); askPlace(); },
    history: () => [...history.list].reverse().slice(0, 400), clearHistory: () => history.clear(),
    check: () => look2(), tidyKey: async () => { await tidyKey(); await look2(); },
    unlockPhone: async () => { if (!set.lock) { s.locked = false; return; } if (!(await guard.ask('unlock'))) throw new Error('Not allowed on the phone.'); wrong = 0; s.locked = false; changed(); }, wireless: () => phone.wireless(), pair: (...a) => phone.pair(...a.map(x => String(x || '').trim())),
    install: async () => { if (!phone.setup) await need(); s.installing = true; changed(); try { await link.install(bundled); } finally { s.installing = false; changed(); } },
    control, openApp, closeApp: pkg => scrcpy.close('app:' + pkg), shot,
    record: () => record('record', [], pictures, `Recording ${stamp()}.mp4`), recordMic: () => record('recordMic', ['--no-video', '--audio-source=mic'], pictures, `Voice ${stamp()}.m4a`),
    sound: async () => { if (scrcpy.has('sound')) return scrcpy.close('sound'); await need(); scrcpy.open('sound', ['--no-video', '--no-window'], { ended: w => { s.problem = w; } }); },
    mic, camera: async () => { if (camera.cam) return camera.stop(); await need(); return camera.start(); },
    torch: () => camera.setTorch(!camera.torch), zoom: n => camera.zoomBy(Number(n) > 0 ? 2 : -2), lens: id => camera.change({ lens: String(id) }),
    mirror: () => { save({ mirror: !set.mirror }); camera.look(); }, turn: () => { save({ turn: ((set.turn || 0) + 90) % 360 }); camera.look(); },
    scan: async () => { await need(); await phone.shell('input keyevent 224; wm dismiss-keyguard').catch(() => {}); await link.ask('scan'); },
    find: async () => { s.ringing = !s.ringing; changed(); try { await need(); await link.ask('ring', { on: s.ringing }); if (s.ringing) setTimeout(() => { s.ringing = false; changed(); }, 60000); } catch (e) { s.ringing = false; changed(); throw e; } },
    work: () => work(!s.working), saver: () => saver(!s.wifi?.saver),
    // calls and messages
    answer: () => link.ask('answer'), hangup: () => link.ask('hangup'),
    silence: () => phone.shell('input keyevent KEYCODE_VOLUME_DOWN'),
    dial: number => { const n = String(number).replace(/[^\d+*#]/g, ''); if (!n) throw new Error('That isn’t a phone number.'); return link.ask('dial', { number: n }); },
    threads: async () => (await link.ask('threads')).list.map(t => ({ ...t, text: hide(t.text, codeIn(t.text)) })),
    thread: async id => (await link.ask('thread', { thread: Number(id) })).list.map(m => { const c = m.mine ? '' : codeIn(m.text); return { ...m, text: hide(m.text, c), hasCode: !!c }; }),
    smsCode: async (thread, id) => { const m = (await link.ask('thread', { thread: Number(thread) })).list.find(x => x.id === Number(id)); return copyCode(codeIn(m?.text)); },
    sendSms: (number, text) => { if (!String(text).trim()) throw new Error('Type a message first.'); return link.ask('send', { number: String(number), text: String(text).slice(0, 2000) }); },
    contacts: async () => (await link.ask('contacts', {}, 30000)).list, calls: async () => (await link.ask('calls')).list,
    // notifications
    reply: (key, text) => { note(key); if (!String(text).trim()) throw new Error('Type a reply first.'); return link.ask('reply', { key, text: String(text) }); },
    press: (key, n) => { note(key); return link.ask('press', { key, n: Number(n) }); },
    dismiss: key => { note(key); s.notes.delete(key); changed(); return link.ask('dismiss', { key }); },
    dismissAll: () => { for (const k of s.notes.keys()) link.ask('dismiss', { key: k }).catch(() => {}); s.notes.clear(); changed(); },
    openNote: key => { const n = note(key); return openApp(n.pkg, n.app); },
    copyCode: key => copyCode(note(key).code), mute: pkg => save({ muted: set.muted.includes(pkg) ? set.muted.filter(x => x !== pkg) : [...set.muted, pkg] }),
    openFile: async key => { const c = popup.cards.get(key); if (c?.file) { const e = await shell.openPath(c.file); if (e) throw new Error(e); } }, showFile: key => { const c = popup.cards.get(key); if (c?.file) shell.showItemInFolder(c.file); },
    // apps and files
    apps: async () => (await link.ask('apps', {}, 30000)).list, favourite: pkg => save({ favourites: set.favourites.includes(pkg) ? set.favourites.filter(x => x !== pkg) : [...set.favourites, pkg] }),
    files: async dir => { await need(); return files.list(dir); },
    openPhoneFile: async p => { await need(); if (/\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jse|wsf|hta|lnk|reg|jar|appx|msix|pif|cpl)$/i.test(p)) throw new Error('Programs aren’t opened from here. Copy it to this computer first.'); const [f] = await files.take([p], path.join(app.getPath('temp'), 'Sende phone files')); if (!f) return; const e = await shell.openPath(f); if (e) throw new Error(e); },
    takeFiles: async paths => { await need(); const r = await dialog.showOpenDialog(window(), { title: 'Copy to', properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('downloads') }); if (r.canceled) return 0; return (await files.take(paths, r.filePaths[0])).length; },
    putFiles: async (dir, given) => { await need(); let list = (given || []).filter(p => typeof p === 'string' && path.isAbsolute(p)); if (!list.length) { const r = await dialog.showOpenDialog(window(), { title: 'Copy to the phone', properties: ['openFile', 'multiSelections'] }); if (r.canceled) return 0; list = r.filePaths; } return files.put(list, dir); },
    // The phone as a microphone
    cable: async () => ({ installed: cable.installed(), ready: !cable.installed() && !!(await cable.find()) }), cableSetup: () => cable.setup(), cablePage: () => shell.openExternal(PAGE),
    cancelFiles: () => files.cancel(),
    deleteFiles: async paths => { await need(); await files.remove(paths); },
    backupAll: async () => { await need(); return files.backup(true); }, backupTo: async () => { const r = await dialog.showOpenDialog(window(), { title: 'Copy photos to', properties: ['openDirectory', 'createDirectory'], defaultPath: set.backupTo }); if (!r.canceled) save({ backupTo: r.filePaths[0] }); }, openBackup: () => { fs.mkdirSync(set.backupTo, { recursive: true }); return shell.openPath(set.backupTo); },
    // settings
    toggle: async what => {
      if (!['cleanText', 'popups', 'clip', 'screenOff', 'backup', 'keys', 'leave', 'alarm', 'privatePopups', 'stay', 'login'].includes(what)) return;
      save({ [what]: !set[what], ...(what === 'backup' && !set.backup ? { mark: Math.floor(Date.now() / 1000) } : {}) });
      if (what === 'clip') { if (set.clip && phone.now) await clip.start(); else clip.stop(); }
      if (what === 'keys') shortcuts();
      if (what === 'privatePopups') popup.win?.setContentProtection(!!set.privatePopups);
      if (what === 'login') startsWithWindows();
      if (what === 'backup') files.backup().catch(() => {});
    },
    limit: gb => { save({ limitGB: Math.max(0, Math.min(10000, Number(gb) || 0)), warned: '' }); refresh(); },
    workSet: more => save({ work: { ...set.work, ...more } }),
    setLock: pin => { if (pin && !/^\d{4,8}$/.test(pin)) throw new Error('Use 4 to 8 digits.'); save({ lock: pin ? hash(pin) : '' }); },
    lockNow: () => { if (set.lock) { s.locked = true; for (const k of [...popup.cards.keys()]) if (k !== 'call') popup.cards.delete(k); popup.draw(); changed(); } },
    unlock: async pin => { if (wrong >= 5) await sleep(Math.min(30000, 1000 * 2 ** (wrong - 5))); if (!set.lock || right(pin)) { wrong = 0; s.locked = false; changed(); return; } wrong++; throw new Error('That PIN isn’t right.'); },
  };
  // Login codes don't stay in the clipboard, and don't travel back to the phone.
  async function copyCode(code) {
    if (!code) throw new Error('No code found.');
    ownCopy = code; clip.last = code;
    await clipboard.writeText(code);
    setTimeout(async () => { if (await clipboard.readText().catch(() => '') === code) clipboard.clear(); }, 60000);
  }

  async function act(what, ...a) {
    if (!Object.hasOwn(actions, what)) throw new Error('Not available');
    // A call must stay reachable, everything else waits for the PIN.
    if (s.locked && !['unlock', 'unlockPhone', 'answer', 'hangup', 'silence'].includes(what)) throw new Error('Unlock Sende first.');
    const group = groupOf(what);
    // Ending something never needs a finger.
    const ends = { control: () => scrcpy.has('control'), record: () => scrcpy.has('record'), recordMic: () => scrcpy.has('recordMic'), sound: () => scrcpy.has('sound'), mic: () => !!s.mic, camera: () => !!camera.cam, work: () => s.working || !set.work.apps.length };
    if (group && !ends[what]?.()) { if (group !== 'messages' || !link.open) await need(); await guard.allow(group); }
    if (group === 'messages') { history.add('Messages and calls'); }
    try { return await actions[what](...a); }
    catch (e) {
      // The phone forgot it in the meantime, so it's asked once more.
      if (e.message !== 'approve') throw e;
      guard.given.delete(e.group || group); await guard.allow(e.group || group);
      return actions[what](...a);
    }
  }

  function shortcuts() {
    for (const [k] of Object.values(KEYS)) globalShortcut.unregister(k);
    if (!set.keys) return;
    const go = { whatsapp: () => { const n = [...s.notes.values()].find(x => WHATSAPP.includes(x.pkg))?.pkg; return act('openApp', n || WHATSAPP[0], 'WhatsApp'); } };
    for (const [what, [k]] of Object.entries(KEYS)) globalShortcut.register(k, () => (go[what] ? go[what]() : act(what)).catch(e => popup.show({ key: 'problem', title: KEYS[what][1], text: e.message === 'setup' ? 'The phone isn’t connected.' : e.message })));
  }

  const desk = new Desk({
    hands, voice, link, set, save, act, direct: (what, ...a) => { if (s.locked && !['shot', 'find', 'camera', 'work'].includes(what)) throw new Error('Unlock Sende first.'); return actions[what](...a); },
    words: () => set.words, setWords: words => save({ words }), phrases, programs,
    launch: p => { if (process.env.SENDE_HANDS) return pc('launch ' + p.name); run('explorer.exe', ['shell:AppsFolder\\' + p.id]).catch(() => {}); }, // explorer always answers with an error code
    browse: u => { if (process.env.SENDE_HANDS) return pc('browse ' + u); if (/^https:\/\//i.test(u)) shell.openExternal(u); },
    is: what => what === 'work' ? s.working : !!camera.cam,
    backup: async () => { await need(); return files.backup(false, true); },
    dot, card: (c, stay) => popup.show(c, stay), drop: k => popup.drop(k),
  });
  /** Meetings are only looked for when a rule needs it. */
  const needsWatch = () => { if (set.rules.some(r => r.on && r.when.startsWith('meeting'))) hands.watch(); };
  Object.assign(actions, {
    voiceGet: () => { voice.get(); }, voiceCancel: () => voice.cancel(),
    addWord: w => { const t = String(w).trim().slice(0, 80); if (!plain(t)) throw new Error('Type a word first.'); if (!set.words.some(x => x.write === t)) save({ words: [...set.words, { write: t, heard: [] }].slice(-500) }); },
    dropWord: w => save({ words: set.words.filter(x => x.write !== w) }),
    phraseList: () => phrases(),
    setPhrase: (name, text, old) => { name = String(name).trim().slice(0, 60); text = String(text).slice(0, 5000); if (!plain(name) || !text.trim()) throw new Error('It needs a name and a text.'); const l = phrases().filter(p => p.name !== old); if (l.some(p => plain(p.name) === plain(name))) throw new Error('There is a phrase with this name already.'); setPhrases([...l, { name, text }]); },
    dropPhrase: name => setPhrases(phrases().filter(p => p.name !== name)),
    unremind: id => desk.unremind(String(id)),
    setRules: list => { const l = cleanRules(list); if (l.length !== list.length) throw new Error('Something is missing in this rule.'); save({ rules: l }); needsWatch(); },
    setButtons: (row, list) => { if (!SETS[row]) throw new Error('Not known'); const b = { ...set.buttons }; if (!list) delete b[row]; else b[row] = list.slice(0, 4).map(x => { const k = shortcut(x.keys); if (!String(x.label).trim() || !k) throw new Error(`“${x.keys}” isn’t a shortcut Sende can press. Write it like Ctrl + Shift + M.`); return { label: String(x.label).trim().slice(0, 14), keys: k }; }); save({ buttons: b }); desk.shown = ''; desk.fits(hands.front); },
  });
  link.on('hello', () => { desk.hello(); if (!phone.now) history.begin('Connected', `${network() || 'Wi-Fi'}, encrypted, without screen and files`); });
  link.on('closed', () => { desk.left(); guard.left(); s.status = null; s.call = null; s.leftAt = Date.now(); popup.drop('call'); if (!phone.now) history.end('Connected'); });
  powerMonitor.on('on-ac', () => desk.rules.happened('charger')); powerMonitor.on('on-battery', () => desk.rules.happened('battery'));
  needsWatch();

  // ---------------------------------------------------------------- coming and going

  /** What's going on now, for the history here and on the phone. */
  function track() {
    const on = [...scrcpy.running.keys()].map(k => k.startsWith('app:') ? 'Phone apps' : { control: 'Phone screen', record: 'Screen recording', recordMic: 'Voice recording', sound: 'Phone sound' }[k] || k);
    if (camera.cam) on.push('Webcam'); if (s.mic) on.push('Microphone'); if (files.busy) on.push('Files');
    const { began } = history.now([...new Set(on)]);
    if (link.open) for (const what of began) link.ask('used', { what }).catch(() => {});
  }

  /** Everything the Security page looks up. */
  async function look2() { s.checks = await checks(); changed(); }

  /** Sende starts with Windows, without its window. Only the installed one. */
  function startsWithWindows() { if (app.isPackaged && !process.env.SENDE_DATA) app.setLoginItemSettings({ openAtLogin: !!set.login, name: 'Sende', args: ['--hidden'] }); }

  phone.left.push(() => history.end('Connected'));
  phone.arrived.push(() => { const p = phone.now; history.begin('Connected', p.cable ? 'cable' : `${network() || 'Wi-Fi'}, encrypted`); });
  phone.left.push(() => { clip.stop(); camera.stop(); if (s.mic) mic(); s.ringing = false; if (!link.open) s.leftAt = Date.now(); });
  phone.arrived.push(() => { s.leftAt = 0; s.silent = 0; link.checked = null; link.allowed = null; link.tries = 0; });
  // After sleeping, old connections only look alive.
  powerMonitor.on('lock-screen', () => guard.forget());
  new Alarm({ power: powerMonitor, on: () => set.alarm && link.open, ring: on => { if (on) history.add('The charger was pulled out while locked'); return link.ask('ring', { on }); } });
  powerMonitor.on('resume', () => { if (!set.used) return; link.drop(); phone.lost(); setTimeout(() => wifi().catch(() => {}), 3000); });
  const timers = [
    setInterval(() => { if (set.used) phone.look().catch(() => {}); }, 4000),
    setInterval(refresh, 30000), setInterval(() => wifi().catch(() => {}), 20000), setInterval(track, 1000), setInterval(() => desk.tick(), 3000), setInterval(() => look2().catch(() => {}), 1800000),
    setInterval(() => {
      if (set.clip && link.open && !clip.on && phone.now) clip.start().catch(() => {});
      // The laptop locks when the phone has been gone for a minute and nobody touches the keyboard.
      if (set.leave && s.leftAt && !link.open && !phone.now && Date.now() - s.leftAt > 60000 && powerMonitor.getSystemIdleTime() > 60) { s.leftAt = 0; pc('lock'); }
      if (set.lock && !s.locked && powerMonitor.getSystemIdleTime() > set.lockAfter * 60) actions.lockNow();
    }, 10000),
  ];
  wifi().then(() => { if (set.used) phone.look().catch(() => {}); }, () => {}); shortcuts(); startsWithWindows(); look2().catch(() => {}); save({});
  camera.register().catch(() => {});
  if (set.used) phone.look().catch(() => {});

  return {
    act,
    /** Closing the window keeps Sende going, by the clock. */
    stays: () => !!set.stay,
    /** Said once, the first time the window is closed. */
    away: () => { if (set.told) return; save({ told: true }); popup.show({ key: 'away', title: 'Sende keeps running', text: 'You find it by the clock. Quit it there.' }); },
    tray: () => ({ connected: !!phone.now, name: phone.now?.model || '', paused: phone.paused, canLock: !!set.lock && !s.locked }),
    /** Adds the phone's pages to the ordinary Sende window. */
    ui: w => w.webContents.on('did-finish-load', () => { w.webContents.executeJavaScript(`document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(fs.readFileSync(path.join(folder, 'ui', 'companion.css'), 'utf8'))} }));\n` + fs.readFileSync(path.join(folder, 'ui', 'companion.js'), 'utf8') + '\n;0').catch(e => console.error('companion ui', e)); }),
    state: () => ({
      phone: phone.now ? { model: phone.now.model, cable: phone.now.cable, sdk: phone.now.sdk } : null, waiting: phone.waiting, used: set.used, kind: phone.now?.kind || '', setup: !!phone.setup, trouble: phone.trouble, paused: phone.paused, asking: guard.waiting,
      voice: { ...voice.state(), clean: set.cleanText, words: s.locked ? [] : set.words.map(w => ({ write: w.write, heard: (w.heard || []).length })), reminders: s.locked ? [] : set.reminders },
      auto: { rules: set.rules, when: WHEN, then: THEN, buttons: Object.entries(SETS).map(([id, x]) => ({ id, name: x.name, own: !!set.buttons[id], list: set.buttons[id] || x.list })) },
      safety: { pinned: !!set.pin, checkedAt: phone.checkedAt || 0, places: set.places, refused: set.refused, here: network(), trusted: trusted(), asks: guard.asks, given: [...guard.given], needsApp: !knows(link.version) && !!link.installed, checks: s.checks }, problem: s.problem,
      linked: link.open, installed: link.installed, installing: s.installing, outdated: !!((link.open || phone.setup) && link.installed && bundled && older(link.version || link.about?.version, bundled)),
      status: s.status, wifi: s.wifi, call: s.call, locked: s.locked, hasLock: !!set.lock, notes: s.locked ? [] : [...s.notes.values()].reverse().map(clean), waitingNotes: s.notes.size,
      running: [...scrcpy.running.keys()], clipOn: clip.on, mic: !!s.mic, ringing: s.ringing, working: s.working,
      cam: { on: !!camera.cam, starting: camera.starting, live: camera.live, watching: camera.watching, fps: camera.fps, height: camera.cam?.height || 0, lens: camera.cam?.lens.id || '', lenses: camera.list.map(c => ({ id: c.id, facing: c.facing })), torch: camera.torch, zoom: camera.zoom, problem: camera.problem },
      busy: files.busy, step: files.step, set: { alarm: set.alarm, privatePopups: set.privatePopups, stay: set.stay, login: set.login, popups: set.popups, muted: set.muted, clip: set.clip, screenOff: set.screenOff, favourites: set.favourites, limitGB: set.limitGB, backup: set.backup, backupTo: set.backupTo, backedUp: set.backedUp || 0, keys: set.keys, leave: set.leave, mirror: set.mirror, turn: set.turn, work: set.work }, keys: KEYS,
    }),
    /** A recording that's cut off can't be played, so it's finished first. True when the program has to wait. */
    finishing: then => {
      if (s.finishing) return s.finishing === 'busy'; // asked again while waiting
      const r = ['record', 'recordMic'].filter(k => scrcpy.has(k));
      if (!r.length) return false;
      s.finishing = 'busy';
      const go = () => { if (s.finishing === 'busy') { s.finishing = 'done'; then(); } };
      Promise.race([Promise.all(r.map(k => scrcpy.close(k))), sleep(8000)]).then(go, go);
      return true;
    },
    stop: () => { s.stopped = true; desk.stop(); spot.win?.destroy(); history.now([]); history.end('Connected'); history.flush(); if (clip.on && s.working && set.work.screenOff) clip.screen(true); files.cancel(); timers.forEach(clearInterval); clearInterval(sweep); files.stop(); globalShortcut.unregisterAll(); link.stop(); clip.stop(); scrcpy.closeAll(); camera.stop(); s.mic?.server.stop();  popup.win?.destroy(); phone.stop(); },
  };
}

module.exports = { start };
