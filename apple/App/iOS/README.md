<!-- Built by Hari - MIT License -->
# HariAI for iPhone and iPad (SwiftUI screens)

Everything in this folder is wrapped in `#if os(iOS)`, so the Mac build compiles it as empty files. The logic lives in the portable package `apple/Packages/HariAIAppModel` (view models, navigation, formatting, settings binding), which builds and tests on Windows. These files only draw it.

| File | What it is |
|---|---|
| `IOSServices.swift` | Builds every view model from the shared `AppModel`; `IOSHost` is the scene root. |
| `IOSRootView.swift` | iPhone tab bar, iPad sidebar + detail (split view at 700 pt and up), app-lock cover. |
| `ChatScreen.swift` | Chat. Home brain first, Claude if a key is set, "add this" cards when neither exists. |
| `DevicesScreen.swift` | Pair with the 6-digit code, sync, unpair, PC/Mac status (temps), Game Mode switch, allowed apps. |
| `CaptureScreen.swift` | Quick note or reminder ("in 20 minutes", "tomorrow at 9"). |
| `SendScreen.swift` | In-app file picker and "Open in HariAI", then the Nearby/Taildrop interface (stub for now). |
| `SettingsScreen.swift` | Assistant name, face style, personality, who answers, Claude key, app lock. |
| `IOSAdapters.swift` | LocalAuthentication, UNUserNotificationCenter, UserDefaults, and `SyncService` adapters. |
| `IOSTheme.swift` | Hari Signature `--up`/`--dn`, the always-on soft grid, cards. |
| `Info-iOS.plist` | `hariai://` link scheme and "Open in" document type, merged into the generated Info.plist. |

## Rules these screens follow
- Low memory: no images are loaded or cached (the grid is drawn with `Canvas`), every list is lazy, chat shows at most 100 messages.
- Older iOS: needs iOS 16. `NavigationSplitView`, `Canvas` and `fileImporter` are all iOS 16 or older. Nothing newer is used without `#available`.
- Spoken answers are short: `ChatViewModel.send(spoken: true)` adds a short-answer hint and trims markdown.
- No personal data: the assistant name, keys and hub names all come from Settings and the Keychain.

## Not done yet (on purpose)
- Voice input and the Action button wake: the `hariai://talk` link only opens the keyboard until the Voice module lands.
- Nearby/Taildrop sending: `StubNearbySender` says so on screen. Swap it in `IOSServices.swift` when the module lands.
- Hub bearer token: `NoTokenSource` returns nothing, so the Game Mode and temps card says the computer needs a newer HariAI. When the kit spec adds the token to pairing, implement `HubTokenSource` and replace it in `IOSServices.swift`.
- A share-sheet extension: it needs an app group, which free signing does not give. Use "Choose files" or "Open in HariAI".

See `docs/handoff/ios-app.md` for what the Mac compiles, free-signing steps and a 5-minute test.
