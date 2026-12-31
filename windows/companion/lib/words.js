'use strict';
// The user's own words, which the voice model can't know, and saved phrases.

const plain = t => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** How a word sounds, roughly: "Stavholt", "stav halt" and "staff hold" come close to each other. */
function sound(text) {
  let s = plain(text).replace(/ /g, '');
  if (!s) return '';
  for (const [a, b] of [[/^kn|^gn/, 'n'], [/^wr/, 'r'], [/^wh/, 'w'], [/ph/g, 'f'], [/ght/g, 't'], [/tch|sch|sh|ch|j/g, 'x'], [/ck|q|c(?=[^eiy])|c$|kh/g, 'k'], [/c/g, 's'], [/z/g, 's'], [/x/g, 'x'], [/v/g, 'f'], [/d/g, 't'], [/b/g, 'p'], [/gh|g/g, 'k'], [/m(?=[fp])/g, 'n'], [/w|h|y(?!$)/g, '']]) s = s.replace(a, b);
  const first = /[aeiou]/.test(s[0]) ? 'a' : s[0];
  return first + s.slice(1).replace(/[aeiouy]+/g, '').replace(/(.)\1+/g, '$1');
}
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])); row = next; }
  return row[b.length];
}
/** Do these sound alike enough to be the same name? Short words have to be exact, or half the language would match. */
function alike(heard, word) {
  const h = plain(heard).replace(/ /g, ''), w = plain(word).replace(/ /g, '');
  if (h === w) return true;
  if (w.length < 5 || h.length < 4 || Math.abs(h.length - w.length) > 3) return false;
  const a = sound(h), b = sound(w);
  return a === b ? distance(h, w) <= Math.floor(w.length * 0.34) : a[0] === b[0] && distance(a, b) <= 1 && distance(h, w) <= Math.floor(w.length * 0.3);
}

/** words: [{ write, heard: [] }]. Common words are only replaced when the user corrected exactly those. */
function fix(text, words) {
  if (!words.length || !text) return text;
  const parts = [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}’'.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu)].map(m => ({ t: m[0], a: m.index, b: m.index + m[0].length }));
  const list = words.map(w => ({ write: w.write, n: plain(w.write).split(' ').length, heard: new Set((w.heard || []).map(plain)) }));
  let out = '', at = 0;
  for (let i = 0; i < parts.length;) {
    let hit = null;
    for (let n = Math.min(4, parts.length - i); n >= 1 && !hit; n--) {
      const from = parts[i].a, to = parts[i + n - 1].b, said = text.slice(from, to);
      if (n > 1 && /[.!?,;:\n]/.test(said.replace(/\.(?=\p{L})/gu, ''))) continue; // never across a pause
      const p = plain(said), w = list.find(w => w.heard.has(p)) || list.find(w => plain(w.write) === p) || list.find(w => n <= w.n + 1 && !COMMON.has(p) && !(n > w.n && said.split(/\s+/).every(x => COMMON.has(plain(x)))) && alike(said, w.write));
      if (w) hit = { to, n, write: w.write, own: /[’']s$/i.exec(said)?.[0] || '' };
    }
    if (hit) { out += text.slice(at, parts[i].a) + hit.write + (hit.own && !/[’']s$/i.test(hit.write) ? hit.own : ''); at = hit.to; i += hit.n; } else i++;
  }
  return out + text.slice(at);
}
const COMMON = new Set('a about above after again all also always an and another any anything are around as ask at back bad be because become been before being best better between big both bring but by call came can cannot change check close come could course day did different do does done down during each early email end english enough even every example far fast file find fine first follow for found four from full gave general get give go going good got great group had hand happy hard has have he hello help her here high him his hold home hope house how however idea if important in information inside into is it its just keep kind knew know large last late later least leave left less let letter life like line list little live long look made mail make man many may me mean meeting message might money month more morning most move much must my name near need never new next night no not nothing now number of off office often old on once one only open or order other our out over own page paper part pay people perhaps person phone place plan please point possible problem project put question quick ready real really report right run said same save say school second see seem send sent service set shall she should show side since small so some something soon staff start state still stop such sure system take talk tell ten than thank thanks that the their them then there these they thing think this those thought three through time to today together told tomorrow too took try turn two under until up upon us use very video wait want was water way we week well went were what when where which while who why will wish with without word work world would write wrong year yes yesterday yet you young your'.split(' '));

/** A correction by the user: "staff hold" was heard, "Stavholt" is right. */
function learn(words, heard, write) {
  heard = String(heard).trim().slice(0, 80); write = String(write).trim().slice(0, 80);
  if (!write || !plain(write)) return words;
  const w = words.find(x => x.write === write), h = plain(heard), rest = words.map(x => x.write === write ? x : { ...x, heard: (x.heard || []).filter(y => plain(y) !== h) });
  const add = h && h !== plain(write) ? [heard] : [];
  return w ? rest.map(x => x === w ? { ...x, heard: [...new Set([...(x.heard || []), ...add])].slice(-20) } : x) : [...rest, { write, heard: add }].slice(-500);
}

/** phrases: [{ name, text }]. Only when nothing but the name was said. */
function phrase(text, phrases) { const p = plain(text).replace(/^(type|insert|write|put) /, ''); return p ? phrases.find(x => { const n = plain(x.name); return n && (n === p || n === plain(text)); }) || null : null; }

/** The model writes some times as two numbers: "at 5 30" is 5:30. */
const times = t => String(t).replace(/\b(at|around) (1?\d|2[0-3]) ([0-5]\d)(?=\s*(?:[ap]\.?m\b|[.,!?;:]|$|(?:on|in|to|and|for|or|tomorrow|today|sharp|with)\b))/gi, '$1 $2:$3');

module.exports = { times, fix, learn, phrase, plain, alike, distance };
