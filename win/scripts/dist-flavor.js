// Built by Hari - MIT License
'use strict';
// One codebase, two installers. `node scripts/dist-flavor.js friend|hari` bakes the default setup preset into win/build-flavor.json,
// builds an NSIS installer locally (never publishes), then puts the committed default (friend) back.
//   friend -> dist-friend/HariAI-Setup-<version>.exe       (public build; this PC is the hub, local model)
//   hari   -> dist-hari/HariAI-Hari-Setup-<version>.exe    (private build; AI brain first, always on)
// The wizard can still change the preset on first run. No personal data goes into the file.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const flavor = process.argv[2];
const FLAVORS = { friend: { out: 'dist-friend', name: 'HariAI-Setup-${version}.${ext}' }, hari: { out: 'dist-hari', name: 'HariAI-Hari-Setup-${version}.${ext}' } };
if (!FLAVORS[flavor]) { console.error('usage: node scripts/dist-flavor.js friend|hari'); process.exit(2); }

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'build-flavor.json');
const write = (p) => fs.writeFileSync(file, '{ "preset": "' + p + '" }\n');
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });

/** Exit code of a spawnSync result: a spawn failure or a killed process (status null) is a failure, never success. */
function codeOf(r) { if (r.error) { console.error(String(r.error.message || r.error)); return 1; } return r.status ?? 1; }

let restored = false;
function restore() { if (restored) return; restored = true; try { write('friend'); } catch { /* nothing more to do */ } }
// Put friend back however this ends: normal exit, Ctrl+C, termination.
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restore(); process.exit(1); });

let code = 1;
try {
  write(flavor);
  const n = run(process.execPath, ['scripts/third-party-notices.js']);
  code = codeOf(n);
  if (code === 0) {
    const b = run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never', '-c.directories.output=' + FLAVORS[flavor].out, '-c.nsis.artifactName=' + FLAVORS[flavor].name]);
    code = codeOf(b);
  }
} catch (e) { console.error(String((e && e.message) || e)); code = 1; }
finally { restore(); }
process.exit(code);
