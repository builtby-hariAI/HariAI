// Built by Hari - MIT License
'use strict';
/**
 * Redaction runs on every piece of text the moment it is read, before chunking,
 * before the model sees it, and again on anything the model or user writes back.
 */
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;
const PHONE = /(?<![\w.])\+?\(?\d[\d\s().-]{7,}\d(?![\w])/g;
const STREET = '(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl|close|crescent|terrace|gardens|nagar|colony)';
const ADDRESS = new RegExp(`\\b\\d{1,5}[A-Za-z]?(?:[-/]\\d{1,5})?,?\\s+(?:[A-Za-z0-9'.-]+\\s+){0,3}${STREET}\\b\\.?(?:,?\\s+[A-Z][A-Za-z]+){0,3}(?:,?\\s+(?:[A-Z]{1,2}\\d[A-Z\\d]?\\s*\\d[A-Z]{2}|\\d{5,6}(?:-\\d{4})?))?`, 'gi');
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g;

const digits = (s) => s.replace(/\D/g, '');
const luhn = (d) => {
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  return sum % 10 === 0;
};

/** @returns {string} text with sensitive identifiers replaced by [email], [phone], [card], [address], [iban]. */
function redact(text) {
  if (!text) return '';
  let s = String(text);
  s = s.replace(EMAIL, '[email]');
  s = s.replace(IBAN, (m) => (digits(m).length >= 8 ? '[iban]' : m));
  s = s.replace(CARD, (m) => { const d = digits(m); return d.length >= 13 && d.length <= 19 && (luhn(d) || /[ -]/.test(m)) ? '[card]' : m; });
  s = s.replace(ADDRESS, '[address]');
  s = s.replace(POSTCODE, '[address]');
  s = s.replace(PHONE, (m) => (digits(m).length >= 9 && digits(m).length <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(m.trim()) ? '[phone]' : m));
  return s;
}
module.exports = { redact };
