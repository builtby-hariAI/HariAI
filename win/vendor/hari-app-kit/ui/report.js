// Built by Hari - MIT License
// "Report a problem": build an editable report, then open a prefilled GitHub issue. Nothing is sent automatically.
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';
import { getConfig } from './appconfig.js';

const MAX_URL = 7000; // stay well under browser/GitHub URL limits

export function buildReportText(info, what) {
  const u = t('report.unknown');
  const log = (info.recentLog || '').split('\n').slice(-40).join('\n').trim() || t('advanced.report.noLog');
  return t('advanced.report.template', {
    what: what || '', version: info.version || u, channel: info.channel || u,
    platform: info.platform || u, arch: info.arch || u, ram: info.ramGb != null ? info.ramGb : u,
    gameMode: info.gameMode ? t('report.yes') : t('report.no'), log
  });
}

/** repo is "owner/name". Returns {url, truncated}. */
export function issueUrl(repo, title, body) {
  const base = `https://github.com/${repo}/issues/new`;
  const q = (b) => `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}`;
  let url = q(body), truncated = false;
  if (url.length > MAX_URL) {
    truncated = true;
    let b = body;
    while (b.length > 200 && q(b).length > MAX_URL) b = b.slice(0, Math.floor(b.length * 0.85));
    url = q(b + '\n\n[truncated - full report pasted below]');
  }
  return { url, truncated };
}

export function mountReport(el, api) {
  const { repo } = getConfig();
  const live = liveRegion();
  const title = h('input', { type: 'text', id: 'rp-title', placeholder: t('advanced.report.titlePlaceholder'), maxlength: '120' });
  const what = h('textarea', { id: 'rp-what', rows: '3', style: 'min-height:70px;font-family:inherit;font-size:14px' });
  const preview = h('textarea', { id: 'rp-prev', 'aria-describedby': 'rp-prev-l', spellcheck: 'false' });
  const out = h('div', { class: 'hu-hint' });
  const previewBox = h('div', { hidden: true },
    h('label', { class: 'hu-field' }, h('span', { id: 'rp-prev-l' }, t('advanced.report.previewLabel')), preview),
    h('div', { class: 'hu-actions' },
      h('button', { class: 'hu-btn', type: 'button', onclick: open }, t('advanced.report.open')),
      h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: copy }, t('advanced.report.copy'))),
    out);

  async function build() {
    const info = await api.report.collect();
    preview.value = buildReportText(info, what.value.trim());
    previewBox.hidden = false;
    preview.focus();
  }
  async function copy() { await api.app.copyText(preview.value); out.textContent = t('advanced.report.copied'); say(live, out.textContent); }
  async function open() {
    const { url, truncated } = issueUrl(repo, title.value.trim() || t('advanced.report.titlePlaceholder'), preview.value);
    if (truncated) await api.app.copyText(preview.value);
    await api.app.openExternal(url);
    out.textContent = truncated ? t('advanced.report.long') : t('advanced.report.opened');
    say(live, out.textContent);
  }

  el.append(
    h('h2', {}, t('advanced.report.title')), h('p', { class: 'hu-hint' }, t('advanced.report.body')),
    h('label', { class: 'hu-field' }, h('span', {}, t('advanced.report.titleLabel')), title),
    h('label', { class: 'hu-field' }, h('span', {}, t('advanced.report.whatLabel')), what),
    h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: build }, t('advanced.report.build')),
    previewBox, live);
}
