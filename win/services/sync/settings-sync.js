// Built by Hari - MIT License
'use strict';
// Settings sync: only keys on an explicit allowlist, per-key last-writer-wins.
// Anything that smells like a secret, log or model is refused even if someone allowlists it.
const { isSafeSegment } = require('../local-api/safe-name');
const DEFAULT_ALLOWLIST = ['theme', 'accent', 'showBuiltByHari', 'locale', 'launchPad'];
const FORBIDDEN = /token|secret|password|key|log|model|path|dir|auth/i;

const MAX_SKEW_MS = 24 * 3600 * 1000; // an updatedAt this far in the future is a bad clock or an attack: it would win every merge for ever
const MAX_VALUE_JSON = 4096;
function sane(v, now = Date.now()) {
  if (!v || !Number.isFinite(v.updatedAt) || v.updatedAt > now + MAX_SKEW_MS) return false;
  try { const j = JSON.stringify(v.value); return j === undefined || j.length <= MAX_VALUE_JSON; } catch { return false; }
}

function allowed(allowlist, k) {
  return allowlist.includes(k) && !FORBIDDEN.test(k) && isSafeSegment(k);
}

// settings shape: { key: { value, updatedAt(ms) } }
function filterOut(settings, allowlist) {
  const out = {};
  for (const [k, v] of Object.entries(settings || {})) {
    if (allowed(allowlist, k) && sane(v)) out[k] = { value: v.value, updatedAt: v.updatedAt };
  }
  return out;
}

// Returns the patch of remote values that should replace local ones.
function mergeSettings(local, remote, allowlist) {
  const patch = {};
  for (const [k, v] of Object.entries(filterOut(remote, allowlist))) {
    const l = local && local[k];
    if (!l || v.updatedAt > l.updatedAt) patch[k] = v;
  }
  return patch;
}

module.exports = { DEFAULT_ALLOWLIST, filterOut, mergeSettings };
