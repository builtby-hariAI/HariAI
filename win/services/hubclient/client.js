// Built by Hari - MIT License
'use strict';
// HTTP client for the hub's home brain (spec: home-brain.md, HTTP transport). Works against the Node
// server in win/services/brain and the Swift hub: GET /api/status, GET /api/caps (hub only; falls back
// to /api/status), POST /api/chat (NDJSON stream), POST /api/pair/{commit,reveal,confirm} (commit-then-reveal).
//  - every call has a timeout; the chat stream has a first-token timeout and an idle timeout;
//  - transient failures (unreachable, timeout, 5xx) are retried with jittered exponential backoff,
//    but a chat is only retried BEFORE the first byte; a stream that breaks later is never replayed
//    (that would duplicate text), it ends with a `stream_cut` error that carries the partial answer;
//  - `busy`, `game_mode`, `app_closed` etc. are not retried: the router decides what to do;
//  - cancel = abort the signal; the connection closes and the hub stops generating.
const crypto = require('node:crypto');
const sc = require('../sync/crypto');
const { HubError } = require('./errors');

const MAX_MESSAGES = 40;
const MAX_TEXT = 8000;
const DEFAULTS = { connectMs: 5000, probeMs: 4000, firstTokenMs: 60000, idleMs: 30000 };
const RETRY = { max: 2, baseMs: 300, capMs: 4000 };

// Keep a conversation within the hub limits: newest messages win, the last message is a user message.
function fitMessages(messages) {
  const m = (messages || []).filter((x) => x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string')
    .map((x) => ({ role: x.role, content: x.content.slice(0, MAX_TEXT) }));
  while (m.length && m[m.length - 1].role !== 'user') m.pop();
  const out = m.slice(-MAX_MESSAGES);
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length) throw new HubError('bad_messages');
  return out;
}

