'use strict';
// "Here is what I'd like to send." Nothing is saved until the person accepts. Same rules as Offers.kt.
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GIVE_UP_MS = 12000, MAX_DECLINES = 3;

class Offers extends EventEmitter {
  constructor() { super(); this.list = []; this.declines = new Map(); }

  /** o: { client, from, mine, files: [{dir,name,size,key}], texts, open }. who: the sender's address. */
  add(o, who, accept) {
    if (this.list.filter(x => x.answer === 'PENDING').length >= 8) { const e = new Error('Too many are asking at once. Try again in a moment.'); e.code = 429; throw e; }
    const offer = { texts: 0, open: false, ...o, id: crypto.randomBytes(16).toString('hex'), answer: 'PENDING', seen: Date.now(), at: Date.now(), who };
    offer.keys = new Set(offer.files.map(f => f.key));
    this.list.push(offer);
    if (accept) this.settle(offer, 'ACCEPTED');
    else if ((this.declines.get(who) || 0) >= MAX_DECLINES) this.settle(offer, 'DECLINED');
    else this.emit('ask', offer);
    return offer;
  }

  find(id) { return this.list.find(o => o.id === id); }
  covers(o, key) { return o.open || o.keys.has(key); }

  /** The one to show now. A sender that went away isn't waiting any more. */
  waiting() {
    for (const o of this.list) if (o.answer === 'PENDING' && Date.now() - o.seen > GIVE_UP_MS) this.settle(o, 'GONE');
    return this.list.find(o => o.answer === 'PENDING');
  }

  answer(id, yes) {
    const o = this.find(id);
    if (!o || o.answer !== 'PENDING') return;
    if (yes) this.declines.delete(o.who); else this.declines.set(o.who, (this.declines.get(o.who) || 0) + 1);
    this.settle(o, yes ? 'ACCEPTED' : 'DECLINED');
  }
  gone(id) { const o = this.find(id); if (o && o.answer === 'PENDING') this.settle(o, 'GONE'); }
  settle(o, a) { o.answer = a; this.emit('answer', o); }

  async wait(o, ms) {
    const end = Date.now() + ms;
    while (o.answer === 'PENDING' && Date.now() < end) { o.seen = Date.now(); await new Promise(r => setTimeout(r, 150)); }
    return o.answer;
  }
}

module.exports = { Offers };
