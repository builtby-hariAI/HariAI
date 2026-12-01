// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

/** Legacy folder where PC Manager writes api.json / api.token. */
function discoveryDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'BuiltByHari', 'pc-manager');
  return path.join(home, 'Library', 'Application Support', 'BuiltByHari', 'pc-manager');
}

/** Kit discovery folder (hari-app-kit local-api-base): <LOCALAPPDATA>\HariApps\discovery, or $HARI_APPS_DIR\discovery. Apps register there by name (pcmanager.json, hariai.json). */
function kitDiscoveryDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.HARI_APPS_DIR) return path.join(env.HARI_APPS_DIR, 'discovery');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'HariApps', 'discovery');
  return path.join(home, 'Library', 'Application Support', 'HariApps', 'discovery');
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * Reads PC Manager's local API when it is installed and running. Otherwise everything quietly says "unknown / off".
 * isOn() is synchronous (cached); refresh() asks again. Nothing is shown to the user when PC Manager is absent.
 * Events: 'change' (Game Mode on/off, bool) and 'game' (a game started / ended, bool) while watch() runs.
 */
class PcManagerLink extends EventEmitter {
  /** dir = legacy api.json folder; kitDir = kit discovery folder (looked up first as `pcmanager.json`; null skips it). */
  constructor({ dir, kitDir, fetch = globalThis.fetch, alive = pidAlive, ttlMs = 5000 } = {}) {
    super();
    this.kitDir = kitDir === undefined ? (dir ? null : kitDiscoveryDir()) : kitDir;
    this.dir = dir || discoveryDir();
    this.fetch = fetch; this.alive = alive; this.ttlMs = ttlMs;
    this.cache = { active: false, since: null, available: false, at: 0 };
    this._timer = null;
  }
  _endpoint() {
    let d = null;
    if (this.kitDir) { try { d = JSON.parse(fs.readFileSync(path.join(this.kitDir, 'pcmanager.json'), 'utf8')); } catch { d = null; } }
    if (!d) { try { d = JSON.parse(fs.readFileSync(path.join(this.dir, 'api.json'), 'utf8')); } catch { return null; } }
    if (!d || d.host !== '127.0.0.1' || !Number.isInteger(d.port) || (d.pid && !this.alive(d.pid))) return null;
    let token;
    try { token = fs.readFileSync(d.tokenPath || path.join(this.dir, 'api.token'), 'utf8').trim(); } catch { return null; }
    return { base: `http://127.0.0.1:${d.port}`, token };
  }
  async _get(p) {
    const ep = this._endpoint();
    if (!ep) return null;
    try {
      const r = await this.fetch(ep.base + p, { headers: { authorization: `Bearer ${ep.token}` }, signal: AbortSignal.timeout(1500) });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }
  async refresh(force = false) {
    if (!force && Date.now() - this.cache.at < this.ttlMs) return this.status();
    const was = this.cache.active;
    const g = await this._get('/v1/game_mode');
    this.cache = g && typeof g.active === 'boolean'
      ? { active: g.active, since: g.since || null, available: true, at: Date.now() }
      // Fail closed: PC Manager stopped answering while Game Mode was on -> stay in Game Mode (local AI stays paused)
      // until PC Manager answers again or the person resumes (resume()).
      : { active: was, since: was ? this.cache.since : null, available: false, at: Date.now() };
    if (this.cache.active !== was) this.emit('change', this.cache.active);
    return this.status();
  }
  /** The person chose to resume while PC Manager is silent: clears the held Game Mode. */
  resume() { const was = this.cache.active; this.cache = { active: false, since: null, available: this.cache.available, at: Date.now() }; if (was) this.emit('change', false); }
  status() { return { active: this.cache.active, since: this.cache.since, available: this.cache.available }; }
  isOn() { return this.cache.active; }
  /** POST /v1/game_mode {active} on PC Manager's loopback API (the AI can only turn it ON; the user turns it off). */
  async set(on) {
    const ep = this._endpoint();
    if (!ep) throw new Error('PC Manager is not running.');
    let j = null;
    try {
      const r = await this.fetch(ep.base + '/v1/game_mode', { method: 'POST', headers: { authorization: `Bearer ${ep.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ active: !!on }), signal: AbortSignal.timeout(3000), redirect: 'error' });
      j = r.ok ? await r.json() : null;
    } catch { j = null; }
    if (!j || typeof j.active !== 'boolean') throw new Error('PC Manager did not accept the Game Mode change.');
    const was = this.cache.active;
    this.cache = { active: j.active, since: j.since || null, available: true, at: Date.now() };
    if (j.active !== was) this.emit('change', j.active);
    return this.status();
  }
  async stats() { return this._get('/v1/system_stats'); }
  /** PC Manager's "a game just started" signal: {detected, reason}, or null when PC Manager is not there. */
  async gameDetect() {
    const g = await this._get('/v1/game_detect');
    return g && typeof g.detected === 'boolean' ? { detected: g.detected, reason: g.reason || null } : null;
  }
  /** Poll while the app is open: one tiny loopback request per tick, nothing when PC Manager is absent. */
  watch(intervalMs = 5000) {
    this.unwatch();
    let last = false;
    const tick = async () => {
      await this.refresh(true);
      const g = await this.gameDetect();
      const now = !!(g && g.detected);
      if (now !== last) { last = now; this.emit('game', now, g); }
    };
    this._timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
    if (this._timer.unref) this._timer.unref();
    tick().catch(() => {});
  }
  unwatch() { if (this._timer) { clearInterval(this._timer); this._timer = null; } }
}
module.exports = { PcManagerLink, discoveryDir, kitDiscoveryDir };
