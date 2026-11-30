// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SKIP_DIRS = new Set(['node_modules', '.git', 'appdata', '$recycle.bin', 'library', 'windows', 'program files', 'program files (x86)']);
const RUNNABLE = /\.(exe|bat|cmd|com|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msc|reg|scr|lnk|pif|jar|sh|command|app|dmg|pkg)$/i;
/** App names only: no path separators, no shell metacharacters. */
const SAFE_APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+()-]{0,79}$/;

/**
 * Bounded read-only filename search. Never follows symlinks.
 * @returns {{files:{path:string,size:number,isDir:boolean}[], truncated:boolean}}
 */
function walkFind({ roots, query, maxResults = 30, maxEntries = 20000, maxDepth = 6, timeMs = 3000 }) {
  const q = String(query).toLowerCase();
  const files = [];
  const end = Date.now() + timeMs;
  let seen = 0;
  let truncated = false;
  const stack = roots.map((r) => [r, 0]);
  while (stack.length) {
    const [dir, depth] = stack.pop();
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++seen > maxEntries || Date.now() > end) return { files, truncated: true };
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(q)) {
        let size = 0;
        try { size = e.isDirectory() ? 0 : fs.statSync(full).size; } catch { /* ignore */ }
        files.push({ path: full, size, isDir: e.isDirectory() });
        if (files.length >= maxResults) return { files, truncated: true };
      }
      if (e.isDirectory() && depth < maxDepth && !SKIP_DIRS.has(e.name.toLowerCase())) stack.push([full, depth + 1]);
    }
  }
  return { files, truncated };
}

/** True when p is strictly inside one of the roots (after resolving). */
function insideRoots(p, roots) {
  const abs = path.resolve(p);
  return roots.some((r) => {
    const rel = path.relative(path.resolve(r), abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}
module.exports = { walkFind, insideRoots, RUNNABLE, SAFE_APP_NAME };
