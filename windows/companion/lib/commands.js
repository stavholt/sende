'use strict';
// What can be said after pressing Command. Everything else is shown and nothing happens.
const { plain } = require('./words');
const { parse } = require('./remind');

const SITES = { youtube: 'https://www.youtube.com', gmail: 'https://mail.google.com', 'google': 'https://www.google.com', 'google drive': 'https://drive.google.com', drive: 'https://drive.google.com', 'google docs': 'https://docs.google.com', 'google sheets': 'https://sheets.google.com', 'google slides': 'https://slides.google.com', 'google maps': 'https://maps.google.com', maps: 'https://maps.google.com', 'google calendar': 'https://calendar.google.com', meet: 'https://meet.google.com', 'google meet': 'https://meet.google.com', 'whatsapp web': 'https://web.whatsapp.com', facebook: 'https://www.facebook.com', instagram: 'https://www.instagram.com', linkedin: 'https://www.linkedin.com', twitter: 'https://x.com', claude: 'https://claude.ai', chatgpt: 'https://chatgpt.com', github: 'https://github.com', canva: 'https://www.canva.com', wikipedia: 'https://www.wikipedia.org', netflix: 'https://www.netflix.com' };

const K = (keys, label) => ({ do: 'keys', keys, label });
/** Said in any of these ways: [pattern, what]. Whole sentences only, so half a command never does something else. */
const LIST = [
  [/^(new|next) line$/, K('enter', 'New line')], [/^new paragraph$/, { do: 'type', text: '\n\n', label: 'New paragraph' }], [/^((press|hit) )?enter$|^(send|submit)( it| this| that)?$/, K('enter', 'Enter')],
  [/^(delete|remove|scratch|erase) (that|this|it|the last( one| text| sentence)?)$/, { do: 'deleteThat', label: 'Delete that' }], [/^undo( that| this| it)?$/, K('ctrl+z', 'Undo')], [/^redo( that| this| it)?$/, K('ctrl+y', 'Redo')],
  [/^select (all|everything)$/, K('ctrl+a', 'Select all')], [/^copy( that| this| it)?$/, K('ctrl+c', 'Copy')], [/^cut( that| this| it)?$/, K('ctrl+x', 'Cut')], [/^paste( that| this| it)?$/, K('ctrl+v', 'Paste')], [/^save( that| this| it| the file| the document)?$/, K('ctrl+s', 'Save')], [/^(bold|make (it|that) bold)$/, K('ctrl+b', 'Bold')],
  [/^(scroll|page|go) down$/, K('pagedown', 'Down')], [/^(scroll|page|go) up$/, K('pageup', 'Up')], [/^(go |scroll )?to the (top|start|beginning)$/, K('ctrl+home', 'To the top')], [/^(go |scroll )?to the (bottom|end)$/, K('ctrl+end', 'To the end')],
  [/^(next|forward)( slide| page)?$/, K('pagedown', 'Next')], [/^(previous|last|back)( slide| page)$/, K('pageup', 'Previous')], [/^go back$/, K('alt+left', 'Back')], [/^start (the )?(slide show|slideshow|slides|presentation)$/, K('f5', 'Start the slides')], [/^(end|stop|close) (the )?(slide show|slideshow|slides|presentation)$/, K('esc', 'End the slides')],
  [/^(turn (the )?)?volume up$|^(turn it up|louder)$/, { do: 'volume', by: 4, label: 'Louder' }], [/^(turn (the )?)?volume down$|^(turn it down|quieter|softer)$/, { do: 'volume', by: -4, label: 'Quieter' }], [/^(un)?mute( the)?( sound| volume| laptop| computer)?$/, { do: 'mute', label: 'Sound on or off' }],
  [/^(play|pause|resume)( the)?( music| song| video)?$|^stop( the)? (music|song|video)$/, K('play', 'Play or pause')], [/^(next|skip)( the| this)? (song|track)$/, K('next', 'Next song')], [/^(previous|last) (song|track)$/, K('previous', 'Previous song')],
  [/^new tab$/, K('ctrl+t', 'New tab')], [/^close( the| this)? tab$/, K('ctrl+w', 'Close tab')], [/^full ?screen$/, K('f11', 'Full screen')], [/^refresh|^reload( the page)?$/, K('f5', 'Reload')],
  [/^close( the| this)? (window|program|app)$/, { do: 'closeWindow', label: 'Close the window' }], [/^(show|go to)( the| my)? desktop$|^minimi[sz]e (everything|all)$/, K('win+d', 'Desktop')], [/^show( all)?( my| the)? windows$/, K('win+tab', 'All windows')],
  [/^(take (a )?)?(phone )?screenshot( of (the|my) phone)?$/, { do: 'act', what: 'shot', label: 'Phone screenshot' }], [/^(start|open|turn on|switch on)( the| my)? (webcam|camera)$/, { do: 'camera', on: true, label: 'Webcam on' }], [/^(stop|close|turn off|switch off|end)( the| my)? (webcam|camera)$/, { do: 'camera', on: false, label: 'Webcam off' }],
  [/^lock( the| my| this)?( laptop| computer| pc| screen| windows)?$/, { do: 'lock', label: 'Lock the laptop' }], [/^(start |begin |turn on )?work mode( on)?$/, { do: 'work', on: true, label: 'Work mode' }], [/^(stop|end|turn off) work mode$|^work mode off$/, { do: 'work', on: false, label: 'End work mode' }], [/^(find|ring) my phone$/, { do: 'act', what: 'find', label: 'Find my phone' }],
];

