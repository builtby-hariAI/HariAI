// Built by Hari - MIT License
// Settings > Assistant: the assistant's name (default "HariAI") and its personality (light roasts on/off, tone as three cards).
// Friends get light roasts on; Hari's preset is no-nonsense with roasts off.
import { t } from './t.js';

export const TONES = ['friendly', 'calm', 'no-nonsense'];

/** mountAssistant(pane, {settings, save, h, toggle, choice, say?}) -> void. `save(patch)` persists settings. */
export function mountAssistant(pane, { api, settings: S, save: rawSave, h, toggle, choice }) {
  // The kit's save() returns nothing; read the cleaned-up settings back (the name is sanitised in the main process).
  const save = async (p) => { await rawSave(p); try { return await api.settings.get(); } catch { return p; } };
  const msg = h('p', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
  const box = h('div', { class: 'as-box' });
  pane.append(box);

  const name = h('input', { type: 'text', id: 'as-name', value: S.assistantName || 'HariAI', maxlength: '30', autocomplete: 'off', spellcheck: 'false', 'aria-label': t('assistant.name') });
  const saveName = async () => {
    const v = name.value.trim();
    if (!v) { name.value = 'HariAI'; }
    const r = await save({ assistantName: name.value.trim() });
    const got = (r && r.assistantName) || name.value.trim();
    name.value = got; msg.textContent = t('assistant.name.saved', { name: got });
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveName(); } });
  let flavor = 'friend';   // the public build has no "Hari's style" button
  const draw = (cur) => {
    box.textContent = '';
    const tone = choice('as-tone', t('assistant.tone'), TONES.map((id) => ({ value: id, label: t('assistant.tone.' + id), hint: t('assistant.tone.' + id + '.hint') })), TONES.includes(cur.tone) ? cur.tone : 'friendly',
      async (v) => { cur = { ...cur, ...(await save({ tone: v })) }; msg.textContent = t('assistant.tone.saved', { tone: t('assistant.tone.' + v) }); });
    tone.classList.add('tones');
    box.append(...[
      h('div', { class: 'me' },
        h('span', { class: 'orb sm', 'aria-hidden': 'true' }, h('span', { class: 'eyes' }, h('i'), h('i'))),
        h('div', { class: 'grow' },
          h('label', { class: 'hu-field' }, h('span', {}, t('assistant.name')), h('span', { class: 'name-row' }, name, h('button', { class: 'hu-btn', type: 'button', onclick: saveName }, t('assistant.name.save')))),
          h('p', { class: 'hu-hint' }, t('assistant.name.hint')),
          h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn hu-ghost sm', type: 'button', onclick: () => { name.value = 'HariAI'; saveName(); } }, t('assistant.name.reset'))))),
      h('h3', { class: 'dv-h' }, t('assistant.personality')),
      tone,
      toggle(t('assistant.roast'), cur.roast !== false, async (v) => { cur = { ...cur, ...(await save({ roast: v })) }; msg.textContent = t(v ? 'assistant.roast.on' : 'assistant.roast.off'); }, t('assistant.roast.hint')),
      flavor === 'hari' ? h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { const r = await save({ roast: false, tone: 'no-nonsense' }); msg.textContent = t('assistant.preset.done'); draw({ ...cur, ...r, roast: false, tone: 'no-nonsense' }); } }, t('assistant.preset'))) : null,
      flavor === 'hari' ? h('p', { class: 'hu-hint' }, t('assistant.preset.hint')) : null, msg].filter(Boolean));
  };
  draw({ roast: S.roast, tone: S.tone });
  Promise.resolve(api && api.app && api.app.info ? api.app.info() : null).then((i) => { if (i && i.flavor === 'hari') { flavor = 'hari'; draw({ roast: S.roast, tone: S.tone }); } }).catch(() => {});
}
