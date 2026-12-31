'use strict';
const test = require('node:test'), assert = require('node:assert');
const { fix, learn, phrase, alike } = require('../lib/words'), { parse } = require('../lib/remind');
const W = [{ write: 'Stavholt', heard: [] }, { write: 'BlueFX', heard: ['blue effects'] }, { write: 'Marisol', heard: [] }, { write: 'Pixel 10 Pro', heard: [] }, { write: 'Helsinki', heard: [] }];
test('own names replace what sounds like them', () => {
  for (const [a, b] of [['I work at Stav Holt.', 'I work at Stavholt.'], ['Please ask Stavhold about it', 'Please ask Stavholt about it'], ['The blue effects team is here.', 'The BlueFX team is here.'], ['Send it to Marisole, please.', 'Send it to Marisol, please.'], ['stavholt’s offer', 'Stavholt’s offer'], ['We fly to Helsinky tomorrow', 'We fly to Helsinki tomorrow']]) assert.equal(fix(a, W), b);
});
test('ordinary sentences stay as they are', () => {
  for (const s of ['The staff will hold the meeting at ten.', 'She had a shade of red. Hold it.', 'Please read this and spark a new idea.', 'A blue sky has many effects.', 'I should have started it already.', 'We have to stop the vote. Right?', 'Can you check the file, please?', '']) assert.equal(fix(s, W), s);
});
test('a correction is learned, and can be corrected again', () => {
  let w = learn([], 'staff halt', 'Stavholt'); assert.equal(fix('Call staff halt now', w), 'Call Stavholt now');
  w = learn(w, 'staff halt', 'Staff Hall'); assert.equal(fix('Call staff halt now', w), 'Call Staff Hall now'); assert.equal(w.length, 2);
  assert.deepEqual(learn(w, 'x', '  '), w);
});
test('short words have to be exact', () => { assert.ok(!alike('and', 'Ali')); assert.ok(!alike('all', 'Ali')); assert.ok(alike('ali', 'Ali')); });
test('phrases only when nothing else is said', () => {
  const p = [{ name: 'My address', text: 'Street 1' }]; assert.equal(phrase('My address.', p).text, 'Street 1'); assert.equal(phrase('Insert my address', p).text, 'Street 1'); assert.equal(phrase('My address is new', p), null); assert.equal(phrase('', p), null);
});
test('reminders', () => {
  const now = new Date(2026, 11, 31, 14, 20), f = (s, what, ...d) => { const r = parse(s, now); assert.ok(r?.at, s + ' ' + JSON.stringify(r)); assert.equal(new Date(r.at).toString(), new Date(...d).toString(), s); assert.equal(r.what, what, s); };
  f('Remind me at 5 to call Ali.', 'Call Ali', 2026, 11, 31, 17, 0); f('remind me in 20 minutes to check the oven', 'Check the oven', 2026, 11, 31, 14, 40); f('Remind me tomorrow at 9 to send the report', 'Send the report', 2027, 0, 1, 9, 0);
  f('Remind me to call Ali at 5:30 pm', 'Call Ali', 2026, 11, 31, 17, 30); f('remind me at half past nine about the meeting', 'The meeting', 2026, 11, 31, 21, 30); f('Remind me in an hour and a half', 'Reminder', 2026, 11, 31, 15, 50);
  f('Remind me on Monday morning to pay the rent', 'Pay the rent', 2027, 0, 4, 9, 0); f('set a reminder for tomorrow at 3 to pick up the kids', 'Pick up the kids', 2027, 0, 1, 15, 0); f('Remind me at 2 to leave', 'Leave', 2027, 0, 1, 2, 0);
  f('Remind me at quarter to six p.m. to go', 'Go', 2026, 11, 31, 17, 45); f('remind me in twenty five minutes', 'Reminder', 2026, 11, 31, 14, 45); f('Remind me tonight to lock the door', 'Lock the door', 2026, 11, 31, 19, 0); f('Remind me at noon to eat', 'Eat', 2027, 0, 1, 12, 0); f('Remind me at 11 a.m. to eat', 'Eat', 2027, 0, 1, 11, 0); f('Remind me at 16:05 to stretch', 'Stretch', 2026, 11, 31, 16, 5); f('Remind me in two days to call', 'Call', 2027, 0, 2, 9, 0);
  assert.equal(parse('Remind me to call Ali', now).ask, 'time'); assert.equal(parse('What a day', now), null); assert.equal(parse('Remind me at 45 to go', now).ask, 'time');
});
test('times are written as times', () => { const { times } = require('../lib/words'); for (const [a, b] of [['Come at 5 30.', 'Come at 5:30.'], ['at 5 30 p.m. please', 'at 5:30 p.m. please'], ['around 11 15 tomorrow', 'around 11:15 tomorrow'], ['At 5 30 people came', 'At 5 30 people came'], ['at 5 90.', 'at 5 90.'], ['Room 5 30.', 'Room 5 30.']]) assert.equal(times(a), b); });
