// Built by Hari - MIT License
'use strict';
// Stats feed: while the hub is subscribed (inside the encrypted sync session) this PC sends a tiny snapshot of its live stats.
//   live: 1 per 5 s, idle dock: 1 per 30 s, nothing at all when nobody is subscribed. Stops when the PC sleeps.
// Wire format: ./stats-feed.schema.json. Design: docs/proposals/stats-feed.md. Hook-up: ./INTEGRATION.md.
const { buildSnapshot, SPEC } = require('./snapshot');
const { createPcmReader } = require('./pcm-reader');

const INTERVAL = Object.freeze({ live: 5000, idle: 30000 });
const MAX_SUBSCRIBERS = 4;
const RECV_MS = 24 * 3600 * 1000;
const ABSENT = { present: false, stats: null, gameMode: null, detect: null };

/** The setup profile decides: only a `connected` device with PC Manager on shares stats; "show game name" is privacy.showGameName (default off). */
function policyFromProfile(profile) {
  const p = profile || {};
  const enabled = p.role === 'connected' && !!(p.pcManager && p.pcManager.enabled === true);
  return { enabled, showGameName: enabled && !!(p.privacy && p.privacy.showGameName === true) };
}

/**
 * @param {object} o
 * @param {{read:Function, installed?:Function}} [o.reader]  PC Manager reader (default: loopback, discovery name pcmanager)
 * @param {(peerId:string)=>boolean} [o.isPaired]   true while the peer is a paired device (checked at subscribe and on every tick)
 * @param {()=>boolean} [o.enabled]                 owner switch / profile policy (default true)
 * @param {()=>boolean} [o.showGameName]            owner opted in to "show game name" (default false)
 * @param {()=>(string|null|Promise<string|null>)} [o.getGameName]  where a title would come from; only called when showGameName is on and a game runs
 * @param {{on:Function,off?:Function}} [o.power]   emits 'suspend' (Electron powerMonitor)
 * @param {Function} [o.now] @param {Function} [o.setTimer] @param {Function} [o.clearTimer]   injectable clock for tests
 */
