'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto'), { execFileSync } = require('child_process');
const { TOOLS, get } = require('../tools');
const TAR = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
/** A little archive like the real one, served from here. */
async function serve(t, kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sende-t-')), inside = path.join(dir, 'pack-1', 'bin'); fs.mkdirSync(inside, { recursive: true });
  fs.writeFileSync(path.join(inside, 'main.exe'), 'program'); fs.writeFileSync(path.join(inside, 'help.dll'), 'more'); fs.writeFileSync(path.join(dir, 'pack-1', 'LICENSE'), 'MIT');
  const file = path.join(dir, 'x.' + kind); execFileSync(TAR, [kind === 'zip' ? '-acf' : '-czf', file, '-C', dir, 'pack-1']);
  const b = fs.readFileSync(file), s = http.createServer((q, r) => r.end(b)); await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { s.close(); delete TOOLS.sample; fs.rmSync(dir, { recursive: true, force: true }); });
  TOOLS.sample = { to: 'got', has: 'main.exe', size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex'), url: `http://127.0.0.1:${s.address().port}/x.${kind}` };
  return dir;
}
for (const kind of ['zip', 'tar.gz']) test(`a ${kind} is unpacked with its licence`, async t => {
  const dir = await serve(t, kind); await get('sample', dir);
  assert.equal(fs.readFileSync(path.join(dir, 'got', 'main.exe'), 'utf8'), 'program'); assert.ok(fs.existsSync(path.join(dir, 'got', 'help.dll'))); assert.equal(fs.readFileSync(path.join(dir, 'got', 'licenses', 'LICENSE'), 'utf8'), 'MIT');
});
test('a changed download is refused, and what was there stays away', async t => {
  const dir = await serve(t, 'zip'); TOOLS.sample.sha256 = '0'.repeat(64); await assert.rejects(get('sample', dir), /isn't the one/); assert.ok(!fs.existsSync(path.join(dir, 'got')));
});
