// Built by Hari - MIT License
'use strict';
/**
 * The "AI never starts by itself" rule, as one small wrapper over electron/runtime.js's OllamaRuntime
 * (or anything with ensureUp / sleep / acquire / setIdleMs / isUp):
 *  - Ollama is started only by a user action: ensureUp({userAction:true}). Anything else rejects 'not_user_action'.
 *  - It is stopped only if we started it (OllamaRuntime keeps the child handle; an Ollama Hari already had running is left alone,
 *    only the model is unloaded).
 *  - Idle policy: models stay loaded 10 minutes after last use (keep_alive), then unload and, if ours, the process stops.
 */
const KEEP_ALIVE_MS = 10 * 60 * 1000;
const KEEP_ALIVE = '10m';

function createLifecycle(runtime, { idleMs = KEEP_ALIVE_MS } = {}) {
  if (runtime.setIdleMs) runtime.setIdleMs(idleMs);
  return {
    keepAlive: KEEP_ALIVE, idleMs,
    get origin() { return runtime.origin; },
    /** Probe only. Never starts anything. */
    isUp: () => runtime.isUp(),
    /** Start Ollama if needed. Requires the caller to state it is answering a user action. Returns {started}. */
    async ensureUp({ userAction } = {}) {
      if (userAction !== true) { const e = new Error('The AI only starts when you ask.'); e.code = 'not_user_action'; throw e; }
      return runtime.ensureUp();
    },
    /** Mark long work (a pull) so the idle timer cannot stop the AI mid-download. Returns release(). */
    acquire: () => (runtime.acquire ? runtime.acquire() : () => {}),
    /** Stop now: unload the model; the process only if we started it. */
    sleep: () => runtime.sleep(),
  };
}
module.exports = { createLifecycle, KEEP_ALIVE, KEEP_ALIVE_MS };
