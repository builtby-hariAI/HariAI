// Built by Hari - MIT License
'use strict';
// Who does Tailscale say is on the other end of a tailnet connection? `tailscale whois --json <ip>` (the LocalAPI
// /whois answer has the same shape). Used to bind a paired device to its Tailscale node.
const { execFile } = require('node:child_process');
const ts = require('../sync/tailscale');

const CANDIDATES = process.platform === 'win32'
  ? ['tailscale', 'C:\Program Files\Tailscale\tailscale.exe']
  : process.platform === 'darwin' ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale'];

/** Parses a whois answer into {id, name, login} or null when it names no node. */
function parseWhois(j) {
  const n = j && j.Node;
  if (!n || typeof n.StableID !== 'string' || !n.StableID) return null;
  return { id: n.StableID, name: String(n.ComputedName || n.Name || 'device'), login: (j.UserProfile && j.UserProfile.LoginName) || null };
}

function defaultExec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

/** Returns async (ip) => node|null. null (never a guess) when Tailscale cannot say. exec/candidates are injectable for tests. */
function createCliWhois({ exec = defaultExec, candidates = CANDIDATES } = {}) {
  return async (ip) => {
    if (!ts.isTailscaleIp(ip)) return null;
    for (const bin of candidates) {
      try { return parseWhois(JSON.parse(await exec(bin, ['whois', '--json', ip]))); } catch { /* try the next one */ }
    }
    return null;
  };
}

module.exports = { parseWhois, createCliWhois };
