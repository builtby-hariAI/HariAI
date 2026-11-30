// Built by Hari - MIT License
'use strict';
// PC Manager local API (loopback only, bearer token from the file named in its discovery file api.json):
// GET /v1/system_stats, GET|POST /v1/game_mode. Everything is null-safe: PC Manager absent or odd answers -> null, never a throw.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const defaultDiscoveryPath = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'BuiltByHari', 'PC-Manager', 'api.json');

function createPcManagerClient({ discoveryPath = defaultDiscoveryPath(), fetch: doFetch = globalThis.fetch, timeoutMs = 2500 } = {}) {
  function discover() {
    let d; try { d = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')); } catch { return null; }
    if (!d || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535) return null;
    if (d.host && !['127.0.0.1', 'localhost', '::1'].includes(d.host)) return null;
    if (d.pid) { try { process.kill(d.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; } }
    let token; try { token = fs.readFileSync(d.tokenPath, 'utf8').trim(); } catch { return null; }
    return token && token.length <= 200 ? { base: `http://127.0.0.1:${d.port}`, token } : null;
  }
  async function call(method, route, body) {
    const d = discover();
    if (!d || !doFetch) return null;
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await doFetch(`${d.base}${route}`, { method, signal: ac.signal, redirect: 'error',
        headers: { Authorization: `Bearer ${d.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      if (!res.ok) return null;
      const j = await res.json();
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch { return null; } finally { clearTimeout(t); }
  }
  return {
    /** system_stats object (schema 1) or null. */
    stats: () => call('GET', '/v1/system_stats'),
    /** {active, since?} or null. */
    async gameMode() { const j = await call('GET', '/v1/game_mode'); return j && typeof j.active === 'boolean' ? j : null; },
    async setGameMode(active) { const j = await call('POST', '/v1/game_mode', { active: !!active }); return j && typeof j.active === 'boolean' ? j : null; },
  };
}
module.exports = { createPcManagerClient, defaultDiscoveryPath };
