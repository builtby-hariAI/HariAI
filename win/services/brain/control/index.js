// Built by Hari - MIT License
'use strict';
// Hub control for the phone: the Windows twin of the Swift HubCore routes (HomeHub/HubCore.swift @ cf15864).
// Handles /api/caps, /api/control/{targets,stats,game_mode,open_app}, /api/pair/{commit,reveal,confirm} and (only with
// legacyCodePairing) leaves /api/pair to the brain. handle() returns null for any other path so the brain server serves it.
//  - refused with app_closed when HariAI is closed; caps and control still answer in Game Mode (the phone must be able to end it);
//  - bearer token per device (stored hashed, rotate, revoke = unpair); tailnet peers must be the Tailscale node the device paired from
//    (tailscale whois) else 403 peer_mismatch; 30 control calls/min per device; bodies <= 64 KB;
//  - stats and Game Mode go through PC Manager's loopback API; open_app only starts apps found in the Start Menu list
//    (never a path or a command; shells and system tools are denied); each control call is one line in actions.log.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../sync/tailscale');
const { createLimiter } = require('../ratelimit');
const { ControlDevices } = require('./devices');
const { createPairing } = require('./pairing');
const { serveIdentity } = require('../identity');
const { createWhois } = require('./whois');
const { createPcManagerClient } = require('./pcmanager');
const { listInstalledApps, isDenied } = require('../../../ai/core/src/platform/apps');
const { createWinPlatform } = require('../../../ai/core/src/platform/win');

const MAX_BODY = 64 * 1024;
const stripV6 = (a) => String(a || '').replace(/^::ffff:/, '');
const simpleName = (s) => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= 40 && /^[A-Za-z0-9_-]+$/.test(s);
const b64 = (s) => { if (typeof s !== 'string') return null; const b = Buffer.from(s, 'base64'); return b.length ? b : null; };
const err = (status, code, headers) => ({ status, json: { error: code }, ...(headers ? { headers } : {}) });
const ok = (json, status = 200) => ({ status, json });

/**
 * @param {object} o
 * @param {string} o.dataDir  same dir as the brain (devices.json lives in <dataDir>/brain)
 * @param {()=>boolean} [o.appOpen] @param {()=>boolean} [o.gameMode] (brain's game-mode gate, for chat; control ignores it)
 * @param {()=>boolean} [o.allowControl] owner switch "Allow remote control" (default on, as the Swift hub)
 * @param {()=>string[]} [o.bound] addresses the hub listens on (the PC's own addresses skip the whois check)
 */
