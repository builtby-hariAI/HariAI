<!-- Built by Hari - MIT License -->
# Demo mode

Lets Hari film the app without showing private data. `DemoBrain` (`HariAICore/Demo/DemoBrain.swift`) implements the same `Brain` protocol as the real brains, plus the other fixed calls: `log` (kept in memory only) and `pageData(_:)` for each screen (home, notes, timers, stats, food, weather, markets), and the dock providers. It shows a made-up person, Alex, with sample notes, timers, stats, a food log, weather and index quotes (fictional symbols DEMO1 to DEMO4, labelled "Demo data") only, never positions or profit and loss. Answers are fixed. It makes no network calls and has no path or store, so nothing real is read or written (a test checks this).

## Turning it on (Mac)
Any one of these:
- App preference: `defaults write <bundle id> hariai.demo -bool true` (read from UserDefaults, not from the data folder).
- Launch flag: `open -a HariAI --args --hariai-demo`.
- Environment: `HARIAI_DEMO=1`.

The app calls `DemoMode.isOn(defaultsFlag:)` at start and passes the result to `AppWiring.build(demo:factory:)`. In demo mode the real factory is never called: no real paths, stores, sync, hub or stats clients are built, and `AppModel` uses `services.demo` as the only brain and page data source. Demo stores are in memory or in a throwaway temp folder. Turn it off by removing the setting or flag and restarting.
