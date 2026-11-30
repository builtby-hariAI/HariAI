// Built by Hari - MIT License
// Tiny translation helper. All UI text lives in locales/<lang>.json.

let strings = {};

/** Load a locale file (url) once at startup. Falls back to keys on failure. */
export async function loadLocale(url) {
  try {
    const res = await fetch(url);
    strings = await res.json();
  } catch (e) {
    strings = {};
  }
}

/** Set strings directly (used by the host shell if it already has them). */
export function setStrings(obj) { strings = obj || {}; }

/** t('key', {name: 'x'}) -> text with {name} replaced. Missing key returns the key. */
export function t(key, vars) {
  let s = Object.prototype.hasOwnProperty.call(strings, key) ? strings[key] : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}
