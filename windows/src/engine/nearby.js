'use strict';
// Says "I'm here" to the Wi-Fi and listens for other Sende devices doing the same. Same language as Nearby.kt.
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { hmac } = require('./handshake');
const { PORT, broadcastAddresses } = require('./find');

const ID = /^[A-Za-z0-9-]{8,64}$/;
const mark = (key, sid, port) => hmac(key, `here|${sid}|${port}`).slice(0, 16);

/** With "mine" no name is sent, only marks that my own devices recognise. mine: [{id,name,key}] */
function make({ sid, port, visibility, id, name, mine }) {
  if (visibility === 'hidden' || (visibility === 'mine' && !mine.length)) return null;
  const j = { sende: 2, sid, port };
  if (visibility === 'everyone') Object.assign(j, { id, name });
  if (mine.length) j.marks = mine.slice(0, 30).map(p => mark(p.key, sid, port));
  return Buffer.from(JSON.stringify(j));
}

function read(data, from, mySid, mine) {
  if (data.length > 1400) return null;
  let j;
  try { j = JSON.parse(data.toString('utf8')); } catch { return null; }
  if (!j || j.sende !== 2 || j.sid === mySid || !ID.test(j.sid) || !Number.isInteger(j.port) || j.port < 1 || j.port > 65535) return null;
  const marks = Array.isArray(j.marks) ? j.marks.slice(0, 30) : [];
  const own = mine.find(p => marks.includes(mark(p.key, j.sid, j.port)));
  if (own) return { sid: j.sid, id: own.id, name: own.name, address: from, port: j.port, mine: true };
  const name = String(j.name || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 40);
  if (!ID.test(j.id) || !name) return null;
  return { sid: j.sid, id: j.id, name, address: from, port: j.port, mine: false };
}

class Radio extends EventEmitter {
  /** about() gives what make() needs, extra() more addresses to tell directly. */
  constructor({ about, extra = () => [], port = PORT, to = port, every = 2500, forget = 9000 }) { super(); Object.assign(this, { about, extra, to, port, every, forget, seen: new Map() }); }

  start() {
    this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket.on('error', () => {});
    this.socket.on('message', (m, from) => {
      const a = this.about(), p = read(m, from.address, a.sid, a.mine);
      if (!p) return;
      for (const [k, o] of this.seen) if (o.id === p.id && k !== p.sid) this.seen.delete(k);
      const old = this.seen.get(p.sid);
      if (!old && this.seen.size >= 50) return;
      this.seen.set(p.sid, { ...p, at: Date.now() });
      if (!old) this.say(); // a newcomer hears us at once
      if (!old || old.name !== p.name || old.mine !== p.mine) this.emit('change');
    });
    this.socket.bind(this.port, () => { try { this.socket.setBroadcast(true); } catch { /* still tells extra() */ } this.say(); });
    this.timer = setInterval(() => this.say(), this.every);
  }

  say() {
    const m = make(this.about());
    if (m) for (const a of new Set([...broadcastAddresses(), ...this.extra()])) try { this.socket.send(m, this.to, a, () => {}); } catch { /* that network just went away */ }
    let gone = false;
    for (const [k, p] of this.seen) if (Date.now() - p.at > this.forget) { this.seen.delete(k); gone = true; }
    if (gone) this.emit('change');
  }

  list() { return [...this.seen.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  stop() { clearInterval(this.timer); try { this.socket.close(); } catch { /* already closed */ } }
}

module.exports = { Radio, make, read };
