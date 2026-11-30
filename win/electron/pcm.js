// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Folder where PC Manager writes api.json / api.token (spec: local-api.md). */
function discoveryDir(env = process.env, platform = process.platform, home = require('node:os').homedir()) {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'BuiltByHari', 'pc-manager');
  return path.join(home, 'Library', 'Application Support', 'BuiltByHari', 'pc-manager');
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * Reads PC Manager's local API when it is installed and running. Otherwise everything quietly says "unknown / off".
 * isOn() is synchronous (cached); refresh() asks again. Nothing is shown to the user when PC Manager is absent.
 */
class PcManagerLink {
  constructor({ dir, fetch = globalThis.fetch, alive = pidAlive, ttlMs = 5000 } = {}) {
    this.dir = dir || discoveryDir();
    this.fetch = fetch; this.alive = alive; this.ttlMs = ttlMs;
    this.cache = { active: false, since: null, available: false, at: 0 };
  }
  _endpoint() {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(this.dir, 'api.json'), 'utf8')); } catch { return null; }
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
    const g = await this._get('/v1/game_mode');
    this.cache = g && typeof g.active === 'boolean'
      ? { active: g.active, since: g.since || null, available: true, at: Date.now() }
      : { active: false, since: null, available: false, at: Date.now() };
    return this.status();
  }
  status() { return { active: this.cache.active, since: this.cache.since, available: this.cache.available }; }
  isOn() { return this.cache.active; }
  /** PC Manager owns Game Mode; HariAI cannot switch it from here. */
  async set() { throw new Error('Game Mode is controlled by PC Manager.'); }
  async stats() { return this._get('/v1/system_stats'); }
}
module.exports = { PcManagerLink, discoveryDir };
