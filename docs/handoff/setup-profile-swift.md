<!-- Built by Hari - MIT License -->
# Setup profile, Swift port (Mac / iPhone / iPad)

Branch `feat/apple-setup-profile` (from `feat/apple-home-hub`). Local only, nothing pushed.
Swift code: `apple/Packages/HariAICore/Sources/HariAICore/Setup/`. Tests: `Tests/HariAICoreTests/SetupTests.swift`.

## What it is

A line-for-line port of the kit's `packages/setup` (branch `feat/setup-profile`, `spec/setup-profile.md`) so Apple apps choose
roles exactly like Windows. Same JSON shape (explicit nulls included), same rules, same messages, same hashes.

| Swift | Node |
|---|---|
| `SetupProfile` (typed, `.json`, `init(json:)`), `SetupPreset.hari/friend/make` | `profile.js` |
| `SetupValidator.validate(JSONValue)` -> `SetupValidation` | `validate.js` |
| `SetupMigrate.migrate(JSONValue)` (v1 -> v2, refuses newer) | `migrate.js` |
| `SetupConflicts.detect(profile, peers:, ctx:)` | `conflicts.js` |
| `SetupDecider.decide(profile, caps:, peers:)` -> `SetupDecision` | `decide.js` |
| `SetupPortable.exportSetup / importSetup` (sha256 + optional pairing-key HMAC) | `portable.js` |
| `SetupWizard` (`start/current/answer/back/finish/preview`) | `wizard.js` |
| `SetupStore.save/load` (atomic write, `.bak`) | `store.js` |

Validation takes parsed JSON so a damaged or hand-edited file is reported, never trapped. Hashes use the existing
`SyncCrypto` (CryptoKit on Apple, swift-crypto elsewhere). `os` in caps uses Node's names: `win32`, `darwin`, plus `ios`.

Typical app flow: run `SetupWizard`, `finish` gives a profile; `SetupStore.save`; on launch `SetupStore.load`, gather `SetupCaps`
and the peers from `Nearby`/pairing, call `SetupDecider.decide`, start only what `services` and `listeners` say.

## Decision from the lead: Game Mode holds only the local AI

Kit behaviour was "pause stops the whole assistant". Now `pause` and `light` both hold only this device's local model/GPU.
Hub chat (home brain), Claude CLI, own-key and a hub serving its non-local brain keep working.
Differences from the kit's `decide()` (the vectors encode the new behaviour):

- `assistantPaused` is gone; `localAiHeld` replaces it. Brain reason `game-mode-pause` no longer exists.
- `paused_game_mode` card shows when Game Mode holds AND local models are enabled.
- `add_model` no longer depends on pause. Warning text: `game mode <x>: local model stopped, cloud or hub chat still available`.

The kit itself is untouched. To keep Windows identical, port the same change into `decide.js` and `spec/setup-profile.md`
(Game Mode bullet) and the Windows pause handling. Until then Windows still pauses everything.
Generator: `generator/decide-local-ai.js` is the kit's `decide.js` with exactly this change.

## Vectors

`Tests/HariAICoreTests/Vectors/setup/*.json`: validation (75 cases), presets, migration, conflicts, decide (about 900 combos),
export, import (incl. tamper, wrong key, role overrides, v1-in-bundle), wizard step sequences.
Generated from the real kit modules by `generator/gen-setup-vectors.js`, run against a temporary COPY of `packages/setup/src`:

```
node gen-setup-vectors.js <copy of packages/setup/src> <repo>/apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors/setup
```

Never edit vectors by hand; change the kit or the generator and regenerate. Tests locate vectors via `#filePath`, so
`Package.swift` is untouched (SwiftPM prints an "unhandled files" warning for the JSON, harmless).

## Known edges

- Validation error order matches Node except when one object has several unknown keys (Swift sorts them).
- Peers and caps are lenient: unknown fields ignored, wrong types treated as missing.
- Import of a bundle whose profile has wrong field types fails as `invalid_profile` without an error list.
- Not run on a Mac in this pass (Windows Swift 6.4.3 only). Nothing here uses platform APIs beyond Foundation.
