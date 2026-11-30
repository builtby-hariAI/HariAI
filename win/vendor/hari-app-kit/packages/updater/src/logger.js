// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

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
      const msg = args
        .map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ');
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
