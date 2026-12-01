// Built by Hari - MIT License
'use strict';
/**
 * A provider is `{ name, local: boolean, complete({ system, prompt }) => Promise<string> }`.
 * Tests inject a mock. The only built-in is local Ollama; a non-loopback host is refused
 * unless the caller passes allowCloud:true (which the UI only does after an explicit opt-in).
 */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isLoopbackUrl(url) {
  try { return LOOPBACK.has(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

function ollamaProvider({ host = 'http://127.0.0.1:11434', model, allowCloud = false, fetchImpl = globalThis.fetch, timeoutMs = 120000 } = {}) {
  if (!model) throw new Error('ollamaProvider: model is required');
  const local = isLoopbackUrl(host);
  if (!local && !allowCloud) throw new Error(`refusing non-local model host ${host}: personal text stays on this device unless you opt in`);
  return {
    name: `ollama:${model}`,
    local,
    async complete({ system, prompt }) {
      const res = await fetchImpl(new URL('/api/chat', host).toString(), {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model, stream: false, options: { temperature: 0.2 }, messages: [{ role: 'system', content: system || '' }, { role: 'user', content: prompt }] }),
      });
      if (!res.ok) throw new Error(`ollama returned ${res.status}`);
      const j = await res.json();
      return String(j.message?.content ?? j.response ?? '');
    },
  };
}

/** Throws unless the provider is local or the user explicitly allowed cloud. */
function assertProviderAllowed(provider, { allowCloud = false } = {}) {
  if (!provider || typeof provider.complete !== 'function') throw new Error('a model provider is required');
  if (provider.local === false && !allowCloud) throw new Error('cloud provider not allowed without explicit opt-in');
}

module.exports = { ollamaProvider, assertProviderAllowed, isLoopbackUrl };
