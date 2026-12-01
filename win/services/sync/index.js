// Built by Hari - MIT License
'use strict';
// HariAI device sync: opt-in (off by default), LAN/Tailscale only, end-to-end encrypted, no cloud.
// Syncs memory.md, the notes folder and an allowlist of settings. Never logs, actions.log,
// tokens or models (there is simply no code path that reads them).
// Device roles: the hub holds the sensitive data and serves the home brain; satellites cache what
// they need and are wiped when unpaired. Deletes travel as tombstones (90 days, items go to Trash).
// Wire format: spec 1 (sync-protocol.md, home-brain.md, device-roles.md), the same messages the Swift side speaks.
// Tombstones, `wipe` and `unpair` are spec additions and are OFF unless `extensions: true` (Swift: Config.extensions).
// A role comes ONLY from local records (this device's setting, the role the person recorded for each peer
// when pairing); no message from a peer can set or change it.
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./crypto');
const { Store } = require('./store');
const { mergeMemoryDetailed, factKey } = require('./memory-merge');
const { Tombstones, PAGE_SIZE, MAX_PAGES, tombItems, tombPage, cursorOk, splitItems } = require('./tombstones');
const { FactStore, MAX_FACTS } = require('./memory-v2');
const roles = require('./roles');
const handoffLib = require('./handoff');
const brain = require('./brain');
const { chooseKeychain } = require('./keychain');
const notesSync = require('./notes-sync');
const { DEFAULT_ALLOWLIST, filterOut, mergeSettings } = require('./settings-sync');
const { readMemoryFile, parseMemory } = require('../local-api/memory');
const { safeRelPath, resolveNote, listNotes } = require('../local-api/notes');
const discovery = require('./discovery');
const ts = require('./tailscale');

const DEFAULT_PORT = 47821;
const MAX_MEMORY = 1024 * 1024;
const MAX_WANTS = 5000;
const HELD_MAX = 50; // never announce or apply more deletes than this in one session
const WIPE_ACK_MS = 120000; // the hub waits this long for the answer while the person confirms on the satellite (110 s to answer)
const PROTOCOL_VERSION = 2;
const FEATURES = ['memory', 'notes', 'settings', 'brain', 'voice', 'pc_manager', 'stats_feed', 'handoff'];
const cleanFeatures = (c) => (Array.isArray(c) ? c.filter((x) => typeof x === 'string' && FEATURES.includes(x)).slice(0, 20) : []);
const b64 = (b) => b.toString('base64');
const unb64 = (s, len) => {
  const b = Buffer.from(String(s), 'base64');
  if (len && b.length !== len) throw new Error('bad field length');
  return b;
};
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const cleanName = (s) => String(s || 'device').replace(/[^\w .-]/g, '').slice(0, 40) || 'device';

const unmap = (a) => String(a || '').replace(/^::ffff:/i, '');
const isPrivateLan = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(unmap(a));
function privateLanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal && isPrivateLan(i.address)) out.push(i.address);
  return out;
}

