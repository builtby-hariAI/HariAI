// Built by Hari - MIT License
// The Settings page list: two groups, one page each. Pure data so the grouping is tested without a window.
// Locale keys: settings.group.<group>, settings.tab.<page> (title), settings.sub.<page> (one line under the title).

export const GROUPS = Object.freeze([
  { id: 'assistant', pages: Object.freeze([
    { id: 'assistant', icon: 'user' },
    { id: 'brain', icon: 'brain' },
    { id: 'voice', icon: 'mic' },
    { id: 'memory', icon: 'book' },
    { id: 'devices', icon: 'link' },
  ]) },
  { id: 'app', pages: Object.freeze([
    { id: 'appearance', icon: 'palette' },
    { id: 'privacy', icon: 'lock' },
    { id: 'updates', icon: 'down2' },
    { id: 'advanced', icon: 'gear' },
    { id: 'about', icon: 'info' },
  ]) },
]);

export const pageIds = () => GROUPS.flatMap((g) => g.pages.map((p) => p.id));

/** The page to open: a known id, else the first. */
export const pickPage = (id) => (pageIds().includes(id) ? id : pageIds()[0]);

/** Next page for an arrow/Home/End key (the list is one tab stop group). */
export function stepPage(current, key) {
  const ids = pageIds(); const i = ids.indexOf(current);
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  if (key === 'ArrowDown' || key === 'ArrowRight') return ids[(i + 1) % ids.length];
  if (key === 'ArrowUp' || key === 'ArrowLeft') return ids[(i - 1 + ids.length) % ids.length];
  return current;
}
