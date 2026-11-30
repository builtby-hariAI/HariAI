// Built by Hari - MIT License
'use strict';
// Settings sync: only keys on an explicit allowlist, per-key last-writer-wins.
// Anything that smells like a secret, log or model is refused even if someone allowlists it.
const DEFAULT_ALLOWLIST = ['theme', 'accent', 'showBuiltByHari', 'locale', 'launchPad'];
const FORBIDDEN = /token|secret|password|key|log|model|path|dir|auth/i;

function allowed(allowlist, k) {
  return allowlist.includes(k) && !FORBIDDEN.test(k);
}

// settings shape: { key: { value, updatedAt(ms) } }
function filterOut(settings, allowlist) {
  const out = {};
  for (const [k, v] of Object.entries(settings || {})) {
    if (allowed(allowlist, k) && v && Number.isFinite(v.updatedAt)) out[k] = { value: v.value, updatedAt: v.updatedAt };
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
