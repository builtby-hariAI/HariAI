# Dock model (Wokyis 5-inch screen)

Built by Hari - MIT License

Portable, UI-free models for the 1280x720-point dock screen, in `apple/Packages/HariAICore/Sources/HariAICore/Dock/`.
They have no dependency on Voice, Timers, Reminders or StatsFeed files (those live on other branches), so this branch
builds alone; the app maps its real types to the small input structs below. **Hari decides whether Primus adopts this**;
Primus is private and was not touched.

## Pieces

| File | What |
|---|---|
| `DockState.swift` | `DockStateMachine` (pure; you pass `now`), `DockEvent`, `DockScreen` (idle, listening, thinking, speaking, night, alert), `NightSchedule` |
| `DockInputs.swift` | Input structs and provider protocols (`DockMacStatsProvider`, `DockPCStatsProvider`, `DockNowPlayingProvider`, `DockScheduleProvider`, `DockBrainProvider`), `ClosureDockSource` for tests |
| `DockIdleModel.swift` | `DockIdleModel.snapshot()` returns `DockIdleSnapshot`, all text already formatted |
| `DockLayout.swift` | `DockLayout.plan(screen:content:width:height:)` returns rectangles and font sizes |
| `DockFormat.swift` | Formatting; unknown is always "—" |
| `DockViewModel.swift` | Optional SwiftUI `ObservableObject` glue, only under `canImport(SwiftUI)`; not compiled on Windows |

## State rules

- Screen = alert if any timer/alarm rings (beats night, voice and everything; no timeout).
- Otherwise night if the wall clock is inside `NightSchedule` (default 23:00 to 07:00) and nothing is active.
- Otherwise voice phase (listening, thinking, speaking); `brainBusy` with no voice shows thinking (typed chat); else idle.
- Night wake: push-to-talk, a brain ask, a ringing timer or `.userTouch` wakes it; it stays awake while active and for
  `wakeHold` (20 s) after the last activity, then returns to night.
- Night output: `brightness = dimBrightness` (0.15) with the clock only; after `sleepAfterDim` (10 min) `displayAsleep = true`,
  the app may then sleep the display. The Mac itself never sleeps (keep the IOPM assertion in the app).

## Binding in Primus (the Mac app)

```swift
let idle = DockIdleModel(mac: myMacStats, pcs: myPCStats, nowPlaying: myNowPlaying, schedule: mySchedule, brain: myBrain)
let vm = DockViewModel(model: idle, schedule: NightSchedule(startHour: 23, endHour: 7))   // schedule from settings
// events
voiceHub.subscribe { if case .phase(let p) = $0 { vm.send(.voice(DockVoice(rawValue: p.rawValue)!)) } }
vm.send(.brainBusy(true)) / vm.send(.brainBusy(false))   // around BrainRouter.respond
vm.send(.userTouch)                                      // tap, hotkey
Timer.publish(every: 1...) { vm.refresh() }               // pulls snapshot + ringing count
```

The view switches on `vm.output.screen`, applies `vm.output.brightness`, calls the display-sleep API when `displayAsleep`,
and places views from `vm.layout.placements` (rect, `fontSize`, `maxCharacters`; use `DockFormat.truncated` to cut).

Adapters (all four are about ten lines each):

- **Brain badge:** `DockBrain(routeTarget)` from `BrainRouter.currentTarget()` or the last `RouterEvent.route`.
- **Voice:** `VoicePhase.rawValue` equals `DockVoice.rawValue` (idle/listening/thinking/speaking).
- **Timers:** `HariTimer` to `DockTimerItem(id:label:endsAt:isRinging: state == .ringing)`; reminders to `DockReminderItem`.
- **PC stats (StatsFeed `DeviceStats`):** `link` mapping `.live -> .live`, `.connecting -> .connecting`, `.stale -> .stale`,
  `.offline -> .offline`, `.ended(.sleep) -> .asleep`, other `.ended` -> `.offline`, `.refused -> .unavailable`;
  `receivedAt` copies through (a live feed that goes quiet is aged to stale at 15 s and offline at 60 s by the model);
  numbers from `latest` (nil stays nil and shows "—"). Use `StatsManager.store.devices.values` plus the paired name.
- **Mac stats:** fill `DockMacStats` from PCMSensors (CPU load/temp) and `ProcessInfo` / host stats (RAM). Nil = "—".
- **Now playing:** MediaRemote on the Mac mapped to `DockNowPlaying`.

## Layout rules (1280x720 pt)

Face on the left (34% width), clock 112 pt + date on the right, then rows at 28 pt. When tight, rows shrink to 22 pt
(the minimum; tests assert no text is ever below 22 pt at any size), then rows drop in this order, lowest first:
brain badge, PC stats (last PC first), Mac stats, now playing, next timer/reminder. Clock and face never drop.
Listening/thinking/speaking: large face plus a 36 pt caption. Alert: a 64 pt banner and clock. Night: a 200 pt clock only.

## Tests

`swift test --filter DockTests` (Windows OK): transitions, night schedule and wake/dim/sleep, timer-at-night, formatting,
aggregation, stale/offline PCs, next item choice, layout minimum text size, bounds and drop priority.
