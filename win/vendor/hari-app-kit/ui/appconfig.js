// Built by Hari - MIT License
// One config object per app. The shell calls configure() once at startup, before mounting any module.
import { setDefaults } from './t.js';

/**
 * configure({
 *   appName: 'PC Manager',              // shown in titles and text
 *   repo: 'builtby-hariAI/PC-Manager',  // "owner/name": Report a problem opens issues here
 *   features: { deviceSync, phoneCompanion, setByHari },  // optional switches, all off by default
 *   tour: [{title, body}, ...],         // optional first-run tour; a short generic one is used otherwise
 *   ai: null | plugin                   // the AI section exists ONLY when a plugin is passed (see API.md)
 * })
 */
const blank = () => ({ appName: 'App', repo: '', features: {}, tour: null, ai: null });
let cfg = blank();

export function configure(c = {}) {
  cfg = { ...blank(), ...c, features: { ...(c.features || {}) } };
  setDefaults({ app: cfg.appName, repo: cfg.repo });
  return cfg;
}
export const getConfig = () => cfg;
