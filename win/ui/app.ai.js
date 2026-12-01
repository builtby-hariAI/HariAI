// Built by Hari - MIT License
// HariAI's AI plugin for the kit's first run + Settings: the AI tab (model, idle time, voice) and the optional AI brain section.
import { t } from './t.js';
import { mountDevices } from './devices.js';
import { mountPersona } from './persona.js';
import { mountNaturalVoice } from './naturalvoice.js';
import { mountMemory } from './memorybook.js';
import { mountAssistant } from './assistant.js';

export function createAiPlugin({ api, openWizard, openNearby, openSetup }) {
  return {
    // A getter so the text is built when the first-run screen reads it, after the app name defaults are set
    // (the plugin is created early since views load lazily).
    get firstRun() {
      return {
        title: t('ai.setup'), body: t('ai.setup.body'),
        points: [t('ai.setup.point1'), t('ai.setup.point2'), t('ai.setup.point3')], yes: t('ai.setup.yes'), no: t('ai.setup.no'),
      };
    },
    mountSection(pane, { settings, save, h, toggle, choice }) {
      const S = settings;
      const offAs = mountAssistant(pane, { api, settings, save, h, toggle, choice });
      pane.append(h('p', { class: 'hu-hint' }, t('ai.neverAuto')));

      // Model
      const modelLine = h('p', { class: 'hu-label' }, S.aiModelId ? t('ai.model.installed', { name: S.aiModelId }) : t('ai.model.none'));
      pane.append(modelLine, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => openWizard() }, t('ai.wizard'))));

      // Installed models (the model manager): delete asks first, an unfinished download offers Resume. Nothing starts by itself.
      const mm = h('div', { class: 'hu-field' });
      const drawModels = async () => {
        mm.textContent = '';
        let inst = []; let pend = [];
        try { inst = (await api.ai.installed()) || []; pend = (await api.ai.pending()) || []; } catch { /* runtime off: nothing to list */ }
        for (const m of inst) {
          const id = m.id || m.name || String(m);
          mm.append(h('div', { class: 'hu-actions' }, h('span', {}, id), id === S.aiModelId ? h('span', { class: 'hu-hint' }, t('ai.models.active')) : h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => {
            if (!window.confirm(t('ai.models.confirm', { name: id }))) return;
            try { await api.ai.uninstall(id, { confirm: true }); } catch (e) { mm.append(h('p', { class: 'hu-hint', role: 'alert' }, e.message)); return; }
            drawModels();
          } }, t('ai.models.delete'))));
        }
        for (const p of pend) mm.append(h('div', { class: 'hu-actions' }, h('span', {}, p.modelId), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.ai.download(p.modelId); drawModels(); } }, t('ai.models.resume'))));
      };
      pane.append(h('h3', { class: 'dv-h' }, t('ai.models.title')), mm);
      drawModels();

      // Idle time
      const sel = h('select', { id: 'ai-idle', 'aria-label': t('ai.idle') });
      for (const m of [5, 10, 30, 60]) sel.append(h('option', { value: String(m), selected: Number(S.idleMinutes) === m }, t('ai.idle.minutes', { n: m })));
      sel.addEventListener('change', () => save({ idleMinutes: Number(sel.value) }));
      pane.append(h('label', { class: 'hu-field' }, h('span', {}, t('ai.idle')), sel), h('p', { class: 'hu-hint' }, t('ai.idle.hint')));

      pane.append(toggle(t('ai.voice'), !!S.voice, (v) => save({ voice: v }), t('ai.voice.hint')));

      // Voice setup (downloads on demand into the app's own folder), hotkey, sound cues
      const vstat = h('p', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
      const drawVoice = async () => {
        try { const v = await api.voiceSetup.status(); vstat.textContent = (v.sttInstalled ? t('voice.stt.ok') : t('voice.stt.missing')) + ' ' + (v.kokoroInstalled ? t('voice.tts.kokoro') : t('voice.tts.os')); } catch { vstat.textContent = ''; }
      };
      const offVp = api.voiceSetup.onProgress((p) => { vstat.textContent = p.state === 'done' ? t('voice.install.done') : t('voice.install.working', { part: p.part }); if (p.state === 'done') drawVoice(); });
      const offNv = mountNaturalVoice(pane, { api, onChange: drawVoice });
      const inst = (withKokoro) => h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { try { await api.voiceSetup.install({ withKokoro }); } catch (e) { vstat.textContent = e.message; } drawVoice(); } }, t(withKokoro ? 'voice.install.kokoro' : 'voice.install.stt'));
      pane.append(h('div', { class: 'hu-actions' }, inst(false)), vstat);
      drawVoice();
      const hk = h('input', { type: 'text', id: 'ai-hotkey', value: S.hotkey || 'Control+Space', maxlength: '40', autocomplete: 'off', spellcheck: 'false', 'aria-label': t('voice.hotkey') });
      hk.addEventListener('change', async () => { const r = await save({ hotkey: hk.value.trim() }); });
      pane.append(h('label', { class: 'hu-field' }, h('span', {}, t('voice.hotkey')), hk), h('p', { class: 'hu-hint' }, t('voice.hotkey.hint')));
      const tm = h('select', { id: 'ai-talkmode', 'aria-label': t('voice.talkmode') });
      for (const [m, key] of [['hold', 'voice.talkmode.hold'], ['tap', 'voice.talkmode.tap']]) tm.append(h('option', { value: m, selected: (S.talkMode || 'hold') === m }, t(key)));
      tm.addEventListener('change', () => save({ talkMode: tm.value }));
      pane.append(h('label', { class: 'hu-field' }, h('span', {}, t('voice.talkmode')), tm), h('p', { class: 'hu-hint' }, t('voice.talkmode.hint')));
      pane.append(toggle(t('voice.cues'), S.soundCues !== false, (v) => save({ soundCues: v }), t('voice.cues.hint')));

      // AI brain (optional, off)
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

      const offMem = mountMemory(pane, { api });
      const offDev = mountDevices(pane, { api, openNearby, openSetup });
      const offPer = mountPersona(pane, { api });
      return () => { if (offMem) offMem(); offVp(); if (offNv) offNv(); if (offDev) offDev(); if (offPer) offPer(); };
    },
  };
}
