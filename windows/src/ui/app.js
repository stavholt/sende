'use strict';
const $ = s => document.querySelector(s);
const page = $('#page'), dialog = $('#dialog'), toast = $('#toast');
const act = (...a) => window.sende.act(...a).catch(e => { say(e.message.replace(/^Error invoking.*?: (Error: )?/, '')); return undefined; });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (k, w = 19) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="${w}" height="${w}">${icons[k][2].map(([t, a]) => `<${t} ${Object.entries(a).map(([n, v]) => `${n}="${v}"`).join(' ')}/>`).join('')}</svg>`;
const TICK = '<svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
const on = (a, html, c = '', label = '') => `<button class="${c}" data-act="${esc(a)}"${label ? ` aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${html}</button>`;
const btn = (a, t, k = '', c = '') => on(a, (k ? icon(k, 18) : '') + esc(t), 'btn ' + c);
const size = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1000 ? (n / 1e3).toFixed(1) + ' KB' : Math.round(n) + ' B';
const files = n => n === 1 ? '1 file' : n + ' files';
const when = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/** Relay, the Stavholt symbol, with the app's name. Exact outlines: don't redraw or recolour it. */
const logo = () => '<div class="logo"><svg width="37" height="37" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true"><path d="M27.7 52.25L7 35.57Q2.5 33 6.8 29L14 22.9Q17.5 20 22 22L39.3 29.6L41.8 10.2Q42.4 6 46.2 4.9L56 2Q61.3 .3 61.3 6.1V35.6Z"/><path d="M27.7 52.25L7 35.57Q2.5 33 6.8 29L14 22.9Q17.5 20 22 22L39.3 29.6L41.8 10.2Q42.4 6 46.2 4.9L56 2Q61.3 .3 61.3 6.1V35.6Z" transform="rotate(120 50 50)"/><path d="M27.7 52.25L7 35.57Q2.5 33 6.8 29L14 22.9Q17.5 20 22 22L39.3 29.6L41.8 10.2Q42.4 6 46.2 4.9L56 2Q61.3 .3 61.3 6.1V35.6Z" transform="rotate(240 50 50)"/></svg><b>Sende</b></div>';
const PAGES = [['Transfers', 'ArrowLeftRight'], ['History', 'History'], ['Settings', 'Settings2']];

/** companion/ui/companion.js adds pages and more here. */
const views = { Transfers: () => chips() + transfers(), History: () => history(), Settings: () => settings() }, more = {};
let asked = '', S = null, view = 'Transfers', target = '', tab = 'All', query = '', toastTimer, justUntil = 0;
const speeds = new Map(), pics = new Map(), shownDone = new Set();
const dark = matchMedia('(prefers-color-scheme: dark)');
const paint = () => document.documentElement.classList.toggle('dark', dark.matches);
dark.onchange = paint; paint();

function say(t) { clearTimeout(toastTimer); toast.textContent = t; toast.classList.add('show'); toastTimer = setTimeout(() => toast.classList.remove('show'), 3200); }

// ---------------------------------------------------------------- pieces

const kind = n => { const e = n.split('.').pop().toLowerCase(); return /^(jpe?g|png|gif|webp|heic|heif|bmp|avif)$/.test(e) ? 'Image' : /^(mp4|mov|m4v|mkv|webm|avi)$/.test(e) ? 'Film' : /^(mp3|m4a|wav|flac|aac|ogg)$/.test(e) ? 'Music' : /^(zip|rar|7z|tar|gz)$/.test(e) ? 'FolderArchive' : 'FileText'; };
/** A small picture for photos and videos, or the file type's icon. */
function thumb(name, path) {
  const k = kind(name);
  if (path && (k === 'Image' || k === 'Film')) {
    if (!pics.has(path)) { pics.set(path, null); act('thumb', path).then(u => { if (u) { pics.set(path, u); document.querySelectorAll('[data-pic]').forEach(e => { if (e.dataset.pic === path) e.outerHTML = thumb(name, path); }); } }); }
    if (pics.get(path)) return `<img alt="" class="thumb pic" src="${pics.get(path)}">`;
    return `<span class="thumb glyph" data-pic="${esc(path)}">${icon(k, 23)}</span>`;
  }
  return `<span class="thumb glyph">${icon(k, 23)}</span>`;
}
const direction = (out, peer) => `<span class="dir ${out ? 'up' : ''}">${icon(out ? 'ArrowUpRight' : 'ArrowDownLeft', 15)}</span><span class="ellipsis">${out ? 'To' : 'From'} ${esc(peer)}</span>`;
const section = (t, action = '', count = '') => `<div class="section"><div class="row"><h2>${esc(t)}</h2>${count ? `<span class="count">${count}</span>` : ''}</div>${action}</div>`;
const spark = '<path d="M11 0 Q11 10 22 11 Q11 12 11 22 Q10 12 0 11 Q10 10 11 0" fill="currentColor"/>';
const FOLDER = '<svg width="83" height="75" viewBox="0 0 90 78"><path d="M4 61V13q0-9 9-9h18q6 0 9 5l4 5h30q9 0 9 9v38z" fill="#1f8a6f"/><rect x="10" y="21" width="70" height="40" rx="5" fill="#fff"/><path d="M3 34q-1-9 8-9h24l6-4q3-2 8-2h30q9 0 8 9l-4 36q-1 9-9 9H16q-9 0-10-9z" fill="#56f1c4"/></svg>';
const HILLS = '<svg viewBox="0 0 69 62" preserveAspectRatio="xMidYMid slice"><path fill="#cffbee" d="M0 0h69v62H0z"/><circle cx="52" cy="15" r="6" fill="#fff"/><path fill="#1f8a6f" d="M0 44 20 20l14 16 9-9 26 24v11H0z"/><path fill="#004e46" d="M0 53q18-12 34-4t35-3v16H0z"/></svg>';
const art = () => `<div class="illustration" aria-hidden="true"><div class="aura">${[2, 8, 14, 20, 26, 32, 38].map(n => `<i style="--inset:${n}%"></i>`).join('')}</div><div class="hardware"><div class="display">${$('#wall').innerHTML}<div class="island"></div></div><i class="sidekey"></i></div><div class="floater photo">${HILLS}</div><div class="floater folder">${FOLDER}</div><svg class="twinkle" width="22" height="22" viewBox="0 0 22 22">${spark}</svg><svg class="twinkle last" width="22" height="22" viewBox="0 0 22 22">${spark}</svg></div>`;

const device = () => S.devices.find(d => d.id === target) || S.devices[0];

function hero() {
  const d = device(), near = S.nearby[0];
  const tag = d ? (d.online ? 'Connected' : 'Reconnecting') : near ? 'Phone found' : 'Looking for your phone';
  const title = d ? d.name : near ? near.name : 'Connect your phone';
  const sub = d ? (d.room ? 'Over the internet, locked end to end' : d.app ? 'Direct over your Wi-Fi' : 'Connected through the web page') : near ? 'Ready to connect' : 'On the phone, open Sende and tap Connect a computer';
  const actions = d
    ? btn('files', 'Send files', 'ArrowUpRight', 'primary') + btn('folder', 'Folder', 'FolderOpen') + btn('text', 'Text', 'Clipboard')
    : near ? btn('pair:' + near.id, 'Connect', 'Smartphone', 'primary') + btn('qr', 'Show QR code', 'QrCode')
      : btn('qr', 'Show QR code', 'QrCode', 'primary') + btn('help', 'How it works', 'CircleHelp');
  return `<section class="hero ${d && d.online ? (Date.now() < justUntil ? 'just' : '') : 'off'}"><div class="words"><div class="tag"><span class="dot"></span>${tag}</div><h2>${esc(title)}</h2><div class="stat">${icon('Wifi', 17)}<span>${esc(sub)}</span></div><div class="actions">${actions}</div></div>${art()}</section>`;
}

function chips() {
  if (S.devices.length < 2) return '';
  const now = device();
  return `<div class="chips" role="group" aria-label="Send to">${S.devices.map(d => on('target:' + d.id, icon('Smartphone', 16) + esc(d.name), 'btn ' + (d === now ? 'on' : ''))).join('')}</div>`;
}

const row = h => `<div class="item" tabindex="0" role="button" data-act="detail:${h.id}"><div class="filename">${thumb(h.name, h.path)}<span class="ellipsis">${esc(h.name)}</span></div><div class="direction">${direction(!h.incoming, h.peer)}</div><div class="sub">${size(h.size)}</div><div class="sub end">${when(h.at)}</div><span class="ic" aria-hidden="true">${icon('Ellipsis')}</span></div>`;
const list = (rows, none) => rows.length ? `<div class="box list">${rows.map(row).join('')}</div>` : `<div class="empty box">${icon('Inbox', 30)}${esc(none)}</div>`;

function transfers() {
  const phones = S.nearby.slice(S.devices.length ? 0 : 1), offered = S.offered;
  const find = { mine: 'My devices', everyone: `Everyone, ${S.everyoneLeft} min left`, hidden: 'Hidden' }[S.visibility];
  const line = (k, title, sub, end) => `<div class="device"><span class="circ">${icon(k, 20)}</span><div class="col grow"><h3 class="ellipsis">${esc(title)}</h3><span class="sub">${esc(sub)}</span></div>${end}</div>`;
  return hero()
    + section('Nearby') + `<div class="box">${phones.map(p => line('Smartphone', p.name, p.known ? 'Remembered' : 'Waiting for a computer', btn('pair:' + p.id, 'Connect'))).join('')}${S.near.map(p => line('MonitorSmartphone', p.name, p.mine ? 'My device' : 'Has Sende open', btn('near:' + p.sid, 'Send', 'ArrowUpRight'))).join('')}${line('Wifi', 'Who can find me', find, btn('find', 'Change'))}${S.rooms ? line('Send', 'Over the internet', 'With a 5-letter code, on different networks', btn('room', 'Open')) : ''}</div>`
    + (more.home?.() || '')
    + '<div id="live"></div>'
    + (S.waiting.length ? section('Ready to save', on('saveAll', 'Save all', 'text'), S.waiting.length) + `<div class="box list">${S.waiting.map(f => `<div class="device"><span class="thumb glyph">${icon(f.files ? 'FolderOpen' : kind(f.name), 23)}</span><div class="col grow"><h3 class="ellipsis">${esc(f.name)}</h3><span class="sub">${f.files ? files(f.files) + ', ' : ''}${size(f.size)} from ${esc(f.peer)}</span></div>${btn(`save:${f.phone}:${f.id}`, 'Save', 'Download')}</div>`).join('')}</div>` : '')
    + (S.notes.length ? section('Text and links') + `<div class="box">${S.notes.slice(0, 5).map(n => `<div class="note"><p>${esc(n.text)}</p><div class="apart" style="margin-top:10px"><span class="sub">From ${esc(n.from)}</span><div class="tools">${/^https?:\/\/\S+$/i.test(n.text) ? on('link:' + n.id, 'Open link', 'text') : ''}${on('copy:' + n.id, icon('Copy', 18), 'ic', 'Copy')}${on('dropNote:' + n.id, icon('X', 18), 'ic', 'Remove')}</div></div></div>`).join('')}</div>` : '')
    + (offered.length ? section('On the page for QR phones', '', offered.length) + `<div class="box list">${offered.map(f => `<div class="device"><span class="thumb glyph">${icon(f.files ? 'FolderOpen' : kind(f.name), 23)}</span><div class="col grow"><h3 class="ellipsis">${esc(f.name)}</h3><span class="sub">${f.files ? files(f.files) + ', ' : ''}${size(f.size)}</span></div>${on('withdraw:' + f.id, icon('X'), 'ic', 'Take off the page')}</div>`).join('')}</div>` : '')
    + section('Recent transfers', S.history.length ? on('page:History', 'View history ' + icon('ArrowRight', 16), 'text') : '') + list(S.history.slice(0, 4), 'No transfers yet');
}

function history() {
  const q = query.trim().toLowerCase();
  const rows = S.history.filter(h => (tab === 'All' || (tab === 'Received') === h.incoming) && h.name.toLowerCase().includes(q));
  return `<div class="apart filters"><div class="tabs row" role="group" aria-label="Show">${['All', 'Received', 'Sent'].map(t => on('tab:' + t, t, t === tab ? 'chosen' : '')).join('')}</div><label class="search row">${icon('Search', 17)}<input id="search" placeholder="Search files" aria-label="Search files" value="${esc(query)}"></label></div><div id="rows">${list(rows.slice(0, 200), q ? 'No matching files' : 'No transfers yet')}</div>${S.history.length ? `<div style="text-align:center;margin-top:16px">${on('clear', 'Clear history', 'text')}</div>` : ''}`;
}

function settings() {
  const flip = (act, on, title, sub) => `<div class="setting"><div class="col grow"><h3>${title}</h3><span class="sub">${sub}</span></div><button role="switch" aria-checked="${on}" aria-label="${title}" class="switch" data-act="${act}"></button></div>`;
  return section('This computer').replace('class="section"', 'class="section" style="margin-top:4px"') + `<div class="box"><div class="setting"><div class="col grow"><h3>This computer’s name</h3><span class="sub">${esc(S.name)}</span></div>${btn('rename', 'Change')}</div>${flip('pinSwitch', !!S.senderPin, 'Ask senders for a PIN', S.senderPin ? 'PIN: ' + S.senderPin : 'They type it before they can send. Your own devices don’t need it.')}${flip('autoAccept', S.autoAccept, 'Save from my devices without asking', 'Turn off to be asked every time.')}</div>`
    + section('My devices') + `<div class="box">${S.mine.length ? S.mine.map(p => `<div class="device"><span class="circ">${icon('Smartphone', 20)}</span><div class="col grow"><h3>${esc(p.name)}</h3><span class="sub">Paired with this computer</span></div>${btn('unpair:' + p.id, 'Remove')}</div>`).join('') : '<span class="sub">None yet. Under Nearby, click Send next to a device, then This is my own device.</span>'}</div>`
    + section('Receiving') + `<div class="box"><div class="setting"><div class="col grow"><h3>Save files to</h3><span class="sub path">${esc(S.dest)}</span></div>${btn('openDest', 'Open')}${btn('chooseDest', 'Change')}</div><div class="setting"><div class="col grow"><h3>Save files from my phone straight away</h3><span class="sub">Turn off to choose which ones to keep.</span></div><button role="switch" aria-checked="${S.autoSave}" aria-label="Save files from my phone straight away" class="switch" data-act="autoSave"></button></div></div>`
    + section('Remembered phones') + `<div class="box">${S.phones.length ? S.phones.map(p => `<div class="device"><span class="circ">${icon('Smartphone', 20)}</span><div class="col grow"><h3>${esc(p.name)}</h3><span class="sub">Connects without a code</span></div>${btn('forgetPhone:' + p.id, 'Forget')}</div>`).join('') : '<span class="sub">Phones you connect with a code show up here.</span>'}</div>`
    + (more.settings?.() || '')
    + section('Sende ' + S.version) + `<div class="box"><p class="sub">Files go straight between your computer and your phone. They are never uploaded.</p><div class="actions">${btn('help', 'How it works', 'CircleHelp')}${btn('licences', 'Open source licences', 'FileText')}</div></div><p class="sub" style="text-align:center;margin-top:22px">Powered by Stavholt.com</p>`;
}

// ---------------------------------------------------------------- drawing

let drawn = '';
/** Redraws only what changed, so hovering, scrolling and typing aren't disturbed. */
function draw(force) {
  const nav = PAGES.map(([n, k, count]) => on('page:' + n, icon(k, 20) + n + (count?.() ? `<span class="badge">${count()}</span>` : ''), 'nav ' + (n === view ? 'selected' : ''))).join('');
  put('#rail', logo('mark') + nav + `<div class="self row" style="margin-top:auto"><span class="tile">${icon('Laptop', 19)}</span><div class="col"><strong class="ellipsis">${esc(S.name)}</strong><span class="sub">This computer</span></div></div>`);
  put('#mobile', logo('mark2')); put('#bottom', nav);
  const d = device();
  const tools = view === 'Transfers' && d && (d.app || d.room) ? on('disconnect:' + d.id, icon('Unplug'), 'ic', 'Disconnect ' + d.name) : '';
  const extra = view === 'Transfers' && S.devices.length ? on('qr', icon('QrCode'), 'ic', 'Connect another phone') : '';
  const html = `<header class="bar"><h1>${view}</h1><div class="tools">${extra}${tools}</div></header>` + views[view]();
  if (force || html !== drawn) {
    // What someone is typing, or has reached with the keyboard, stays.
    const f = document.activeElement, here = page.contains(f), kept = [...page.querySelectorAll('[data-keep]')].map(e => [e.id, e.value]), go = here ? f.dataset.act : '', at = here && f.id && 'selectionStart' in f ? [f.selectionStart, f.selectionEnd] : null;
    drawn = html; page.innerHTML = html; $('#live') && ($('#live').dataset.key = '');
    for (const [id, v] of kept) { const e = document.getElementById(id); if (e) e.value = v; }
    if (at) { const e = document.getElementById(f.id); if (e) { e.focus(); e.setSelectionRange(...at); } }
    else if (go) [...page.querySelectorAll('[data-act]')].find(e => e.dataset.act === go)?.focus({ preventScroll: true });
    more.drawn?.();
  }
  live();
}
function put(sel, html) { const e = $(sel); if (e.dataset.html !== html) { e.dataset.html = html; e.innerHTML = html; } }

function rate(t) {
  const now = performance.now(), s = speeds.get(t.id) || [];
  s.push([now, t.bytes]); while (s.length > 7) s.shift(); speeds.set(t.id, s);
  const [a, b] = [s[0], s[s.length - 1]];
  return b[0] > a[0] ? Math.max(0, (b[1] - a[1]) / ((b[0] - a[0]) / 1000)) : 0;
}

/** The progress cards are updated in place, many times a second. */
function live() {
  const box = $('#live');
  if (!box) return;
  // Finished ones stay a moment, so the ring can turn into a tick.
  const fresh = S.transfers.filter(t => ['active', 'waiting', 'failed'].includes(t.state) || (t.state === 'done' && (shownDone.has(t.id) || document.getElementById('t-' + t.id))));
  const busy = fresh.filter(t => t.state !== 'done');
  if (!busy.length) { for (const t of fresh) if (!shownDone.has(t.id)) { shownDone.add(t.id); setTimeout(() => { shownDone.delete(t.id); document.getElementById('t-' + t.id)?.remove(); live(); }, 1400); } }
  const show = [...fresh].sort((a, b) => (b.state === 'active') - (a.state === 'active') || a.at - b.at).slice(0, 6), rest = busy.length - show.filter(t => t.state !== 'done').length;
  const key = show.map(t => t.id).join() + '|' + rest;
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = show.length ? section('In progress', S.transfers.some(t => (t.state === 'waiting' || t.state === 'active') && !t.room) ? on('cancelAll', 'Cancel all', 'plain') : '', busy.length || '') + `<div class="stack">${show.map(t => `<div class="box transfer" id="t-${t.id}"><div class="apart"><div class="row grow">${thumb(t.name, t.out || t.state === 'done' ? t.path : '')}<div class="grow"><h3 class="ellipsis">${esc((t.dir ? t.dir + '/' : '') + t.name)}</h3><div class="sub">${direction(t.out, t.peer)}</div></div></div><div class="tools"><span class="act"></span><span class="ring" style="--p:0">${TICK}</span></div></div><div class="track" role="progressbar" aria-label="${esc(t.name)}"><i style="width:0"></i></div><div class="apart metrics"><div class="rate"><strong></strong><span></span></div><div class="rate st"></div></div></div>`).join('')}</div>${rest > 0 ? `<p class="sub" style="margin-top:12px">and ${rest} more</p>` : ''}` : '';
  }
  for (const t of show) {
    const e = document.getElementById('t-' + t.id); if (!e) continue;
    const pc = t.state === 'done' ? 100 : t.size ? Math.min(100, Math.floor(t.bytes * 100 / t.size)) : 0, r = t.state === 'active' ? rate(t) : 0;
    e.querySelector('.track').setAttribute('aria-valuenow', pc); e.querySelector('.track i').style.width = pc + '%';
    e.querySelector('.ring').style.setProperty('--p', pc); e.querySelector('.ring').classList.toggle('ok', t.state === 'done');
    e.querySelector('strong').textContent = pc + '%'; e.querySelector('.rate span').textContent = `${size(t.bytes)} of ${size(t.size)}`;
    e.querySelector('.st').textContent = t.state === 'failed' ? t.error : t.state === 'done' ? (t.out ? 'Sent' : 'Saved') : t.asking ? `Waiting for ${t.peer} to accept` : t.state === 'waiting' ? 'Waiting' : t.bytes >= t.size && t.size ? 'Finishing' : r > 50000 ? `${size(r)}/s, ${left((t.size - t.bytes) / r)}` : '';
    e.classList.toggle('moving', r > 50000);
    const a = t.room ? '' : t.state === 'failed' ? !t.link ? '' : on('retry:' + t.id, icon('Play', 17), 'control', 'Try again') : t.state === 'done' ? '' : on('cancel:' + t.id, icon('X', 17) + 'Cancel', 'btn small-cancel', 'Cancel this transfer');
    const slot = e.querySelector('.act'); if (slot.dataset.html !== a) { slot.dataset.html = a; slot.innerHTML = a; }
  }
}
const left = s => s < 60 ? Math.max(1, Math.round(s)) + ' sec left' : s < 3600 ? Math.round(s / 60) + ' min left' : (s / 3600).toFixed(1) + ' h left';

