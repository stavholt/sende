'use strict';
// What the phone's page "My laptop" does here: talk to type, commands, buttons for the program in front, the pointer,
// the signature, stickers, reminders and automatic rules.
const { fix, learn, phrase, times } = require('./words');
const { understand, program, site } = require('./commands');
const { pick, row, keys } = require('./buttons');
const { Rules, THEN, START, clean } = require('./rules');

const LONGEST = 21 * 60 * 32000, FRESH = 5 * 60000;

class Desk {
  /**
   * hands, voice, link: see there. set, save: the user's settings. words(), phrases(): lists.
   * act(what, ...): Sende's own actions, asking for a finger. direct: the same from the phone in the user's hand, without asking.
   * programs(): [{ name, id }]. launch(program), browse(url). dot(x, y | null). paste(png). card(card), drop(key).
   */
  constructor(o) {
    Object.assign(this, o, { pcm: null, size: 0, last: null, open: false, shown: '', rowNow: row('other'), rules: null, away: true });
    this.rules = new Rules({ get: () => this.set.rules || [], run: (t, arg) => this.begin(t, arg, false) });
    this.hands.on('front', f => { if (f.exe === 'sende.exe') return; this.fits(f); });
    this.hands.on('meeting', on => this.rules.happened(on ? 'meeting' : 'meetingEnd'));
  }
  tell(state, text) { this.link.ask('heard', { state, ...(text === undefined ? {} : { text }) }).catch(() => {}); }

  // ---------------------------------------------------------------- the page on the phone

  page(j) {
    this.open = !!j.open;
    if (!this.open) { this.hands.closePad(); this.dot(null); return; }
    if (j.real) this.hands.openPad(j.w, j.h, text => this.link.ask('padProblem', { text }).catch(() => {})); else this.hands.closePad();
    this.hands.watch(); this.voice.warm(); this.programs().catch(() => {});
    this.shown = ''; this.fits(this.hands.front);
    this.link.ask('starts', { list: START.map(id => ({ id, name: THEN[id] })) }).catch(() => {});
  }
  fits(f) {
    this.rowNow = row(pick(f.exe, f.title), this.set.buttons);
    const now = JSON.stringify(this.rowNow);
    if (!this.open || !this.link.open || now === this.shown) return;
    this.shown = now;
    this.link.ask('row', { name: this.rowNow.name, list: this.rowNow.list.map(x => x.label) }).catch(() => { this.shown = ''; });
  }
  /** The row may have changed while the finger was on its way, so the label has to fit too. */
  button(j) { const b = this.rowNow.list[j.n]; if (!b || b.label !== j.label) return; this.touched(); if (b.action) this.begin(b.action, b.arg, true).catch(e => this.tell('error', e.message)); else if (keys(b.keys)) this.hands.combo(keys(b.keys)); }

  // ---------------------------------------------------------------- talking

  heard(j) {
    if (j.do === 'start') { this.pcm = []; this.size = 0; this.voice.warm(); return; }
    if (j.do === 'sound') { if (!this.pcm || typeof j.pcm !== 'string' || j.pcm.length > 40000) return; const b = Buffer.from(j.pcm, 'base64'); if ((this.size += b.length) <= LONGEST) this.pcm.push(b); return; }
    const all = this.pcm; this.pcm = null;
    if (j.do !== 'end' || !all) return;
    return this.turn = (this.turn || Promise.resolve()).catch(() => {}).then(() => this.write(Buffer.concat(all), j.mode === 'command'));
  }
  async write(pcm, command) {
    this.tell('writing');
    try {
      const { text } = await this.voice.hear(pcm, command || this.set.cleanText !== false);
      if (!text || !/[\p{L}\p{N}]/u.test(text)) return this.tell('done', 'I heard nothing. Hold the button while you speak.');
      const t = times(fix(text, this.words()));
      return command ? await this.command(t) : this.type(phrase(t, this.phrases())?.text ?? t);
    } catch (e) { this.tell('error', e.message); }
  }
  /** Typed where the cursor is. */
  type(text) {
    const f = this.hands.front;
    if (f.high) return this.tell('error', 'The program in front runs as administrator, and Windows doesn’t let Sende type there.');
    // The next sentence doesn't stick to the one before.
    const space = this.fresh() && !/\s$/.test(this.last.typed) && !/^\s/.test(text) ? ' ' : '';
    this.hands.type(space + text);
    this.last = { typed: space + text, text, exe: f.exe, at: Date.now() };
    this.tell('text', text);
  }
  /** Is the last text still the last thing that happened there? */
  fresh() { return !!this.last && this.last.exe === this.hands.front.exe && Date.now() - this.last.at < FRESH; }
  /** The user clicked or typed, so what was written isn't at the cursor any more. */
  touched() { this.last = null; }
  takeBack() { if (!this.fresh()) return false; this.hands.back([...this.last.typed].length); this.last = null; return true; }

