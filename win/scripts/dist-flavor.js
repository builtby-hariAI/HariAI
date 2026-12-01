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
const write = (p) => fs.writeFileSync(file, JSON.stringify({ preset: p }) + '\n');
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });

let code = 1;
try {
  write(flavor);
  const n = run(process.execPath, ['scripts/third-party-notices.js']);
  if (n.status) process.exit(n.status);
  const b = run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never', '-c.directories.output=' + FLAVORS[flavor].out, '-c.nsis.artifactName=' + FLAVORS[flavor].name]);
  code = b.status || 0;
} finally { write('friend'); }
process.exit(code);