// ---------------------------------------------------------------- dialogs

function modal(title, body, primary = '', label = '', secondary = 'Cancel', danger = false) {
  dialog.innerHTML = `<header class="apart"><h2 id="modalHead">${esc(title)}</h2>${on('close', icon('X'), 'ic', 'Close')}</header>${body}${primary ? `<div class="buttons">${secondary ? btn('close', secondary) : ''}${btn(primary, label, '', danger ? 'danger' : 'primary')}</div>` : ''}`;
  if (!dialog.open) dialog.showModal();
}

function askCode(id) {
  const p = S.nearby.find(x => x.id === id);
  if (!p) return;
  if (p.known) { act('connect', id).then(() => {}); return; }
  modal('Connect to ' + p.name, `<p>Type the 6-digit code shown on the phone.</p><input class="field code" id="code" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="000000" aria-label="Code"><p class="warning" id="codeError" role="alert"></p><label class="check"><input type="checkbox" id="remember" checked>Remember this phone, so it needs no code next time</label>`, 'join:' + id, 'Connect');
  $('#code').focus();
}
async function join(id) {
  const code = $('#code').value.trim(), b = dialog.querySelector('.btn.primary');
  if (!/^\d{6}$/.test(code)) { $('#codeError').textContent = 'The code has 6 digits.'; $('#code').focus(); return; }
  b.disabled = true; $('#codeError').textContent = '';
  try { await window.sende.act('connect', id, code, $('#remember').checked); target = id; justUntil = Date.now() + 1500; dialog.close(); }
  catch (e) { b.disabled = false; $('#codeError').textContent = e.message; $('#code').select(); }
}

