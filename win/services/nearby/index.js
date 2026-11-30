// Built by Hari - MIT License
'use strict';
/**
 * HariAI host adapter for the vendored Nearby share kit (./kit, see VENDORED.json).
 *
 * What this file adds on top of the kit:
 *  - The kit only runs while HariAI is open AND the user turned Nearby on (persisted in nearby.json). Nothing listens otherwise.
 *  - Bind addresses are chosen here: private LAN + Tailscale only, never 0.0.0.0, never an interface whose Windows network
 *    profile is Public. If the profile cannot be read on Windows we fail closed (Tailscale only).
 *  - Files land in Downloads\Nearby and EVERY incoming offer is asked about ("ask each time"). No notification on arrival.
 *  - The agent's send_file goes through send(), which shows a confirm card first (nothing leaves without a yes).
 *  - Pending questions (incoming offer, send confirm, PIN) are promises; the window answers with answer(id, value).
 *
 * Window API: state(), setEnabled(on), refresh(), addAddress(text), sendFromUi(paths, peerId, {pin}), cancel(transferId),
 * answer(askId, value), on('event', fn). Agent API (engine `nearby` option): listPeers(), send(files, peer).
 */
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const kit = require('./kit/src');
const iface = require('./kit/src/interfaces');

const DEFAULT_ASK_MS = 60000;

const defaultExec = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => (e ? reject(e) : resolve(out)));
});

/** Names of interfaces whose Windows network profile is Public. Throws when it cannot be read (the caller fails closed). */
async function publicProfileNames({ exec = defaultExec, platform = process.platform } = {}) {
  if (platform !== 'win32') return new Set();
  const out = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-NetConnectionProfile | Select-Object InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress']);
  let j = JSON.parse(String(out || '').trim() || '[]');
  if (!Array.isArray(j)) j = [j];
  return new Set(j.filter((p) => p.NetworkCategory === 0 || p.NetworkCategory === 'Public').map((p) => p.InterfaceAlias));
}

/**
 * Decide where the listener may bind. Returns { addresses, targets, skipped:[{name,address,reason}], profileKnown }.
 * Never returns a wildcard, a global address, or (on Windows) a private address on a Public-profile interface.
 */
async function planBind({ interfaces = os.networkInterfaces(), exec, platform = process.platform, includeLoopback = false } = {}) {
  let publicNames = new Set(); let profileKnown = true;
  try { publicNames = await publicProfileNames({ exec, platform }); } catch { profileKnown = false; }
  const all = iface.listBindTargets({ interfaces, publicNames: new Set(), includeLoopback });
  const skipped = []; const targets = [];
  for (const t of all) {
    if (t.kind === 'private' && publicNames.has(t.name)) skipped.push({ name: t.name, address: t.address, reason: 'public_profile' });
    else if (t.kind === 'private' && !profileKnown && platform === 'win32') skipped.push({ name: t.name, address: t.address, reason: 'profile_unknown' });
    else targets.push(t);
  }
  const addresses = targets.map((t) => t.address).filter((a) => a !== '0.0.0.0' && a !== '::');
  return { addresses, targets, skipped, profileKnown };
}

const fileSettings = (dir) => {
  const f = path.join(dir, 'nearby.json');
  return {
    read() { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return { enabled: j.enabled === true }; } catch { return { enabled: false }; } },
    write(v) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ enabled: v.enabled === true })); },
  };
};

const kindOf = (p) => (p.source === 'tailscale' ? 'tailscale' : p.deviceType === 'mobile' ? 'phone' : p.deviceType || 'desktop');
const brief = (p) => ({ id: p.id, name: String(p.alias || p.name || 'Device'), kind: kindOf(p), via: p.transports && p.transports.includes('localsend') ? 'localsend' : 'taildrop' });

/**
 * @param {object} o
 * @param {string} o.userDataDir   where the identity certificate and nearby.json live
 * @param {string} [o.deviceName]  shown to other devices (default 'HariAI'; never the user's name)
 * @param {string|(()=>string)} [o.downloadsDir] default <home>\Downloads\Nearby
 * @param {number} [o.askTimeoutMs]
 * @param {object} [o.kitOptions]  passed to the kit (tests: multicast:false, tailscale:false, port:0, pin)
 * @param {Function} [o.createKit] test seam
 */
