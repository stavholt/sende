import WORDS, { CLIP } from './words.js';
import { RoomLink, newCode, readCode } from './link.js';

const LANG = (navigator.languages || ['en']).map(l => l.slice(0, 2).toLowerCase().replace('in', 'id')).find(l => WORDS[l]) || 'en';
const RTL = LANG === 'ar' || LANG === 'ur';
// Names and numbers keep their own direction inside Urdu and Arabic.
const t = (k, ...a) => WORDS[LANG][k].replace(/\{(\d)\}/g, (_, i) => RTL ? '\u2068' + a[i] + '\u2069' : a[i]);
document.documentElement.lang = LANG; document.documentElement.dir = RTL ? 'rtl' : 'ltr';
for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmt = b => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1000 && i < 4) { b /= 1000; i++; } return (i ? b.toFixed(1) : b) + ' ' + u[i]; };
const count = n => n === 1 ? t('file1') : t('files', n);
$('textIn').setAttribute('aria-label', t('textTitle')); $('code').setAttribute('aria-label', t('codeAsk'));

let room = null, drawn = null;
const phone = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : t('name');

function start(code, create) {
  room?.stop();
  const mine = room = new RoomLink({ server: location.origin.replace(/^http/, 'ws'), code, create, name: phone(), onChange: () => { if (room === mine && !drawn) drawn = requestAnimationFrame(draw); } });
  draw();
}
$('start').onsubmit = e => { e.preventDefault(); const c = readCode($('code').value); $('codeBad').textContent = c ? '' : t('badCode'); if (c) start(c, false); else $('code').focus(); };
$('make').onclick = () => start(newCode(), true);
$('again').onclick = () => { room?.stop(); room = null; history.replaceState(null, '', location.pathname); draw(); $('code').focus(); };
$('yes').onclick = () => room.agree(true);
$('no').onclick = () => { room.agree(false); $('again').onclick(); };
$('accept').onclick = () => { const o = room.waiting(); if (o) room.answer(o, true); };
$('decline').onclick = () => { const o = room.waiting(); if (o) room.answer(o, false); };
$('pickBtn').onclick = () => $('pick').click();
$('pick').onchange = () => { room.send([...$('pick').files]); $('pick').value = ''; };
$('spinForm').onsubmit = e => { e.preventDefault(); const v = $('spinIn').value.trim(); if (v) { $('spinIn').value = ''; room.givePin(v); } };
$('textBtn').onclick = () => { const s = $('textIn').value.trim(); if (!s) return $('textIn').focus(); room.sendText(s); $('textIn').value = ''; $('textBtn').textContent = t('sent'); setTimeout(() => { $('textBtn').textContent = t('sendText'); }, 1500); };

// ---------------------------------------------------------------- saving