/** { do, label, ... }, { ask, what } for a reminder without a time, or null. */
function understand(text, now) {
  const r = parse(text, now);
  if (r) return r.at ? { do: 'remind', at: r.at, what: r.what, label: 'Reminder' } : { do: 'askTime', why: r.ask, what: r.what ? r.what[0].toUpperCase() + r.what.slice(1) : '', label: 'Reminder' };
  // "Example.com" keeps its dot, everything else loses its signs.
  const raw = String(text).trim().replace(/[.!?]+$/, ''), p = plain(raw).replace(/^(please|can you|could you|ok|okay|now)\s+/g, '').replace(/\s+(please|now)$/g, '');
  if (!p) return null;
  for (const [re, what] of LIST) if (re.test(p)) return { ...what };
  let m;
  if ((m = raw.match(/^(?:please )?(?:open|go to|visit|launch) (?:the )?(?:website |site |page )?((?:[a-z0-9-]+\s?(?:\.|\bdot\b)\s?)+[a-z]{2,12})$/i))) { const host = m[1].toLowerCase().replace(/\s?\bdot\b\s?/g, '.').replace(/\s/g, ''); return { do: 'site', url: 'https://' + host, label: host }; }
  if ((m = p.match(/^(?:switch|change|go|jump) to (?:the )?(.+?)(?: window| app| program)?$/))) return { do: 'switch', name: m[1], label: m[1] };
  if ((m = p.match(/^(?:open|start|launch|run) (?:the |up )?(.+?)(?: app| program| website)?$/))) return { do: 'open', name: m[1], label: m[1] };
  if ((m = raw.match(/^(?:please )?(?:search|google|look up)(?: (?:for|google for|the web for))? (.+)$/i))) return { do: 'site', url: 'https://www.google.com/search?q=' + encodeURIComponent(m[1]), label: m[1] };
  return null;
}

/** The program that was meant, from the Start menu's names. Better none than a wrong one. */
function program(name, all) {
  const n = plain(name), words = n.split(' ');
  const score = a => { const x = plain(a.name); return x === n ? 0 : x.startsWith(n + ' ') ? 1 : x.split(' ').some((_, i, l) => l.slice(i, i + words.length).join(' ') === n) ? 2 : x.replace(/ /g, '') === n.replace(/ /g, '') ? 1 : 9; };
  const best = all.filter(a => !/uninstall|readme|help|website|release notes|documentation/i.test(a.name)).map(a => [score(a), a.name.length, a]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
  return best && best[0] < 9 ? best[2] : null;
}
const site = name => SITES[plain(name)] || '';

module.exports = { understand, program, site, LIST };
