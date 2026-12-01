// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAX_LINE = 2000; const MAX_LINES = 40; const MAX_ARG = 16 * 1024;
// One log entry is bounded and cannot forge another one: control characters are stripped, every line is capped,
// and continuation lines are indented.
function clean(text) {
  return String(text).slice(0, MAX_ARG).split(/\r\n|\r|\n/).slice(0, MAX_LINES)
    .map((ln) => { const t = ln.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' '); return t.length > MAX_LINE ? t.slice(0, MAX_LINE) + '...[cut]' : t; })
    .join('\n  ');
}
function fmt(a) {
  try { return clean(a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a)); } catch { return '[unprintable]'; }
}

/**
 * Small rotating file logger. Keeps `<file>` and `<file>.1` (older half discarded).
 * Never throws: logging must not break the app.
 * @param {string} file Absolute log file path.
 * @param {{maxBytes?: number}} [opts]
 * @returns {{info: Function, warn: Function, error: Function, debug: Function}}
 */
function createFileLogger(file, opts = {}) {
  const maxBytes = opts.maxBytes ?? 256 * 1024;
  function write(level, args) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > maxBytes) fs.renameSync(file, file + '.1');
      } catch { /* no file yet */ }
      const msg = args.map(fmt).join(' ');
      fs.appendFileSync(file, `${new Date().toISOString()} [${level}] ${msg}\n`);
    } catch { /* ignore */ }
  }
  return {
    info: (...a) => write('info', a),
    warn: (...a) => write('warn', a),
    error: (...a) => write('error', a),
    debug: (...a) => write('debug', a),
  };
}

module.exports = { createFileLogger };
