// Built by Hari - MIT License
'use strict';
// Tailscale peers (`tailscale status --json`) and the Taildrop adapter
// (`tailscale file cp` to send, `tailscale file get` to receive) for the user's OWN devices.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { classify } = require('./interfaces');

const CANDIDATES = process.platform === 'win32'
  ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
  : process.platform === 'darwin'
    ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : ['tailscale'];

const pickIp = (ips) => (ips || []).find((i) => classify(i) === 'tailscale') || null;
const shortName = (n) => String(n.HostName || (n.DNSName || '').split('.')[0] || 'device');

// Own-user online peers only (a tailnet can hold other people's devices).
function parseStatus(status) {
  const self = status && status.Self;
  if (!self) return { running: false, self: null, peers: [] };
  const running = status.BackendState ? status.BackendState === 'Running' : true;
  const peers = Object.values(status.Peer || {})
    .filter((p) => p && p.Online === true && p.UserID === self.UserID && pickIp(p.TailscaleIPs))
    .map((p) => ({ name: shortName(p), dnsName: String(p.DNSName || '').replace(/\.$/, ''), ip: pickIp(p.TailscaleIPs), os: p.OS || null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const selfIp = pickIp(self.TailscaleIPs);
  return { running, self: selfIp ? { name: shortName(self), ip: selfIp } : null, peers };
}

function defaultExec(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: opts.timeout || 15000, maxBuffer: 4 << 20, windowsHide: true }, (e, out, err) => {
      if (e) { e.stderr = err; reject(e); } else resolve(out);
    });
  });
}

async function run(args, { exec = defaultExec, candidates = CANDIDATES, timeout } = {}) {
  let last;
  for (const bin of candidates) {
    try { return await exec(bin, args, { timeout }); } catch (e) { last = e; if (e && e.code !== 'ENOENT') break; }
  }
  const err = new Error('tailscale_unavailable');
  err.cause = last;
  throw err;
}

async function getStatus(opts = {}) {
  return parseStatus(JSON.parse(await run(['status', '--json'], opts)));
}

// Send files to one of the user's own devices. `target` = device name or tailnet IP.
async function taildropSend(paths, target, opts = {}) {
  if (!/^[A-Za-z0-9._-]+$/.test(target)) throw new Error('bad_target');
  await run(['file', 'cp', '--', ...paths, `${target}:`], { ...opts, timeout: opts.timeout || 600000 });
}

// Move waiting Taildrop files into `stagingDir` (never overwrites: conflicts are renamed).
async function taildropGet(stagingDir, opts = {}) {
  fs.mkdirSync(stagingDir, { recursive: true });
  try { await run(['file', 'get', '--conflict=rename', stagingDir], opts); } catch (e) {
    if (e.message === 'tailscale_unavailable') throw e;
    // some versions exit non-zero when nothing is waiting: treat as empty
  }
  return fs.readdirSync(stagingDir).filter((f) => fs.statSync(path.join(stagingDir, f)).isFile());
}

module.exports = { getStatus, parseStatus, taildropSend, taildropGet, run, CANDIDATES };
