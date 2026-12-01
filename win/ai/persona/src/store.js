// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/** App data dir for HariAI. Works for Windows and Mac (and Linux) paths; `platform`, `env`, `home` are injectable for tests. */
function appDataDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'HariAI');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'HariAI');
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), 'HariAI');
}

const FILE = 'personality.md';
const META = 'personality.meta.json';

/**
 * Save the approved profile. Private by default:
 *  - file mode 0600, atomic write
 *  - a .gitignore next to it so it is never committed
 *  - meta.sync is false unless the caller passes syncOptIn:true (the user ticked "sync this profile")
 */
function saveProfile(dir, markdown, { syncOptIn = false, now = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, FILE);
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, markdown, { mode: 0o600 });
  fs.renameSync(tmp, target);
  const gi = path.join(dir, '.gitignore');
  const want = [FILE, META, FILE + '.tmp'];
  const have = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8').split(/\r?\n/) : [];
  const missing = want.filter((l) => !have.includes(l));
  if (missing.length) fs.writeFileSync(gi, [...have.filter(Boolean), ...missing].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, META), JSON.stringify({ sync: !!syncOptIn, updated: now.toISOString() }, null, 2) + '\n', { mode: 0o600 });
  return { file: target, sync: !!syncOptIn };
}

function loadProfile(dir) {
  const f = path.join(dir, FILE);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

/** Sync code must call this and skip personality.md unless it returns true. */
function isSyncEnabled(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8')).sync === true; } catch { return false; }
}

module.exports = { appDataDir, saveProfile, loadProfile, isSyncEnabled, FILE, META };
