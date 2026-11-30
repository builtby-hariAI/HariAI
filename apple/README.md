<!-- Built by Hari - MIT License -->
# HariAI for Apple (`apple/`)

A native SwiftUI app for Mac, iPhone and iPad, plus the dock screen (a 1280x720 Mac window). First code drop, written on Windows and not compiled yet: see [BUILD.md](BUILD.md).

## Layout

```
apple/
  Packages/HariAICore/   Swift package: brain, router, tools with undo, memory, sync. No UI, nothing personal.
  App/                   SwiftUI app: face, chat, settings, devices
  Config/ project.yml    build settings (your team ID stays in an untracked Local.xcconfig)
```

## What is in `HariAICore`

- **Brain**: one Anthropic-Messages client for every brain. `OllamaBrain` (with native `/api/chat` fallback, thinking off), `ClaudeCLIBrain` (Mac: your logged-in `claude`, never an API key), `ClaudeAPIBrain` (the user's own key from the Keychain), `HomeBrain` (a paired hub's model over Tailscale), `OnDeviceBrain` (Apple's model where present).
- **Router**: cloud / home / local with probes, recovery after two passing checks, and one failover per message.
- **Tools**: the CONVENTIONS tool names, an `actions.log` (JSON Lines), Trash instead of delete, Undo, dry run, ask-before-risky.
- **Memory**: `memory.md` in the shared format, with the same merge rules as the Node side.
- **Sync**: pairing, encryption and sync matching `services/sync` (CryptoKit X25519 + HKDF + ChaCha20-Poly1305, Network.framework framing).
- **Settings**: the assistant's name is a setting (default "HariAI").

## Targets

- **Mac**: full assistant, window, tools. Acts as the hub for its owner.
- **Dock screen**: the same Mac app in a small fixed window or full screen, with the robot face and big status.
- **iPhone / iPad**: chat as a satellite; uses the hub's model ("home brain") over Tailscale, or Claude if the user adds a key.

## Principles

- `HariAICore` takes its config (assistant name, persona, keys) from Keychain and the support folder, never compiled in.
- Shares formats and protocols with the Windows app through the written spec and fixtures, not shared code.
- **Older systems supported, newer ones used fully**: features that need new OS APIs are gated by availability, with a fallback on older versions.
- No Apple Developer Program: Mac builds are ad-hoc or Apple Development signed (Open Anyway in Privacy & Security); iPhone / iPad builds are made in Xcode with a free Apple ID.
