// Built by Hari - MIT License
'use strict';
// Delete propagation. A deleted note or memory fact leaves a tombstone so the delete reaches
// the other devices instead of the item coming back. Tombstones expire after 90 days (a device
// that was offline longer than that can bring old items back; nothing is silently lost, because
// deleted items stay in Trash for the same 90 days).
// Entry shape: { d: deletedAt ms, r: restoredAt ms (0 = never), h: sha256 of the deleted note }.
// An entry is active while d > r, so a restore (r = now) travels like any other change.
// Deleted items are never destroyed locally: notes move to <dir>/trash/notes/<ms>/<path>,
// memory facts to the trash list in state.json.
const fs = require('node:fs');
const path = require('node:path');
const { safeRelPath } = require('../local-api/notes');

const TTL_MS = 90 * 24 * 3600 * 1000;
const MAX_ENTRIES = 20000;
// One message may carry at most this many tombstones (notes and facts together); the rest are ignored.
const MAX_PER_MESSAGE = 500;
const isNum = (n) => Number.isFinite(n) && n >= 0;

class Tombstones {
  constructor(dir, now = Date.now) {
    this.dir = dir; this.now = now;
    this.file = path.join(dir, 'state.json');
    this.trashDir = path.join(dir, 'trash');
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new */ }
    this.s = { notes: s.notes || {}, memory: s.memory || {}, seenNotes: s.seenNotes || {}, seenFacts: s.seenFacts || [], trashFacts: s.trashFacts || [] };
    this.prune();
  }
  save() { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.s)); }
  prune() {
    const cutoff = this.now() - TTL_MS;
    for (const kind of ['notes', 'memory']) {
      for (const [k, t] of Object.entries(this.s[kind])) if (Math.max(t.d, t.r || 0) < cutoff) delete this.s[kind][k];
    }
    this.s.trashFacts = this.s.trashFacts.filter((f) => f.deletedAt >= cutoff);
    try {
      for (const stamp of fs.readdirSync(path.join(this.trashDir, 'notes'))) {
        if (Number(stamp) < cutoff) fs.rmSync(path.join(this.trashDir, 'notes', stamp), { recursive: true, force: true });
      }
    } catch { /* no trash yet */ }
  }
  active(kind, key) { const t = this.s[kind][key]; return t && t.d > (t.r || 0) ? t : null; }
  activeNote(p) { return this.active('notes', p); }
  activeFact(k) { return this.active('memory', k); }
  markNoteDeleted(p, h) { this.s.notes[p] = { d: this.now(), r: 0, h: h || '' }; }
  markFactDeleted(k) { this.s.memory[k] = { d: this.now(), r: 0 }; }
  revoke(kind, key) { const t = this.s[kind][key]; if (t) t.r = Math.max(this.now(), t.d + 1); }
  // What we send to a peer (pruned; includes revoked entries so restores propagate).
  exportTombs() { this.prune(); return { notes: this.s.notes, memory: this.s.memory }; }
  // Never trust a peer: validate shape, bound size and clock values. At most MAX_PER_MESSAGE entries
  // are examined per message (notes first, then facts, each in code-unit key order, the same as the Swift side).
  mergeIn(remote) {
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return;
    const horizon = this.now() + 24 * 3600 * 1000;
    let total = Object.keys(this.s.notes).length + Object.keys(this.s.memory).length;
    let seen = 0;
    for (const kind of ['notes', 'memory']) {
      const src = remote[kind];
      if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
      for (const k of Object.keys(src).sort()) {
        if (++seen > MAX_PER_MESSAGE) return;
        const t = src[k];
        if (kind === 'notes' ? !safeRelPath(k) : (!k || k.length > 600)) continue;
        if (!t || !isNum(t.d) || t.d > horizon || !isNum(t.r || 0) || (t.r || 0) > horizon) continue;
        const h = typeof t.h === 'string' && /^[0-9a-f]{64}$/.test(t.h) ? t.h : '';
        const cur = this.s[kind][k];
        if (!cur) {
          if (++total > MAX_ENTRIES) return;
          this.s[kind][k] = { d: Math.floor(t.d), r: Math.floor(t.r || 0), h };
        } else {
          if (t.d > cur.d) { cur.d = Math.floor(t.d); if (h) cur.h = h; }
          cur.r = Math.max(cur.r || 0, Math.floor(t.r || 0));
        }
      }
    }
  }
  trashFact(entry) { this.s.trashFacts.push({ ...entry, deletedAt: this.now() }); }
  setSeen(notesHashes, factKeys) { this.s.seenNotes = notesHashes; this.s.seenFacts = factKeys; }
  // ---- notes Trash ----
  trashNote(notesDir, rel) {
    const abs = path.join(notesDir, ...rel.split('/'));
    const dest = path.join(this.trashDir, 'notes', String(this.now()), ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try { fs.renameSync(abs, dest); } catch { fs.copyFileSync(abs, dest); fs.unlinkSync(abs); }
  }
  listTrash() {
    const out = this.s.trashFacts.map((f) => ({ kind: 'memory', fact: f.fact, source: f.source, date: f.date, deletedAt: f.deletedAt }));
    const root = path.join(this.trashDir, 'notes');
    const walk = (abs, rel, stamp) => {
      for (const it of fs.readdirSync(abs, { withFileTypes: true })) {
        const r = rel ? `${rel}/${it.name}` : it.name;
        if (it.isDirectory()) walk(path.join(abs, it.name), r, stamp);
        else if (safeRelPath(r)) out.push({ kind: 'note', path: r, deletedAt: Number(stamp) });
      }
    };
    try { for (const stamp of fs.readdirSync(root)) walk(path.join(root, stamp), '', stamp); } catch { /* empty */ }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }
  // Restore marks the tombstone restored, so the note comes back on every device.
  restoreNote(notesDir, rel, deletedAt) {
    if (!safeRelPath(rel)) throw new Error('bad path');
    const src = path.join(this.trashDir, 'notes', String(deletedAt), ...rel.split('/'));
    const dest = path.join(notesDir, ...rel.split('/'));
    if (!fs.existsSync(src)) throw new Error('not_in_trash');
    if (fs.existsSync(dest)) throw new Error('exists');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    const t = new Date(this.now()); fs.utimesSync(dest, t, t);
    fs.rmSync(src); this.revoke('notes', rel); this.save();
  }
}

// ---- wipe parking ----
// A wipe never deletes: files go to <dir>/trash/wipe/<ms>/<name> (or the system Trash when the host supplies one).
Tombstones.prototype.parkingFolder = function parkingFolder() {
  const d = path.join(this.trashDir, 'wipe', String(this.now()));
  fs.mkdirSync(d, { recursive: true });
  return d;
};
// Forget the sync state but keep the Trash (deleted facts and trashed files stay recoverable).
Tombstones.prototype.resetKeepingTrash = function resetKeepingTrash() {
  const facts = this.s.trashFacts;
  this.s = { notes: {}, memory: {}, seenNotes: {}, seenFacts: [], trashFacts: facts };
  this.save();
};

module.exports = { Tombstones, TTL_MS, MAX_PER_MESSAGE };
