'use strict';
// This laptop's own key and certificate for the encrypted link. Both sides compare the whole certificate, so nobody has to sign it.
const crypto = require('crypto');

const der = (tag, ...parts) => {
  const b = Buffer.concat(parts), n = b.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), b]);
};
const time = d => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]|\.\d+/g, ''))); // 20270101000000Z

/** { key: PEM, cert: Buffer } */
function identity(name = 'Sende') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecdsa = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex')); // ecdsa-with-SHA256
  const who = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from(name, 'utf8')))));
  const serial = crypto.randomBytes(16); serial[0] = serial[0] & 0x7f | 0x40; // positive, and never a leading zero
  // Android checks nothing but the key, so the dates only have to hold for as long as anyone uses it.
  const body = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ecdsa, who, der(0x30, time(new Date(Date.now() - 864e5)), time(new Date(Date.now() + 30 * 365 * 864e5))), who, publicKey.export({ type: 'spki', format: 'der' }));
  const sign = crypto.sign('sha256', body, privateKey);
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: der(0x30, body, ecdsa, der(0x03, Buffer.from([0]), sign)) };
}
const pem = cert => `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`;

module.exports = { identity, pem };
