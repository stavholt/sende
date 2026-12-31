'use strict';
const list = document.getElementById('list'), open = new Map();
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const size = () => requestAnimationFrame(() => window.pop.act('size', list.getBoundingClientRect().height + 10));

function card(c) {
  const box = el('div', 'card'), top = el('div', 'top'), acts = el('div', 'acts'), x = el('button', 'x', '×');
  const btn = (text, cls, ...a) => { const b = el('button', cls, text); b.onclick = () => window.pop.act(...a); acts.append(b); return b; };
  x.setAttribute('aria-label', 'Close'); x.onclick = () => window.pop.act('close', c.id);
  top.append(el('span', '', c.app || 'Sende'), x);
  const title = el('b', '', c.title); title.dir = 'auto';
  box.append(top, title);
  if (c.text) { const p = el('p', '', c.text); p.dir = 'auto'; box.append(p); }
  if (c.phone === 'ringing') { btn('Answer on phone', 'go', 'answer', c.id); btn('Reject', 'no', 'hangup', c.id); btn('Silence', '', 'silence', c.id); }
  if (c.phone === 'offhook') btn('End call', 'no', 'hangup', c.id);
  for (const [text, cls, ...a] of c.choices || []) btn(text, cls, ...a);
  if (c.hasCode) btn('Copy code', 'go', 'copyCode', c.id);
  if (c.file) { btn('Open', 'go', 'openFile', c.id); btn('Show in folder', '', 'showFile', c.id); }
  if (c.reply) btn('Reply', '', '').onclick = () => {
    if (box.querySelector('form')) return;
    const f = el('form'), i = el('input'), s = el('button', 'go', 'Send');
    i.placeholder = 'Reply'; i.dir = 'auto'; i.maxLength = 2000; f.append(i, s); box.append(f);
    f.onsubmit = e => { e.preventDefault(); if (i.value.trim()) window.pop.act('reply', c.id, i.value); };
    window.pop.act('hold', true); i.focus(); size();
  };
  if (c.pkg) btn('Open app', '', 'openNote', c.id);
  if (acts.children.length) box.append(acts);
  return box;
}
window.pop.on(cards => {
  const ids = new Set(cards.map(c => c.id));
  for (const [id, o] of open) if (!ids.has(id)) { o.box.remove(); open.delete(id); }
  for (const c of cards) {
    const key = JSON.stringify(c), old = open.get(c.id);
    if (old?.key === key || old?.box.querySelector('form')) continue; // don't disturb someone who's typing
    const box = card(c); if (old) old.box.replaceWith(box); else list.append(box);
    open.set(c.id, { key, box });
  }
  size();
});
document.addEventListener('mouseenter', () => window.pop.act('hold', true));
document.addEventListener('mouseleave', () => { if (!document.querySelector('form')) window.pop.act('hold', false); });
new MutationObserver(() => { if (!document.querySelector('form') && !document.querySelector(':hover')) window.pop.act('hold', false); }).observe(list, { childList: true });
