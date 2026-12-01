// Built by Hari - MIT License
'use strict';
// atomicWrite: temp file in the SAME directory -> fsync file -> keep one .bak of the previous version -> rename over
// the target -> fsync directory (where the OS allows). A crash at any point leaves either the old or the new file.
// readWithRecovery: read the file, fall back to <file>.bak if it is missing/torn/invalid. Typed errors.
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveOpts, withRetry, syncDir, exists, dirOf } = require('./fsutil');
const { assertSealer } = require('./sealer');
const { IoError, WriteError, NotFoundError, CorruptError, SealError } = require('./errors');

const toBuf = (d) => (Buffer.isBuffer(d) ? d : Buffer.from(typeof d === 'string' ? d : String(d), 'utf8'));
const bakPath = (file) => file + '.bak';

/**
 * @param {string} file
 * @param {string|Buffer} data
 * @param {{fs?:object, backup?:boolean, mode?:number, sealer?:{seal:Function}, platform?:string, retries?:number, retryDelayMs?:number, sleep?:Function}} [opts]
 */
async function atomicWrite(file, data, opts = {}) {
  const o = resolveOpts(opts);
  const { fs } = o;
  const dir = dirOf(file);
  const bak = bakPath(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let buf = toBuf(data);
  if (opts.sealer) {
    try { buf = toBuf(await assertSealer(opts.sealer).seal(buf)); } catch (e) { throw e.code === 'E_SEAL' ? e : new SealError('seal failed: ' + e.message, { cause: e }); }
  }
  await fs.mkdir(dir, { recursive: true });
  let renamed = false;
  try {
    // Owner-only by default (0o600). Rewriting an existing file keeps ITS mode (a new inode must not widen it).
    // Windows ignores POSIX modes: there the parent folder's ACL decides, so keep app data under a user-only folder
    // (for example %LOCALAPPDATA%\<App>) and do not point this at shared locations.
    let mode = opts.mode;
    if (mode === undefined) { try { const m = (await fs.stat(file)).mode; mode = Number.isInteger(m) && (m & 0o777) !== 0 ? m & 0o777 : 0o600; } catch { mode = 0o600; } }
    const h = await withRetry(() => fs.open(tmp, 'w', mode), o);
    if (o.platform !== 'win32' && typeof fs.chmod === 'function') await fs.chmod(tmp, mode).catch(() => {}); // not narrowed away by umask
    try { await h.writeFile(buf); await h.sync(); } finally { await h.close(); }
    if (opts.backup !== false && (await exists(fs, file))) {
      await withRetry(() => fs.copyFile(file, bak), o); // copy, not rename: the live file is never absent
    }
    await withRetry(() => fs.rename(tmp, file), o);
    renamed = true;
    await syncDir(fs, dir);
  } catch (e) {
    throw new WriteError(`atomicWrite(${file}) failed: ${e.message}`, { cause: e, fsCode: e.code });
  } finally {
    if (!renamed) await fs.unlink(tmp).catch(() => {}); // after a hard kill a stray temp can remain; it is ignored and harmless
  }
}

async function tryRead(o, p, sealer, validate) {
  const fs = o.fs;
  let raw;
  // transient AV/indexer locks are retried, and a read that still fails is an I/O error, NOT corruption (never served from a stale .bak)
  try { raw = await withRetry(() => fs.readFile(p), o); } catch (e) { return e.code === 'ENOENT' ? { missing: true } : { io: e }; }
  try {
    const plain = sealer ? toBuf(await sealer.open(raw)) : raw;
    return { value: validate ? await validate(plain) : plain };
  } catch (e) { return { error: e }; }
}

/**
 * Returns { data, source: 'main'|'backup', recovered: boolean, mainError }.
 * `validate(buf)` (throw to reject) may transform the bytes, e.g. JSON.parse; its result is returned as `data`.
 * Throws NotFoundError (neither file exists) or CorruptError (present but unusable, err.causes = {main, backup}).
 */
async function readWithRecovery(file, opts = {}) {
  const o = resolveOpts(opts);
  const sealer = opts.sealer ? assertSealer(opts.sealer) : null;
  const main = await tryRead(o, file, sealer, opts.validate);
  if (main.io) throw new IoError(`cannot read ${file}: ${main.io.message}`, { cause: main.io, fsCode: main.io.code });
  if (!main.missing && !main.error) return { data: main.value, source: 'main', recovered: false, mainError: null };
  const back = await tryRead(o, bakPath(file), sealer, opts.validate);
  if (back.io) throw new IoError(`cannot read ${bakPath(file)}: ${back.io.message}`, { cause: back.io, fsCode: back.io.code });
  if (!back.missing && !back.error) return { data: back.value, source: 'backup', recovered: true, mainError: main.error || null };
  if (main.missing && back.missing) throw new NotFoundError(`${file} not found (and no .bak)`);
  throw new CorruptError(`${file} and its .bak are both unreadable`, { causes: { main: main.error || null, backup: back.error || null } });
}

const writeJson = (file, value, opts = {}) => atomicWrite(file, JSON.stringify(value, null, opts.space ?? 2) + '\n', opts);
const readJson = (file, opts = {}) => readWithRecovery(file, { ...opts, validate: (b) => JSON.parse(b.toString('utf8')) });

module.exports = { atomicWrite, readWithRecovery, writeJson, readJson, bakPath };
