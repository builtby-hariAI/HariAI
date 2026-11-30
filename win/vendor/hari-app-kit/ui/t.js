// Built by Hari - MIT License
// Tiny translation helper. All UI text lives in locales/<lang>.json.

let strings = {};
let defaults = {};

/** Load a locale file (url) once at startup. Falls back to keys on failure. */
export async function loadLocale(url) {
  try {
    const res = await fetch(url);
    strings = await res.json();
  } catch (e) {
    strings = {};
  }
}

/** Merge extra strings (an app's own keys, or the AI example file) over the current ones. */
export function addStrings(obj) { strings = { ...strings, ...(obj || {}) }; }

/** Set strings directly (used by the host shell if it already has them). */
export function setStrings(obj) { strings = obj || {}; }

/** Variables available in every string, e.g. {app, repo}. Per-call vars win. */
export function setDefaults(obj) { defaults = { ...(obj || {}) }; }

/** t('key', {name: 'x'}) -> text with {name} replaced. Missing key returns the key. */
export function t(key, vars) {
  const s = Object.prototype.hasOwnProperty.call(strings, key) ? strings[key] : key;
  const v = { ...defaults, ...(vars || {}) };
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
}
