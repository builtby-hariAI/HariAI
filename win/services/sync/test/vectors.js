// Built by Hari - MIT License
'use strict';
// Cross-language vectors. build() is deterministic and is generated from the Node implementation; the JSON files it
// writes (see ../tools/gen-vectors.js) are read by the Swift tests (HariAICoreTests/Vectors/*.json), and by
// cross-language.test.js, which fails if the committed files drift from what this code produces.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('../crypto');
const roles = require('../roles');
const brain = require('../brain');
const hlc = require('../hlc');
const { Tombstones, MAX_PER_MESSAGE } = require('../tombstones');
const { mergeMemoryDetailed, factKey } = require('../memory-merge');
const { looksLikeMassDelete, createSyncService } = require('..');
const { createMockProvider } = require('../brain');

const NOW = 1800000000000; // fixed clock for tombstone cases
const hex = (b) => Buffer.from(b).toString('hex');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function tombCases() {
  const run = (name, local, remote) => {
    const t = new Tombstones(tmp('vec-tomb-'), () => NOW);
    for (const [k, v] of Object.entries(local.notes || {})) t.s.notes[k] = { ...v };
    for (const [k, v] of Object.entries(local.memory || {})) t.s.memory[k] = { ...v };
    t.mergeIn(remote);
    return { name, now: NOW, local, remote, expect: { notes: t.s.notes, memory: t.s.memory } };
  };
  const h = 'ab'.repeat(32);
  const cases = [
    run('valid entries, fractional ms floored, bad hash dropped', {}, { notes: { 'a.md': { d: 1000.9, r: 0, h }, 'b.md': { d: 5, r: 0, h: 'zz' } }, memory: { 'likes tea': { d: 7, r: 9 } } }),
    run('unsafe note paths and bad fact keys rejected', {}, { notes: { '../evil.md': { d: 1, r: 0 }, '/abs.md': { d: 1, r: 0 }, 'ok.md': { d: 'x' } }, memory: { '': { d: 1 }, ['k'.repeat(601)]: { d: 1 } } }),
    run('clock horizon is now + 24h inclusive', {}, { notes: { 'in.md': { d: NOW + 86400000, r: 0 }, 'out.md': { d: NOW + 86400001, r: 0 } }, memory: {} }),
    run('merge keeps the larger d, the larger r, and fills a missing hash', { notes: { 'a.md': { d: 100, r: 0, h: '' } } }, { notes: { 'a.md': { d: 200, r: 150, h } }, memory: {} }),
    run('an older remote delete does not move d back', { notes: { 'a.md': { d: 300, r: 0, h } } }, { notes: { 'a.md': { d: 200, r: 250 } }, memory: {} }),
  ];
  // Per-message cap: at most 500 entries examined, notes first then facts, each in UTF-16 code unit key order.
  const notes = {};
  for (let i = 1; i <= 250; i++) notes[`A${String(i).padStart(4, '0')}.md`] = { d: 10, r: 0 };
  for (let i = 1; i <= 255; i++) notes[`a${String(i).padStart(4, '0')}.md`] = { d: 10, r: 0 };
  const capped = run('cap: 500 per message, code-unit order (upper case sorts before lower case)', {}, { notes, memory: { 'a fact': { d: 10, r: 0 } } });
  const keys = Object.keys(capped.expect.notes).sort();
  cases.push({ name: capped.name, now: NOW, generated: { notes: { upper: { prefix: 'A', from: 1, to: 250 }, lower: { prefix: 'a', from: 1, to: 255 }, suffix: '.md', width: 4, d: 10, r: 0 }, memory: { 'a fact': { d: 10, r: 0 } } },
    expect: { maxPerMessage: MAX_PER_MESSAGE, noteCount: keys.length, memoryCount: Object.keys(capped.expect.memory).length, lastAcceptedNote: keys[keys.length - 1], firstRejectedNote: 'a0251.md' } });
  return cases;
}

