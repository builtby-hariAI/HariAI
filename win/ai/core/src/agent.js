// Built by Hari - MIT License
'use strict';
const MAX_ROUNDS = 5;

/**
 * Agent loop. Yields {type:'token'|'tool_start'|'tool_end'|'done'|'error'}.
 * After maxRounds tool rounds the model is asked once more with no tools, to wrap up.
 * @param {{brain, toolbox, messages:object[], system?:string, maxRounds?:number, signal?:AbortSignal, timer?:{mark:Function}}} o
 */
async function* runAgent({ brain, toolbox, messages, system, maxRounds = MAX_ROUNDS, signal, timer }) {
  const convo = [...(system ? [{ role: 'system', content: system }] : []), ...messages];
  let text = '';
  let rounds = 0;
  try {
    for (let round = 0; round <= maxRounds; round++) {
      if (toolbox.isPaused()) { yield { type: 'error', code: 'game_mode', message: 'Paused: Game Mode is on.' }; return; }
      const last = round === maxRounds;
      let content = '';
      let calls = [];
      if (round === 0) timer?.mark('brain_request');
      for await (const ev of brain.chat({ messages: convo, tools: last ? [] : toolbox.definitions(), signal })) {
        if (ev.type === 'token') { if (timer && !content) timer.mark('first_token'); content += ev.text; yield ev; }
        else if (ev.type === 'tool_calls' && !last) calls = ev.calls.slice(0, 6);
      }
      text = content;
      if (!calls.length) break;
      rounds++;
      convo.push({ role: 'assistant', content, tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) });
      for (let i = 0; i < calls.length; i++) {
        // Stop cancels the queued tool calls too, and Game Mode turning on mid-turn stops the rest at once.
        if (signal && signal.aborted) { yield { type: 'done', text, rounds, stopped: true }; return; }
        if (toolbox.isPaused()) { yield { type: 'error', code: 'game_mode', message: 'Paused: Game Mode is on.' }; return; }
        const c = calls[i];
        const id = `r${round}c${i}`;
        yield { type: 'tool_start', id, name: c.name, args: c.arguments };
        const r = await toolbox.call(c.name, c.arguments);
        yield { type: 'tool_end', id, name: c.name, ok: r.ok, result: r.ok ? r.result : r.error };
        convo.push({ role: 'tool', tool_name: c.name, content: JSON.stringify(r.ok ? r.result : { error: r.error }) });
      }
    }
    timer?.mark('brain_done');
    yield { type: 'done', text, rounds };
  } catch (e) {
    // A plain-words error from a brain (e.g. the local AI: ollama_down, model_missing, model_too_big, timeout) keeps its code so the window can offer the right button.
    const code = e && typeof e.code === 'string' && /^[a-z_]{2,30}$/.test(e.code) ? e.code : 'brain';
    yield { type: 'error', code, message: String((e && e.message) || e) };
  }
}
module.exports = { runAgent, MAX_ROUNDS };
