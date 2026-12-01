// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');

/** Write a file so a crash or power cut leaves the old copy or the new one, never half of it: temp file, fsync, rename. */
function writeFileAtomic(file, data, { mode } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeSync(fd, data);
    try { fs.fsyncSync(fd); } catch { /* some file systems cannot */ }
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** Append one JSON line; if a crash left the last line torn (no trailing newline), start a new line so the torn one cannot swallow this entry. */
function appendLine(file, line) {
  let prefix = '';
  try {
    const st = fs.statSync(file);
    if (st.size > 0) {
      const fd = fs.openSync(file, 'r');
      try { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, st.size - 1); if (b[0] !== 10) prefix = '\n'; } finally { fs.closeSync(fd); }
    }
  } catch { /* no file yet */ }
  fs.appendFileSync(file, prefix + line + '\n');
}
module.exports = { writeFileAtomic, appendLine };