const memL = '# notes header\n- likes tea (source: owner, date: 2026-11-01)\n- Walks daily (source: local, date: 2026-11-05)\n- same fact (source: claude, date: 2026-11-10)\n';
const memR = '- Likes  TEA (source: claude, date: 2026-11-20)\n- Same fact (source: owner, date: 2026-11-10)\n- new one (source: local, date: 2026-11-21)\n- gone (source: owner, date: 2026-10-01)\n';
function memoryCases() {
  const d = (s) => Date.parse(s);
  const mk = (name, local, remote, tombs) => {
    const r = mergeMemoryDetailed(local, remote, tombs);
    return { name, local, remote, tombs, expect: { text: r.text, removed: r.removed.map((e) => factKey(e)), revived: r.revived } };
  };
  return [
    mk('no tombstones', memL, memR, {}),
    mk('active tombstone removes a fact dated on or before the delete day', memL, memR, { 'likes tea': { d: d('2026-11-25T12:00:00Z'), r: 0 }, gone: { d: d('2026-10-01T08:00:00Z'), r: 0 } }),
    mk('a later-dated re-add wins and is reported as revived', memL, memR, { 'new one': { d: d('2026-11-10T12:00:00Z'), r: 0 } }),
    mk('a revoked tombstone (r >= d) does nothing', memL, memR, { 'likes tea': { d: d('2026-11-25T12:00:00Z'), r: d('2026-11-26T12:00:00Z') } }),
    { name: 'fact keys', keys: [' Likes   TEA ', 'a\tb', 'ÄB'].map((f) => ({ fact: f, key: factKey({ fact: f }) })) },
  ];
}

function brainCases() {
  const ok = { messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 };
  const big = 'x'.repeat(700 * 1024);
  const many = Array.from({ length: 201 }, () => ({ role: 'user', content: 'a' }));
  const cases = [
    ['minimal request', ok],
    ['string content and text blocks join', { messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }], max_tokens: 1, system: 's', stream: false }],
    ['system role is not allowed in messages', { messages: [{ role: 'system', content: 'x' }], max_tokens: 1 }],
    ['non-text block rejected', { messages: [{ role: 'user', content: [{ type: 'image' }] }], max_tokens: 1 }],
    ['empty messages', { messages: [], max_tokens: 1 }],
    ['201 messages is too_large', { messages: many, max_tokens: 1 }],
    ['200 messages is fine', { messages: many.slice(0, 200), max_tokens: 1 }],
    ['two 700 KiB messages exceed 1 MiB', { messages: [{ role: 'user', content: big }, { role: 'user', content: big }], max_tokens: 1 }],
    ['max_tokens 0', { messages: ok.messages, max_tokens: 0 }],
    ['max_tokens 32768 ok', { messages: ok.messages, max_tokens: 32768 }],
    ['max_tokens 32769', { messages: ok.messages, max_tokens: 32769 }],
    ['max_tokens fractional', { messages: ok.messages, max_tokens: 1.5 }],
    ['max_tokens missing', { messages: ok.messages }],
    ['system too long', { messages: ok.messages, max_tokens: 1, system: 's'.repeat(100001) }],
  ];
  return cases.map(([name, msg]) => {
    const r = brain.parseRequest(msg);
    // Big inputs are stored as a recipe. Every other field of the request (system, stream, ...) is kept, so no case loses an input.
    const { messages: _m, ...rest } = msg;
    if (typeof rest.system === 'string' && rest.system.length > 1000) rest.systemGenerated = { char: rest.system[0], count: rest.system.length }, delete rest.system;
    const input = msg.messages && msg.messages.length > 5 ? { messagesGenerated: { count: msg.messages.length, role: 'user', content: msg.messages[0].content }, ...rest }
      : (JSON.stringify(msg).length > 5000 ? { messagesGenerated: { count: msg.messages.length, role: 'user', contentBytes: msg.messages[0].content.length }, ...rest }
        : (rest.systemGenerated ? { messages: msg.messages, ...rest } : msg));
    return { name, input, expect: r.ok ? { ok: true, req: r.req } : { ok: false, code: r.code } };
  });
}

