// Built by Hari - MIT License
'use strict';
// Line-merge of two memory.md files. Entries are unioned by fact text (case/space-insensitive).
// For the same fact, the newer date wins; on a tie the source owner > claude > local wins.
// Output is deterministic (non-entry lines first, then entries newest first), so both
// devices converge on byte-identical files.
// Deletes: pass `tombs` (key -> {d, r}); an entry with an active tombstone is dropped unless its
// date is later than the day it was deleted (a deliberate re-add wins). Dates are whole days, so
// a re-add on the same day as the delete loses; use restore (which revokes the tombstone) instead.
const { parseMemory, formatEntry } = require('../local-api/memory');
const { isCleanText } = require('../local-api/safe-name');

const RANK = { owner: 3, claude: 2, local: 1 };
// Spec (memory-and-actions.md): only U+0020 and U+0009 are trimmed/collapsed (NBSP is an ordinary character), and every
// "smaller"/"sorted" compares UTF-8 bytes (= code point order), never JavaScript's UTF-16 order.
const key = (e) => e.fact.replace(/^[ \u0009]+|[ \u0009]+$/g, '').replace(/[ \u0009]+/g, ' ').toLowerCase();
const cmp = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function better(a, b) {
  if (a.date !== b.date) return a.date > b.date ? a : b;
  if (RANK[a.source] !== RANK[b.source]) return RANK[a.source] > RANK[b.source] ? a : b;
  return cmp(a.fact, b.fact) <= 0 ? a : b;
}

// Returns { text, removed: entries dropped by a tombstone, revived: keys whose tombstone lost }.
function mergeMemoryDetailed(localText, remoteText, tombs = {}) {
  const L = parseMemory(localText);
  const R = parseMemory(remoteText);
  // Control characters (NUL etc.) never merge in from a peer: drop those entries and lines.
  for (const side of [L, R]) {
    side.entries = side.entries.filter((e) => isCleanText(e.fact));
    side.other = side.other.filter(isCleanText);
  }
  const byKey = new Map();
  for (const e of [...L.entries, ...R.entries]) {
    const k = key(e);
    byKey.set(k, byKey.has(k) ? better(byKey.get(k), e) : e);
  }
  const removed = []; const revived = [];
  for (const [k, e] of [...byKey]) {
    const t = tombs[k];
    if (!t || !(t.d > (t.r || 0))) continue;
    if (e.date > day(t.d)) revived.push(k);
    else { byKey.delete(k); removed.push(e); }
  }
  const entries = [...byKey.values()].sort((a, b) =>
    a.date !== b.date ? (a.date < b.date ? 1 : -1) : cmp(a.fact, b.fact));
  const other = [...new Set([...L.other, ...R.other])].sort(cmp);
  const lines = [...other, ...(other.length ? [''] : []), ...entries.map(formatEntry)];
  return { text: lines.length ? lines.join('\n') + '\n' : '', removed, revived };
}

const mergeMemory = (l, r, tombs) => mergeMemoryDetailed(l, r, tombs).text;

module.exports = { mergeMemory, mergeMemoryDetailed, factKey: key, cmp };
