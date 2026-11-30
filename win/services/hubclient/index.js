// Built by Hari - MIT License
'use strict';
// The client a PC uses when its setup profile says "connected to hub" (role 'connected').
// Nothing here starts on its own: no timers, no polling, no model warm-up. Every network call is the
// result of a method the app calls because a person did something (open Settings, press send).
const { HubClient } = require('./client');
const { discoverHub } = require('./discover');
const { HubRecordStore, DEFAULT_PORT } = require('./record');
const { fileSecrets } = require('./secrets');
const { createRouter } = require('./router');
const { featureAvailability } = require('./availability');
const { HubError } = require('./errors');
const tsDefault = require('../sync/tailscale');
const whoisDefault = require('./whois');

// opts: dataDir, profile (object or function, setup profile v2), tailscale ({exec,candidates}, tests), whois (fn),
// fetch, secrets, localBrain, claudeBrain (see claude-fallback.js), gameMode, deviceName, timeouts, retry, sleep, random.
function createHubClient(opts) {
  const { dataDir, fetch: f = globalThis.fetch, localBrain = null, claudeBrain = null, gameMode = () => false, deviceName = 'PC', timeouts, retry, sleep, random } = opts;
  const getProfile = typeof opts.profile === 'function' ? opts.profile : () => opts.profile || {};
  const secrets = opts.secrets || fileSecrets(dataDir);
  const store = new HubRecordStore(dataDir, secrets);
  const getStatus = opts.getStatus || (() => tsDefault.getStatus(opts.tailscale || {}));
  const whois = opts.whois || ((ip) => whoisDefault.whois(ip, opts.tailscale || {}));
  const mk = (baseUrl, token) => new HubClient({ baseUrl, token, fetch: f, timeouts, retry, sleep, random });

  const discover = () => discoverHub({ record: store.load(), profile: getProfile(), getStatus, whois });

  // Find the hub, then ask what it offers. Returns {ok, client, caps, discovery} or {ok:false, reason}.
  async function open({ signal } = {}) {
    const d = await discover();
    if (!d.ok) return { ok: false, reason: d.reason, discovery: d };
    const token = store.token();
    if (!token) return { ok: false, reason: 'not_paired', discovery: d };
    const client = mk(d.baseUrl, token);
    let caps;
    try { caps = await client.caps({ signal }); } catch (e) {
      if (!(e instanceof HubError)) throw e;
      return { ok: false, reason: e.code, discovery: d };
    }
    if (!caps.brain || !caps.brain.serving) return { ok: false, reason: caps.reason || (caps.game_mode ? 'game_mode' : 'no_model'), caps, discovery: d };
    if (caps.brain.busy) return { ok: false, reason: 'busy', caps, discovery: d };
    return { ok: true, client, caps, discovery: d };
  }

  // One-off health check for the UI (Settings page): never throws, returns {state, reason?, caps?, via?}.
  async function probe({ signal } = {}) {
    const r = await open({ signal });
    if (r.ok) return { state: 'online', via: r.discovery.via, caps: r.caps };
    const map = { hub_offline: 'offline', unreachable: 'offline', timeout: 'offline', server_error: 'offline', app_closed: 'offline',
      busy: 'busy', rate_limited: 'busy', game_mode: 'not_serving', no_model: 'not_serving', not_paired: 'unpaired',
      no_tailscale: 'no_tailscale', identity_mismatch: 'unverified', identity_unverified: 'unverified' };
    return { state: map[r.reason] || 'offline', reason: r.reason, ...(r.caps ? { caps: r.caps } : {}) };
  }

  // Pair with the hub by commit-then-reveal. `hub` = {tailscaleName?, lanAddress?, port?, name?, scheme?}.
  // onCode(digits): show this PC's 6 digits (the person at the hub types them there).
  // promptCode() -> Promise<string>: the digits the HUB shows, typed by the person here. A wrong or empty answer pairs nothing.
  // The identity of the hub (stable id, login) is recorded at this moment through whois when Tailscale is used.
  async function pair({ hub: h = {}, onCode, promptCode, signal } = {}) {
    if (typeof promptCode !== 'function') throw new Error('promptCode required');
    const rec = { ...h, port: h.port || DEFAULT_PORT };
    store.clear();
    store.save(rec); // discovery reads the record; replaced below once we hold a token
    const d = await discover();
    if (!d.ok) { store.clear(); throw new HubError(d.reason); }
    if (d.via === 'tailscale') {
      try { const w = await whois(d.ip); rec.stableId = w.stableId; rec.loginName = w.login; } catch { store.clear(); throw new HubError('identity_unverified'); }
    }
    try {
      const session = await mk(d.baseUrl, null).pairBegin({ signal });
      if (typeof onCode === 'function') onCode(session.digits);
      const typed = String(await promptCode() || '');
      const { token, id } = await session.finish(typed, deviceName);
      store.save({ ...rec, deviceId: id }, token);
    } catch (e) { store.clear(); throw e; }
    return { paired: true, via: d.via };
  }

  const router = createRouter({ profile: getProfile, hub: { open }, localBrain, fallbacks: claudeBrain ? { 'claude-cli': claudeBrain } : {}, gameMode });

  return {
    open, probe, pair, discover,
    unpair: () => store.clear(),
    isPaired: () => !!store.load() && !!store.token(),
    ask: router.ask,
    localState: router.localState,
    availability: ({ hubState, cache, pcManager } = {}) => featureAvailability({
      profile: getProfile(), hub: hubState || { state: store.load() ? 'offline' : 'unpaired' }, gameMode: gameMode(), cache, pcManager, localBrain: !!localBrain, claudeBrain: !!claudeBrain }),
  };
}

module.exports = { createHubClient, HubClient, HubError, discoverHub, featureAvailability, HubRecordStore, DEFAULT_PORT };