// Drive real sessions and record every encrypted-channel message (before encryption), so the vectors are the actual wire.
async function liveScenarios() {
  const orig = C.SecureChannel.prototype.send;
  let rec = null;
  C.SecureChannel.prototype.send = function send(o) { if (rec) rec.push(JSON.parse(JSON.stringify(o))); return orig.call(this, o); };
  const made = [];
  const device = (name, extra = {}) => {
    const dir = tmp(`vec-${name}-`);
    const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
    const memoryPath = path.join(dir, 'memory.md');
    const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled: true, protocolVersion: 1,
      settings: { allowlist: ['theme'], get: () => ({ theme: { value: 'dark', updatedAt: 1700000000000 } }), apply: () => {} }, ...extra });
    made.push(svc);
    return { svc, dir, notesDir, memoryPath };
  };
  const pair = async (A, B) => {
    await A.svc.start();
    let setCode; const codeP = new Promise((r) => (setCode = r));
    let setInit; const initP = new Promise((r) => (setInit = r));
    A.svc.openPairing({ peerRole: 'satellite', onCode: setCode, approve: async () => initP });
    await B.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP });
  };
  const seed = (d) => {
    fs.writeFileSync(d.memoryPath, '- likes tea (source: owner, date: 2026-11-01)\n');
    const f = path.join(d.notesDir, 'a.md'); fs.writeFileSync(f, 'hello'); fs.utimesSync(f, new Date(1800000000000), new Date(1800000000000));
  };
  const record = async (fn) => { rec = []; try { await fn(); return rec; } finally { rec = null; } };
  const out = {};
  try {
    for (const ext of [false, true]) {
      const clock = () => 1800000005000;
      const H = device('H', { extensions: ext, now: clock }); const S = device('S', { extensions: ext, now: clock });
      await pair(H, S); seed(H);
      out[ext ? 'sync_extensions' : 'sync_spec1'] = await record(() => S.svc.syncWith(H.svc.deviceId));
      if (ext) {
        fs.rmSync(path.join(H.notesDir, 'a.md'));
        out.sync_extensions_tombstone = await record(() => S.svc.syncWith(H.svc.deviceId)); // H has not announced yet; then H announces
        out.sync_extensions_tombstone = out.sync_extensions_tombstone.concat(await record(() => S.svc.syncWith(H.svc.deviceId)));
      }
    }
    const H = device('H', { provider: createMockProvider({ reply: () => 'one two' }), probes: { voice: () => true }, appVersion: '0.1.0' }); const S = device('S');
    await pair(H, S);
    out.caps = await record(() => S.svc.queryCaps(H.svc.deviceId));
    out.brain = await record(() => S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }], null, { id: 'r1', maxTokens: 256, system: 'be brief' }));
    const G = device('G', { provider: createMockProvider(), gameMode: () => true }); const S2 = device('S2');
    await pair(G, S2);
    out.caps_game_mode = await record(() => S2.svc.queryCaps(G.svc.deviceId));
    out.brain_game_mode = await record(() => S2.svc.askHomeBrain(G.svc.deviceId, [{ role: 'user', content: 'hi' }], null, { id: 'r2' }).catch(() => {}));
    const W = device('W', { extensions: true }); const WS = device('WS', { extensions: true, confirmWipe: async () => true });
    await pair(W, WS); await WS.svc.start();
    W.svc.store.touchPeer(WS.svc.deviceId, { host: '127.0.0.1', port: WS.svc.port });
    out.wipe = await record(async () => { const r = await W.svc.unpair(WS.svc.deviceId); await r.done; });
  } finally {
    C.SecureChannel.prototype.send = orig;
    for (const s of made) await s.stop();
  }
  return out;
}

function pairingFixture() {
  const privA = Buffer.from('0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', 'hex');
  const A = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), privA]), format: 'der', type: 'pkcs8' });
  const pubA = A.export({ format: 'der', type: 'spki' }).subarray(-32);
  const nI = Buffer.from('0708090a0b0c0d0e0f10111213141516', 'hex');
  return {
    description: 'Commit-then-reveal pairing. The initiator commits first, the responder reveals its share next, then the initiator reveals. ' +
      'Order of plaintext messages: pair-commit (I) -> pair-r (R) -> pair-i (I). The responder verifies sha256(eph_I || n_I) == c before it uses the share. ' +
      'Each pairing window allows exactly one attempt. SAS = first 6 digits of the transcript hash; both people type the digits shown on the OTHER device.',
    order: ['pair-commit', 'pair-r', 'pair-i'],
    commit: { ephI: hex(pubA), nI: hex(nI), c: hex(C.sha256(pubA, nI)) },
    commitInput: 'eph_I (32 bytes) || n_I (16 bytes), hashed with sha256, base64 in the pair-commit field "c"',
  };
}


