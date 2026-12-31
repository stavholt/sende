'use strict';
// Finds the addresses a phone on the same Wi-Fi/hotspot can reach this computer at,
// best first. Virtual adapters (VirtualBox, Hyper-V, VPNs...) go last.

const os = require('os');
const dgram = require('dgram');
const { execFile } = require('child_process');

const VIRTUAL_NAME = /vethernet|virtualbox|vmware|vmnet|vbox|hyper-v|docker|wsl|utun|awdl|llw|tailscale|zerotier|ipsec|tun\d|tap\d/i;
// VirtualBox, Hyper-V, VMware, Parallels MAC prefixes
const VIRTUAL_MAC = /^(0a:00:27|08:00:27|00:15:5d|00:50:56|00:0c:29|00:05:69|00:1c:14|00:1c:42)/i;

/** The address the OS would use for outgoing traffic (no packet is sent). */
function primaryAddress() {
  return new Promise(resolve => {
    const s = dgram.createSocket('udp4');
    const done = a => { try { s.close(); } catch { /* already closed */ } resolve(a); };
    s.on('error', () => done(null));
    try {
      s.connect(53, '1.1.1.1', () => {
        let a = null;
        try { a = s.address().address; } catch { /* not connected */ }
        done(a);
      });
    } catch { done(null); }
  });
}

async function getAddresses() {
  const primary = await primaryAddress();
  const list = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254.')) continue;
      list.push({ address: a.address, iface, virtual: VIRTUAL_NAME.test(iface) || VIRTUAL_MAC.test(a.mac || '') });
    }
  }
  const rank = a => (a.virtual ? 2 : 0) + (a.address === primary ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b));
}

/** Where this computer's internet comes from. On a phone's hotspot, that's the phone. */
function getGateways() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(r => execFile('route', ['print', '-4', '0.0.0.0'], { windowsHide: true, timeout: 5000 }, (_e, out) => r([...new Set([...String(out || '').matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s/gm)].map(m => m[1]))])));
}

module.exports = { getAddresses, getGateways };
