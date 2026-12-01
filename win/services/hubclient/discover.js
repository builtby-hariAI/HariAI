// Built by Hari - MIT License
'use strict';
// Find the paired hub and decide whether it is safe to talk to.
//  1. A paired record must exist (otherwise: not_paired).
//  2. Tailscale: `tailscale status --json` must list the hub as an ONLINE peer of the same user.
//  3. `tailscale whois` on that address must give the node we paired with (stable id / name) and the
//     same login as this PC. A mismatch is never used ('identity_mismatch'); a failed check is
//     'identity_unverified'. So a different machine that took the old address cannot get our token.
//  4. LAN fallback only when LAN mode is on in the profile and the record has a private or loopback address.
// No side effects except the two injected readers; nothing is cached here.
const tsDefault = require('../sync/tailscale');
const whoisDefault = require('./whois');

const isPrivate = (a) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(a)) || String(a) === '::1';
const norm = (s) => String(s || '').toLowerCase().replace(/\.$/, '');
const short = (s) => norm(s).split('.')[0];

function matchPeer(peers, name) {
  const n = norm(name);
  if (!n) return null;
  return peers.find((p) => norm(p.name) === n || norm(p.dnsName) === n || short(p.dnsName) === short(n)) || null;
}

async function discoverHub({ record, profile = {}, getStatus = tsDefault.getStatus, whois = whoisDefault.whois } = {}) {
  if (!record) return { ok: false, reason: 'not_paired' };
  const transports = (profile && profile.transports) || { tailscale: true, lan: false };
  const hubName = record.tailscaleName || (profile.hub && profile.hub.tailscaleName) || null;
  const lanAddr = record.lanAddress || (profile.hub && profile.hub.lanAddress) || null;
  const port = record.port;
  let reason = 'hub_offline';

  if (transports.tailscale !== false) {
    let st = null;
    try { st = await getStatus(); } catch { /* handled below */ }
    if (!st || !st.running || !st.self) reason = 'no_tailscale';
    else {
      const peer = matchPeer(st.peers, hubName);
      if (peer) {
        let w; let me;
        try { w = await whois(peer.ip); me = await whois(st.self.ip); } catch { return { ok: false, reason: 'identity_unverified' }; }
        const sameNode = record.stableId ? w.stableId === record.stableId : short(w.name) === short(hubName);
        const sameUser = !!w.login && w.login === me.login && (!record.loginName || record.loginName === w.login);
        if (!sameNode || !sameUser) return { ok: false, reason: 'identity_mismatch' };
        const https = record.scheme === 'https';
        return { ok: true, via: 'tailscale', ip: peer.ip, baseUrl: https ? `https://${peer.dnsName}` : `http://${peer.ip}:${port}`,
          peer: { name: peer.name, stableId: w.stableId } };
      }
    }
  }
  if (transports.lan && lanAddr && isPrivate(lanAddr)) {
    const host = lanAddr.includes(':') ? `[${lanAddr}]` : lanAddr;
    return { ok: true, via: 'lan', ip: lanAddr, baseUrl: `http://${host}:${port}`, peer: { name: record.name } };
  }
  return { ok: false, reason };
}

module.exports = { discoverHub, matchPeer, isPrivate };