// ---------------- protocol v2 vectors ----------------
const { FactStore, derivedId } = require('../memory-v2');
const { tombItems, tombPage, PAGE_SIZE, MAX_PAGES } = require('../tombstones');
const notesSyncV = require('../notes-sync');

const ID_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAA'; const ID_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBB'; const ID_C = 'CCCCCCCCCCCCCCCCCCCCCCCCCC';
const st = (ms, c, node = 'aaaaaaaa') => hlc.fmt(NOW - ms, c, node);
function memoryV2Cases() {
  const fact = (id, text, stamp, anc = [], date = '2026-11-01', source = 'owner') => ({ id, fact: text, source, date, hlc: stamp, anc });
  const run = (name, local, remote, tombsLocal, tombsRemote, localText = '', remoteOther = []) => {
    const f = new FactStore(tmp('vec-fs-'), 'aaaaaaaa', () => NOW);
    for (const x of local) f.facts.set(x.id, { ...x });
    for (const t of tombsLocal) f.tombs.set(t.id, t.hlc);
    const r = f.merge(localText, remote, remoteOther, tombsRemote);
    return { name, now: NOW, local, remote, localTombs: tombsLocal, remoteTombs: tombsRemote, localText, remoteOther,
      expect: { text: r.text, removed: r.removed.map((x) => x.id), conflicts: r.conflicts, facts: f.exportFacts(), tombs: f.exportTombs() } };
  };
  const t1 = st(5000, 0); const t2 = st(4000, 0); const t3 = st(3000, 0); const t4 = st(2000, 0);
  return [
    run('union by id', [fact(ID_A, 'likes tea', t1)], [fact(ID_B, 'has a dog', t1, [], '2026-11-02')], [], []),
    run('an edit that descends from the local version wins (newer stamp, ancestor listed)', [fact(ID_A, 'likes tea', t1)], [fact(ID_A, 'likes green tea', t2, [t1])], [], []),
    run('an older version arriving late loses', [fact(ID_A, 'likes green tea', t2, [t1])], [fact(ID_A, 'likes tea', t1)], [], []),
    run('concurrent edits keep both: the newer keeps the id, the other gets the derived id', [fact(ID_A, 'likes strong tea', t3, [t1])], [fact(ID_A, 'likes weak tea', t2, [t1])], [], []),
    run('a tombstone not older than the fact deletes it (and the fact is reported removed)', [fact(ID_A, 'likes tea', t1)], [], [], [{ id: ID_A, hlc: t2 }]),
    run('a tombstone with an equal stamp deletes too', [fact(ID_A, 'likes tea', t2)], [], [], [{ id: ID_A, hlc: t2 }]),
    run('an edit made after the delete wins and drops the tombstone', [fact(ID_A, 'likes tea', t1)], [fact(ID_A, 'likes tea a lot', t4, [t1])], [{ id: ID_A, hlc: t2 }], []),
    run('same text under two ids: the smaller id stays', [fact(ID_B, 'likes tea', t1)], [fact(ID_A, 'Likes  Tea', t2)], [], []),
    run('tombstones older than 90 days are dropped', [], [], [{ id: ID_C, hlc: hlc.fmt(NOW - 91 * 86400000, 0, 'aaaaaaaa') }], [{ id: ID_B, hlc: hlc.fmt(NOW - 89 * 86400000, 0, 'aaaaaaaa') }]),
    run('invalid facts are ignored (bad id, newline, far-future stamp, unknown source)', [], [fact('short', 'x', t1), fact(ID_A, 'a\nb', t1), fact(ID_B, 'later', hlc.fmt(NOW + 2 * 86400000, 0, 'aaaaaaaa')), { ...fact(ID_C, 'y', t1), source: 'root' }], [], []),
    run('header lines are unioned and sorted by UTF-8 bytes, then the facts', [], [fact(ID_A, 'likes tea', t1)], [], [], '# b header\n', ['# a header']),
  ];
}
function tombPagingV2() {
  const mk = (n, m) => tombItems(Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${String(i).padStart(5, '0')}.md`, { d: 5, r: 0, h: '' }])),
    Array.from({ length: m }, (_, i) => ({ id: derivedId(ID_A, String(i)), hlc: st(1000, 0) })));
  const rows = [[0, 0], [1, 0], [250, 250], [700, 534], [1000, 0], [1001, 0]].map(([n, m]) => {
    const items = mk(n, m); const pages = []; let cursor = null;
    for (;;) { const pg = tombPage(items, cursor); pages.push({ cursor, count: pg.tombs.length, next: pg.next, first: pg.tombs[0] || null }); if (!pg.next) break; cursor = pg.next; }
    return { notes: n, memory: m, total: items.length, pages };
  });
  return { pageSize: PAGE_SIZE, maxPages: MAX_PAGES, order: 'notes by path (UTF-16 code units in Node; compare UTF-8 bytes on Swift: identical for the ASCII paths here), then memory by id', cases: rows };
}
function notesV2Cases() {
  const dir = tmp('vec-nv-'); const self = 'a'.repeat(32); const peer = 'b'.repeat(32);
  const v = new notesSyncV.NoteVersions(path.join(dir, 'vv.json'));
  const steps = [];
  const cur = (rel, h, baseHash) => { const r = v.current(rel, h, self, baseHash); steps.push({ rel, h, baseHash: baseHash || null, vv: r }); };
  cur('a.md', 'h1'); cur('a.md', 'h1'); cur('a.md', 'h2'); cur('b.md', 'h9', 'h9'); cur('c.md', 'h3', 'other');
  const plan = [
    ['peer has a new file', {}, { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [peer]: 1 } } }],
    ['same content: nothing to fetch', { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [self]: 1 } } }, { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [peer]: 1 } } }],
    ['peer newer: fetch', { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [self]: 1 } } }, { 'a.md': { h: 'y'.repeat(64), m: 2, s: 1, vv: { [self]: 1, [peer]: 1 } } }],
    ['we are newer: the peer fetches', { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [self]: 2 } } }, { 'a.md': { h: 'y'.repeat(64), m: 2, s: 1, vv: { [self]: 1 } } }],
    ['concurrent: fetch, then a conflict copy', { 'a.md': { h: 'x'.repeat(64), m: 1, s: 1, vv: { [self]: 1 } } }, { 'a.md': { h: 'y'.repeat(64), m: 2, s: 1, vv: { [peer]: 1 } } }],
  ].map(([name, local, remote]) => ({ name, local, remote, want: notesSyncV.planWantsV2(local, remote) }));
  return { selfId: self, peerId: peer, current: steps, plan,
    conflictName: notesSyncV.conflictName('dir/a.md', 'My Phone!', Date.UTC(2026, 10, 30, 12, 34, 56)),
    conflictRule: 'name (conflict <device name, [^A-Za-z0-9_-] -> _, max 30> <UTC YYYYMMDD-HHMMSS of the losing version\'s mtime>).<ext>; the loser by mtime (then larger hash) is the one renamed; the winner keeps the path with the merged vector; the copy takes the loser\'s vector.' };
}
// Real v2 sessions: the key set of every message, in send order (values are random or clock based, shapes are not).
async function liveShapesV2() {
  const orig = C.SecureChannel.prototype.send; const origPlain = C.Conn.prototype.sendJSON;
  let rec = null;
  C.SecureChannel.prototype.send = function send(o) { if (rec) rec.push(o); return orig.call(this, o); };
  C.Conn.prototype.sendJSON = function sendJSON(o) { if (rec) rec.push(o); return origPlain.call(this, o); };
  const made = [];
  const device = (name, extra = {}) => {
    const dir = tmp(`vec2-${name}-`); const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
    const memoryPath = path.join(dir, 'memory.md');
    const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled: true, now: () => NOW,
      settings: { allowlist: ['theme'], get: () => ({ theme: { value: 'dark', updatedAt: 1700000000000 } }), apply: () => {} }, ...extra });
    made.push(svc); return { svc, dir, notesDir, memoryPath };
  };
  const keys = (m) => Object.keys(m).sort().join(',');
  const out = {};
  try {
    const H = device('H', { provider: createMockProvider({ reply: () => 'one two' }) }); const S = device('S');
    await H.svc.start();
    let setCode; const codeP = new Promise((r) => (setCode = r)); let setInit; const initP = new Promise((r) => (setInit = r));
    H.svc.openPairing({ peerRole: 'satellite', onCode: setCode, approve: async () => initP });
    rec = [];
    await S.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: H.svc.port, onCode: setInit, promptCode: () => codeP });
    out.pairing_v2 = rec.map((m) => ({ t: m.t, keys: keys(m) })); rec = null;
    fs.writeFileSync(H.memoryPath, '- likes tea (source: owner, date: 2026-11-01)\n');
    fs.writeFileSync(path.join(H.notesDir, 'a.md'), 'hello');
    rec = []; await S.svc.syncWith(H.svc.deviceId); out.sync_v2 = rec.map((m) => ({ t: m.t, keys: keys(m) })); rec = null;
    rec = []; await S.svc.queryCaps(H.svc.deviceId); out.caps_v2 = rec.map((m) => ({ t: m.t, keys: keys(m), ...(m.t === 'caps-r' ? { protocolVersion: m.protocolVersion } : {}) })); rec = null;
    fs.rmSync(path.join(H.notesDir, 'a.md'));
    rec = []; await S.svc.syncWith(H.svc.deviceId); await S.svc.syncWith(H.svc.deviceId);
    out.sync_v2_tombstone = rec.filter((m) => m.tombs && m.tombs.length).map((m) => ({ t: m.t, keys: keys(m), tombKinds: [...new Set(m.tombs.map((x) => x.k + ':' + Object.keys(x).sort().join('')))] })); rec = null;
  } finally {
    C.SecureChannel.prototype.send = orig; C.Conn.prototype.sendJSON = origPlain;
    for (const s of made) await s.stop();
  }
  return out;
}
// Pairing negotiation (docs/proposals/sync-protocol-v2.md section 2): which plaintext frames each combination produces. Recorded from real runs.
async function pairingNegotiation() {
  const origP = C.Conn.prototype.sendJSON;
  let rec = null; const made = [];
  C.Conn.prototype.sendJSON = function sendJSON(o) { if (rec) rec.push(o); return origP.call(this, o); };
  const dev = (name, extra) => {
    const dir = tmp(`vec2n-${name}-`); const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
    const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath: path.join(dir, 'memory.md'), notesDir, host: '127.0.0.1', enabled: true, now: () => NOW,
      settings: { allowlist: ['theme'], get: () => ({}), apply: () => {} }, ...extra });
    made.push(svc); return svc;
  };
  const shape = (m) => ({ t: m.t, keys: Object.keys(m).sort().join(','), ...(m.v !== undefined ? { v: m.v } : {}), ...(m.max !== undefined ? { max: m.max } : {}) });
  const out = [];
  try {
    for (const [name, initV, respV, requireV2] of [['v2 initiator, v2 responder', 2, 2, false], ['v2 initiator, v1 responder (falls back, no restart)', 2, 1, false], ['v1 initiator, v2 responder', 1, 2, false], ['v1 initiator, v1 responder', 1, 1, false]]) {
      const R = dev('R', { protocolVersion: respV }); const I = dev('I', { protocolVersion: initV, requireV2Pairing: requireV2 });
      await R.start();
      let setCode; const codeP = new Promise((r) => (setCode = r)); let setInit; const initP = new Promise((r) => (setInit = r));
      R.openPairing({ onCode: setCode, approve: async () => initP });
      rec = [];
      await I.pairWith({ host: '127.0.0.1', port: R.port, onCode: setInit, promptCode: () => codeP });
      const plain = rec.filter((m) => /^pair-(commit|commit-r|i|r)$/.test(m.t)).map(shape); rec = null;
      out.push({ name, initiatorVersion: initV, responderVersion: respV, outcome: 'paired', agreed: Math.min(initV, respV), plain });
    }
    // downgrade refused: a v2 responder marks the v1-style reveal max:2; a v2 initiator that gets it aborts before revealing
    const R = dev('R', { protocolVersion: 2 }); await R.start();
    R.openPairing({ onCode: () => {}, approve: async () => '000000' });
    rec = [];
    const sock = require('node:net').connect({ host: '127.0.0.1', port: R.port }); await new Promise((r) => sock.once('connect', r));
    const conn = new C.Conn(sock);
    const e = C.newEphemeral(); await conn.sendJSON({ t: 'pair-commit', c: C.sha256(e.pub, Buffer.alloc(16, 3)).toString('base64') });
    await conn.recvJSON(5000); conn.close();
    out.push({ name: 'announcement stripped: v2 responder answers v1-style and marks max:2', plain: rec.filter((m) => m.t === 'pair-r').map(shape), initiatorRule: 'a v2 initiator that receives pair-r with max:2 aborts with "downgrade refused" before it reveals (also with requireV2Pairing: any pair-r aborts)' });
    rec = null;
  } finally { C.Conn.prototype.sendJSON = origP; for (const s of made) await s.stop(); }
  return out;
}
const brainNullId = () => {
  const sent = [];
  const ch = { send: async (m) => { sent.push(m); }, recv: async () => { throw new Error('closed'); } };
  const ctx = { provider: createMockProvider(), appOpen: () => true, gameMode: () => false, busy: false };
  const cases = [{ name: 'missing id', req: { t: 'brain-req', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } }, { name: 'id with a space', req: { t: 'brain-req', id: 'a b', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } }, { name: 'id is not a string', req: { t: 'brain-req', id: 7, messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } }];
  return (async () => {
    const rows = [];
    for (const c of cases) { sent.length = 0; await brain.serve(ch, c.req, { ...ctx, v2: true }); rows.push({ ...c, v2Reply: sent[0] }); sent.length = 0; await brain.serve(ch, c.req, ctx); rows[rows.length - 1].v1Reply = sent[0]; }
    return rows;
  })();
};
async function buildV2() {
  return {
    'memory-v2.json': { spec: 2, note: 'Merge by fact id with HLC stamps. Stamp order is plain string order. Concurrent = neither version lists the other\'s stamp (own stamp or anc, at most 8 ancestors, newest first). Derived id for the losing concurrent version = base32(sha256("hariai-fact-conflict\\0" + id + "\\0" + loserStamp)[0..16]) (RFC 4648, no padding, 26 chars).',
      idPattern: '^[A-Z2-7]{26}$', tombstoneTtlDays: 90, maxFacts: 5000, maxAncestors: 8,
      derivedId: { id: ID_A, stamp: st(4000, 0), expect: derivedId(ID_A, st(4000, 0)) }, cases: memoryV2Cases() },
    'tombstones-v2.json': { spec: 2, note: 'Tombstones are paged: at most pageSize items per message, tombs_next/cursor (decimal offset) to continue with tombs-req/tombs.', ...tombPagingV2() },
    'notes-v2.json': { spec: 2, ...notesV2Cases() },
    'wire-v2.json': { spec: 2, note: 'Key sets of real v2 messages in send order. protocolVersion is announced in caps (request and answer); v2 is used only when both say 2.',
      scenarios: await liveShapesV2(), pairingNegotiation: await pairingNegotiation(), brainNullId: await brainNullId(), wipeAckMs: 120000, confirmMs: 110000 },
  };
}

async function buildV1() {
  const hubNames = ['macbook', 'mac'];
  const roleRows = [];
  for (const setting of ['auto', 'hub', 'satellite']) for (const auto of ['hub', 'satellite']) for (const name of ['Hari-MacBook', 'pixel-phone']) {
    roleRows.push({ setting, auto, deviceName: name, hubNames, role: roles.effectiveRole({ setting, auto }, name, hubNames) });
  }
  const sens = [];
  for (const me of ['hub', 'satellite']) for (const peer of ['hub', 'satellite', null]) sens.push({ me, peer, allowed: roles.sensitiveAllowed(me, peer) });
  const massDelete = [[0, 10, false], [1, 1, false], [1, 2, false], [2, 2, true], [1, 4, false], [3, 4, true], [2, 4, false], [51, 200, true], [50, 200, false], [3, 3, true], [1, 1, true]]
    .map(([gone, total, nothingLeft]) => ({ gone, total, nothingLeft, held: looksLikeMassDelete(gone, total, nothingLeft) }));
  const stamps = (() => {
    let s = { l: 0, c: 0 }; const rows = [];
    const step = (op, args, res) => { rows.push({ op, ...args, stamp: res && res[0] }); if (res) s = res[1]; };
    step('tick', { now: 1000, node: 'ab' }, hlc.tick(s, 1000, 'ab'));
    step('tick', { now: 1000, node: 'ab' }, hlc.tick(s, 1000, 'ab'));
    step('tick', { now: 900, node: 'ab' }, hlc.tick(s, 900, 'ab'));
    step('receive', { remote: hlc.fmt(1500, 7, 'cd'), now: 1000, node: 'ab' }, hlc.receive(s, hlc.fmt(1500, 7, 'cd'), 1000, 'ab'));
    step('receive', { remote: hlc.fmt(1500, 9, 'cd'), now: 1200, node: 'ab' }, hlc.receive(s, hlc.fmt(1500, 9, 'cd'), 1200, 'ab'));
    step('tick', { now: 3000, node: 'ab' }, hlc.tick(s, 3000, 'ab'));
    rows.push({ op: 'receive-too-far-ahead', remote: hlc.fmt(3000 + 86400001, 0, 'cd'), now: 3000, node: 'ab', stamp: hlc.receive(s, hlc.fmt(3000 + 86400001, 0, 'cd'), 3000, 'ab') });
    return { rows, order: [hlc.fmt(5, 0, 'aa'), hlc.fmt(5, 1, 'aa'), hlc.fmt(5, 1, 'ab'), hlc.fmt(6, 0, 'aa')] };
  })();
  const vv = [[{}, {}], [{ a: 1 }, {}], [{ a: 1 }, { a: 2 }], [{ a: 2, b: 1 }, { a: 1, b: 2 }], [{ a: 1 }, { a: 1, b: 0 }]]
    .map(([x, y]) => ({ a: x, b: y, compare: hlc.vvCompare(x, y), merge: hlc.vvMerge(x, y) }));
  return {
    'roles.json': { spec: 1, note: 'A role comes only from local records. Nothing in any message carries or changes a role.', effective: roleRows, sensitiveAllowed: sens, massDelete },
    'tombstones.json': { spec: 1, ttlMs: 90 * 24 * 3600 * 1000, maxPerMessage: MAX_PER_MESSAGE, maxTotal: 20000, mergeIn: tombCases() },
    'memory-merge.json': { spec: 1, cases: memoryCases() },
    'brain.json': { spec: 1, errorCodes: ['game_mode', 'not_open', 'no_model', 'model_unavailable', 'busy', 'bad_request', 'too_large', 'internal'], parseRequest: brainCases() },
    'pairing.json': { spec: 1, ...pairingFixture() },
    'ordering.json': { spec: 1, note: 'Hybrid logical clock and version vectors. spec 1 is last-writer-wins and does not use them; protocol v2 puts stamps on memory facts and vectors on note manifests (see memory-v2.json, notes-v2.json).', hlc: stamps, versionVectors: vv },
    'wire.json': { spec: 1, note: 'Messages recorded from real Node sessions, in send order, before encryption. extensions=false is exactly spec 1.',
      forbiddenKeys: { offer: ['role', 'caps', 'sens'], reply: ['role', 'caps', 'sens'], 'pair-ok': ['role'] },
      scenarios: await liveScenarios() },
  };
}

async function build() { return { ...(await buildV1()), ...(await buildV2()) }; }

module.exports = { build };
