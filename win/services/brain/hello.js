// Built by Hari - MIT License
'use strict';
// GET /api/hello: the one unauthenticated discovery hint. It lets a setup wizard on the same tailnet learn "this is a HariAI hub"
// before any pairing. The reply is EXACTLY {app, role, name, protocol, pairing}: no stats, no ids, no keys, no versions.
// Shared with the Swift side through Vectors/hub-hello.json (HubHello.swift).
const http = require('node:http');
const ts = require('../sync/tailscale');

const PROTOCOL = [1, 2];
const ROLES = ['hub', 'satellite', 'standalone'];
const NAME_MAX = 40;
const DEFAULT_NAME = 'HariAI hub'; // shown until the user sets a display name; never the host name (it often holds the owner's name)
const HELLO_LIMIT = { max: 10, windowMs: 60000 }; // per peer address

// Display name: user-set or hostname. Control characters out, trimmed, at most 40 characters.
function cleanName(raw, fallback = 'HariAI') {
  const clean = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const pick = clean(raw) || clean(fallback) || 'HariAI';
  return Array.from(pick).slice(0, NAME_MAX).join('').trim();
}
function buildHello({ role, name, pairing, fallbackName } = {}) {
  return { app: 'HariAI', role: ROLES.includes(role) ? role : 'standalone', name: cleanName(name, fallbackName),
    protocol: PROTOCOL.slice(), pairing: pairing ? 'open' : 'closed' };
}

// ---- address rules ----
const stripHost = (a) => String(a || '').trim().replace(/^\[|\]$/g, '').replace(/^(\[[^\]]+\]|[^:]+):\d+$/, '$1').replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '');
const isTailnetV6 = (a) => /^fd7a:115c:a1e0:/i.test(a);
const isPrivateLan = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
/** 100.64.0.0/10, fd7a:115c:a1e0::/48 or *.ts.net. */
function isTailnetAddress(addr) {
  const a = stripHost(addr).toLowerCase();
  if (!a) return false;
  return ts.isTailscaleIp(a) || isTailnetV6(a) || /^([a-z0-9-]+\.)+ts\.net$/.test(a);
}
/** Tailnet always; with the LAN fallback setting on also a private LAN address, a .local name or a one-word name (same as HubHostPolicy.swift). */
function addressAllowed(addr, { lanFallback = false } = {}) {
  const a = stripHost(addr).toLowerCase();
  if (isTailnetAddress(a)) return true;
  if (!lanFallback || !a) return false;
  if (isPrivateLan(a)) return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(a)) return true;
  return /^[a-z0-9-]+$/.test(a) && !/^\d+$/.test(a);
}

// ---- client side: ask one address ----
const KEYS = ['app', 'name', 'pairing', 'protocol', 'role'];
/** Returns {role, name, pairing:'open'|'closed'} or null (no answer, not HariAI, or a reply that is not exactly the hello shape). */
function parseHello(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j) || Object.keys(j).sort().join() !== KEYS.join()) return null;
  if (j.app !== 'HariAI' || !ROLES.includes(j.role) || typeof j.name !== 'string' || j.name.length > NAME_MAX * 2) return null;
  if (!Array.isArray(j.protocol) || !j.protocol.every((n) => Number.isInteger(n)) || !['open', 'closed'].includes(j.pairing)) return null;
  return { role: j.role, name: cleanName(j.name, ''), pairing: j.pairing };
}
function probeHello(host, { port = 47822, timeoutMs = 1500, get = http.get } = {}) {
  return new Promise((resolve) => {
    let done = false; const fin = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let req;
    const timer = setTimeout(() => { try { req && req.destroy(); } catch { /* gone */ } fin(null); }, timeoutMs);
    try {
      const h = stripHost(host);
      req = get({ host: h, port, path: '/api/hello', method: 'GET', timeout: timeoutMs, headers: { accept: 'application/json' } }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return fin(null); }
        let size = 0; const chunks = [];
        res.on('data', (c) => { size += c.length; if (size > 2048) { res.destroy(); fin(null); } else chunks.push(c); });
        res.on('end', () => { try { fin(parseHello(JSON.parse(Buffer.concat(chunks).toString('utf8')))); } catch { fin(null); } });
        res.on('error', () => fin(null));
      });
      req.on('error', () => fin(null)); req.on('timeout', () => { req.destroy(); fin(null); });
    } catch { fin(null); }
  });
}
/** Probe many hosts, at most `parallel` at once. Resolves [{host, hello}] in input order (hello null = no answer). */
async function probeAll(hosts, { parallel = 8, probe = probeHello, ...opts } = {}) {
  const out = new Array(hosts.length); let next = 0;
  const worker = async () => { while (next < hosts.length) { const i = next++; out[i] = { host: hosts[i], hello: await probe(hosts[i], opts) }; } };
  await Promise.all(Array.from({ length: Math.min(parallel, hosts.length) }, worker));
  return out;
}

module.exports = { DEFAULT_NAME, PROTOCOL, ROLES, NAME_MAX, HELLO_LIMIT, cleanName, buildHello, parseHello, isTailnetAddress, addressAllowed, probeHello, probeAll, stripHost };
