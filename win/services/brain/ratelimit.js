// Built by Hari - MIT License
'use strict';
// Sliding-window limiter: allow `max` hits per `windowMs` per key. Clock injectable for tests.
function createLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map();
  return {
    take(key) {
      const t = now();
      const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
      if (arr.length >= max) { hits.set(key, arr); return { ok: false, retryAfterMs: windowMs - (t - arr[0]) }; }
      arr.push(t); hits.set(key, arr);
      if (hits.size > 500) for (const [k, v] of hits) if (!v.some((x) => t - x < windowMs)) hits.delete(k);
      return { ok: true, retryAfterMs: 0 };
    },
  };
}
module.exports = { createLimiter };
