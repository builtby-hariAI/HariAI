// Built by Hari - MIT License
'use strict';
// The setup wizard's view of "find and pair the main device": a thin wrapper over the sync service (same commit-then-reveal pairing as
// Settings > Devices, 6 digits on both screens). Nothing here starts on its own: discover() and pair() run when the person presses a button.
const hello = require('../services/brain/hello');
const SYNC_PORT = 47821;
const BRAIN_PORT = 47822;

/**
 * @param {{getSync:()=>object}} o
 * @returns {{discover:()=>Promise<object[]>, pair:(o:{hubId:string,onCode:Function,promptCode:Function})=>Promise<{pairKey:string,hub:object}>}}
 */
function createSetupHub({ getSync, timeoutMs = 120000, lanFallback = () => false, probe = hello.probeHello, helloTimeoutMs = 1500 }) {
  let known = new Map(); // id -> {name, host, port, tailscaleName, lanAddress}

  async function discover() {
    const svc = getSync();
    const out = []; const seen = new Set();
    known = new Map();
    for (const p of svc.listPeers()) { // devices this PC already paired with: their role is the one the person recorded
      const role = p.role === 'hub' ? 'hub' : (p.role ? 'satellite' : null);
      out.push({ id: p.id, name: p.name, role, online: true, tailscaleName: null, lanAddress: p.host && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(p.host) ? p.host : null });
      known.set(p.id, { name: p.name, host: p.host || null, port: p.port || SYNC_PORT });
      seen.add(String(p.name).toLowerCase());
    }
    let tail = [];
    try { tail = await svc.listTailnetPeers(); } catch { /* Tailscale is off: only paired devices are listed */ }
    const fresh = tail.filter((p) => !seen.has(String(p.name).toLowerCase()));
    // Ask each unpaired tailnet device "are you a HariAI hub?" (unauthenticated GET /api/hello, 1.5 s, at most 8 at a time).
    const answers = await hello.probeAll(fresh.map((p) => p.ip), { parallel: 8, probe, timeoutMs: helloTimeoutMs, port: BRAIN_PORT });
    fresh.forEach((p, i) => {
      const a = answers[i].hello;
      if (!a) return; // no answer: not HariAI, or not running. Not listed.
      const id = 'ts:' + p.dnsName;
      out.push({ id, name: a.name || p.name, role: a.role === 'hub' ? 'hub' : 'satellite', online: true, tailscaleName: p.dnsName, lanAddress: null, pairing: a.pairing });
      known.set(id, { name: a.name || p.name, host: p.ip, port: SYNC_PORT, tailscaleName: p.dnsName });
    });
    return out;
  }

  // "Type an address": same Tailscale-range rule as the probe (100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net), or a private LAN address with LAN fallback on.
  async function addAddress(text) {
    const addr = hello.stripHost(text);
    if (!hello.addressAllowed(addr, { lanFallback: !!lanFallback() })) { const e = new Error('address_not_allowed'); e.code = 'address_not_allowed'; throw e; }
    const a = await probe(addr, { timeoutMs: helloTimeoutMs, port: BRAIN_PORT });
    if (a && a.role !== 'hub') { const e = new Error('address_not_hub'); e.code = 'address_not_hub'; throw e; }
    const id = 'addr:' + addr.toLowerCase();
    const name = (a && a.name) || addr;
    const isTs = !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr);
    known.set(id, { name, host: addr, port: SYNC_PORT, tailscaleName: null });
    return { id, name, role: 'hub', online: true, tailscaleName: null, lanAddress: isTs ? null : addr };
  }

  async function pair({ hubId, onCode, promptCode }) {
    const where = known.get(hubId);
    if (!where || !where.host) throw new Error('no such device');
    const svc = getSync(); svc.enable();
    const r = await svc.pairWith({ host: where.host, port: where.port, onCode, promptCode, timeoutMs, peerRole: 'hub' });
    const peer = svc.store.getPeer(r.id);
    return { pairKey: peer ? peer.pairKey : '', hub: { id: hubId, name: r.name, tailscaleName: where.tailscaleName || null, lanAddress: where.lanAddress || null } };
  }
  return { discover, pair, addAddress };
}
module.exports = { createSetupHub };
