// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dateNow } = require('./util');
const { writeFileAtomic } = require('./atomic');

const LINE = /^- (.+) \(source: (claude|local|owner), date: (\d{4}-\d{2}-\d{2})\)$/;
const SECRET = /(password|passwd|passcode|api[ _-]?key|secret|token|private key|\bssn\b|card number|cvv|\bsk-[a-z0-9]{10,}|\b(?:\d[ -]?){13,19}\b)/i;

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** "my dog is Rex" -> subject "my dog"; "wifi: home" -> "wifi". Null when no clear subject. */
function subjectOf(fact) {
  const m = fact.match(/^(.{2,60}?)(?:\s+(?:is|are|was|lives in|works at|likes|prefers)\s+|\s*[:=]\s*)(.+)$/i);
  return m ? norm(m[1]) : null;
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');

// ---- v3: groups, pins, relevance pick, forget with undo. memory.md keeps its exact old line format (the sync wire
// format is untouched); groups, pins, switches and the forget-bin live in a sidecar file (memory.md.meta.json).
const GROUPS = ['people', 'places', 'preferences', 'projects', 'health', 'sensitive', 'other'];
const SENSITIVE_GROUPS = ['health', 'sensitive'];
const DEFAULT_ENABLED = GROUPS.filter((g) => !SENSITIVE_GROUPS.includes(g));
const PICK_LIMIT = 20;
const TRASH_MAX = 50;
const RULES = [
  ['health', /\b(allerg\w*|diabet\w*|asthma|medicat\w*|medicine|pills?|doctor|diagnos\w*|therap\w*|anxiety|depress\w*|surgery|blood pressure|migraine|pregnan\w*|illness|disease|prescri\w*|health)\b/i],
  ['sensitive', /\b(salary|income|debt|mortgage|bank|religio\w*|politic\w*|sexual\w*|passport|immigration|lawsuit|divorce|tax(?:es)?)\b/i],
  ['people', /\b(my (?:wife|husband|partner|mum|mom|mother|dad|father|son|daughter|brother|sister|friend|boss|colleague|dog|cat|kid|kids|child|children|girlfriend|boyfriend|cousin|aunt|uncle)|birthday|married)\b/i],
  ['places', /\b(lives? in|from|home|address|city|town|country|office|flat|apartment|house|street|moved to|born in|commute)\b/i],
  ['projects', /\b(project|working on|works? (?:at|for)|job|deadline|client|startup|repo|app|launch|thesis|course|studying|exam)\b/i],
  ['preferences', /\b(likes?|loves?|prefers?|favou?rite|hates?|dislikes?|enjoys?|wants?|always|never|usually|drinks?|eats?|vegetarian|vegan)\b/i],
];
function classify(fact) { for (const [g, re] of RULES) if (re.test(fact)) return g; return 'other'; }
const STOP = new Set('a an and are as at be but by do does for from had has have he her his i if in is it its me my of on or our she so than that the their them they this to was we were what when where which who why will with you your about know tell'.split(' '));
const stem = (w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w.length > 3 ? w.replace(/s$/, '') : w);
const tokens = (s) => [...new Set(norm(String(s)).split(' ').filter((w) => w && !STOP.has(w)).map(stem).filter((w) => w.length > 1))];
const key = (fact) => hash(norm(fact));
const EMPTY_META = () => ({ v: 3, enabled: [...DEFAULT_ENABLED], facts: {}, trash: [] });

/** memory.md per CONVENTIONS.md. Newest first. */
class Memory {
  /** @param {string} file @param {{read:(f:string)=>string|null, write:(f:string,t:string)=>void}} [io] optional storage layer (the app encrypts memory.md at rest with it) */
  /** @param {()=>{fact:string,source?:string,date?:string}[]} [adopted] facts imported from old Hari's Gift data: read in memory only, never written to memory.md */
  constructor(file, io, adopted) {
    this.file = file;
    this.metaFile = file + '.meta.json';
    this.lastFact = null;
    this._m = null;
    this.adopted = adopted || (() => []);
    this.io = io || { read: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null), write: (f, t) => writeFileAtomic(f, t) };
  }

  /** Every saved fact, newest first, each with its group and pinned flag (old files load unchanged: groups are worked out on the fly). */
  list() {
    const raw = this.io.read(this.file);
    const own = (raw === null || raw === undefined ? '' : raw).split('\n').map((l) => l.match(LINE)).filter(Boolean)
      .map((m) => ({ fact: m[1], source: m[2], date: m[3] }));
    const meta = this._meta();
    return [...own, ...this._adoptedFacts(own)].map((e) => {
      const m = meta.facts[key(e.fact)] || {};
      return { ...e, group: GROUPS.includes(m.group) ? m.group : classify(e.fact), pinned: !!m.pinned };
    });
  }

  // ---- sidecar meta + in-place migration
  _readMeta() {
    try {
      const raw = this.io.read(this.metaFile);
      if (raw === null || raw === undefined || !String(raw).trim()) return null;
      const m = JSON.parse(raw);
      if (!m || typeof m !== 'object') return null;
      const d = EMPTY_META();
      return {
        v: 3, enabled: Array.isArray(m.enabled) ? m.enabled.filter((g) => GROUPS.includes(g)) : d.enabled,
        facts: m.facts && typeof m.facts === 'object' ? m.facts : {}, trash: Array.isArray(m.trash) ? m.trash : [],
      };
    } catch { return null; }
  }
  _meta() {
    if (!this._m) this._m = this._readMeta() || EMPTY_META();
    return this._m;
  }
  _saveMeta() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.io.write(this.metaFile, JSON.stringify(this._meta()));
  }
  /**
   * Old memory.md (v1/v2) loads unchanged. The first v3 write makes a backup copy (memory.md.pre-v3.bak, once) and the
   * sidecar (atomically, groups worked out per fact). memory.md itself is never rewritten by migration.
   * @returns {{migrated:boolean, backup?:string, facts?:number}}
   */
  migrate() {
    if (this._readMeta()) return { migrated: false };
    const raw = this.io.read(this.file);
    const bak = this.file + '.pre-v3.bak';
    let backup;
    if (raw !== null && raw !== undefined && String(raw).trim() && this.io.read(bak) === null) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.io.write(bak, raw); backup = bak;
    }
    const keep = this._m; this._m = null; const meta = this._meta();
    if (keep) { meta.enabled = keep.enabled; meta.trash = keep.trash; }
    const own = (raw || '').split('\n').map((l) => l.match(LINE)).filter(Boolean);
    for (const m of own) meta.facts[key(m[1])] = { group: classify(m[1]), pinned: false };
    this._saveMeta();
    return { migrated: true, backup, facts: own.length };
  }

  _adoptedFacts(own) {
    let list = []; try { list = this.adopted() || []; } catch { return []; }
    const seen = new Set(own.map((e) => norm(e.fact)));
    const out = [];
    for (const f of list) {
      const text = String((f && f.fact) || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 300 || SECRET.test(text) || seen.has(norm(text))) continue;
      seen.add(norm(text));
      out.push({ fact: text, source: ['claude', 'local', 'owner'].includes(f.source) ? f.source : 'owner', date: /^\d{4}-\d{2}-\d{2}$/.test(f.date || '') ? f.date : '1970-01-01', adopted: true });
    }
    return out;
  }

  /**
   * @param {string} fact
   * @param {'claude'|'local'|'owner'} source
   * @param {Date} [now] @param {{group?:string, pinned?:boolean}} [opts]
   * @returns {{status:'added'|'duplicate'|'rejected', line?:string, conflictsWith?:string[], reason?:string, undo?:object}}
   */
  add(fact, source = 'local', now = new Date(), opts = {}) {
    fact = String(fact).replace(/\s+/g, ' ').trim();
    if (!fact) return { status: 'rejected', reason: 'empty' };
    if (fact.length > 300) return { status: 'rejected', reason: 'too long' };
    if (SECRET.test(fact)) return { status: 'rejected', reason: 'looks like a secret or identifier; not stored' };
    if (!['claude', 'local', 'owner'].includes(source)) source = 'local';
    const existing = this.list();
    if (existing.some((e) => norm(e.fact) === norm(fact))) return { status: 'duplicate' };
    const subj = subjectOf(fact);
    const conflictsWith = subj ? existing.filter((e) => subjectOf(e.fact) === subj).map((e) => e.fact) : [];
    const line = `- ${fact} (source: ${source}, date: ${dateNow(now)})`;
    const old = this.io.read(this.file) || '';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.migrate();
    this.io.write(this.file, line + '\n' + old);
    const meta = this._meta();
    meta.facts[key(fact)] = { group: GROUPS.includes(opts.group) ? opts.group : classify(fact), pinned: !!opts.pinned };
    this._saveMeta();
    this.lastFact = fact;
    return { status: 'added', line, conflictsWith, undo: { kind: 'memory_line', file: this.file, hash: hash(line) } };
  }

  _validate(fact) {
    fact = String(fact).replace(/\s+/g, ' ').trim();
    if (!fact) return { reason: 'empty' };
    if (fact.length > 300) return { reason: 'too long' };
    if (SECRET.test(fact)) return { reason: 'looks like a secret or identifier; not stored' };
    return { fact };
  }
  _ownLines() { const raw = this.io.read(this.file); return (raw === null || raw === undefined ? '' : raw).split('\n'); }
  /** Forget one saved fact (matched by its words). Imported old facts cannot be removed one by one: status 'imported'. */
  remove(fact) {
    const lines = this._ownLines(); const want = norm(String(fact));
    const i = lines.findIndex((l) => { const m = l.match(LINE); return m && norm(m[1]) === want; });
    if (i < 0) return { status: this._adoptedFacts([]).some((e) => norm(e.fact) === want) ? 'imported' : 'missing' };
    lines.splice(i, 1); this.io.write(this.file, lines.join('\n'));
    return { status: 'removed' };
  }
  /** Change the words of one saved fact (source becomes "owner": the person wrote it). */
  replace(oldFact, newFact, now = new Date()) {
    const v = this._validate(newFact); if (!v.fact) return { status: 'rejected', reason: v.reason };
    const lines = this._ownLines(); const want = norm(String(oldFact));
    const i = lines.findIndex((l) => { const m = l.match(LINE); return m && norm(m[1]) === want; });
    if (i < 0) return { status: 'missing' };
    if (lines.some((l, j) => { const m = l.match(LINE); return j !== i && m && norm(m[1]) === norm(v.fact); })) return { status: 'duplicate' };
    lines[i] = `- ${v.fact} (source: owner, date: ${dateNow(now)})`; this.io.write(this.file, lines.join('\n'));
    return { status: 'replaced' };
  }
  /** Forget everything saved in memory.md. */
  clear() { const n = this.list().filter((e) => !e.adopted).length; this.io.write(this.file, ''); return { removed: n }; }

  groups() {
    const meta = this._meta(); const all = this.list();
    return GROUPS.map((g) => ({ group: g, enabled: meta.enabled.includes(g), sensitive: SENSITIVE_GROUPS.includes(g), count: all.filter((e) => e.group === g).length }));
  }
  setGroupEnabled(group, on) {
    if (!GROUPS.includes(group)) return { status: 'unknown_group' };
    this.migrate(); const meta = this._meta(); const s = new Set(meta.enabled); if (on) s.add(group); else s.delete(group);
    meta.enabled = GROUPS.filter((g) => s.has(g)); this._saveMeta();
    return { status: 'ok', enabled: meta.enabled };
  }
  setGroup(fact, group) {
    if (!GROUPS.includes(group)) return { status: 'unknown_group' };
    const e = this.list().find((x) => norm(x.fact) === norm(fact)); if (!e) return { status: 'missing' };
    this.migrate(); const meta = this._meta(); const k = key(e.fact); meta.facts[k] = { ...(meta.facts[k] || {}), group }; this._saveMeta();
    return { status: 'ok' };
  }
  setPinned(fact, pinned = true) {
    const e = this.list().find((x) => norm(x.fact) === norm(fact)); if (!e) return { status: 'missing' };
    this.migrate(); const meta = this._meta(); const k = key(e.fact); meta.facts[k] = { group: e.group, ...(meta.facts[k] || {}), pinned: !!pinned }; this._saveMeta();
    return { status: 'ok' };
  }

  /**
   * Cheap relevance pick for the prompt (no model call): keyword overlap + recency + pinned. Facts in switched-off
   * groups (health and sensitive by default) are never returned. Never more than `limit` (capped at 20).
   * @returns {{fact:string,source:string,date:string,group:string,pinned:boolean,score:number}[]}
   */
  pick(query = '', { limit = PICK_LIMIT, now = new Date() } = {}) {
    limit = Math.max(0, Math.min(PICK_LIMIT, limit | 0));
    const enabled = new Set(this._meta().enabled);
    const q = tokens(query); const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const scored = this.list().filter((e) => enabled.has(e.group)).map((e, i) => {
      const t = new Set(tokens(e.fact)); let hits = 0; for (const w of q) if (t.has(w)) hits++;
      const days = Math.max(0, (today - Date.parse(e.date + 'T00:00:00Z')) / 864e5);
      const recency = 1 / (1 + days / 30);
      return { ...e, score: hits * 10 + (e.pinned ? 6 : 0) + recency * 3 - i * 1e-6 };
    });
    scored.sort((a, b) => b.score - a.score);
    const out = scored.slice(0, limit).map((e) => ({ ...e, score: +e.score.toFixed(3) }));
    if (out.length) this.lastFact = out[0].fact;
    return out;
  }

  /** "What do you know about X": every saved fact mentioning the topic. forPrompt=true respects the group switches (what the model may see); the owner's own view sees all. */
  about(topic, { forPrompt = false } = {}) {
    const q = tokens(topic); if (!q.length) return [];
    const enabled = new Set(this._meta().enabled);
    const hits = this.list().filter((e) => (!forPrompt || enabled.has(e.group)) && tokens(e.fact).some((w) => q.includes(w)));
    if (hits.length) this.lastFact = hits[0].fact;
    return hits;
  }

  /**
   * "Forget that" (no query: the fact just saved or just talked about) / "forget X" (own facts containing all the topic
   * words). Facts go to a forget-bin so undo can bring them back. Imported old facts cannot be forgotten one by one.
   * @returns {{status:'forgotten'|'missing'|'imported', facts?:string[], undo?:object}}
   */
  forget(query, now = new Date()) {
    const lines = this._ownLines(); const own = [];
    lines.forEach((l, i) => { const m = l.match(LINE); if (m) own.push({ i, fact: m[1], line: l }); });
    const qs = String(query || '').trim(); let targets;
    if (!qs || /^(that|it|this|that one)$/i.test(qs)) {
      targets = this.lastFact ? own.filter((o) => norm(o.fact) === norm(this.lastFact)) : [];
    } else {
      const q = tokens(qs); const exact = own.filter((o) => norm(o.fact) === norm(qs));
      targets = exact.length ? exact : own.filter((o) => { const t = tokens(o.fact); return q.length && q.every((w) => t.includes(w)); });
    }
    if (!targets.length) {
      const q = tokens(qs);
      const imp = q.length && this._adoptedFacts([]).some((e) => tokens(e.fact).some((w) => q.includes(w)));
      return { status: imp ? 'imported' : 'missing' };
    }
    this.migrate();
    const meta = this._meta(); const at = now.toISOString(); const ids = [];
    for (const t of targets) {
      const k = key(t.fact); const m = meta.facts[k] || {}; const id = hash(t.line + at).slice(0, 12);
      meta.trash.push({ id, line: t.line, fact: t.fact, group: m.group || classify(t.fact), pinned: !!m.pinned, at });
      ids.push(id); delete meta.facts[k];
    }
    meta.trash = meta.trash.slice(-TRASH_MAX);
    const drop = new Set(targets.map((t) => t.i));
    this.io.write(this.file, lines.filter((_, i) => !drop.has(i)).join('\n'));
    this._saveMeta();
    if (this.lastFact && targets.some((t) => norm(t.fact) === norm(this.lastFact))) this.lastFact = null;
    return { status: 'forgotten', facts: targets.map((t) => t.fact), undo: { kind: 'memory_forget', file: this.file, ids } };
  }

  /** Bring forgotten facts back from the forget-bin. Throws if the bin no longer has them. */
  undoForget(u) {
    const ids = u.ids || []; const meta = this._meta(); const back = meta.trash.filter((t) => ids.includes(t.id));
    if (!back.length) throw new Error('nothing to bring back (already restored or too old)');
    const old = this.io.read(this.file) || '';
    const have = new Set(this._ownLines().map((l) => { const m = l.match(LINE); return m && norm(m[1]); }).filter(Boolean));
    const add = back.filter((t) => !have.has(norm(t.fact)));
    if (add.length) this.io.write(this.file, add.map((t) => t.line).join('\n') + '\n' + old);
    for (const t of add) meta.facts[key(t.fact)] = { group: t.group, pinned: !!t.pinned };
    meta.trash = meta.trash.filter((t) => !ids.includes(t.id));
    this._saveMeta();
    return { restored: add.length };
  }

  /** Remove the line we added (found by hash, wherever it moved to). Refuses if it was edited or already removed. */
  undoAdd(u) {
    const raw = this.io.read(u.file);
    if (raw === null || raw === undefined) throw new Error('memory file is gone');
    const lines = raw.split('\n');
    const i = lines.findIndex((l) => hash(l) === u.hash);
    if (i < 0) throw new Error('memory changed since');
    lines.splice(i, 1);
    this.io.write(u.file, lines.join('\n'));
  }
}
module.exports = { Memory, LINE, SECRET, GROUPS, SENSITIVE_GROUPS, PICK_LIMIT, classify };