  /** A word was corrected on the phone: remembered, and put right on the laptop too if nothing happened since. */
  correct(j) {
    const heard = String(j.heard || '').slice(0, 200), write = String(j.write || '').trim().slice(0, 200);
    if (!heard || !write) return;
    this.setWords(learn(this.words(), heard, write));
    const l = this.last, a = Number(j.from), b = Number(j.to);
    if (!l || l.text.slice(a, b) !== heard) return this.tell('done', `Sende remembers “${write}”.`);
    const text = l.text.slice(0, a) + write + l.text.slice(b), space = l.typed.length > l.text.length ? ' ' : '';
    if (this.takeBack()) { this.hands.type(space + text); this.last = { typed: space + text, text, exe: this.hands.front.exe, at: Date.now() }; this.tell('text', text); }
    else this.tell('done', `Sende remembers “${write}”.`);
  }

  // ---------------------------------------------------------------- commands

  async command(text) {
    const c = understand(text), done = t => this.tell('done', t);
    if (!c) return done(`I don’t know “${text}”. Nothing happened.`);
    const h = this.hands;
    if (c.do === 'deleteThat') return done(this.takeBack() ? 'Deleted' : 'Nothing to delete. You clicked or typed since then.');
    if (c.do !== 'type' && c.do !== 'keys' && c.do !== 'volume') this.touched();
    switch (c.do) {
      case 'keys': this.touched(); h.combo(c.keys); return done(c.label);
      case 'type': if (h.front.high) return this.type(c.text); this.touched(); h.type(c.text); return done(c.label);
      case 'volume': for (let i = 0; i < Math.abs(c.by); i++) h.line('key ' + (c.by > 0 ? 'VolumeUp' : 'VolumeDown')); return done(c.label);
      case 'mute': h.line('key VolumeMute'); return done(c.label);
      case 'lock': h.line('lock'); return done(c.label);
      case 'closeWindow': return done(await h.closeWindow() ? 'Closed' : 'There is no window to close.');
      case 'site': this.browse(c.url); return done('Opening ' + c.label);
      case 'switch': return await h.bring(c.name) ? done('Here is ' + c.name) : this.openNamed(c.name).then(n => done(n ? 'Opening ' + n : `“${c.name}” isn’t open.`));
      case 'open': { const n = await this.openNamed(c.name); return done(n ? 'Opening ' + n : `I didn’t find a program called “${c.name}”.`); }
      case 'camera': await this.begin(c.on ? 'webcam' : 'webcamEnd', '', true); return done(c.label);
      case 'work': await this.begin(c.on ? 'work' : 'workEnd', '', true); return done(c.label);
      case 'act': await this.direct(c.what); return done(c.label);
      case 'remind': return done(this.remind(c.at, c.what));
      default: return done(c.why === 'past' ? 'That time is over already.' : 'When? Say it together, such as “remind me at 5 to call Ali”.');
    }
  }
  async openNamed(name) {
    const s = site(name), p = program(name, await this.programs().catch(() => []));
    if (p) { this.launch(p); return p.name; }
    if (s) { this.browse(s); return name; }
    return '';
  }

  // ---------------------------------------------------------------- everything that can be started

