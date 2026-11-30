<!-- Built by Hari - MIT License -->
# Swift review fixes (fix/apple-review), rebased on origin/feat/apple-core (a8638be)

Windows: `swift build` OK, `swift test` 106 tests, 0 failures (macOS-only Trash test skipped). Network.framework, getifaddrs, ClaudeCLIBrain runner and the SwiftUI app were NOT compiled here.

## What changed (apple/Packages/HariAICore, apple/App/AppModel.swift)
- Wire = spec: `caps`/`caps-r`; `brain-req`/`brain-evt`/`brain-cancel` (system as its own field, 200 msgs / 1 MiB / 32768 tokens, error codes, cancel, per-peer busy); offer/reply carry only memory, manifest, settings, want; pair-ok has no role. The old `brain`/`brain-token`/`brain-end` messages are gone.
- Roles only from local records: `PeerRecord.role` is set at pairing by the local flow (default opposite of this device) or `setPeerRole`. Nothing on the wire changes it.
- Spec additions (tombstones, `wipe`, `unpair`) are OFF unless `SyncService.Config.extensions`. With them on: wipe only from the recorded hub, only on a satellite, only after `confirmWipe`, moves to Trash (or `<sync>/trash/wipe`); tombstones capped at 500 per message; a missing notes folder, an empty folder, >50 or >half vanished notes never become tombstones (`Summary.deletesHeld`); applying tombstones is capped the same way.
- LAN mode binds only the RFC 1918 address of en*, drops other remotes; Tailscale mode as before. Listener: startup timeout 10 s, `.waiting`/`.failed` handled after ready with up to 5 restarts, `allowLocalEndpointReuse`, at most 16 half-open accepts, Once-gate instead of a mutated var. `HostProcess.run` has a timeout (tailscale status 5 s).
- `claude -p`: system prompt in a 0600 temp file (`--append-system-prompt-file`), `--tools ""`, cwd = empty app-support folder, idle 60 s / total 300 s timeouts, SIGPIPE ignored + F_SETNOSIGPIPE, stdout read in one place, stderr drained, PATH with claude's folder + nvm/homebrew/volta/bun/asdf. ClaudeCLIBrain is now portable Swift (runner is macOS only).
- Device names cleaned like Node (scalars, ASCII `[\w .-]`); conflict names use UTF-16 units like Node, so both sides produce identical copies.
- Memory: `MemoryStore.update` re-reads, merges and writes under one lock.
- actions.log per spec: `undo:{kind,id}` on the trash line, `undo_action` line (target = id, `undo_info.restored_to`), rotation at 5 MB keeping 3; the trashed path lives in local `actions.undo.json`.
- `add_note` never appends: `name (2).md`. Trash policy: only inside Documents/Downloads/Desktop/Pictures/Music/Movies/Videos, never the folder itself, never ~/Library or credential folders; symlink is trashed as the link; confirmation shows the resolved path.
- Failover once per user message (router `excluding`/`allowFailover`, AgentLoop carries the failed set).
- Settings adapter is async and touches the store on the MainActor; `SyncStore` has a recursive lock.
- AppModel: confirmation, pairing-approval and code prompts resume on cancel or replacement (no stuck chat), pairing prompt times out, listener status line, `confirmWipe` wired to the confirm sheet, new error texts. Their `setRole` fix (a8638be) is kept.

## Mac must compile and check
- `swift build` / `swift test` in the package (expect 107 with the Trash test).
- App target (`AppModel` changes: `withTaskCancellationHandler`, `ListenerState`, `confirmWipe`).
- Network code: `bindListener` (NWListener, `.waiting` handling, restart), `Tailscale.privateLANAddress()` (getifaddrs).
- `claude --help` must list `--tools` and `--append-system-prompt-file`; if not, send the system text on stdin instead.
- Pair a phone with a Mac over LAN mode and over Tailscale.

## Proposed spec text (not shipped as spec; flagged in code behind `Config.extensions`)
1. `tombs` in offer/reply: `{"notes":{path:{d,r,h}},"memory":{factKey:{d,r}}}`, at most 500 entries per message; deletes go to Trash 90 days; receivers hold deletes when more than 50 or more than half of the notes vanish at once.
2. `wipe` / `unpair` as first message of a session; `wipe` obeyed only by a satellite from the peer it recorded as hub after on-device confirmation; reply `ok` or `refused`.
3. `role` is never carried in `pair-ok`, `offer` or `reply`: it is a local record chosen at pairing.
4. Spec nits: `use_persona` is ignored by the Apple hub (no persona profile); `brain.models` is sent as `[]`.
