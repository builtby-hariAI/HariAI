// Built by Hari - MIT License
'use strict';
/**
 * Brain interface (one shape so a cloud brain can be added later):
 *   brain.name: 'local' | 'cloud'
 *   brain.chat({messages, tools, signal}) -> AsyncIterable<
 *     {type:'token', text} | {type:'tool_calls', calls:[{name, arguments}]} | {type:'done'}>
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Throws unless the URL points at this machine. */
function assertLocalHost(host) {
  let u;
  try { u = new URL(host); } catch { throw new Error(`Invalid Ollama host: ${host}`); }
  if (u.protocol !== 'http:' || !LOCAL_HOSTS.has(u.hostname)) {
    throw new Error(`Refusing non-local Ollama host: ${u.hostname}`);
  }
  return u.origin;
}

class OllamaBrain {
  /**
   * @param {{host?:string, model:string, keepAlive?:string|number, options?:object, fetch?:Function}} cfg
   */
  constructor(cfg) {
    this.name = 'local';
    this.origin = assertLocalHost(cfg.host || 'http://127.0.0.1:11434');
    this.model = cfg.model;
    this.keepAlive = cfg.keepAlive ?? '10m';
    this.options = cfg.options || {};
    this.fetch = cfg.fetch || globalThis.fetch;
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
    const body = { model: this.model, messages, stream: true, think: false, keep_alive: this.keepAlive, options: this.options };
    if (tools && tools.length) body.tools = tools;
    const res = await this.fetch(`${this.origin}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    if (!res.ok) throw new Error(`Ollama error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const dec = new TextDecoder();
    let buf = '';
    const calls = [];
    const handle = function* (line) {
      if (!line.trim()) return;
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      const m = j.message || {};
      if (m.content) yield { type: 'token', text: m.content };
      for (const c of m.tool_calls || []) {
        let args = c.function?.arguments ?? {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        calls.push({ name: c.function?.name, arguments: args });
      }
    };
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { yield* handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    yield* handle(buf);
    if (calls.length) yield { type: 'tool_calls', calls };
    yield { type: 'done' };
  }
}
module.exports = { OllamaBrain, assertLocalHost };
