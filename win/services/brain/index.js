// Built by Hari - MIT License
'use strict';
// HariAI home brain: lets a paired device (a friend's phone page, or a paired HariAI client) ask
// THIS machine's local model and get the answer streamed back. Rules:
//  - off unless started; only exists while HariAI is open (the host calls start()/stop());
//  - binds to the Tailscale IP only (plus the private LAN IP when lanMode is on). Never 0.0.0.0;
//  - every /api call needs a paired-device token (pair by 6-digit code shown in HariAI);
//  - refused while Game Mode is on (checked before and during a stream);
//  - rate limited; small bodies; no logging of prompts; no third-party requests.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('../sync/tailscale');
const { DeviceStore } = require('./devices');
const { createLimiter } = require('./ratelimit');

const DEFAULT_PORT = 47822;
const MAX_BODY = 64 * 1024;
const MAX_MESSAGES = 40;
const MAX_TEXT = 8000;
const PHONE_DIR = path.join(__dirname, '..', '..', 'phone');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const isWildcard = (h) => ['0.0.0.0', '::', '', '0', '[::]'].includes(String(h));
const isLoopback = (a) => /^(127\.|::1$)/.test(a);
const stripV6 = (a) => String(a || '').replace(/^::ffff:/, '');
const isPrivateLan = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);

function privateLanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal && isPrivateLan(i.address)) out.push(i.address);
  return out;
}

/**
 * Who may talk to the brain, by source address. 'serve' = loopback or this PC's own address (the `tailscale serve` HTTPS proxy, or the PC itself);
 * 'https_required' = another tailnet device reaching the plain-HTTP port directly (the phone page must come through `tailscale serve` HTTPS);
 * 'lan' = private LAN, only with LAN mode on; 'refuse' = anything else.
 */
function classifySource(addr, { bound = [], lanMode = false } = {}) {
  const a = stripV6(addr);
  if (isLoopback(a) || bound.map((b) => String(b).toLowerCase()).includes(a.toLowerCase())) return 'serve';
  if (ts.isTailscaleIp(a)) return lanMode ? 'serve' : 'https_required';
  if (lanMode && isPrivateLan(a)) return 'lan';
  return 'refuse';
}

