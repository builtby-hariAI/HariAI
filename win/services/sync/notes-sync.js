// Built by Hari - MIT License
'use strict';
// Notes folder sync: last-writer-wins per file; the losing version is kept as a conflict copy
// on both devices (same name, so it converges). Deletes are not propagated (no tombstones).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { listNotes, safeRelPath, resolveNote, MAX_NOTE_BYTES } = require('../local-api/notes');
const { vvBump, vvCompare, vvMerge } = require('./hlc');

class NoteSyncError extends Error {
  constructor(code, message) { super(message || code); this.name = 'NoteSyncError'; this.code = code; }
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function buildManifest(dir) {
  const out = {};
  for (const n of listNotes(dir)) {
    const abs = resolveNote(dir, n.path);
    if (abs) out[n.path] = { h: sha(fs.readFileSync(abs)), m: n.mtimeMs, s: n.size };
  }
  return out;
}

// Strict, no coercion: h must be a string hash, m and s must already be numbers (a string "5" or null is rejected, not converted).
const validMeta = (p, v) => !!safeRelPath(p) && !!v && typeof v === 'object' && typeof v.h === 'string' && /^[0-9a-f]{64}$/.test(v.h)
  && typeof v.m === 'number' && Number.isFinite(v.m) && typeof v.s === 'number' && v.s >= 0 && v.s <= MAX_NOTE_BYTES;

// Never trust the remote manifest: validate paths, sizes and hash shape.
function cleanManifest(m) {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const [p, v] of Object.entries(m)) {
    if (!validMeta(p, v)) continue;
    out[p] = { h: v.h, m: Math.floor(v.m), s: v.s };
  }
  return out;
}

const localWins = (L, R) => (L.m !== R.m ? L.m > R.m : L.h > R.h);

// Paths this side must fetch from the peer. base = {path: hash} from the last good sync.
function planWants(local, remote, base) {
  const want = [];
  for (const [p, R] of Object.entries(remote)) {
    const L = local[p];
    if (!L) want.push(p);
    else if (L.h === R.h) continue;
    else if (base[p] === L.h) want.push(p);        // only the peer changed it
    else if (base[p] === R.h) continue;            // only we changed it; the peer will fetch
    else want.push(p);                             // both changed: conflict, need their copy
  }
  return want;
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}
function conflictName(rel, deviceName, ms) {
  const ext = path.extname(rel);
  const safeDev = String(deviceName).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30);
  return `${rel.slice(0, -ext.length)} (conflict ${safeDev} ${stamp(ms)})${ext}`;
}

function writeAtomic(dir, rel, buf, mtimeMs) {
  const abs = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buf);
  if (mtimeMs) fs.utimesSync(tmp, new Date(mtimeMs), new Date(mtimeMs));
  fs.renameSync(tmp, abs);
}

// Apply one received file. Returns what happened.
function applyFile(dir, rel, content, remoteMeta, local, base, names) {
  if (!safeRelPath(rel)) throw new NoteSyncError('unsafe_path', 'unsafe note path');
  if (!Buffer.isBuffer(content) || content.length > MAX_NOTE_BYTES) throw new NoteSyncError('too_large', 'note too large');
  if (!remoteMeta || sha(content) !== remoteMeta.h) throw new NoteSyncError('hash_mismatch', 'note content does not match its hash');
  const L = local[rel];
  if (!L || base[rel] === L.h) { writeAtomic(dir, rel, content, remoteMeta.m); return 'updated'; }
  // Conflict: both changed since the last sync.
  const abs = resolveNote(dir, rel);
  const localBuf = fs.readFileSync(abs);
  if (localWins(L, remoteMeta)) {
    writeAtomic(dir, conflictName(rel, names.remote, remoteMeta.m), content, remoteMeta.m);
  } else {
    writeAtomic(dir, conflictName(rel, names.local, L.m), localBuf, L.m);
    writeAtomic(dir, rel, content, remoteMeta.m);
  }
  return 'conflict';
}

