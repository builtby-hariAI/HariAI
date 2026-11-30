// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { RUNNABLE, SAFE_APP_NAME } = require('./common');

const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 20000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())));
});
const osa = (lines, ...argv) => run('osascript', [...lines.flatMap((l) => ['-e', l]), ...argv]);

/** macOS adapter (open, mdfind, ~/.Trash). Not exercised in CI on Windows; logic is argv-only, no shell. */
function createMacPlatform(overrides = {}) {
  return {
    id: 'mac',
    async openApp(name) {
      if (!SAFE_APP_NAME.test(name)) throw new Error('unsafe app name');
      const wasRunning = await run('pgrep', ['-xi', name]).then(() => true, () => false);
      await run('open', ['-a', name]);
      return { undo: wasRunning ? null : { kind: 'quit_app', name } };
    },
    async quitApp(name) { await osa(['on run argv', 'tell application (item 1 of argv) to quit', 'end run'], name); },
    async openFile(p) {
      if (RUNNABLE.test(p)) throw new Error('refusing to launch executable/script files');
      await run('open', ['--', p]);
    },
    async frontmostApp() {
      return osa(['tell application "System Events" to get name of first application process whose frontmost is true']);
    },
    async findFiles({ roots, query, maxResults = 30 }) {
      const out = [];
      for (const r of roots) {
        const txt = await run('mdfind', ['-onlyin', r, '-name', query]).catch(() => '');
        for (const p of txt.split('\n').filter(Boolean)) {
          if (out.length >= maxResults) return { files: out, truncated: true };
          let st; try { st = fs.statSync(p); } catch { continue; }
          out.push({ path: p, size: st.isDirectory() ? 0 : st.size, isDir: st.isDirectory() });
        }
      }
      return { files: out, truncated: false };
    },
    trash: {
      async moveToTrash(p) {
        const trash = path.join(os.homedir(), '.Trash');
        const dest = path.join(trash, `${path.basename(p)}.${Date.now()}`);
        try { fs.renameSync(p, dest); return { handle: dest }; } catch (e) {
          if (e.code !== 'EXDEV') throw e;
          await osa(['on run argv', 'tell application "Finder" to delete (POSIX file (item 1 of argv))', 'end run'], p);
          return { handle: null };
        }
      },
      async restore(p, handle) {
        if (!handle) throw new Error('no trash handle');
        fs.renameSync(handle, p);
      },
    },
    ...overrides,
  };
}
module.exports = { createMacPlatform };
