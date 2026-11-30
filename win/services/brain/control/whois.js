// Built by Hari - MIT License
'use strict';
// `tailscale whois --json <ip>`: which tailnet node is on the other end. null when Tailscale cannot say (hub refuses then).
const { execFile } = require('node:child_process');
const ts = require('../../sync/tailscale');

const CANDIDATES = process.platform === 'win32' ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'] : ['tailscale'];
const defaultExec = (file, args) => new Promise((res, rej) => execFile(file, args, { timeout: 5000, maxBuffer: 1 << 20, windowsHide: true }, (e, out) => (e ? rej(e) : res(out))));

function parseWhois(json) {
  const n = json && json.Node;
  if (!n || typeof n.StableID !== 'string' || !n.StableID) return null;
  return { id: n.StableID, name: n.ComputedName || n.Name || 'device', login: (json.UserProfile && json.UserProfile.LoginName) || null };
}
function createWhois({ exec = defaultExec, candidates = CANDIDATES } = {}) {
  return async (ip) => {
    if (!ts.isTailscaleIp(ip)) return null;
    for (const bin of candidates) {
      try { return parseWhois(JSON.parse(await exec(bin, ['whois', '--json', ip]))); } catch { /* next */ }
    }
    return null;
  };
}
module.exports = { createWhois, parseWhois };
