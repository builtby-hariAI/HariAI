// Built by Hari - MIT License
// Shared UI helpers: the kit's core (vendored) plus the HariAI-only download control used by Settings and the wizard.
import { t } from './t.js';
import { h, fmtBytes } from '../vendor/hari-app-kit/ui/core.js';
export * from '../vendor/hari-app-kit/ui/core.js';
/**
 * Download control shared by Settings and the wizard.
 * Renders progress/cancel/resume for api.ai.download(modelId).
 * opts: {api, modelId, gameMode(): bool, onDone(), onError(err)}
 * Returns {el, start(), destroy()}.
 */
export function downloadControl({ api, modelId, onDone, onError }) {
  const el = h('div', { class: 'hu-dl' });
  const bar = h('div', { class: 'hu-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, h('div', { class: 'hu-bar-fill' }));
  const msg = h('div', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
  const btns = h('div', { class: 'hu-actions' });
  el.append(bar, msg, btns);
  let last = { received: 0, total: 0 }, state = 'idle', off = null;

  function setBar(pct) {
    bar.firstChild.style.width = pct + '%';
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  }
  function render() {
    btns.textContent = '';
    const pct = last.total ? Math.floor(last.received / last.total * 100) : 0;
    setBar(pct);
    if (state === 'downloading') {
      msg.textContent = t('ai.download.progress', { received: fmtBytes(last.received), total: fmtBytes(last.total) });
      btns.append(h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => api.ai.cancel() }, t('common.cancel')));
    } else if (state === 'paused') {
      msg.textContent = t('ai.download.paused', { percent: pct });
      btns.append(h('button', { class: 'hu-btn', type: 'button', onclick: start }, t('ai.download.resume')));
    } else if (state === 'waiting') {
      msg.textContent = t('ai.download.gameMode');
    } else if (state === 'done') {
      setBar(100);
      msg.textContent = t('ai.download.done');
    } else if (state === 'error') {
      msg.textContent = t('ai.download.error', { error: last.error || '' });
      btns.append(h('button', { class: 'hu-btn', type: 'button', onclick: start }, t('common.retry')));
    }
  }
  function onProgress(p) {
    if (p.modelId !== modelId) return;
    last = { ...last, ...p };
    state = p.state;
    render();
    if (state === 'done' && onDone) onDone();
    if (state === 'error' && onError) onError(Object.assign(new Error(p.error || 'download failed'), { code: p.code || '' }));
  }
  function start() {
    if (!off) off = api.ai.onProgress(onProgress);
    state = 'downloading'; render();
    api.ai.download(modelId).catch((e) => onProgress({ modelId, state: 'error', error: e && e.message }));
  }
  render();
  return { el, start, destroy() { if (off) off(); } };
}
