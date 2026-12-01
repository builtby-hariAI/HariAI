// Built by Hari - MIT License
'use strict';
/**
 * The gate between the AI brain and HariAI's toolbox (S15). The AI brain never gets anything the toolbox does not already have.
 * Read-only tools run straight away. Every changing tool asks the user first (the app's confirm card); no answer in time = no.
 * Text that came from another device (origin 'remote') can only use read-only tools, unless the user says yes on this PC.
 * The toolbox keeps doing its own checks: schema, size limits, rate cap, Game Mode, journal and undo.
 */
const { validate } = require('../../ai/core/src/schema');

const SELF_CONFIRMING = new Set(['send_file', 'remember']); // these already show their own card when the request is local

/**
 * @param {object} o
 * @param {{definitions:Function,names:Function,annotations:Function,call:Function,isPaused:Function}} o.toolbox
 * @param {(ask:{tool:string,description:string,args:object,origin:string,remote:boolean})=>Promise<boolean>} o.confirm
 * @param {number} [o.confirmMs] no answer in this time counts as "no"
 * @param {number} [o.maxAsks] confirm cards one request may raise
 */
function createGate({ toolbox, confirm, confirmMs = 60000, maxAsks = 5 }) {
  const defs = () => toolbox.definitions().map((d) => d.function);
  const ann = () => toolbox.annotations();
  const refuse = (error) => ({ ok: false, error });

  function ask(info) {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v === true); } };
      const timer = setTimeout(() => fin(false), confirmMs);
      if (timer.unref) timer.unref();
      try { Promise.resolve(confirm(info)).then(fin, () => fin(false)); } catch { fin(false); }
    });
  }

  return {
    /** What the AI brain may see: the same names, descriptions and schemas as the local AI. */
    list: () => { const a = ann(); return defs().map((d) => ({ ...d, readOnly: !!(a[d.name] && a[d.name].readOnly) })); },
    /** A per-request handle: one origin, one ask budget. */
    session(origin = 'local') {
      const remote = origin !== 'local';
      let asks = 0;
      return {
        origin, remote,
        async call(name, args) {
          const def = defs().find((d) => d.name === name);
          if (!def) return refuse(`unknown tool: ${String(name).slice(0, 60)}`);
          args = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
          const a = ann()[name] || {};
          const readOnly = a.readOnly === true || (name === 'game_mode' && args.action === 'status');
          // Game Mode holds only local/heavy work: read-only tools (stats, recall, list timers...) still run; anything that changes something is refused before any question.
          if (readOnly) return toolbox.call(name, args, { readOnlyInGameMode: true });
          if (toolbox.isPaused()) return refuse('Game Mode is on; actions that change something are paused. Read-only tools still work.');
          // A changing tool. Bad input is refused before the user is bothered.
          const v = validate(def.parameters, args);
          if (!v.ok) return refuse(`invalid input: ${v.errors.join('; ')}`);
          const needsCard = remote || !SELF_CONFIRMING.has(name);
          if (needsCard) {
            if (++asks > maxAsks) return refuse('too many questions for one request; ask again');
            const yes = await ask({ tool: name, description: def.description, args, origin, remote });
            if (!yes) return refuse('The user said no (or did not answer). Nothing was changed.');
          }
          return toolbox.call(name, args);
        },
      };
    },
  };
}
module.exports = { createGate, SELF_CONFIRMING };
