// Built by Hari - MIT License
// "Let the AI brain do this?" confirm card for a changing tool. Nothing changes until the person presses Allow. Closing it, Escape or no answer = no.
import { t } from './t.js';
import { h } from './core.js';

/** mount(api) -> cleanup. One card at a time; later requests wait in line. Focus starts on "Don't allow" (the safe choice). */
export function mountToolAsk(api) {
  const queue = []; let box = null; let prevFocus = null;
  function next() {
    if (box || !queue.length) return;
    const { id, tool, args, remote } = queue.shift();
    prevFocus = document.activeElement;
    const answer = async (yes) => {
      box.remove(); box = null;
      try { await api.send.answerTool(id, yes === true); } catch { /* the app side times out to "no" */ }
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      next();
    };
    const no = h('button', { class: 'hu-btn', type: 'button', onclick: () => answer(false) }, t('tool.ask.no'));
    const list = h('ul', { class: 'sa-files' }); for (const [k, v] of args || []) list.append(h('li', {}, t('tool.ask.arg', { name: k, value: v })));
    box = h('div', { class: 'ma-box hu-card sa-box', role: 'alertdialog', 'aria-labelledby': 'ta-t', 'aria-describedby': 'ta-d' },
      h('strong', { id: 'ta-t' }, t('tool.ask.title')), h('p', { id: 'ta-d', class: 'ma-fact' }, t(remote ? 'tool.ask.remote' : 'tool.ask.local', { tool })), list, h('p', { class: 'hu-hint' }, t('tool.ask.note')),
      h('div', { class: 'hu-actions' }, no, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(true) }, t('tool.ask.yes'))));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });
    document.body.append(box);
    no.focus();
  }
  const off = api.send.onToolAsk((m) => { queue.push(m); next(); });
  return () => { off(); if (box) box.remove(); };
}