function createStatsFeed(o = {}) {
  const reader = o.reader || createPcmReader();
  // Fail closed: nothing is served unless the host says the peer is paired (and not pending unpair) and the feature is on.
  const isPaired = o.isPaired || (() => false);
  const enabled = o.enabled || (() => false);
  const sendMs = o.sendTimeoutMs || 5000;
  const showGameName = o.showGameName || (() => false);
  const getGameName = o.getGameName || (() => null);
  const now = o.now || Date.now;
  const setT = o.setTimer || ((fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; });
  const clearT = o.clearTimer || clearTimeout;
  const recvMs = o.recvTimeoutMs || RECV_MS;
  const subs = new Set();
  let inflight = null;

  // one PC Manager read at a time, shared by every subscriber
  const readOnce = () => inflight || (inflight = Promise.resolve().then(() => reader.read()).catch(() => ABSENT).finally(() => { inflight = null; }));
  const close = (ch) => { try { if (typeof ch.close === 'function') ch.close(); else if (ch.conn && ch.conn.close) ch.conn.close(); } catch { /* already closed */ } };

  /**
   * Serve one subscriber on an authenticated session. `firstMsg` is the first message the dispatcher already read (to pick the
   * conversation), or null to read it here. Resolves {reason} when the subscription is over; never rejects.
   */
  async function serve(ch, peer, firstMsg) {
    const peerId = peer && peer.id;
    // A hub that stops reading must not pin a slot: every send is raced against a timeout.
    const send = (m) => new Promise((resolve, reject) => {
      const t = setT(() => reject(new Error('send_timeout')), sendMs);
      Promise.resolve().then(() => ch.send(m)).then((v) => { clearT(t); resolve(v); }, (e) => { clearT(t); reject(e); });
    });
    let msg;
    try { msg = firstMsg || await ch.recv(10000); } catch { close(ch); return { reason: 'closed' }; }
    const refuse = async (code) => { try { await send({ t: 'stats-r', ok: false, code }); } catch { /* peer gone */ } close(ch); return { reason: code }; };
    if (!msg || msg.t !== 'stats-sub' || !Object.hasOwn(INTERVAL, msg.mode)) return refuse('bad_request');
    if (!enabled()) return refuse('disabled');
    if (!isPaired(peerId)) return refuse('not_connected');
    if (subs.size >= MAX_SUBSCRIBERS) return refuse('busy');

    const sub = { mode: msg.mode, timer: null, lastSent: 0, lastTick: now(), seq: 0, pcm: null, ended: false, busy: false };
    let finish; const done = new Promise((r) => { finish = r; });
    sub.peerId = peerId;
    for (const old of [...subs]) if (old.peerId === peerId && old.end) old.end('replaced', false); // one subscription per peer
    subs.add(sub);

    const end = async (reason, notify) => {
      if (sub.ended) return;
      sub.ended = true; subs.delete(sub);
      if (sub.timer) { clearT(sub.timer); sub.timer = null; }
      if (notify) { try { await Promise.race([send({ t: 'stats-end', reason }), new Promise((r) => setT(r, 500))]); } catch { /* peer gone */ } }
      close(ch); finish({ reason });
    };
    sub.end = end;

    const schedule = () => {
      if (sub.ended) return;
      if (sub.timer) clearT(sub.timer);
      sub.timer = setT(tick, Math.max(0, sub.lastSent + INTERVAL[sub.mode] - now())); // never closer to the last snapshot than the interval
    };

    async function tick() {
      sub.timer = null;
      if (sub.ended || sub.busy) return;
      sub.busy = true;
      try {
        const t0 = now();
        // a long gap between ticks means the PC slept (or froze): stop, the hub subscribes again after wake
        if (t0 - sub.lastTick > Math.max(3 * INTERVAL[sub.mode], 15000)) return await end('sleep', true);
        sub.lastTick = t0;
        if (!enabled()) return await end('disabled', true);
        if (!isPaired(peerId)) return await end('unpaired', true);
        const r = await readOnce();
        if (sub.ended) return;
        if (r.present !== sub.pcm) {
          const initial = sub.pcm === null; sub.pcm = r.present;
          if (!initial) await send({ t: 'stats-evt', ev: r.present ? 'pcm_present' : 'pcm_absent' });
        }
        if (r.present) {
          const names = showGameName() === true;
          let gameName = null;
          if (names && r.detect && r.detect.detected === true) { try { gameName = await getGameName(); } catch { gameName = null; } }
          await send(buildSnapshot(r, { seq: ++sub.seq, ts: now(), showGameName: names, gameName }));
        } // PC Manager absent: nothing is sent, we look again after one interval (a small file check)
        sub.lastSent = now();
        sub.lastTick = sub.lastSent;
      } catch { return await end('closed', false); } finally { sub.busy = false; }
      schedule();
    }

    // answer the subscribe; the first snapshot goes out at once
    try { await send({ t: 'stats-r', ok: true, interval_ms: INTERVAL[sub.mode], pcm: typeof reader.installed === 'function' ? reader.installed() : true }); } catch { await end('closed', false); return done; }
    sub.timer = setT(tick, 0);

    // control messages from the hub
    (async () => {
      while (!sub.ended) {
        let m; try { m = await ch.recv(recvMs); } catch { return end('closed', false); }
        if (m && m.t === 'stats-unsub') return end('unsub', true);
        if (m && m.t === 'stats-mode' && Object.hasOwn(INTERVAL, m.mode)) { sub.mode = m.mode; if (!sub.busy) schedule(); }
        // anything else is ignored; the hub cannot make this device send faster than 1 per 5 s
      }
    })();

    return done;
  }

  const stopAll = (reason = 'shutdown', notify = true) => Promise.all([...subs].map((s) => s.end(reason, notify)));
  const onSuspend = () => { stopAll('sleep', true); };
  if (o.power && typeof o.power.on === 'function') o.power.on('suspend', onSuspend); // after wake the hub subscribes again; nothing restarts by itself

  return {
    serve, stopAll, INTERVAL,
    get subscribers() { return subs.size; },
    dispose() { if (o.power && o.power.off) o.power.off('suspend', onSuspend); return stopAll('shutdown', false); },
  };
}

module.exports = { createStatsFeed, policyFromProfile, buildSnapshot, createPcmReader, INTERVAL, MAX_SUBSCRIBERS, SPEC };
