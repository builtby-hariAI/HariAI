<!-- Built by Hari - MIT License -->
# Swift review fixes (fix/apple-review) - WORK IN PROGRESS, NOT YET COMPILED

Status: edited on Windows, `swift build` / `swift test` NOT run since these edits. Expect compile errors to fix first.

Done in source (apple/Packages/HariAICore): spec wire (caps/caps-r, brain-req/brain-evt/brain-cancel, offer/reply without role/caps/sens),
roles only from local pairing records, tombstones/wipe/unpair behind Config.extensions (default off), wipe needs recorded hub + confirm + Trash,
tombstone caps and mass-delete hold, LAN bind to RFC1918 only, listener timeout/restart, claude -p (system prompt file, no tools, empty cwd,
timeouts, SIGPIPE-safe, PATH), conflict-name/device-name cleaning, memory update() re-read-merge, undo/undo_info per spec + 5 MB rotation,
add_note "name (2).md", Trash allowlist, one failover per message, settings adapter async on MainActor, SyncStore locking.
Tests added/updated in Tests/HariAICoreTests (SyncTests, BrainTests).

Still TODO: build+test on Windows; ToolsTests (add_note expectation now "Shopping (2).md", trash test needs trashRoots, rec.undo);
new ReviewFixesTests (ActionLog spec lines, rotation, DeviceNames, tombstone cap, isPrivateLAN, AgentLoop single failover);
AppModel (continuation cancel handlers, listener status via onListener, setRole via actor, friendly() new error codes, confirmWipe);
PCM branch (fix/mac-review) untouched: menu-bar lightweight reader.
Mac must check: Network listener code, getifaddrs, claude `--tools ""` and `--append-system-prompt-file` flags.
