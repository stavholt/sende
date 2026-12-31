'use strict';
// Everything the window shows and does, without any window code, so it can be tested on its own.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Finder } = require('./find');
const { PhoneLink, PeerLink } = require('./phone');
const { Radio } = require('./nearby');
const { Pairing, PairRequest } = require('./handshake');
const { openRoom } = require('./room');
const { Host } = require('./host');
const { tidy } = require('./names');

const readJson = (f, other) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return other; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };

class Hub extends EventEmitter {
  /** lock/unlock protect the keys of remembered phones on disk (Windows does this per user account). */
  constructor({ data, downloads, name, page, thumb, lock = s => s, unlock = s => s, finder = {}, link = {}, radio = {}, rooms = '' }) {
    super();
    this.files = { settings: path.join(data, 'settings.json'), history: path.join(data, 'history.json') };
    this.settings = { dest: path.join(downloads, 'Sende'), autoSave: true, clientId: crypto.randomBytes(12).toString('hex'), id: crypto.randomUUID(), phones: {}, name: '', visibility: 'mine', everyoneUntil: 0, senderPin: '', autoAccept: true, paired: [], ...readJson(this.files.settings, {}) };
    this.history = readJson(this.files.history, []);
    this.defaultName = name;
    Object.assign(this, { lock, unlock, linkOptions: link, links: new Map(), notes: [], old: [], pin: String(crypto.randomInt(0, 1e6)).padStart(6, '0') });
    this.rooms = rooms; this.room = null; this.peers = new Set(); this.settled = new Set(); this.pairingOut = null;
    const rules = { senderPin: () => this.settings.senderPin, autoAccept: () => this.settings.autoAccept, open: () => this.visibility() === 'everyone', pairKey: id => this.visibility() === 'hidden' ? null : this.mine().find(p => p.id === id)?.key };
    this.host = new Host({ rules, dest: () => this.settings.dest, pin: () => this.pin, name: () => this.name, id: this.settings.id, page, thumb, onDone: t => this.record(t, t.peer), onText: (text, from) => this.note(text, from) });
    // For Sende on other devices: no page and no code, only offers.
    this.sid = crypto.randomBytes(8).toString('hex');
    this.pairing = new Pairing({ id: this.settings.id, name: () => this.name, onPaired: (id, n, key) => this.addPaired(id, n, key) });
    this.inbox = new Host({ rules, inbox: { sid: this.sid, pairing: this.pairing }, dest: () => this.settings.dest, pin: () => '', name: () => this.name, id: this.settings.id, page: Buffer.alloc(0), onDone: t => this.record(t, t.peer), onText: (text, from) => this.note(text, from) });
    for (const h of [this.host, this.inbox]) for (const e of ['ask', 'answer']) h.offers.on(e, o => { if (e === 'ask') this.emit('ask', o); this.emit('change'); });
    this.radio = new Radio({ about: () => ({ sid: this.sid, port: this.inbox.port, visibility: this.inbox.port ? this.visibility() : 'hidden', id: this.settings.id, name: this.name, mine: this.mine() }), ...radio });
    this.radio.on('change', () => this.emit('change'));
    // Phones already known are also asked directly, in case the Wi-Fi blocks calls to everyone.
    this.finder = new Finder({ extra: () => Object.values(this.settings.phones).map(p => p.address).filter(Boolean), ...finder });
    this.finder.on('change', () => { this.greet(); this.emit('change'); });
    // Only someone who saw the code on this screen can lock a box with this key.
    this.codeKey = crypto.randomBytes(16);
    this.met = new Set();
    this.finder.on('scanned', s => setImmediate(() => this.meet(s)));
    this.save();
  }

  async start(port) { this.finder.start(); tidy(this.settings.dest).catch(() => {}); try { await this.host.listen(port); } catch (e) { this.hostError = e.message; } await this.inbox.listen(0).catch(() => {}); this.radio.start(); this.emit('change'); }
  async stop() { this.finder.stop(); this.radio.stop(); this.room?.stop(); for (const l of [...this.links.values(), ...this.peers]) l.close(); await this.inbox.close().catch(() => {}); await this.host.close().catch(() => {}); }

  save() { writeJson(this.files.settings, this.settings); }

  // ---------------------------------------------------------------- this computer, and who may send to it

  get name() { return this.settings.name || this.defaultName; }
  rename(n) { this.settings.name = String(n || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 40); this.save(); this.emit('change'); }

