'use strict';
// Finds phones running Sende on the same Wi-Fi. This side calls "Sende?" to everyone; phones that are
// showing "Connect a computer" answer with their name and port.
const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');

const PORT = 8776;

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family !== 'IPv4' || a.internal) continue;
    const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
    out.add(ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.'));
  }
  return [...out];
}

class Finder extends EventEmitter {
  /** extra() gives addresses worth asking directly, for Wi-Fi that blocks calls to everyone. */
  constructor({ extra = () => [], port = PORT, every = 2000, forget = 7000 } = {}) {
    super();
    Object.assign(this, { extra, port, every, forget, phones: new Map() });
  }

  start() {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('error', () => {});
    this.socket.on('message', (m, from) => this.heard(m, from));
    this.socket.bind(0, () => { try { this.socket.setBroadcast(true); } catch { /* still asks directly */ } this.call(); });
    this.timer = setInterval(() => this.call(), this.every);
  }

  call() {
    for (const a of new Set([...broadcastAddresses(), ...this.extra()])) {
      try { this.socket.send('Sende?', this.port, a, () => {}); } catch { /* that network just went away */ }
    }
    const old = [...this.phones.values()].filter(p => Date.now() - p.seen > this.forget);
    for (const p of old) this.phones.delete(p.id);
    if (old.length) this.emit('change');
  }

  heard(message, from) {
    if (message.length > 600) return;
    let m;
    try { m = JSON.parse(message.toString('utf8')); } catch { return; }
    if (!m || m.sende !== 1 || typeof m.id !== 'string' || !/^[\w-]{1,64}$/.test(m.id) || !Number.isInteger(m.port) || m.port < 1 || m.port > 65535) return;
    // It scanned our QR code: the box has its PIN, locked with the key from that code.
    if (typeof m.to === 'string' && typeof m.box === 'string' && m.box.length < 200) this.emit('scanned', { to: m.to, box: m.box, id: m.id });
    const old = this.phones.get(m.id);
    const p = { id: m.id, name: String(m.name || 'Phone').slice(0, 60), address: from.address, port: m.port, seen: Date.now() };
    this.phones.set(m.id, p);
    if (!old || old.address !== p.address || old.port !== p.port || old.name !== p.name) this.emit('change');
  }

  list() { return [...this.phones.values()]; }

  stop() { clearInterval(this.timer); try { this.socket.close(); } catch { /* already closed */ } }
}

module.exports = { Finder, PORT, broadcastAddresses };
