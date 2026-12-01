// Built by Hari - MIT License
'use strict';
// Home brain over the encrypted sync session (spec: home-brain.md, "sync-session transport"; same wire as the
// Swift side). After the authenticated handshake:
//   -> {t:'brain-req', id, system?, messages:[{role,content}], max_tokens, stream, model?, use_persona?, temperature?}
//   -> {t:'brain-cancel', id}
//   <- {t:'brain-evt', id, ev:'start'} {ev:'delta', text} ... then one {ev:'stop', stop_reason} or {ev:'error', code, message}
// Error codes: game_mode, not_open, no_model, model_unavailable, busy, bad_request, too_large, internal.
// Text only: the hub never runs a tool for a satellite, and `use_persona` is ignored (this hub keeps no
// persona profile here). The AI never starts by itself: closed app or Game Mode refuses the request.
// A provider is { stream({messages, system, maxTokens, signal}) -> async iterable of string tokens }.
const MAX_MESSAGES = 200;
const MAX_BYTES = 1024 * 1024;
const MAX_SYSTEM = 100000;
const MAX_TOKENS = 32768;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ROLES = new Set(['user', 'assistant']);

// Deterministic stand-in for a real model, used by tests and the "mock" setting.
function createMockProvider({ reply = (m) => `You said: ${(m[m.length - 1] || {}).content || ''}`, delayMs = 0 } = {}) {
  return {
    name: 'mock',
    async *stream({ messages, signal }) {
      for (const tok of reply(messages).split(/(?<=\s)/)) {
        if (signal && signal.aborted) return;
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        yield tok;
      }
    },
  };
}

// Validate a brain-req. Returns { ok:true, req } or { ok:false, code }.
function parseRequest(msg) {
  const arr = msg && msg.messages;
  if (!Array.isArray(arr) || !arr.length) return { ok: false, code: 'bad_request' };
  if (arr.length > MAX_MESSAGES) return { ok: false, code: 'too_large' };
  let bytes = 0; const messages = [];
  for (const x of arr) {
    if (!x || !ROLES.has(x.role)) return { ok: false, code: 'bad_request' };
    let text = '';
    if (typeof x.content === 'string') text = x.content;
    else if (Array.isArray(x.content)) {
      for (const b of x.content) {
        if (!b || b.type !== 'text' || typeof b.text !== 'string') return { ok: false, code: 'bad_request' };
        text += b.text;
      }
    } else return { ok: false, code: 'bad_request' };
    bytes += Buffer.byteLength(text);
    messages.push({ role: x.role, content: text });
  }
  let system;
  if (msg.system !== undefined) {
    if (typeof msg.system !== 'string' || msg.system.length > MAX_SYSTEM) return { ok: false, code: 'bad_request' };
    system = msg.system; bytes += Buffer.byteLength(system);
  }
  if (bytes > MAX_BYTES) return { ok: false, code: 'too_large' };
  const mt = msg.max_tokens;
  if (!Number.isInteger(mt) || mt < 1 || mt > MAX_TOKENS) return { ok: false, code: 'bad_request' };
  return { ok: true, req: { system, messages, maxTokens: mt, stream: msg.stream !== false } };
}

