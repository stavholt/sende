'use strict';
/**
 * VB-CABLE: the only way Zoom and others see the phone as a microphone, because Windows accepts microphones only
 * from signed drivers. Its licence doesn't allow putting it inside another program's installer, so Sende opens the
 * original setup that the user downloaded from its maker. That's needed once for each computer.
 */
const fs = require('fs');
const path = require('path');
const { run } = require('./phone');

const PAGE = 'https://vb-audio.com/Cable/', SETUP = 'VBCABLE_Setup_x64.exe';
const ps = (script, env = {}, ms = 60000) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: ms, env: { ...process.env, ...env } });

class Cable {
  constructor(downloads) { this.downloads = downloads; }

  /** Windows has the driver. If no sound device shows up yet, it still wants to restart. */
  installed() {
    const sys = path.join(process.env.windir || 'C:\\Windows', 'System32'), has = (dir, re) => { try { return fs.readdirSync(path.join(sys, dir)).some(f => re.test(f)); } catch { return false; } };
    return has('DriverStore/FileRepository', /^vbmmecable64.*\.inf_/i) || has('drivers', /^vbaudio_cable.*\.sys$/i);
  }

  /** The newest setup in Downloads. A ZIP that wasn't opened yet is unpacked first. */
  async find() {
    let all;
    try { all = fs.readdirSync(this.downloads, { withFileTypes: true }).filter(e => /^VBCABLE_Driver_Pack\d+/i.test(e.name)).sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })); } catch { return ''; }
    for (const e of all) if (e.isDirectory()) for (const f of [path.join(this.downloads, e.name, SETUP), path.join(this.downloads, e.name, e.name, SETUP)]) if (fs.existsSync(f)) return f;
    const zip = all.find(e => e.isFile() && /\.zip$/i.test(e.name));
    if (!zip) return '';
    const to = path.join(this.downloads, zip.name.replace(/\.zip$/i, ''));
    await ps('Expand-Archive -LiteralPath $env:SENDE_ZIP -DestinationPath $env:SENDE_TO -Force', { SENDE_ZIP: path.join(this.downloads, zip.name), SENDE_TO: to });
    return fs.existsSync(path.join(to, SETUP)) ? path.join(to, SETUP) : '';
  }

  /** Opens the setup. Windows asks the user first, and the user clicks Install Driver. */
  async setup() {
    const file = await this.find();
    if (!file) return 'download';
    const who = await ps('$s = Get-AuthenticodeSignature -LiteralPath $env:SENDE_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"', { SENDE_FILE: file });
    if (!/^Valid\|.*BUREL/i.test(who.trim())) throw new Error('This VB-CABLE file was changed or damaged. Delete it and download it again.');
    try { await ps('Start-Process -FilePath $env:SENDE_FILE -WorkingDirectory (Split-Path $env:SENDE_FILE) -Verb RunAs -ErrorAction Stop', { SENDE_FILE: file }, 180000); }
    catch { throw new Error('The setup didn’t open. Click Yes when Windows asks for permission.'); }
    return 'opened';
  }
}

module.exports = { Cable, PAGE };
