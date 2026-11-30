// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_NOTE_BYTES = 1024 * 1024;
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'note';

/** Notes = a plain Markdown folder (Obsidian can open the same folder). */
class Notes {
  /**
   * @param {string} dir the plain Markdown folder
   * @param {()=>{path:string,text:string,mtime?:string|number}[]} [adopted] read-only notes imported from old Hari's Gift data. They live encrypted on disk
   *   and are decrypted in memory only; they are listed and searched as "adopted/<path>" and are never written back as plain text.
   */
  constructor(dir, adopted) { this.dir = dir; this.adopted = adopted || (() => []); }
  _adopted() { try { return this.adopted() || []; } catch { return []; } }
  _adoptedName(p) { return 'adopted/' + String(p).replace(/\\/g, '/').replace(/^\/+/, ''); }

  /** Create or append. Undo = truncate back (or delete if newly created). */
  add(title, text) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${slug(title)}.md`);
    const existed = fs.existsSync(file);
    const before = existed ? fs.statSync(file).size : 0;
    if (before > MAX_NOTE_BYTES) throw new Error('that note is too big to add to');
    const body = existed ? `\n${text.trim()}\n` : `# ${title.trim()}\n\n${text.trim()}\n`;
    fs.appendFileSync(file, body);
    return { file, name: path.basename(file), undo: { kind: 'note_append', file, size: before, after: fs.statSync(file).size, created: !existed, hash: sha(Buffer.from(body)), len: Buffer.byteLength(body) } };
  }

  /**
   * Remove exactly the bytes we appended. Still works if more text was added after ours
   * (the segment is located by position and checked by hash); refuses if our text was edited.
   */
  undoAdd(u) {
    if (!path.resolve(u.file).startsWith(path.resolve(this.dir) + path.sep)) throw new Error('note is outside the notes folder');
    if (!fs.existsSync(u.file)) throw new Error('note is gone');
    const buf = fs.readFileSync(u.file);
    const seg = buf.subarray(u.size, u.size + u.len);
    if (seg.length !== u.len || sha(seg) !== u.hash) throw new Error('note changed since');
    const rest = Buffer.concat([buf.subarray(0, u.size), buf.subarray(u.size + u.len)]);
    if (u.created && rest.length === 0) fs.unlinkSync(u.file); else fs.writeFileSync(u.file, rest);
  }

  list() {
    const own = !fs.existsSync(this.dir) ? [] : fs.readdirSync(this.dir).filter((f) => f.endsWith('.md')).map((f) => {
      const st = fs.statSync(path.join(this.dir, f));
      return { name: f, modified: st.mtime.toISOString(), bytes: st.size };
    });
    const old = this._adopted().map((n) => ({ name: this._adoptedName(n.path), modified: new Date(Number.isFinite(+n.mtime) && n.mtime ? +n.mtime : Date.parse(n.mtime) || 0).toISOString(), bytes: Buffer.byteLength(String(n.text)), adopted: true }));
    return [...own, ...old].sort((a, b) => b.modified.localeCompare(a.modified));
  }

  read(name, maxChars = 6000) {
    if (/^adopted[\\/]/.test(String(name))) {
      const want = String(name).replace(/\\/g, '/');
      const hit = this._adopted().find((n) => this._adoptedName(n.path) === want);
      return hit ? String(hit.text).slice(0, maxChars) : null;
    }
    const f = path.basename(String(name));
    const file = path.join(this.dir, f.endsWith('.md') ? f : `${f}.md`);
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, 'utf8').slice(0, maxChars);
  }

  search(query, limit = 10) {
    const q = String(query).toLowerCase();
    const hits = [];
    const adoptedText = new Map(this._adopted().map((n) => [this._adoptedName(n.path), String(n.text)]));
    for (const n of this.list()) {
      const txt = n.adopted ? adoptedText.get(n.name) || '' : fs.readFileSync(path.join(this.dir, n.name), 'utf8');
      const i = txt.toLowerCase().indexOf(q);
      if (i >= 0 || n.name.includes(q)) hits.push({ name: n.name, snippet: txt.slice(Math.max(0, i - 40), i + 120).replace(/\s+/g, ' ') });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}
module.exports = { Notes, slug };
