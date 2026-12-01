// Built by Hari - MIT License
'use strict';
const { OllamaRuntime } = require('../../../electron/runtime');
const { createModelManager } = require('../src/index');
const { startMock } = require('./mock-ollama');

const MODEL = 'qwen3:1.7b';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition'); await wait(5); } }

/**
 * A manager wired to the mock Ollama through a real OllamaRuntime whose "process" is a fake:
 * the mock only answers after spawn() ran (preUp:true = an Ollama the user already had running).
 */
async function rig(o = {}) {
  const mock = await startMock(o.mock || {});
  let up = !!o.preUp; const spawned = []; const killed = [];
  const gated = (url, init) => (up ? fetch(url, init) : Promise.reject(new TypeError('fetch failed')));
  const runtime = new OllamaRuntime({
    host: mock.url, fetch: gated, findExe: () => 'C:\\fake\\ollama.exe', pollMs: 5, startTimeoutMs: 2000,
    spawn: (exe, args) => { spawned.push([exe, ...args]); up = true; return { once() {}, kill() { killed.push(1); up = false; } }; },
    kill: async (c) => c.kill(),
  });
  const events = []; const gm = { on: !!o.gameOn, isOn() { return this.on; } };
  let disk = o.disk === undefined ? 100e9 : o.disk;
  const mgr = createModelManager({
    runtime, fetch: gated, gameMode: gm, journalPath: o.journalPath, verification: o.verification || { tags: { [MODEL]: { ok: true, digest: 'c'.repeat(64) } } },
    retry: { max: 3, baseMs: 10, capMs: 40, ...(o.retry || {}) }, stallMs: o.stallMs || 400, gameModePollMs: 15,
    expectedDigests: o.expectedDigests, activeModel: o.activeModel,
    findOllama: () => 'C:\\fake\\ollama.exe',
    hw: { exec: async () => '', env: {}, platform: 'linux', ramBytes: (o.ramGb || 16) * 1024 ** 3, statfs: async () => ({ bavail: disk, bsize: 1 }) },
  });
  mgr.onProgress((e) => events.push(e));
  return {
    mock, runtime, mgr, gm, events, spawned, killed, setDisk: (v) => { disk = v; }, setUp: (v) => { up = v; },
    states: () => events.map((e) => e.state),
    async close() { await runtime.sleep().catch(() => {}); await mock.close(); },
  };
}
module.exports = { rig, MODEL, wait, until };