function createBrainServer(opts) {
  const { dataDir, model, gameMode = () => false, appOpen = () => true, lanMode = false, host: explicitHost, port = DEFAULT_PORT,
    tailscale = {}, lanIps = privateLanIps, now = Date.now, phoneDir = PHONE_DIR, allowedHosts = [],
    chatLimit = { max: 20, windowMs: 60000 }, pairLimit = { max: 10, windowMs: 60000 }, maxStreams = 2, idleTimeoutMs = 120000 } = opts;
  if (!model || typeof model.stream !== 'function') throw new Error('model.stream required');
  if (explicitHost && isWildcard(explicitHost)) throw new Error('refusing to bind a wildcard address');

  const devices = new DeviceStore(dataDir);
  const chatLimiter = createLimiter({ ...chatLimit, now });
  const pairLimiter = createLimiter({ ...pairLimit, now });
  const servers = [];
  const hosts = new Set(allowedHosts.map((h) => h.toLowerCase()));
  let pairing = null; // {code, expires, tries}
  let streams = 0;
  let bound = [];

  // ---------- pairing ----------
  function startPairing(ttlMs = 120000) {
    pairing = { code: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), expires: now() + ttlMs, tries: 0 };
    return { code: pairing.code, expiresAt: pairing.expires };
  }
  const cancelPairing = () => { pairing = null; };
  function tryPair(code, name) {
    if (!pairing || now() > pairing.expires) { pairing = null; return null; }
    pairing.tries++;
    const given = String(code || '');
    const ok = given.length === 6 && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pairing.code));
    if (!ok) { if (pairing.tries >= 5) pairing = null; return null; }
    pairing = null; // one device per code
    return devices.add(name);
  }

  // ---------- helpers ----------
  const json = (res, status, obj, extra = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(JSON.stringify(obj));
  };
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { if (size - c.length <= MAX_BODY) { reject(new Error("too_large")); req.resume(); } } else chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad_json')); } });
      req.on('error', reject);
    });
  }
  const sourceClass = (addr) => classifySource(addr, { bound, lanMode });
  function hostAllowed(h) {
    const raw = String(h || '').toLowerCase();
    return hosts.has(raw) || hosts.has(raw.replace(/:\d+$/, ''));
  }
  function validMessages(m) {
    if (!Array.isArray(m) || !m.length || m.length > MAX_MESSAGES) return null;
    const out = [];
    for (const x of m) {
      if (!x || !['user', 'assistant'].includes(x.role) || typeof x.content !== 'string' || x.content.length > MAX_TEXT) return null;
      out.push({ role: x.role, content: x.content });
    }
    return out[out.length - 1].role === 'user' ? out : null;
  }

  // Refusals shared by every API call. Returns [status, code] or null.
  function refusal() {
    if (!appOpen()) return [503, 'app_closed'];
    if (gameMode()) return [503, 'game_mode'];
    return null;
  }

  async function chat(req, res, dev) {
    const lim = chatLimiter.take(dev.id);
    if (!lim.ok) return json(res, 429, { error: 'rate_limited' }, { 'retry-after': String(Math.ceil(lim.retryAfterMs / 1000)) });
    if (streams >= maxStreams) return json(res, 429, { error: 'busy' }, { 'retry-after': '5' });
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, e.message === 'too_large' ? 413 : 400, { error: e.message }); }
    const messages = validMessages(body.messages);
    if (!messages) return json(res, 400, { error: 'bad_messages' });
    streams++;
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    const send = (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
    try {
      for await (const tok of model.stream({ messages, signal: ac.signal, deviceId: dev.id })) {
        const r = refusal();
        if (r) { ac.abort(); send({ error: r[1] }); return; }
        if (ac.signal.aborted) return;
        send({ token: String(tok) });
      }
      send({ done: true });
    } catch {
      if (!ac.signal.aborted) send({ error: 'model_error' });
    } finally { streams--; if (!res.writableEnded) res.end(); }
  }

  async function api(req, res, url) {
    const r = refusal();
    if (r) return json(res, r[0], { error: r[1] });
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      // Behind `tailscale serve` every phone shares one source address, so pairing attempts are also counted globally.
      const lim = pairLimiter.take('all');
      const lim2 = pairLimiter.take(stripV6(req.socket.remoteAddress));
      if (!lim.ok || !lim2.ok) return json(res, 429, { error: 'rate_limited' });
      let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
      const d = tryPair(body.code, body.name);
      return d ? json(res, 200, { token: d.token, id: d.id }) : json(res, 403, { error: 'bad_code' });
    }
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const dev = m && devices.verify(m[1]);
    if (!dev) return json(res, 401, { error: 'not_paired' });
    if (url.pathname === '/api/status' && req.method === 'GET') return json(res, 200, { ok: true, device: dev.name, model: model.name || null });
    if (url.pathname === '/api/chat' && req.method === 'POST') return chat(req, res, dev);
    return json(res, 404, { error: 'not_found' });
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
    let rel; try { rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, ''); } catch { return json(res, 404, { error: 'not_found' }); }
    const abs = path.resolve(phoneDir, rel);
    if (!abs.startsWith(path.resolve(phoneDir) + path.sep)) return json(res, 404, { error: 'not_found' });
    let data; try { data = fs.readFileSync(abs); } catch { return json(res, 404, { error: 'not_found' }); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(abs)] || 'application/octet-stream', 'content-security-policy': CSP,
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  async function handler(req, res) {
    try {
      const src = sourceClass(req.socket.remoteAddress);
      if (src === 'refuse') { req.socket.destroy(); return; }
      if (src === 'https_required') return json(res, 421, { error: 'https_required' });
      if (hosts.size && !hostAllowed(req.headers.host)) return json(res, 421, { error: 'bad_host' });
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      return serveStatic(req, res, url);
    } catch { if (!res.headersSent) json(res, 500, { error: 'server_error' }); else res.end(); }
  }

  // ---------- lifecycle ----------
  async function resolveHosts() {
    if (explicitHost) return [explicitHost];
    let st;
    try { st = await ts.getStatus(tailscale); } catch { throw new Error('tailscale_unavailable'); }
    if (!st.running || !st.self) throw new Error('tailscale_not_running');
    if (st.self.dnsName) hosts.add(st.self.dnsName.toLowerCase());
    const list = [st.self.ip];
    if (lanMode) list.push(...lanIps());
    return list;
  }
  async function start() {
    if (servers.length) return { hosts: bound, port: servers[0].address().port };
    if (!appOpen()) throw new Error('app_closed');
    const list = await resolveHosts();
    if (list.some(isWildcard)) throw new Error('refusing to bind a wildcard address');
    let usePort = port;
    try {
      for (const h of list) {
        const s = http.createServer(handler);
        s.requestTimeout = idleTimeoutMs; s.headersTimeout = 15000;
        await new Promise((ok, bad) => { s.once('error', bad); s.listen(usePort, h, ok); });
        if (!usePort) usePort = s.address().port; // keep one port across addresses
        servers.push(s);
      }
    } catch (e) { await stop(); throw e; }
    bound = list;
    for (const h of list) { hosts.add(h.toLowerCase()); hosts.add(`${h}:${usePort}`.toLowerCase()); }
    return { hosts: bound, port: usePort };
  }
  async function stop() {
    cancelPairing();
    const all = servers.splice(0);
    bound = [];
    await Promise.all(all.map((s) => new Promise((ok) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(ok); })));
  }

  return { start, stop, startPairing, cancelPairing, listDevices: () => devices.list(), unpair: (id) => devices.remove(id),
    get running() { return servers.length > 0; }, get hosts() { return bound.slice(); } };
}

module.exports = { createBrainServer, classifySource, DEFAULT_PORT };
