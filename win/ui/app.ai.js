// Built by Hari - MIT License
// HariAI's AI plugin for the kit's first run + Settings. Settings is paged (ui/settings.js): each page of "Your assistant"
// (assistant, brain, voice, memory, devices) is drawn by mountPage(id, pane, ctx). mountSection() draws them all in a row, for the kit's own Settings.
import { t } from './t.js';
import { icon } from './icons.js';
import { confirmDialog } from './dialog.js';
import { hotkeyKeys } from './homestate.js';
import { mountDevices } from './devices.js';
import { mountPersona } from './persona.js';
import { mountNaturalVoice } from './naturalvoice.js';
import { mountMemory } from './memorybook.js';
import { mountAssistant } from './assistant.js';

export const AI_PAGES = ['assistant', 'brain', 'voice', 'memory', 'devices'];

export function createAiPlugin({ api, openWizard, openNearby, openSetup }) {
  /** One page of Settings > Your assistant. ctx = {settings, save, h, toggle, choice}. Returns a cleanup function. */
  function mountPage(id, pane, ctx) {
    const { settings: S, save, h, toggle, choice } = ctx;
    const card = (...kids) => h('section', { class: 'hu-card' }, ...kids);
    const offs = [];
    const keep = (off) => { if (typeof off === 'function') offs.push(off); };

    const pages = {
      assistant() {
        const c = card();
        keep(mountAssistant(c, { api, settings: S, save, h, toggle, choice }));
        const p = card();
        keep(mountPersona(p, { api }));
        pane.append(c, p);
      },

      brain() {
        // Model on this PC
        const modelLine = h('p', { class: 'hu-label' }, S.aiModelId ? t('ai.model.installed', { name: S.aiModelId }) : t('ai.model.none'));
        const mm = h('div', { class: 'hu-field' });
        const drawModels = async () => {
          mm.textContent = '';
          let inst = []; let pend = [];
          try { inst = (await api.ai.installed()) || []; pend = (await api.ai.pending()) || []; } catch { /* runtime off: nothing to list */ }
          for (const m of inst) {
            const mid = m.id || m.name || String(m);
            if (/embed/i.test(mid)) continue;   // embedding models cannot chat
            // Switch model: "Use this" makes it the model the local brain answers with (kept in settings, so it survives restarts and updates).
            const use = h('button', { class: 'hu-btn', type: 'button', onclick: async () => {
              await save({ aiModelId: mid });
              modelLine.textContent = t('ai.model.installed', { name: mid });
              drawModels();
            } }, t('ai.models.use'));
            const del = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => {
              const yes = await confirmDialog({ title: t('ai.models.confirm.title'), body: t('ai.models.confirm', { name: mid }), yes: t('ai.models.delete'), no: t('common.cancel') });
              if (!yes) return;
              try { await api.ai.uninstall(mid, { confirm: true }); } catch (e) { mm.append(h('p', { class: 'hu-hint', role: 'alert' }, e.message)); return; }
              drawModels();
            } }, t('ai.models.delete'));
            mm.append(h('div', { class: 'hu-row' }, h('span', {}, mid), mid === S.aiModelId ? h('span', { class: 'pill ok' }, h('i', { class: 'dot' }), t('ai.models.active')) : h('span', { class: 'hu-actions' }, use, del)));
          }
          for (const q of pend) mm.append(h('div', { class: 'hu-row' }, h('span', {}, q.modelId), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.ai.download(q.modelId); drawModels(); } }, t('ai.models.resume'))));
        };
        const sel = h('select', { id: 'ai-idle', 'aria-label': t('ai.idle') });
        for (const m of [5, 10, 30, 60]) sel.append(h('option', { value: String(m), selected: Number(S.idleMinutes) === m }, t('ai.idle.minutes', { n: m })));
        sel.addEventListener('change', () => save({ idleMinutes: Number(sel.value) }));
        pane.append(card(
          h('h2', {}, t('ai.models.title')), modelLine,
          h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => openWizard() }, t('ai.wizard'))),
          mm,
          h('label', { class: 'hu-field' }, h('span', {}, t('ai.idle')), sel), h('p', { class: 'hu-hint' }, t('ai.idle.hint')),
          h('p', { class: 'hu-hint' }, t('ai.neverAuto'))));
        drawModels();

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
          box.append(h('div', { class: 'hu-callout hu-info' }, icon('info'), h('p', {}, t('claude.note'))));
        };
        pane.append(card(h('h2', {}, t('claude.title')), h('p', { class: 'hu-hint' }, t('claude.intro')), box));
        draw();
      },

      voice() {
        const hk = h('input', { type: 'text', id: 'ai-hotkey', value: S.hotkey || 'Control+Space', maxlength: '40', autocomplete: 'off', spellcheck: 'false', 'aria-label': t('voice.hotkey') });
        const keys = h('span', { class: 'rowx' });
        const drawKeys = () => { keys.textContent = ''; hotkeyKeys(hk.value).forEach((k) => keys.append(h('kbd', {}, k), ' ')); };
        hk.addEventListener('input', drawKeys);
        hk.addEventListener('change', async () => { await save({ hotkey: hk.value.trim() }); drawKeys(); });
        drawKeys();
        const tm = h('select', { id: 'ai-talkmode', 'aria-label': t('voice.talkmode') });
        for (const [m, key] of [['hold', 'voice.talkmode.hold'], ['tap', 'voice.talkmode.tap']]) tm.append(h('option', { value: m, selected: (S.talkMode || 'hold') === m }, t(key)));
        tm.addEventListener('change', () => save({ talkMode: tm.value }));
        pane.append(card(
          h('div', { class: 'row' }, h('div', { class: 'txt' }, h('b', {}, t('voice.hold.title')), h('span', { class: 'hint' }, t('voice.hold.hint'))), keys),
          toggle(t('ai.voice'), !!S.voice, (v) => save({ voice: v }), t('ai.voice.hint')),
          h('label', { class: 'hu-field' }, h('span', {}, t('voice.hotkey')), hk), h('p', { class: 'hu-hint' }, t('voice.hotkey.hint')),
          h('label', { class: 'hu-field' }, h('span', {}, t('voice.talkmode')), tm), h('p', { class: 'hu-hint' }, t('voice.talkmode.hint')),
          toggle(t('voice.cues'), S.soundCues !== false, (v) => save({ soundCues: v }), t('voice.cues.hint'))));

        // Voice setup (downloads on demand into the app's own folder)
        const vstat = h('p', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
        const drawVoice = async () => {
          try { const v = await api.voiceSetup.status(); vstat.textContent = (v.sttInstalled ? t('voice.stt.ok') : t('voice.stt.missing')) + ' ' + (v.kokoroInstalled ? t('voice.tts.kokoro') : t('voice.tts.os')); } catch { vstat.textContent = ''; }
        };
        keep(api.voiceSetup.onProgress((p) => { vstat.textContent = p.state === 'done' ? t('voice.install.done') : t('voice.install.working', { part: p.part }); if (p.state === 'done') drawVoice(); }));
        const inst = (withKokoro) => h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { try { await api.voiceSetup.install({ withKokoro }); } catch (e) { vstat.textContent = e.message; } drawVoice(); } }, t(withKokoro ? 'voice.install.kokoro' : 'voice.install.stt'));
        pane.append(card(h('div', { class: 'hu-actions' }, inst(false)), vstat));
        drawVoice();
        keep(mountNaturalVoice(pane, { api, onChange: drawVoice }));
      },

      memory() {
        const c = card();
        keep(mountMemory(c, { api }));
        pane.append(c);
      },

      devices() {
        const c = h('section', { class: 'stack' });
        keep(mountDevices(c, { api, openNearby, openSetup }));
        pane.append(c);
      },
    };
    pages[id]();
    return () => offs.forEach((f) => f());
  }

  return {
    // A getter so the text is built when the first-run screen reads it, after the app name defaults are set
    // (the plugin is created early since views load lazily).
    get firstRun() {
      return {
        title: t('ai.setup'), body: t('ai.setup.body'),
        points: [t('ai.setup.point1'), t('ai.setup.point2'), t('ai.setup.point3')], yes: t('ai.setup.yes'), no: t('ai.setup.no'),
      };
    },
    mountPage,
    /** All the assistant pages in one pane (the kit's own Settings tab, if it is ever used). */
    mountSection(pane, ctx) {
      const offs = AI_PAGES.map((id) => mountPage(id, pane, ctx));
      return () => offs.forEach((f) => f && f());
    },
  };
}
