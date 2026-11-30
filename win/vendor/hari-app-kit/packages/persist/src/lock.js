// Built by Hari - MIT License
'use strict';
// Single-writer lock: a lockfile created with the exclusive flag ('wx') holding {pid, host, nonce, startedAt}.
// Stale detection: the holder is dead (same host, process.kill(pid, 0) says ESRCH), OR the lockfile has not been
// touched for staleMs (the live owner heartbeats it every staleMs/3, so a hung or PID-reused owner is also reclaimed),
// OR the file is unreadable garbage older than staleMs. A stale lock is broken under a breaker guard file after
// re-reading it and checking it is still the very lock we judged stale (see breakStale), then we create our own with 'wx'.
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
    if (stale && (await breakStale(fs, file, holder, o, staleMs, now))) continue;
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

// Break a lock we judged stale. The judgement was made on an earlier read, and by now the file at `file` may be a different,
// live lock (its holder released and exited, somebody else took the slot). So breakers are serialised by `<file>.breaking`
// (created with 'wx'), and under that guard the lock is read AGAIN: it is removed only if it is byte-for-byte the one judged.
// Nothing is ever moved aside and put back: that "undo" could resurrect a lock its owner had already released (everyone then
// waits a full staleMs for a lock nobody owns) or overwrite a newer lock (two holders at once). Only breakers touch the guard
// and a normal acquirer cannot create the lock while the stale file still exists, so the check-then-remove is safe.
async function breakStale(fs, file, judged, o, staleMs, now) {
  const guard = `${file}.breaking`;
  let h;
  try { h = await withRetry(() => fs.open(guard, 'wx'), o); } catch (e) {
    if (e.code === 'EEXIST' || e.code === 'EPERM' || e.code === 'EACCES') {
      // Another breaker is at work. If it died, its guard goes stale like a lock does.
      try { const st = await fs.stat(guard); if (now() - st.mtimeMs > staleMs) await fs.unlink(guard); } catch { /* gone or busy: fine */ }
      return false;
    }
    throw e;
  }
  try {
    await h.close(); h = null;
    const cur = await readHolder(fs, file, o);
    if (cur.gone) return true;
    if (cur.raw !== judged.raw) return false; // somebody else's live lock now: leave it alone
    await withRetry(() => fs.unlink(file), o).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    return true;
  } finally {
    if (h) await h.close().catch(() => {});
    await fs.unlink(guard).catch(() => {});
  }
}

async function withLock(file, fn, opts) {
  const lock = await acquireLock(file, opts);
  try { return await fn(lock); } finally { await lock.release(); }
}

module.exports = { acquireLock, withLock, pidAlive };
