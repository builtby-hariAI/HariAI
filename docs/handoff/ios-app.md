<!-- Built by Hari - MIT License -->
# iPhone and iPad app: what is done and what the Mac compiles

## Split of work
- **Compiled and tested on Windows (Swift 6.4.3):** `apple/Packages/HariAIAppModel`. Chat, Devices, Quick capture, Send file and Settings view models, app lock, navigation and deep links, formatting, the hub control client over HTTP, the hub credential store. All against fakes (brain, sync, hub, notes, reminders, Nearby): `swift test` in that folder.
- **Compiled only on the Mac:** `apple/App/iOS/*.swift` (SwiftUI, LocalAuthentication, UserNotifications), the edits to `HariAIApp.swift`, `AppModel.swift` (`toolRunner` is now `private(set)`) and `project.yml`. These were never compiled, so expect a few typos in the first build.

## What the Mac does
```sh
cd apple/Packages/HariAIAppModel && swift test     # expect 62 tests, 0 failures
cd ../HariAICore && swift test
cd ../.. && cp Config/Local.xcconfig.example Config/Local.xcconfig   # put your Personal Team ID in it
xcodegen generate && open HariAI.xcodeproj
```
Choose the **HariAI** scheme and your iPhone, then Run. If the compiler complains, the likeliest spots are:
1. `IOSServices.swift`: the `app.objectWillChange` sink, and `app.toolRunner` / `app.router` access from `@Sendable` closures (Swift 5 mode warns, it does not fail).
2. `IOSAdapters.swift`: `SyncService.pair(host:promptCode:)` and `app.sync` access across the main actor.
3. `SendScreen.swift`: `fileSize` optional handling.
4. Name clash: both the app and the package define `DisplayMessage`. The screens write `HariAIAppModel.DisplayMessage` on purpose.

## Free signing on Hari's own iPhone (no paid account)
1. iPhone: Settings > Privacy & Security > Developer Mode > on, restart.
2. Mac: Xcode > Settings > Accounts > add your Apple ID (a Personal Team appears).
3. Plug the iPhone in with a cable, tap Trust on the phone.
4. Put your Team ID in `Config/Local.xcconfig`, regenerate, select the iPhone, Run.
5. First launch: iPhone Settings > General > VPN & Device Management > your Apple ID > Trust.
6. **The app stops opening after 7 days.** Plug in and press Run again. The data stays. A free ID also limits you to 3 apps per device and rules out app groups, so there is no share-sheet extension.

## 5-minute manual test on Hari's iPhone
1. **Open** the app. Soft grid is visible behind every screen. The chat shows two "add this" cards (pair, or add a Claude key).
2. **Settings:** change the assistant name, pick a face style, turn on App lock (Face ID prompt). Send the app to the background for 40 seconds and return: it asks for Face ID. A quick look at the app switcher shows the lock cover.
3. **Devices:** turn on "Connect to my other devices". On the Mac open HariAI, Devices, Pair a device. On the phone type the Mac's Tailscale name and the 6 digits, Pair. The Mac list shows the phone and the phone shows the Mac as Hub. Tailscale must be on for both.
4. **Chat:** ask "what is the capital of France?". The bubble is labelled Home brain. Turn on Game Mode on the Mac and ask again: you get "busy with a game", or Claude answers if a key is set.
5. **Capture:** note "test note", Save. Reminder "stretch in 1 minute", allow notifications: a notification arrives. Sync from Devices and check the note on the Mac.
6. **Send:** Choose files, pick any file. The card says Nearby is not set up yet (expected until the Nearby module lands). "Open in" from the Files app also lands here.
7. **iPad:** run on an iPad or simulator in landscape: a sidebar with the five sections appears; shrink the window (Split View) and it turns into tabs.
8. **Status card (Game Mode, temps):** expect "needs a newer HariAI" until the hub token and control endpoints exist (see below).

## Open items and spec additions
- **Hub control endpoints are a spec addition:** `GET /api/control/stats`, `POST /api/control/game-mode`, `POST /api/control/open-app`, bearer token, same style as the home-brain HTTP transport. A hub without them answers 404 and the phone shows "needs a newer HariAI". Tested with a scripted transport in `HTTPHubControlTests`.
- **Bearer token:** it should come back as part of pairing (the kit spec is adding it). Today `NoTokenSource` is wired. Implement `HubTokenSource` and swap it in `IOSServices.swift`; the token is stored in the Keychain by `SecretHubCredentials`.
- **Nearby/Taildrop:** `NearbySending` protocol and `StubNearbySender`; the real sender comes from the Nearby module.
- **Voice, wake and the Action button:** `hariai://talk` selects Chat and sets `startTalking`; wire the Voice module to it.
- **Face style:** stored as the `faceStyle` setting (`minimal`, `metallic`, `pixel`, `hologram`; default minimal). The placeholder `FaceView` ignores it until the Face module lands.
- Reminders are local notifications only (they do not sync). iOS allows 64 pending; the app stops at 60.
