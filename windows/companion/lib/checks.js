'use strict';
// What Windows says about this laptop's own safety: the disk, the Wi-Fi, and who can read the key that opens the phone.
const os = require('os');
const path = require('path');
const { run } = require('./phone');

const key = () => path.join(process.env.ANDROID_USER_HOME || path.join(os.homedir(), '.android'), 'adbkey');
/** The accounts in icacls' answer that aren't this user, Windows itself or its administrators. By their fixed numbers, because the names are translated. */
function strangers(out) { return [...out.matchAll(/^\s*(S-1-[\d-]+)\|/gm)].map(m => m[1]).filter(s => !['S-1-5-18', 'S-1-5-32-544', 'S-1-3-4'].includes(s)); }

const ps = line => run('powershell', ['-NoProfile', '-NonInteractive', '-Command', line], { timeout: 20000 });
const readers = async () => {
  const p = key().replace(/'/g, "''"), out = await ps(`$i=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; (Get-Acl -LiteralPath '${p}').GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $i } | ForEach-Object { $_.IdentityReference.Value + '|' }`);
  return strangers(out);
};

/** { disk, wifi, readers }: null where Windows doesn't say. */
async function checks() {
  const [disk, wifi, who] = await Promise.all([
    ps("(New-Object -ComObject Shell.Application).NameSpace($env:SystemDrive).Self.ExtendedProperty('System.Volume.BitLockerProtection')").then(o => ({ 1: true, 3: true, 5: true, 2: false }[o.trim()] ?? null), () => null),
    run('netsh', ['wlan', 'show', 'interfaces']).then(o => /WPA3/i.test(o) ? 'WPA3' : /WPA2/i.test(o) ? 'WPA2' : /:\s*(Open|WEP)\b/i.test(o) ? 'open' : null, () => null),
    readers().then(l => l.length, () => null),
  ]);
  return { disk, wifi, readers: who, at: Date.now() };
}

/** Leaves the key to this user, Windows and its administrators. */
async function tidyKey() {
  const f = key(), extra = [...new Set(await readers())];
  if (!extra.length) return;
  await run('icacls', [f, '/inheritance:d']);
  for (const s of extra) await run('icacls', [f, '/remove:g', '*' + s]);
}
module.exports = { checks, tidyKey, strangers };