function createHubControl(o) {
  const { dataDir, appOpen = () => true, gameMode, allowControl = () => true, bound = () => [], now = Date.now,
    requirePeerIdentity = true, legacyCodePairing = false, actionsLog = null, appVersion = '0', modelName = () => null, features = () => ['brain'],
    busy = () => false, limits = { control: 30, pair: 10, windowMs: 60000 } } = o;
  const devices = o.devices || new ControlDevices(dataDir);
  const pairing = o.pairing || createPairing({ now });
  const whois = o.whois || createWhois();
  const pcm = o.pcmanager || createPcManagerClient();
  const listApps = o.listApps || (() => listInstalledApps());
  const platform = o.platform || createWinPlatform({ listApps, ...(o.launch ? { launch: o.launch } : {}) });
  const controlLimiter = createLimiter({ max: limits.control, windowMs: limits.windowMs, now });
  const pairLimiter = createLimiter({ max: limits.pair, windowMs: limits.windowMs, now });

  function audit(action, target, result) {
    if (!actionsLog) return;
    try {
      fs.mkdirSync(path.dirname(actionsLog), { recursive: true });
      fs.appendFileSync(actionsLog, JSON.stringify({ time: new Date(now()).toISOString(), action, target, brain: 'local', dry_run: false, result }) + '\n');
    } catch { /* the log must never break the call */ }
  }

  /** The apps the phone may start: Start Menu names, minus shells and system tools, simple ASCII names only. */
  function allowedApps() {
    const seen = new Set();
    for (const a of listApps()) if (simpleName(a.name) && !isDenied(a.name)) seen.add(a.name);
    return [...seen].sort().slice(0, 200);
  }
  const targets = () => [{ id: 'hub', name: 'This PC', kind: 'hub', online: true, apps: allowedApps() }];

  function parse(req) {
    const body = req.body || Buffer.alloc(0);
    if (body.length > MAX_BODY) return { e: err(413, 'too_large') };
    if (!body.length) return { v: {} };
    try { const v = JSON.parse(Buffer.from(body).toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? { v } : { e: err(400, 'bad_json') }; } catch { return { e: err(400, 'bad_json') }; }
  }

  function capabilities() {
    const open = appOpen(); const game = gameMode ? !!gameMode() : false; const name = modelName();
    return { spec: 1, role: 'hub', app_version: appVersion,
      brain: { serving: open && !game && name != null, models: name ? [name] : [], busy: !!busy() },
      game_mode: game, features: features(),
      control: { version: 1, endpoints: ['targets', 'stats', 'game_mode', 'open_app'] },
      limits: { chat_per_minute: 20, max_messages: 40, max_text: 8000 } };
  }

  async function safePair(req, tailnetPeer, ident = {}) {
    const a = pairLimiter.take('all'); const b = pairLimiter.take(stripV6(req.remoteAddress));
    if (!a.ok || !b.ok) return err(429, 'rate_limited');
    const p = parse(req); if (p.e) return p.e;
    const body = p.v;
    switch (req.path) {
      case '/api/pair/commit': {
        const c = b64(body.c); if (!c) return err(400, 'bad_request');
        const r = pairing.commit(c); if (!r) return err(403, 'pairing_closed');
        return ok({ sid: r.sid, eph: r.eph.toString('base64'), n: r.n.toString('base64') });
      }
      case '/api/pair/reveal': {
        const e = b64(body.eph); const n = b64(body.n);
        if (typeof body.sid !== 'string' || !e || !n) return err(400, 'bad_request');
        return pairing.reveal(body.sid, e, n) ? ok({ ok: true }) : err(403, 'bad_code');
      }
      case '/api/pair/confirm': {
        if (typeof body.sid !== 'string' || typeof body.code !== 'string') return err(400, 'bad_request');
        let node = null;
        if (tailnetPeer) { // remember which Tailscale node this device is; refuse a peer Tailscale cannot name
          const n = await whois(stripV6(req.remoteAddress));
          if (!n) return err(403, 'peer_mismatch');
          node = n.id;
        }
        const token = await pairing.confirm(body.sid, body.code);
        if (!token) return err(403, 'bad_code');
        return ok({ id: devices.addDerived(token, body.name, node, ident.login) });
      }
      default: return err(404, 'not_found');
    }
  }

  async function control(req) {
    const route = req.path.slice('/api/control/'.length);
    const target = (req.query && req.query.target) || 'hub';
    const p = req.method === 'POST' ? parse(req) : { v: {} };
    if (p.e) return p.e;
    const body = p.v;
    if (req.method === 'GET' && route === 'targets') return ok({ targets: targets() });
    if (req.method === 'GET' && route === 'stats') {
      if (!simpleName(target)) return err(400, 'bad_request');
      if (target !== 'hub') return err(404, 'unknown_target');
      const s = await pcm.stats();
      audit('system_stats', 'hub', s ? 'ok' : 'error');
      return s ? ok({ target, stats: s }) : err(502, 'target_unreachable');
    }
    if (route === 'game_mode' && req.method === 'GET') {
      if (!simpleName(target)) return err(400, 'bad_request');
      if (target !== 'hub') return err(404, 'unknown_target');
      const g = await pcm.gameMode();
      audit('game_mode', 'hub status', g ? 'ok' : 'error');
      return g ? ok({ target, active: g.active, ...(typeof g.since === 'string' ? { since: g.since } : {}) }) : err(502, 'target_unreachable');
    }
    if (route === 'game_mode' && req.method === 'POST') {
      const id = body.target === undefined ? 'hub' : body.target;
      if (!simpleName(id) || typeof body.active !== 'boolean') return err(400, 'bad_request');
      if (id !== 'hub') return err(404, 'unknown_target');
      const g = await pcm.setGameMode(body.active);
      audit('game_mode', body.active ? 'on' : 'off', g ? 'ok' : 'error');
      return g ? ok({ ok: true, target: id, active: g.active }) : err(502, 'target_unreachable');
    }
    if (route === 'open_app' && req.method === 'POST') {
      if (!simpleName(body.target) || !simpleName(body.app)) return err(400, 'bad_request');
      if (body.target !== 'hub') return err(404, 'unknown_target');
      if (!allowedApps().includes(body.app)) { audit('open_app', body.app, 'denied'); return err(403, 'app_not_allowed'); }
      try { await platform.openApp(body.app); } catch { audit('open_app', body.app, 'error'); return err(500, 'server_error'); }
      audit('open_app', body.app, 'ok');
      return ok({ ok: true, target: 'hub', app: body.app });
    }
    return err(404, 'not_found');
  }

  /**
   * @param {{method:string,path:string,query?:object,headers?:object,body?:Buffer,remoteAddress?:string}} req headers lower-case
   * @returns {Promise<{status:number,json:object,headers?:object}|null>} null = not a hub-control route
   */
  async function handle(req) {
    const p = req.path;
    const mine = p === '/api/caps' || p.startsWith('/api/control/') || p.startsWith('/api/pair/') || p === '/api/pair';
    if (!mine) return null;
    if (!appOpen()) return err(503, 'app_closed');
    if (p === '/api/pair') return legacyCodePairing ? null : err(404, 'not_found'); // plain-code pairing only behind the flag
    const a = stripV6(req.remoteAddress);
    // Tailscale-User-* headers are only believable from the local serve proxy (loopback); from anywhere else they are a forgery.
    const ident = serveIdentity(req.headers, a);
    if (ident.present && !ident.trusted) return err(403, 'bad_identity');
    const tailnetPeer = ts.isTailscaleIp(a) && !bound().map((x) => String(x).toLowerCase()).includes(a.toLowerCase());
    if (p.startsWith('/api/pair/')) return req.method === 'POST' ? safePair(req, tailnetPeer, ident) : err(404, 'not_found');
    const m = /^Bearer (.+)$/.exec((req.headers && req.headers.authorization) || '');
    const dev = m && devices.verify(m[1]);
    if (!dev) return err(401, 'not_paired');
    if (dev.login && ident.login !== dev.login) return err(403, 'peer_mismatch'); // behind `tailscale serve` the token is not the only factor
    if (tailnetPeer && requirePeerIdentity) {
      const node = await whois(a);
      if (!node || !dev.node || dev.node !== node.id) return err(403, 'peer_mismatch');
    }
    if (p === '/api/caps') return req.method === 'GET' ? ok(capabilities()) : err(404, 'not_found');
    if (!allowControl()) return err(403, 'control_off');
    const lim = controlLimiter.take(dev.id);
    if (!lim.ok) return err(429, 'rate_limited', { 'retry-after': String(Math.ceil(lim.retryAfterMs / 1000)) });
    return control(req);
  }

  /** Node http adapter: true when the request was answered. Call it first in the brain's api(). */
  async function serve(req, res) {
    const url = new URL(req.url, 'http://x');
    const chunks = []; let size = 0; let over = false;
    if (req.method === 'POST') {
      await new Promise((resolve) => {
        req.on('data', (c) => { size += c.length; if (size > MAX_BODY) over = true; else chunks.push(c); });
        req.on('end', resolve); req.on('error', resolve);
      });
    }
    const r = await handle({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers,
      body: over ? Buffer.alloc(MAX_BODY + 1) : Buffer.concat(chunks), remoteAddress: req.socket.remoteAddress });
    if (!r) return false;
    res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(r.headers || {}) });
    res.end(JSON.stringify(r.json));
    return true;
  }

  return { handle, serve, devices, pairing,
    openPairing: (opts) => pairing.open(opts), closePairing: () => pairing.close(),
    listDevices: () => devices.list(), rotateToken: (id) => devices.rotate(id), unpair: (id) => devices.revoke(id), allowedApps };
}

module.exports = { createHubControl, simpleName };
