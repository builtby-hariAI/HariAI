// Built by Hari - MIT License
'use strict';
// CRC32-checked JSONL journal.
//   line format:  <8 hex CRC32 of the JSON bytes> TAB <JSON> LF
// Recovery rules (readAll / repair):
//   - a last line with no LF and a bad/short CRC is a TORN write: dropped, and repair() truncates the file back to the
//     last good byte so the next append starts on a clean line
//   - a valid last line that only lost its LF is kept (repair() adds the LF)
//   - a bad line in the middle is CORRUPT: skipped and counted, never silently trusted
// Rotation: when the active file would exceed maxBytes (or, with rotateDaily, when the day changes) it is renamed to
// <file>.<UTC yyyymmddThhmmssmmm>[-n]. Retention: rotated segments older than retentionDays (default 30, matching
// Hari's log rule) are deleted; retentionDays null/0 keeps everything.
// Multiple PROCESSES appending to one journal should hold the single-writer lock (lock.js).
const path = require('node:path');
const { crc32Hex } = require('./crc32');
const { resolveOpts, withRetry, syncDir, exists, dirOf } = require('./fsutil');
const { WriteError } = require('./errors');

const DAY = 86400000;
const STAMP_RE = /\.(\d{8}T\d{9})(?:-\d+)?$/;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const stampOf = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}${pad(d.getUTCMilliseconds(), 3)}`; };
const msOfStamp = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15), +s.slice(15, 18));

function encodeLine(entry) {
  const json = Buffer.from(JSON.stringify(entry), 'utf8');
  return Buffer.concat([Buffer.from(crc32Hex(json) + '\t', 'latin1'), json, Buffer.from('\n')]);
}

// Parse a whole journal file. Pure function: easy to test at every truncation offset.
function parseJournal(buf) {
  const entries = []; let corrupt = 0; let torn = false; let goodEnd = 0; let needsNewline = false;
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const hasNl = nl !== -1;
    const end = hasNl ? nl : buf.length;
    const seg = buf.subarray(pos, end);
    let ok = false; let value;
    if (seg.length > 9 && seg[8] === 0x09) {
      const body = seg.subarray(9);
      if (seg.toString('latin1', 0, 8) === crc32Hex(body)) { try { value = JSON.parse(body.toString('utf8')); ok = true; } catch { ok = false; } }
    }
    if (ok) { entries.push(value); goodEnd = hasNl ? end + 1 : end; if (!hasNl) needsNewline = true; }
    else if (!hasNl) torn = true; // unterminated and invalid: a torn last write
    else if (seg.length > 0) { corrupt++; goodEnd = end + 1; }
    else goodEnd = end + 1; // blank line
    pos = hasNl ? end + 1 : buf.length;
  }
  return { entries, corrupt, torn, goodEnd, needsNewline };
}

class Journal {
  /**
   * @param {string} file active journal path (e.g. .../actions.log)
   * @param {{maxBytes?:number, retentionDays?:number|null, rotateDaily?:boolean, fsync?:boolean, now?:()=>number, fs?:object, platform?:string, retries?:number, retryDelayMs?:number, sleep?:Function}} [opts]
   */
  constructor(file, opts = {}) {
    this.file = path.resolve(file);
    this.dir = dirOf(this.file);
    this.base = path.basename(this.file);
    this.o = resolveOpts(opts);
    this.fs = this.o.fs;
    this.maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
    this.retentionDays = opts.retentionDays === undefined ? 30 : opts.retentionDays;
    this.rotateDaily = opts.rotateDaily !== false;
    this.fsync = opts.fsync !== false;
    this.now = opts.now || Date.now;
    this._chain = Promise.resolve();
    this._ready = null;
    this.lastRepair = null;
  }

  _serial(fn) { const p = this._chain.then(fn, fn); this._chain = p.catch(() => {}); return p; }

  /** Repair a torn tail (once per instance) and prune expired segments. Called automatically before the first append. */
  open() { return (this._ready ||= this._serial(async () => { await this._repair(); await this._prune(); })); }

  async _repair() {
    let buf;
    try { buf = await this.fs.readFile(this.file); } catch (e) { if (e.code === 'ENOENT') return (this.lastRepair = { torn: false, corrupt: 0 }); throw e; }
    const r = parseJournal(buf);
    this.lastRepair = { torn: r.torn, corrupt: r.corrupt };
    if (r.torn) await withRetry(() => this.fs.truncate(this.file, r.goodEnd), this.o);
    else if (r.needsNewline) await this._appendBuf(Buffer.from('\n'));
  }

  async _appendBuf(buf) {
    const h = await withRetry(() => this.fs.open(this.file, 'a'), this.o);
    try { await h.write(buf); if (this.fsync) await h.sync(); } finally { await h.close(); }
  }

  /** Append one JSON-serialisable entry as a CRC'd line. Appends are serialised inside the process. */
  async append(entry) {
    await this.open();
    const line = encodeLine(entry);
    return this._serial(async () => {
      await this.fs.mkdir(this.dir, { recursive: true });
      let st = null;
      try { st = await this.fs.stat(this.file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (st && st.size > 0) {
        const newDay = this.rotateDaily && new Date(st.mtimeMs).toDateString() !== new Date(this.now()).toDateString();
        if (newDay || st.size + line.length > this.maxBytes) { await this._rotate(); await this._prune(); }
      }
      try { await this._appendBuf(line); } catch (e) { throw new WriteError(`journal append failed: ${e.message}`, { cause: e, fsCode: e.code }); }
    });
  }

  async _rotate() {
    const stamp = stampOf(this.now());
    let to = `${this.file}.${stamp}`;
    for (let n = 1; await exists(this.fs, to); n++) to = `${this.file}.${stamp}-${n}`;
    await withRetry(() => this.fs.rename(this.file, to), this.o);
    await syncDir(this.fs, this.dir);
    return to;
  }
  /** Force a rotation now (no-op on an empty/missing journal). Returns the segment path or null. */
  rotate() { return this._serial(async () => { if (!(await exists(this.fs, this.file))) return null; const to = await this._rotate(); await this._prune(); return to; }); }

  /** Rotated segment paths, oldest first. */
  async segments() {
    let names = [];
    try { names = await this.fs.readdir(this.dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return names.filter((n) => n.startsWith(this.base + '.') && STAMP_RE.test(n)).sort().map((n) => path.join(this.dir, n));
  }

  async _prune() {
    if (!this.retentionDays) return [];
    const cutoff = this.now() - this.retentionDays * DAY; const gone = [];
    for (const seg of await this.segments()) {
      const m = STAMP_RE.exec(seg);
      if (msOfStamp(m[1]) < cutoff) { await withRetry(() => this.fs.unlink(seg), this.o).catch(() => {}); gone.push(seg); }
    }
    return gone;
  }
  /** Apply the retention rule now. Returns deleted segment paths. */
  prune() { return this._serial(() => this._prune()); }

  /** Read entries (oldest first). { entries, corrupt, torn }. includeRotated defaults to true. Read-only: never modifies files. */
  async readAll({ includeRotated = true } = {}) {
    const files = includeRotated ? [...(await this.segments()), this.file] : [this.file];
    const out = { entries: [], corrupt: 0, torn: false };
    for (const f of files) {
      let buf; try { buf = await this.fs.readFile(f); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      const r = parseJournal(buf);
      out.entries.push(...r.entries); out.corrupt += r.corrupt; out.torn = out.torn || r.torn;
    }
    return out;
  }
}

module.exports = { Journal, parseJournal, encodeLine, stampOf, msOfStamp };