  /** "Everyone" always ends by itself after ten minutes. */
  visibility() { const left = this.settings.everyoneUntil - Date.now(); return left > 0 && left <= 600000 ? 'everyone' : this.settings.visibility === 'hidden' ? 'hidden' : 'mine'; }
  setVisibility(v) { this.settings.everyoneUntil = v === 'everyone' ? Date.now() + 600000 : 0; this.settings.visibility = v === 'hidden' ? 'hidden' : 'mine'; this.save(); this.radio.say(); this.emit('change'); }
  setPin(p) { if (p && !/^\d{4,8}$/.test(p)) throw new Error('Use 4 to 8 digits.'); this.settings.senderPin = p || ''; this.save(); this.emit('change'); }

  /** My own devices, with their keys unlocked. */
  mine() { return this.mineNow ||= this.settings.paired.flatMap(p => { try { return [{ id: p.id, name: p.name, key: Buffer.from(this.unlock(p.key), 'hex') }]; } catch { return []; } }); }
  addPaired(id, name, key) { this.settings.paired = [...this.settings.paired.filter(p => p.id !== id), { id, name, key: this.lock(key.toString('hex')) }].slice(-30); this.mineNow = null; this.save(); this.emit('change'); }
  unpair(id) { this.settings.paired = this.settings.paired.filter(p => p.id !== id); this.mineNow = null; this.save(); this.emit('change'); }

  /** Shows the number at once; the answer comes when both people agreed. */
  async pair(sid) {
    const p = this.radio.list().find(x => x.sid === sid);
    if (!p) throw new Error('That device is no longer there.');
    const l = new PeerLink({ peer: { ...p }, me: { id: this.settings.id, name: this.name } });
    const r = new PairRequest({ id: this.settings.id, name: this.name, call: q => l.call('POST', '/api/pair', q) });
    try { this.pairingOut = { name: p.name, check: await r.begin(), request: r, link: l }; }
    catch (e) { l.close(); throw e.message === 'hidden' ? new Error(`On ${p.name}, choose Everyone under Who can find me, then try again.`) : e; }
    this.emit('change');
  }
  async pairAnswer(yes) {
    const p = this.pairingOut;
    if (!p) return;
    this.pairingOut = null; this.emit('change');
    try {
      if (!yes) { await p.request.cancel(); return; }
      const done = await p.request.finish();
      if (!done) throw new Error(`${p.name} said no.`);
      this.addPaired(done.id, done.name, done.key);
    } finally { p.link.close(); }
  }

  /** Straight to a device that was found nearby. */
  async sendNearby(sid, paths, text) {
    const p = this.radio.list().find(x => x.sid === sid);
    if (!p) throw new Error('That device is no longer there.');
    this.settled.add(p.id);
    let l = [...this.peers].find(x => x.phone.sid === sid && x.phone.mine === p.mine && !x.closed); // paired since then: start afresh
    if (!l) {
      l = new PeerLink({ peer: { ...p }, me: { id: this.settings.id, name: this.name }, pairKey: p.mine ? this.mine().find(m => m.id === p.id)?.key : null, ...this.linkOptions });
      this.peers.add(l);
      l.on('change', () => this.emit('change'));
      l.on('refused', e => { if (e.message === 'hidden') for (const t of l.transfers) if (t.error === 'hidden') t.error = `On ${p.name}, choose Everyone under Who can find me`; this.emit('change'); });
      l.on('done', t => { if (!t.text) this.record(t, p.name); });
    }
    if (text) l.sendText(text);
    if (paths?.length) return l.send(paths);
  }

  // ---------------------------------------------------------------- rooms

  async openRoom(code, create) {
    if (!this.rooms) throw new Error('Rooms are not available yet.');
    this.room?.stop();
    const seen = new Set(), notes = { n: 0 };
    const r = this.room = await openRoom({ server: this.rooms.replace(/^http/, 'ws'), code, create, name: this.name, dest: () => this.settings.dest, onChange: () => {
      if (this.room !== r) return;
      for (const t of [...r.incoming, ...r.outgoing]) if (t.state === 'done' && !seen.has(t)) { seen.add(t); this.record({ id: crypto.randomUUID(), name: t.savedAs || t.name, size: t.size, out: r.outgoing.includes(t), path: t.path || '', already: t.already }, r.peer); }
      while (notes.n < r.notes.length) this.note(r.notes[notes.n++], r.peer);
      const o = r.phase === 'ready' && r.waiting();
      if (o && !o.told) { o.told = true; this.emit('ask', { from: r.peer }); }
      this.emit('change');
    } });
    this.emit('change');
  }
  closeRoom() { this.room?.stop(); this.room = null; this.emit('change'); }

  /** Accept or decline what someone wants to send. */
  answer(id, yes) {
    const r = this.room?.offers.find(o => 'room:' + o.id === id);
    if (r) this.room.answer(r, yes); else { this.host.offers.answer(id, yes); this.inbox.offers.answer(id, yes); }
    this.emit('change');
  }

  note(text, from) { this.notes.unshift({ id: crypto.randomUUID(), text, from, at: Date.now() }); this.notes.length = Math.min(this.notes.length, 50); this.emit('text', { text, from }); this.emit('change'); }

