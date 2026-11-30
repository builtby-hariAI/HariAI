<!-- Built by Hari - MIT License -->
# Voice, timers and reminders (work in progress)

## Done and tested on Windows (110 tests pass, 0 failures)
- Voice: `PushToTalkMachine`, `VoiceSession`, `SpokenText`, `LevelMeter`, `IdleReleasingResource` (2 min), `VoicePicker`, cue gate.
- Timers: `TimerScheduler` (wall clock, rings until dismissed, restore after relaunch), `AlarmTone` WAV, tools `set_timer`, `cancel_timer`, `list_timers`.
- Reminders: models, `ReminderDue` parsing, validation, matcher, in-memory store, tools `add_reminder`, `list_reminders`, `complete_reminder`.

## Written but never compiled (Mac must compile)
- `Voice/Apple/AppleSpeechTranscriber.swift` (SpeechAnalyzer on 26, SFSpeechRecognizer on-device fallback)
- `Voice/Apple/AudioOutputDevices.swift` (macOS output pinning)

## Still to write
AppleSpeechSynthesizer (voice picker, pinned output, output level), AppleCuePlayer, AppleTimerAlarm (looping AVAudioPlayer), UNTimerNotifier, wake observer, EventKitReminderStore, then the permission list and 5-minute manual test.