async function showQr(address) {
  if (S.hostError) return say('The page for phones could not start: ' + S.hostError);
  if (!S.addresses.length) return modal('Connect with a QR code', '<div class="hint">This computer isn’t on a network. Connect it to the same Wi-Fi as the phone, then try again.</div>', 'close', 'OK', '');
  const r = await act('qr', address || S.addresses[0]); if (!r) return;
  modal('Connect with a QR code', `<p><b>Phone with Sende:</b> open Sende and tap <b>Scan a computer’s code</b>.<br><b>iPhone:</b> scan it with the camera.</p><p class="tiny">The phone and this computer must be on the same Wi-Fi, or this computer on the phone’s hotspot. Your internet stays on.</p><div class="pairCode">${r.svg}<strong>${S.pin}</strong><span class="sub">or open ${esc(r.url)} and type this code</span></div>${S.addresses.length > 1 ? `<label class="sub">Phone can’t open it? Try another network<select class="field" id="address">${S.addresses.map(a => `<option${r.url.includes('//' + a + ':') ? ' selected' : ''}>${a}</option>`).join('')}</select></label>` : ''}<p class="tiny" style="margin-top:12px">If Windows asks about the firewall, allow Sende on private and public networks.</p>`, 'close', 'Done', '');
}

function detail(id) {
  const h = S.history.find(x => x.id === id); if (!h) return;
  modal('File details', `<div class="tile row">${thumb(h.name, h.path)}<div class="col grow"><strong class="path">${esc(h.name)}</strong><span class="sub">${size(h.size)}, ${when(h.at)}</span></div></div><div class="direction">${direction(!h.incoming, h.peer)}</div><div class="stack" style="margin-top:16px">${h.path ? btn('show:' + id, 'Show in folder', 'FolderOpen', 'choice') : ''}${btn('unlist:' + id, 'Remove from list', 'Trash2', 'choice')}</div>`, h.path ? 'open:' + id : 'close', h.path ? 'Open' : 'Done', h.path ? 'Close' : '');
}

