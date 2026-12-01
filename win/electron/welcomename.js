// Built by Hari - MIT License
'use strict';
// The name the welcome screen offers in "What should I call you?". Only a suggestion: the person can change or clear it.
//   1. %LOCALAPPDATA%\HariApps\welcome.json {"name": "..."} (written by the USB installer), if it is valid;
//   2. else the Windows account name, if it looks like a person's name (not "user", "admin", "owner"...);
//   3. else empty.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX = 40;
const GENERIC = new Set(['user', 'users', 'admin', 'administrator', 'owner', 'guest', 'default', 'defaultuser0', 'public', 'root', 'system', 'pc', 'computer', 'home', 'me', 'my', 'test', 'tester', 'temp', 'student', 'staff', 'office', 'family', 'main', 'laptop', 'desktop', 'windows', 'gamer', 'player']);
/* eslint-disable-next-line no-control-regex */
const CONTROL = new RegExp('[' + ['0000-001f', '007f-009f', '200b-200f', '2028-202e', '2066-2069', 'feff'].map((r) => r.split('-').map((c) => String.fromCharCode(92) + 'u' + c).join('-')).join('') + ']', 'g');   // controls, zero-width and bidi marks, BOM (hex ranges keep this file ASCII)

/** A name from outside (a file, an account): a string, control characters removed, trimmed, at most 40 characters; otherwise ''. */
function cleanName(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(CONTROL, '').replace(/\s+/g, ' ').trim();
  return s.length > 0 && s.length <= MAX ? s : '';
}

/** The USB installer's file. Anything wrong with it (missing, not JSON, not an object, no string name, over 40 characters) gives ''. */
function readWelcomeFile(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 4096) return '';
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return j && typeof j === 'object' && !Array.isArray(j) ? cleanName(j.name) : '';
  } catch { return ''; }
}

/** A Windows account name that reads like a person's: letters (with spaces, dots, dashes, apostrophes), 2 to 40 characters, no digits, not generic. */
function personFromAccount(raw) {
  const s = cleanName(typeof raw === 'string' ? raw.replace(/[._]+/g, ' ') : raw);
  if (s.length < 2 || !/^\p{L}[\p{L} '-]*$/u.test(s)) return '';
  if (s.split(' ').some((w) => GENERIC.has(w.toLowerCase())) || GENERIC.has(s.toLowerCase().replace(/ /g, ''))) return '';
  return s === s.toLowerCase() ? s.replace(/(^|[ '-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()) : s;   // "sam" -> "Sam"; "McKay" stays
}

function accountName(env) {
  const names = [];
  try { names.push(os.userInfo().username); } catch { /* no account info */ }
  names.push(env.USERNAME);
  for (const n of names) { const p = personFromAccount(n); if (p) return p; }
  return '';
}

/** suggestName({env, localAppData, account}) -> string. `account` overrides the Windows account name (tests). */
function suggestName({ env = process.env, localAppData, account } = {}) {
  const base = localAppData || env.LOCALAPPDATA;
  if (base) { const f = readWelcomeFile(path.join(base, 'HariApps', 'welcome.json')); if (f) return f; }
  return account !== undefined ? personFromAccount(account) : accountName(env);
}

module.exports = { suggestName, cleanName, readWelcomeFile, personFromAccount, MAX };
