# Dock skin (Option A): Primus as a thin SwiftUI skin over HariAICore

Built by Hari - MIT License

Hari chose **Option A** for the Wokyis 5-inch dock (Mac mini). The private Primus app keeps no brain, voice, timer, stats or sync code.
It imports two products from the `HariAICore` package, which live in `apple/Packages/HariAICore`:

| Product | Target / path | Builds on | What |
|---|---|---|---|
| `HariAIDock` | `Sources/HariAIDock` | everywhere (tested on Windows) | all dock logic, no UI |
| `HariAIDockUI` | `Sources/HariAIDockUI` | Apple only (every file is `#if canImport(SwiftUI)`; empty module elsewhere) | SwiftUI views that only draw a `DockFrame` |

The dock-model files that already existed (`DockStateMachine`, `DockIdleModel`, `DockLayout`, `DockFormat`, adapters) stay in `HariAICore/Dock`.
The Primus packet is `_hari-plan/PRIMUS-DOCK-PACKET.md`. **Two packet rules changed:** no wake word and no always-on listening
(touch, tap or push-to-talk key only), and the brain order is **Claude first** (`DockController.brainOrder = [.cloud, .home, .local]`), not hub first.

## What is in HariAIDock

| File | What |
|---|---|
| `DockController.swift` | `DockController`: one object that owns the state machine, idle model, conversation and burn-in rules. `frame` (a `DockFrame` the view draws), `tick()` (1 s), `send(_:)`, `attach(to: VoiceEventHub)`, `ask(_:)` (the `VoiceSession.Ask`), `faceLevel`, `resize`. `DockController.makeRouter(brains:)`. `DockBrainBox` for the badge. |
| `DockInput.swift` | `DockInputController` (actor): face down/up, hotkey down/up, other taps. Hold to talk; quick tap toggles (closed after 20 s); tap while speaking cancels; night touch only wakes; alert tap dismisses; the mic never opens on its own. `DockPolicy` constants. |
| `DockPCRows.swift` | PC rows: "PC offline", "Stale", "PC asleep", "Connecting", "Stats sharing off"; dashes, never zero; game badge only while live. |
| `DockBurnIn.swift` | 3x3 pixel orbit (6 pt, every 5 min, also at night), grid and haze to 50% after 30 idle minutes, clock colon blink (idle only), `DockDisplayPlan` (brightness, grid/haze on or off, display asleep, keep Mac awake). |
| `DockConversation.swift` | Transcript, streaming reply, captions: "Switched to Cloud" (2 s), "PC busy (Game Mode)", mic problems. |
| `DockStrings.swift` | Every word the dock shows (`DockStrings`), plus `DockTone` and `DockLine` (final text, tone and placement of each idle row). |

Game Mode: the dock does nothing special on the Mac mini. A PC in Game Mode shows the game badge on its row. If the home brain refuses
with `refused("game_mode")` the dock shows "PC busy (Game Mode)"; the router already falls through to the next brain once. No retry loop.

## Primus app: how to import

A small app target (one SwiftUI `App`) plus the package dependency. In Xcode: File > Add Package Dependencies > Add Local >
`apple/Packages/HariAICore`, then add `HariAICore`, `HariAIDock`, `HariAIDockUI` to the Primus target. With SwiftPM, in the Primus `Package.swift`:

```swift
dependencies: [.package(path: "../HariAI/apple/Packages/HariAICore")],
targets: [.executableTarget(name: "PrimusDock", dependencies: [
    .product(name: "HariAICore", package: "HariAICore"),
    .product(name: "HariAIDock", package: "HariAICore"),
    .product(name: "HariAIDockUI", package: "HariAICore")])]
```

Wiring (all of it, about 40 lines):

