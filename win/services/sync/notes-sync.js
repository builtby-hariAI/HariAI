// Built by Hari - MIT License
'use strict';
// Notes folder sync: last-writer-wins per file; the losing version is kept as a conflict copy
// on both devices (same name, so it converges). Deletes are not propagated (no tombstones).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { listNotes, safeRelPath, resolveNote, MAX_NOTE_BYTES } = require('../local-api/notes');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function buildManifest(dir) {
  const out = {};
  for (const n of listNotes(dir)) {
    const abs = resolveNote(dir, n.path);
    if (abs) out[n.path] = { h: sha(fs.readFileSync(abs)), m: n.mtimeMs, s: n.size };
  }
  return out;
}

// Never trust the remote manifest: validate paths, sizes and hash shape.
function cleanManifest(m) {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const [p, v] of Object.entries(m)) {
    if (!safeRelPath(p) || !v || !/^[0-9a-f]{64}$/.test(v.h) || !Number.isFinite(v.m) || !(v.s >= 0 && v.s <= MAX_NOTE_BYTES)) continue;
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
  if (!safeRelPath(rel) || content.length > MAX_NOTE_BYTES) return 'rejected';
  if (sha(content) !== remoteMeta.h) return 'rejected';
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

module.exports = { buildManifest, cleanManifest, planWants, applyFile, conflictName, localWins, sha };