class HubClient {
  constructor({ baseUrl, token, fetch: f = globalThis.fetch, timeouts = {}, retry = {}, sleep, random = Math.random } = {}) {
    if (!baseUrl) throw new Error('baseUrl required');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token || null;
    this.fetch = f;
    this.t = { ...DEFAULTS, ...timeouts };
    this.retry = { ...RETRY, ...retry };
    this.sleep = sleep || ((ms, signal) => new Promise((ok) => {
      const id = setTimeout(ok, ms);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(id); ok(); }, { once: true });
    }));
    this.random = random;
  }

  backoff(attempt) {
    const d = Math.min(this.retry.capMs, this.retry.baseMs * 2 ** attempt);
    return Math.round(d * (0.5 + this.random() / 2));
  }

  // One HTTP exchange up to the response headers. Returns {res, ac}; throws HubError for failures and non-2xx.
  async _once(path, { method = 'GET', body, signal, timeoutMs, auth = true } = {}) {
    const ac = new AbortController();
    let timedOut = false;
    const onAbort = () => ac.abort();
    if (signal) {
      if (signal.aborted) throw new HubError('cancelled');
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs || this.t.connectMs);
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && this.token) headers.authorization = `Bearer ${this.token}`;
    let res;
    try {
      res = await this.fetch(this.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal });
    } catch {
      if (signal && signal.aborted) throw new HubError('cancelled');
      throw new HubError(timedOut ? 'timeout' : 'unreachable');
    } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
    if (!res.ok) {
      let code = null;
      try { code = (await res.json()).error; } catch { /* not JSON */ }
      const ra = Number(res.headers.get('retry-after')) || 0;
      try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
      throw new HubError(code || (res.status >= 500 ? 'server_error' : `http_${res.status}`), { status: res.status, retryAfterMs: ra * 1000 });
    }
    return { res, ac };
  }

  async _retrying(fn, signal) {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); } catch (e) {
        if (!(e instanceof HubError) || e.code === 'cancelled') throw e;
        const rateWait = e.code === 'rate_limited' && e.retryAfterMs > 0 && e.retryAfterMs <= this.retry.capMs;
        if (!(e.transient || rateWait) || attempt >= this.retry.max) throw e;
        await this.sleep(rateWait ? e.retryAfterMs : this.backoff(attempt), signal);
        if (signal && signal.aborted) throw new HubError('cancelled');
      }
    }
  }

  async _json(path, opts = {}) {
    return this._retrying(async () => {
      const { res } = await this._once(path, { timeoutMs: this.t.probeMs, ...opts });
      try { return await res.json(); } catch { throw new HubError('server_error'); }
    }, opts.signal);
  }

  // Tiny health check. Throws HubError when the hub cannot be reached or refuses.
  status(opts) { return this._json('/api/status', opts); }

  // Capabilities in the shape of `caps-r`. A hub without /api/caps (the Node server) is described from /api/status;
  // a refusal that says why (app_closed, game_mode) is an answer, not an error: brain.serving is false.
  async caps(opts = {}) {
    try {
      return { source: 'caps', ...(await this._json('/api/caps', opts)) };
    } catch (e) {
      if (!(e instanceof HubError)) throw e;
      if (e.code === 'app_closed' || e.code === 'game_mode') return this._refused(e.code);
      if (e.code !== 'not_found' && e.status !== 404) throw e;
    }
    try {
      const s = await this.status(opts);
      return { source: 'status', spec: 1, role: 'hub', brain: { serving: true, models: s.model ? [s.model] : [], busy: false }, game_mode: false, features: ['brain'] };
    } catch (e) {
      if (e instanceof HubError && (e.code === 'app_closed' || e.code === 'game_mode')) return this._refused(e.code);
      throw e;
    }
  }

  _refused(code) {
    return { source: 'refusal', spec: 1, role: 'hub', brain: { serving: false, models: [], busy: false }, game_mode: code === 'game_mode', reason: code, features: [] };
  }

  // Commit-then-reveal pairing (the same exchange the iOS app and the Swift hub use, no plain code):
  //  begin(): POST /api/pair/commit {c = SHA-256(ephI || nI)}, then /api/pair/reveal. Both screens now show the same 6 digits (`digits`).
  //  finish(typed, name): the person types the digits the HUB shows; POST /api/pair/confirm. The token is derived from the key
  //  exchange and never crosses the wire. No retries: one attempt per pairing window on the hub.
  async pairBegin(opts = {}) {
    const eph = sc.newEphemeral(); const nI = crypto.randomBytes(16);
    const post = async (path, body) => (await this._once(path, { method: 'POST', body, auth: false, ...opts })).res.json();
    const c = await post('/api/pair/commit', { c: sc.sha256(eph.pub, nI).toString('base64') });
    const ephR = Buffer.from(String(c.eph || ''), 'base64'); const nR = Buffer.from(String(c.n || ''), 'base64');
    if (typeof c.sid !== 'string' || ephR.length !== 32 || nR.length !== 16) throw new HubError('server_error');
    await post('/api/pair/reveal', { sid: c.sid, eph: eph.pub.toString('base64'), n: nI.toString('base64') });
    let secret; try { secret = sc.dh(eph.privateKey, ephR); } catch { throw new HubError('server_error'); }
    const transcript = Buffer.concat([eph.pub, nI, ephR, nR]);
    return {
      digits: sc.sasFromTranscript(transcript),
      finish: async (typed, name) => {
        const j = await post('/api/pair/confirm', { sid: c.sid, code: String(typed || '').replace(/\s+/g, ''), name });
        if (typeof j.id !== 'string') throw new HubError('server_error');
        return { id: j.id, token: sc.hkdf(secret, transcript, Buffer.from('hariai-pairkey')).toString('base64url') };
      },
    };
  }

  // Streamed answer: yields {t:'token',text} then exactly one {t:'done'} or {t:'cancelled'}; throws HubError otherwise.
  async *chat({ messages, signal } = {}) {
    const body = { messages: fitMessages(messages) };
    const { res, ac } = await this._retrying(() => this._once('/api/chat', { method: 'POST', body, signal, timeoutMs: this.t.firstTokenMs }), signal);
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = ''; let text = ''; let first = true; let finished = false;
    const cancelled = () => !!(signal && signal.aborted);
    const read = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ac.abort(); reject(new HubError('timeout', { partial: text })); }, first ? this.t.firstTokenMs : this.t.idleMs);
      reader.read().then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
    });
    try {
      for (;;) {
        let chunk;
        try { chunk = await read(); } catch (e) {
          if (cancelled()) { yield { t: 'cancelled' }; return; }
          throw e instanceof HubError ? e : new HubError('stream_cut', { partial: text });
        }
        if (chunk.done) break;
        first = false;
        buf += dec.decode(chunk.value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line) continue;
          let o; try { o = JSON.parse(line); } catch { throw new HubError('server_error', { partial: text }); }
          if (typeof o.token === 'string') { text += o.token; yield { t: 'token', text: o.token }; }
          else if (o.done) { finished = true; yield { t: 'done' }; return; }
          else if (o.error) throw new HubError(String(o.error), { partial: text });
        }
      }
      if (cancelled()) { yield { t: 'cancelled' }; return; }
      if (!finished) throw new HubError('stream_cut', { partial: text });
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      ac.abort();
      try { await reader.cancel(); } catch { /* already closed */ }
    }
  }
}

module.exports = { HubClient, fitMessages, MAX_MESSAGES, MAX_TEXT };
