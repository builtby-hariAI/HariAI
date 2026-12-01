// Built by Hari - MIT License
'use strict';
// Local-only persistence: one JSON file, written atomically (temp + rename) with a .bak of the previous good copy.
const fs = require('node:fs');
const { migrate } = require('./migrate');
const { validate } = require('./validate');

function saveProfile(file, profile) {
  const v = validate(profile);
  if (!v.ok) { const e = new Error('refusing to save an invalid profile'); e.errors = v.errors; throw e; }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.renameSync(tmp, file);
}

// -> { profile, migrated, from } | { profile: null, reason: 'missing'|'corrupt'|'invalid'|'too_new', errors? }
// A migrated profile is NOT written back until the caller saves it.
function loadProfile(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return { profile: null, reason: 'missing' }; }
  let obj;
  try { obj = JSON.parse(raw); } catch { return { profile: null, reason: 'corrupt' }; }
  let m;
  try { m = migrate(obj); } catch (e) { return { profile: null, reason: /newer/.test(e.message) ? 'too_new' : 'corrupt', message: e.message }; }
  const v = validate(m.profile);
  if (!v.ok) return { profile: null, reason: 'invalid', errors: v.errors };
  return { profile: m.profile, migrated: m.steps > 0, from: m.from };
}

module.exports = { saveProfile, loadProfile };
