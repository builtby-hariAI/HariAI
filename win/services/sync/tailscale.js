// Built by Hari - MIT License
'use strict';
// Tailscale is the primary sync transport. We read `tailscale status --json` to find our own
// Tailscale IP (to bind the listener to it, never 0.0.0.0) and to list the user's OWN online
// devices (same Tailscale user as this device) for the person to pick from. A tailnet can hold
// other people's devices, so pairing (code + per-device keys) is still required on top.
const { execFile } = require('node:child_process');

const CANDIDATES = process.platform === 'win32'
  ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
  : process.platform === 'darwin'
    ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : ['tailscale'];

// 100.64.0.0/10 (CGNAT range Tailscale uses for IPv4).
function isTailscaleIp(ip) {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(String(ip));
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}
const pickIp = (ips) => (ips || []).find(isTailscaleIp) || null;
const shortName = (n) => String(n.HostName || (n.DNSName || '').split('.')[0] || 'device');

function parseStatus(status) {
  const self = status && status.Self;
  if (!self) return { running: false, self: null, peers: [] };
  const running = status.BackendState ? status.BackendState === 'Running' : true;
  const selfIp = pickIp(self.TailscaleIPs);
  const peers = Object.values(status.Peer || {})
    .filter((p) => p && p.Online === true && p.UserID === self.UserID && pickIp(p.TailscaleIPs))
    .map((p) => ({ name: shortName(p), dnsName: String(p.DNSName || '').replace(/\.$/, ''), ip: pickIp(p.TailscaleIPs), os: p.OS || null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { running, self: selfIp ? { name: shortName(self), dnsName: String(self.DNSName || '').replace(/\.$/, ''), ip: selfIp } : null, peers };
}

function defaultExec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

// exec(file, args) -> Promise<stdout>; injectable for tests.
async function getStatus({ exec = defaultExec, candidates = CANDIDATES } = {}) {
  let lastErr;
  for (const bin of candidates) {
    try { return parseStatus(JSON.parse(await exec(bin, ['status', '--json']))); } catch (e) { lastErr = e; }
  }
  const err = new Error('tailscale_unavailable');
  err.cause = lastErr;
  throw err;
}

module.exports = { getStatus, parseStatus, isTailscaleIp };