function createNearbyService(o = {}) {
  const {
    userDataDir, deviceName = 'HariAI', downloadsDir = kit.defaultDownloads, askTimeoutMs = DEFAULT_ASK_MS,
    interfaces, psExec, platform = process.platform, includeLoopback = false, kitOptions = {}, createKit = kit.createNearby,
  } = o;
  if (!userDataDir) throw new Error('userDataDir is required');
  const settings = o.settings || fileSettings(userDataDir);
  const ev = new EventEmitter();
  const emit = (e) => ev.emit('event', e);
  const asks = new Map(); // id -> { kind, resolve, timer, data }
  const transfers = new Map(); // id -> AbortController (outgoing)
  const received = []; // newest first, in memory only
  let seq = 0; let nearby = null; let bind = null; let enabled = settings.read().enabled; let lastError = '';

  function ask(kind, data, fallback) {
    const id = `${kind[0]}${++seq}`;
    return new Promise((resolve) => {
      const done = (v) => { const a = asks.get(id); if (!a) return; clearTimeout(a.timer); asks.delete(id); emit({ type: 'ask-done', id }); resolve(v); };
      const timer = setTimeout(() => done(fallback), askTimeoutMs);
      if (timer.unref) timer.unref();
      asks.set(id, { kind, data, done, fallback, timer });
      emit({ type: 'ask', ask: { id, kind, ...data } });
    });
  }
  /** The window's answer. incoming: true | false | [fileIds]; send: boolean; pin: string | null. Unknown id: ignored. */
  function answer(id, value) {
    const a = asks.get(String(id));
    if (!a) return false;
    let v = value;
    if (a.kind === 'send') v = value === true;
    else if (a.kind === 'pin') v = typeof value === 'string' && /^\d{4,12}$/.test(value.trim()) ? value.trim() : null;
    else if (a.kind === 'incoming') v = value === true ? true : Array.isArray(value) ? value.map(String) : false;
    a.done(v);
    return true;
  }
  const cancelAsks = () => { for (const a of [...asks.values()]) a.done(a.fallback); };

  const fileBrief = (f) => ({ name: path.basename(typeof f === 'string' ? f : f.name || f.path || 'file'), size: typeof f === 'object' && Number.isFinite(f.size) ? f.size : undefined });

  async function onIncoming(offer) {
    const from = offer.from || {};
    return ask('incoming', {
      from: { name: String(from.alias || 'Unknown device').slice(0, 64), kind: from.deviceType || 'desktop', address: from.address || null, trusted: from.trusted === true,
        idShort: from.fingerprint ? String(from.fingerprint).slice(0, 8) : null, via: from.via || 'localsend' },
      files: offer.files.map((f) => ({ id: f.id, name: f.name, size: f.size })), total: offer.totalSize, sessionId: offer.sessionId,
      saveTo: nearbyDir(),
    }, false);
  }

  const nearbyDir = () => path.resolve(typeof downloadsDir === 'function' ? downloadsDir() : downloadsDir);

  async function start() {
    if (nearby) return state();
    bind = await planBind({ interfaces, exec: psExec, platform, includeLoopback });
    if (!bind.addresses.length) { lastError = 'no_private_network'; emit({ type: 'state', state: state() }); throw Object.assign(new Error('No private network to share on. Join a home or work network, or turn on Tailscale.'), { code: 'no_private_network' }); }
    const n = createKit({
      name: deviceName, downloadsDir: nearbyDir, identityDir: path.join(userDataDir, 'nearby'), bindAddresses: bind.addresses,
      multicast: true, tailscale: true, ...kitOptions, onIncoming,
    });
    n.on('peers', () => emit({ type: 'peers', peers: listPeersBrief() }));
    n.on('progress', (p) => emit({ type: 'progress', progress: { direction: p.direction, sessionId: p.sessionId, name: p.fileName, bytes: p.bytes, total: p.total, peer: p.peer, done: p.done === true } }));
    n.on('received', (r) => {
      const item = { from: String(r.from || ''), files: r.files.map((f) => path.basename(f)), paths: r.files, time: new Date().toISOString() };
      received.unshift(item); received.length = Math.min(received.length, 20);
      emit({ type: 'received', item }); // no OS notification: the panel updates quietly
    });
    n.on('warning', () => {});
    // The sender gave up (cancelled, timed out, closed) while the owner was still deciding: close that question.
    n.on('event', (e) => {
      if (!e || !['offer-abandoned', 'cancelled', 'session-timeout'].includes(e.type)) return;
      for (const a of [...asks.values()]) if (a.kind === 'incoming' && a.data.sessionId === e.sessionId) a.done(a.fallback);
    });
    try { await n.start(); } catch (e) { lastError = e.code || e.message; try { n.stop(); } catch { /* not started */ } throw e; }
    nearby = n; lastError = '';
    emit({ type: 'state', state: state() });
    return state();
  }

  function stop() {
    cancelAsks();
    for (const c of transfers.values()) c.abort();
    transfers.clear();
    if (nearby) { try { nearby.stop(); } catch { /* already down */ } nearby = null; }
    bind = null;
    emit({ type: 'state', state: state() });
  }

  async function setEnabled(on) {
    enabled = !!on;
    settings.write({ enabled });
    if (enabled) { try { await start(); } catch (e) { return { ...state(), error: e.code || String(e.message) }; } } else stop();
    return state();
  }
  /** Call once when the window is ready: starts only if the user turned Nearby on earlier. */
  async function autoStart() { if (enabled && !nearby) { try { await start(); } catch { /* shown in state().error */ } } return state(); }
  /** Call on quit: closes the listener and every open question. */
  function shutdown() { stop(); ev.removeAllListeners(); }

  const listPeersBrief = () => (nearby ? nearby.listPeers().map(brief) : []);

  function state() {
    const st = nearby ? nearby.status() : null;
    return {
      enabled, running: !!nearby, port: st ? st.port : null, pin: nearby ? nearby.pin : null,
      addresses: bind ? bind.targets.map((t) => ({ name: t.name, address: t.address, kind: t.kind })) : [],
      skipped: bind ? bind.skipped : [], saveTo: nearbyDir(), error: lastError, peers: listPeersBrief(), received: received.slice(),
      asks: [...asks.entries()].map(([id, a]) => ({ id, kind: a.kind, ...a.data })),
    };
  }

  async function refresh() { if (!nearby) return []; await nearby.refreshPeers({ scan: false }); return listPeersBrief(); }
  async function addAddress(text) {
    if (!nearby) throw Object.assign(new Error('Turn on Nearby first.'), { code: 'not_enabled' });
    return brief(await nearby.addPeerByAddress(text));
  }

  function peerFor(peerOrId) {
    const id = typeof peerOrId === 'string' ? peerOrId : peerOrId && peerOrId.id;
    const p = nearby && nearby.listPeers().find((x) => x.id === id);
    if (!p) throw Object.assign(new Error('That device is not nearby right now.'), { code: 'unknown_peer' });
    return p;
  }

  async function doSend(files, peer, { pin } = {}) {
    const id = `t${++seq}`;
    const ac = new AbortController();
    transfers.set(id, ac);
    emit({ type: 'send-start', id, peer: brief(peer), files: files.map(fileBrief) });
    try {
      let thePin = pin;
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await nearby.send(files.map((f) => (typeof f === 'string' ? f : f.path)), peer.id, { pin: thePin, signal: ac.signal });
          emit({ type: 'send-done', id, peer: brief(peer), sent: r.sent.length });
          return r;
        } catch (e) {
          // The other device asked for its PIN: ask the owner once, then retry.
          if (e.code === 'pin_required_or_invalid' && attempt < 2 && !ac.signal.aborted) {
            const p = await ask('pin', { peer: brief(peer), retry: attempt > 0 }, null);
            if (!p) throw Object.assign(new Error('pin_cancelled'), { code: 'pin_cancelled' });
            thePin = p; continue;
          }
          throw e;
        }
      }
    } catch (e) {
      emit({ type: 'send-failed', id, peer: brief(peer), code: ac.signal.aborted ? 'cancelled' : (e.code || 'failed') });
      if (ac.signal.aborted && e.code !== 'cancelled') throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      throw e;
    } finally { transfers.delete(id); }
  }

  /** Window: the user picked files and a device and pressed Send. That click is the confirmation. */
  async function sendFromUi(paths, peerId, opts) {
    if (!nearby) throw Object.assign(new Error('Turn on Nearby first.'), { code: 'not_enabled' });
    return doSend(paths, peerFor(peerId), opts);
  }
  /** Stop a send in progress (the receiver removes the partial file). */
  function cancel(id) { const c = transfers.get(String(id)); if (c) c.abort(); return !!c; }

  // ---- what the agent's tools see (engine `nearby` option) ----
  const agent = {
    installed: true,
    async listPeers() {
      if (!nearby) throw Object.assign(new Error('Nearby share is turned off. Turn it on in Nearby first.'), { code: 'not_enabled' });
      return listPeersBrief().map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
    },
    /** Always asks first, naming the files and the device. No yes (or no answer in time) means nothing is sent. */
    async send(files, peer) {
      if (!nearby) throw Object.assign(new Error('Nearby share is turned off.'), { code: 'not_enabled' });
      const p = peerFor(peer);
      const yes = await ask('send', { peer: brief(p), files: files.map(fileBrief), viaAgent: true }, false);
      if (!yes) throw Object.assign(new Error('You said no, so nothing was sent.'), { code: 'declined' });
      const r = await doSend(files, p);
      return { sent: r.sent.length };
    },
  };

  // For the host engine, which shows its OWN confirm card (names, sizes, device) before calling send: no second question here.
  const confirmedAgent = {
    installed: true, listPeers: agent.listPeers,
    async send(files, peer) {
      if (!nearby) throw Object.assign(new Error('Nearby share is turned off.'), { code: 'not_enabled' });
      const r = await doSend(files.map((f) => (typeof f === 'string' ? f : f.path)), peerFor(peer));
      return { sent: r.sent.length };
    },
  };

  return { ...agent, confirmedAgent, state, setEnabled, autoStart, shutdown, refresh, addAddress, sendFromUi, cancel, answer, on: (f) => { ev.on('event', f); return () => ev.off('event', f); },
    get enabled() { return enabled; }, get running() { return !!nearby; }, _kit: () => nearby };
}

module.exports = { createNearbyService, planBind, publicProfileNames, kit };
