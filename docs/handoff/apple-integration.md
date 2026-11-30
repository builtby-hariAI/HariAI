<!-- Built by Hari - MIT License -->
# Apple integration: what the Mac compiles and checks

Branch `feat/apple-integration` = `feat/apple-core` + `fix/apple-review` + `feat/apple-nearby-face` + `feat/apple-voice-timers` + `feat/ios-app` + `feat/apple-home-hub` + `feat/apple-stats-consumer` + `feat/apple-setup-profile` + `feat/apple-dock-model`, plus the glue below. Also read `stats-consumer.md`, `setup-profile-swift.md`, `dock-model.md`. Per-branch detail stays in `review-fixes.md`, `nearby-face.md`, `voice-timers.md`, `ios-app.md`, `home-hub.md`, `windows-precompile.md`. Windows results are in the commit message and the section at the end.

## Glue added in this branch (never compiled with SwiftUI/Apple frameworks)
- `HariAICore/Face/VoiceFaceLink.swift` (portable, tested): Voice -> Face. Mic level drives the face while listening, speaker level while speaking, 0 otherwise; Game Mode pause shows `sleep`.
- `BuiltinTools.all(timers:reminders:)`: registry now holds `set_timer`, `cancel_timer`, `list_timers`, `add_reminder`, `list_reminders`, `complete_reminder`. Spec names are `set_timer` and `add_reminder`; the other four are not in `hari-app-kit/spec/tools.json` yet, add them there.
- `apple/App/AppModel.swift`: builds `TimerScheduler` (file `timers.json`), `EventKitReminderStore`, `VoiceSession`, `TimerWakeObserver`, `HariNotificationPresenter`; `faceLevel`, `faceStyle`, `talkDown/talkUp/talkCancel`; spoken questions use the same router and tools as chat. Kept the Mac's a8638be `setRole` fix.
- `apple/App/FaceView.swift` is now a thin wrapper over `HariFace` (the placeholder and its own `FaceState` enum are gone; `FaceState` is HariAICore's, with `.sleep`). `RootView`, `ChatView` (hold-to-talk), `iOS/ChatScreen` (mic button, `hariai://talk` starts listening), `IOSRootView` updated.
- `project.yml` + `HariAI-Mac.entitlements`: Reminders usage strings and `com.apple.security.personal-information.reminders`.

- iOS `HTTPHubControl` now speaks the hub API: `/api/control/{targets,stats?target=,game_mode,open_app}`, bodies `{target,active}` and `{target,app}`, stats `{target,stats}` (tests in `HTTPHubControlTests`). Name clashes with Core fixed (`SendProgress`, `HubControlFailure`, `SendError`, `CaptureReminderError`).
- App lock: if the passcode is removed later, the lock switches itself off with a visible warning instead of locking the owner out.
- Hub hardening (`HomeHub/HubResilience.swift`, used by `HubListener`, Mac only): at most 16 open connections (6 per address), 30 s read idle, 120 s stream idle, 10 min hard cap, and a listener that fails after ready restarts with 1/2/4/8/16/30 s backoff and reports status via `onStatus`. Check on the Mac: kill and restore Wi-Fi/Tailscale, status line follows.
- Dock: `Dock/DockAdapters.swift` maps real `VoicePhase`, `HariTimer`, `ReminderItem`, `StatsLink`/`DeviceStats` onto the dock inputs (tested). Providers over actors and MediaRemote/PCMSensors stay in the app.

## Not wired yet (the Mac does this)
- Home hub: `HubHost` implementation, `HubCore` + `HubListener` start/stop from Settings "Devices" (see `home-hub.md` step 2). Add the hub token to pairing and replace `NoTokenSource` in `IOSServices.swift`.
- Nearby: build `NearbyAppleService` and replace `StubNearbySender` on the phone; Mac UI for accept prompt and PIN.
- Info.plist for Nearby (`NSLocalNetworkUsageDescription` already present); multicast entitlement needs an Apple request (typed addresses work without).
- Voice replies on iPhone are spoken only; they do not appear in the chat transcript.

## Compile checklist, most likely errors first
1. `apple/App/AppModel.swift` (new): `UNUserNotificationCenter`/`HariNotificationPresenter` under `#if os(macOS) || os(iOS)`, `VoiceSession` closure capturing `self`, `FaceStyle.parse(settings.values.synced["faceStyle"]?.value.string)` (`SyncedSetting.value` is JSONValue). Also `ModelConfirmer` and `withTaskCancellationHandler` from review fixes, `ListenerState`, `confirmWipe`.
2. `Voice/Apple/AppleSpeechTranscriber.swift`: SpeechAnalyzer block (`#if compiler(>=6.2)`); API names from memory. If it fails, delete `ModernRecognitionRun`; the `SFSpeechRecognizer` fallback is separate.
3. `Voice/Apple/AppleSpeechSynthesizer.swift` (`AVSpeechSynthesizer.write` into `AVAudioPlayerNode`, `AppleCuePlayer`), `AudioOutputDevices.swift` (CoreAudio).
4. `Timers/Apple/AppleTimerAdapters.swift`, `Reminders/Apple/EventKitReminderStore.swift` (low risk).
5. Nearby Apple files: `NearbyAppleIdentity` (Keychain identity by label), `NearbyAppleServer` (`NWListener`, client-cert fingerprint via `sec_protocol_metadata_access_peer_certificate_chain`; a client without a cert must arrive with no chain and get 403), `NearbyAppleTransport` (URLSession delegate pins the server leaf), `NearbyAppleDiscovery` (multicast 224.0.0.167:53317), `NearbyAppleService`. Interop test with LocalSend or the kit's `scripts/interop.js`.
6. `Face/FaceView.swift` (`HariFace`): compiles; four styles look like `packages/face/demo.html`; glow, the "z" anchor, pixel style crisp.
7. Sync/network from review fixes: `bindListener` (NWListener `.waiting` and restart), `Tailscale.privateLANAddress()` (getifaddrs), `ClaudeCLIBrain` runner. `claude --help` must list `--tools` and `--append-system-prompt-file`; otherwise send the system text on stdin.
8. Home hub: `HubListener.swift` (`NWListener` on the Tailscale address only), `CLITailscaleWhois`, `HubRouterFactory.macDefault`.
9. iOS screens `apple/App/iOS/*`: `IOSServices` (`objectWillChange` sink, `app.toolRunner`/`app.router` from `@Sendable`), `IOSAdapters` (`SyncService.pair(host:promptCode:)`), `SendScreen` (`fileSize` optional), name clash `DisplayMessage` (app vs package; screens use `HariAIAppModel.DisplayMessage`).
10. Package notes: tools-version 5.9 (Swift 5 mode, Sendable warnings not errors). SwiftPM resolves `swift-crypto` once (needs network; `Package.resolved` committed).

Commands:
```sh
cd apple/Packages/HariAICore && swift build && swift test      # expect Windows count + 1 (trash test)
cd ../HariAIAppModel && swift test
cd ../.. && cp Config/Local.xcconfig.example Config/Local.xcconfig   # Personal Team ID
brew install xcodegen && xcodegen generate && open HariAI.xcodeproj
```
Free signing for the iPhone: Developer Mode on, Apple ID in Xcode, cable and Trust, Team ID in `Local.xcconfig`, Run, trust the profile in Settings > General > VPN & Device Management. The app stops opening after 7 days; plug in and Run again.

## Info.plist and entitlements (must exist before the first prompt, or the app crashes)
Microphone, Speech Recognition, Face ID, Local Network, Reminders (full access + legacy) are set in `project.yml`. Mac entitlements: audio-input, reminders, apple-events. If you sandbox the Mac app: `network.server`, `network.client`, and a writable receive folder. Notifications ask at runtime.

## Permission prompts in order
Microphone, Speech Recognition (first hold of the orb); Notifications (first timer); Reminders (first reminder); macOS firewall "accept incoming connections" (first hub or Nearby start); iPhone Local Network (first reach to the hub); Face ID (app lock). On macOS 26/iOS 26 a one-time speech model download.

## 10-minute manual test
Mac (6 min)
1. (1) Run both package test suites: green. Launch the app; two "add this" cards if no key is set.
2. (2) Hold the orb, say "what time is it", release. Allow Microphone and Speech. Expect tick, live partial text, short spoken answer; the face eyes/ring move with your voice while listening and with the speech while answering, then settle. Hold the orb during speech: it stops and listens. Game Mode on: orb does nothing, face sleeps.
3. (1) "Set a 10 second timer called tea": allow Notifications; alarm rings until "cancel the tea timer". Set 5 minutes, sleep the Mac a minute, wake: time left is right.
4. (1) "Add milk to my shopping list": allow Reminders; check the Reminders app. "Tick off milk". "Remind me tomorrow at 9 to call the bank": 9:00 due.
5. (1) Settings > face style: all four render. Check `actions.log` has set_timer and add_reminder lines and an undo works for a trashed file.
6. (1) Devices on; Pair a device shows 6 digits; `lsof -iTCP:47822 -sTCP:LISTEN` shows only the Tailscale 100.x address (only once HubHost is wired).

iPhone (4 min, Tailscale on both)
7. (1) Open the app: soft grid, chat shows setup cards. Turn on App lock: background 40 s, return, Face ID asked.
8. (1) Devices: pair with the Mac using the digits; both lists show each other. Ask "capital of France": bubble says Home brain. Mac Game Mode on: "busy with a game" or Claude answers.
9. (1) Hold the mic in Chat, ask for a 20 second timer: notification arrives on time. Capture a note and sync: it appears on the Mac.
10. (1) Send tab: the file card says Nearby is not set up (expected until wired). Send "hariai://talk" from Notes: Chat opens listening.

## Wire and spec items to fix elsewhere
Kit spec: add `cancel_timer`, `list_timers`, `list_reminders`, `complete_reminder`, hub control endpoints (`/api/control/*`), `GET /api/caps`; move the Node brain server to commit-then-reveal pairing; tombstones/wipe/unpair are behind `SyncService.Config.extensions`. Rename tailnet machines to neutral names before enabling `tailscale serve` HTTPS.

## Review round 3 and iOS review: what changed (Mac: compile and try these)
- `Util/SafeInt.swift`: one conversion helper; every `Int(Double)` on peer, model or file data now goes through it (stats RAM, dock, setup version, timers, hub devices.json, iOS formatting, send progress).
- Voice: `VoiceSession` closes the mic when released before `start` finishes, ignores a stale `pressUp`, and `speechFinished` carries a turn id; the transcriber throws `VoiceStartError.noMicrophone` (event `.problem(.noMicrophone)`) before `installTap`. Check on a Mac mini with no mic.
- Stats feed: no recv retry loop (7 day wait, watchdog marks stale/offline), failed start closes the session and cannot clobber a newer subscriber, store announces only real changes on the main queue.
- Hub: audit lines (`system_stats`, `game_mode`, `open_app`) via `HubHost.audit` (append them to actions.log in the app's host), bad commit does not burn the pairing window, per-address pairing bucket is charged first, 15 s request-read deadline enforced by a timer (slow-loris), `start()` guarded against double bind.
- Setup: `importSetup` needs a valid pairing HMAC and `confirm` for any role/hub/transports/sync change (kit rc2); vectors regenerated from kit rc2; legacy `sync:true` no longer turns on personality.
- Tools: `set_timer`/`add_reminder` return `{id}` (8 hex) and are undoable (`ToolRunner(undoHandlers:)`, `undoAction(id:)`); `list_timers`/`list_reminders` return the spec JSON; `include_done`; `cancel_timer`/`complete_reminder` take `id`. Saved timers are validated on restore. The alarm falls back to the default output when its pinned device is gone.
- Nearby: `stop()` is async and awaited by `start()`; reads time out (30 s idle, 15 s head), max 32 connections. CLI runner: on timeout the stream finishes at once and the process tree is killed (pkill -P, then KILL); uses `/usr/bin/pkill`.
- iPhone: real hub token through `HubControlPairer` (Devices > Set up control: phone shows 6 digits, type the hub's digits), `/api/caps` first, `peer_mismatch` has its own message, unknown Game Mode shows a dash, failed refresh clears old numbers, late replies for another device are dropped, unpair asks first, lock cover hides content from VoiceOver/taps and drops the keyboard, background stops chat/mic, layout follows the size class, app lock falls back to no lock if the passcode is removed and a clock set back counts as away.
- Not done: Dynamic Type everywhere (L1), security-scoped URL balancing (L3), Tailscale-range check for the typed host (L4), SpeechAnalyzer finish timeout, SettingsScreen/Lock UI strings review.
