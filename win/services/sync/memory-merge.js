// Built by Hari - MIT License
'use strict';
// Line-merge of two memory.md files. Entries are unioned by fact text (case/space-insensitive).
// For the same fact, the newer date wins; on a tie the source owner > claude > local wins.
// Output is deterministic (non-entry lines first, then entries newest first), so both
// devices converge on byte-identical files. Limitation: no tombstones, so a fact deleted
// on one device can return from the other until it is deleted on both.
const { parseMemory, formatEntry } = require('../local-api/memory');

const RANK = { owner: 3, claude: 2, local: 1 };
const key = (e) => e.fact.trim().replace(/\s+/g, ' ').toLowerCase();

function better(a, b) {
  if (a.date !== b.date) return a.date > b.date ? a : b;
  if (RANK[a.source] !== RANK[b.source]) return RANK[a.source] > RANK[b.source] ? a : b;
  return a.fact <= b.fact ? a : b;
}

function mergeMemory(localText, remoteText) {
  const L = parseMemory(localText);
  const R = parseMemory(remoteText);
  const byKey = new Map();
  for (const e of [...L.entries, ...R.entries]) {
    const k = key(e);
    byKey.set(k, byKey.has(k) ? better(byKey.get(k), e) : e);
  }
  const entries = [...byKey.values()].sort((a, b) =>
    a.date !== b.date ? (a.date < b.date ? 1 : -1) : (a.fact < b.fact ? -1 : a.fact > b.fact ? 1 : 0));
  const other = [...new Set([...L.other, ...R.other])].sort();
  const lines = [...other, ...(other.length ? [''] : []), ...entries.map(formatEntry)];
  return lines.length ? lines.join('\n') + '\n' : '';
}

module.exports = { mergeMemory };
