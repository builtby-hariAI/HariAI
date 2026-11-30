// Built by Hari - MIT License
'use strict';
// The setup wizard's view of "find and pair the main device": a thin wrapper over the sync service (same commit-then-reveal pairing as
// Settings > Devices, 6 digits on both screens). Nothing here starts on its own: discover() and pair() run when the person presses a button.
const SYNC_PORT = 47821;

/**
 * @param {{getSync:()=>object}} o
 * @returns {{discover:()=>Promise<object[]>, pair:(o:{hubId:string,onCode:Function,promptCode:Function})=>Promise<{pairKey:string,hub:object}>}}
 */
function createSetupHub({ getSync, timeoutMs = 120000 }) {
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
    for (const p of tail) { // other devices on the person's own tailnet: HariAI cannot tell their role until they are paired
      if (seen.has(String(p.name).toLowerCase())) continue;
      const id = 'ts:' + p.dnsName;
      out.push({ id, name: p.name, role: null, online: true, tailscaleName: p.dnsName, lanAddress: null });
      known.set(id, { name: p.name, host: p.ip, port: SYNC_PORT, tailscaleName: p.dnsName });
    }
    return out;
  }

  async function pair({ hubId, onCode, promptCode }) {
    const where = known.get(hubId);
    if (!where || !where.host) throw new Error('no such device');
    const svc = getSync(); svc.enable();
    const r = await svc.pairWith({ host: where.host, port: where.port, onCode, promptCode, timeoutMs, peerRole: 'hub' });
    const peer = svc.store.getPeer(r.id);
    return { pairKey: peer ? peer.pairKey : '', hub: { id: hubId, name: r.name, tailscaleName: where.tailscaleName || null, lanAddress: where.lanAddress || null } };
  }
  return { discover, pair };
}
module.exports = { createSetupHub };
