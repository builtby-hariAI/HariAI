// Built by Hari - MIT License
'use strict';
const { detectHardware, modelsDir } = require('./hardware');
const { buildCatalog, loadVerification } = require('./catalog');
const { recommendModel } = require('./recommend');
const { createLifecycle, KEEP_ALIVE } = require('./lifecycle');
const { DownloadManager } = require('./downloads');
const { findOllama } = require('../../../electron/runtime');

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
  return {
    lifecycle, downloads: dl, keepAlive: KEEP_ALIVE, modelsDir: () => modelsDir(hwOpts.env),
    /** Wizard step 1. Read-only: starts nothing. */
    async checkSystem() {
      const h = await hardware();
      const exe = (cfg.findOllama || findOllama)({ env: hwOpts.env });
      return { ...h, gpu: h.gpu && h.gpu.vramGb > 0 ? { name: h.gpu.name, vramGb: h.gpu.vramGb } : null, gpuName: h.gpu ? h.gpu.name : '', ollama: { found: !!exe, path: exe || '' } };
    },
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
