// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Folders a user normally owns. The agent may touch only these unless the host passes explicit roots. */
function defaultRoots(home = os.homedir()) {
  return ['Documents', 'Downloads', 'Desktop', 'Pictures', 'Music', 'Videos']
    .map((d) => path.join(home, d)).filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

const SYSTEM_DIRS = () => [process.env.SystemRoot, process.env.windir, process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
  process.env.ProgramData, 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData', 'C:\\$Recycle.Bin', 'C:\\System Volume Information',
  '/etc', '/bin', '/sbin', '/usr', '/System', '/Library'].filter(Boolean).map((p) => path.resolve(p));
const SENSITIVE_NAMES = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', 'appdata', 'library', '.git', 'node_modules', '$recycle.bin']);

const within = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const isSame = (a, b) => path.relative(path.resolve(a), path.resolve(b)) === '';

/**
 * Validate a path the model supplied. Returns the resolved absolute path or throws a short Error.
 * Rules: plain path string, no NUL/newlines, no UNC/device paths, strictly inside an allowed root
 * (never the root itself unless allowRoot), never a system dir or credential/app-data folder,
 * no link or junction below the root, and the real path (realpath) stays inside the real root.
 */
function checkPath(p, roots, { allowRoot = false, mustExist = false } = {}) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('path is empty');
  if (p.length > 400 || /[\0\r\n]/.test(p)) throw new Error('path is not valid');
  if (/^(\\\\|\/\/)/.test(p) || /^[a-z]:[^\\/]/i.test(p)) throw new Error('network and device paths are not allowed');
  const abs = path.resolve(p);
  const rs = roots.map((r) => path.resolve(r));
  const hit = rs.find((r) => within(abs, r));
  if (!hit) throw new Error('path is outside allowed locations');
  if (!allowRoot && isSame(abs, hit)) throw new Error('refusing to act on an allowed folder itself');
  if (SYSTEM_DIRS().some((s) => within(abs, s))) throw new Error('system folders are off limits');
  const rel = path.relative(hit, abs).split(path.sep).filter(Boolean);
  if (rel.some((seg) => SENSITIVE_NAMES.has(seg.toLowerCase()))) throw new Error('that folder holds app or credential data and is off limits');
  // Walk every part below the root: a link, symlink or junction (lstat reports junctions as links) is never followed.
  let cur = hit;
  for (const seg of rel) {
    cur = path.join(cur, seg);
    let st;
    try { st = fs.lstatSync(cur); } catch { if (mustExist) throw new Error('path not found'); break; }
    if (st.isSymbolicLink()) throw new Error('links are not followed');
  }
  // The REAL path (links and junctions resolved; C:\Developer is a junction to G:\) must stay inside the real root and out of
  // system and credential folders, whether or not the file exists yet. The root itself may sit behind a junction.
  let realRoot;
  try { realRoot = fs.realpathSync.native(hit); } catch { throw new Error('path not found'); }
  const real = realOrAncestor(abs);
  if (!within(real, realRoot)) throw new Error('path resolves outside allowed locations');
  if (!allowRoot && isSame(real, realRoot)) throw new Error('refusing to act on an allowed folder itself');
  if (SYSTEM_DIRS().some((s) => within(real, s) || within(real, realOrAncestor(s)))) throw new Error('system folders are off limits');
  if (path.relative(realRoot, real).split(path.sep).filter(Boolean).some((seg) => SENSITIVE_NAMES.has(seg.toLowerCase()))) throw new Error('that folder holds app or credential data and is off limits');
  return abs;
}

/** realpath of the deepest part of p that exists, plus the rest as written (a not-yet-created file is judged by where its folder really is). */
function realOrAncestor(p) {
  const rest = [];
  let cur = p;
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch {
      const up = path.dirname(cur);
      if (up === cur) return p;
      rest.push(path.basename(cur)); cur = up;
    }
  }
}

/** Bounded size/entry count of a path (does not follow links). */
function measure(p, { maxEntries = 20000, timeMs = 3000 } = {}) {
  const end = Date.now() + timeMs;
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return { entries: 1, bytes: st.size, isDir: false, complete: true };
  let entries = 0; let bytes = 0;
  const stack = [p];
  while (stack.length) {
    const dir = stack.pop();
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++entries > maxEntries || Date.now() > end) return { entries, bytes, isDir: true, complete: false };
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else { try { bytes += fs.statSync(full).size; } catch { /* ignore */ } }
    }
  }
  return { entries, bytes, isDir: true, complete: true };
}

/** Reject after ms. */
function withTimeout(promise, ms, what = 'operation') {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
}
module.exports = { defaultRoots, checkPath, measure, withTimeout, within };