const help = () => modal('How it works', '<div class="stack"><h3>Phone or computer with Sende</h3><p>Put both on the same Wi-Fi and open Sende on both. Under Who can find me, choose Everyone for 10 minutes. They show up under Nearby, and the other side accepts what you send.</p><h3>Sending both ways without asking</h3><p>On an Android phone, tap Connect a computer and type its code here once. Or pair the devices with This is my own device.</p><h3>iPhone, or a phone without Sende</h3><p>Click Show QR code, and scan it with the phone’s camera. The page that opens can send and receive.</p><h3>Sending</h3><p>Click Send files, or drop files and folders anywhere on this window. If the Wi-Fi drops, transfers continue where they stopped.</p><h3>No Wi-Fi around?</h3><p>On the phone, choose Create this phone’s own Wi-Fi, and join that network on this computer.</p></div>', 'close', 'Got it', '');

const names = {
  page: v => { view = v; more.open?.(v); drawn = ''; draw(true); scrollTo(0, 0); },
  target: id => { target = id; draw(); },
  tab: t => { tab = t; draw(); },
  close: () => dialog.close(),
  q: v => reply(v.split(':')[0], v.endsWith('1')),
  near: sid => { const p = S.near.find(x => x.sid === sid); if (!p) return; modal(p.name, `<div class="stack" style="margin-top:12px">${btn('nearFiles:' + sid, 'Files', 'FilePlus2', 'choice')}${btn('nearFolder:' + sid, 'Whole folder', 'FolderOpen', 'choice')}${btn('nearText:' + sid, 'Text or link', 'Clipboard', 'choice')}${p.mine ? '' : btn('pairWith:' + sid, 'This is my own device', 'ShieldCheck', 'choice')}</div>`); },
  nearFiles: sid => { dialog.close(); act('sendNearby', sid, 'files'); }, nearFolder: sid => { dialog.close(); act('sendNearby', sid, 'folder'); },
  nearText: sid => { modal('Text or link', `<textarea class="field" id="text" rows="5" maxlength="60000" placeholder="Type or paste here" aria-label="Text or link"></textarea>`, 'nearTextSend:' + sid, 'Send'); $('#text').focus(); },
  nearTextSend: sid => { const t = $('#text').value.trim(); if (!t) return $('#text').focus(); dialog.close(); act('sendNearby', sid, 'text', t); },
  pairWith: sid => { dialog.close(); act('pair', sid); },
  unpair: id => act('unpair', id),
  find: () => modal('Who can find me', `<p>Devices on the same Wi-Fi can find this computer while Sende is open.</p><div class="stack">${[['mine', 'My devices', 'MonitorSmartphone'], ['everyone', 'Everyone for 10 minutes', 'Wifi'], ['hidden', 'Hidden', 'ShieldCheck']].map(([v, t, k]) => btn('setFind:' + v, t, k, 'choice' + (S.visibility === v ? ' chosen' : ''))).join('')}</div>`),
  setFind: v => { dialog.close(); act('visibility', v); },
  rename: () => { modal('This computer’s name', `<p>Other devices see this name.</p><input class="field" id="name" maxlength="40" value="${esc(S.name)}" aria-label="Name">`, 'renamed', 'Save'); $('#name').select(); },
  renamed: () => { act('rename', $('#name').value); dialog.close(); },
  pinSwitch: () => { if (S.senderPin) return act('senderPin', ''); modal('Ask senders for a PIN', '<p>Choose 4 to 8 digits.</p><input class="field code" id="newPin" inputmode="numeric" maxlength="8" autocomplete="off" aria-label="PIN"><p class="warning" id="pinError" role="alert"></p>', 'pinSet', 'Save'); $('#newPin').focus(); },
  pinSet: () => { const v = $('#newPin').value; if (!/^\d{4,8}$/.test(v)) { $('#pinError').textContent = 'Use 4 to 8 digits.'; return; } act('senderPin', v); dialog.close(); },
  autoAccept: () => act('autoAccept', !S.autoAccept),
  room: () => modal('Over the internet', `<p>For two devices that aren’t on the same Wi-Fi. Files pass through our server, locked so that only your two devices can open them.</p><div class="stack">${btn('roomMake', 'Make a code', 'ArrowUpRight', 'choice')}${btn('roomType', 'Type a code', 'Clipboard', 'choice')}</div>`),
  roomMake: () => act('room'), roomAgain: () => names.room(), roomStop: () => { dialog.close(); act('closeRoom'); },
  roomType: () => { modal('Type a code', '<input class="field code" id="roomCode" maxlength="9" autocomplete="off" style="text-transform:uppercase" aria-label="Code"><p class="warning" id="codeError" role="alert"></p>', 'roomJoin', 'Connect'); $('#roomCode').focus(); },
  roomJoin: () => { window.sende.act('room', $('#roomCode').value || ' ').catch(e => { const x = $('#codeError'); if (x) x.textContent = e.message; }); },
  pair: askCode, join, qr: () => showQr(), help, detail,
  files: () => act('pickFiles', device()?.id), folder: () => act('pickFolder', device()?.id),
  text: () => { modal('Text or link', `<textarea class="field" id="text" rows="5" maxlength="60000" placeholder="Type or paste here" aria-label="Text or link"></textarea>`, 'sendText', 'Send'); $('#text').focus(); },
  sendText: async () => { const t = $('#text').value.trim(); if (!t) return $('#text').focus(); try { await window.sende.act('sendText', t, device()?.id); dialog.close(); say('Text sent'); } catch (e) { say(e.message); } },
  disconnect: id => act(id === 'room' ? 'closeRoom' : 'disconnect', id),
  save: v => { const i = v.lastIndexOf(':'); act('save', v.slice(0, i), v.slice(i + 1)); },
  saveAll: () => S.waiting.forEach(f => act('save', f.phone, f.id)),
  withdraw: id => act('withdraw', id), dropNote: id => act('dropNote', id),
  copy: id => { act('copy', S.notes.find(n => n.id === id).text); say('Copied'); }, link: id => act('openLink', S.notes.find(n => n.id === id).text),
  cancel: id => act('cancel', id), retry: id => act('retry', id),
  cancelAll: () => S.transfers.filter(t => !t.room && ['active', 'waiting'].includes(t.state)).reverse().forEach(t => act('cancel', t.id)),
  open: id => { dialog.close(); act('open', S.history.find(h => h.id === id)?.path); }, show: id => act('show', S.history.find(h => h.id === id)?.path),
  unlist: id => { dialog.close(); act('forget', id); },
  clear: () => modal('Clear history?', '<p>This only clears the list. Your files stay where they are.</p>', 'clearNow', 'Clear', 'Cancel', true),
  clearNow: () => { dialog.close(); act('forget'); },
  openDest: () => act('openDest'), chooseDest: () => act('chooseDest'), autoSave: () => act('autoSave', !S.autoSave),
  forgetPhone: id => act('forgetPhone', id),
  licences: async () => modal('Open source licences', `<div class="mono">${esc(await act('licences'))}</div>`, 'close', 'Done', ''),
};
function run(e) { const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; const [n, ...v] = b.dataset.act.split(':'); if (Object.hasOwn(names, n)) { dialog.dataset.room = ''; names[n](v.join(':')); } }
document.addEventListener('click', run);
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && dialog.contains(e.target) && e.target.matches('input') && dialog.querySelector('.btn.primary')) dialog.querySelector('.btn.primary').click();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.item')) { e.preventDefault(); run(e); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'search') { query = e.target.value; draw(); }
  if (e.target.id === 'code') { e.target.value = e.target.value.replace(/\D/g, ''); $('#codeError').textContent = ''; }
});
document.addEventListener('change', e => { if (e.target.id === 'address') showQr(e.target.value); });