const asFile = x => x.saveAs || (x.saveAs = new File([x.blob], x.name, { type: mime(x.name), lastModified: x.m || Date.now() }));
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime' };
const mime = n => TYPES[n.split('.').pop().toLowerCase()] || 'application/octet-stream';
const pictures = () => room.incoming.filter(x => x.state === 'done' && /^(image|video)\//.test(mime(x.name)) && !x.kept);
const canShare = files => { try { return !!navigator.canShare && navigator.canShare({ files }); } catch { return false; } };

/** This page is https, so an iPhone offers Save Images and Save Video for the Photos app. */
$('photos').onclick = async () => {
  const list = pictures();
  try { await navigator.share({ files: list.map(asFile) }); for (const x of list) x.kept = true; draw(); } catch { /* closed without choosing */ }
};
function save(x) {
  const a = el('a'); a.href = URL.createObjectURL(asFile(x)); a.download = x.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---------------------------------------------------------------- drawing

function row(x, incoming) {
  if (!x.el) {
    x.el = el('div', 'row');
    x.el.innerHTML = '<div class="file"><div class="mid"><div class="name" dir="auto"></div><div class="bar"><i></i></div><div class="meta"><span class="st"></span></div></div><div class="acts"></div></div>';
    x.el.querySelector('.name').textContent = x.name;
  }
  const done = x.state === 'done', q = s => x.el.querySelector(s);
  x.el.className = 'row ' + (done ? 'done' : x.state === 'failed' ? 'err' : '');
  q('i').style.width = (x.size ? x.bytes / x.size * 100 : 0).toFixed(1) + '%';
  q('.st').textContent = done ? fmt(x.size) + (incoming ? '' : ', ' + t('sent')) : x.state === 'failed' ? (x.declined ? t('declined', room.peer) : t('failed')) : x.asking ? t('waitAccept', room.peer) : Math.floor(x.size ? x.bytes / x.size * 100 : 0) + '%';
  if (done && incoming && !q('.acts button')) { const b = el('button', 'small alt', t('save')); b.onclick = () => save(x); q('.acts').append(b); }
  return x.el;
}
const fill = (box, rows) => { for (const [i, r] of rows.entries()) if (box.children[i] !== r) box.insertBefore(r, box.children[i] || null); while (box.children.length > rows.length) box.lastChild.remove(); };

function draw() {
  drawn = null;
  const r = room, p = r ? r.phase : 'none', here = ['ready', 'reconnecting'].includes(p) && r.mine && r.theirs;
  $('start').hidden = !!r;
  const o = here ? r.waiting() : null;
  $('msg').hidden = !r || p === 'check' || p === 'ready';
  if (r) {
    $('spin').hidden = p === 'ended'; $('myCode').hidden = p !== 'waiting' || !r.create; $('myCode').textContent = r.code; $('again').hidden = p !== 'ended' && p !== 'waiting';
    $('msgText').textContent = { connecting: t('connecting'), waiting: r.create ? t('share') : t('connecting'), theirTurn: t('theirTurn', r.peer), reconnecting: t('reconnecting'), ended: r.why ? t(r.why === 'taken' ? 'none' : r.why, r.peer) : '' }[p] || '';
    if (p === 'ended' && r.why === 'taken') return start(newCode(), true);
  }
  $('conn').hidden = !here; $('conn').className = p === 'ready' ? 'pill' : 'pill off'; $('conn').textContent = p === 'ready' ? t('connected') : t('reconnecting');
  $('check').hidden = p !== 'check';
  if (p === 'check') { $('number').textContent = r.check; $('checkText').textContent = t('sameAsk', r.peer); }
  $('ask').hidden = !o;
  if (o) {
    const what = [o.files.length ? `${count(o.files.length)} (${fmt(o.files.reduce((n, f) => n + f.size, 0))})` : '', o.texts ? t('text') : ''].filter(Boolean).join(', ');
    $('askText').textContent = t('wants', r.peer, what);
    $('askNames').replaceChildren(...o.files.slice(0, 5).map(f => { const li = el('li', '', f.name); li.dir = 'auto'; return li; }), ...(o.files.length > 5 ? [el('li', '', t('more', o.files.length - 5))] : []));
  }
  const inn = r ? r.incoming : [], out = r ? r.outgoing : [];
  $('got').hidden = !inn.length;
  if (inn.length) {
    $('gotTitle').textContent = t('from', r.peer);
    const pics = pictures(), ok = pics.length > 0 && inn.every(x => x.state !== 'active') && canShare(pics.map(asFile));
    $('photos').hidden = $('photosHint').hidden = !ok; $('photos').textContent = t('photos', pics.length);
    fill($('gotList'), inn.map(x => row(x, true)));
  }
  $('put').hidden = !here;
  if (here) { $('putTitle').textContent = t('to', r.peer); $('putList').hidden = !out.length; fill($('putList'), out.map(x => row(x, false))); }
  if (here && r.needsPin && $('spinForm').hidden) { $('spinText').textContent = t(r.wrongPin ? 'spinBad' : 'spinAsk', r.peer); $('spinForm').hidden = false; $('spinIn').focus(); }
  if (!r || !r.needsPin) $('spinForm').hidden = true;
  $('notes').hidden = !r || !r.notes.length;
  if (r) while ($('notes').children.length < r.notes.length) note(r.notes[$('notes').children.length]); else $('notes').replaceChildren();
  awake(!!r && [...inn, ...out].some(x => x.state === 'active'));
}

function note(s) {
  const box = el('div', 'note'), p = el('p', '', s), acts = el('div', 'pair'), c = el('button', 'small alt', t('copy'));
  p.dir = 'auto';
  c.onclick = async () => { try { await navigator.clipboard.writeText(s); c.textContent = t('copied'); setTimeout(() => { c.textContent = t('copy'); }, 1500); } catch { /* not allowed */ } };
  acts.append(c);
  if (/^https?:\/\/\S+$/i.test(s)) { const a = el('a', 'btn small', t('open')); a.href = s; a.target = '_blank'; a.rel = 'noopener noreferrer'; acts.append(a); }
  box.append(p, acts); $('notes').append(box);
}

// ---------------------------------------------------------------- the screen stays on while files move

let on = false, lock = null, clip = null;
async function awake(want) {
  if (want === on) return;
  on = want;
  if (!want) { lock?.release().catch(() => {}); lock = null; clip?.pause(); return; }
  try { lock = await navigator.wakeLock.request('screen'); } catch {
    if (!clip) { clip = el('video'); clip.muted = true; clip.setAttribute('playsinline', ''); clip.src = CLIP; clip.ontimeupdate = () => { if (clip.currentTime > 0.5) clip.currentTime = Math.random() / 2; }; }
    clip.play().catch(() => {});
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && on) { on = false; draw(); } });
addEventListener('beforeunload', e => { if (on || (room && room.phase === 'ready' && room.incoming.some(x => x.blob && !x.kept && !x.saveAs))) e.preventDefault(); });

const given = readCode(location.hash.slice(1));
if (given) start(given, false); else draw();
