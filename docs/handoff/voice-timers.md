<!-- Built by Hari - MIT License -->
# Voice, timers and reminders: Mac hand-off

Pre-built on Windows (Swift 6.4.3) so the Mac mini only has to compile and try it. Branch `feat/apple-voice-timers`, on top of `feat/apple-core` (a8638be). Not pushed.

## Result on Windows
`swift build` and `swift test` pass, including the new `VoiceTests`, `TimerTests`, `ReminderTests`. They cover the portable logic: push-to-talk state machine, `VoiceSession` with fakes, spoken-text shortening, level meter, 2-minute idle release, voice picker, wall-clock timer scheduler (sleep, relaunch, ring until dismissed), timer and reminder tools, due-date parsing and validation.

## What the Mac compiles for the first time
All behind `#if canImport(...)`, so Windows never saw them. Files under `apple/Packages/HariAICore/Sources/HariAICore/`:

| File | Framework | Risk |
|---|---|---|
| `Voice/Apple/AppleSpeechTranscriber.swift` | Speech, AVFoundation | Highest. The SpeechAnalyzer part is inside `#if compiler(>=6.2)` and `@available(macOS 26, iOS 26)`; the API names (`SpeechTranscriber`, `AssetInventory`, `bestAvailableAudioFormat`, `AnalyzerInput`) are from memory of the Xcode 26 SDK. If it will not compile, delete the `ModernRecognitionRun` block: the on-device `SFSpeechRecognizer` fallback is separate and still works. |
| `Voice/Apple/AppleSpeechSynthesizer.swift` | AVFoundation | Medium: `AVSpeechSynthesizer.write` into `AVAudioPlayerNode`; also `AppleCuePlayer`. |
| `Voice/Apple/AudioOutputDevices.swift` | CoreAudio (macOS) | Medium: output device list and pinning. |
| `Timers/Apple/AppleTimerAdapters.swift` | AVFoundation, UserNotifications, AppKit/UIKit | Low: `AppleTimerAlarm`, `UNTimerNotifier`, `HariNotificationPresenter`, `TimerWakeObserver`. |
| `Reminders/Apple/EventKitReminderStore.swift` | EventKit | Low: macOS 14 / iOS 17 access calls are under `#available`, older ones below that. |

Expect compile errors or Sendable warnings only. Package.swift is unchanged (macOS 13 / iOS 16 deployment targets allow the fallbacks).

## Wiring (the app does this; not done here)
```swift
let timers = TimerScheduler(alarm: AppleTimerAlarm(), notifier: UNTimerNotifier(),
                            persistence: FileTimerPersistence(url: <support folder>/timers.json))
await timers.restore()                      // at launch
_ = TimerWakeObserver(scheduler: timers)    // keep a reference
UNUserNotificationCenter.current().delegate = HariNotificationPresenter()   // keep a reference
tools += TimerTools.all(scheduler: timers) + ReminderTools.all(store: EventKitReminderStore())
let voice = VoiceSession(transcriber: AppleSpeechTranscriber(), speaker: AppleSpeechSynthesizer(settings: ...),
                         cues: AppleCuePlayer(settings: ...)) { text in try await <brain>.reply(text) }
// Orb press, global hotkey and the iPhone Action button all call voice.pressDown() / voice.pressUp().
// Game Mode: voice.setPaused(true). Timers keep ringing in Game Mode.
// Face: voice.eventHub.subscribe { event in ... }  (.micLevel, .outputLevel, .phase, .partialText)
```
Ask for notification permission once with `UNTimerNotifier.requestPermission()` (for example when the first timer is set).

## Permission prompts Hari will see
1. **Microphone**, first time he holds the orb or hotkey. Needs `NSMicrophoneUsageDescription` in Info.plist.
2. **Speech Recognition**, same moment. Needs `NSSpeechRecognitionUsageDescription`.
3. **Notifications**, when the first timer is set (backup banner and sound).
4. **Reminders**, first time he adds or lists a reminder. Needs `NSRemindersFullAccessUsageDescription` (macOS 14+/iOS 17+) and `NSRemindersUsageDescription` (older), plus the `com.apple.security.personal-information.reminders` entitlement if the Mac app is sandboxed.
5. On macOS 26 / iOS 26, a one-time **speech model download** (no prompt). After that it is fully on device.

A missing Info.plist string crashes the app at the prompt, so add them first. The global hotkey may need Accessibility or Input Monitoring depending on how the app registers it (not part of this package).

## 5-minute manual test
1. (1 min) `swift test` in `apple/Packages/HariAICore`: all green on the Mac too.
2. (1 min) Launch the app. Hold the orb, say "what time is it", release. Allow Microphone and Speech Recognition. Expect: soft start tick, live partial text, soft stop tick, a short spoken answer. Mute cues in settings: ticks stop, voice stays.
3. (1 min) Hold the orb while it is speaking: speech stops and it listens again. Cancel mid-listen: nothing is spoken. Turn Game Mode on: the orb does nothing.
4. (1 min) Say "set a 10 second timer called tea". Allow Notifications. After 10 s the alarm loops until you cancel it ("cancel the tea timer"). Then set a 5 minute timer, sleep the Mac a minute, wake it: the time left is correct. Set a 20 second timer, sleep the Mac past it, wake: it rings at once.
5. (1 min) Say "add milk to my shopping list". Allow Reminders. Check the Reminders app: "milk" in a list called Shopping. Say "what is on my shopping list", then "tick off milk". Say "remind me tomorrow at 9 to call the bank" and confirm a 9:00 due time.
6. Memory: after 2+ idle minutes the speech engine memory drops in Activity Monitor and reloads on next use.

## Limits
- A sleeping Mac cannot ring; the timer rings on wake. On iPhone the backup notification fires on time.
- iOS cannot loop an alarm from the background beyond the notification sound.
- Output device is pinned on macOS only (built-in speaker by default, or `VoiceSettings.outputDeviceUID`). iOS follows the system route.
- `cancel_timer`, `list_timers`, `list_reminders`, `complete_reminder` are not in hari-app-kit spec/tools.json yet (only `set_timer`, `add_reminder`). Add them there.
- No Ollama, no network calls, no personal data in this code.