// Too many things vanishing at once is an unmounted drive or an eviction, not a delete.
function looksLikeMassDelete(gone, total, nothingLeft) {
  if (gone === 0) return false;
  if (gone > HELD_MAX) return true;
  if (nothingLeft && total >= 2) return true;
  return total >= 4 && gone * 2 > total;
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function createSyncService(opts) {
  // transport: 'tailscale' (default; listener bound ONLY to this device's Tailscale IP),
  // 'lan' (opt-in fallback for friends without Tailscale; binds this PC's private LAN address only, never 0.0.0.0),
  // or an explicit `host` (tests / manual). LAN discovery beacons are off unless lanDiscovery is true.
  const { dataDir, deviceName, memoryPath, notesDir, host: explicitHost, transport = 'tailscale', lanIps = privateLanIps,
    lanDiscovery = false, tailscale = {}, createServer = (h) => net.createServer(h), enabled = false,
    port = explicitHost || transport === 'lan' ? 0 : DEFAULT_PORT,
    settings = { allowlist: DEFAULT_ALLOWLIST, get: () => ({}), apply: () => {} },
    // keychain: 'auto' (OS keychain/DPAPI, file fallback), an adapter object, or null (owner-only file).
    keychain = null, safeStorage = null,
    extensions = false,                      // spec additions: tombstoned deletes, wipe and unpair notices (always on in a v2 session)
    protocolVersion = PROTOCOL_VERSION,      // highest version we speak; v2 is used with a peer only when both say 2, else v1
    requireV2Pairing = false,                // refuse the v1 pairing fallback when we start a pairing
    trasher = null,                          // (absPath) => bool|Promise: move to the system Trash; else files are parked in <sync>/trash/wipe
    confirmWipe = async () => false,         // a satellite asks the person before a hub's wipe is obeyed; the default says no
    appVersion = '0.1.0',
    hubNames = [],                           // device names that always default to hub (e.g. Hari's Mac)
    cache = { memory: true, notes: true },   // what a satellite keeps; a hub keeps everything
    provider = null,                         // model provider for the home brain (see brain.js)
    appOpen = () => true, gameMode = () => false, // the host app reports these
    advertisedCaps = () => [],               // extra caps-r features: 'voice', 'pc_manager'
    statsFeed = null,                        // services/statsfeed: serves `stats-sub`, adds `stats_feed` to caps-r
    probes = {},                             // { model(), voice() } -> true/false/undefined, for capability cards
    onHandoff = () => {},                    // (threadId, msgs, {from, fromName}) a peer's messages arrived: show text only, never speak
    onWipe = () => {}, now = Date.now } = opts;
  const allowlist = settings.allowlist || DEFAULT_ALLOWLIST;
  const kc = keychain === 'auto' ? chooseKeychain({ dir: path.join(dataDir, 'sync', 'keys'), safeStorage }) : keychain;
  const store = new Store(dataDir, deviceName, { keychain: kc });
  const tombs = new Tombstones(store.dir, now);
  const facts = new FactStore(store.dir, store.self.id.slice(0, 8), now); // v2: stable ids + HLC for memory facts
  const versions = new notesSync.NoteVersions(path.join(store.dir, 'notes-vv.json'));
  const convo = new handoffLib.Conversations(store.dir, store.self.id, now); // handoff: shared thread, opt-in, off by default
  const brainPeers = new Set(); // one home-brain request at a time per peer
  let flushing = null;
  let isEnabled = enabled;
  let boundTailscale = false;
  let boundLan = false;
  let server = null;
  let pairing = null; // {onCode, approve, timeoutMs, peerRole}
  let active = 0;

  const requireEnabled = () => { if (!isEnabled) throw new Error('sync_disabled'); };
  // Version negotiation: each side advertises protocolVersion in caps; v2 only when both say 2, otherwise v1 (old devices keep working).
  const negotiated = (peer) => Math.min(protocolVersion, (peer && peer.proto) || 1, PROTOCOL_VERSION);
  const peerV2 = (peer) => negotiated(peer) >= 2;
  const extFor = (peer) => extensions || peerV2(peer); // tombstones, wipe and unpair are part of v2

  // ---------- local state helpers ----------
  const readMemory = () => readMemoryFile(memoryPath);
  function writeMemory(text) {
    const cur = readMemory();
    if (text === cur) return false;
    if (cur) fs.copyFileSync(memoryPath, memoryPath + '.bak');
    const tmp = memoryPath + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8'); // temp + rename: a crash never leaves a truncated memory.md
    fs.renameSync(tmp, memoryPath);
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
  async function receiveFiles(ch, remote, local, base, peerName, summary, v2 = false) {
    for (;;) {
      const m = await ch.recv(30000);
      if (m.t === 'end') return;
      if (m.t !== 'file' || !remote[m.path]) throw new Error('unexpected message');
      const names = { local: store.self.name, remote: peerName };
      const res = v2 ? notesSync.applyFileV2(notesDir, m.path, Buffer.from(m.data, 'base64'), remote[m.path], local, names, versions)
        : notesSync.applyFile(notesDir, m.path, Buffer.from(m.data, 'base64'), remote[m.path], local, base, names);
      if (res === 'updated') summary.notesUpdated++;
      else if (res === 'conflict') summary.conflicts++;
    }
  }

  // ---------- roles (decided from OUR records only) ----------
  const roleFromName = () => (roles.effectiveRole({ setting: 'auto', auto: 'satellite' }, store.self.name, hubNames) === 'hub' ? 'hub' : null);
  const role = () => roles.effectiveRole(store.data.role, store.self.name, hubNames);
  // The role we record for a device we are pairing with: what the person said, else the opposite of ours.
  // Fail closed: when the person did not say, the peer is a satellite. Two satellites exchange nothing, and the person picks the role at pairing.
  const recordedPeerRole = (said) => (roles.ROLES.includes(said) ? said : 'satellite');
  // Which sensitive categories this device exchanges with a peer in this session (peer.role is our own record).
  function plan(peer) {
    const me = role();
    const sens = roles.ROLES.includes(peer.role) && roles.sensitiveAllowed(me, peer.role); // an unknown role exchanges nothing
    return { sens, useMem: sens && (me === 'hub' || cache.memory !== false), useNotes: sens && (me === 'hub' || cache.notes !== false) };
  }

  // ---------- wipe: never a permanent delete ----------
  // A satellite's cache is only a copy, but it is the person's data: it goes to the system Trash when the host
  // supplies a `trasher`, otherwise to <sync>/trash/wipe/<ms>/. A file that cannot be moved stays where it is.
  async function wipeLocal() {
    const stamp = tombs.parkingFolder(); // one folder per wipe
    const park = async (abs, rel) => {
      if (!fs.existsSync(abs)) return;
      if (trasher) { try { if (await trasher(abs)) return; } catch { /* park instead */ } }
      const dest = path.join(stamp, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(abs, dest); } catch { try { fs.copyFileSync(abs, dest); fs.unlinkSync(abs); } catch { /* stays where it is */ } }
    };
    await park(memoryPath, 'memory/' + path.basename(memoryPath));
    await park(memoryPath + '.bak', 'memory/' + path.basename(memoryPath) + '.bak');
    for (const n of listNotes(notesDir)) {
      const abs = resolveNote(notesDir, n.path);
      if (abs) await park(abs, 'notes/' + n.path);
    }
    tombs.resetKeepingTrash();
    facts.facts.clear(); facts.tombs.clear(); facts.save(); versions.m = {}; versions.save();
    convo.wipe();
    try { onWipe(); } catch { /* host hook */ }
  }

  // ---------- deletes: tombstones + Trash ----------
  // Tombstones are always kept and honored locally (otherwise a delete comes back from a peer that still has the file);
  // only SENDING them to a v1 peer, wipe and unpair stay behind `extensions`.
  const factKeys = (text) => parseMemory(text).entries.map(factKey);
  // Returns how many deletes were held back instead of announced.
  function detectLocalDeletes(v2 = false) {
    let held = 0;
    // A missing or unreadable notes folder never produces tombstones.
    if (isDir(notesDir)) {
      const cur = notesSync.buildManifest(notesDir);
      const seen = tombs.s.seenNotes;
      const gone = Object.keys(seen).filter((p) => !cur[p] && !tombs.activeNote(p));
      if (looksLikeMassDelete(gone.length, Object.keys(seen).length, Object.keys(cur).length === 0)) held += gone.length;
      else for (const p of gone) tombs.markNoteDeleted(p, seen[p]);
    }
    if (v2) { held += facts.reconcile(readMemory(), looksLikeMassDelete).held; tombs.save(); return held; }
    const keys = new Set(factKeys(readMemory()));
    const seenFacts = tombs.s.seenFacts;
    const goneFacts = seenFacts.filter((k) => !keys.has(k) && !tombs.activeFact(k));
    if (looksLikeMassDelete(goneFacts.length, seenFacts.length, keys.size === 0)) held += goneFacts.length;
    else for (const k of goneFacts) tombs.markFactDeleted(k);
    tombs.save();
    return held;
  }
  // Files with an active tombstone go to Trash; a file edited after the delete wins and revokes it.
  // At most HELD_MAX files, and never more than half of the notes at once. Returns how many were held back.
  function applyNoteTombs() {
    const due = [];
    for (const [p, T] of Object.entries(tombs.s.notes)) {
      if (!tombs.activeNote(p)) continue;
      const abs = resolveNote(notesDir, p);
      if (!abs) continue;
      if (notesSync.sha(fs.readFileSync(abs)) === T.h || Math.floor(fs.statSync(abs).mtimeMs) <= T.d) due.push(p);
      else tombs.revoke('notes', p);
    }
    const total = listNotes(notesDir).length;
    if (looksLikeMassDelete(due.length, total, due.length >= total)) { tombs.save(); return due.length; }
    for (const p of due) tombs.trashNote(notesDir, p);
    tombs.save();
    return 0;
  }
  // Drop manifest entries the peer still has but we know were deleted; a newer remote edit revokes the delete.
  function reconcileRemote(remote) {
    for (const [p, R] of Object.entries(remote)) {
      const T = tombs.activeNote(p);
      if (!T) continue;
      if (R.h === T.h || R.m <= T.d) delete remote[p];
      else tombs.revoke('notes', p);
    }
    return remote;
  }
  // A peer's tombstone batch that would delete a lot of our facts (over HELD_MAX, or half) is held, not applied: the person confirms.
  function mergeMem(localText, remoteText, summary) {
    let r = mergeMemoryDetailed(localText, remoteText, tombs.s.memory);
    const had = new Set(factKeys(localText));
    const removed = r.removed.filter((e) => had.has(factKey(e)));
    if (removed.length && looksLikeMassDelete(removed.length, had.size, factKeys(r.text).length === 0)) {
      r = mergeMemoryDetailed(localText, remoteText, {}); // no tombstones: every local fact stays
      if (summary) summary.deletesHeld += removed.length;
    } else for (const e of removed) tombs.trashFact(e);
    for (const k of r.revived) tombs.revoke('memory', k);
    return r.text;
  }
  function finishBase(peerId, p) {
    if (p.useNotes) {
      const base = {}; const seen = {};
      for (const [rel, v] of Object.entries(notesSync.buildManifest(notesDir))) { base[rel] = v.h; seen[rel] = v.h; }
      store.setBase(peerId, base);
      tombs.s.seenNotes = seen;
    }
    if (p.useMem) tombs.s.seenFacts = factKeys(readMemory());
    tombs.save(); versions.save();
    store.touchPeer(peerId, { lastSync: new Date().toISOString() });
  }

  const newSummary = () => ({ memoryChanged: false, notesUpdated: 0, conflicts: 0, settingsApplied: 0, deletesHeld: 0 });

  // ---------- sync protocol (runs inside an authenticated SecureChannel) ----------
  // Spec 1 messages: offer {memory, manifest, settings}, reply {memory, manifest, settings, want}, want, file, end.
  // `tombs` rides along only with extensions. No role, no capabilities, no "sensitive" flag: those are decided locally.
  async function runInitiator(ch, peer) {
    const summary = newSummary();
    const p = plan(peer);
    if (p.sens) summary.deletesHeld += detectLocalDeletes();
    const localMem = readMemory();
    const local = notesSync.buildManifest(notesDir);
    const offer = { t: 'offer', memory: p.sens ? localMem : '', manifest: p.sens ? local : {}, settings: localSettings() };
    if (extensions && p.sens) offer.tombs = tombs.exportTombs();
    await ch.send(offer);
    const r = await ch.recv(30000);
    if (extensions && (r.t === 'wipe' || r.t === 'unpair')) { await applyControl(ch, peer, r.t); return { ...summary, ended: r.t }; }
    if (r.t !== 'reply' || typeof r.memory !== 'string' || r.memory.length > MAX_MEMORY) throw new Error('bad reply');
    summary.settingsApplied = applySettingsFrom(r.settings);
    if (p.sens) tombs.mergeIn(r.tombs);
    if (p.useNotes) summary.deletesHeld += applyNoteTombs();
    // Re-read right before merging (all synchronous, so nothing can interleave): a fact saved while we waited for the peer must survive.
    if (p.useMem) summary.memoryChanged = writeMemory(mergeMem(readMemory(), r.memory, summary));
    const localNow = p.useNotes ? notesSync.buildManifest(notesDir) : {};
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifest(r.manifest)) : {};
    const base = store.getBase(peer.id);
    await ch.send({ t: 'want', paths: p.useNotes ? notesSync.planWants(localNow, remote, base) : [] });
    await sendSnapshot(ch, snapshotFiles(p.useNotes ? r.want : [])); // a peer can only fetch files the plan allows
    await receiveFiles(ch, remote, localNow, base, peer.name, summary);
    finishBase(peer.id, p);
    return summary;
  }

  async function runResponder(ch, peer, o) {
    const summary = newSummary();
    if (typeof o.memory !== 'string' || o.memory.length > MAX_MEMORY) throw new Error('bad offer');
    const p = plan(peer);
    if (p.sens) summary.deletesHeld += detectLocalDeletes();
    const mySettings = localSettings();
    summary.settingsApplied = applySettingsFrom(o.settings);
    if (p.sens) tombs.mergeIn(o.tombs);
    if (p.useNotes) summary.deletesHeld += applyNoteTombs();
    let merged = '';
    if (p.useMem) { merged = mergeMem(readMemory(), o.memory, summary); summary.memoryChanged = writeMemory(merged); }
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifest(o.manifest)) : {};
    const local = p.useNotes ? notesSync.buildManifest(notesDir) : {};
    const base = store.getBase(peer.id);
    const reply = { t: 'reply', memory: merged, manifest: local, settings: mySettings, want: p.useNotes ? notesSync.planWants(local, remote, base) : [] };
    if (extensions && p.sens) reply.tombs = tombs.exportTombs();
    await ch.send(reply);
    const w = await ch.recv(30000);
    if (w.t !== 'want' || !Array.isArray(w.paths)) throw new Error('bad want');
    const outgoing = snapshotFiles(p.useNotes ? w.paths : []);
    await receiveFiles(ch, remote, local, base, peer.name, summary);
    await sendSnapshot(ch, outgoing);
    finishBase(peer.id, p);
    return summary;
  }

  // ---------- protocol v2 session (both sides said protocolVersion 2) ----------
  // offer {v:2, facts, other, manifest(+vv), settings, tombs, tombs_next} / reply {v:2, ..., want}. Tombstones come in
  // pages of 500 (items {k:'n',p,d,r,h} / {k:'m',id,hlc}); a page with tombs_next is continued by tombs-req {cursor} -> tombs {tombs, next}.
  const tombSnapshot = () => tombItems(tombs.exportTombs().notes, facts.exportTombs());
  const validPage = (m) => Array.isArray(m.tombs) && m.tombs.length <= PAGE_SIZE && (m.next === null || m.next === undefined || typeof m.next === 'string');
  // Answer the peer's tombs-req messages from our snapshot; counts them so a peer cannot loop forever.
  async function serveTombPage(ch, m, snap, served) {
    if (++served.n > MAX_PAGES || !cursorOk(m.cursor)) throw new Error('bad tombs-req');
    const pg = tombPage(snap, m.cursor);
    await ch.send({ t: 'tombs', tombs: pg.tombs, next: pg.next });
  }
  // Fetch the rest of the peer's tombstones after its first page.
  async function pullTombs(ch, first, next) {
    const items = Array.isArray(first) ? first.slice(0, PAGE_SIZE) : [];
    let pages = 1;
    while (next) {
      if (!cursorOk(next) || ++pages > MAX_PAGES) throw new Error('bad tombstone paging');
      await ch.send({ t: 'tombs-req', cursor: next });
      const m = await ch.recv(30000);
      if (m.t !== 'tombs' || !validPage(m)) throw new Error('bad tombs');
      items.push(...m.tombs); next = m.next || null;
    }
    return items;
  }
  function applyTombItems(items) {
    const { notes, memory } = splitItems(items);
    tombs.mergeNoteChunks(notes);
    return memory;
  }
  // A peer's tombstones that would delete a lot of our facts at once (over HELD_MAX, or half) are held, not applied: the person confirms.
  function mergeFactsV2(localText, o, memTombs, summary) {
    let r = facts.merge(localText, o.facts, o.other, memTombs);
    if (r.removed.length && looksLikeMassDelete(r.removed.length, factKeys(localText).length, factKeys(r.text).length === 0)) {
      if (summary) summary.deletesHeld += r.removed.length;
      r = facts.merge(localText, o.facts, o.other, []); // every local fact stays
    }
    for (const f of r.removed) tombs.trashFact({ fact: f.fact, source: f.source, date: f.date });
    return r.text;
  }
  const v2Body = (p, snap) => {
    const pg = p.sens ? tombPage(snap, null) : { tombs: [], next: null };
    return { v: 2, facts: p.sens ? facts.exportFacts() : [], other: p.sens ? facts.otherLines(readMemory()) : [], settings: localSettings(),
      tombs: pg.tombs, tombs_next: pg.next };
  };
  const goodV2Body = (o) => o && Array.isArray(o.facts) && o.facts.length <= MAX_FACTS && Array.isArray(o.other) && Array.isArray(o.tombs) && o.tombs.length <= PAGE_SIZE
    && (o.tombs_next === null || o.tombs_next === undefined || typeof o.tombs_next === 'string');

  async function runInitiatorV2(ch, peer) {
    const summary = newSummary();
    const p = plan(peer);
    if (p.sens) summary.deletesHeld += detectLocalDeletes(p.useMem);
    const snap = p.sens ? tombSnapshot() : [];
    const localMem = readMemory();
    const local = p.sens && p.useNotes ? notesSync.buildManifestV2(notesDir, versions, store.self.id, store.getBase(peer.id)) : {};
    await ch.send({ t: 'offer', ...v2Body(p, snap), manifest: local });
    const served = { n: 0 };
    let r;
    for (;;) {
      r = await ch.recv(30000);
      if (r.t === 'tombs-req') { await serveTombPage(ch, r, snap, served); continue; }
      break;
    }
    if (r.t === 'wipe' || r.t === 'unpair') { await applyControl(ch, peer, r.t); return { ...summary, ended: r.t }; }
    if (r.t !== 'reply' || r.v !== 2 || !goodV2Body(r)) throw new Error('bad reply');
    summary.settingsApplied = applySettingsFrom(r.settings);
    let memTombs = [];
    if (p.sens) memTombs = applyTombItems(await pullTombs(ch, r.tombs, r.tombs_next));
    if (p.useNotes) summary.deletesHeld += applyNoteTombs();
    // Re-read right before merging: a fact saved while we waited for the peer must survive.
    if (p.useMem) summary.memoryChanged = writeMemory(mergeFactsV2(readMemory(), r, memTombs, summary));
    const base = store.getBase(peer.id);
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifestV2(r.manifest)) : {};
    const localNow = p.useNotes ? notesSync.buildManifestV2(notesDir, versions, store.self.id, base) : {};
    if (p.useNotes) notesSync.mergeEqualVV(localNow, remote, versions);
    await ch.send({ t: 'want', paths: p.useNotes ? notesSync.planWantsV2(localNow, remote) : [] });
    await sendSnapshot(ch, snapshotFiles(p.useNotes ? r.want : []));
    await receiveFiles(ch, remote, localNow, base, peer.name, summary, true);
    finishBase(peer.id, p);
    return summary;
  }

  async function runResponderV2(ch, peer, o) {
    const summary = newSummary();
    if (!goodV2Body(o) || !o.settings || typeof o.settings !== 'object') throw new Error('bad offer');
    const p = plan(peer);
    if (p.sens) summary.deletesHeld += detectLocalDeletes(p.useMem);
    const snap = p.sens ? tombSnapshot() : [];
    const mySettings = localSettings();
    summary.settingsApplied = applySettingsFrom(o.settings);
    let memTombs = [];
    if (p.sens) memTombs = applyTombItems(await pullTombs(ch, o.tombs, o.tombs_next));
    if (p.useNotes) summary.deletesHeld += applyNoteTombs();
    const localMem = readMemory();
    if (p.useMem) summary.memoryChanged = writeMemory(mergeFactsV2(readMemory(), o, memTombs, summary));
    const base = store.getBase(peer.id);
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifestV2(o.manifest)) : {};
    const local = p.useNotes ? notesSync.buildManifestV2(notesDir, versions, store.self.id, base) : {};
    if (p.useNotes) notesSync.mergeEqualVV(local, remote, versions);
    const reply = { t: 'reply', ...v2Body(p, snap), settings: mySettings, manifest: local, want: p.useNotes ? notesSync.planWantsV2(local, remote) : [] };
    if (p.useMem) { reply.facts = facts.exportFacts(); reply.other = facts.otherLines(readMemory()); }
    await ch.send(reply);
    const served = { n: 0 };
    let w;
    for (;;) {
      w = await ch.recv(30000);
      if (w.t === 'tombs-req') { await serveTombPage(ch, w, snap, served); continue; }
      break;
    }
    if (w.t !== 'want' || !Array.isArray(w.paths)) throw new Error('bad want');
    const outgoing = snapshotFiles(p.useNotes ? w.paths : []);
    await receiveFiles(ch, remote, local, base, peer.name, summary, true);
    await sendSnapshot(ch, outgoing);
    finishBase(peer.id, p);
    return summary;
  }

  // ---------- unpair / remote wipe (extensions only) ----------
  // 'wipe' is obeyed only by a satellite, only from the peer WE recorded as hub (never a role the peer claims),
  // and only after the person says yes on this device. 'unpair' just drops the pairing. Anything else is refused.
  async function askPerson(fn) {
    let timer;
    try {
      const timeout = new Promise((r) => { timer = setTimeout(() => r(false), WIPE_ACK_MS - 10000); });
      return (await Promise.race([Promise.resolve().then(fn), timeout])) === true;
    } catch { return false; } finally { clearTimeout(timer); }
  }
  async function applyControl(ch, peer, kind) {
    if (!extFor(peer)) throw new Error('unexpected message');
    const rec = store.getPeer(peer.id);
    if (kind === 'wipe') {
      const ok = role() === 'satellite' && !!rec && rec.role === 'hub' && await askPerson(() => confirmWipe({ peerName: rec.name }));
      if (!ok) { await ch.send({ t: 'refused' }); return false; }
      await wipeLocal();
    }
    store.removePeer(peer.id);
    await ch.send({ t: 'ok' });
    return true;
  }

  // Try to deliver queued wipe/unpair notices (also happens whenever that peer next connects).
  function flushPendingWipes() {
    if (!extensions && protocolVersion < 2) return Promise.resolve([]);
    if (flushing) return flushing;
    flushing = (async () => {
      const done = [];
      for (const peer of store.pending()) {
        if (!isEnabled || !peer.host || !peer.port) continue;
        let session;
        try {
          session = await openSession(peer, peer.host, peer.port);
          await session.ch.send({ t: peer.pending });
          const ack = await session.ch.recv(peer.pending === 'wipe' ? WIPE_ACK_MS : 5000);
          if (ack.t === 'ok' || ack.t === 'refused') { store.removePeer(peer.id); done.push(peer.id); }
        } catch { /* offline: stays queued */ } finally { if (session) session.conn.close(); }
      }
      return done;
    })().finally(() => { flushing = null; });
    return flushing;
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

  // Mutual authentication with the pair key + fresh ephemeral keys; returns the encrypted channel.
  async function openSession(peer, h, p) {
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
      return { conn, ch: new C.SecureChannel(conn, keys.i2r, keys.r2i) };
    } catch (e) { conn.close(); throw e; }
  }

  async function syncWith(peerId, addr = {}) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer || peer.pending) throw new Error('unknown_peer');
    const h = addr.host || peer.host; const p = addr.port || peer.port;
    if (!h || !p) throw new Error('no_address');
    // Unknown peer version: ask once (caps). A peer that cannot answer is treated as v1.
    if (protocolVersion >= 2 && peer.proto === undefined) { try { await queryCapsAt(peer, h, p); } catch { /* v1 */ } }
    const cur = store.getPeer(peerId);
    const { conn, ch } = await openSession(cur, h, p);
    try {
      let summary;
      if (peerV2(cur)) {
        try { summary = await runInitiatorV2(ch, cur); } catch (e) { store.touchPeer(peerId, { proto: undefined }); throw e; } // stale: ask again next time
      } else summary = await runInitiator(ch, cur);
      if (store.getPeer(peerId)) store.touchPeer(peerId, { host: h, port: p });
      return summary;
    } finally { conn.close(); }
  }

  // ---------- capabilities (device-roles.md): caps / caps-r ----------
  function capsReply(withVersion) {
    const game = !!gameMode();
    const features = ['memory', 'notes', 'settings'];
    const hasModel = !!provider;
    if (hasModel) features.push('brain');
    const extra = [...(advertisedCaps() || [])];
    if (statsFeed) extra.push('stats_feed');
    if (convo.optIn && protocolVersion >= 2) extra.push('handoff'); // only offered when this device opted in
    if (probes.voice && probes.voice() === true) extra.push('voice');
    for (const f of extra) if (['voice', 'pc_manager', 'stats_feed', 'handoff'].includes(f) && !features.includes(f)) features.push(f);
    const r = { t: 'caps-r', spec: 1, role: role(), app_version: String(appVersion).slice(0, 40),
      brain: { serving: hasModel && !game && !!appOpen(), models: [], busy: brainPeers.size > 0 },
      game_mode: game, features };
    // Only answered to a peer that announced a version itself, so a v1 device sees exactly the v1 message.
    if (withVersion) r.protocolVersion = protocolVersion;
    return r;
  }
  // Ask a paired device what it can do. The answer is cached as the peer's capabilities; it never changes a role.
  async function queryCaps(peerId) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer || peer.pending) throw new Error('unknown_peer');
    if (!peer.host || !peer.port) throw new Error('no_address');
    return queryCapsAt(peer, peer.host, peer.port);
  }
  async function queryCapsAt(peer, h, p) {
    const peerId = peer.id;
    const { conn, ch } = await openSession(peer, h, p);
    try {
      await ch.send(protocolVersion >= 2 ? { t: 'caps', protocolVersion } : { t: 'caps' });
      const r = await ch.recv(10000);
      if (r.t !== 'caps-r' || !Number.isSafeInteger(r.spec) || r.spec < 0 || r.spec > 1e6 || !r.brain || typeof r.brain.serving !== 'boolean') throw new Error('bad caps-r');
      const strings = (a, n) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, n) : []);
      const caps = { spec: r.spec, role: typeof r.role === 'string' ? r.role : '', appVersion: String(r.app_version || '').slice(0, 40),
        brainServing: r.brain.serving, models: strings(r.brain.models, 50), brainBusy: r.brain.busy === true,
        gameMode: r.game_mode === true, features: cleanFeatures(r.features),
        protocolVersion: Number.isInteger(r.protocolVersion) && r.protocolVersion >= 1 && r.protocolVersion <= 9 ? r.protocolVersion : 1 };
      store.touchPeer(peerId, { caps: caps.features, proto: caps.protocolVersion });
      return caps;
    } finally { conn.close(); }
  }

  // ---------- home brain (home-brain.md, sync-session transport) ----------
  // Ask a paired device's model. Streams text to onToken; resolves {text, tokens, stopReason}; rejects with
  // `brain_refused:<code>` when the hub answers with an error event.
  async function askHomeBrain(peerId, messages, onToken, o = {}) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer || peer.pending) throw new Error('unknown_peer');
    if (!peer.host || !peer.port) throw new Error('no_address');
    const { conn, ch } = await openSession(peer, peer.host, peer.port);
    try { return await brain.request(ch, { messages, system: o.system, maxTokens: o.maxTokens, id: o.id }, onToken, { signal: o.signal }); } finally { conn.close(); }
  }
  async function serveBrain(ch, peerId, first) {
    const busy = brainPeers.has(peerId);
    if (!busy) brainPeers.add(peerId);
    try { await brain.serve(ch, first, { provider, appOpen, gameMode, busy, v2: peerV2(store.getPeer(peerId)) }); } finally { if (!busy) brainPeers.delete(peerId); }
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
    const ch = new C.SecureChannel(conn, keys.r2i, keys.i2r);
    const first = await ch.recv(30000);
    if (peer.pending) { // we unpaired this device: deliver the queued notice instead of syncing
      if (!extFor(peer)) return;
      await ch.send({ t: peer.pending });
      const ack = await ch.recv(peer.pending === 'wipe' ? WIPE_ACK_MS : 5000);
      if (ack.t === 'ok' || ack.t === 'refused') store.removePeer(peer.id);
      return;
    }
    switch (first.t) {
      case 'offer':
        if (first.v === 2 && protocolVersion >= 2) { store.touchPeer(peer.id, { proto: 2 }); await runResponderV2(ch, store.getPeer(peer.id), first); } else await runResponder(ch, peer, first);
        break;
      case 'caps': {
        const announced = Number.isInteger(first.protocolVersion) && first.protocolVersion >= 1 && first.protocolVersion <= 9 ? first.protocolVersion : 0;
        if (announced) store.touchPeer(peer.id, { proto: announced });
        await ch.send(capsReply(!!announced));
        break;
      }
      case 'brain-req': await serveBrain(ch, peer.id, first); break;
      case 'stats-sub': if (statsFeed) await statsFeed.serve(ch, peer, first); break;
      case 'convo-push': case 'convo-wipe': await serveHandoff(ch, peer, first); break;
      case 'wipe': case 'unpair': await applyControl(ch, peer, first.t); break;
      default: break;
    }
  }


  // ---------- handoff (docs/proposals/handoff.md): shared conversation thread ----------
  // Only between v2 peers that advertise `handoff` (an old device never sees these messages), only when both devices opted in,
  // never satellite to satellite. The receiver stores and shows text; nothing here makes a device speak.
  const handoffAllowed = (peer) => convo.optIn && peerV2(peer) && roles.ROLES.includes(peer.role) && roles.sensitiveAllowed(role(), peer.role);
  async function serveHandoff(ch, peer, first) {
    if (!handoffAllowed(peer)) { await ch.send({ t: 'convo-no', code: 'off' }); return; }
    if (first.t === 'convo-wipe') { convo.wipe(); try { onHandoff(null, [], { wiped: true, from: peer.id, fromName: peer.name }); } catch { /* host callback */ } await ch.send({ t: 'convo-ok', n: 0 }); return; }
    if (!handoffLib.bytesOk(first) || !Array.isArray(first.msgs)) { await ch.send({ t: 'convo-no', code: 'too_large' }); return; }
    const fresh = convo.merge(first.thread, first.msgs);
    if (fresh.length) { try { onHandoff(first.thread, fresh, { from: peer.id, fromName: peer.name }); } catch { /* host callback */ } }
    await ch.send({ t: 'convo-ok', n: fresh.length });
  }
  async function handoffTo(peer, msg) {
    if (!peer.host || !peer.port) return { peer: peer.id, ok: false, code: 'no_address' };
    let known = peer;
    if (!(known.caps || []).includes('handoff')) { try { /* unknown or stale: ask again */ await queryCapsAt(peer, peer.host, peer.port); known = store.getPeer(peer.id) || peer; } catch { return { peer: peer.id, ok: false, code: 'unreachable' }; } }
    if (!peerV2(known) || !(known.caps || []).includes('handoff')) return { peer: peer.id, ok: false, code: 'unsupported' }; // old device: nothing is sent
    try {
      const { conn, ch } = await openSession(known, peer.host, peer.port);
      try {
        await ch.send(msg);
        const r = await ch.recv(5000);
        return r.t === 'convo-ok' ? { peer: peer.id, ok: true, n: r.n } : { peer: peer.id, ok: false, code: String(r.code || 'refused') };
      } finally { conn.close(); }
    } catch { return { peer: peer.id, ok: false, code: 'unreachable' }; }
  }
  const handoffPeers = () => Object.keys(store.data.peers).map((id) => store.getPeer(id)).filter((p) => p && !p.pending && handoffAllowed(p));

  // ---------- pairing (6-digit code, transcript-bound, commit-then-reveal) ----------
  // The code is a short authentication string derived from the whole key exchange. A
  // man-in-the-middle ends up with different keys on each side, so the codes differ; the
  // commitment stops it from grinding keys to force a match (1 in a million per attempt,
  // and each pairing window allows exactly one attempt).
  // BOTH devices show the 6 digits and BOTH users confirm them: the responder's `approve({peerName})` must return the digits the
  // person read off the other device (never just true), and the initiator's `promptCode()` returns what they read off this one.
  // Approving by device name alone can never pair.
  // `peerRole` ('hub' | 'satellite') is what the person says the OTHER device is; it is recorded locally. Default: the
  // opposite of this device's role. Nothing in the pairing messages carries a role.
  function openPairing({ onCode, approve, timeoutMs = 120000, peerRole }) {
    requireEnabled();
    if (typeof onCode !== 'function' || typeof approve !== 'function') throw new Error('onCode and approve are required');
    if (peerRole !== undefined && !roles.ROLES.includes(peerRole)) throw new Error('bad_role');
    pairing = { onCode, approve, timeoutMs, peerRole };
    const t = setTimeout(() => { if (pairing && pairing.t === t) pairing = null; }, timeoutMs);
    t.unref(); pairing.t = t;
  }
  const closePairing = () => { if (pairing) clearTimeout(pairing.t); pairing = null; };

  // Pairing v2: BOTH sides commit to their key share before either reveals, so neither can pick its share after seeing the other's.
  //   I -> R {pair-commit, v:2, c: sha256(eph_I, n_I)}       R -> I {pair-commit-r, v:2, c: H(label-R, eph_R, n_R)}
  // The version is announced in the FIRST message (`v:2`) and the initiator's commitment is the v1 hash, so a v1 responder can
  // still verify it and the initiator simply continues in v1 (no restart: a pairing window allows one attempt). A v2 responder
  // that is NOT told `v:2` answers the v1 way but marks its reveal `max:2`; a v2 initiator refuses that reply (downgrade refused).
  //   I -> R {pair-i, eph, n}  (reveal)                      R -> I {pair-r, eph, n}  (reveal)
  // Each side checks the reveal against the commitment (mismatch: abort). A reveal that is already waiting before the receiver
  // has sent its own commitment (responder) or its own reveal (initiator) arrived early: abort. Then the 6 digits are derived
  // from the whole transcript and shown on BOTH devices; the person confirms on both (see below).
  const pairCommit = (label, eph, n) => C.sha256(Buffer.from(label), eph, n);
  const pendingFrames = (conn) => conn.queue.length > 0 || conn.have > 0;
  async function handlePairV2(conn, first, pw) {
    const crypto = require('node:crypto');
    const cI = unb64(first.c, 32);
    if (pendingFrames(conn)) throw new Error('reveal arrived before the commitment');
    const eph = C.newEphemeral(); const nR = crypto.randomBytes(16);
    await conn.sendJSON({ t: 'pair-commit-r', v: 2, c: b64(pairCommit('hariai-pair2-R', eph.pub, nR)) });
    const m = await conn.recvJSON(10000);
    if (m.t !== 'pair-i') throw new Error('bad pair message');
    const ephI = unb64(m.eph, 32); const nI = unb64(m.n, 16);
    if (!C.safeEqual(C.sha256(ephI, nI), cI)) throw new Error('commitment mismatch');
    await conn.sendJSON({ t: 'pair-r', eph: b64(eph.pub), n: b64(nR) });
    const T = Buffer.concat([ephI, nI, eph.pub, nR]);
    const secret = C.dh(eph.privateKey, ephI);
    const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair2'), T]));
    await finishPairResponder(conn, new C.SecureChannel(conn, keys.r2i, keys.i2r), pw, C.sasFromTranscript(T, 2), C.hkdf(secret, T, 'hariai-pairkey/2'), 2);
  }
  async function finishPairResponder(conn, ch, pw, sas, pairKey, proto) {
    closePairing(); // a real attempt reached the digits: one per window from here
    pw.onCode(sas);
    const msg = await ch.recv(pw.timeoutMs);
    if (msg.t !== 'pair-ok' || !isId(msg.id) || msg.id === store.self.id) throw new Error('bad pair-ok');
    const name = cleanName(msg.name);
    const typedBack = await pw.approve({ peerName: name });
    if (typeof typedBack !== 'string' || !typedBack) throw new Error('pairing declined');
    if (!C.safeEqual(Buffer.from(typedBack.replace(/\s+/g, '')), Buffer.from(sas))) throw new Error('code mismatch: pairing aborted (possible interception)');
    store.addPeer({ id: msg.id, name, pairKey: b64(pairKey), pairedAt: new Date().toISOString(), pending: null, role: recordedPeerRole(pw.peerRole), proto });
    await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name });
  }

  async function handlePair(conn, first) {
    // The window survives strangers: it closes when a real attempt reaches the digits stage (or on timeout), not on a bad first message.
    // Each source gets a few tries a minute, and only one attempt runs at a time.
    const pw = pairing;
    if (!pw || pw.busy) throw new Error('pairing not open');
    const src = unmap(conn.sock ? conn.sock.remoteAddress : '');
    if (!allowPairAttempt(src)) throw new Error('pairing rate limit');
    pw.busy = true;
    try { await handlePairAttempt(conn, first, pw); } finally { pw.busy = false; }
  }
  const pairTries = new Map(); // source -> [timestamps]
  function allowPairAttempt(src) {
    const t = now(); const list = (pairTries.get(src) || []).filter((x) => t - x < 60000);
    if (list.length >= 3) { pairTries.set(src, list); return false; }
    list.push(t); pairTries.set(src, list);
    if (pairTries.size > 200) for (const [k, v] of pairTries) if (!v.some((x) => t - x < 60000)) pairTries.delete(k);
    return true;
  }
  async function handlePairAttempt(conn, first, pw) {
    if (first.v === 2 && protocolVersion >= 2) return handlePairV2(conn, first, pw);
    const crypto = require('node:crypto');
    const commit = unb64(first.c, 32);
    const eph = C.newEphemeral(); const nR = crypto.randomBytes(16);
    // `max:2` tells a v2 initiator that this responder speaks v2 (it was not told the initiator does): the initiator refuses the downgrade.
    await conn.sendJSON(protocolVersion >= 2 ? { t: 'pair-r', eph: b64(eph.pub), n: b64(nR), max: 2 } : { t: 'pair-r', eph: b64(eph.pub), n: b64(nR) });
    const m = await conn.recvJSON(10000);
    const ephI = unb64(m.eph, 32); const nI = unb64(m.n, 16);
    if (m.t !== 'pair-i' || !C.safeEqual(C.sha256(ephI, nI), commit)) throw new Error('commitment mismatch');
    const T = Buffer.concat([ephI, nI, eph.pub, nR]);
    const secret = C.dh(eph.privateKey, ephI);
    const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair'), T]));
    const ch = new C.SecureChannel(conn, keys.r2i, keys.i2r);
    await finishPairResponder(conn, ch, pw, C.sasFromTranscript(T), C.hkdf(secret, T, 'hariai-pairkey'), undefined);
  }

  async function pairWith({ host: h, port: p, promptCode, onCode, timeoutMs = 120000, peerRole }) {
    requireEnabled();
    if (peerRole !== undefined && !roles.ROLES.includes(peerRole)) throw new Error('bad_role');
    const crypto = require('node:crypto');
    const conn = await connect(h, p);
    try {
      const eph = C.newEphemeral(); const nI = crypto.randomBytes(16);
      const v2 = protocolVersion >= 2;
      await conn.sendJSON(v2 ? { t: 'pair-commit', v: 2, c: b64(C.sha256(eph.pub, nI)) } : { t: 'pair-commit', c: b64(C.sha256(eph.pub, nI)) });
      const r = await conn.recvJSON(10000);
      let ephR; let nR; let proto = 1;
      if (v2 && r.t === 'pair-commit-r' && r.v === 2) {
        // v2: the peer committed too. Nothing may be waiting before we reveal.
        const cR = unb64(r.c, 32);
        if (pendingFrames(conn)) throw new Error('reveal arrived before ours');
        await conn.sendJSON({ t: 'pair-i', eph: b64(eph.pub), n: b64(nI) });
        const rv = await conn.recvJSON(10000);
        if (rv.t !== 'pair-r') throw new Error('bad pair message');
        ephR = unb64(rv.eph, 32); nR = unb64(rv.n, 16);
        if (!C.safeEqual(pairCommit('hariai-pair2-R', ephR, nR), cR)) throw new Error('commitment mismatch');
        proto = 2;
      } else {
        // A v1 peer answers with its reveal at once (it does not commit). Allowed unless this device requires v2.
        if (r.t !== 'pair-r' || requireV2Pairing) throw new Error('bad pair reply');
        if (v2 && r.max === 2) throw new Error('downgrade refused: both devices speak v2');
        ephR = unb64(r.eph, 32); nR = unb64(r.n, 16);
        await conn.sendJSON({ t: 'pair-i', eph: b64(eph.pub), n: b64(nI) });
      }
      const T = Buffer.concat([eph.pub, nI, ephR, nR]);
      const secret = C.dh(eph.privateKey, ephR);
      const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from(proto === 2 ? 'pair2' : 'pair'), T]));
      const ch = new C.SecureChannel(conn, keys.i2r, keys.r2i);
      const sas = C.sasFromTranscript(T, proto);
      if (typeof onCode === 'function') onCode(sas); // show this device's digits too, so the other person can confirm them
      const typed = String(await promptCode());
      if (!C.safeEqual(Buffer.from(typed), Buffer.from(sas))) throw new Error('code mismatch: pairing aborted (possible interception)');
      // Joining a device that was already set up: with the role on auto, this one becomes a satellite, but only once pairing has worked
      // (and never when the person said the other device is a satellite, i.e. this one is the hub).
      const becomeSatellite = store.data.role.setting === 'auto' && !store.listPeers().length && peerRole !== 'satellite' && (peerRole === 'hub' || roleFromName() === null);
      await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name });
      const done = await ch.recv(timeoutMs);
      if (done.t !== 'pair-ok' || !isId(done.id)) throw new Error('bad pair-ok');
      const pairKey = C.hkdf(secret, T, proto === 2 ? 'hariai-pairkey/2' : 'hariai-pairkey');
      store.addPeer({ id: done.id, name: cleanName(done.name), pairKey: b64(pairKey), host: h, port: p, pairedAt: new Date().toISOString(), pending: null, role: recordedPeerRole(peerRole), proto: proto === 2 ? 2 : undefined });
      if (becomeSatellite) { store.data.role.auto = 'satellite'; store._save(); }
      return { id: done.id, name: cleanName(done.name) };
    } finally { conn.close(); }
  }

  // ---------- listener ----------
  const perSource = new Map();
  async function onConnection(sock) {
    const src = unmap(sock.remoteAddress);
    if (active >= 8 || (perSource.get(src) || 0) >= 3) return sock.destroy(); // a quiet stranger cannot hold every slot
    active++; perSource.set(src, (perSource.get(src) || 0) + 1);
    const conn = new C.Conn(sock);
    sock.setNoDelay(true);
    try {
      if (boundTailscale && !ts.isTailscaleIp(unmap(sock.remoteAddress))) return; // tailnet peers only
      if (boundLan && !isPrivateLan(sock.remoteAddress)) return;                  // private LAN peers only
      const first = await conn.recvJSON(3000); // a real peer says hello at once
      if (first.t === 'pair-commit') await handlePair(conn, first);
      else if (first.t === 'hello') await handleSync(conn, first);
    } catch { /* bad or unauthenticated peer: drop silently */ } finally { active--; const n = (perSource.get(src) || 1) - 1; if (n) perSource.set(src, n); else perSource.delete(src); conn.close(); }
  }

  return {
    store,
    _facts: facts, _tombs: tombs, // test hooks
    get deviceId() { return store.self.id; },
    get deviceName() { return store.self.name; },
    get port() { return server ? server.address().port : null; },
    _address() { return server ? server.address() : null; },
    get enabled() { return isEnabled; },
    get extensions() { return extensions; },
    enable() { isEnabled = true; },
    disable() { isEnabled = false; closePairing(); return this.stop(); },
    async start() {
      requireEnabled();
      if (server) return server.address().port; // already listening: never a second, unclosable listener
      let bindHost = explicitHost;
      boundTailscale = false; boundLan = false;
      if (!bindHost) {
        if (transport === 'lan') {
          // LAN mode binds the private LAN address only, never 0.0.0.0 / ::
          const ips = lanIps();
          if (!ips.length) throw new Error('no_lan_address');
          bindHost = ips[0]; boundLan = true;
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
    openPairing, closePairing, pairWith, syncWith, queryCaps, askHomeBrain,
    listPeers: () => store.listPeers(),
    // Unpairing a satellite from its hub moves the satellite's cache to Trash. With extensions, unpairing a satellite
    // from the hub queues a wipe notice, delivered now if the satellite is reachable, otherwise on its next contact.
    // Without extensions (spec 1) unpairing only deletes this device's pair key.
    async unpair(id) {
      const peer = store.getPeer(id);
      if (!peer) return { removed: false, wipe: null, done: Promise.resolve([]) };
      const me = role();
      let localWipe = false;
      if (me === 'satellite' && peer.role === 'hub') { await wipeLocal(); localWipe = true; }
      const notice = extFor(peer) ? (me === 'hub' && peer.role === 'satellite' ? 'wipe' : 'unpair') : null;
      let done = Promise.resolve([]);
      // A wipe stays queued even with no address (delivered when that device next connects); an unpair notice needs an address.
      if (notice === 'wipe' || (notice && peer.host && peer.port)) {
        store.setPending(id, notice);
        if (isEnabled) done = flushPendingWipes();
      } else store.removePeer(id);
      return { removed: true, wipe: notice === 'wipe' ? 'queued' : (localWipe ? 'local' : null), done };
    },
    flushPendingWipes,
    // Queued wipe/unpair notices. A wipe for a device with no known address stays queued until it is delivered or the person
    // cancels it here (Settings); nothing expires it.
    pendingNotices: () => store.pendingList(),
    cancelPending(id) { const p = store.data.peers[id]; if (!p || !p.pending) return false; store.removePeer(id); return true; },
    get protocolVersion() { return protocolVersion; },
    peerProtocol: (id) => { const p = store.getPeer(id); return p ? negotiated(p) : null; },
    forgetAll() { closePairing(); convo.wipe(); convo.setOptIn(false); facts.facts.clear(); facts.tombs.clear(); facts.save(); versions.m = {}; versions.save(); store.forgetAll(); tombs.s = { notes: {}, memory: {}, seenNotes: {}, seenFacts: [], trashFacts: [] }; tombs.save(); },
    // ---- handoff: shared conversation ----
    handoff: {
      get enabled() { return convo.optIn; },
      setEnabled(on) { convo.setOptIn(on); },
      // Record a message written on this device and push it to every opted-in peer. pressed: the person pressed to talk HERE.
      async send(threadId, { role: r, text, pressed = false }) {
        requireEnabled();
        const m = convo.append(threadId, { role: r, text, pressed });
        if (!convo.optIn) return { msg: m, results: [] };
        const results = await Promise.all(handoffPeers().map((p) => handoffTo(p, { t: 'convo-push', thread: threadId, msgs: [m] })));
        return { msg: m, results };
      },
      thread: (id) => convo.thread(id),
      // "Continue from <device>": threads whose latest message came from another device.
      continueList: () => convo.continueList((id) => { const p = store.getPeer(id); return p ? p.name : id; }),
      shouldSpeak: (msgId) => convo.shouldSpeak(msgId, !!gameMode()),
      // Wipe the conversations here; with alsoPeers, ask opted-in peers to wipe theirs too.
      async wipe({ alsoPeers = false } = {}) {
        convo.wipe();
        if (!alsoPeers || !isEnabled) return [];
        return Promise.all(handoffPeers().map((p) => handoffTo(p, { t: 'convo-wipe' })));
      },
    },
    // ---- roles, capabilities, deletes ----
    get role() { return role(); },
    get keyStorage() { return store.keyStorage; },
    setRole(r) {
      if (!roles.SETTINGS.includes(r)) throw new Error('bad_role');
      store.data.role.setting = r; store._save();
      return role();
    },
    // The person changes the role they recorded for a paired device. Never called from a message.
    setPeerRole(id, r) {
      if (!roles.ROLES.includes(r) || !store.getPeer(id)) throw new Error('bad_role');
      store.touchPeer(id, { role: r });
    },
    get hubConflict() { return role() === 'hub' && store.listPeers().some((p) => p.role === 'hub'); },
    async capabilities() {
      let tsUp;
      try { tsUp = (await ts.getStatus(tailscale)).running; } catch { tsUp = false; }
      const model = provider ? true : probes.model && probes.model();
      return roles.describeCapabilities({ role: role(), have: { tailscale: tsUp, model, voice: probes.voice && probes.voice() }, peers: store.listPeers() });
    },
    // Local delete helpers: the item goes to Trash and a tombstone is recorded so the delete propagates.
    deleteNote(rel) {
      const abs = safeRelPath(rel) && resolveNote(notesDir, rel);
      if (!abs) return false;
      tombs.markNoteDeleted(rel, notesSync.sha(fs.readFileSync(abs)));
      tombs.trashNote(notesDir, rel); tombs.save();
      return true;
    },
    deleteMemoryFact(fact) {
      const k = factKey({ fact });
      const text = readMemory();
      const hit = parseMemory(text).entries.find((e) => factKey(e) === k);
      if (!hit) return false;
      const { text: next } = mergeMemoryDetailed(text, '', { [k]: { d: Date.now() + 86400000 * 2, r: 0 } });
      writeMemory(next); tombs.trashFact(hit); tombs.markFactDeleted(k); tombs.save();
      return true;
    },
    listTrash: () => tombs.listTrash(),
    restoreNote: (rel, deletedAt) => tombs.restoreNote(notesDir, rel, deletedAt),
    restoreMemoryFact(fact) {
      const k = factKey({ fact });
      const i = tombs.s.trashFacts.findIndex((f) => factKey(f) === k);
      if (i < 0) return false;
      const [e] = tombs.s.trashFacts.splice(i, 1);
      const cur = readMemory();
      writeMemory(mergeMemoryDetailed(cur, `- ${e.fact} (source: ${e.source}, date: ${e.date})\n`, {}).text);
      tombs.revoke('memory', k); tombs.save();
      return true;
    },
    announce: (o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.announce({ id: store.self.id, name: store.self.name, port: server.address().port }, o); },
    scan: (ms, o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.scan(ms, { ignoreId: store.self.id, ...o }); },
  };
}

module.exports = { createSyncService, DEFAULT_ALLOWLIST, isPrivateLan, looksLikeMassDelete, WIPE_ACK_MS, PROTOCOL_VERSION };
