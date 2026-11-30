// Built by Hari - MIT License
// HariAI's AI plugin for the kit's first run + Settings: the AI tab (model, idle time, voice) and the optional Claude section.
import { t } from './t.js';

export function createAiPlugin({ api, openWizard }) {
  return {
    firstRun: {
      title: t('ai.setup'), body: t('ai.setup.body'),
      points: [t('ai.setup.point1'), t('ai.setup.point2'), t('ai.setup.point3')], yes: t('ai.setup.yes'), no: t('ai.setup.no'),
    },
    mountSection(pane, { settings, save, h, toggle, choice }) {
      const S = settings;
      pane.append(h('p', { class: 'hu-hint' }, t('ai.neverAuto')));

      // Model
      const modelLine = h('p', { class: 'hu-label' }, S.aiModelId ? t('ai.model.installed', { name: S.aiModelId }) : t('ai.model.none'));
      pane.append(modelLine, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => openWizard() }, t('ai.wizard'))));

      // Idle time
      const sel = h('select', { id: 'ai-idle', 'aria-label': t('ai.idle') });
      for (const m of [5, 10, 30, 60]) sel.append(h('option', { value: String(m), selected: Number(S.idleMinutes) === m }, t('ai.idle.minutes', { n: m })));
      sel.addEventListener('change', () => save({ idleMinutes: Number(sel.value) }));
      pane.append(h('label', { class: 'hu-field' }, h('span', {}, t('ai.idle')), sel), h('p', { class: 'hu-hint' }, t('ai.idle.hint')));

      pane.append(toggle(t('ai.voice'), !!S.voice, (v) => save({ voice: v }), t('ai.voice.hint')));

      // Claude (optional, off)
      const box = h('div');
      const draw = async () => {
        box.textContent = '';
        const st = await api.claude.status();
        box.append(toggle(t('claude.enable'), st.enabled, async (v) => { await save(v ? { claudeEnabled: true } : { claudeEnabled: false, brain: 'local' }); draw(); }, t('claude.enable.hint')));
        if (!st.enabled) return;
        box.append(choice('claude-mode', t('claude.mode'), [
          { value: 'cli', label: t('claude.mode.cli'), hint: t(st.cliFound ? 'claude.mode.cli.found' : 'claude.mode.cli.missing') },
          { value: 'key', label: t('claude.mode.key'), hint: t('claude.mode.key.hint') },
        ], st.mode, async (v) => { await save({ claudeMode: v }); draw(); }));
        if (st.mode === 'key') {
          const out = h('div', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' }, st.keySaved ? t('claude.key.saved') : t('claude.key.none'));
          const key = h('input', { type: 'password', id: 'claude-key', autocomplete: 'off', spellcheck: 'false', placeholder: t('claude.key.placeholder'), 'aria-label': t('claude.key.label') });
          const model = h('input', { type: 'text', id: 'claude-model', value: st.model === 'default' ? '' : st.model, placeholder: t('claude.model.placeholder'), autocomplete: 'off', spellcheck: 'false', maxlength: '80' });
          model.addEventListener('change', () => save({ claudeModel: model.value.trim() || 'default' }));
          const saveBtn = h('button', { class: 'hu-btn', type: 'button', onclick: async () => {
            try { const r = await api.claude.setKey(key.value); key.value = ''; out.textContent = r.saved ? t('claude.key.saved') : t('claude.key.none'); } catch (e) { out.textContent = e.message; }
          } }, t('claude.key.save'));
          const clearBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.claude.clearKey(); out.textContent = t('claude.key.none'); } }, t('claude.key.remove'));
          box.append(h('label', { class: 'hu-field' }, h('span', {}, t('claude.key.label')), key), h('label', { class: 'hu-field' }, h('span', {}, t('claude.model.label')), model), h('div', { class: 'hu-actions' }, saveBtn, clearBtn), out,
            h('p', { class: 'hu-hint' }, st.secureStorage ? t('claude.key.where') : t('claude.key.nosecure')));
        }
        box.append(h('div', { class: 'hu-callout hu-info' }, h('p', { style: 'margin:0' }, t('claude.note'))));
      };
      pane.append(h('h2', { style: 'margin-top:22px' }, t('claude.title')), h('p', { class: 'hu-hint' }, t('claude.intro')), box);
      draw();
    },
  };
}
