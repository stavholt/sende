'use strict';
/** The login code in a message, such as "Your code is 482913", or "". */
const WORDS = /\b(code|otp|pin|passcode|password|verification|verify|token|security)\b|کوڈ|رمز|تصدیق|التحقق|कोड|ओटीपी|kode/i;
function codeIn(text) {
  const t = String(text || '');
  if (!WORDS.test(t)) return '';
  // Not part of a longer number, a price, a date or a phone number.
  const found = [...t.matchAll(/(?<![\d.,:/+-])(?:[A-Z]-)?(\d{3}[ -]\d{3}|\d{4,8})(?![\d.,:/-]*\d)/g)].map(m => ({ code: m[1].replace(/[ -]/g, ''), at: m.index }));
  const near = t.search(WORDS);
  return found.filter(f => !/^(19|20)\d\d$/.test(f.code) || found.length === 1).sort((a, b) => Math.abs(a.at - near) - Math.abs(b.at - near))[0]?.code || '';
}
const hide = (text, code) => code ? String(text).split(code).join('•'.repeat(code.length)).split(code.slice(0, 3) + ' ' + code.slice(3)).join('••• •••').split(code.slice(0, 3) + '-' + code.slice(3)).join('•••-•••') : text;
module.exports = { codeIn, hide };
