// Built by Hari - MIT License
'use strict';
// Reads PC Manager's local API over loopback (127.0.0.1 only, bearer token). Discovery name "pcmanager" ("pc-manager" and the
// legacy api.json are accepted too). PC Manager not installed or not running is a normal answer ({present:false}), never an error.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function kitDiscoveryDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.HARI_APPS_DIR) return path.join(env.HARI_APPS_DIR, 'discovery');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'HariApps', 'discovery');
  return path.join(home, 'Library', 'Application Support', 'HariApps', 'discovery');
}
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const NAMES = ['pcmanager.json', 'pc-manager.json', 'api.json'];
const ABSENT = Object.freeze({ present: false, stats: null, gameMode: null, detect: null });

function createPcmReader({ discoveryDir = kitDiscoveryDir(), fetch = globalThis.fetch, alive = pidAlive, timeoutMs = 1500 } = {}) {
  function endpoint() {
    for (const n of NAMES) {
      let d; try { d = JSON.parse(fs.readFileSync(path.join(discoveryDir, n), 'utf8')); } catch { continue; }
      if (!d || d.host !== '127.0.0.1' || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535) continue;
      if (d.pid && !alive(d.pid)) continue;
      let token; try { token = fs.readFileSync(d.tokenPath, 'utf8').trim(); } catch { continue; }
      if (!token || token.length > 200) continue;
      return { base: `http://127.0.0.1:${d.port}`, token };
    }
    return null;
  }
  // -> {status, json} (json null on a non-2xx answer such as 503) or null when nothing answered (refused, timeout)
  async function get(ep, p) {
    try {
      const r = await fetch(ep.base + p, { headers: { authorization: `Bearer ${ep.token}` }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      let json = null; try { json = await r.json(); } catch { json = null; }
      return { status: r.status, json: r.ok ? json : null };
    } catch { return null; }
  }
  return {
    /** cheap synchronous check: small file reads only, no network */
    installed: () => endpoint() !== null,
    /** -> {present, stats, gameMode, detect}; a body that did not come back is null. present=false when PC Manager is not there. */
    async read() {
      const ep = endpoint();
      if (!ep) return ABSENT;
      const [s, g, d] = await Promise.all([get(ep, '/v1/system_stats'), get(ep, '/v1/game_mode'), get(ep, '/v1/game_detect')]);
      if (!s && !g && !d) return ABSENT; // stale discovery file, nothing listens
      return { present: true, stats: s && s.json, gameMode: g && g.json, detect: d && d.json };
    },
  };
}

module.exports = { createPcmReader, kitDiscoveryDir };
