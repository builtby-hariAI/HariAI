// Built by Hari - MIT License
'use strict';
// Generates HubVectors.swift from the REAL Node brain server (HariAI win/services/brain), so the Swift hub must answer
// the same way. Usage: node gen-hub-vectors.js <path to win/services/brain> > HubVectors.swift
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const brainDir = path.resolve(process.argv[2] || 'G:/Developer/Projects/_wt/hariai-int/win/services/brain');
const { createBrainServer, classifySource } = require(path.join(brainDir, 'index.js'));
const { createLimiter } = require(path.join(brainDir, 'ratelimit.js'));
const { DeviceStore } = require(path.join(brainDir, 'devices.js'));
const crypto = require('node:crypto');

const model = { name: 'mock', async *stream() { for (const t of ['Hel', 'lo', '!']) yield t; } };
const pad = (n) => 'a'.repeat(n);
const sub = (b) => (b == null ? null : b.replace(/\$PAD(\d+)/g, (_, n) => pad(Number(n))));

function request(port, step, token) {
  return new Promise((resolve, reject) => {
    const headers = { host: step.host || `127.0.0.1:${port}` };
    if (step.auth === 'valid') headers.authorization = `Bearer ${token}`;
    if (step.auth === 'bad') headers.authorization = 'Bearer notatoken_notatoken_notatoken_1234';
    const body = step.body == null ? null : Buffer.from(step.body);
    if (body) headers['content-length'] = body.length;
    const r = http.request({ host: '127.0.0.1', port, path: step.path, method: step.method, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}

const chatBody = (content = 'hi') => JSON.stringify({ messages: [{ role: 'user', content }] });
const S = (method, p, extra = {}) => ({ method, path: p, ...extra });
const chat = (extra = {}) => S('POST', '/api/chat', { auth: 'valid', body: chatBody(), ...extra });
const pairStep = (extra = {}) => S('POST', '/api/pair', { pairing: true, body: JSON.stringify({ code: '$CODE', name: 'My phone!!' }), ...extra });

const scenarios = [
  { name: 'pairing', steps: [
    S('POST', '/api/pair', { body: JSON.stringify({ code: '123456' }) }),                       // no window open
    S('POST', '/api/pair', { pairing: true, body: JSON.stringify({ code: '$WRONG' }) }),          // wrong code
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$CODE', name: 'My phone!!' }) }),     // right code, window still open
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$CODE' }) }),                          // burned
    S('POST', '/api/pair', { pairing: true, body: '{bad' }),
    S('POST', '/api/pair', { pairing: true, body: JSON.stringify({ code: '$WRONG' }) }),
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$WRONG' }) }),
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$WRONG' }) }),
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$WRONG' }) }),
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$WRONG' }) }),                         // 5th wrong burns the window
    S('POST', '/api/pair', { body: JSON.stringify({ code: '$CODE' }) }),                          // right code too late
  ] },
  { name: 'auth and status', pairFirst: 'My phone!!', steps: [
    S('GET', '/api/status'), S('GET', '/api/status', { auth: 'bad' }), S('GET', '/api/status', { auth: 'valid' }),
    S('POST', '/api/status', { auth: 'valid' }), S('GET', '/api/nope', { auth: 'valid' }), S('GET', '/api/chat', { auth: 'valid' }),
    S('GET', '/', {}),
  ] },
  { name: 'chat streams tokens', pairFirst: 'phone', steps: [chat(), chat({ body: chatBody('x'.repeat(8000)) })] },
  { name: 'chat validation', pairFirst: 'phone', steps: [
    chat({ body: '{not json' }), chat({ body: '{}' }), chat({ body: JSON.stringify({ messages: [] }) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'assistant', content: 'a' }] }) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'system', content: 'a' }, { role: 'user', content: 'b' }] }) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'user', content: 5 }] }) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'user' }] }) }),
    chat({ body: JSON.stringify({ messages: Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'a' })) }) }),
    chat({ body: JSON.stringify({ messages: Array.from({ length: 39 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'a' })) }) }),
    chat({ body: chatBody('x'.repeat(8001)) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'user', content: '$PAD70000' }] }) }),
    chat({ body: JSON.stringify({ messages: [{ role: 'user', content: 'h\u00e9llo \ud83d\ude00 "q" \\ /' }] }) }),
  ] },
  { name: 'game mode refuses', pairFirst: 'phone', steps: [
    S('GET', '/api/status', { auth: 'valid', set: { game: true } }), chat(), S('GET', '/api/status'), S('POST', '/api/pair', { body: '{}' }),
    S('GET', '/api/status', { auth: 'valid', set: { game: false } }),
  ] },
  { name: 'app closed refuses', pairFirst: 'phone', steps: [
    chat({ set: { open: false } }), S('GET', '/api/status'), S('POST', '/api/pair', { body: '{}' }), chat({ set: { open: true } }),
  ] },
  { name: 'chat rate limit 20 per minute', pairFirst: 'phone', steps: [chat({ repeat: 20 }), chat()] },
  { name: 'pair rate limit 10 per minute', steps: [S('POST', '/api/pair', { pairing: true, repeat: 10, body: JSON.stringify({ code: '$WRONG' }) }), S('POST', '/api/pair', { body: JSON.stringify({ code: '$WRONG' }) })] },
  { name: 'host allow-list', allowedHosts: ['pc.tail.ts.net'], pairFirst: 'phone', steps: [
    S('GET', '/api/status', { auth: 'valid', host: 'pc.tail.ts.net' }), S('GET', '/api/status', { auth: 'valid', host: 'pc.tail.ts.net:47822' }),
    S('GET', '/api/status', { auth: 'valid', host: 'evil.example' }),
  ] },
];

