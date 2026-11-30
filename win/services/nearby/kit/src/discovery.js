// Built by Hari - MIT License
'use strict';
// LocalSend v2 discovery: UDP multicast announce/listen, plus HTTP register probing as the fallback.
// Only runs while the owner has started Nearby. Messages carry device info only, no keys or content.
const dgram = require('node:dgram');
const P = require('./protocol');
const client = require('./client');

function createDiscovery({ getInfo, identity, targets, multicastAddress = P.MULTICAST_ADDRESS, multicastPort = P.DEFAULT_PORT, onPeer, onError = () => {} }) {
  let listener = null;
  const lanTargets = targets.filter((t) => t.kind === 'private' || t.kind === 'loopback' || t.kind === 'tailscale');
  const encode = (announce) => Buffer.from(JSON.stringify({ ...getInfo(), announce }));

  async function answer(peer, ownInfo) {
    // Preferred reply: HTTP register to the announcer. Fallback: multicast reply with announce:false.
    try {
      const got = await client.register(peer, ownInfo, { identity });
      if (got) return onPeer(got);
    } catch { /* fall through */ }
    sendMulticast(false);
  }

  function onMessage(msg, rinfo) {
    let o; try { o = JSON.parse(msg.toString('utf8')); } catch { return; }
    const info = P.parseInfo(o);
    if (!info || info.fingerprint === getInfo().fingerprint || !info.port) return;
    const peer = { ...info, address: rinfo.address };
    onPeer(peer);
    if (info.announce) answer(peer, getInfo());
  }

  function start() {
    return new Promise((resolve) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', onMessage);
      s.on('error', (e) => { onError(e); try { s.close(); } catch { /* closed */ } if (listener === s) listener = null; resolve(false); });
      s.bind(multicastPort, () => {
        for (const t of lanTargets) { try { s.addMembership(multicastAddress, t.address); } catch (e) { onError(e); } }
        listener = s; resolve(true);
      });
    });
  }

  // Announce from every eligible interface (so the packet leaves via the right network).
  function sendMulticast(announce = true) {
    const buf = encode(announce);
    for (const t of lanTargets.filter((x) => x.kind === 'private')) {
      const s = dgram.createSocket('udp4');
      s.on('error', () => { try { s.close(); } catch { /* closed */ } });
      s.bind(0, t.address, () => {
        try { s.setMulticastInterface(t.address); s.setMulticastTTL(1); s.setMulticastLoopback(true); } catch { /* best effort */ }
        s.send(buf, multicastPort, multicastAddress, () => { try { s.close(); } catch { /* closed */ } });
      });
    }
  }

  function stop() { if (listener) { try { listener.close(); } catch { /* closed */ } listener = null; } }
  return { start, stop, announce: () => sendMulticast(true) };
}

// HTTP discovery: POST /register to one address. Resolves a peer or null. HTTPS only.
async function probe(address, ports, ownInfo, identity) {
  for (const port of ports) {
    for (const protocol of ['https']) {
      try {
        const got = await client.register({ address, port, protocol }, ownInfo, { identity });
        if (got) return got;
      } catch { /* try next */ }
    }
  }
  return null;
}

// Legacy-mode scan of the /24 around each private address (opt-in; ~254 short requests per network).
async function scanSubnets(targets, ports, ownInfo, onPeer, { concurrency = 32, identity } = {}) {
  const hosts = [];
  for (const t of targets.filter((x) => x.kind === 'private')) {
    const base = t.address.split('.').slice(0, 3).join('.');
    for (let i = 1; i < 255; i++) { const a = `${base}.${i}`; if (a !== t.address) hosts.push(a); }
  }
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < hosts.length) {
      const peer = await probe(hosts[next++], ports, ownInfo, identity);
      if (peer && peer.fingerprint !== ownInfo.fingerprint) onPeer(peer);
    }
  }));
}

module.exports = { createDiscovery, probe, scanSubnets };
