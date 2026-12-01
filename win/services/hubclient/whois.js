// Built by Hari - MIT License
'use strict';
// `tailscale whois --json <ip>`: who owns this tailnet address. Used to check that the machine
// answering at the hub's address is the same node and same Tailscale user as when we paired.
// Read-only; the exec is injectable for tests.
const { execFile } = require('node:child_process');

const CANDIDATES = process.platform === 'win32'
  ? ['tailscale', 'C:\Program Files\Tailscale\tailscale.exe']
  : process.platform === 'darwin' ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale'];

const defaultExec = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out)));
});

function parseWhois(j) {
  const node = (j && j.Node) || {};
  const name = String(node.Name || node.ComputedName || '').replace(/\.$/, '');
  if (!name && !node.StableID) return null;
  return { name, shortName: name.split('.')[0].toLowerCase(), stableId: node.StableID || null,
    login: (j.UserProfile && j.UserProfile.LoginName) || null };
}

async function whois(ip, { exec = defaultExec, candidates = CANDIDATES } = {}) {
  if (!/^[0-9a-f.:]+$/i.test(String(ip))) throw new Error('bad_ip');
  let last;
  for (const bin of candidates) {
    try { const r = parseWhois(JSON.parse(await exec(bin, ['whois', '--json', String(ip)]))); if (r) return r; } catch (e) { last = e; }
  }
  const err = new Error('whois_unavailable'); err.cause = last; throw err;
}

module.exports = { whois, parseWhois };