async function runScenario(sc) {
  const state = { game: false, open: true };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubvec-'));
  const srv = createBrainServer({ dataDir, model, host: '127.0.0.1', port: 0, now: () => 5000, gameMode: () => state.game, appOpen: () => state.open, allowedHosts: sc.allowedHosts || [] });
  const { port } = await srv.start();
  let token = null; let code = '000000'; let wrong = '000001';
  const out = [];
  const pairNow = async (name) => {
    const c = srv.startPairing().code;
    const r = await request(port, { method: 'POST', path: '/api/pair', body: JSON.stringify({ code: c, name }) });
    token = JSON.parse(r.text).token;
  };
  if (sc.pairFirst) await pairNow(sc.pairFirst);
  for (const step of sc.steps) {
    if (step.set) Object.assign(state, step.set);
    if (step.pairing) { code = srv.startPairing().code; wrong = code === '000000' ? '111111' : '000000'; }
    const n = step.repeat || 1;
    for (let i = 0; i < n; i++) {
      const body = sub(step.body == null ? null : step.body.replace(/\$CODE/g, code).replace(/\$WRONG/g, wrong));
      const r = await request(port, { ...step, body }, token);
      if (!step.body && step.path === '/' ) { /* static page: only status matters */ }
      const ct = r.headers['content-type'] || '';
      const rec = { name: sc.name, method: step.method, path: step.path, auth: step.auth || 'none', host: step.host || null, status: r.status };
      if (step.set) rec.set = step.set;
      if (step.pairing) rec.pairing = true;
      if (step.body != null) rec.body = step.body;                     // un-substituted template; Swift does the same substitutions
      if (r.headers['retry-after']) rec.retryAfter = r.headers['retry-after'];
      if (ct.startsWith('application/x-ndjson')) rec.ndjson = r.text.trim().split('\n').map((l) => JSON.parse(l));
      else if (ct.startsWith('application/json')) {
        const j = JSON.parse(r.text);
        if (step.path === '/api/pair' && r.status === 200) { token = j.token; rec.json = { token: '<token>', id: '<id>' }; }
        else rec.json = j;
      }
      if (n > 1) rec.repeat = n;
      if (i === n - 1) out.push(rec);
    }
  }
  await srv.stop();
  return out;
}

(async () => {
  const steps = [];
  for (const sc of scenarios) {
    const recs = await runScenario(sc);
    steps.push({ scenario: sc.name, pairFirst: sc.pairFirst || null, allowedHosts: sc.allowedHosts || [], steps: recs });
  }
  const classify = [];
  const bound = ['100.101.102.103'];
  for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.101.102.103', '100.64.0.1', '100.127.255.1', '100.128.0.1', '100.63.0.1', '10.0.0.5', '192.168.1.9', '172.16.0.1', '172.31.9.9', '172.32.0.1', '8.8.8.8', '169.254.1.1', 'fd7a::1', '::ffff:10.1.2.3'])
    for (const lanMode of [false, true]) classify.push({ addr, lanMode, bound, want: classifySource(addr, { bound, lanMode }) });
  let t = 0; const lim = createLimiter({ max: 3, windowMs: 1000, now: () => t });
  const limiter = [];
  for (const [time, key] of [[0, 'a'], [100, 'a'], [200, 'a'], [300, 'a'], [300, 'b'], [999, 'a'], [1000, 'a'], [1100, 'a'], [1200, 'a'], [1300, 'a'], [2300, 'a']]) { t = time; limiter.push({ t: time, key, ...lim.take(key) }); }
  const hashes = ['abcdefghijklmnopqrstuvwxyz0123456789', 'x'.repeat(43)].map((tok) => ({ token: tok, sha256: crypto.createHash('sha256').update(tok).digest('hex') }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubnames-'));
  const names = ['My phone!!', '', undefined, '<b>x</b>', 'a'.repeat(60), 'h\u00e9llo w\u00f6rld', 'ok_name-1.2'].map((n) => {
    const s = new DeviceStore(dir); const { id } = s.add(n); return { input: n === undefined ? null : n, want: s.list().find((d) => d.id === id).name };
  });
  const json = JSON.stringify({ generatedFrom: 'win/services/brain (Node)', scenarios: steps, classify, limiter, hashes, names }, null, 1);
  process.stdout.write(`// Built by Hari - MIT License\n// GENERATED by gen-hub-vectors.js from the Node brain server. Do not edit.\nenum HubVectors {\n    static let json = #"""\n${json}\n"""#\n}\n`);
})().catch((e) => { console.error(e); process.exit(1); });
