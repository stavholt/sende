'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, Tray, nativeImage, nativeTheme, powerSaveBlocker, safeStorage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const QRCode = require('qrcode');
const { Hub } = require('./engine/hub');
const { getAddresses, getGateways } = require('./engine/netinfo');
const CONFIG = require('./config.json');

// What works together with the phone: control, webcam, calls, messages, voice. Without that folder only file sharing is left.
const TOOLS = [process.env.SENDE_TOOLS || '', path.join(process.resourcesPath || '', 'companion'), path.join(__dirname, '..', 'companion')].find(p => fs.existsSync(path.join(p, 'companion.js')));
let companion = null;

// For testing: SENDE_DATA keeps test settings apart, SENDE_FIND asks one more address for phones.
if (process.env.SENDE_DATA) app.setPath('userData', process.env.SENDE_DATA);

let win = null, hub = null, addresses = [], ways = [], blocker = null, dirty = true;
const isPath = p => typeof p === 'string' && path.isAbsolute(p);

/** The page phones open. Its font is built in, because the phone may have no internet. */
function page() {
  const font = fs.readFileSync(path.join(__dirname, 'ui', 'manrope.woff2')).toString('base64');
  const face = `@font-face{font-family:Manrope;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:200 800}`;
  return Buffer.from(fs.readFileSync(path.join(__dirname, 'page', 'guest.html'), 'utf8').replace('/*FONT*/', () => face));
}

const pictures = new Map();
async function thumb(p) {
  if (pictures.has(p)) return pictures.get(p);
  let b = null;
  try { const i = await nativeImage.createThumbnailFromPath(p, { width: 256, height: 256 }); if (!i.isEmpty()) b = i.toJPEG(82); } catch { /* Windows has no preview for it */ }
  if (pictures.size > 300) pictures.delete(pictures.keys().next().value);
  pictures.set(p, b);
  return b;
}

// Remembered phones' keys are encrypted for this Windows user.
const lock = s => safeStorage.isEncryptionAvailable() ? 'v1:' + safeStorage.encryptString(s).toString('base64') : 'v0:' + s;
const unlock = s => s.startsWith('v1:') ? safeStorage.decryptString(Buffer.from(s.slice(3), 'base64')) : s.slice(3);

function state() {
  const s = hub.state();
  return { ...s, addresses: addresses.map(a => a.address), version: app.getVersion(), companion: companion ? companion.state() : null };
}
function push() { dirty = false; if (win && !win.isDestroyed()) win.webContents.send('state', state()); }

