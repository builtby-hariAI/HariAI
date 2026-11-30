// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dateNow } = require('./util');

const LINE = /^- (.+) \(source: (claude|local|owner), date: (\d{4}-\d{2}-\d{2})\)$/;
const SECRET = /(password|passwd|passcode|api[ _-]?key|secret|token|private key|\bssn\b|card number|cvv|\bsk-[a-z0-9]{10,}|\b(?:\d[ -]?){13,19}\b)/i;

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** "my dog is Rex" -> subject "my dog"; "wifi: home" -> "wifi". Null when no clear subject. */
function subjectOf(fact) {
  const m = fact.match(/^(.{2,60}?)(?:\s+(?:is|are|was|lives in|works at|likes|prefers)\s+|\s*[:=]\s*)(.+)$/i);
  return m ? norm(m[1]) : null;
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');

/** memory.md per CONVENTIONS.md. Newest first. */
const { writeFileAtomic } = require('./atomic');

class Memory {
  /** @param {string} file @param {{read:(f:string)=>string|null, write:(f:string,t:string)=>void}} [io] optional storage layer (the app encrypts memory.md at rest with it) */
  /** @param {()=>{fact:string,source?:string,date?:string}[]} [adopted] facts imported from old Hari's Gift data: read in memory only, never written to memory.md */
  constructor(file, io, adopted) {
    this.file = file;
    this.adopted = adopted || (() => []);
    this.io = io || { read: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null), write: (f, t) => writeFileAtomic(f, t) };
  }

  list() {
    const raw = this.io.read(this.file);
    const own = (raw === null || raw === undefined ? '' : raw).split('\n').map((l) => l.match(LINE)).filter(Boolean)
      .map((m) => ({ fact: m[1], source: m[2], date: m[3] }));
    return [...own, ...this._adoptedFacts(own)];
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
   * @returns {{status:'added'|'duplicate'|'rejected', line?:string, conflictsWith?:string[], reason?:string, undo?:object}}
   */
  add(fact, source = 'local', now = new Date()) {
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
    this.io.write(this.file, line + '\n' + old);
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
module.exports = { Memory, LINE, SECRET };
