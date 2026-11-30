// Built by Hari - MIT License
'use strict';
// Memory facts for sync protocol v2: every fact has a stable id (random 128-bit, base32) and an HLC stamp, and
// devices merge BY ID. An edit keeps the id and takes a newer stamp; the newest stamp wins. Two edits of the same fact
// that did not see each other are concurrent: both are kept (the newer keeps the id, the other gets an id derived from
// it, so both devices derive the same one). A delete is a tombstone {id, hlc}; it removes a fact whose stamp is not
// newer than the tombstone and expires after 90 days (the stamp carries the wall clock).
// memory.md stays the plain human-readable file; ids and stamps live in <sync>/facts.json next to it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const hlc = require('./hlc');
const { parseMemory, formatEntry, SOURCES } = require('../local-api/memory');
const { factKey, cmp } = require('./memory-merge');

const TTL_MS = 90 * 24 * 3600 * 1000;
const MAX_FACTS = 5000;
const MAX_ANC = 8;
const MAX_OTHER = 200;
const ID_RE = /^[A-Z2-7]{26}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// RFC 4648 base32, no padding. 16 bytes -> 26 characters.
function base32(buf) {
  let bits = 0; let val = 0; let out = '';
  for (const b of buf) {
    val = ((val << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += ALPHABET[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(val << (5 - bits)) & 31];
  return out;
}
const newFactId = () => base32(crypto.randomBytes(16));
const derivedId = (id, stamp) => base32(crypto.createHash('sha256').update('hariai-fact-conflict\0' + id + '\0' + stamp).digest().subarray(0, 16));

const words = (s) => new Set(factKey({ fact: s }).split(' ').filter(Boolean));
function similarity(a, b) {
  const A = words(a); const B = words(b);
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  const uni = A.size + B.size - inter;
  return uni ? inter / uni : 0;
}

function validFact(f, nowMs) {
  if (!f || typeof f !== 'object' || !ID_RE.test(f.id)) return null;
  if (typeof f.fact !== 'string' || !f.fact.trim() || f.fact.length > 500 || /[\r\n]/.test(f.fact)) return null;
  if (!SOURCES.includes(f.source) || !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return null;
  const p = hlc.parse(f.hlc);
  if (!p || p.l > nowMs + hlc.MAX_DRIFT_MS) return null;
  const anc = Array.isArray(f.anc) ? f.anc.filter((a) => typeof a === 'string' && hlc.parse(a)).slice(0, MAX_ANC) : [];
  return { id: f.id, fact: f.fact, source: f.source, date: f.date, hlc: f.hlc, anc };
}
function validTomb(t, nowMs) {
  if (!t || typeof t !== 'object' || !ID_RE.test(t.id)) return null;
  const p = hlc.parse(t.hlc);
  return p && p.l <= nowMs + hlc.MAX_DRIFT_MS ? { id: t.id, hlc: t.hlc } : null;
}
// Does a descend from b (a is an edit of b, directly or through earlier edits)?
const descends = (a, b) => a.hlc === b.hlc || a.anc.includes(b.hlc);
const wire = (f) => ({ id: f.id, fact: f.fact, source: f.source, date: f.date, hlc: f.hlc, ...(f.anc.length ? { anc: f.anc } : {}) });
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

class FactStore {
  constructor(dir, node, now = Date.now) {
    this.file = path.join(dir, 'facts.json'); this.node = node; this.now = now;
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new */ }
    this.clock = s.clock && Number.isFinite(s.clock.l) ? { l: s.clock.l, c: s.clock.c | 0 } : { l: 0, c: 0 };
    this.facts = new Map(); this.tombs = new Map();
    for (const f of s.facts || []) { const v = validFact(f, Infinity); if (v) this.facts.set(v.id, v); }
    for (const t of s.tombs || []) { const v = validTomb(t, Infinity); if (v) this.tombs.set(v.id, v.hlc); }
    this.prune();
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ clock: this.clock, facts: [...this.facts.values()].map(wire), tombs: [...this.tombs].map(([id, h]) => ({ id, hlc: h })) }));
  }
  stamp() { const [s, st] = hlc.tick(this.clock, this.now(), this.node); this.clock = st; return s; }
  prune() {
    const cutoff = this.now() - TTL_MS;
    for (const [id, h] of this.tombs) if (hlc.parse(h).l < cutoff) this.tombs.delete(id);
  }
  // Bring the sidecar in line with memory.md as the person (or the app, or a v1 sync) left it.
  // New lines get ids; a line that vanished but resembles a new one is an edit of it; the rest are deletes.
  // `mass(gone, total, nothingLeft)` may refuse a delete wave; the facts then stay (and come back into the file).
  reconcile(text, mass = () => false) {
    const { entries } = parseMemory(text);
    const byKey = new Map();
    for (const f of this.facts.values()) { const k = factKey(f); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(f); }
    const used = new Set(); const fresh = [];
    for (const e of entries) {
      const f = (byKey.get(factKey(e)) || []).find((x) => !used.has(x.id));
      if (!f) { fresh.push(e); continue; }
      used.add(f.id);
      if (f.source !== e.source || f.date !== e.date) this._edit(f, e);
    }
    const gone = [...this.facts.values()].filter((f) => !used.has(f.id));
    const rest = [];
    for (const e of fresh) {
      let best = null; let score = 0.5;
      for (const g of gone) { if (used.has(g.id)) continue; const s = similarity(g.fact, e.fact); if (s >= score) { best = g; score = s; } }
      if (best) { used.add(best.id); this._edit(best, e); } else rest.push(e);
    }
    const dead = gone.filter((g) => !used.has(g.id));
    let held = 0;
    if (mass(dead.length, this.facts.size, entries.length === 0)) held = dead.length;
    else for (const g of dead) { this.tombs.set(g.id, this.stamp()); this.facts.delete(g.id); }
    for (const e of rest) {
      const id = newFactId();
      this.facts.set(id, { id, fact: e.fact, source: e.source, date: e.date, hlc: this.stamp(), anc: [] });
    }
    this.save();
    return { held };
  }
  _edit(f, e) {
    f.anc = [f.hlc, ...f.anc].slice(0, MAX_ANC);
    f.fact = e.fact; f.source = e.source; f.date = e.date; f.hlc = this.stamp();
  }
  exportFacts() { return [...this.facts.values()].sort(byId).map(wire); }
  exportTombs() { this.prune(); return [...this.tombs].map(([id, h]) => ({ id, hlc: h })).sort(byId); }
  // Merge what a peer sent. Returns { text, removed: local facts a tombstone deleted, conflicts: ids kept as a second copy }.
  merge(localText, remoteFacts, remoteOther, remoteTombs) {
    const nowMs = this.now();
    const L = new Map(this.facts);
    const R = new Map();
    for (const raw of (Array.isArray(remoteFacts) ? remoteFacts : []).slice(0, MAX_FACTS)) { const v = validFact(raw, nowMs); if (v && !R.has(v.id)) R.set(v.id, v); }
    const tombs = new Map(this.tombs);
    for (const raw of Array.isArray(remoteTombs) ? remoteTombs : []) {
      const v = validTomb(raw, nowMs);
      if (v && (!tombs.has(v.id) || tombs.get(v.id) < v.hlc)) tombs.set(v.id, v.hlc);
    }
    const merged = new Map(); const conflicts = [];
    for (const id of new Set([...L.keys(), ...R.keys()])) {
      const l = L.get(id); const r = R.get(id);
      let win = l || r;
      if (l && r && l.hlc !== r.hlc) {
        if (descends(r, l)) win = r;
        else if (descends(l, r)) win = l;
        else {
          win = l.hlc > r.hlc ? l : r;
          const lose = win === l ? r : l;
          const nid = derivedId(id, lose.hlc);
          if (!merged.has(nid)) merged.set(nid, { ...lose, id: nid });
          conflicts.push(nid);
        }
      }
      merged.set(id, win);
    }
    const removed = [];
    for (const [id, f] of [...merged]) {
      const t = tombs.get(id);
      if (!t) continue;
      if (t >= f.hlc) { merged.delete(id); if (L.has(id)) removed.push(L.get(id)); } else tombs.delete(id); // edited after the delete: the fact wins
    }
    // The same text under two ids is one fact; the smaller id stays (every device picks the same one).
    const seen = new Set();
    for (const f of [...merged.values()].sort(byId)) {
      const k = factKey(f);
      if (seen.has(k)) merged.delete(f.id); else seen.add(k);
    }
    // Keep the clock ahead of every stamp we accepted.
    for (const f of merged.values()) { const r = hlc.receive(this.clock, f.hlc, nowMs, this.node); if (r) this.clock = r[1]; }
    this.facts = merged; this.tombs = tombs; this.prune(); this.save();
    const entries = [...merged.values()].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : (a.fact < b.fact ? -1 : a.fact > b.fact ? 1 : 0)));
    const remoteLines = Array.isArray(remoteOther) ? remoteOther.filter((x) => typeof x === 'string' && x.length <= 2000).slice(0, MAX_OTHER) : [];
    const other = [...new Set([...parseMemory(localText).other, ...remoteLines])].sort(cmp);
    const lines = [...other, ...(other.length ? [''] : []), ...entries.map(formatEntry)];
    return { text: lines.length ? lines.join('\n') + '\n' : '', removed, conflicts };
  }
  // Header lines (not facts) travel with the facts so the files converge byte for byte.
  otherLines(text) { return parseMemory(text).other.slice(0, MAX_OTHER); }
}

module.exports = { FactStore, newFactId, derivedId, base32, ID_RE, TTL_MS, MAX_FACTS, validFact, validTomb };