// It stays by the clock when its window is closed.
let tray = null, quitting = false, trayText = '';
function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function drawTray() {
  if (!companion) return;
  const t = companion.tray(), now = JSON.stringify(t);
  if (now === trayText) return;
  trayText = now;
  if (!tray) { tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png')).resize({ width: 16, height: 16, quality: 'best' })); tray.on('click', showWindow); }
  tray.setToolTip(t.paused ? 'Sende: paused' : t.connected ? `Sende: ${t.name} is connected`.slice(0, 120) : 'Sende: phone not connected');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Sende', click: showWindow },
    { label: 'Pause the connection', type: 'checkbox', checked: t.paused, click: () => companion.act('pause').catch(() => {}) },
    ...(t.canLock ? [{ label: 'Lock now', click: () => companion.act('lockNow').catch(() => {}) }] : []),
    { type: 'separator' }, { label: 'Quit Sende', click: () => app.quit() },
  ]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 780, minWidth: 420, minHeight: 560, title: 'Sende', show: false, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#031c1c' : '#eefaf6', icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => { if (!(companion && process.argv.includes('--hidden'))) win.show(); });
  if (companion) win.on('close', e => { if (quitting || !companion.stays()) return; e.preventDefault(); win.hide(); companion.away(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  companion?.ui(win);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // The second window, for pop-ups, mustn't keep Sende running.
  win.on('closed', () => { win = null; if (companion) app.quit(); });
}

const actions = {
  state: () => state(),
  connect: (id, pin, remember) => hub.connect(String(id), pin ? String(pin) : undefined, !!remember),
  disconnect: id => hub.disconnect(id),
  forgetPhone: id => hub.forgetPhone(id),
  answer: (id, yes) => hub.answer(String(id), !!yes),
  settle: id => { hub.settled.add(String(id)); dirty = true; },
  sendNearby: async (sid, what, text) => {
    if (text) return hub.sendNearby(sid, null, String(text).slice(0, 60000));
    const r = await dialog.showOpenDialog(win, { title: what === 'folder' ? 'Send a folder' : 'Send files', properties: [what === 'folder' ? 'openDirectory' : 'openFile', 'multiSelections'] });
    return r.canceled ? 0 : hub.sendNearby(sid, r.filePaths);
  },
  pair: sid => hub.pair(sid),
  pairAnswer: yes => hub.pairAnswer(!!yes),
  pairIn: (id, yes) => { hub.pairing.answer(id, !!yes); dirty = true; },
  unpair: id => hub.unpair(id),
  visibility: v => hub.setVisibility(v),
  rename: n => hub.rename(n),
  senderPin: p => hub.setPin(String(p || '')),
  autoAccept: on => { hub.settings.autoAccept = !!on; hub.save(); dirty = true; },
  givePin: p => hub.givePin(String(p)),
  noPin: () => hub.noPin(),
  room: async code => { const l = await import('./engine/link.mjs'); const c = code ? l.readCode(code) : l.newCode(); if (!c) throw new Error('A code has 5 letters. I, L and O are never used.'); return hub.openRoom(c, !code); },
  roomAgree: yes => { hub.room?.agree(!!yes); if (!yes) hub.closeRoom(); },
  closeRoom: () => hub.closeRoom(),
  roomQr: () => hub.room && QRCode.toString(`${hub.rooms}/#${hub.room.code}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }),
  companion: (what, ...a) => { if (!companion) throw new Error('Not available'); return companion.act(what, ...a); },
  pickFiles: async to => { const r = await dialog.showOpenDialog(win, { title: 'Send files', properties: ['openFile', 'multiSelections'] }); return r.canceled ? 0 : hub.send(r.filePaths, to); },
  pickFolder: async to => { const r = await dialog.showOpenDialog(win, { title: 'Send a folder', properties: ['openDirectory', 'multiSelections'] }); return r.canceled ? 0 : hub.send(r.filePaths, to); },
  sendPaths: (paths, to) => hub.send((Array.isArray(paths) ? paths : []).filter(isPath), to),
  sendText: (text, to) => hub.sendText(String(text).slice(0, 60000), to),
  withdraw: id => { hub.host.outbox = hub.host.outbox.filter(f => f.id !== id); dirty = true; },
  save: (phone, id) => hub.links.get(phone)?.save(id),
  cancel: id => hub.cancel(id),
  retry: id => hub.retry(id),
  copy: text => clipboard.writeText(String(text)),
  openLink: url => { if (/^https?:\/\//i.test(url)) return shell.openExternal(url); },
  dropNote: id => { hub.notes = hub.notes.filter(n => n.id !== id); dirty = true; },
  // Only files Sende itself saved or sent can be opened from here.
  open: async p => { if (!known(p)) return; if (!fs.existsSync(p)) throw new Error('This file was moved or deleted.'); if (risky(p)) return shell.showItemInFolder(p); const e = await shell.openPath(p); if (e) throw new Error(e); },
  show: p => { if (known(p)) shell.showItemInFolder(p); },
  openDest: () => { fs.mkdirSync(hub.settings.dest, { recursive: true }); return shell.openPath(hub.settings.dest); },
  chooseDest: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Save received files to', defaultPath: hub.settings.dest, properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0]) { hub.settings.dest = r.filePaths[0]; hub.save(); dirty = true; }
  },
  autoSave: on => { hub.settings.autoSave = !!on; hub.save(); dirty = true; },
  forget: id => hub.forget(id),
  thumb: async p => { if (!known(p)) return null; const b = await thumb(p); return b && 'data:image/jpeg;base64,' + b.toString('base64'); },
  qr: address => { const url = `http://${addresses.some(a => a.address === address) ? address : addresses[0]?.address}:${hub.host.port}`; return QRCode.toString(hub.codeUrl(url.split('/')[2].split(':')[0]), { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }).then(svg => ({ svg, url, code: hub.codeUrl(url.split('/')[2].split(':')[0]) })); },
  licences: () => fs.readFileSync(path.join(__dirname, 'ui', 'licences.txt'), 'utf8'),
};
const known = p => isPath(p) && (hub.history.some(h => h.path === p) || hub.all().some(t => t.path === p));
/** Programs from another device are shown in their folder, never started by one click. */
const risky = p => /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jse|wsf|hta|lnk|reg|jar|appx|msix|pif|cpl)$/i.test(p);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (!win) return; if (win.isMinimized()) win.restore(); if (companion) win.show(); win.focus(); });
  app.whenReady().then(async () => {
    app.setAppUserModelId('com.stavholt.sende');
    Menu.setApplicationMenu(null);
    hub = new Hub({
      data: app.getPath('userData'), downloads: app.getPath('downloads'), name: os.hostname(), page: page(), thumb, lock, unlock,
      finder: { extra: () => [...ways, ...(process.env.SENDE_FIND ? [process.env.SENDE_FIND] : [])] }, radio: { extra: () => [...ways, ...(process.env.SENDE_FIND ? [process.env.SENDE_FIND] : [])] },
      rooms: process.env.SENDE_ROOMS || CONFIG.rooms,
    });
    hub.on('change', () => { dirty = true; });
    hub.on('met', id => { dirty = true; if (win && !win.isDestroyed()) win.webContents.send('met', id); });
    hub.on('ask', ({ from }) => { dirty = true; if (!win || win.isFocused()) return; win.flashFrame(true); if (Notification.isSupported()) { const n = new Notification({ title: 'Sende', body: `${from} wants to send you something` }); n.on('click', () => { win?.show(); win?.focus(); }); n.show(); } });
    hub.on('text', ({ from }) => { if (win && !win.isFocused() && Notification.isSupported()) new Notification({ title: 'Sende', body: `Text from ${from}` }).show(); });
    ipcMain.handle('act', async (e, name, ...args) => {
      if (!win || e.sender !== win.webContents || !Object.hasOwn(actions, name)) return { error: 'Not available' };
      try { return { value: await actions[name](...args) }; } catch (err) { return { error: err.message }; }
    });
    if (TOOLS) companion = require(path.join(TOOLS, 'companion.js')).start({ folder: TOOLS, data: app.getPath('userData'), changed: () => { dirty = true; }, window: () => win });
    // Some hotspots don't pass on calls to everyone, so the phone behind the hotspot is also called directly.
    [addresses, ways] = await Promise.all([getAddresses(), getGateways()]);
    await hub.start();
    createWindow();
    if (companion) { drawTray(); setInterval(drawTray, 1000); }
    // Live progress, and no sleeping in the middle of a transfer.
    let was = false;
    setInterval(() => {
      const busy = hub.all().some(t => t.state === 'active' || t.state === 'waiting');
      if (busy || was || dirty) push();
      was = busy;
      if (busy && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
      if (!busy && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    }, 350);
    setInterval(async () => { const n = await getAddresses(); if (JSON.stringify(n) !== JSON.stringify(addresses)) { addresses = n; dirty = true; ways = await getGateways(); } }, 3000);
    setInterval(() => { dirty = true; }, 1000); // questions, minutes left and devices that went away
  });
  app.on('window-all-closed', () => app.quit());
  if (TOOLS) {
    // An unexpected error is written down and shown once. Sende keeps running.
    let told = 0;
    const wrong = e => {
      const text = `${new Date().toISOString()} ${app.getVersion()} ${e?.stack || e}\n`;
      try { const f = path.join(app.getPath('userData'), 'errors.log'); if (fs.existsSync(f) && fs.statSync(f).size > 1e6) fs.renameSync(f, f + '.old'); fs.appendFileSync(f, text); } catch { /* nothing more to do */ }
      console.error(text);
      if (Date.now() - told > 600000 && win && !win.isDestroyed()) { told = Date.now(); win.webContents.send('extra', { wrong: String(e?.message || e).slice(0, 200) }); }
    };
    process.on('uncaughtException', wrong); process.on('unhandledRejection', wrong);
    ipcMain.on('wrong', (_e, text) => wrong(String(text).slice(0, 2000)));
  }
  app.on('before-quit', e => {
    quitting = true;
    if (companion?.finishing?.(() => app.quit())) { e.preventDefault(); return; }
    companion?.stop(); hub?.stop();
  });
}
