// Built by Hari - MIT License
'use strict';
// HariAI device sync: opt-in (off by default), LAN/Tailscale only, end-to-end encrypted, no cloud.
// Syncs memory.md, the notes folder and an allowlist of settings. Never logs, actions.log,
// tokens or models (there is simply no code path that reads them).
const net = require('node:net');
const fs = require('node:fs');
const C = require('./crypto');
const { Store } = require('./store');
const { mergeMemory } = require('./memory-merge');
const notesSync = require('./notes-sync');
const { DEFAULT_ALLOWLIST, filterOut, mergeSettings } = require('./settings-sync');
const { readMemoryFile } = require('../local-api/memory');
const { safeRelPath, resolveNote } = require('../local-api/notes');
const discovery = require('./discovery');
const ts = require('./tailscale');

const DEFAULT_PORT = 47821;
const MAX_MEMORY = 1024 * 1024;
const MAX_WANTS = 5000;
const b64 = (b) => b.toString('base64');
const unb64 = (s, len) => {
  const b = Buffer.from(String(s), 'base64');
  if (len && b.length !== len) throw new Error('bad field length');
  return b;
};
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const cleanName = (s) => String(s || 'device').replace(/[^\w .-]/g, '').slice(0, 40) || 'device';

const isPrivateLan = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
function privateLanIps() {
  const out = [];
  for (const list of Object.values(require('node:os').networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal && isPrivateLan(i.address)) out.push(i.address);
  return out;
}

function createSyncService(opts) {
  // transport: 'tailscale' (default; listener bound ONLY to this device's Tailscale IP),
  // 'lan' (opt-in fallback for friends without Tailscale; binds this PC's private LAN address only, never 0.0.0.0),
  // or an explicit `host` (tests / manual). LAN discovery beacons are off unless lanDiscovery is true.
  const { dataDir, deviceName, memoryPath, notesDir, host: explicitHost, transport = 'tailscale', lanIps = privateLanIps,
    lanDiscovery = false, tailscale = {}, createServer = (h) => net.createServer(h), enabled = false,
    port = explicitHost || transport === 'lan' ? 0 : DEFAULT_PORT,
    settings = { allowlist: DEFAULT_ALLOWLIST, get: () => ({}), apply: () => {} } } = opts;
  const allowlist = settings.allowlist || DEFAULT_ALLOWLIST;
  const store = new Store(dataDir, deviceName);
  let isEnabled = enabled;
  let boundTailscale = false;
  let server = null;
  let pairing = null; // {onCode, approve, timeoutMs}
  let active = 0;

  const requireEnabled = () => { if (!isEnabled) throw new Error('sync_disabled'); };

  // ---------- local state helpers ----------
  const readMemory = () => readMemoryFile(memoryPath);
  function writeMemory(text) {
    const cur = readMemory();
    if (text === cur) return false;
    if (cur) fs.copyFileSync(memoryPath, memoryPath + '.bak');
    fs.writeFileSync(memoryPath, text, 'utf8');
    return true;
  }
  const localSettings = () => filterOut(settings.get(), allowlist);
  function applySettingsFrom(remote) {
    const patch = mergeSettings(settings.get(), remote, allowlist);
    if (Object.keys(patch).length) settings.apply(patch);
    return Object.keys(patch).length;
  }
  // Snapshot the requested files before anything is applied, so a conflict never makes us
  // send back content we just received.
  function snapshotFiles(paths) {
    const out = [];
    for (const p of (paths || []).slice(0, MAX_WANTS)) {
      if (!safeRelPath(p)) continue;
      const abs = resolveNote(notesDir, p);
      if (!abs) continue;
      out.push({ t: 'file', path: p, m: Math.floor(fs.statSync(abs).mtimeMs), data: b64(fs.readFileSync(abs)) });
    }
    return out;
  }
  async function sendSnapshot(ch, files) {
    for (const f of files) await ch.send(f);
    await ch.send({ t: 'end' });
  }
  async function receiveFiles(ch, remote, local, base, peerName, summary) {
    for (;;) {
      const m = await ch.recv(30000);
      if (m.t === 'end') return;
      if (m.t !== 'file' || !remote[m.path]) throw new Error('unexpected message');
      const res = notesSync.applyFile(notesDir, m.path, Buffer.from(m.data, 'base64'), remote[m.path], local, base,
        { local: store.self.name, remote: peerName });
      if (res === 'updated') summary.notesUpdated++;
      else if (res === 'conflict') summary.conflicts++;
    }
  }
  function finishBase(peerId) {
    const base = {};
    for (const [p, v] of Object.entries(notesSync.buildManifest(notesDir))) base[p] = v.h;
    store.setBase(peerId, base);
    store.touchPeer(peerId, { lastSync: new Date().toISOString() });
  }

  // ---------- sync protocol (runs inside an authenticated SecureChannel) ----------
  async function runInitiator(ch, peer) {
    const summary = { memoryChanged: false, notesUpdated: 0, conflicts: 0, settingsApplied: 0 };
    const localMem = readMemory();
    const local = notesSync.buildManifest(notesDir);
    await ch.send({ t: 'offer', memory: localMem, manifest: local, settings: localSettings() });
    const r = await ch.recv(30000);
    if (r.t !== 'reply' || typeof r.memory !== 'string' || r.memory.length > MAX_MEMORY) throw new Error('bad reply');
    summary.memoryChanged = writeMemory(mergeMemory(localMem, r.memory));
    summary.settingsApplied = applySettingsFrom(r.settings);
    const remote = notesSync.cleanManifest(r.manifest);
    const base = store.getBase(peer.id);
    const myWant = notesSync.planWants(local, remote, base);
    await ch.send({ t: 'want', paths: myWant });
    await sendSnapshot(ch, snapshotFiles(r.want));
    await receiveFiles(ch, remote, local, base, peer.name, summary);
    finishBase(peer.id);
    return summary;
  }

  async function runResponder(ch, peer) {
    const summary = { memoryChanged: false, notesUpdated: 0, conflicts: 0, settingsApplied: 0 };
    const o = await ch.recv(30000);
    if (o.t !== 'offer' || typeof o.memory !== 'string' || o.memory.length > MAX_MEMORY) throw new Error('bad offer');
    const merged = mergeMemory(readMemory(), o.memory);
    summary.memoryChanged = writeMemory(merged);
    const mySettings = localSettings();
    summary.settingsApplied = applySettingsFrom(o.settings);
    const remote = notesSync.cleanManifest(o.manifest);
    const local = notesSync.buildManifest(notesDir);
    const base = store.getBase(peer.id);
    await ch.send({ t: 'reply', memory: merged, manifest: local, settings: mySettings, want: notesSync.planWants(local, remote, base) });
    const w = await ch.recv(30000);
    if (w.t !== 'want' || !Array.isArray(w.paths)) throw new Error('bad want');
    const outgoing = snapshotFiles(w.paths);
    await receiveFiles(ch, remote, local, base, peer.name, summary);
    await sendSnapshot(ch, outgoing);
    finishBase(peer.id);
    return summary;
  }

  // ---------- authenticated session handshake (paired devices) ----------
  const transcript = (idI, ephI, nI, ephR, nR) => Buffer.concat([Buffer.from(idI, 'hex'), ephI, nI, ephR, nR]);

  async function connect(h, p) {
    const sock = net.connect({ host: h, port: p });
    sock.setNoDelay(true);
    await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', rej); sock.setTimeout(10000, () => rej(new Error('connect timeout'))); });
    sock.setTimeout(0);
    return new C.Conn(sock);
  }

  async function syncWith(peerId, addr = {}) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer) throw new Error('unknown_peer');
    const h = addr.host || peer.host; const p = addr.port || peer.port;
    if (!h || !p) throw new Error('no_address');
    const conn = await connect(h, p);
    try {
      const pairKey = unb64(peer.pairKey, 32);
      const eph = C.newEphemeral(); const nI = require('node:crypto').randomBytes(16);
      await conn.sendJSON({ t: 'hello', id: store.self.id, eph: b64(eph.pub), n: b64(nI) });
      const r = await conn.recvJSON(10000);
      if (r.t !== 'hello-r') throw new Error('bad hello');
      const ephR = unb64(r.eph, 32); const nR = unb64(r.n, 16);
      const T = transcript(store.self.id, eph.pub, nI, ephR, nR);
      if (!C.safeEqual(unb64(r.mac, 32), C.hmac(pairKey, 'R', T))) throw new Error('peer authentication failed');
      await conn.sendJSON({ t: 'auth', mac: b64(C.hmac(pairKey, 'I', T)) });
      const keys = C.sessionKeys(C.dh(eph.privateKey, ephR), pairKey, Buffer.concat([Buffer.from('sync'), T]));
      const ch = new C.SecureChannel(conn, keys.i2r, keys.r2i);
      const summary = await runInitiator(ch, peer);
      store.touchPeer(peerId, { host: h, port: p });
      return summary;
    } finally { conn.close(); }
  }

  async function handleSync(conn, hello) {
    if (!isId(hello.id)) throw new Error('bad id');
    const peer = store.getPeer(hello.id);
    if (!peer) throw new Error('unknown peer');
    const pairKey = unb64(peer.pairKey, 32);
    const ephI = unb64(hello.eph, 32); const nI = unb64(hello.n, 16);
    const eph = C.newEphemeral(); const nR = require('node:crypto').randomBytes(16);
    const T = transcript(hello.id, ephI, nI, eph.pub, nR);
    await conn.sendJSON({ t: 'hello-r', eph: b64(eph.pub), n: b64(nR), mac: b64(C.hmac(pairKey, 'R', T)) });
    const a = await conn.recvJSON(10000);
    if (a.t !== 'auth' || !C.safeEqual(unb64(a.mac, 32), C.hmac(pairKey, 'I', T))) throw new Error('peer authentication failed');
    const keys = C.sessionKeys(C.dh(eph.privateKey, ephI), pairKey, Buffer.concat([Buffer.from('sync'), T]));
    await runResponder(new C.SecureChannel(conn, keys.r2i, keys.i2r), peer);
  }

  // ---------- pairing (6-digit code, transcript-bound, commit-then-reveal) ----------
  // The code is a short authentication string derived from the whole key exchange. A
  // man-in-the-middle ends up with different keys on each side, so the codes differ; the
  // commitment stops it from grinding keys to force a match (1 in a million per attempt,
  // and each pairing window allows exactly one attempt).
  // BOTH devices show the 6 digits and BOTH users confirm them: the responder's `approve({peerName})` must return the digits the
  // person read off the other device (never just true), and the initiator's `promptCode()` returns what they read off this one.
  // Approving by device name alone can never pair.
  function openPairing({ onCode, approve, timeoutMs = 120000 }) {
    requireEnabled();
    if (typeof onCode !== 'function' || typeof approve !== 'function') throw new Error('onCode and approve are required');
    pairing = { onCode, approve, timeoutMs };
    const t = setTimeout(() => { if (pairing && pairing.t === t) pairing = null; }, timeoutMs);
    t.unref(); pairing.t = t;
  }
  const closePairing = () => { if (pairing) clearTimeout(pairing.t); pairing = null; };

  async function handlePair(conn, first) {
    const pw = pairing; closePairing(); // one attempt per window
    if (!pw) throw new Error('pairing not open');
    const crypto = require('node:crypto');
    const commit = unb64(first.c, 32);
    const eph = C.newEphemeral(); const nR = crypto.randomBytes(16);
    await conn.sendJSON({ t: 'pair-r', eph: b64(eph.pub), n: b64(nR) });
    const m = await conn.recvJSON(10000);
    const ephI = unb64(m.eph, 32); const nI = unb64(m.n, 16);
    if (m.t !== 'pair-i' || !C.safeEqual(C.sha256(ephI, nI), commit)) throw new Error('commitment mismatch');
    const T = Buffer.concat([ephI, nI, eph.pub, nR]);
    const secret = C.dh(eph.privateKey, ephI);
    const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair'), T]));
    const ch = new C.SecureChannel(conn, keys.r2i, keys.i2r);
    const sas = C.sasFromTranscript(T);
    pw.onCode(sas);
    const msg = await ch.recv(pw.timeoutMs);
    if (msg.t !== 'pair-ok' || !isId(msg.id) || msg.id === store.self.id) throw new Error('bad pair-ok');
    const name = cleanName(msg.name);
    const typedBack = await pw.approve({ peerName: name });
    if (typeof typedBack !== 'string' || !typedBack) throw new Error('pairing declined');
    if (!C.safeEqual(Buffer.from(typedBack.replace(/\s+/g, '')), Buffer.from(sas))) throw new Error('code mismatch: pairing aborted (possible interception)');
    const pairKey = C.hkdf(secret, T, 'hariai-pairkey');
    store.addPeer({ id: msg.id, name, pairKey: b64(pairKey), pairedAt: new Date().toISOString() });
    await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name });
  }

  async function pairWith({ host: h, port: p, promptCode, onCode, timeoutMs = 120000 }) {
    requireEnabled();
    const crypto = require('node:crypto');
    const conn = await connect(h, p);
    try {
      const eph = C.newEphemeral(); const nI = crypto.randomBytes(16);
      await conn.sendJSON({ t: 'pair-commit', c: b64(C.sha256(eph.pub, nI)) });
      const r = await conn.recvJSON(10000);
      if (r.t !== 'pair-r') throw new Error('bad pair reply');
      const ephR = unb64(r.eph, 32); const nR = unb64(r.n, 16);
      await conn.sendJSON({ t: 'pair-i', eph: b64(eph.pub), n: b64(nI) });
      const T = Buffer.concat([eph.pub, nI, ephR, nR]);
      const secret = C.dh(eph.privateKey, ephR);
      const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair'), T]));
      const ch = new C.SecureChannel(conn, keys.i2r, keys.r2i);
      const sas = C.sasFromTranscript(T);
      if (typeof onCode === 'function') onCode(sas); // show this device's digits too, so the other person can confirm them
      const typed = String(await promptCode());
      if (!C.safeEqual(Buffer.from(typed), Buffer.from(sas))) throw new Error('code mismatch: pairing aborted (possible interception)');
      await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name });
      const done = await ch.recv(timeoutMs);
      if (done.t !== 'pair-ok' || !isId(done.id)) throw new Error('bad pair-ok');
      const pairKey = C.hkdf(secret, T, 'hariai-pairkey');
      store.addPeer({ id: done.id, name: cleanName(done.name), pairKey: b64(pairKey), host: h, port: p, pairedAt: new Date().toISOString() });
      return { id: done.id, name: cleanName(done.name) };
    } finally { conn.close(); }
  }

  // ---------- listener ----------
  async function onConnection(sock) {
    if (active >= 8) return sock.destroy();
    active++;
    const conn = new C.Conn(sock);
    sock.setNoDelay(true);
    try {
      if (boundTailscale && !ts.isTailscaleIp(sock.remoteAddress)) return; // tailnet peers only
      const first = await conn.recvJSON(10000);
      if (first.t === 'pair-commit') await handlePair(conn, first);
      else if (first.t === 'hello') await handleSync(conn, first);
    } catch { /* bad or unauthenticated peer: drop silently */ } finally { active--; conn.close(); }
  }

  return {
    store,
    get deviceId() { return store.self.id; },
    get deviceName() { return store.self.name; },
    get port() { return server ? server.address().port : null; },
    _address() { return server ? server.address() : null; },
    get enabled() { return isEnabled; },
    enable() { isEnabled = true; },
    disable() { isEnabled = false; closePairing(); return this.stop(); },
    async start() {
      requireEnabled();
      let bindHost = explicitHost;
      if (!bindHost) {
        if (transport === 'lan') {
          // LAN mode binds the private LAN address only, never 0.0.0.0 / ::
          const ips = lanIps();
          if (!ips.length) throw new Error('no_lan_address');
          bindHost = ips[0];
        } else {
          const st = await ts.getStatus(tailscale);
          if (!st.running || !st.self) throw new Error('tailscale_not_running');
          bindHost = st.self.ip; boundTailscale = true; // never 0.0.0.0
        }
      }
      return new Promise((resolve, reject) => {
        server = createServer(onConnection);
        server.once('error', reject);
        server.listen(port, bindHost, () => resolve(server.address().port));
      });
    },
    // This device's own online Tailscale devices (same user), for the person to pick from.
    async listTailnetPeers() {
      const st = await ts.getStatus(tailscale);
      return st.peers;
    },
    stop() { closePairing(); return new Promise((r) => { if (!server) return r(); server.close(() => r()); server = null; }); },
    openPairing, closePairing, pairWith, syncWith,
    listPeers: () => store.listPeers(),
    unpair: (id) => store.removePeer(id),
    forgetAll() { closePairing(); store.forgetAll(); },
    announce: (o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.announce({ id: store.self.id, name: store.self.name, port: server.address().port }, o); },
    scan: (ms, o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.scan(ms, { ignoreId: store.self.id, ...o }); },
  };
}

module.exports = { createSyncService, DEFAULT_ALLOWLIST };