// Hub side. ctx: { provider, appOpen(), gameMode(), busy (bool, this peer already has a request running) }.
async function serve(ch, msg, ctx) {
  const validId = typeof msg.id === 'string' && ID_RE.test(msg.id);
  // Protocol v2: a request with a bad or missing id is answered with an error whose id is null (there is no id to echo).
  // Protocol v1 echoes the placeholder id "invalid".
  const id = validId ? msg.id : (ctx.v2 ? null : 'invalid');
  const evt = (ev, extra = {}) => ({ t: 'brain-evt', id, ev, ...extra });
  const fail = (code, message) => ch.send(evt('error', { code, message: String(message).slice(0, 300) }));
  if (!validId) return fail('bad_request', 'The request id is not valid.');
  if (!ctx.appOpen()) return fail('not_open', 'HariAI is not open on this device.');
  if (ctx.gameMode()) return fail('game_mode', 'The computer is in Game Mode. Try again when the game is closed.');
  if (!ctx.provider) return fail('no_model', 'No model is available on this device.');
  if (ctx.busy) return fail('busy', 'Another request from this device is still running.');
  const parsed = parseRequest(msg);
  if (!parsed.ok) return fail(parsed.code, `The request was refused (${parsed.code}).`);
  const { req } = parsed;
  const ac = new AbortController();
  // A brain-cancel or a dropped connection stops the generation.
  const listen = (async () => {
    for (;;) {
      let m;
      try { m = await ch.recv(3600000); } catch { ac.abort(); return; }
      if (m && m.t === 'brain-cancel' && m.id === id) { ac.abort(); return; }
    }
  })();
  const finish = async (e) => { ac.abort(); await ch.send(e); };
  try {
    await ch.send(evt('start'));
    let whole = ''; let out = 0; let gameStop = false;
    // The generation runs beside a cancel watcher: a provider that ignores the signal and never yields cannot keep this peer "busy".
    const work = (async () => {
      for await (const text of ctx.provider.stream({ messages: req.messages, system: req.system, maxTokens: req.maxTokens, signal: ac.signal })) {
        if (ac.signal.aborted) return;
        if (ctx.gameMode()) { gameStop = true; return; } // started mid-answer
        out++;
        if (req.stream) await ch.send(evt('delta', { text: String(text) })); else whole += String(text);
      }
    })();
    work.catch(() => {}); // after a cancel the abandoned generation may still fail; nobody is waiting for it
    const cancelled = new Promise((res) => { if (ac.signal.aborted) res('cancelled'); else ac.signal.addEventListener('abort', () => res('cancelled'), { once: true }); });
    const how = await Promise.race([work.then(() => 'done'), cancelled]);
    if (how === 'cancelled' || ac.signal.aborted) return await finish(evt('stop', { stop_reason: 'cancelled' }));
    if (gameStop) return await finish(evt('error', { code: 'game_mode', message: 'The computer went into Game Mode.' }));
    if (!req.stream && whole) await ch.send(evt('delta', { text: whole }));
    await finish(evt('stop', { stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: out } }));
  } catch {
    try { await finish(evt('error', { code: 'internal', message: 'The model could not answer.' })); } catch { /* peer went away */ }
  }
  void listen;
}

// Client side: send brain-req and read events until stop/error. onToken is called per delta.
async function request(ch, { messages, system, maxTokens = 1024, id = require('node:crypto').randomBytes(6).toString('hex') }, onToken, { signal } = {}) {
  const turns = (messages || []).filter((m) => m && m.role !== 'system');
  const req = { t: 'brain-req', id, messages: turns, max_tokens: Math.min(Math.max(Math.floor(maxTokens), 1), MAX_TOKENS), stream: true };
  if (system) req.system = String(system).slice(0, MAX_SYSTEM);
  await ch.send(req);
  const onAbort = () => { ch.send({ t: 'brain-cancel', id }).catch(() => {}); };
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  let text = ''; let tokens = 0;
  for (;;) {
    const m = await ch.recv(60000);
    // An error with a null id (the hub could not read our id) fails the oldest request still pending: this one.
    if (m.t === 'brain-evt' && m.id === null && m.ev === 'error') { const e = new Error(`brain_refused:${m.code || 'bad_request'}`); e.reason = m.code || 'bad_request'; throw e; }
    if (m.t !== 'brain-evt' || m.id !== id) throw new Error('unexpected message');
    if (m.ev === 'start') continue;
    if (m.ev === 'delta') { const d = String(m.text || ''); text += d; tokens++; if (onToken) onToken(d); } else if (m.ev === 'stop') return { text, tokens, stopReason: m.stop_reason || 'end_turn' };
    else if (m.ev === 'error') { const e = new Error(`brain_refused:${m.code || 'internal'}`); e.reason = m.code || 'internal'; throw e; }
    else throw new Error('unexpected event');
  }
}

module.exports = { createMockProvider, serve, request, parseRequest, MAX_MESSAGES, MAX_BYTES, MAX_TOKENS };
