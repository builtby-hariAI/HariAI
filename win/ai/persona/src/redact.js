// Built by Hari - MIT License
'use strict';
/**
 * Redaction runs on every piece of text the moment it is read, before chunking,
 * before the model sees it, and again on anything the model or user writes back.
 *
 * Linear time: the text is cut into short windows (at spaces) and every pattern runs inside one window only, so a
 * pathological file (a megabyte of digits and spaces) costs time proportional to its size, not its square.
 * Fail-closed: input above MAX_CHARS is truncated, and if the time budget runs out the rest is dropped (never passed on unredacted).
 */
const MAX_CHARS = 2_000_000;
const WINDOW = 400;
const BUDGET_MS = 3000;

const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){0,6}\.[A-Z]{2,24}/gi;
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;
const PHONE = /(?<![\w.])\+?\(?\d[\d\s().-]{7,24}\d(?![\w])/g;
const STREET = '(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl|close|crescent|terrace|gardens|nagar|colony)';
const ADDRESS = new RegExp(`\\b\\d{1,5}[A-Za-z]?(?:[-/]\\d{1,5})?,?\\s+(?:[A-Za-z0-9'.-]+\\s+){0,3}${STREET}\\b\\.?(?:,?\\s+[A-Z][A-Za-z]+){0,3}(?:,?\\s+(?:[A-Z]{1,2}\\d[A-Z\\d]?\\s*\\d[A-Z]{2}|\\d{5,6}(?:-\\d{4})?))?`, 'gi');
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g;
// secrets: well-known key shapes, JWTs, bearer tokens, and "password: x" style assignments
const KEYS = [
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, /\b(?:bearer|token)\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
  /\b[A-Fa-f0-9]{40,64}\b/g,
];
const ASSIGN = /\b(?:password|passwd|pwd|passcode|pin|secret|api[ _-]?key|access[ _-]?key|auth[ _-]?token|token)\b\s*(?:is|=|:)\s*["']?[^\s"',;]{3,}/gi;
const PEM_HEAD = /^-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/;

const digits = (s) => s.replace(/\D/g, '');
const luhn = (d) => {
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  return sum % 10 === 0;
};

/** Private key blocks: cut from BEGIN to END (or to the end of the text when there is no END). indexOf scan, linear. */
function stripPem(s) {
  let out = ''; let i = 0;
  for (;;) {
    const start = s.indexOf('-----BEGIN ', i);
    if (start < 0) return out + s.slice(i);
    if (!PEM_HEAD.test(s.slice(start, start + 64))) { out += s.slice(i, start + 11); i = start + 11; continue; }
    out += s.slice(i, start) + '[secret]';
    const endTag = s.indexOf('-----END ', start + 11);
    if (endTag < 0) return out;
    const close = s.indexOf('-----', endTag + 9);
    i = close < 0 ? s.length : close + 5;
  }
}

function redactWindow(s) {
  s = s.replace(ASSIGN, '[secret]');
  for (const k of KEYS) s = s.replace(k, '[secret]');
  s = s.replace(EMAIL, '[email]');
  s = s.replace(IBAN, (m) => (digits(m).length >= 8 ? '[iban]' : m));
  s = s.replace(CARD, (m) => { const d = digits(m); return d.length >= 13 && d.length <= 19 && (luhn(d) || /[ -]/.test(m)) ? '[card]' : m; });
  s = s.replace(ADDRESS, '[address]');
  s = s.replace(POSTCODE, '[address]');
  s = s.replace(PHONE, (m) => (digits(m).length >= 9 && digits(m).length <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(m.trim()) ? '[phone]' : m));
  return s;
}

/** Cut a line into pieces of at most WINDOW characters, preferring a space near the end of each piece. */
function* windows(line) {
  let i = 0;
  while (i < line.length) {
    let end = Math.min(line.length, i + WINDOW);
    if (end < line.length) { const sp = line.lastIndexOf(' ', end); if (sp > i + WINDOW / 2) end = sp + 1; }
    yield line.slice(i, end);
    i = end;
  }
}

/**
 * @param {string} text
 * @param {{now?:()=>number, budgetMs?:number, maxChars?:number}} [o]
 * @returns {string} text with sensitive identifiers replaced by [email], [phone], [card], [address], [iban], [secret].
 */
function redact(text, o = {}) {
  if (!text) return '';
  const now = o.now || Date.now;
  const budget = o.budgetMs ?? BUDGET_MS;
  const t0 = now();
  let s = String(text);
  const max = o.maxChars ?? MAX_CHARS;
  let cut = '';
  if (s.length > max) { s = s.slice(0, max); cut = '\n[text too long: the rest was not read]'; }
  s = stripPem(s);
  const out = [];
  for (const line of s.split('\n')) {
    if (now() - t0 > budget) { out.push('[redaction ran out of time: the rest was not read]'); break; }
    if (line.length <= WINDOW) { out.push(redactWindow(line)); continue; }
    const parts = [];
    for (const w of windows(line)) parts.push(redactWindow(w));
    out.push(parts.join(''));
  }
  return out.join('\n') + cut;
}
module.exports = { redact, MAX_CHARS };
