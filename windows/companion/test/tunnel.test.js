'use strict';
const test = require('node:test'), assert = require('node:assert'), tls = require('tls'), net = require('net'), crypto = require('crypto');
const { identity, pem } = require('../lib/cert'), { Tunnel } = require('../lib/tunnel');

/** Like SecureLink.kt: accepts one laptop, says so with one byte, and then echoes. */
async function phone(me, laptop) {
  const socks = new Set(), s = tls.createServer({ key: me.key, cert: pem(me.cert), requestCert: true, rejectUnauthorized: true, ca: [pem(laptop)], minVersion: 'TLSv1.3' }, c => {
    socks.add(c); c.on('error', () => {});
    if (!c.getPeerCertificate().raw?.equals(laptop)) return c.destroy();
    c.write(Buffer.from([1])); c.pipe(c);
  });
  s.on('tlsClientError', () => {});
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { port: s.address().port, drop: () => socks.forEach(x => x.destroy()), close: () => { socks.forEach(x => x.destroy()); s.close(); } };
}
const laptop = identity(), mobile = identity('phone'), other = identity('other');

test('the certificate is valid and belongs to the key', () => {
  const x = new crypto.X509Certificate(laptop.cert);
  assert.ok(x.verify(x.publicKey)); assert.ok(x.checkPrivateKey(crypto.createPrivateKey(laptop.key)));
  assert.ok(new Date(x.validTo) > new Date('2050-01-01')); assert.notDeepEqual(identity().cert, laptop.cert);
});

test('data goes both ways, whole', async t => {
  const p = await phone(mobile, laptop.cert), u = new Tunnel({ me: laptop, pin: mobile.cert, port: p.port }); t.after(() => { u.close(); p.close(); });
  assert.equal(await u.check('127.0.0.1'), 'ok');
  const c = net.connect(await u.start('127.0.0.1'), '127.0.0.1'), data = crypto.randomBytes(5e6), got = [];
  c.write(data);
  await new Promise(r => { let n = 0; c.on('data', d => { got.push(d); if ((n += d.length) >= data.length) r(); }); });
  assert.ok(Buffer.concat(got).equals(data)); c.destroy();
});

test('another phone, or a phone that doesn’t know this laptop, gets nothing', async t => {
  const fake = await phone(other, laptop.cert), strict = await phone(mobile, other.cert); t.after(() => { fake.close(); strict.close(); });
  assert.equal(await new Tunnel({ me: laptop, pin: mobile.cert, port: fake.port }).check('127.0.0.1'), 'other');
  // The real app answers with a TLS error, which is "refused"; Node's server just hangs up.
  assert.notEqual(await new Tunnel({ me: laptop, pin: mobile.cert, port: strict.port }).check('127.0.0.1'), 'ok');
  const u = new Tunnel({ me: laptop, pin: mobile.cert, port: fake.port }); t.after(() => u.close());
  const c = net.connect(await u.start('127.0.0.1'), '127.0.0.1'); c.write('secret'); let came = 0; c.on('data', d => { came += d.length; }); c.on('error', () => {});
  await new Promise(r => c.on('close', r)); assert.equal(came, 0);
});

test('a closed port is closed, and a dropped link leaves a reason', async t => {
  const p = await phone(mobile, laptop.cert), notes = [], u = new Tunnel({ me: laptop, pin: mobile.cert, port: p.port, note: x => notes.push(x) }); t.after(() => { u.close(); p.close(); });
  const c = net.connect(await u.start('127.0.0.1'), '127.0.0.1'); c.on('error', () => {}); c.write('a'); await new Promise(r => c.once('data', r));
  p.drop(); await new Promise(r => c.on('close', r)); assert.equal(notes.length, 1); assert.match(notes[0], /after \d+ s/);
  p.close(); assert.equal(await u.check('127.0.0.1'), 'closed');
});

test('closing it on purpose isn’t noted as a problem', async t => {
  const p = await phone(mobile, laptop.cert), notes = [], u = new Tunnel({ me: laptop, pin: mobile.cert, port: p.port, note: x => notes.push(x) }); t.after(() => p.close());
  const c = net.connect(await u.start('127.0.0.1'), '127.0.0.1'); c.on('error', () => {}); c.write('a'); await new Promise(r => c.once('data', r));
  const gone = new Promise(r => c.on('close', r)); u.close(); await gone; assert.deepEqual(notes, []);
});

test('a restarted phone isn’t a stranger, and its app can still be reached', async t => {
  const socks = new Set(), s = tls.createServer({ key: mobile.key, cert: pem(mobile.cert), requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3', ALPNProtocols: ['sende-app'] }, c => { socks.add(c); c.on('error', () => {}); if (c.alpnProtocol === 'sende-app') { c.write(Buffer.concat([Buffer.from([1]), Buffer.from('{"t":"hello"}\n')])); return; } if (s.old) c.end(); else c.end(Buffer.from([2])); });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { socks.forEach(x => x.destroy()); s.close(); });
  const u = new Tunnel({ me: laptop, pin: mobile.cert, port: s.address().port }); assert.equal(await u.check('127.0.0.1'), 'inside'); s.old = true; assert.equal(await u.check('127.0.0.1'), 'inside');
  const a = await u.app('127.0.0.1'); const first = await new Promise(r => { a.once('data', r); a.resume(); }); assert.equal(String(first), '{"t":"hello"}\n'); a.destroy();
  const p = await phone(mobile, laptop.cert); t.after(() => p.close()); assert.equal(await new Tunnel({ me: laptop, pin: mobile.cert, port: p.port }).app('127.0.0.1'), null);
});
