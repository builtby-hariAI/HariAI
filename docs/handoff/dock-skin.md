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

## Files the Mac must compile (first time)

`Sources/HariAIDockUI/DockTheme.swift`, `DockBackground.swift`, `DockStore.swift`, `DockRootView.swift`, `DockScreens.swift`. The views are thin: text, rectangles and font sizes come from `DockFrame`; every colour, font, weight, spacing, opacity, frame rate and icon name comes from `DockTheme` (one struct, change the design there); every word is in `DockStrings`
(never compiled; written on Windows). Everything in `Sources/HariAIDock` already builds and tests on Windows.
Likely fixes: `onChange(of:)` closure form (macOS 14 deprecates the one-argument form), `Font.custom("Inter")` fallback, `.placed` helper generics.

## Mac tasks left from the packet

1. **Display detection (task 1/2):** log `NSScreen.screens` (frame, scale, name); put the borderless full-screen window on the Wokyis panel;
   confirm the real resolution and 1x or scaled. The UI already adapts to the window size; if the size is not 1280x720, also change
   `DockLayout.designWidth/Height` and re-run the tests.
2. **Touch (task 2):** confirm the panel sends touch as mouse events. Targets are the whole face and the whole screen; the face reports down and up.
3. **Keep-awake (task 11):** IOPM assertion `PreventUserIdleSystemSleep` for as long as the app runs (`plan.keepMacAwake` is always true). When
   `frame.plan.displayAsleep` is true, sleep the display only; wake it on any touch or key (then send `.userTouch`).
4. **Providers (tasks 5, 6, 7, 8):** Mac CPU/RAM/temp, timers and reminders, PC stats mapping, MediaRemote now playing.
5. **Brains (task 9):** register `ClaudeCLIBrain` under `.cloud`, `HomeBrain` in-process under `.home`, `OnDeviceBrain` under `.local`.
6. **Hotkey and audio (task 10):** global key monitor, `AudioOutputDevices` choice.
7. **Soak (task 12):** 24 h, CPU under 5% idle, memory flat.

## Checks to run

- `cd apple/Packages/HariAICore && swift test` (Core and Dock tests; `swift test --filter HariAIDockTests` for the dock only).
- Xcode build of the Primus target; screenshot idle, listening, speaking, night, alert at the real size.
- Idle CPU under 5% in Activity Monitor; the colon blinks only in idle; night is black with no grid.
- Hold the key and say "what time is it": listening, thinking, speaking in order. Tap while speaking stops it. Tap while idle then tap again sends.
- Kill the `claude` login: the next ask shows "Switched to Home"; kill both: on-device answers.
- Turn the PC off: its row shows "PC offline" after 60 s with dimmed last numbers or dashes, never 0. Turn stats sharing off on the PC: "Stats sharing off".

## Commute

`CommuteSource` / `CommuteETA` (HariAIDock) feed the dock and the briefing. `MapKitCommuteSource` was written blind on Windows (behind `#if canImport(MapKit)`), so the Mac must check it. Wrap it in `CachedCommuteSource` (5 minute cache, 1 minute back-off after a failure) and give it a `CommuteSettingsStore` file in the app's local support folder, not in anything that syncs.

- Build for macOS and iOS; fix any MapKit or CoreLocation API drift (`MKDirections.calculateETA`, `MKMapItem(placemark:)`, `CLGeocoder`).
- Location permission: expected NOT needed, because origin and destination are fixed addresses and geocoding plus the `MKDirections` ETA do not read the device position. Confirm there is no permission prompt and no location usage string is required; if a prompt appears, find out why and report it.
- Confirm no API key or special entitlement is needed (check the sandbox network-client entitlement).
- Check `typicalMinutes` makes sense: it comes from a second ETA request dated the next weekday at the same clock time. If the numbers look wrong, drop it and show the delay text only.
- Privacy: no address in logs (watch Console while it runs), none in the hub hello or the sync files, none in `CommuteETA` output. `CommuteTests` covers the payloads.
- Check "Not connected" shows with no settings, no network, or a bad address, and that 18 min against 12 typical reads "18 min, 6 min longer than usual".
