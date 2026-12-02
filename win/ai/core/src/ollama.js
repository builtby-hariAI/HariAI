// Built by Hari - MIT License
'use strict';
/**
 * Brain interface (one shape so a cloud brain can be added later):
 *   brain.name: 'local' | 'cloud'
 *   brain.chat({messages, tools, signal}) -> AsyncIterable<
 *     {type:'token', text} | {type:'tool_calls', calls:[{name, arguments}]} | {type:'done'}>
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const DEFAULT_HOST = 'http://127.0.0.1:11434';

/** Throws unless the URL points at this machine. */
function assertLocalHost(host) {
  let u;
  try { u = new URL(host); } catch { throw new Error(`Invalid Ollama host: ${host}`); }
  if (u.protocol !== 'http:' || !LOCAL_HOSTS.has(u.hostname)) {
    throw new Error(`Refusing non-local Ollama host: ${u.hostname}`);
  }
  return u.origin;
}

/**
 * Turn an OLLAMA_HOST style value into an address HariAI can call: "0.0.0.0:11435" -> http://127.0.0.1:11435, "localhost" ->
 * http://localhost:11434. Empty, unreadable or not-this-PC values (a LAN or remote address) give null: HariAI stays local only.
 */
function normalizeOllamaHost(value) {
  let v = String(value == null ? '' : value).trim();
  if (!v) return null;
  if (!/^[a-z]+:\/\//i.test(v)) v = 'http://' + v;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'http:') return null;
  let host = u.hostname;
  if (!host || host === '0.0.0.0' || host === '[::]' || host === '::') host = '127.0.0.1';   // "listen everywhere" means "call me on this PC"
  if (!LOCAL_HOSTS.has(host)) return null;
  return `http://${host}:${u.port || '11434'}`;
}

/** The Ollama address HariAI uses: HARIAI_OLLAMA_HOST, then Ollama's own OLLAMA_HOST (so HariAI, PC Manager and Ollama agree), then 127.0.0.1:11434. */
function resolveOllamaHost(env = process.env) {
  return normalizeOllamaHost(env.HARIAI_OLLAMA_HOST) || normalizeOllamaHost(env.OLLAMA_HOST) || DEFAULT_HOST;
}

const mkErr = (code, message) => Object.assign(new Error(message), { code });
const FRIENDLY = new Set(['ollama_down', 'model_missing', 'model_too_big', 'timeout', 'ollama']);
const SETTINGS_PATH = 'Settings > Brain';

/**
 * Plain-words error for anything that goes wrong talking to the local AI. Codes the chat window knows:
 *   ollama_down (not answering, or stopped mid-reply), model_missing, model_too_big, timeout, ollama (anything else).
 */
function friendlyOllamaError(e, model) {
  if (e && FRIENDLY.has(e.code)) return e;
  const raw = String((e && e.message) || e || '');
  const cause = e && e.cause ? `${e.cause.code || ''} ${e.cause.message || ''}` : '';
  const name = model ? `The model "${model}"` : 'The chosen model';
  if (/requires more (system )?memory|out of memory|insufficient memory|not enough memory|cudaMalloc|CUDA error|unable to allocate|cannot be allocated/i.test(raw)) {
    return mkErr('model_too_big', `${name} is too big for this PC's memory. Pick a smaller model in ${SETTINGS_PATH}.`);
  }
  if (/\b404\b|not found|no such model|try pulling it/i.test(raw)) {
    return mkErr('model_missing', `${name} is not on this PC. Open ${SETTINGS_PATH} to download it or pick another one.`);
  }
  if ((e && e.name === 'TimeoutError') || /timed? ?out/i.test(raw)) {
    return mkErr('timeout', `The local AI took too long to answer. Try again, or pick a smaller model in ${SETTINGS_PATH}.`);
  }
  if (/ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|socket hang up|other side closed|terminated|network|UND_ERR/i.test(`${raw} ${cause}`)) {
    return mkErr('ollama_down', 'The local AI stopped answering. Send your message again and HariAI will start it again.');
  }
  return mkErr('ollama', `The local AI had a problem: ${raw.slice(0, 200)}`);
}

class OllamaBrain {
  /**
   * @param {{host?:string, model:string, keepAlive?:string|number, options?:object, fetch?:Function, firstByteMs?:number, idleMs?:number}} cfg
   * firstByteMs: how long to wait for the first reply bytes. Loading a big model from disk on a slow PC is slow, so the default is 5 minutes.
   * idleMs: how long a started reply may go quiet (default 3 minutes). Either one running out ends the turn with a plain message, never a hang.
   */
  constructor(cfg) {
    this.name = 'local';
    this.origin = assertLocalHost(cfg.host || DEFAULT_HOST);
    this.model = cfg.model;
    this.keepAlive = cfg.keepAlive ?? '10m';
    this.options = cfg.options || {};
    this.fetch = cfg.fetch || globalThis.fetch;
    this.firstByteMs = cfg.firstByteMs || 5 * 60 * 1000;
    this.idleMs = cfg.idleMs || 3 * 60 * 1000;
  }

  async listModels(signal) {
    const r = await this.fetch(`${this.origin}/api/tags`, { signal });
    if (!r.ok) throw new Error(`Ollama /api/tags failed: ${r.status}`);
    return ((await r.json()).models || []).map((m) => m.name);
  }

  /** Unload the model from memory now. */
  async unload() {
    await this.fetch(`${this.origin}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.model, messages: [], keep_alive: 0 }),
    });
  }

  async *chat({ messages, tools, signal }) {
    if (!this.model) throw mkErr('model_missing', `No model is chosen yet. Open ${SETTINGS_PATH} to set one up.`);
    const body = { model: this.model, messages, stream: true, think: false, keep_alive: this.keepAlive, options: this.options };
    if (tools && tools.length) body.tools = tools;
    // Our own watchdog next to the user's Stop: no reply bytes for too long ends the turn with a plain message instead of hanging.
    const ac = new AbortController();
    let timedOut = false;
    let timer = null;
    const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, ms); if (timer.unref) timer.unref(); };
    const onUserAbort = () => ac.abort();
    if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onUserAbort, { once: true }); }
    const userStopped = () => !!(signal && signal.aborted) && !timedOut;
    const model = this.model;
    const fail = (e) => { if (userStopped()) return e; return friendlyOllamaError(timedOut ? Object.assign(new Error('timed out'), { name: 'TimeoutError' }) : e, model); };
    arm(this.firstByteMs);
    try {
      let res;
      try {
        res = await this.fetch(`${this.origin}/api/chat`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal,
        });
      } catch (e) { throw fail(e); }
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 300);
        throw friendlyOllamaError(new Error(`Ollama error ${res.status}: ${text}`), model);
      }
      const dec = new TextDecoder();
      let buf = '';
      const calls = [];
      const handle = function* (line) {
        if (!line.trim()) return;
        let j;
        try { j = JSON.parse(line); } catch { return; }   // a damaged line is skipped, not fatal
        if (j.error) throw friendlyOllamaError(new Error(String(j.error)), model);
        const m = j.message || {};
        if (m.content) yield { type: 'token', text: m.content };
        for (const c of m.tool_calls || []) {
          let args = c.function?.arguments ?? {};
          if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
          calls.push({ name: c.function?.name, arguments: args });
        }
      };
      arm(this.idleMs);
      try {
        for await (const chunk of res.body) {
          arm(this.idleMs);
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) { yield* handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
        }
      } catch (e) {
        if (e && FRIENDLY.has(e.code)) throw e;   // already in plain words (from handle)
        throw fail(e);
      }
      yield* handle(buf);
      if (calls.length) yield { type: 'tool_calls', calls };
      yield { type: 'done' };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onUserAbort);
    }
  }
}
module.exports = { OllamaBrain, assertLocalHost, normalizeOllamaHost, resolveOllamaHost, friendlyOllamaError, DEFAULT_HOST };
