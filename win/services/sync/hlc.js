// Built by Hari - MIT License
'use strict';
// Hybrid logical clock and version vectors: the ordering primitives for stable-ID memory facts and
// per-note version vectors. NOT yet on the wire: the Swift side still speaks last-writer-wins, so these
// are shared by vectors (test/vectors.js) until both sides adopt them together.
// HLC stamp string: 15-digit wall ms, '-', 4 hex counter, '-', node id. Plain string comparison orders stamps.
const MAX_DRIFT_MS = 24 * 3600 * 1000;
const pad = (n, w) => String(n).padStart(w, '0');
const fmt = (l, c, node) => `${pad(l, 15)}-${c.toString(16).padStart(4, '0')}-${node}`;
function parse(s) {
  const m = /^(\d{15})-([0-9a-f]{4})-([0-9a-f]{1,32})$/.exec(String(s));
  return m ? { l: Number(m[1]), c: parseInt(m[2], 16), node: m[3] } : null;
}
// state: {l, c}. Returns [stamp, newState] for a local event or a send.
function tick(state, now, node) {
  const l = Math.max(state.l, now);
  const c = l === state.l ? state.c + 1 : 0;
  return [fmt(l, c, node), { l, c }];
}
// Merge a stamp received from a peer. A stamp more than a day ahead of our clock is refused (returns null).
function receive(state, remote, now, node) {
  const r = parse(remote);
  if (!r || r.l > now + MAX_DRIFT_MS) return null;
  const l = Math.max(state.l, r.l, now);
  let c;
  if (l === state.l && l === r.l) c = Math.max(state.c, r.c) + 1;
  else if (l === state.l) c = state.c + 1;
  else if (l === r.l) c = r.c + 1;
  else c = 0;
  return [fmt(l, c, node), { l, c }];
}
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Version vectors: { deviceId: counter }.
const vvBump = (vv, id) => ({ ...vv, [id]: (vv[id] || 0) + 1 });
function vvCompare(a, b) {
  let ab = false; let ba = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] || 0; const y = b[k] || 0;
    if (x > y) ab = true; else if (y > x) ba = true;
  }
  return ab && ba ? 'concurrent' : ab ? 'after' : ba ? 'before' : 'equal';
}
function vvMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] || 0, v);
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

module.exports = { MAX_DRIFT_MS, fmt, parse, tick, receive, compare, vvBump, vvCompare, vvMerge };
