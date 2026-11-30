// Built by Hari - MIT License
'use strict';
// Shared fs helpers. Every function takes an injectable `fs` (a fs.promises-shaped object) so tests can use a fake.
const nodeFs = require('node:fs').promises;
const path = require('node:path');

const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']); // antivirus / search indexer / Explorer holding the file on Windows
const DIR_SYNC_UNSUPPORTED = new Set(['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP', 'EBADF', 'ENOSYS']);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveOpts(o = {}) {
  return {
    fs: o.fs || nodeFs,
    platform: o.platform || process.platform,
    retries: o.retries ?? 8,
    retryDelayMs: o.retryDelayMs ?? 15,
    sleep: o.sleep || defaultSleep,
  };
}

// Run fn(); on EBUSY/EPERM/EACCES retry with exponential backoff (Windows only: elsewhere EPERM is a real error).
async function withRetry(fn, o) {
  const { platform, retries, retryDelayMs, sleep } = o;
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (e) {
      if (platform !== 'win32' || !RETRY_CODES.has(e && e.code) || attempt >= retries) throw e;
      await sleep(Math.min(retryDelayMs * 2 ** attempt, 500));
    }
  }
}

// fsync a directory so a rename survives power loss. Not possible on Windows (dirs can't be opened): silently skipped.
async function syncDir(fs, dir) {
  let h;
  try { h = await fs.open(dir, 'r'); await h.sync(); } catch (e) {
    if (!DIR_SYNC_UNSUPPORTED.has(e && e.code)) throw e;
  } finally { if (h) await h.close().catch(() => {}); }
}

const exists = async (fs, p) => { try { await fs.stat(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const dirOf = (p) => path.dirname(path.resolve(p));

module.exports = { resolveOpts, withRetry, syncDir, exists, dirOf, nodeFs };