  record(t, peer) {
    if (t.already) return;
    this.history.unshift({ id: t.id, at: Date.now(), name: t.savedAs || path.basename(t.path || t.name), size: t.size, incoming: !t.out, peer, path: t.path || '' });
    this.history.length = Math.min(this.history.length, 500);
    writeJson(this.files.history, this.history);
    this.emit('change');
  }
  forget(id) { this.history = id ? this.history.filter(h => h.id !== id) : []; writeJson(this.files.history, this.history); this.emit('change'); }

  // ---------------------------------------------------------------- phones with the Sende app

  /** Connects to phones it already knows, without asking for a code. */
  greet() {
    for (const p of this.finder.list()) {
      const known = this.settings.phones[p.id];
      if (known && known.key && !known.paused && !this.links.has(p.id)) this.connect(p.id).catch(() => {});
    }
  }

  /** A phone scanned the code: connect to it. The computer dials, so Windows' firewall is never in the way. */
  async meet({ to, box, id }) {
    if (to !== this.sid || this.met.has(box)) return;
    if (this.met.size > 200) this.met.clear();
    this.met.add(box);
    let pin;
    try { const b = Buffer.from(box, 'hex'), c = crypto.createDecipheriv('aes-128-gcm', this.codeKey, b.subarray(0, 12)); c.setAuthTag(b.subarray(-16)); pin = c.update(b.subarray(12, -16), undefined, 'utf8') + c.final('utf8'); } catch { return; }
    if (!/^\d{6}$/.test(pin)) return;
    this.links.get(id)?.close();
    await this.connect(id, pin).then(() => this.emit('met', id)).catch(() => { this.met.delete(box); });
  }
  codeUrl(address) { return `http://${address}:${this.host.port}/?pin=${this.pin}#sende=${this.sid}.${this.codeKey.toString('hex')}`; }

  async connect(id, pin, remember = true) {
    const phone = this.finder.list().find(p => p.id === id);
    if (!phone) throw new Error('The phone is no longer there. Tap Connect a computer on it again.');
    if (this.links.has(id)) return;
    const known = this.settings.phones[id];
    const auth = pin ? { p: pin } : { k: this.unlock(known.key) };
    const l = new PhoneLink({ phone: { ...phone }, auth, clientId: this.settings.clientId, dest: () => this.settings.dest, autoSave: () => this.settings.autoSave, ...this.linkOptions });
    this.links.set(id, l);
    l.on('change', () => this.emit('change'));
    l.on('text', t => this.note(t, l.phone.name));
    l.on('done', t => this.record(t, l.phone.name));
    l.on('closed', () => { this.links.delete(id); this.old = [...l.transfers.map(t => ({ ...t, peer: l.phone.name })), ...this.old].slice(0, 100); this.emit('change'); });
    try {
      await l.connect();
      if (pin && remember) this.settings.phones[id] = { name: l.phone.name, address: phone.address, key: this.lock(await l.remember(this.name)) };
      else if (known) Object.assign(known, { name: l.phone.name, address: phone.address, paused: false });
      this.save();
    } catch (e) {
      l.removeAllListeners('closed'); l.close(); this.links.delete(id);
      // The phone has forgotten this computer: ask for the code again.
      if (e.code === 403 && !pin) { delete this.settings.phones[id]; this.save(); }
      this.emit('change');
      throw e.code === 403 && pin ? new Error("That code isn't right. Check the phone and try again.") : e;
    }
    this.emit('change');
  }

  disconnect(id) { const k = this.settings.phones[id]; if (k) k.paused = true; this.links.get(id)?.close(); this.save(); }
  forgetPhone(id) { delete this.settings.phones[id]; this.links.get(id)?.close(); this.save(); this.emit('change'); }

  // ---------------------------------------------------------------- sending

  givePin(p) { const l = [...this.links.values(), ...this.peers].find(x => x.needsPin); if (l) l.givePin(p); else this.room?.givePin(p); }
  /** Nothing is sent, and nobody has to answer. */
  noPin() { const l = [...this.links.values(), ...this.peers].find(x => x.needsPin); if (l) { for (const t of l.transfers) if (t.asking) l.cancel(t.id); l.needsPin = false; } else this.closeRoom(); this.emit('change'); }

  /** Straight to a linked phone, or onto the page for phones that scan the QR code. */
  async send(paths, to) {
    if (to === 'room' && this.room) return this.room.sendPaths(paths);
    const l = this.links.get(to);
    const n = l ? await l.send(paths) : await this.host.offer(paths);
    this.emit('change');
    return n;
  }
  async sendText(text, to) { if (to === 'room' && this.room) return this.room.sendText(text); const l = this.links.get(to); if (l) await l.sendText(text); else this.host.offerText(text); }

