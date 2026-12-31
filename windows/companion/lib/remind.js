'use strict';
// "Remind me at 5 to call Ali", "in 20 minutes", "tomorrow at half past nine". Gives { at, what } or { ask } when the time is missing.

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], W = Object.keys(NUM).join('|');
const num = s => { s = String(s).trim().toLowerCase(); if (/^\d+(\.\d+)?$/.test(s)) return Number(s); const [a, b] = s.split(/[\s-]+/); return (NUM[a] ?? NaN) + (b ? NUM[b] ?? NaN : 0); };
const N = `\\d+(?:\\.\\d+)?|(?:twenty|thirty|forty|fifty)[\\s-](?:one|two|three|four|five|six|seven|eight|nine)|${W}`;

function parse(text, now = new Date()) {
  let t = ` ${String(text).replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim()} `;
  const lead = t.match(/^ (?:please )?(?:remind me|set (?:a |an )?(?:reminder|alarm|timer)|reminder|wake me(?: up)?)\b[ ,:]*/i);
  if (!lead) return null;
  t = ' ' + t.slice(lead[0].length);
  const take = re => { const m = t.match(re); if (m) t = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length); return m; };
  let at = null, day = null, part = '', m;
  // Longest first: "an hour and a half" before "an hour".
  if ((m = take(new RegExp(`\\b(?:in|for|after) (${N}) hours? and (?:a half|(${N}) minutes?)\\b`, 'i')))) at = +now + (num(m[1]) * 60 + (m[2] ? num(m[2]) : 30)) * 60000;
  else if ((m = take(/\b(?:in|for|after) half an hour\b/i))) at = +now + 30 * 60000;
  else if ((m = take(new RegExp(`\\b(?:in|for|after) (${N}) and a half hours?\\b`, 'i')))) at = +now + (num(m[1]) + 0.5) * 3600000;
  else if ((m = take(new RegExp(`\\b(?:in|for|after) (?:about )?(${N}) (second|minute|min|hour|day|week)s?\\b(?!['’])`, 'i')))) {
    const n = num(m[1]), u = m[2].toLowerCase();
    if (u === 'day' || u === 'week') { day = new Date(now); day.setDate(day.getDate() + Math.round(n * (u === 'week' ? 7 : 1))); }
    else at = +now + n * { second: 1000, minute: 60000, min: 60000, hour: 3600000 }[u];
  }
  if (at === null) {
    if (!day && (m = take(/\b(?:the )?day after tomorrow\b/i))) { day = new Date(now); day.setDate(day.getDate() + 2); }
    if (!day && (m = take(/\btomorrow\b/i))) { day = new Date(now); day.setDate(day.getDate() + 1); }
    if (!day && (m = take(/\b(?:today|tonight)\b/i))) { day = new Date(now); if (/night/i.test(m[0])) part = 'evening'; }
    if (!day && (m = take(new RegExp(`\\b(?:on |next |this )*(${DAYS.join('|')})\\b`, 'i')))) { day = new Date(now); day.setDate(day.getDate() + ((DAYS.indexOf(m[1].toLowerCase()) - day.getDay() + 7) % 7 || 7)); }
    if ((m = take(/\b(?:in the |this )?(morning|afternoon|evening|night)\b/i))) part ||= m[1].toLowerCase() === 'night' ? 'evening' : m[1].toLowerCase();
    let h = null, min = 0, ap = '';
    const AP = '(?:\\s*([ap])\\.?\\s?m\\b\\.?)?';
    if ((m = take(new RegExp(`\\b(?:at )?(half|quarter|${N})(?: minutes?)? (past|after|to|before) (${N})${AP}`, 'i')))) { const q = { half: 30, quarter: 15 }[m[1].toLowerCase()] ?? num(m[1]); h = num(m[3]); if (/to|before/i.test(m[2])) { h--; min = 60 - q; } else min = q; ap = m[4] || ''; }
    else if ((m = take(new RegExp(`\\b(?:at )?(\\d{1,2})[:.](\\d{2})${AP}`, 'i')))) { h = +m[1]; min = +m[2]; ap = m[3] || ''; }
    else if ((m = take(/\b(?:at )?(noon|midday|midnight)\b/i))) { h = /mid ?night/i.test(m[1]) ? 24 : 12; ap = 'set'; }
    else if ((m = take(new RegExp(`\\bat (${N})(?: (thirty|fifteen|forty[\\s-]five|o'?clock))?${AP}`, 'i'))) || (m = take(new RegExp(`\\b(${N})(?: (thirty|fifteen|forty[\\s-]five|o'?clock))?\\s*([ap])\\.?\\s?m\\b\\.?`, 'i')))) { h = num(m[1]); min = { thirty: 30, fifteen: 15 }[m[2]?.toLowerCase()] ?? (/^forty/i.test(m[2] || '') ? 45 : 0); ap = m[3] || ''; }
    if (h !== null) {
      if (!(h >= 0 && h <= 24 && min >= 0 && min < 60)) return { ask: 'time' };
      ap = ap.toLowerCase();
      const clear = ap === 'set' || h > 12 || h === 0;
      if (ap === 'p' && h < 12) h += 12; else if (ap === 'a' && h === 12) h = 0; else if (!ap && !clear && /afternoon|evening/.test(part) && h < 12) h += 12;
      const d = new Date(day || now); d.setHours(h, min, 0, 0);
      // "At 5" means the next five o'clock. For another day, the hours someone is awake.
      if (!day && !ap && !clear && !part) { while (d <= now) d.setHours(d.getHours() + 12); }
      else if (!day && d <= now) d.setDate(d.getDate() + 1);
      else if (day && !ap && !clear && !part && h < 7) d.setHours(d.getHours() + 12);
      at = +d;
    } else if (day || part) { const d = new Date(day || now); d.setHours({ morning: 9, afternoon: 14, evening: 19 }[part] || 9, 0, 0, 0); if (d <= now) d.setDate(d.getDate() + 1); at = +d; }
  }
  const what = t.replace(/\s+/g, ' ').replace(/^[\s,.:]*(?:(?:to|that|about|for|and)\s+)+(?=\S)/i, '').replace(/\s+(?:at|on|in|for)[\s.,]*$/i, '').replace(/^[\s,.]+|[\s,.!?]+$/g, '').trim();
  if (at === null || !Number.isFinite(at)) return { ask: 'time', what };
  if (at <= +now) return { ask: 'past', what };
  return { at: Math.round(at / 1000) * 1000, what: what ? what[0].toUpperCase() + what.slice(1) : 'Reminder' };
}
module.exports = { parse };