// Drop files anywhere
let depth = 0; const drop = $('#drop');
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; drop.firstChild.textContent = device() ? more.dropText?.() || 'Drop to send to ' + device().name : more.dropText?.() || 'Drop to put on the page for phones'; drop.hidden = false; } });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); depth = 0; drop.hidden = true; if (!hasFiles(e)) return; const paths = [...e.dataTransfer.files].map(window.sende.pathOf).filter(Boolean); if (paths.length && !more.drop?.(paths)) act('sendPaths', paths, device()?.id); });

/** Files the other side already has are skipped, so say that instead of showing nothing. */
const told = new Set();
function tellSkipped(s) {
  const skipped = s.transfers.filter(t => t.already && t.state === 'done' && !told.has(t.id));
  for (const t of skipped) told.add(t.id);
  if (!S || !skipped.length) return;
  const place = skipped[0].out ? 'on ' + skipped[0].peer : 'on this computer';
  say(skipped.length === 1 ? `${skipped[0].name} is already ${place}` : `${skipped.length} files are already ${place}`);
}

/** Questions other devices raise, one at a time. */
function questions() {
  const r = S.room, q = r?.phase === 'check' ? 'check ' + r.check : S.ask ? 'ask ' + S.ask.id : S.pairIn ? 'pairIn ' + S.pairIn.id : S.pairOut ? 'pairOut ' + S.pairOut.check : S.pinFor ? 'pin ' + S.pinFor.wrong : S.newcomer && (!dialog.open || asked.startsWith('new')) ? 'new ' + S.newcomer.id : '';
  if (q === asked) return;
  // The question went away by itself.
  if (!q) { const was = asked; asked = ''; if (dialog.open && dialog.dataset.q === was) dialog.close(); return; }
  asked = q; dialog.dataset.q = q;
  const number = n => `<div class="big">${n}</div>`, name = n => `<b>${esc(n)}</b>`;
  if (q.startsWith('check')) modal('Same number on both?', `<p>${name(r.peer)} joined. Check that the other screen shows this number. If it doesn’t, someone else is in the room.</p>${number(r.check)}`, 'q:roomAgree:1', 'It matches', 'No');
  else if (q.startsWith('ask')) { const o = S.ask, what = [o.count ? `${files(o.count)} (${size(o.size)})` : '', o.texts ? 'text' : ''].filter(Boolean).join(' and '); modal('Accept this?', `<p>${name(o.from)} wants to send ${what}.</p><ul class="names">${o.files.slice(0, 5).map(f => `<li>${esc(f.name)}</li>`).join('')}${o.count > 5 ? `<li>and ${o.count - 5} more</li>` : ''}</ul>${o.open ? '<p class="tiny">If you accept, anything else it sends is saved too.</p>' : ''}${o.mine ? '<p class="tiny">This is one of your devices.</p>' : ''}`, 'q:answer:1', 'Accept', 'Decline'); }
  else if (q.startsWith('pairIn')) modal('Is this your device?', `<p>Check that ${name(S.pairIn.name)} shows the same number. Your own devices can always find each other, and their files are saved without asking.</p>${number(S.pairIn.check)}`, 'q:pairIn:1', 'It matches', 'No');
  else if (q.startsWith('pairOut')) modal('Is this your device?', `<p>Check that ${name(S.pairOut.name)} shows the same number. Your own devices can always find each other, and their files are saved without asking.</p>${number(S.pairOut.check)}`, 'q:pairAnswer:1', 'It matches', 'No');
  else if (q.startsWith('pin')) { modal('PIN needed', `<p>${S.pinFor.wrong ? 'That PIN isn’t right. Ask the owner of ' : ''}${name(S.pinFor.name)}${S.pinFor.wrong ? '.' : ' asks for a PIN. Its owner can tell you.'}</p><input class="field code" id="pin" inputmode="numeric" maxlength="8" autocomplete="off" aria-label="PIN">`, 'q:givePin:1', 'Send'); $('#pin').focus(); }
  else modal('Device nearby', `<p>${name(S.newcomer.name)} is nearby. Connect?</p>`, 'q:near:1', 'Connect', 'Ignore');
}
/** Every question ends here, also when it's closed without choosing (that means no). */
function reply(what, yes) {
  const pin = $('#pin')?.value.trim();
  if (what === 'givePin' && yes && !pin) return $('#pin').focus();
  asked = 'answered'; dialog.dataset.q = ''; dialog.close();
  if (what === 'roomAgree') act('roomAgree', yes);
  if (what === 'answer') act('answer', S.ask?.id, yes);
  if (what === 'pairIn') act('pairIn', S.pairIn?.id, yes);
  if (what === 'pairAnswer') { const n = S.pairOut?.name; window.sende.act('pairAnswer', yes).then(() => yes && say(n + ' is now one of your devices')).catch(e => say(e.message)); }
  if (what === 'givePin') act(yes ? 'givePin' : 'noPin', pin);
  if (what === 'near') { const p = S.newcomer; act('settle', p.id); if (yes) names.near(p.sid); }
}
const KIND = { check: 'roomAgree', ask: 'answer', pairIn: 'pairIn', pairOut: 'pairAnswer', pin: 'givePin', new: 'near' };
dialog.addEventListener('close', () => { if (dialog.open) return; /* another question took its place */ const q = dialog.dataset.q; dialog.dataset.q = ''; if (q && q === asked) reply(KIND[q.split(' ')[0]], false); });

