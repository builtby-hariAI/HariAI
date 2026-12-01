// Built by Hari - MIT License
'use strict';
// HariAI home brain: lets a paired device (a friend's phone page, or a paired HariAI client) ask
// THIS machine's local model and get the answer streamed back. Rules:
//  - off unless started; only exists while HariAI is open (the host calls start()/stop());
//  - binds to the Tailscale IP only (plus the private LAN IP when lanMode is on). Never 0.0.0.0;
//  - every /api call needs a paired-device token. Pairing is commit-then-reveal (both sides commit to a key share, then reveal; both
//    screens show the same 6 digits, the person confirms on both; the token is derived from the shared secret and stored hashed).
//    The old plain 6-digit-code /api/pair exists only behind legacyCodePairing (default off);
//  - over Tailscale the peer must be the Tailscale node the device paired from (whois), else 403 peer_mismatch;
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
const { createCliWhois } = require('./whois');
const sc = require('../sync/crypto');
const hello = require('./hello');
const { serveIdentity } = require('./identity');

const DEFAULT_PORT = 47822;
const MAX_BODY = 64 * 1024;
const MAX_COMMITS = 3; // pairing sessions allowed per window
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
    tailscale = {}, log = () => {}, lanIps = privateLanIps, now = Date.now, phoneDir = PHONE_DIR, allowedHosts = [],
    control = null, devices: injectedDevices = null, legacyCodePairing = false, requirePeerIdentity = true, whois: whoisFn, remoteAddress = (socket) => socket.remoteAddress /* tests only */,
    hello: helloInfo = () => ({ role: 'standalone', name: '', pairing: false }), helloLimit = hello.HELLO_LIMIT, chatLimit = { max: 20, windowMs: 60000 }, pairLimit = { max: 10, windowMs: 60000 }, maxStreams = 2, idleTimeoutMs = 120000 } = opts;
  if (!model || typeof model.stream !== 'function') throw new Error('model.stream required');
  if (explicitHost && isWildcard(explicitHost)) throw new Error('refusing to bind a wildcard address');

  // ONE device store: the host may inject control.devices (a DeviceStore subclass on the same devices.json).
  const devices = injectedDevices || (control && control.devices) || new DeviceStore(dataDir);
  const chatLimiter = createLimiter({ ...chatLimit, now });
  const pairLimiter = createLimiter({ ...pairLimit, now });
  const helloLimiter = createLimiter({ ...helloLimit, now });
  const servers = [];
  const hosts = new Set(allowedHosts.map((h) => h.toLowerCase()));
  const peerOf = (req) => remoteAddress(req.socket);
  const whoisRaw = whoisFn || createCliWhois(tailscale);
  const whois = async (ip) => { try { return await whoisRaw(ip); } catch { return null; } };
  let pairing = null; // legacy: {code, expires, tries}
  let win = null; // commit-then-reveal window: {onCode, approve, expires}
  const sessions = new Map(); // sid -> pairing session
  let streams = 0;
  let bound = [];

  // ---------- pairing ----------
  function startPairing(ttlMs = 120000) {
    pairing = { code: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), expires: now() + ttlMs, tries: 0 };
    return { code: pairing.code, expiresAt: pairing.expires };
  }
  const cancelPairing = () => { pairing = null; win = null; sessions.clear(); if (control) control.closePairing(); };

  // Safe pairing window. onCode(sas) shows the 6 digits on this PC; approve(sas) resolves to the digits the person read off the
  // phone (null/undefined declines). One attempt per window.
  function openPairing({ ttlMs = 120000, onCode, approve } = {}) {
    if (typeof onCode !== 'function' || typeof approve !== 'function') throw new Error('onCode and approve required');
    // With hub control attached, control owns the one commit-then-reveal flow (same exchange, same store); we only open its window.
    if (control) { control.openPairing({ ttlMs, onCode, approve }); return { expiresAt: now() + ttlMs }; }
    sessions.clear();
    win = { onCode, approve, expires: now() + ttlMs };
    return { expiresAt: win.expires };
  }
  const digits = (s) => Buffer.from(String(s).replace(/\s+/g, ''));
  const b64 = (v, len) => {
    if (typeof v !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
    const b = Buffer.from(v, 'base64');
    return b.length === len ? b : null;
  };
  // A failed attempt must not burn the owner's window: up to MAX_COMMITS sessions per window; a successful pairing (or the expiry) closes it.
  const sweepSessions = () => { for (const [k, v] of sessions) if (now() > v.expires) sessions.delete(k); };
  const sweepTimer = setInterval(sweepSessions, 60000); if (sweepTimer.unref) sweepTimer.unref();
  function pairCommit(c) {
    sweepSessions();
    const w = win;
    if (!w || now() > w.expires) { win = null; return null; }
    w.commits = (w.commits || 0) + 1;
    if (w.commits >= MAX_COMMITS) win = null; // the last allowed session
    const eph = sc.newEphemeral(); const nR = crypto.randomBytes(16); const sid = crypto.randomBytes(8).toString('hex');
    sessions.set(sid, { commit: c, eph, nR, w, expires: now() + 120000, sas: null });
    return { sid, eph: eph.pub.toString('base64'), n: nR.toString('base64') };
  }
  function pairReveal(sid, ephI, nI) {
    const s = sessions.get(sid);
    if (!s || now() > s.expires || s.sas) { sessions.delete(sid); return false; }
    let secret;
    try {
      if (!sc.safeEqual(sc.sha256(ephI, nI), s.commit)) throw new Error('commitment');
      secret = sc.dh(s.eph.privateKey, ephI);
    } catch { sessions.delete(sid); return false; }
    s.transcript = Buffer.concat([ephI, nI, s.eph.pub, s.nR]); s.secret = secret; s.sas = sc.sasFromTranscript(s.transcript);
    try { s.w.onCode(s.sas); } catch { /* a display problem must not break pairing */ }
    return true;
  }
  // The phone's typed digits and the PC person's typed digits must both equal the SAS. Returns the derived token or null.
  async function pairConfirm(sid, typed) {
    const s = sessions.get(sid); sessions.delete(sid);
    if (!s || now() > s.expires || !s.sas || !sc.safeEqual(digits(typed), Buffer.from(s.sas))) return null;
    let back; try { back = await s.w.approve(s.sas); } catch { return null; }
    if (back == null || !sc.safeEqual(digits(back), Buffer.from(s.sas))) return null;
    if (win === s.w) win = null; // paired: the window is spent
    return sc.hkdf(s.secret, s.transcript, Buffer.from('hariai-pairkey')).toString('base64url');
  }
  async function safePair(req, res, url, tailnetPeer, ident = {}) {
    const lim = pairLimiter.take('all');
    const lim2 = pairLimiter.take(stripV6(peerOf(req)));
    if (!lim.ok || !lim2.ok) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readBody(req); } catch (e) { return json(res, e.message === 'too_large' ? 413 : 400, { error: e.message }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'bad_request' });
    switch (url.pathname) {
      case '/api/pair/commit': {
        const c = b64(body.c, 32);
        if (!c) return json(res, 400, { error: 'bad_request' });
        const r = pairCommit(c);
        return r ? json(res, 200, r) : json(res, 403, { error: 'pairing_closed' });
      }
      case '/api/pair/reveal': {
        const e = b64(body.eph, 32); const n = b64(body.n, 16);
        if (typeof body.sid !== 'string' || !e || !n) return json(res, 400, { error: 'bad_request' });
        return pairReveal(body.sid, e, n) ? json(res, 200, { ok: true }) : json(res, 403, { error: 'bad_code' });
      }
      case '/api/pair/confirm': {
        if (typeof body.sid !== 'string' || typeof body.code !== 'string') return json(res, 400, { error: 'bad_request' });
        let node = null;
        if (tailnetPeer) { // remember which Tailscale node this device is; refuse to pair a peer Tailscale cannot name
          const who = await whois(stripV6(peerOf(req)));
          if (!who) return json(res, 403, { error: 'peer_mismatch' });
          node = who.id;
        }
        const token = await pairConfirm(body.sid, body.code);
        if (!token) return json(res, 403, { error: 'bad_code' });
        return json(res, 200, { id: devices.addDerived(token, body.name, node, ident.login) });
      }
      default: return json(res, 404, { error: 'not_found' });
    }
  }
  // Wrong guesses are counted per source address, so a stranger cannot burn the code the owner is about to use.
  function tryPair(code, name, src = '') {
    if (!pairing || now() > pairing.expires) { pairing = null; return null; }
    pairing.bySrc = pairing.bySrc || new Map();
    if ((pairing.bySrc.get(src) || 0) >= 5) return null;
    pairing.tries++;
    const given = String(code || '');
    const ok = /^[0-9]{6}$/.test(given) && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pairing.code)); // digits only: a multi-byte guess can never make the buffers differ in length
    if (!ok) { pairing.bySrc.set(src, (pairing.bySrc.get(src) || 0) + 1); if (pairing.tries >= 100) pairing = null; return null; }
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
    // Game Mode on this hub holds only requests that would run its LOCAL model (the GPU). A model that sets `local: false`
    // (AI-brain-routed) may still be served. Unknown means local.
    if (gameMode() && model.local !== false) return [503, 'game_mode'];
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

  async function api(req, res, url, tailnetPeer) {
    // Hub control answers caps/control/pair routes first. It still answers in Game Mode (the phone must be able to end it), so it runs before refusal().
    if (!appOpen()) return json(res, 503, { error: 'app_closed' });
    // Tailscale-User-* headers are only believable from the local serve proxy (loopback); from anywhere else they are a forgery.
    const ident = serveIdentity(req.headers, peerOf(req));
    if (ident.present && !ident.trusted) return json(res, 403, { error: 'bad_identity' });
    if (control && await control.serve(req, res)) return;
    const r = refusal();
    if (r) return json(res, r[0], { error: r[1] });
    if (req.method === 'POST' && url.pathname.startsWith('/api/pair/')) return safePair(req, res, url, tailnetPeer, ident);
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      if (!legacyCodePairing) return json(res, 404, { error: 'not_found' });
      // Behind `tailscale serve` every phone shares one source address, so pairing attempts are also counted globally.
      const lim = pairLimiter.take('all');
      const lim2 = pairLimiter.take(stripV6(peerOf(req)));
      if (!lim.ok || !lim2.ok) return json(res, 429, { error: 'rate_limited' });
      let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'bad_request' });
      const d = tryPair(body.code, body.name, stripV6(peerOf(req)));
      return d ? json(res, 200, { token: d.token, id: d.id }) : json(res, 403, { error: 'bad_code' });
    }
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const dev = m && devices.verify(m[1]);
    if (!dev) return json(res, 401, { error: 'not_paired' });
    // Behind `tailscale serve` the token is not the only factor: a device paired as a Tailscale user must keep coming as that user.
    if (dev.login && ident.login !== dev.login) return json(res, 403, { error: 'peer_mismatch' });
    // A tailnet peer must be the Tailscale node the device paired from (a stolen token alone is not enough).
    if (tailnetPeer && requirePeerIdentity) {
      const who = await whois(stripV6(peerOf(req)));
      if (!who || !dev.node || dev.node !== who.id) return json(res, 403, { error: 'peer_mismatch' });
    }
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

  async function serveHello(req, res, src) {
    if (req.method !== 'GET') return json(res, 405, { error: 'method' });
    const a = stripV6(peerOf(req));
    const tailnet = ts.isTailscaleIp(a) || /^fd7a:115c:a1e0:/i.test(a);
    if (!tailnet && !(lanMode && src === 'lan')) { req.socket.destroy(); return; } // never LAN unless LAN mode is on; loopback is the PC itself
    if (!helloLimiter.take(a).ok) return json(res, 429, { error: 'rate_limited' });
    if (tailnet) { whois(a).then((w) => { if (w) log(`hello from ${w.name}`); }).catch(() => {}); } // log the caller; never required
    let info; try { info = helloInfo() || {}; } catch { info = {}; }
    return json(res, 200, hello.buildHello(info));
  }

  async function handler(req, res) {
    try {
      const src = sourceClass(peerOf(req));
      if (src === 'refuse') { req.socket.destroy(); return; }
      // The discovery hint: unauthenticated, tailnet only (LAN only with LAN mode), one tiny fixed reply, rate limited per peer.
      if ((req.url || '').split('?')[0] === '/api/hello') return await serveHello(req, res, src);
      if (src === 'https_required') return json(res, 421, { error: 'https_required' });
      if (hosts.size && !hostAllowed(req.headers.host)) return json(res, 421, { error: 'bad_host' });
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) {
        const a = stripV6(peerOf(req));
        return await api(req, res, url, ts.isTailscaleIp(a) && !bound.includes(a));
      }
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
    clearInterval(sweepTimer);
    cancelPairing();
    const all = servers.splice(0);
    bound = [];
    await Promise.all(all.map((s) => new Promise((ok) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(ok); })));
  }

  return { start, stop, startPairing, openPairing, cancelPairing, listDevices: () => devices.list(), unpair: (id) => devices.remove(id),
    get running() { return servers.length > 0; }, get hosts() { return bound.slice(); } };
}

module.exports = { createBrainServer, classifySource, DEFAULT_PORT };