```swift
let hub = VoiceEventHub()
let router = DockController.makeRouter(brains: [.cloud: claudeCLIBrain, .home: homeBrain, .local: onDeviceBrain])
let dock = DockController(router: router, mac: MyMacStats(), pcs: MyPCStats(), nowPlaying: MyNowPlaying(), schedule: MySchedule())
dock.attach(to: hub)
let voice = VoiceSession(transcriber: AppleSpeechTranscriber(...), speaker: AppleSpeechSynthesizer(...), events: hub, ask: dock.ask)
let input = DockInputController(voice: voice, screen: { dock.frame.screen }, send: dock.send, dismissAlert: { timers.stopRinging() })
let store = DockStore(controller: dock)
store.onInput = { i in Task { await input.handle(i) } }
Task { while true { try? await Task.sleep(nanoseconds: 1_000_000_000); await input.tick() } }   // closes a forgotten tap-toggle turn
// Window: DockRootView(store: store).onAppear { store.start() }
// Global hotkey (Right Option by default): flagsChanged monitor -> input.handle(.hotkeyDown / .hotkeyUp)
```

Providers the app writes (cheap cached reads; `DockMacStatsProvider`, `DockPCStatsProvider`, `DockNowPlayingProvider`, `DockScheduleProvider`).
PC stats map with `DockPCStats(deviceStats, name:)`, timers with `DockTimerItem(HariTimer)`; see `dock-model.md`.

## Apple-only files (compiled and verified on the Mac)

All in `apple/Packages/HariAICore/Sources/HariAIDockUI/`. Written on Windows; compiled on macOS as-is on 2 Dec 2026 against 7d26b01 (374 tests, 0 failures, no changes needed):
`DockTheme.swift`, `DockBackground.swift`, `DockStore.swift`, `DockRootView.swift`, `DockScreens.swift`, `HomeHubScreen.swift`, `MonitorScreen.swift`, `TradingDeskScreen.swift`.
Also first-time on the Mac: `HariAICore/Face/FaceView.swift` (the `night:` parameter). Everything in `Sources/HariAIDock` (including `DockRouter.swift`, `DockSchedule.swift`, `DockSettings.swift`, `HomeHubModel.swift`, `MonitorModel.swift`, `TradingDeskModel.swift`) already builds and tests on Windows.
Views are thin: every colour, font, spacing and frame rate comes from `DockTheme`, every word from `DockStrings`.
Likely fixes: `onChange(of:)` closure form, `Font.custom("Inter")` fallback, `.placed` helper generics.

## Screen routing (DockRouter, DockScreenHub, DockStore)

`DockStore(controller:hub:)`: pass a `DockScreenHub` to get the day plan; without a hub the dock shows idle or voice as before. The store ticks the controller, then the hub, and publishes `route` and `screens`.
Routes: alert, voice (listening/thinking/speaking), night (off during 02:00-07:00), else the slot: home until 9:30, desk 9:30-16:00, evening (idle face) after 16:00, weekends free (idle). `monitor` is manual only (iPad `POST dock/screen`, hotkey) or the PC-started-gaming auto-switch when `MonitorOptions.autoSwitchOnGaming` is on. A manual choice lasts until the next schedule boundary.
Refresh: home 1 s, monitor 2 s, desk 15 s, night 30 s, off never (the store drops to one 30 s guard tick so a ringing timer can wake the display). Night shows no face and the face pacer pauses (`HariFace(night:)`).
Hub wiring: `DockScreenHub(control:sources:monitor:desk:)`; feed PC readings to `hub.ingestPC(_:)`, call `hub.pcLost()` when the feed drops.

## 10-minute Mac checklist

1. `cd apple/Packages/HariAICore && swift test` (Core and Dock tests pass).
2. Build the Primus target; fix SwiftUI compile errors in the 8 UI files above.
3. Launch with a hub: home shows on a weekday morning; force home, desk, monitor, auto from the iPad (`dock/screen`).
4. Right Option switches screen and wakes a night display; the override clears at the next boundary.
5. Start a game on the PC with auto-switch on: monitor appears; with it off: it does not.
6. Clock past 23:00: no face, dim clock. Past 02:00: black, near-zero CPU in Activity Monitor.
7. Check the Wokyis resolution (no touch on it); the talk key shows "No microphone".
## Mac tasks left from the packet

1. **Display detection (task 1/2):** log `NSScreen.screens` (frame, scale, name); put the borderless full-screen window on the Wokyis panel;
   confirm the real resolution and 1x or scaled. The UI already adapts to the window size; if the size is not 1280x720, also change
   `DockLayout.designWidth/Height` and re-run the tests.
