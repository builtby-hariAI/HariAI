<!-- Built by Hari - MIT License -->
# Built by Hari UI package

Generic first run, settings, update badge and report, in the Hari Signature theme (Inter bundled, works offline).

## Startup
```html
<link rel="stylesheet" href="theme/hari-signature.css"><link rel="stylesheet" href="ui.css">
```
```js
import { loadLocale, addStrings } from './t.js';
import { configure } from './appconfig.js';
import { applyTheme } from './core.js';
await loadLocale('locales/en.json');          // add app-specific keys with addStrings({...})
configure({ appName: 'PC Manager', repo: 'builtby-hariAI/PC-Manager',
            features: { deviceSync: false, phoneCompanion: false, setByHari: false }, tour: null, ai: null });
```
Theme: `applyTheme('light'|'dark'|'system')` sets `<html data-theme>`; system removes it and follows the OS. Every string may use `{app}` and `{repo}`.

## Modules (`mount(el, opts)` returns `{destroy}`)
| File | Options | Notes |
|---|---|---|
| `firstrun.js` | `{api, onDone({openAi})}` | name, theme, tour (`config.tour` or 3 generic cards), finish. With an AI plugin: one extra card. |
| `settings.js` | `{api}` | tabs Appearance, Updates (Stable/Beta), [AI], Privacy, Advanced (report), About. `select(tabId)`. |
| `updatebadge.js` | `{api, onClick}` | "Update ready"; shows "Updates paused" during Game Mode. |
| `report.js` | `mountReport(el, api)` | prefilled GitHub issue for `config.repo`; nothing sent automatically. |
| `theme/chart.js` | `lineChart(svg, data, {labels, max})` | line with soft fill; put the svg in `.card.sheet`. |

"Show Built by Hari" (`showBuiltByHari`) hides the footer on every page except About, which always shows it.

## api
```
api.app.info()            -> {version, platform, arch, ramGb}
api.app.openExternal(url) -> void   // main process: allow only https://github.com/<config.repo>/
api.app.copyText(text)    -> void
api.settings.get()        -> {name, theme, showBuiltByHari, channel:'stable'|'beta', firstRunDone, ...app keys}
api.settings.set(patch)   -> void   // merge + persist (state.applyPatch is the reference logic)
api.updates.getState()    -> {state:'idle'|'checking'|'none'|'downloading'|'ready'|'paused'|'error', version?, paused?}
api.updates.check()       -> void
api.updates.onChange(cb)  -> unsubscribe()   // 'paused' while Game Mode is on
api.report.collect()      -> {version, channel, platform, arch, ramGb, gameMode, recentLog}   // log scrubbed of user name
api.sync.pair()           -> {code}   // only if features.deviceSync
```

## Optional AI plugin (HariAI)
Pass `ai: {firstRun:{title,body,points,yes,no}, mountSection(pane, ctx)}`; `ctx = {api, settings, save, t, h, toggle, choice, ...}`. Without it there is no AI tab and no AI text. See `examples/ai-plugin.js` and `examples/en.ai.json`. The model wizard stays in HariAI.

## Rules
- Nothing here sends data anywhere. UI text goes in `locales/en.json`; use `t('key', {vars})`.
- Excel grid (`.sheet`) only on chart cards and tables. Inter is bundled in `theme/fonts/` (OFL license included); never link Google Fonts.
