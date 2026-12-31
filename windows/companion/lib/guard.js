'use strict';
// A finger on the phone before the laptop uses something private, and the laptop's own guard.
const { EventEmitter } = require('events');
const { sleep } = require('./phone');

const GROUPS = {
  messages: ['threads', 'thread', 'smsCode', 'sendSms', 'contacts', 'calls', 'dial'],
  files: ['files', 'openPhoneFile', 'takeFiles', 'putFiles', 'deleteFiles', 'backupAll'],
  camera: ['control', 'openApp', 'openNote', 'shot', 'record', 'recordMic', 'sound', 'mic', 'camera', 'work'],
};
const groupOf = what => Object.keys(GROUPS).find(g => GROUPS[g].includes(what)) || '';
const GRACE = 5 * 60000, QUIET = 6000;

class Guard extends EventEmitter {
  /** link: to the phone app. open(): puts the question on the phone's screen. */
  constructor({ link, open = async () => {} }) { super(); Object.assign(this, { link, open, asks: Object.keys(GROUPS), given: new Set(), asking: new Map(), no: new Map(), leftAt: 0, waiting: '' }); }

  /** What the phone says that needs a finger. The phone decides, not the laptop. */
  learn(state) { if (!state) return; this.asks = state.asks || []; this.given = new Set(state.given || []); }

  /** Goes on when the user agreed, now or before. */
  async allow(group) {
    if (!group || !this.asks.includes(group) || this.given.has(group)) return;
    if (Date.now() - (this.no.get(group) || 0) < QUIET) throw new Error('Not allowed on the phone.');
    if (!(await this.ask(group))) { this.no.set(group, Date.now()); throw new Error('Not allowed on the phone.'); }
    this.given.add(group);
  }
  /** Several parts of a page may want the same thing at once; that's one question. */
  ask(group) {
    if (this.asking.has(group)) return this.asking.get(group);
    const go = (async () => {
      if (!this.link.open) throw new Error('Sende on the phone isn’t connected yet.');
      this.waiting = group; this.emit('asking', group);
      const answer = this.link.ask('approve', { group }, 70000);
      answer.catch(() => {});
      await Promise.race([sleep(150), answer.catch(() => {})]);
      this.open().catch(() => {});
      return !!(await answer).yes;
    })().finally(() => { this.asking.delete(group); this.waiting = ''; this.emit('asking', ''); });
    this.asking.set(group, go);
    return go;
  }

  left() { this.leftAt = Date.now(); }
  back(state) { if (this.leftAt && Date.now() - this.leftAt > GRACE) this.given.clear(); this.leftAt = 0; this.learn(state); }
  /** The laptop was locked: everything has to be allowed again. */
  forget() { this.given.clear(); if (this.link.open) this.link.ask('revoke').catch(() => {}); }
}

/** The phone rings when the charger is pulled out of the locked laptop. */
class Alarm {
  constructor({ power, on, ring, wait = 5000 }) {
    Object.assign(this, { locked: false, timer: null, ringing: false, on, ring, wait });
    power.on('lock-screen', () => { this.locked = true; });
    power.on('unlock-screen', () => { this.locked = false; this.quiet(); });
    power.on('on-battery', () => { if (!this.locked || !this.on() || this.timer) return; this.timer = setTimeout(() => { this.timer = null; if (!this.locked) return; this.ringing = true; Promise.resolve(this.ring(true)).catch(() => {}); }, this.wait); });
    power.on('on-ac', () => this.quiet());
  }
  quiet() { clearTimeout(this.timer); this.timer = null; if (this.ringing) { this.ringing = false; Promise.resolve(this.ring(false)).catch(() => {}); } }
}

module.exports = { Guard, Alarm, groupOf, GROUPS };
