// Built by Hari - MIT License
'use strict';
// Adapts the existing ClaudeCliBrain (win/electron/brains.js: logged-in `claude -p`, shell:false, empty app-data cwd,
// no API key) to the router's fallback shape, and adds an overall timeout. Build the brain with
// makeBrain(settings, {spawn, claudeCwd}) or `new ClaudeCliBrain({spawn, cwd: ensureEmptyCwd(dir)})`.
// Text that arrives here came from another device (S15): the brain gets origin 'remote', so only read-only tools unless the user confirms on this PC.
function claudeFallback(brain, { timeoutMs = 120000 } = {}) {
  return {
    name: 'claude',
    async *stream({ messages, signal }) {
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
      try {
        for await (const ev of brain.chat({ messages: messages.map((m) => (m.role === 'system' ? m : { ...m, untrusted: true })), signal: ac.signal, origin: 'remote' })) if (ev.type === 'token') yield ev.text;
        if (timedOut) throw new Error('claude_timeout');
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
    },
  };
}
module.exports = { claudeFallback };
