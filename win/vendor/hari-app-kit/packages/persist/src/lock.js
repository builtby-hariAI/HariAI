// Built by Hari - MIT License
'use strict';
// Single-writer lock: a lockfile created with the exclusive flag ('wx') holding {pid, host, nonce, startedAt}.
// Stale detection: the holder is dead (same host, process.kill(pid, 0) says ESRCH), OR the lockfile has not been
// touched for staleMs (the live owner heartbeats it every staleMs/3, so a hung or PID-reused owner is also reclaimed),
// OR the file is unreadable garbage older than staleMs. A stale lock is broken by renaming it aside (only one
// breaker can win), verifying it was the one we judged stale, and then creating our own with 'wx'.
const os = require('node:os');
const crypto = require('node:crypto');
const { resolveOpts, withRetry } = require('./fsutil');
const { LockedError } = require('./errors');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // EPERM: exists but not ours
}

/**
 * @param {string} file lockfile path (e.g. <dataDir>/.lock)
 * @param {{staleMs?:number, waitMs?:number, pollMs?:number, heartbeat?:boolean, pid?:number, host?:string, isAlive?:(pid:number)=>boolean, now?:()=>number, fs?:object, platform?:string, sleep?:Function}} [opts]
 * @returns {Promise<{release:()=>Promise<void>, info:object}>} throws LockedError (err.holder) if held and waitMs elapses
 */
async function acquireLock(file, opts = {}) {
  const o = resolveOpts(opts);
  const { fs } = o;
  const staleMs = opts.staleMs ?? 30000;
  const pollMs = opts.pollMs ?? 50;
  const now = opts.now || Date.now;
  const isAlive = opts.isAlive || pidAlive;
  const host = opts.host || os.hostname();
  const info = { pid: opts.pid ?? process.pid, host, nonce: crypto.randomBytes(8).toString('hex'), startedAt: new Date(now()).toISOString() };
  const deadline = now() + (opts.waitMs ?? 0);

  for (;;) {
    try {
      const h = await withRetry(() => fs.open(file, 'wx'), o);
      try { await h.writeFile(JSON.stringify(info)); await h.sync(); } finally { await h.close(); }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const holder = await readHolder(fs, file, o);
    if (holder.gone) continue; // vanished between our open and read: just retry
    let stale = false;
    const age = now() - holder.mtimeMs;
    if (holder.info && holder.info.host === host && !isAlive(holder.info.pid)) stale = true;
    else if (age > staleMs) stale = true;
    if (stale && (await breakStale(fs, file, holder, o))) continue;
    if (now() >= deadline) throw new LockedError(`locked by pid ${holder.info ? holder.info.pid : '?'} on ${holder.info ? holder.info.host : '?'}`, { holder: holder.info });
    await o.sleep(pollMs);
  }

  let timer = null;
  if (opts.heartbeat !== false && staleMs > 0) {
    timer = setInterval(() => { const t = new Date(now()); fs.utimes(file, t, t).catch(() => {}); }, Math.max(10, Math.floor(staleMs / 3)));
    if (timer.unref) timer.unref();
  }
  let released = false;
  return {
    info,
    async release() {
      if (released) return; released = true;
      if (timer) clearInterval(timer);
      const cur = await readHolder(fs, file, o);
      if (cur.info && cur.info.nonce === info.nonce) await withRetry(() => fs.unlink(file), o).catch(() => {}); // never delete someone else's lock
    },
  };
}

async function readHolder(fs, file, o) {
  try {
    const [raw, st] = await Promise.all([withRetry(() => fs.readFile(file, 'utf8'), o), withRetry(() => fs.stat(file), o)]);
    let info = null; try { info = JSON.parse(raw); } catch { /* garbage */ }
    return { info, raw, mtimeMs: st.mtimeMs };
  } catch (e) { if (e.code === 'ENOENT') return { gone: true }; throw e; }
}

async function breakStale(fs, file, judged, o) {
  const aside = `${file}.stale-${crypto.randomBytes(4).toString('hex')}`;
  try { await withRetry(() => fs.rename(file, aside), o); } catch (e) { if (e.code === 'ENOENT') return true; return false; }
  const moved = await readHolder(fs, aside, o);
  if (moved.raw !== judged.raw) { // we grabbed a lock somebody else just created: put it back if the slot is still free
    await fs.rename(aside, file).catch(() => fs.unlink(aside).catch(() => {}));
    return false;
  }
  await fs.unlink(aside).catch(() => {});
  return true;
}

async function withLock(file, fn, opts) {
  const lock = await acquireLock(file, opts);
  try { return await fn(lock); } finally { await lock.release(); }
}

module.exports = { acquireLock, withLock, pidAlive };
