// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isSafePath } = require('./safe-name');

const EXT = new Set(['.md', '.txt']);
const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const MAX_NOTES = 5000;

// Returns a normalised posix relative path, or null if it is unsafe or not a note.
function safeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 300 || rel.includes('\0')) return null;
  if (rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null;
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'))) return null;
  if (!isSafePath(rel)) return null;
  if (!EXT.has(path.extname(rel).toLowerCase())) return null;
  return parts.join('/');
}

function listNotes(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let items;
    try { items = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (out.length >= MAX_NOTES) return;
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isSymbolicLink() || it.name.startsWith('.')) continue;
      if (it.isDirectory()) walk(path.join(abs, it.name), r);
      else if (it.isFile() && safeRelPath(r)) {
        const st = fs.statSync(path.join(abs, it.name));
        if (st.size <= MAX_NOTE_BYTES) out.push({ path: r, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
      }
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function resolveNote(dir, rel) {
  const safe = safeRelPath(rel);
  if (!safe) return null;
  const abs = path.join(dir, ...safe.split('/'));
  let st;
  try { st = fs.lstatSync(abs); } catch { return null; }
  if (!st.isFile() || st.size > MAX_NOTE_BYTES) return null;
  return abs;
}

function readNote(dir, rel) {
  const abs = resolveNote(dir, rel);
  return abs ? fs.readFileSync(abs, 'utf8') : null;
}

module.exports = { safeRelPath, listNotes, readNote, resolveNote, MAX_NOTE_BYTES, MAX_NOTES };
