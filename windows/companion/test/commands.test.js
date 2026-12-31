'use strict';
const test = require('node:test'), assert = require('node:assert');
const { understand, program, site } = require('../lib/commands'), { pick, keys, row, SETS } = require('../lib/buttons');
const u = t => { const r = understand(t, new Date(2026, 11, 31, 14, 0)); return r && (r.keys || r.do + (r.name ? ':' + r.name : r.url ? ':' + r.url : r.what ? ':' + r.what : r.on !== undefined ? ':' + r.on : '')); };
test('commands in different words', () => {
  for (const [t, w] of [['Open Chrome.', 'open:chrome'], ['Please open Microsoft Word', 'open:microsoft word'], ['Open the calculator app.', 'open:calculator'], ['Switch to Excel.', 'switch:excel'], ['New line.', 'enter'], ['Delete that.', 'deleteThat'], ['Undo that', 'ctrl+z'], ['Next slide!', 'pagedown'], ['Previous slide', 'pageup'], ['Volume up', 'volume'], ['Mute.', 'mute'], ['Pause the music', 'play'], ['Lock my laptop.', 'lock'], ['Turn on the webcam', 'camera:true'], ['Stop the camera', 'camera:false'], ['Work mode', 'work:true'], ['Close the window.', 'closeWindow'], ['Open bbc dot com', 'site:https://bbc.com'], ['Go to stavholt.com.', 'site:https://stavholt.com'], ['Search for red cars', 'site:https://www.google.com/search?q=red%20cars'], ['Remind me at 5 to call Ali', 'remind:Call Ali'], ['Remind me to call Ali', 'askTime:Call Ali'], ['Take a screenshot', 'act:shot']]) assert.equal(u(t), w, t);
});
test('what isn’t a command does nothing', () => { for (const t of ['', 'Delete all my files', 'Shut down the computer', 'Send a message to Ali', 'I think we should open the door later and', 'Format the disk', 'Call Ali', 'Delete the folder']) { const r = u(t); assert.ok(r === null || /^(open|switch)/.test(r), t + ' ' + r); } assert.equal(u('Delete all my files'), null); assert.equal(u('Shut down the computer'), null); assert.equal(u('Send a message to Ali'), null); });
test('programs from the Start menu', () => {
  const all = ['Google Chrome', 'Word', 'WordPad', 'Excel', 'Adobe Premiere Pro 2026', 'Uninstall Zoom', 'Zoom Workplace', 'Calculator', 'Visual Studio Code', 'PowerPoint'].map(name => ({ name }));
  for (const [n, w] of [['chrome', 'Google Chrome'], ['word', 'Word'], ['premiere pro', 'Adobe Premiere Pro 2026'], ['zoom', 'Zoom Workplace'], ['power point', 'PowerPoint'], ['photoshop', undefined], ['o', undefined]]) assert.equal(program(n, all)?.name, w, n);
  assert.equal(site('YouTube'), 'https://www.youtube.com'); assert.equal(site('nothing'), '');
});
test('the row fits the program', () => {
  for (const [e, t, w] of [['powerpnt.exe', '', 'slides'], ['chrome.exe', 'Meet - abc-defg-hij - Google Chrome', 'meet'], ['chrome.exe', 'Song - YouTube - Google Chrome', 'youtube'], ['msedge.exe', 'News', 'browser'], ['chrome.exe', 'Nice to meet you - Blog', 'browser'], ['zoom.exe', 'Zoom Meeting', 'zoom'], ['ms-teams.exe', '', 'teams'], ['winword.exe', '', 'other'], ['?', '', 'other']]) assert.equal(pick(e, t), w, e + ' ' + t);
  for (const s of Object.values(SETS)) for (const x of s.list) assert.equal(keys(x.keys), x.keys, x.label);
  assert.equal(keys('Ctrl + Shift + M'), 'ctrl+shift+m'); for (const bad of ['', 'ctrl', 'alt+f4', 'hello', 'ctrl+ctrl', 'a+b+c+d+e', 'f13']) assert.equal(keys(bad), '');
  assert.equal(row('zoom', { zoom: [{ label: 'X', keys: 'a' }] }).list[0].label, 'X'); assert.equal(row('nope').set, 'other');
});
