<!-- Built by Hari - MIT License -->
# Building HariAI for Apple on the Mac mini

This code was written on Windows with no Swift compiler, so **nothing here has been compiled yet**. The first job on the Mac is to build it, run the tests, and fix whatever the compiler finds (section 7 lists the likeliest spots). No paid Apple Developer Program is needed.

## 1. What you need

| Thing | Notes |
|---|---|
| macOS with Xcode 15 or newer | Xcode 26 also turns on the Apple on-device model brain (`OnDeviceBrain`); older Xcode simply skips it (`#if canImport(FoundationModels)`). |
| A free Apple ID | Xcode > Settings > Accounts > add it. This creates a "Personal Team". |
| Optional: XcodeGen | `brew install xcodegen` (generates the Xcode project from `project.yml`). |
| Optional: Ollama | `brew install ollama && brew services start ollama && ollama pull qwen3.5:9b` (local brain). |
| Optional: Claude Code | Install it, run `claude` once and log in (this is the Claude brain on your own subscription; no API key). |
| Optional: Tailscale | Only for device sync / home brain. |

Minimum systems: the package builds for macOS 13+ and iOS 16+. Newer features are behind `#available` / `canImport` and fall back on older systems.

## 2. Run the unit tests first (no project needed)

```bash
cd apple/Packages/HariAICore
swift test
```

All tests use fakes (scripted HTTP, in-memory network, temp folders). They also check the sync crypto against vectors generated from the Node code (`Tests/HariAICoreTests/SyncVectors.swift`), so a pass means Swift and Node agree on keys, codes and frames.

## 3. Create the app project

**With XcodeGen (easiest):**

```bash
cd apple
cp Config/Local.xcconfig.example Config/Local.xcconfig   # then put your Personal Team ID in DEVELOPMENT_TEAM
xcodegen generate
open HariAI.xcodeproj
```

**By hand in Xcode (if you skip XcodeGen):**

1. File > New > Project > Multiplatform > App. Product name `HariAI`, Interface SwiftUI, Storage None. Save it inside `apple/` and delete the template `.swift` files it makes.
2. Drag the `apple/App` folder into the project (target: HariAI, "Create folder references" off).
3. File > Add Package Dependencies > Add Local > pick `apple/Packages/HariAICore`, add the `HariAICore` library to the HariAI target.
4. Target > Build Settings: Swift Language Version 5; macOS deployment 13.0; iOS 16.0; Bundle Identifier `com.builtbyhari.hariai` (change it if Xcode says it is taken).
5. Target > Signing & Capabilities: Team = your Personal Team. For macOS set the entitlements file to `App/HariAI-Mac.entitlements` (App Sandbox off, so the `claude` CLI, opening apps and the Trash work).
6. Add the Info keys listed in `project.yml` under `INFOPLIST_KEY_*` (microphone, speech, local network).

Your team ID lives only in `Config/Local.xcconfig`, which is git-ignored. Never commit it.

## 4. Run on the Mac

1. Pick the `HariAI` scheme, destination **My Mac**, press Run.
2. **Keep one signing identity.** Always sign with the same "Apple Development" identity from your free Apple ID. A changing signature makes macOS forget the Microphone, Automation and Keychain permissions after every rebuild.
3. First launch: with Ollama running you get the Local brain; with `claude` logged in you get Claude. The badge above the chat shows which one answered. If neither exists the chat shows a "Connect a brain" card instead of an error.
4. **Dock screen mode:** View > Dock screen mode (Shift-Command-D) takes the window full screen on the display it is on. Drag the window to the 1280x720 dock panel first. The layout switches to a large face and 22 pt text.
5. Friends who get a Mac build without a paid signature must open it once via System Settings > Privacy & Security > "Open Anyway". Permissions may reset after an update (ad-hoc signing).

Data lives in `~/Library/Application Support/BuiltByHari/HariAI/` (`memory.md`, `notes/`, `actions.log`, `settings.json`, `sync/`). Pair keys and the optional Claude API key are in the Keychain.

## 5. Run on your own iPhone or iPad (free Apple ID)

1. iPhone: Settings > Privacy & Security > Developer Mode > on, restart.
2. Plug it in, pick it as the Xcode destination, Run. On first launch trust your developer profile in Settings > General > VPN & Device Management.
3. A free Apple ID build **expires after 7 days**; rebuild from Xcode to renew. (No TestFlight without the paid program.)
4. The phone has no Ollama and no `claude` CLI. It gets its brain from **home brain** (your hub's model over Tailscale) or from your own Claude API key in Settings.

## 6. Devices, hub and Tailscale

- Settings > Devices > "Connect my devices" is **off by default**. On the Mac, turning it on binds the listener to the Tailscale address only (never `0.0.0.0`) and refuses to start if Tailscale is not running; the status line says so. "Home network mode" is the opt-in fallback for people without Tailscale.
- The device that holds your memory and notes is the **hub** (your Mac; for a friend, their PC). Set the role with `hubDeviceNames` in settings or the role setting; a device that joins an existing hub becomes a satellite.
- Pair: on one device tap "Show a pairing code", on the other enter its name or Tailscale address and type the 6 digits. Both sides must confirm.
- Unpairing a satellite from the hub wipes the satellite's cached memory and notes.

## 7. First things to verify (written blind, so check these)

1. **Build errors.** Fix as they come; start with `HariAICore`, then `App/`.
2. **Node interop.** Run the Node sync service on the PC (`services/sync`), pair with the Mac over Tailscale and sync a note and a memory fact. The Swift crypto already matches the Node test vectors; this checks the framing and message shapes end to end.
3. **Listener bind.** `SyncService.startListening` binds with `NWParameters.requiredLocalEndpoint` to the Tailscale IP. If Network.framework rejects that on your macOS version, bind through a socket instead and keep the "Tailscale address only" rule.
4. **Claude CLI flags.** `ClaudeCLIBrain` runs `claude -p --output-format stream-json --verbose --include-partial-messages --max-turns 1 --append-system-prompt <text>` with the prompt on stdin and `ANTHROPIC_API_KEY` removed from its environment. Check `claude --help` on your version and adjust `ClaudeCLIBrain.init(extraArguments:)`.
5. **Apple on-device model** (`OnDeviceBrain`, Xcode 26 only): check the `FoundationModels` names against your SDK.
6. **Ollama thinking off.** The client sends `thinking: {type: disabled}` on `/v1/messages` and `think: false` on the native endpoint, and skips thinking blocks either way. Confirm time to first token on `qwen3.5:9b`.

## 8. Not built yet

Push-to-talk voice (SpeechAnalyzer with a fallback on older systems), timers and lists, Spotify, always-on power handling, the four final face styles, history on disk, the on-device MLX model, the `game_mode` tool (PC Manager's), and the Sparkle updater. Each has its own work package in the master plan.

## Layout

```
apple/
  Packages/HariAICore/   Swift package: Brain, Router, Tools, Memory, Settings, Sync (+ tests)
  App/                   SwiftUI app: face, chat, settings, devices (Mac window, dock screen, iPhone, iPad)
  Config/                Base.xcconfig + Local.xcconfig.example (your team ID stays local)
  project.yml            XcodeGen spec
```
