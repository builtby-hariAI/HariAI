// Built by Hari - MIT License
'use strict';
// Where the hub token lives. With `crypt` (Electron safeStorage = Windows DPAPI, CurrentUser) each secret is sealed
// (HARIENC1:<base64>, the same format as electron/atrest.js); plain files written by older versions are still read and are
// sealed once, on first use. Without `crypt` (or when OS encryption is unavailable) it stays an owner-only plain file.
// Never logged, never synced.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Sealer } = require('../../electron/atrest');

// The current user's SID from `whoami /user /fo csv /nh` -> "DOMAIN\user","S-1-5-21-...". Independent of the USERNAME env var.
function currentSid(exec = execFileSync) {
  try {
    const m = /"(S-1-[0-9-]+)"/.exec(String(exec('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })));
    return m ? m[1] : null;
  } catch { return null; }
}
function restrict(file, { platform = process.platform, exec = execFileSync } = {}) {
  try {
    if (platform === 'win32') {
      const sid = currentSid(exec);
      if (!sid) return false; // never grant to an empty or guessed name
      exec('icacls', [file, '/inheritance:r', '/grant:r', `*${sid}:F`], { stdio: 'ignore' });
    } else fs.chmodSync(file, 0o600);
    return true;
  } catch { return false; /* best effort */ }
}

// {get(name) -> string|null, set(name, value), delete(name)}
function fileSecrets(dataDir, { crypt = null } = {}) {
  const dir = path.join(dataDir, 'hubclient');
  const sealer = new Sealer(crypt);
  const file = (n) => path.join(dir, `${String(n).replace(/[^\w.-]/g, '_')}.secret`);
  const api = {
    get(name) {
      const f = file(name);
      const v = sealer.read(f); // plain or sealed; '' = sealed but unreadable (other Windows user)
      if (v) { try { sealer.seal(f); } catch { /* sealing is best effort; the plain value still works */ } } // one-time migration
      return v || null;
    },
    set(name, value) { fs.mkdirSync(dir, { recursive: true }); sealer.write(file(name), String(value)); restrict(file(name)); },
    delete(name) { try { fs.unlinkSync(file(name)); } catch { /* absent */ } },
    // Seal every plain secret now (called once at startup).
    migrate() { try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.secret')) sealer.seal(path.join(dir, f)); } catch { /* no dir yet */ } },
    get sealed() { return sealer.active; },
  };
  return api;
}

module.exports = { fileSecrets, restrict, currentSid };
