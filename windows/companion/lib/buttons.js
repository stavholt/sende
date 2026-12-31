'use strict';
// The row of buttons on the phone that changes with the program in front, and the shortcuts behind them.

const b = (label, keys) => ({ label, keys });
const SETS = {
  slides: { name: 'Slides', list: [b('Back', 'pageup'), b('Next', 'pagedown'), b('Start', 'f5'), b('Black', 'b')] },
  pdf: { name: 'PDF', list: [b('Page up', 'pageup'), b('Page down', 'pagedown'), b('Bigger', 'ctrl+plus'), b('Smaller', 'ctrl+minus')] },
  youtube: { name: 'YouTube', list: [b('−10 s', 'j'), b('Play', 'k'), b('+10 s', 'l'), b('Full', 'f')] },
  video: { name: 'Video', list: [b('Back', 'left'), b('Play', 'space'), b('Forward', 'right'), b('Full', 'f')] },
  zoom: { name: 'Zoom', list: [b('Mute', 'alt+a'), b('Camera', 'alt+v'), b('Share', 'alt+s'), b('Hand', 'alt+y')] },
  teams: { name: 'Teams', list: [b('Mute', 'ctrl+shift+m'), b('Camera', 'ctrl+shift+o'), b('Share', 'ctrl+shift+e'), b('Hand', 'ctrl+shift+k')] },
  meet: { name: 'Meet', list: [b('Mute', 'ctrl+d'), b('Camera', 'ctrl+e'), b('Hand', 'ctrl+alt+h'), b('Chat', 'ctrl+alt+c')] },
  browser: { name: 'Browser', list: [b('Back', 'alt+left'), b('New tab', 'ctrl+t'), b('Close tab', 'ctrl+w'), b('Next tab', 'ctrl+tab')] },
  other: { name: 'Everything else', list: [b('Undo', 'ctrl+z'), b('Copy', 'ctrl+c'), b('Paste', 'ctrl+v'), b('Windows', 'win+tab')] },
};
const BROWSERS = /^(chrome|msedge|firefox|brave|opera|vivaldi|arc)\.exe$/;

/** Which row fits the program in front. */
function pick(exe, title = '') {
  if (exe === 'powerpnt.exe' || (BROWSERS.test(exe) && /google slides/i.test(title))) return 'slides';
  if (exe === 'zoom.exe') return 'zoom';
  if (/^(ms-)?teams\.exe$/.test(exe)) return 'teams';
  if (/^(vlc|mpc-hc64|mpc-be64|microsoft\.media\.player|video\.ui|potplayermini64)\.exe$/.test(exe)) return 'video';
  if (/^(acrobat|acrord32|foxitpdfreader|sumatrapdf)\.exe$/.test(exe)) return 'pdf';
  if (BROWSERS.test(exe)) return /^meet( –| -|$)|google meet/i.test(title) ? 'meet' : /\byoutube\b/i.test(title) ? 'youtube' : /\.pdf\b/i.test(title) ? 'pdf' : 'browser';
  return 'other';
}
const NAMED = ['ctrl', 'shift', 'alt', 'win', 'tab', 'enter', 'esc', 'space', 'back', 'del', 'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown', 'play', 'next', 'previous', 'stop', 'plus', 'minus', '.'];
/** "Ctrl + Shift + M" as the helper wants it, or '' if it isn't a shortcut. Alt+F4 and locking away the keyboard aren't for one tap. */
function keys(text) {
  const k = String(text).toLowerCase().replace(/\s/g, '').split('+').filter(Boolean).map(x => ({ control: 'ctrl', escape: 'esc', delete: 'del', backspace: 'back', windows: 'win', return: 'enter' })[x] || x);
  if (!k.length || k.length > 4 || !k.every(x => NAMED.includes(x) || /^[a-z0-9]$/.test(x) || /^f([1-9]|1[0-2])$/.test(x)) || new Set(k).size !== k.length) return '';
  return k.join('+') === 'alt+f4' || k.every(x => ['ctrl', 'shift', 'alt'].includes(x)) ? '' : k.join('+');
}
/** The user's changes over the ready-made ones: { zoom: [{ label, keys | action }] }. */
function row(set, own = {}) { const s = SETS[set] ? set : 'other'; return { set: s, name: SETS[s].name, list: (own[s] || SETS[s].list).slice(0, 4) }; }

module.exports = { SETS, pick, keys, row };
