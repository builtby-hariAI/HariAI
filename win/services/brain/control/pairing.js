// Built by Hari - MIT License
'use strict';
// Commit-then-reveal pairing over HTTP, same exchange as the Swift hub (HubPairing.swift):
//  1. device: c = SHA-256(ephI || nI)   hub: its ephemeral key + nonce      (POST /api/pair/commit {c})
//  2. device reveals ephI, nI; hub checks the commitment                     (POST /api/pair/reveal {sid,eph,n})
//  3. both screens show the same 6-digit SAS; the phone person types the hub's digits, the hub person types the phone's
//  4. token = base64url(HKDF(secret, salt = transcript, info "hariai-pairkey")); it never crosses the wire.
const crypto = require('node:crypto');
const { newEphemeral, dh, hkdf, sha256, safeEqual, sasFromTranscript } = require('../../sync/crypto');

const TTL = 120000;
const MAX_COMMITS = 3; // sessions per window: a failed attempt must not burn the owner's window
const noSpace = (s) => String(s).replace(/\s+/g, '');

function createPairing({ now = Date.now } = {}) {
  let win = null; const sessions = new Map();
  const sweep = () => { for (const [k, v] of sessions) if (now() > v.expires) sessions.delete(k); };
  const timer = setInterval(sweep, 60000); if (timer.unref) timer.unref();
  return {
    /** onCode(sas): show the digits on the hub. approve(sas) -> Promise<string|null>: the digits the hub person typed. */
    open({ onCode, approve, ttlMs = TTL }) { win = { onCode, approve, expires: now() + ttlMs }; },
    close() { win = null; sessions.clear(); },
    /** Drops abandoned sessions (also runs every minute and on each commit). */
    sweep,
    get sessionCount() { return sessions.size; },
    stop() { clearInterval(timer); },
    get isOpen() { return !!win && now() <= win.expires; },
    commit(c) {
      sweep();
      if (!win || now() > win.expires || !Buffer.isBuffer(c) || c.length !== 32) { if (!win || now() > win.expires) win = null; return null; }
      const w = win; w.commits = (w.commits || 0) + 1;
      if (w.commits >= MAX_COMMITS) win = null; // the last allowed session
      const eph = newEphemeral(); const nR = crypto.randomBytes(16); const sid = crypto.randomBytes(8).toString('hex');
      sessions.set(sid, { commit: c, eph, nR, win: w, expires: now() + TTL, sas: null });
      return { sid, eph: eph.pub, n: nR };
    },
    reveal(sid, ephI, nI) {
      const s = sessions.get(sid);
      if (!s || now() > s.expires || s.sas || !Buffer.isBuffer(ephI) || ephI.length !== 32 || !Buffer.isBuffer(nI) || nI.length !== 16) { sessions.delete(sid); return false; }
      let secret;
      try {
        if (!safeEqual(sha256(ephI, nI), s.commit)) throw new Error('commit');
        secret = dh(s.eph.privateKey, ephI);
      } catch { sessions.delete(sid); return false; }
      s.transcript = Buffer.concat([ephI, nI, s.eph.pub, s.nR]); s.secret = secret; s.sas = sasFromTranscript(s.transcript);
      try { s.win.onCode(s.sas); } catch { /* UI problem; pairing then times out */ }
      return true;
    },
    /** Both typed digit strings must equal the SAS. Returns the derived token or null. */
    async confirm(sid, typed) {
      const s = sessions.get(sid); sessions.delete(sid);
      if (!s || now() > s.expires || !s.sas) return null;
      if (!safeEqual(Buffer.from(noSpace(typed)), Buffer.from(s.sas))) return null;
      let back; try { back = await s.win.approve(s.sas); } catch { return null; }
      if (typeof back !== 'string' || !safeEqual(Buffer.from(noSpace(back)), Buffer.from(s.sas))) return null;
      if (win === s.win) win = null; // paired: the window is spent
      return hkdf(s.secret, s.transcript, Buffer.from('hariai-pairkey')).toString('base64url');
    },
  };
}
module.exports = { createPairing };
