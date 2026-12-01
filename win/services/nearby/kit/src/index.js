// Built by Hari - MIT License
'use strict';
// createNearby: AirDrop-style sharing for Hari's apps.
//   const n = createNearby({ name, downloadsDir, onIncoming, onProgress });
//   await n.start();  n.listPeers();  await n.send(files, peer);  n.stop();
// Speaks LocalSend protocol v2 (so the free LocalSend apps interoperate) and can hand files to the
// owner's own Tailscale devices with Taildrop. Nothing runs until start(); stop() closes everything.
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const P = require('./protocol');
const { loadOrCreateIdentity } = require('./cert');
const { createReceiver } = require('./server');
const { createDiscovery, probe, scanSubnets } = require('./discovery');
const client = require('./client');
const iface = require('./interfaces');
const ts = require('./tailscale');
const { sanitizeFileName, uniquePath } = require('./safe-name');
const { markReceived } = require('./motw');
const net = require('node:net');

const defaultDownloads = () => path.join(os.homedir(), 'Downloads', 'Nearby');

// "host", "host:port", "1.2.3.4:5", "[fe80::1]:5" or bare "fe80::1". Returns { host, port|null } or null; never throws.
// Rejects empty input, ":", an empty host or port, ports outside 1-65535 and unexpected characters.
function parseAddress(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s || s.length > 255) return null;
  let host; let portText = null;
  const br = /^\[([0-9A-Fa-f:.]+)\](?::([0-9]+))?$/.exec(s);
  if (br) { host = br[1]; portText = br[2] === undefined ? null : br[2]; }
  else if ((s.match(/:/g) || []).length > 1) host = s; // bare IPv6, no port
  else {
    const i = s.indexOf(':');
    host = i < 0 ? s : s.slice(0, i);
    if (i >= 0) { portText = s.slice(i + 1); if (portText === '') return null; }
  }
  if (!host) return null;
  if (host.includes(':')) { if (!net.isIPv6(host)) return null; } else if (!/^[A-Za-z0-9._-]+$/.test(host)) return null;
  let port = null;
  if (portText !== null) {
    if (!/^[0-9]{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  }
  return { host, port };
}

function createNearby(options = {}) {
  const o = {
    name: 'Nearby', downloadsDir: defaultDownloads, port: P.DEFAULT_PORT, pin: undefined, // pin: undefined = random PIN for devices that are not trusted; false = off; string = fixed
    multicast: true, tailscale: true, taildropPollMs: 0, allowPublicProfile: false, includeLoopback: false,
    deviceType: 'desktop', deviceModel: os.platform(), ...options,
  };
  const ev = new EventEmitter();
  const identity = loadOrCreateIdentity(o.identityDir);
  const newPin = () => String(require('node:crypto').randomInt(0, 1000000)).padStart(6, '0');
  let pin = o.pin === false ? null : (typeof o.pin === 'string' && o.pin ? o.pin : newPin());
  const trustedFps = new Set((o.trustedFingerprints || []).map((x) => String(x).toLowerCase()));
  const isTrusted = (fp) => trustedFps.has(String(fp).toLowerCase()) || (typeof o.isTrusted === 'function' && !!o.isTrusted(fp));
  const peers = new Map(); // key -> peer
  let receiver = null; let discovery = null; let targets = []; let port = null; let started = false; let pollTimer = null;
  const ownInfo = () => P.makeInfo({ alias: String(o.name).slice(0, 64), fingerprint: identity.fingerprint, port, protocol: o.useHttp ? 'http' : 'https', deviceModel: o.deviceModel, deviceType: o.deviceType });
  const dir = () => path.resolve(typeof o.downloadsDir === 'function' ? o.downloadsDir() : o.downloadsDir);
  const tsOpts = () => ({ exec: o.exec, candidates: o.tailscaleCandidates });
  const emitEvent = (e) => ev.emit('event', e);

  function addPeer(p) {
    if (!p || p.fingerprint === identity.fingerprint || !p.port) return;
    const key = `ls:${p.fingerprint}`;
    const prev = peers.get(key);
    peers.set(key, { ...(prev || {}), ...p, id: key, source: prev ? prev.source : 'localsend', transports: ['localsend'], lastSeen: Date.now() });
    if (!prev || prev.address !== p.address || prev.port !== p.port) ev.emit('peers', listPeers());
  }

  function listPeers() {
    const out = [...peers.values()].filter((p) => p.transports.includes('localsend')).map((p) => {
      const t = [...peers.values()].find((x) => x.source === 'tailscale' && x.address === p.address);
      return t ? { ...p, tailscaleName: t.alias, transports: ['localsend', 'taildrop'] } : { ...p };
    });
    for (const p of peers.values()) {
      if (p.source === 'tailscale' && !out.some((x) => x.address === p.address)) out.push({ ...p });
    }
    return out.sort((a, b) => a.alias.localeCompare(b.alias));
  }

  async function refreshTailscale() {
    if (!o.tailscale) return null;
    let st;
    try { st = await ts.getStatus(tsOpts()); } catch { return null; } // Tailscale not installed or off: just no tailscale peers
    for (const [k, v] of [...peers]) if (v.source === 'tailscale') peers.delete(k);
    if (!st.running) { ev.emit('peers', listPeers()); return st; }
    for (const p of st.peers) {
      peers.set(`ts:${p.name}`, { id: `ts:${p.name}`, alias: p.name, address: p.ip, port: null, protocol: 'https', deviceType: 'desktop', source: 'tailscale', transports: ['taildrop'], os: p.os, dnsName: p.dnsName, lastSeen: Date.now() });
    }
    // Upgrade tailscale peers that also run a LocalSend-compatible receiver (cheap, only own devices).
    if (o.probeTailscalePeers !== false) await Promise.all(st.peers.map(async (p) => {
      const found = await probe(p.ip, [...new Set([P.DEFAULT_PORT, port])], ownInfo(), identity);
      if (found) addPeer(found);
    }));
    ev.emit('peers', listPeers());
    return st;
  }

  async function start() {
    if (started) return status();
    const publicNames = o.allowPublicProfile ? new Set() : await iface.windowsPublicInterfaces({ exec: o.psExec });
    targets = o.bindAddresses
      ? o.bindAddresses.map((a) => ({ name: 'custom', address: a, kind: iface.classify(a) || 'private' }))
      : iface.listBindTargets({ publicNames, includeLoopback: o.includeLoopback });
    receiver = createReceiver({
      getInfo: ownInfo, identity, downloadsDir: dir, pin: () => pin, rotatePin: () => { if (pin !== null) pin = newPin(); }, isTrusted, markFile: o.markFile, allowInsecureHttp: o.allowInsecureHttp, maxFileSize: o.maxFileSize, maxTotalSize: o.maxTotalSize, maxFiles: o.maxFiles,
      notifyCancel: o.notifyCancel, bodyTimeoutMs: o.bodyTimeoutMs, promptTimeoutMs: o.promptTimeoutMs, sessionIdleMs: o.sessionIdleMs, useHttp: o.useHttp,
      onIncoming: (offer) => (started && typeof o.onIncoming === 'function' ? o.onIncoming(offer) : false), // never prompt unless fully running
      onProgress: (p) => { if (o.onProgress) o.onProgress(p); ev.emit('progress', p); },
      onReceived: (r) => { if (o.onReceived) o.onReceived(r); ev.emit('received', r); },
      onPeerSeen: addPeer, onEvent: emitEvent,
    });
    try {
      port = await receiver.listen(targets.map((t) => t.address), o.port);
    } catch (e) {
      receiver.close(); receiver = null;
      throw Object.assign(new Error(e.code === 'EADDRINUSE' ? 'port_in_use' : e.message), { cause: e });
    }
    started = true;
    try {
      if (o.multicast) {
        discovery = createDiscovery({ getInfo: ownInfo, identity, targets, multicastAddress: o.multicastAddress, multicastPort: o.multicastPort, onPeer: addPeer, onError: (e) => ev.emit('warning', e) });
        await discovery.start();
        discovery.announce();
      }
    } catch (e) { stop(); throw e; } // a failed start leaves nothing listening and nothing prompting
    if (o.tailscale) refreshTailscale().catch(() => {});
    if (o.taildropPollMs > 0) { pollTimer = setInterval(() => checkTaildrop().catch(() => {}), o.taildropPollMs); pollTimer.unref(); }
    return status();
  }

  function status() {
    return { running: started, port, fingerprint: identity.fingerprint, addresses: targets.map((t) => ({ name: t.name, address: t.address, kind: t.kind })), downloadsDir: dir() };
  }

  // Cancel a running incoming transfer by its sessionId (from onIncoming / progress events). Returns true if it was active.
  function cancel(sessionId) { return receiver ? receiver.cancel(String(sessionId)) : false; }

  function stop() {
    started = false;
    clearInterval(pollTimer); pollTimer = null;
    if (discovery) { discovery.stop(); discovery = null; }
    if (receiver) { receiver.close(); receiver = null; }
    peers.clear();
  }

  async function refreshPeers({ scan = false } = {}) {
    if (discovery) discovery.announce();
    await refreshTailscale();
    if (scan) await scanSubnets(targets, [P.DEFAULT_PORT], ownInfo(), addPeer, { identity });
    return listPeers();
  }

  // "Type an address": "192.168.1.20", "192.168.1.20:53317", "my-phone.tailnet.ts.net".
  async function addPeerByAddress(text) {
    const a = parseAddress(text);
    if (!a) throw new Error('bad_address');
    const ports = a.port ? [a.port] : [P.DEFAULT_PORT];
    const found = await probe(a.host, ports, ownInfo(), identity);
    if (!found) throw new Error('not_found');
    addPeer(found);
    return listPeers().find((p) => p.address === found.address && p.port === found.port) || found;
  }

  async function send(files, peerOrId, { pin, signal, via } = {}) {
    const peer = typeof peerOrId === 'string' ? listPeers().find((p) => p.id === peerOrId) : peerOrId;
    if (!peer) throw new Error('unknown_peer');
    const useTaildrop = via === 'taildrop' || (!via && !peer.port && peer.transports.includes('taildrop'));
    if (useTaildrop) {
      const paths = files.map((f) => { if (typeof f !== 'string') throw new Error('taildrop_needs_paths'); return f; });
      await ts.taildropSend(paths, peer.tailscaleName || peer.alias, tsOpts());
      return { sessionId: null, sent: paths.map((p) => path.basename(p)), skipped: [], via: 'taildrop' };
    }
    const r = await client.sendFiles(files, peer, { myInfo: ownInfo(), identity, pin, signal, onProgress: (p) => { if (o.onProgress) o.onProgress(p); ev.emit('progress', p); }, alias: peer.alias });
    return { ...r, via: 'localsend' };
  }

  // Pull Taildrop files waiting for this device into a staging folder, then ask onIncoming per batch.
  //  - Single-flight: a poll that fires while a previous one (or its accept prompt) is still open does nothing.
  //  - Without an onIncoming hook NOTHING is deleted and nothing is accepted on the owner's behalf: the files stay
  //    in the staging folder and a 'taildrop-pending' event {staging, files} is emitted once. Resolve them with
  //    acceptTaildrop() (move to the save folder) or discardTaildrop() (delete, explicit).
  //  - A hook that throws keeps the files too. Only an explicit "no" (false / ids left out) deletes them.
  let taildropBusy = false;
  let taildropPending = null; // names waiting for the owner when there is no hook
  const stagingDir = () => path.join(dir(), '.taildrop-staging');

  async function saveStaged(names) {
    const staging = stagingDir();
    const saved = [];
    for (const n of names) {
      const src = path.join(staging, n);
      if (!fs.existsSync(src)) continue;
      const dest = uniquePath(dir(), n); // reserved atomically, never overwrites
      try { fs.renameSync(src, dest); } catch (e) { try { fs.unlinkSync(dest); } catch { /* none */ } throw e; }
      await markReceived(dest); // marked before "received" fires (never throws)
      saved.push(dest);
    }
    if (saved.length) { const r = { sessionId: 'taildrop', from: 'Tailscale', files: saved }; if (o.onReceived) o.onReceived(r); ev.emit('received', r); }
    return saved;
  }

  async function checkTaildrop() {
    if (taildropBusy || taildropPending) return [];
    taildropBusy = true;
    try {
      const staging = stagingDir();
      const names = await ts.taildropGet(staging, tsOpts());
      if (names.length === 0) return [];
      const files = names.map((n, i) => ({ id: String(i), name: sanitizeFileName(n), size: fs.statSync(path.join(staging, n)).size, type: 'application/octet-stream' }));
      if (typeof o.onIncoming !== 'function') {
        taildropPending = names;
        ev.emit('taildrop-pending', { staging, files });
        return [];
      }
      let verdict;
      try { verdict = await o.onIncoming({ sessionId: `taildrop-${Date.now()}`, from: { alias: 'Your Tailscale device', address: null, via: 'taildrop' }, files, totalSize: files.reduce((a, f) => a + f.size, 0) }); } catch { verdict = undefined; }
      if (verdict === undefined) { taildropPending = names; ev.emit('taildrop-pending', { staging, files }); return []; } // hook failed: keep, do not delete
      const ok = verdict === true ? files.map((f) => f.id) : Array.isArray(verdict) ? verdict.map(String) : [];
      const saved = await saveStaged(names.filter((n, i) => ok.includes(String(i))));
      for (const [i, n] of names.entries()) if (!ok.includes(String(i))) { try { fs.unlinkSync(path.join(staging, n)); } catch { /* gone */ } } // explicit no
      return saved;
    } finally { taildropBusy = false; }
  }

  /** Move files held by "no hook" (or a failed hook) into the save folder. Returns the saved paths. */
  async function acceptTaildrop(only) {
    const names = (taildropPending || []).filter((n) => !only || only.includes(n));
    const saved = await saveStaged(names);
    taildropPending = (taildropPending || []).filter((n) => !names.includes(n));
    if (!taildropPending.length) taildropPending = null;
    return saved;
  }
  /** Delete held Taildrop files (explicit owner decision). */
  function discardTaildrop(only) {
    const names = (taildropPending || []).filter((n) => !only || only.includes(n));
    for (const n of names) { try { fs.unlinkSync(path.join(stagingDir(), n)); } catch { /* gone */ } }
    taildropPending = (taildropPending || []).filter((n) => !names.includes(n));
    if (!taildropPending.length) taildropPending = null;
    return names;
  }

  return {
    start, stop, cancel, status, listPeers, refreshPeers, addPeerByAddress, send, checkTaildrop, acceptTaildrop, discardTaildrop,
    pendingTaildrop: () => (taildropPending ? [...taildropPending] : []),
    get fingerprint() { return identity.fingerprint; },
    get pin() { return pin; }, // show this to the owner; unknown devices must type it
    newPin() { if (pin !== null) pin = newPin(); return pin; },
    trust(fp) { trustedFps.add(String(fp).toLowerCase()); }, // own paired device: may skip the PIN
    on: (n, f) => { ev.on(n, f); return () => ev.off(n, f); },
  };
}

module.exports = { parseAddress, createNearby, defaultDownloads, protocol: P, sanitizeFileName };
