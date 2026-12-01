# Dock settings, schedule and iPad control endpoint

Code: `apple/Packages/HariAICore/Sources/HariAIDock/` (`DockSettings.swift`, `DockSchedule.swift`, `DockControl.swift`) plus a small hook in `HariAICore/HomeHub/HubCore.swift`.

## Model

`DockUserSettings` (named so it does not clash with the older `HariAICore.DockSettings`, which only holds idle-row display options). Codable, `version` 1, saved atomically by `DockSettingsStore.save`. Load is tolerant: a bad or missing key falls back to its default; a v0 flat file is migrated; a file from a newer app throws `newerVersion` (keep defaults, do not overwrite it).

Placeholders for the screen branches, each "filled by its screen branch": `HomeHubOptions`, `MonitorOptions`, `DeskOptions` (empty `Codable` structs; add fields with defaults and decode with `decodeIfPresent`).

Defaults (minutes after local midnight in the file): weekdays home until 9:30 (570), desk until 16:00 (960), evening after; weekends `free`; dim to 0.3 at 23:00; off 02:00 to 07:00; dark 19:00 to 07:00; transition `fade`; burn-in shift on; text size `automatic`; voice output `macBuiltIn` (AppleSpeechSynthesizer); talk key `rightOption` (hold to talk, the `DockInputController` default); microphone `none`.

Text size modes: `automatic`, `far`, `near`, `dense`. Automatic is dense while typing or talking and on workdays 08:00-16:00 (`schedule.autoDenseStart/End`), far otherwise; `DockScheduleEngine.effectiveTextSize(_:at:busy:)` resolves it.

No microphone: `microphone` is `none` until a USB mic exists. `talkKeyStatus` is then `No microphone` and `talkEnabled` is false; the app must show that text on the dock and not forward talk input to the voice session.

## Schedule

`DockScheduleEngine(config:calendar:)`: `plan(at:override:)` returns slot (`home|desk|evening|free`), brightness (1, dim level, 0 = off) and theme (`light|dark`). Wall clock based, so DST days follow the clock. `makeOverride(slot, now:)` lasts until the next boundary where the plan changes by itself. An override changes the screen only, never brightness or theme.

`DockControl` holds the live settings and override. The app calls `plan()` about once a second and applies it to the window.

## Endpoint (for the iPad)

Same server and rules as the rest of hub control: `http://<mac tailscale ip>:47822/api/control/dock/...`, header `Authorization: Bearer <paired token>` (the token from commit-then-reveal pairing). Tailscale peers only, unless the hub's LAN mode is on. Over the tailnet the request must come from the Tailscale node the device paired from, otherwise `403 {"error":"peer_mismatch"}`. All three routes share the 30 per minute per device control limit (`429 rate_limited` with `retry-after`). Each call is audited as `dock_state`, `dock_screen` or `dock_settings`. A host that does not implement the dock answers `501 unsupported`. No unauthenticated routes.

Errors: `401 not_paired`, `403 peer_mismatch`, `400 bad_request` (nothing is applied), `404 not_found`, `429 rate_limited`, `503 app_closed`. Over the wire, dropped sources get no answer at all.

### GET /api/control/dock/state
```json
{"screen":"home","scheduled_screen":"home","brightness":1,"theme":"light","overridden":false,
 "override_until":"2026-03-09T13:30:00Z",
 "settings":{"burnInShift":true,"transition":"fade","textSize":"automatic","effectiveTextSize":"far","voiceOutput":"macBuiltIn",
  "talkKey":"rightOption","microphone":"none","talkKeyState":"No microphone","weekendFree":true}}
```
`override_until` is present only while overridden. `brightness` 0 means the screen is off.

### POST /api/control/dock/screen
Body `{"screen":"home|desk|evening|free"}` sets an override until the next schedule boundary. `{"screen":"auto"}` clears it. Returns the same object as `state`.

### POST /api/control/dock/settings
Body: any non-empty subset of `burnInShift` (bool), `weekendFree` (bool), `transition` (`fade|slide`), `textSize` (`automatic|far|near|dense`), `microphone` (`none|available`), `autoDenseStart` and `autoDenseEnd` (minutes after midnight, 0-1439: the workday window where automatic text is dense). Unknown keys or bad values reject the whole call with 400. Returns the same object as `state`.

## App wiring (Mac hub)
Implement `HubHost.dockControl(method:route:body:)` by forwarding to `DockControl.handle`, add `"dock"` to `features()`, pass `persist:` to save with `DockSettingsStore.save`, and apply `control.plan()` to the dock window each tick.

## Not done here
Applying `DockUserSettings` fields to the SwiftUI skin (transition, text size, burn-in) and the schedule UI on the iPad: those belong to the skin and iPad workers.
