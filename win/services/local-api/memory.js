// Built by Hari - MIT License
'use strict';
// memory.md format (hari-app-kit docs/CONVENTIONS.md):
//   - <fact> (source: claude|local|owner, date: YYYY-MM-DD)
const fs = require('node:fs');

const LINE = /^- (.+) \(source: (claude|local|owner), date: (\d{4}-\d{2}-\d{2})\)\s*$/;
const SOURCES = ['claude', 'local', 'owner'];
const MAX_FACT = 500;
const SECRET_LIKE = /(password|passwd|api[_-]?key|secret|token)\s*[:=]|\b\d{13,19}\b/i;

function parseMemory(text) {
  const entries = [];
  const other = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) entries.push({ fact: m[1], source: m[2], date: m[3] });
    else if (line.trim() !== '') other.push(line);
  }
  return { entries, other };
}

function formatEntry(e) {
  return `- ${e.fact} (source: ${e.source}, date: ${e.date})`;
}

function validateEntry(e) {
  if (!e || typeof e !== 'object') return 'body must be an object';
  if (typeof e.fact !== 'string' || !e.fact.trim()) return 'fact is required';
  if (e.fact.length > MAX_FACT || /[\r\n]/.test(e.fact)) return 'fact must be one line, max 500 chars';
  if (SECRET_LIKE.test(e.fact)) return 'fact looks like a secret; memory never stores those';
  if (!SOURCES.includes(e.source)) return 'source must be claude, local or owner';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return 'date must be YYYY-MM-DD';
  return null;
}

function readMemoryFile(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}

function appendMemory(file, entry) {
  const cur = readMemoryFile(file);
  const prefix = cur && !cur.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(file, prefix + formatEntry(entry) + '\n', 'utf8');
}

module.exports = { parseMemory, formatEntry, validateEntry, readMemoryFile, appendMemory, SOURCES, LINE };
