'use strict';
// "When this happens, do that." All rules are off until the user switches one on.

const WHEN = { meeting: 'A meeting starts (microphone or camera in use)', meetingEnd: 'A meeting ends', connect: 'The phone connects', leave: 'The phone leaves', charger: 'The charger is connected', battery: 'The charger is taken out', time: 'Every day at' };
const THEN = { quiet: 'Phone on Do not disturb', loud: 'Phone off Do not disturb', backup: 'Copy new photos', pause: 'Stop the music', work: 'Work mode on', workEnd: 'Work mode off', webcam: 'Webcam on', webcamEnd: 'Webcam off', lock: 'Lock the laptop', open: 'Open a program', phrase: 'Type a saved phrase' };
/** What a sticker or a button can start. */
const START = ['work', 'workEnd', 'webcam', 'webcamEnd', 'quiet', 'loud', 'backup', 'pause', 'lock', 'open', 'phrase'];
const READY = [
  { id: 'r-meeting', when: 'meeting', then: ['quiet'], back: true }, { id: 'r-photos', when: 'connect', then: ['backup'] }, { id: 'r-music', when: 'leave', then: ['pause'] }, { id: 'r-work', when: 'time', at: '09:00', then: ['work'] },
];

const good = r => r && WHEN[r.when] && (r.when !== 'time' || /^([01]\d|2[0-3]):[0-5]\d$/.test(r.at || '')) && Array.isArray(r.then) && r.then.length > 0 && r.then.length <= 5 && r.then.every(t => THEN[t]);
/** Only what's known, whatever the window or an old file says. */
function clean(list) { return (Array.isArray(list) ? list : []).filter(good).slice(0, 40).map(r => ({ id: String(r.id || Math.random().toString(36).slice(2)).slice(0, 30), on: !!r.on, when: r.when, then: r.then, ...(r.when === 'time' ? { at: r.at } : {}), ...(r.back ? { back: true } : {}), ...(r.arg ? { arg: String(r.arg).slice(0, 120) } : {}) })); }

class Rules {
  /** get(): the rules. run(action, arg): does one thing. */
  constructor({ get, run, now = () => new Date() }) { Object.assign(this, { get, run, now, last: '', did: new Set() }); }
  async happened(when) {
    for (const r of this.get()) if (r.on && r.when === when) { for (const t of r.then) await Promise.resolve(this.run(t, r.arg)).catch(() => {}); if (r.back) this.did.add(r.id); }
    // "And back again": only what a rule switched on itself.
    if (when === 'meetingEnd') for (const r of this.get()) if (r.when === 'meeting' && this.did.delete(r.id)) for (const t of r.then) if (BACK[t]) await Promise.resolve(this.run(BACK[t], r.arg)).catch(() => {});
  }
  /** Called every few seconds. A laptop that slept through nine o'clock does it within ten minutes after, or not at all. */
  tick() {
    const d = this.now(), day = d.toDateString();
    for (const r of this.get()) {
      if (!r.on || r.when !== 'time') continue;
      const [h, m] = r.at.split(':').map(Number), late = d.getHours() * 60 + d.getMinutes() - h * 60 - m, key = `${r.id} ${r.at} ${day}`;
      if (late >= 0 && late < 10 && !this.did.has(key)) { this.did.add(key); for (const t of r.then) Promise.resolve(this.run(t, r.arg)).catch(() => {}); }
    }
  }
}
const BACK = { quiet: 'loud', work: 'workEnd', webcam: 'webcamEnd' };
module.exports = { Rules, WHEN, THEN, START, READY, clean };
