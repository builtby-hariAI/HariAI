// Built by Hari - MIT License
'use strict';
const { detectHardware, modelsDir } = require('./hardware');
const { buildCatalog, loadVerification } = require('./catalog');
const { recommendModel } = require('./recommend');
const { createLifecycle, KEEP_ALIVE } = require('./lifecycle');
const { DownloadManager } = require('./downloads');
const { findOllama } = require('../../../electron/runtime');
const { listModelsOnDisk, suggestInstalled, isChatModel, fits } = require('./installed');

/**
 * Model manager. Its methods match what ui/wizard.js + ui/core.js call on api.ai (see INTEGRATION.md for the IPC wiring):
 *   checkSystem() catalog() recommend(flavor, profile?) download(modelId) cancel(modelId?) onProgress(cb)
 * plus installed() uninstall(modelId, {confirm}) pending() restore info.
 * @param {object} cfg
 * @param {object} cfg.runtime an OllamaRuntime (electron/runtime.js). Nothing is started until the user acts.
 * @param {{isOn:()=>boolean}} cfg.gameMode
 * @param {string} [cfg.journalPath] e.g. <userData>/model-downloads.json
 * @param {object} [cfg.hw] overrides for detectHardware (exec, env, statfs, ...), used by tests
 */
function createModelManager(cfg) {
  const lifecycle = createLifecycle(cfg.runtime, { idleMs: cfg.idleMs });
  const hwOpts = cfg.hw || {};
  const hardware = () => detectHardware(hwOpts);
  const verification = cfg.verification || loadVerification();
  const rows = () => buildCatalog({ verification });
  const dl = new DownloadManager({
    lifecycle, fetch: cfg.fetch, hardware, catalog: rows, gameMode: cfg.gameMode, journalPath: cfg.journalPath,
    retry: cfg.retry, stallMs: cfg.stallMs, gameModePollMs: cfg.gameModePollMs, expectedDigests: cfg.expectedDigests,
    activeModel: cfg.activeModel, now: cfg.now,
  });
  async function installedAny() {
    let live = null;
    try { live = await dl.installed(); } catch { live = null; }
    if (live) return live;
    return listModelsOnDisk(modelsDir(hwOpts.env)).map((m) => ({ ...m, onDisk: true }));
  }
  return {
    lifecycle, downloads: dl, keepAlive: KEEP_ALIVE, modelsDir: () => modelsDir(hwOpts.env),
    /**
     * Wizard step 1. Read-only: starts nothing. ollama = {found, path, running, host, models, suggested}: models are the chat models
     * already on this PC (from Ollama when it is running, else from its model folder on disk), each with fits (true/false/null =
     * unknown) for this PC's memory; suggested is the one to use instead of a new download (null = none fits).
     */
    async checkSystem() {
      const h = await hardware();
      const exe = (cfg.findOllama || findOllama)({ env: hwOpts.env });
      const running = await Promise.resolve(cfg.runtime && cfg.runtime.isUp ? cfg.runtime.isUp() : false).catch(() => false);
      const list = (await installedAny()).filter((m) => isChatModel(m.id)).map((m) => ({ ...m, fits: fits(h, m.id, m.sizeBytes) }));
      let suggested = null;
      try { suggested = suggestInstalled(list, h, { recommended: recommendModel(h, { flavor: 'standard', profile: 'fast', rows: rows() }).modelId }); } catch { suggested = null; }
      return {
        ...h, gpu: h.gpu && h.gpu.vramGb > 0 ? { name: h.gpu.name, vramGb: h.gpu.vramGb } : null, gpuName: h.gpu ? h.gpu.name : '',
        ollama: { found: !!exe || running, path: exe || '', running, host: (cfg.runtime && cfg.runtime.origin) || '', models: list, suggested },
      };
    },
    /** Models in Ollama's folder on disk (works while Ollama is asleep). */
    installedOnDisk: () => listModelsOnDisk(modelsDir(hwOpts.env)),
    /** Installed models from the running Ollama, or from disk while it is asleep. Never starts anything. Each: {id, sizeBytes, onDisk?}. */
    installedAny: () => installedAny(),
    catalog: async () => rows(),
    /** {modelId, reason, ...}. profile: fast (default) | bigger | battery | auto. */
    async recommend(flavor = 'standard', profile = 'fast') {
      const h = await hardware();
      return recommendModel(h, { flavor, profile, rows: rows() });
    },
    /** Called from IPC, i.e. a button press, so it counts as a user action. */
    download: (modelId, opts = {}) => dl.start(modelId, { userAction: true, allowUnverified: opts.allowUnverified === true }),
    cancel: (modelId, opts) => dl.cancel(modelId, opts),
    onProgress: (cb) => dl.onProgress(cb),
    /** Unfinished downloads from before a restart (state 'paused'); the UI offers Resume. */
    pending: () => dl.list().filter((j) => j.state === 'paused' || j.state === 'error'),
    installed: () => dl.installed(),
    uninstall: (modelId, opts = {}) => dl.uninstall(modelId, { confirm: opts.confirm, userAction: true }),
  };
}
module.exports = { createModelManager, recommendModel, buildCatalog, detectHardware, DownloadManager, createLifecycle };