  cancel(id) { for (const h of [this.host, this.inbox]) h.cancel(id); for (const l of [...this.links.values(), ...this.peers]) l.cancel(id); this.emit('change'); }
  retry(id) { for (const l of [...this.links.values(), ...this.peers]) l.retry(id); this.emit('change'); }

  all() {
    return [...[...this.links.values()].flatMap(l => l.transfers.map(t => ({ ...t, peer: l.phone.name, link: true }))), ...[...this.peers].flatMap(l => l.transfers.map(t => ({ ...t, peer: l.phone.name, link: true }))), ...this.inbox.transfers,
      ...(this.room ? [...this.room.incoming, ...this.room.outgoing].map(t => ({ ...t, room: true, id: t.key ||= crypto.randomUUID(), at: t.when ||= Date.now(), out: this.room.outgoing.includes(t), peer: this.room.peer, error: t.declined ? this.room.peer + ' declined' : '', path: t.path || '' })) : []), ...this.host.transfers, ...this.old];
  }

  state() {
    const nearby = this.finder.list().filter(p => !this.links.has(p.id)).map(p => ({ id: p.id, name: p.name, known: !!this.settings.phones[p.id]?.key }));
    const devices = [
      ...[...this.links].map(([id, l]) => ({ id, name: l.phone.name, app: true, online: l.online })),
      ...(this.room && ['ready', 'reconnecting'].includes(this.room.phase) ? [{ id: 'room', name: this.room.peer, app: false, room: true, online: this.room.phase === 'ready' }] : []),
      ...this.host.connected().map(c => ({ id: 'web:' + c.id, name: c.name, app: false, online: true })),
    ];
    const linked = new Set(this.links.keys());
    const o = this.host.offers.waiting() || this.inbox.offers.waiting(), ro = this.room?.phase === 'ready' && this.room.waiting(), pin = [...this.links.values(), ...this.peers].find(l => l.needsPin), pi = this.pairing.waiting();
    const near = this.radio.list().filter(p => !linked.has(p.id));
    return {
      ask: o ? { id: o.id, from: o.from, mine: o.mine, open: o.open, texts: o.texts, files: o.files.slice(0, 50).map(f => ({ name: f.name, size: f.size })), count: o.files.length, size: o.files.reduce((n, f) => n + f.size, 0) } : ro ? { id: 'room:' + ro.id, from: this.room.peer, texts: ro.texts, files: ro.files.slice(0, 50), count: ro.files.length, size: ro.files.reduce((n, f) => n + f.size, 0) } : null,
      pinFor: pin ? { name: pin.phone.name, wrong: !!pin.wrongPin } : this.room?.needsPin ? { name: this.room.peer, wrong: this.room.wrongPin } : null,
      pairIn: pi ? { id: pi.id, name: pi.name, check: pi.check } : null, pairOut: this.pairingOut && { name: this.pairingOut.name, check: this.pairingOut.check },
      near: near.map(({ sid, id, name, mine }) => ({ sid, id, name, mine })), newcomer: near.find(p => !this.settled.has(p.id)) || null,
      sid: this.sid, inboxPort: this.inbox.port,
      visibility: this.visibility(), everyoneLeft: Math.max(0, Math.ceil((this.settings.everyoneUntil - Date.now()) / 60000)), senderPin: this.settings.senderPin, autoAccept: this.settings.autoAccept, mine: this.settings.paired.map(({ id, name }) => ({ id, name })),
      rooms: !!this.rooms, room: this.room && { phase: this.room.phase, why: this.room.why, code: this.room.code, create: this.room.create, check: this.room.check, peer: this.room.peer, url: `${this.rooms}/#${this.room.code}` },
      name: this.name, nearby, devices, pin: this.pin, port: this.host.port, hostError: this.hostError || '',
      transfers: this.all().map(({ id, name, dir, size, bytes, state, error, out, peer, at, path: p, files, link, already, asking, room }) => ({ room: !!room, asking: !!asking, already: !!already, id, name, dir, size, bytes, state, error, out, peer, at, path: p || '', files: files && files.length ? files.length : files || 0, link: !!link })),
      offered: this.host.outbox.map(f => ({ id: f.id, name: f.name, size: f.size, files: f.files ? f.files.length : 0 })),
      waiting: [...this.links.values()].flatMap(l => l.offered.filter(f => !f.done && !l.taking.has(f.id)).map(f => ({ id: f.id, phone: l.phone.id, name: f.name, size: f.size, files: f.files, peer: l.phone.name }))),
      notes: this.notes, history: this.history, dest: this.settings.dest, autoSave: this.settings.autoSave,
      phones: Object.entries(this.settings.phones).map(([id, p]) => ({ id, name: p.name })),
    };
  }
}

module.exports = { Hub };
