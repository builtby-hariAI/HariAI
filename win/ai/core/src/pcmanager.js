// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Default discovery file written by PC Manager: %LOCALAPPDATA%\BuiltByHari\PC-Manager\api.json */
/** Kit discovery file PC Manager registers: %LOCALAPPDATA%HariAppsdiscoverypcmanager.json (the old api.json folder is the fallback). */
function kitDiscoveryPath() {
  const base = process.env.HARI_APPS_DIR ? process.env.HARI_APPS_DIR : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'HariApps');
  return path.join(base, 'discovery', 'pcmanager.json');
}
function defaultDiscoveryPath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'BuiltByHari', 'PC-Manager', 'api.json');
}

/**
 * Game Mode through PC Manager's local API (127.0.0.1 only, bearer token from the file named in the discovery file).
 * Assumed contract (same shape as HariAI's own local API): GET /v1/game_mode -> {active:boolean}; POST /v1/game_mode {active:boolean}.
 * Without PC Manager everything reports "unavailable" and never throws. isOn() is synchronous (cached; refresh() updates it).
 * @param {{discoveryPath?:string, fetch?:Function, ttlMs?:number, timeoutMs?:number}} [o]
 */
function createPcManagerGameMode(o = {}) {
  const candidates = o.discoveryPath ? [o.discoveryPath] : [kitDiscoveryPath(), defaultDiscoveryPath()];
  const doFetch = o.fetch || globalThis.fetch;
  const ttl = o.ttlMs ?? 2000;
  const timeoutMs = o.timeoutMs ?? 2500;
  let cache = { on: false, at: 0, available: false };

  function discover() {
    let d = null;
    for (const f of candidates) { try { d = JSON.parse(fs.readFileSync(f, 'utf8')); break; } catch { /* next */ } }
    if (!d) return null;
    if (!d || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535) return null;
    if (d.host && !['127.0.0.1', 'localhost', '::1'].includes(d.host)) return null; // loopback only
    if (d.pid && !pidAlive(d.pid)) return null;
    let token;
    try { token = fs.readFileSync(d.tokenPath, 'utf8').trim(); } catch { return null; }
    if (!token || token.length > 200) return null;
    return { base: `http://127.0.0.1:${d.port}`, token };
  }
  function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

  async function req(method, body) {
    const d = discover();
    if (!d || !doFetch) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await doFetch(`${d.base}/v1/game_mode`, {
        method, signal: ac.signal, redirect: 'error',
        headers: { Authorization: `Bearer ${d.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) return null;
      const j = await res.json();
      return typeof j.active === 'boolean' ? j : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }

  return {
    name: 'pc-manager',
    /** Re-read the state from PC Manager. Resolves {available, on}. */
    async refresh() {
      const j = await req('GET');
      // Fail closed: if Game Mode was on and PC Manager goes quiet, it stays on until PC Manager answers again.
      cache = j ? { on: j.active, at: Date.now(), available: true } : { on: cache.on, at: Date.now(), available: false };
      return { available: cache.available, on: cache.on };
    },
    /** Synchronous cached answer (false when PC Manager is not there). Kick a background refresh when stale. */
    isOn() {
      if (Date.now() - cache.at > ttl) { cache.at = Date.now(); this.refresh().catch(() => {}); }
      return cache.on;
    },
    get available() { return cache.available; },
    async set(on) {
      const j = await req('POST', { active: !!on });
      if (!j) throw new Error('PC Manager is not reachable');
      cache = { on: j.active, at: Date.now(), available: true };
    },
  };
}
module.exports = { createPcManagerGameMode, defaultDiscoveryPath, kitDiscoveryPath };
