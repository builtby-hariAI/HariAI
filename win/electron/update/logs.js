// Built by Hari - MIT License
'use strict';
// Logs are kept 30 days, then removed (Hari's answer, 30 Nov 2026). Only files directly inside the log folder whose name ends
// in .log, .log.1 or .txt are touched; nothing else, nothing outside it.
const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 30;
const OURS = /\.(log|log\.\d+|txt)$/i;

/** Deletes old log files in dir. Returns the number removed. Never throws. */
function cleanOldLogs(dir, { days = KEEP_DAYS, now = Date.now() } = {}) {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  for (const n of names) {
    if (!OURS.test(n)) continue;
    const f = path.join(dir, n);
    try {
      const st = fs.lstatSync(f);
      if (st.isFile() && st.mtimeMs < cutoff) { fs.unlinkSync(f); removed++; }
    } catch { /* skip */ }
  }
  return removed;
}

module.exports = { KEEP_DAYS, cleanOldLogs };
