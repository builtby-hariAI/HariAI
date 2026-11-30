// Built by Hari - MIT License
'use strict';
// LAN discovery by UDP broadcast beacon (fallback to mDNS). A beacon carries only
// {service, version, id, name, port}: no keys, no content. Discovery only suggests a
// host:port; trust always comes from pairing/pair keys. Tailscale or anywhere broadcast
// does not reach: enter host:port manually.
const dgram = require('node:dgram');

const DISCOVERY_PORT = 41234;
const SERVICE = 'hariai-sync';

function encode(info) {
  return Buffer.from(JSON.stringify({ service: SERVICE, v: 1, id: info.id, name: String(info.name).slice(0, 40), port: info.port }));
}
function decode(buf) {
  try {
    const o = JSON.parse(buf.toString('utf8'));
    if (o.service !== SERVICE || o.v !== 1 || !/^[0-9a-f]{32}$/.test(o.id) || !Number.isInteger(o.port) || o.port < 1 || o.port > 65535) return null;
    return { id: o.id, name: String(o.name || '').slice(0, 40), port: o.port };
  } catch { return null; }
}

function announce(info, { target = '255.255.255.255', port = DISCOVERY_PORT } = {}) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.bind(0, () => {
      s.setBroadcast(true);
      s.send(encode(info), port, target, () => { s.close(); resolve(); });
    });
    s.on('error', () => { try { s.close(); } catch { /* closed */ } resolve(); });
  });
}

// Listen for beacons for `ms`, return unique peers (excluding ignoreId) with the sender address.
function scan(ms, { port = DISCOVERY_PORT, ignoreId, bindAddress = '0.0.0.0' } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', (msg, rinfo) => {
      const d = decode(msg);
      if (d && d.id !== ignoreId) found.set(d.id, { ...d, host: rinfo.address });
    });
    s.on('error', () => { try { s.close(); } catch { /* closed */ } resolve([...found.values()]); });
    s.bind(port, bindAddress, () => setTimeout(() => { s.close(); resolve([...found.values()]); }, ms));
  });
}

module.exports = { announce, scan, encode, decode, DISCOVERY_PORT };
