// Built by Hari - MIT License
'use strict';
// Turn a sender-supplied file name into one safe name inside the save folder.
// No directories (folder structure is flattened), no control or reserved characters,
// no Windows device names, no trailing dots/spaces, bounded length.
const fs = require('node:fs');
const path = require('node:path');

// Windows reserves a device name when the part BEFORE THE FIRST DOT (trailing spaces ignored) is one of these,
// whatever follows: "nul.x.txt", "CON .txt", "com1.tar.gz" and "COM\u00b9" all hit the device.
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;
const MAX_NAME = 180; // UTF-16 code units (NTFS counts those; never more than 180 code points either)
const units = (str) => str.length;
// Cut to at most `max` UTF-16 units without splitting a surrogate pair.
function cut(str, max) {
  let out = '';
  for (const ch of str) { if (out.length + ch.length > max) break; out += ch; }
  return out;
}

function isReservedName(name) {
  return RESERVED.test(String(name).split('.')[0].replace(/[ ]+$/, ''));
}

function sanitizeFileName(input, fallback = 'file') {
  let n = String(input == null ? '' : input).normalize('NFC');
  n = n.split(/[\\/]/).filter((p) => p && p !== '.' && p !== '..').pop() || ''; // basename only
  n = n.replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, ''); // zero-width and bidi controls: "invoice<RLO>gpj.exe" must not display as a .jpg
  n = n.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  n = n.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  if (!n) return fallback;
  const dot = n.lastIndexOf('.');
  let stem = dot > 0 ? n.slice(0, dot) : n;
  let ext = dot > 0 ? n.slice(dot) : '';
  if (units(ext) > 16) { stem = n; ext = ''; }
  // bound by code points (never cut a surrogate pair), then drop trailing dots/spaces Windows would strip
  if (isReservedName(stem + ext)) stem = '_' + stem; // decided before the cut, so the result is stable (idempotent)
  const room = MAX_NAME - units(ext);
  if (units(stem) > room) stem = cut(stem, room);
  stem = stem.replace(/[\s.]+$/, '');
  if (!stem) return fallback;
  let out = stem + ext;
  if (isReservedName(out)) out = `_${out}`; // only reachable if the cut exposed a device name
  return out;
}

// Pick a name that does not exist in `dir` ("a.txt" -> "a (1).txt", "a (2).txt", ...) and RESERVE it:
// the empty file is created atomically with flag 'wx' (fails if it exists), so two receivers can never pick
// the same name or overwrite each other. The caller renames/writes over its own reservation. The result is
// guaranteed to stay inside `dir`.
function uniquePath(dir, name) {
  const safe = sanitizeFileName(name);
  const dot = safe.lastIndexOf('.');
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  for (let i = 0; i < 10000; i++) {
    const candidate = path.resolve(root, i === 0 ? safe : `${stem} (${i + 1})${ext}`);
    if (path.dirname(candidate) !== root) throw new Error('unsafe_path');
    try { fs.closeSync(fs.openSync(candidate, 'wx', 0o600)); return candidate; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('no_free_name');
}

module.exports = { sanitizeFileName, uniquePath, isReservedName };
