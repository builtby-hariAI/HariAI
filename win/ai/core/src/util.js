// Built by Hari - MIT License
'use strict';
const pad = (n) => String(n).padStart(2, '0');
/** ISO 8601 with local offset, e.g. 2026-11-30T13:50:00-06:00 */
function isoNow(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const s = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${s}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
const dateNow = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
module.exports = { isoNow, dateNow };
