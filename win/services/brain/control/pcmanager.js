// Built by Hari - MIT License
'use strict';
// PC Manager local API (loopback only, bearer token from the file named in its discovery file: the kit's pcmanager.json first, then the legacy api.json):
// GET /v1/system_stats, GET|POST /v1/game_mode. Everything is null-safe: PC Manager absent or odd answers -> null, never a throw.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const localAppData = () => process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const defaultDiscoveryPath = () => path.join(localAppData(), 'BuiltByHari', 'PC-Manager', 'api.json');
/** Kit discovery file the Electron PC Manager registers (read first): <HARI_APPS_DIR or LOCALAPPDATA\HariApps>\discovery\pcmanager.json. */
const kitDiscoveryPath = () => path.join(process.env.HARI_APPS_DIR || path.join(localAppData(), 'HariApps'), 'discovery', 'pcmanager.json');

// discoveryPath may be one path or a list, tried in order; the default is the kit file, then the legacy api.json.
function createPcManagerClient({ discoveryPath = [kitDiscoveryPath(), defaultDiscoveryPath()], fetch: doFetch = globalThis.fetch, timeoutMs = 2500 } = {}) {
  const paths = Array.isArray(discoveryPath) ? discoveryPath : [discoveryPath];
  function discoverFrom(from) {
    let d; try { d = JSON.parse(fs.readFileSync(from, 'utf8')); } catch { return null; }
    if (!d || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535) return null;
    if (d.host && !['127.0.0.1', 'localhost', '::1'].includes(d.host)) return null;
    if (d.pid) { try { process.kill(d.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; } }
    let token; try { token = fs.readFileSync(d.tokenPath || path.join(path.dirname(from), 'api.token'), 'utf8').trim(); } catch { return null; }
    return token && token.length <= 200 ? { base: `http://127.0.0.1:${d.port}`, token } : null;
  }
  function discover() { for (const p of paths) { const r = discoverFrom(p); if (r) return r; } return null; }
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
module.exports = { createPcManagerClient, defaultDiscoveryPath, kitDiscoveryPath };
