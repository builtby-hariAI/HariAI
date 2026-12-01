// Built by Hari - MIT License
'use strict';
// Who is behind a `tailscale serve` request? The serve proxy connects from loopback and adds Tailscale-User-Login / Tailscale-User-Name.
// Those headers are believable ONLY on a loopback connection; anywhere else they are a forgery and the request is refused.
const LOGIN_MAX = 200;
const stripV6 = (a) => String(a || '').replace(/^::ffff:/, '');
const isLoopback = (a) => /^(127\.|::1$)/.test(stripV6(a));

/** -> {present, trusted, login}. login is lower-cased and only set when the headers came over loopback. */
function serveIdentity(headers, addr) {
  const h = headers || {};
  const l = h['tailscale-user-login']; const n = h['tailscale-user-name'];
  if (l === undefined && n === undefined) return { present: false, trusted: false, login: null };
  const trusted = isLoopback(addr);
  const raw = typeof l === 'string' ? l.trim() : '';
  const login = trusted && raw && raw.length <= LOGIN_MAX && !/[\u0000-\u001f]/.test(raw) ? raw.toLowerCase() : null;
  return { present: true, trusted, login };
}
module.exports = { serveIdentity, LOGIN_MAX };
