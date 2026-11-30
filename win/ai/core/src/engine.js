// Built by Hari - MIT License
'use strict';
const os = require('node:os');
const path = require('node:path');
const { OllamaBrain } = require('./ollama');
const { runAgent } = require('./agent');
const { ActionLog } = require('./actions');
const { Memory } = require('./memory');
const { Notes } = require('./notes');
const { createToolbox } = require('./tools');
const { createPlatform } = require('./platform');
const { buildSystemPrompt } = require('./persona');

/**
 * Assemble the engine the Electron main process uses.
 * @param {{dataDir:string, userName?:string, model:string, host?:string, keepAlive?:string|number,
 *   notesDir?:string, roots?:string[], stats?:object, gameMode?:object, platform?:object, brain?:object,
 *   dryRun?:boolean, fetch?:Function}} cfg
 */
function createEngine(cfg) {
  const dataDir = cfg.dataDir;
  const memory = new Memory(path.join(dataDir, 'memory.md'));
  const notes = new Notes(cfg.notesDir || path.join(dataDir, 'notes'));
  const log = new ActionLog(path.join(dataDir, 'actions.log'));
  const brain = cfg.brain || new OllamaBrain({ host: cfg.host, model: cfg.model, keepAlive: cfg.keepAlive, fetch: cfg.fetch });
  const toolbox = createToolbox({
    platform: cfg.platform || createPlatform(), notes, memory, log, stats: cfg.stats, gameMode: cfg.gameMode,
    roots: cfg.roots || [os.homedir()], brain: brain.name, dryRun: cfg.dryRun,
  });
  return {
    brain, toolbox, memory, notes, log,
    /** Stream events for one user turn. `history` = earlier {role, content} messages. */
    chat(text, history = [], signal) {
      const system = buildSystemPrompt({ name: cfg.userName, memoryFacts: memory.list().map((m) => m.fact) });
      return runAgent({ brain, toolbox, system, messages: [...history, { role: 'user', content: text }], signal });
    },
    undo: (n) => toolbox.undo(n),
    setDryRun: (v) => toolbox.setDryRun(v),
  };
}
module.exports = { createEngine };
