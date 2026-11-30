// Built by Hari - MIT License
'use strict';
// Where the hub token lives. The host app should pass a DPAPI-backed store (Electron safeStorage);
// this default keeps it in an owner-only file under the app's data dir. Never logged, never synced.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function restrict(file) {
  try {
    if (process.platform === 'win32') execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { stdio: 'ignore' });
    else fs.chmodSync(file, 0o600);
  } catch { /* best effort */ }
}

// {get(name) -> string|null, set(name, value), delete(name)}
function fileSecrets(dataDir) {
  const dir = path.join(dataDir, 'hubclient');
  const file = (n) => path.join(dir, `${String(n).replace(/[^\w.-]/g, '_')}.secret`);
  return {
    get(name) { try { return fs.readFileSync(file(name), 'utf8') || null; } catch { return null; } },
    set(name, value) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file(name), String(value), { mode: 0o600 }); restrict(file(name)); },
    delete(name) { try { fs.unlinkSync(file(name)); } catch { /* absent */ } },
  };
}

module.exports = { fileSecrets };
