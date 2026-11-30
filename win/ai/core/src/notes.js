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
  constructor(dir) { this.dir = dir; }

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
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter((f) => f.endsWith('.md')).map((f) => {
      const st = fs.statSync(path.join(this.dir, f));
      return { name: f, modified: st.mtime.toISOString(), bytes: st.size };
    }).sort((a, b) => b.modified.localeCompare(a.modified));
  }

  read(name, maxChars = 6000) {
    const f = path.basename(String(name));
    const file = path.join(this.dir, f.endsWith('.md') ? f : `${f}.md`);
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, 'utf8').slice(0, maxChars);
  }

  search(query, limit = 10) {
    const q = String(query).toLowerCase();
    const hits = [];
    for (const n of this.list()) {
      const txt = fs.readFileSync(path.join(this.dir, n.name), 'utf8');
      const i = txt.toLowerCase().indexOf(q);
      if (i >= 0 || n.name.includes(q)) hits.push({ name: n.name, snippet: txt.slice(Math.max(0, i - 40), i + 120).replace(/\s+/g, ' ') });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}
module.exports = { Notes, slug };
