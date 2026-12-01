// Built by Hari - MIT License
'use strict';
const path = require('node:path');
const { OllamaBrain } = require('./ollama');
const { runAgent } = require('./agent');
const { ActionLog } = require('./actions');
const { Memory } = require('./memory');
const { Notes } = require('./notes');
const { createToolbox } = require('./tools');
const { createPlatform } = require('./platform');
const { buildSystemPrompt } = require('./persona');
const { createPcManagerGameMode } = require('./pcmanager');

/**
 * Assemble the engine the Electron main process uses.
 * @param {{dataDir:string, userName?:string, model:string, host?:string, keepAlive?:string|number,
 *   notesDir?:string, roots?:string[], stats?:object, gameMode?:object, pcManager?:{discoveryPath?:string,fetch?:Function},
 *   adopted?:()=>{notes:{path:string,text:string,mtime?:any}[],facts:{fact:string,source?:string,date?:string}[]},
 *   memoryIo?:{read:Function,write:Function}, confirmMemory?:(fact:string)=>Promise<boolean>, personality?:string|(()=>string), nearby?:object, platform?:object, brain?:object, dryRun?:boolean, fetch?:Function, limits?:object}} cfg
 *   roots default to the user's own folders (Documents, Downloads, ...). gameMode default: PC Manager's local API when its
 *   discovery file exists, otherwise Game Mode tools answer "unavailable". nearby = the kit's Nearby share ({listPeers, send}).
 */
function createEngine(cfg) {
  const val = (x) => (typeof x === 'function' ? x() : x);   // assistantName / roast / tone may be live getters
  const dataDir = cfg.dataDir;
  // cfg.adopted() = old Hari's Gift notes and facts, decrypted in memory by the app (electron/adopt loadAdopted); read-only for the assistant.
  const adoptedData = (() => { let c = null; return () => { if (!c) { try { c = (cfg.adopted && cfg.adopted()) || { notes: [], facts: [] }; } catch { c = { notes: [], facts: [] }; } } return c; }; })();
  const memory = new Memory(path.join(dataDir, 'memory.md'), cfg.memoryIo, () => adoptedData().facts);
  const notes = new Notes(cfg.notesDir || path.join(dataDir, 'notes'), () => adoptedData().notes);
  const log = new ActionLog(path.join(dataDir, 'actions.log'));
  const brain = cfg.brain || new OllamaBrain({ host: cfg.host, model: cfg.model, keepAlive: cfg.keepAlive ?? '10m', fetch: cfg.fetch });
  const gameMode = cfg.gameMode || createPcManagerGameMode(cfg.pcManager || {});
  const toolbox = createToolbox({
    platform: cfg.platform || createPlatform(), notes, memory, log, stats: cfg.stats, gameMode, nearby: cfg.nearby,
    roots: cfg.roots, timers: cfg.timers, brain: brain.name, dryRun: cfg.dryRun, limits: cfg.limits, confirmMemory: cfg.confirmMemory, confirmSend: cfg.confirmSend,
  });
  return {
    brain, toolbox, memory, notes, log, gameMode, timers: cfg.timers || null,
    /** Stream events for one user turn. `history` = earlier {role, content} messages. */
    chat(text, history = [], signal, opts = {}) {
      const system = buildSystemPrompt({ name: cfg.userName, memoryFacts: memory.pick(text).map((m) => m.fact), spoken: !!opts.spoken,
        personality: typeof cfg.personality === 'function' ? cfg.personality() : cfg.personality,
        assistantName: val(cfg.assistantName), roast: val(cfg.roast), tone: val(cfg.tone) });
      return runAgent({ brain, toolbox, system, messages: [...history, { role: 'user', content: text }], signal, timer: opts.timer });
    },
    /** Undo the last n actions, or only the given ids (from undoList/actions). */
    undo: (n, ids) => toolbox.undo(n, ids),
    undoList: (limit) => toolbox.undoList(limit),
    /** Recent actions for the actions panel: {time, action, target, result, dry_run, description, id, undoable, undone}. */
    actions: (limit) => toolbox.recent(limit),
    setDryRun: (v) => toolbox.setDryRun(v),
    getDryRun: () => toolbox.getDryRun(),
  };
}
module.exports = { createEngine };
