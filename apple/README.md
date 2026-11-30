# HariAI for Apple (`apple/`)

Planned. No code yet. Built by Hari - MIT License.

A native SwiftUI app for Mac, iPhone and iPad, plus the dock screen (a 1280x720 Mac window).

## Planned layout

```
apple/
  HariAI.xcodeproj
  Packages/HariAICore/   Swift package: brain, routing, tools with undo, memory, voice, face. No UI, nothing personal.
  App/                   shared SwiftUI views
  Mac/  iOS/             thin per-platform targets
```

## Targets

- **Mac**: full assistant, menu bar / window, push-to-talk, tools. Acts as the hub for its owner.
- **Dock screen**: the same Mac app in a small fixed window (1280x720) with the robot face and big status.
- **iPhone / iPad**: chat, voice, notes and memory as a satellite; uses the hub's model ("home brain") over Tailscale, or Claude if the user adds a key.

## Principles

- `HariAICore` holds all logic and takes its config (assistant name, persona, keys) from Keychain and the support folder, never compiled in.
- Shares formats and protocols with the Windows app through the written spec and fixtures in the app kit, not shared code.
- **Older systems supported, newer ones used fully**: features that need new OS APIs (Foundation Models, SpeechAnalyzer and similar) are gated by availability, with a fallback on older versions.
- No Apple Developer Program: Mac builds are ad-hoc signed (Open Anyway in Privacy & Security); iPhone / iPad builds are made in Xcode with a free Apple ID.