2. **Touch (task 2):** confirm the panel sends touch as mouse events. Targets are the whole face and the whole screen; the face reports down and up.
3. **Keep-awake (task 11):** IOPM assertion `PreventUserIdleSystemSleep` for as long as the app runs (`plan.keepMacAwake` is always true). When
   `frame.plan.displayAsleep` is true, sleep the display only; wake it on any touch or key (then send `.userTouch`).
4. **Providers (tasks 5, 6, 7, 8):** Mac CPU/RAM/temp, timers and reminders, MediaRemote now playing. **PC stats mapping (task 7) is done, see below.**
5. **Brains (task 9):** register `ClaudeCLIBrain` under `.cloud`, `HomeBrain` in-process under `.home`, `OnDeviceBrain` under `.local`.
6. **Hotkey and audio (task 10):** global key monitor, `AudioOutputDevices` choice.
7. **Soak (task 12):** 24 h, CPU under 5% idle, memory flat.

## Checks to run

- `cd apple/Packages/HariAICore && swift test` (Core and Dock tests; `swift test --filter HariAIDockTests` for the dock only).
- Xcode build of the Primus target; screenshot idle, listening, speaking, night, alert at the real size.
- Idle CPU under 5% in Activity Monitor; the colon blinks only in idle; night is black with no grid.
- Hold the key and say "what time is it": listening, thinking, speaking in order. Tap while speaking stops it. Tap while idle then tap again sends.
- Kill the `claude` login: the next ask shows "Switched to Home"; kill both: on-device answers.
- Turn the PC off: its row shows "PC offline" after 15 s with dimmed last numbers or dashes, never 0. Turn stats sharing off on the PC: "Stats sharing off".

## PC stats provider (Mac task 4, done)

Files: `HariAIDock/PCHubSnapshot.swift` (tolerant decoder and mappers) and `HariAIDock/PCStatsProvider.swift` (HTTP fetch and the feed). Tests: `PCHubSnapshotTests` (12).

- Decoder: `PCHubSnapshot.decode(Data)` accepts the bare `/stats` shape or `{ok, data}`; unknown fields ignored; null, missing or wrong-typed fields are nil, never 0. Garbage or `ok:false` gives nil.
- Mapping: `monitorSample()` gives a `MonitorPCSample` (net bytes/s converted to kbps, `game` set means gaming; no `game` key, or a malformed one, means unknown; explicit `game: null` means not gaming). `dockStats(...)` gives a `DockPCStats` for the idle rows and home tiles.
- Staleness: a snapshot older than 15 s (measured from the Mac receive time of the last successful fetch; the PC `ts` is display only, so clock skew does not matter) becomes link `.offline`, so rows read "PC offline" with dashes.
- HTTP: `HTTPPCStatsProvider(baseURL:)` does GET `{base}/stats` with a 5 s timeout. Only built where URLSession exists (macOS, iOS, FoundationNetworking). The base URL comes from the paired-device record; nothing is hard-coded.

Wiring (Mac app):

```swift
let feed = PCStatsFeed(provider: HTTPPCStatsProvider(baseURL: pairedPCURL), deviceID: pcID, name: pcName)
// pass `feed` as the `pcs:` provider to DockController / HomeHubModel / DockIdleModel
// every ~2 s:
if let sample = await feed.refresh() { hub.ingestPC(sample) }   // "PC started gaming" fires from here
else if feed.isOffline() { hub.pcLost() }                         // re-arms auto-switch
```

Not done: `GET /stats/game` is not called (the game block is already in `/stats`); "Stats sharing off" needs the PC to answer `ok:false` distinctly, which currently just reads as offline.


## Free mode view (blind)

Written on Windows without a compiler. File to compile: `apple/Packages/HariAICore/Sources/HariAIDockUI/FreeModeScreen.swift`
(`FreeModeScreen(frame:)`, draws a `FreeModeFrame` from `FreeModeModel.build`; route is a TODO comment, not wired).

Check on the Mac:
1. Build the HariAIDockUI target in Xcode; fix any compile errors in that one file.
2. Route it (TODO in the file), feed `FreeModeModel.build(now:sources:)` with stub sources, and screenshot at 1280x720: four cards, nothing clipped or scrolling.
3. Turn each section off in `FreeModeOptions` and check the others stay put; with no sources, each card shows "Not connected".
