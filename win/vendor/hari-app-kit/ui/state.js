// Built by Hari - MIT License
// Pure settings logic (no DOM) so it can be unit-tested with node:test.

export const DEFAULTS = Object.freeze({
  name: '', theme: 'system', showBuiltByHari: true, channel: 'stable',
  setByHari: false, setByHariUnlocked: false, firstRunDone: false
});

const THEMES = ['light', 'dark', 'system'];
const CHANNELS = ['stable', 'beta'];

/** Fill missing keys and clamp bad values, so a damaged settings file cannot break the UI. */
export function normalize(s = {}) {
  const o = { ...DEFAULTS, ...s };
  if (!THEMES.includes(o.theme)) o.theme = DEFAULTS.theme;
  if (!CHANNELS.includes(o.channel)) o.channel = DEFAULTS.channel;
  o.showBuiltByHari = o.showBuiltByHari !== false;
  o.name = String(o.name || '').slice(0, 40);
  return o;
}

/** Merge a patch into current settings the way api.settings.set should. */
export function applyPatch(current, patch) { return normalize({ ...current, ...patch }); }

/** Which Settings tabs exist. The AI tab appears only when the app passes an `ai` plugin. */
export function tabsFor(config = {}) {
  const tabs = ['appearance', 'updates'];
  if (config.ai) tabs.push('ai');
  tabs.push('privacy', 'advanced', 'about');
  return tabs;
}

/** The "Built by Hari" footer follows the setting everywhere except About, which always shows it. */
export function showBuiltBy(settings, tab) {
  return tab === 'about' || settings.showBuiltByHari !== false;
}

/** What the shell's update badge shows. It reads "paused" while Game Mode is on. */
export function badgeView(u = {}) {
  if (u.state === 'ready') return { hidden: false, kind: 'ready', paused: !!u.paused };
  if (u.state === 'paused' || u.paused) return { hidden: false, kind: 'paused', paused: true };
  return { hidden: true, kind: 'none', paused: false };
}
