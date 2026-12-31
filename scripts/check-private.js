'use strict';
// Looks for things that must never be published: keys, addresses, and names of the computer it runs on.
// node scripts/check-private.js                    every file git would commit, and every commit
// node scripts/check-private.js --in <file|folder>  also something that was built
// node scripts/check-private.js --word <text>       one more word to look for
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), args = process.argv.slice(2), after = f => args.flatMap((a, i) => a === f ? [args[i + 1]] : []);
const git = (...a) => { try { return execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const email = execFileSync('git', ['config', '--global', '--default', '', 'user.email'], { encoding: 'utf8' }).trim();
const COMMON = /^(user|admin|administrator|runner|root|desktop|owner)$/i, plain = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mine = Object.entries(os.networkInterfaces()).flatMap(([n, l]) => l.filter(a => !a.internal).flatMap(a => [a.address.split('%')[0], a.mac])).filter(a => !/^(192\.168\.[01]\.\d+|10\.0\.0\.\d+|172\.\d+\.0\.1|00:00:.*)$/.test(a));
const words = [...mine, os.userInfo().username, os.hostname(), email, email.split('@')[0], ...after('--word')].filter(w => w && w.length > 2 && !COMMON.test(w));
const RULES = [
  ...words.map(w => [`a name or word of this computer`, new RegExp(plain(w), 'i')]),
  ['a user folder', /[A-Z]:[\\/]+Users[\\/]+(?!Public|<|%|runner)[\w.-]+/i],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/=]{20}/],
  ['an access key', /\b(AKIA[0-9A-Z]{16}|gh[pousr]_\w{30,}|github_pat_\w{30,}|AIza[\w-]{35}|sk-[A-Za-z0-9_-]{20,}|xox[abpr]-[\w-]{10,}|hf_[A-Za-z0-9]{30,})\b/],
  ['an email address', /[\w.+-]{1,64}@(gmail|outlook|hotmail|yahoo|icloud|proton|live)\.\w{2,}/i],
];
/** Programs hold text with one or two bytes for a letter. */
const wide = b => { let s = ''; for (let i = 0; i + 1 < b.length; i += 2) if (b[i + 1] === 0 && b[i] > 31) s += String.fromCharCode(b[i]); else if (!s.endsWith('\n')) s += '\n'; return s; };
const texts = b => b.includes(0) ? [b.toString('latin1'), wide(b), wide(b.subarray(1))] : [b.toString('utf8')];
let bad = 0, seen = 0;
function look(name, buffers) { for (const [what, r] of RULES) for (const t of buffers) { const m = t.match(r); if (m) { bad++; console.log(`${name}: ${what}: …${t.slice(Math.max(0, m.index - 20), m.index + m[0].length + 20).replace(/[^\x20-\x7e]+/g, ' ')}…`); break; } } }
const walk = p => fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap(n => walk(path.join(p, n))) : [p];

const files = git('ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean).filter(f => fs.existsSync(path.join(root, f)));
for (const f of files) { seen++; look(f, [f]); look(f, texts(fs.readFileSync(path.join(root, f)))); }
for (const p of after('--in')) for (const f of walk(p)) { seen++; look(f, texts(fs.readFileSync(f))); }
const log = git('log', '--all', '--format=%H%n%an <%ae>%n%cn <%ce>%n%B'); if (log) look('commits', [log]);
const past = git('log', '--all', '-p', '--no-color'); if (past) look('history', [past]);
console.log(bad ? `${bad} found. Take them out before you publish.` : `Nothing private in ${seen} files${log ? ' and all commits' : ''}.`);
process.exit(bad ? 1 : 0);
