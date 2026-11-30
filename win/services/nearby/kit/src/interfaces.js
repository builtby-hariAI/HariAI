// Built by Hari - MIT License
'use strict';
// Choose which local addresses the receiver may listen on: private-LAN and Tailscale only.
// Never 0.0.0.0, never a global address. On Windows, interfaces whose network profile is
// "Public" (cafe/airport Wi-Fi) are skipped when that can be detected.
const os = require('node:os');
const { execFile } = require('node:child_process');

function classify(address) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return null;
  const [a, b] = address.split('.').map(Number);
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale'; // CGNAT range used by Tailscale
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 169 && b === 254) return 'private'; // link-local
  if (a === 127) return 'loopback';
  return null; // anything else (global) is never used
}

function listBindTargets({ interfaces = os.networkInterfaces(), publicNames = new Set(), includeLoopback = false } = {}) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' && i.family !== 4) continue;
      const kind = classify(i.address);
      if (!kind) continue;
      if (kind === 'loopback' && !includeLoopback) continue;
      // Tailscale is exempt from the profile check (Windows labels it Public, but it is encrypted + authenticated).
      if (kind === 'private' && publicNames.has(name)) continue;
      out.push({ name, address: i.address, netmask: i.netmask, kind });
    }
  }
  return out;
}

function defaultExec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

// Windows only: names of interfaces whose network category is Public. Empty Set when unknown.
function windowsPublicInterfaces({ exec = defaultExec, platform = process.platform } = {}) {
  if (platform !== 'win32') return Promise.resolve(new Set());
  return exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-NetConnectionProfile | Select-Object InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress'])
    .then((out) => {
      let j = JSON.parse(out || '[]');
      if (!Array.isArray(j)) j = [j];
      // NetworkCategory: 0 / "Public", 1 / "Private", 2 / "DomainAuthenticated"
      return new Set(j.filter((p) => p.NetworkCategory === 0 || p.NetworkCategory === 'Public').map((p) => p.InterfaceAlias));
    })
    .catch(() => new Set());
}

module.exports = { classify, listBindTargets, windowsPublicInterfaces };