/** The room's own little window: the code while waiting, or why it ended. */
let roomShown = '';
function roomWindow() {
  const r = S.room, key = r ? r.phase + r.code : '';
  if (key === roomShown) return;
  const before = roomShown; roomShown = key;
  const open = dialog.open && dialog.dataset.room;
  if (!r || r.phase === 'ready' || r.phase === 'check') { if (open && !dialog.dataset.q) dialog.close(); if (r?.phase === 'ready') { target = 'room'; if (!before.startsWith('reconnecting')) say('Connected to ' + r.peer); } return; }
  if (r.phase === 'ended') {
    if (r.why === 'taken') return act('room');
    const why = { none: 'There’s no room with this code. A code works for 10 minutes.', full: 'Two devices are already in this room.', time: 'This room’s time is up.', much: 'This room reached its limit.', unreachable: 'Can’t reach the server. Check your internet connection.', unsafe: 'Sende stopped because the connection wasn’t safe.', left: r.peer + ' left the room.' }[r.why];
    if (why) { modal('Over the internet', `<p>${esc(why)}</p>`, 'roomAgain', 'Start again', 'Close'); act('closeRoom'); }
    return;
  }
  if (r.phase === 'waiting' && r.create) act('roomQr').then(svg => { if (!svg || S.room?.phase !== 'waiting') return; modal('Over the internet', `<p>On the other device, open Sende, choose Over the internet and type this code.</p><div class="pairCode">${svg}<strong>${r.code}</strong><span class="sub">On an iPhone, scan this with the camera instead</span></div>`, 'roomStop', 'Cancel', ''); dialog.dataset.room = '1'; });
  else if (r.phase === 'connecting' || r.phase === 'theirTurn') { modal('Over the internet', `<p>${r.phase === 'connecting' ? 'Connecting…' : `Waiting for ${esc(r.peer)} to check the number…`}</p>`, 'roomStop', 'Cancel', ''); dialog.dataset.room = '1'; }
}

function got(s) {
  tellSkipped(s);
  if (S && s.devices.length > S.devices.length) justUntil = Date.now() + 1500;
  S = s; draw(); roomWindow(); questions();
}
window.sende.onState(got);
window.sende.on('met', id => { target = id; justUntil = Date.now() + 1500; if (dialog.open && !dialog.dataset.q) dialog.close(); say('Connected to ' + (S.devices.find(d => d.id === id)?.name || 'the phone')); });
window.sende.act('state').then(got);