// ---------- protocol v2: a version vector per file, keyed by device id ----------
// The manifest entry gains `vv` ({deviceId: counter}). A device bumps its own counter when it sees the content of a file
// change; a received file takes the sender's vector. Comparing two vectors says which version is newer, or that they are
// concurrent, in which case the older one (by mtime, then hash) is kept next to the other as a conflict copy on both
// devices. Equal content just merges the vectors.
const MAX_VV = 32;
class NoteVersions {
  constructor(file) {
    this.file = file; this.m = {};
    try { this.m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new */ }
    if (!this.m || typeof this.m !== 'object' || Array.isArray(this.m)) this.m = {};
  }
  save() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.m)); }
  set(rel, h, vv) { this.m[rel] = { h, vv }; }
  // The vector for the file as it is now. New content since we last looked is OUR change: bump our own counter.
  // A file never seen before starts at {self:1}, or at {} when `baseHash` (the v1 sync base) says it is unchanged
  // since the last sync, so the first v2 sync does not turn every old note into a conflict.
  current(rel, h, selfId, baseHash) {
    const prev = this.m[rel];
    if (prev && prev.h === h) return prev.vv;
    const vv = prev ? vvBump(prev.vv, selfId) : (baseHash === h ? {} : { [selfId]: 1 });
    this.set(rel, h, vv);
    return vv;
  }
}
function buildManifestV2(dir, versions, selfId, base = {}) {
  const out = buildManifest(dir);
  for (const [p, v] of Object.entries(out)) v.vv = versions.current(p, v.h, selfId, base[p]);
  for (const p of Object.keys(versions.m)) if (!out[p]) delete versions.m[p];
  versions.save();
  return out;
}
const cleanVV = (vv) => {
  if (!vv || typeof vv !== 'object' || Array.isArray(vv)) return null;
  const keys = Object.keys(vv);
  if (keys.length > MAX_VV) return null;
  const out = {};
  for (const k of keys.sort()) { if (!/^[0-9a-f]{32}$/.test(k) || !Number.isInteger(vv[k]) || vv[k] < 0 || vv[k] > 2 ** 31) return null; out[k] = vv[k]; }
  return out;
};
function cleanManifestV2(m) {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const [p, v] of Object.entries(m)) {
    const vv = v && cleanVV(v.vv);
    if (!vv || !validMeta(p, v)) continue;
    out[p] = { h: v.h, m: Math.floor(v.m), s: v.s, vv };
  }
  return out;
}
function planWantsV2(local, remote) {
  const want = [];
  for (const [p, R] of Object.entries(remote)) {
    const L = local[p];
    if (!L) want.push(p);
    else if (L.h === R.h) continue;
    else if (vvCompare(L.vv, R.vv) === 'after') continue; // we are newer; the peer fetches
    else want.push(p);                                    // they are newer, or concurrent: a conflict copy is made
  }
  return want;
}
// Files whose content is already identical: the two vectors are merged, so both sides end with the same one.
function mergeEqualVV(local, remote, versions) {
  for (const [p, R] of Object.entries(remote)) {
    const L = local[p];
    if (L && L.h === R.h) { const vv = vvMerge(L.vv, R.vv); versions.set(p, L.h, vv); L.vv = vv; }
  }
}
function applyFileV2(dir, rel, content, remoteMeta, local, names, versions) {
  if (!safeRelPath(rel)) throw new NoteSyncError('unsafe_path', 'unsafe note path');
  if (!Buffer.isBuffer(content) || content.length > MAX_NOTE_BYTES) throw new NoteSyncError('too_large', 'note too large');
  if (!remoteMeta || sha(content) !== remoteMeta.h) throw new NoteSyncError('hash_mismatch', 'note content does not match its hash');
  const L = local[rel];
  const cmp = L ? vvCompare(L.vv, remoteMeta.vv) : 'before';
  if (cmp === 'after') return 'kept';
  if (cmp === 'before') { writeAtomic(dir, rel, content, remoteMeta.m); versions.set(rel, remoteMeta.h, remoteMeta.vv); return 'updated'; }
  // Concurrent (or equal vectors with different content): keep both. The loser becomes `name (conflict <device> <time>)`.
  const abs = resolveNote(dir, rel);
  const localBuf = fs.readFileSync(abs);
  const vv = vvMerge(L.vv, remoteMeta.vv);
  if (localWins(L, remoteMeta)) {
    const c = conflictName(rel, names.remote, remoteMeta.m);
    writeAtomic(dir, c, content, remoteMeta.m); versions.set(c, remoteMeta.h, remoteMeta.vv);
    versions.set(rel, L.h, vv);
  } else {
    const c = conflictName(rel, names.local, L.m);
    writeAtomic(dir, c, localBuf, L.m); versions.set(c, L.h, L.vv);
    writeAtomic(dir, rel, content, remoteMeta.m); versions.set(rel, remoteMeta.h, vv);
  }
  return 'conflict';
}

module.exports = { NoteSyncError, buildManifest, cleanManifest, planWants, applyFile, conflictName, localWins, sha,
  NoteVersions, buildManifestV2, cleanManifestV2, planWantsV2, mergeEqualVV, applyFileV2 };