  /** mine: it comes from the phone in the user's hand, so no finger is asked for. */
  async begin(what, arg = '', mine = false) {
    const go = mine ? this.direct : this.act;
    switch (what) {
      case 'quiet': case 'loud': return this.link.ask('quiet', { on: what === 'quiet' });
      case 'backup': return this.backup();
      case 'pause': return this.hands.combo('stop');
      case 'lock': return this.hands.line('lock');
      case 'work': case 'workEnd': return this.is('work') === (what === 'work') ? undefined : go('work');
      case 'webcam': case 'webcamEnd': return this.is('webcam') === (what === 'webcam') ? undefined : go('camera');
      case 'open': { const n = await this.openNamed(arg); if (!n) throw new Error(`I didn’t find a program called “${arg}”.`); return n; }
      case 'phrase': { const p = phrase(arg, this.phrases()); if (!p) throw new Error(`There is no saved phrase called “${arg}”.`); return this.type(p.text); }
      default: throw new Error('Not known');
    }
  }
  sticker(j) { if (START.includes(j.action)) this.begin(j.action, String(j.arg || '').slice(0, 120), true).catch(e => this.card({ key: 'sticker', title: 'That didn’t work', text: e.message })); }

  // ---------------------------------------------------------------- reminders

  remind(at, what) {
    const id = 'r' + at.toString(36) + Math.random().toString(36).slice(2, 7), r = { id, at, what: String(what).slice(0, 200), phone: false };
    this.save({ reminders: [...(this.set.reminders || []), r].slice(-200) });
    this.sync();
    const when = this.when(at);
    this.card({ key: 'new:' + id, title: `Reminder ${when}`, text: r.what, choices: [['Undo', 'no', 'unremind', id]] });
    return `${r.what}, ${when}`;
  }
  when(at) { const d = new Date(at), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), day = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5); return day === 0 ? `today at ${t}` : day === 1 ? `tomorrow at ${t}` : `on ${d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} at ${t}`; }
  unremind(id) { this.save({ reminders: (this.set.reminders || []).filter(r => r.id !== id) }); this.drop('new:' + id); this.drop('due:' + id); if (this.link.open) this.link.ask('unremind', { reminder: id }).catch(() => {}); else this.save({ unremind: [...(this.set.unremind || []), id].slice(-50) }); }
  /** The phone gets what it doesn't know yet. */
  async sync() {
    if (!this.link.open) return;
    for (const id of this.set.unremind || []) await this.link.ask('unremind', { reminder: id }).then(() => this.save({ unremind: (this.set.unremind || []).filter(x => x !== id) }), () => {});
    for (const r of this.set.reminders || []) if (!r.phone && r.at > Date.now()) await this.link.ask('remind', { reminder: r.id, at: r.at, what: r.what }).then(() => this.save({ reminders: this.set.reminders.map(x => x.id === r.id ? { ...x, phone: true } : x) }), () => {});
  }
  /** Every few seconds. */
  tick() {
    const due = (this.set.reminders || []).filter(r => r.at <= Date.now());
    if (due.length) { this.save({ reminders: this.set.reminders.filter(r => r.at > Date.now()) }); for (const r of due) if (r.at > Date.now() - 864e5) this.card({ key: 'due:' + r.id, app: 'Reminder', title: r.what, text: Date.now() - r.at > 120000 ? 'This was ' + this.when(r.at) + '.' : '' }, true); }
    this.rules.tick();
  }

  // ---------------------------------------------------------------- coming and going

  hello() { this.shown = ''; this.pcm = null; this.sync(); clearTimeout(this.leaving); if (this.away) { this.away = false; this.rules.happened('connect'); } }
  /** A short interruption isn't leaving. */
  left() { this.open = false; this.pcm = null; this.hands.closePad(); this.dot(null); clearTimeout(this.leaving); this.leaving = setTimeout(() => { this.away = true; this.rules.happened('leave'); }, 60000); }
  stop() { clearTimeout(this.leaving); this.hands.stop(); this.voice.close(); }
}
module.exports = { Desk, clean };
