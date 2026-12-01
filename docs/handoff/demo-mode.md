<!-- Built by Hari - MIT License -->
# Demo mode

Lets Hari film the app without showing private data. `DemoBrain` (`HariAICore/Demo/DemoBrain.swift`) implements the same `Brain` protocol as the real brains, plus the other fixed calls: `log` (kept in memory only) and `pageData(_:)` for each screen (home, notes, timers, stats, food, weather, markets), and the dock providers. It shows a made-up person, Alex, with sample notes, timers, stats, a food log, weather and index quotes (SPY, QQQ, DIA, IWM) only, never positions or profit and loss. Answers are fixed. It makes no network calls and has no path or store, so nothing real is read or written (a test checks this).

## Turning it on (Mac)
Any one of these:
- Setting: `demoMode` true in settings.json (or `SettingsStore.update { $0.demoMode = true }`).
- Launch flag: `open -a HariAI --args --hariai-demo`.
- Environment: `HARIAI_DEMO=1`.

The app calls `DemoMode.isOn(settings:)` at start. When it returns true, build `DemoBrain()` instead of the router's brains and use it as the dock providers and page data source; do not open the real stores (notes, memory, actions.log, timers). Turn it off by removing the setting or flag and restarting.
