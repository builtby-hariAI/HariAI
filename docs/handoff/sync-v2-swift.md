<!-- Built by Hari - MIT License -->
# Sync protocol v2 in Swift (feat/apple-sync-v2, on origin/fix/apple-review f835904)

Contract: `docs/proposals/sync-protocol-v2.md` and the vectors on `feat/sync-protocol-v2` @ 5557a76, plus 88e7450 (memory merge in UTF-8 byte order, only space/tab collapse). Swift now speaks v1 unchanged and v2 when both devices say 2. LOCAL only, nothing pushed.

## Result

`swift build` + `swift test` on Windows (Swift 6.4.3): `Executed 148 tests, with 1 test skipped and 0 failures (0 unexpected)` (113 tests before this work; the one skip was already there). The vectors are copied to `Tests/HariAICoreTests/Vectors/` (all v1 and v2 JSON, plus the kit spec fixture as `memory-spec.json`) and read from the source tree with `#filePath`; `Package.swift` only gained `exclude: ["Vectors"]`.

## What changed (all under `Sync/` and `Memory/` except the tests)

| Piece | Where |
| --- | --- |
| HLC (`HLC`), version vectors (`VersionVector`), UTF-8 `byteLess` | `Sync/Ordering.swift` |
| Memory facts: stable 128-bit base32 ids, HLC stamps, `anc` (8), concurrent edits keep both under a derived id, tombstones `{id, hlc}` expiring after 90 days, same-text dedupe (smaller id), validation, sidecar `<sync>/facts.json` | `Sync/MemoryV2.swift` (`FactStore`) |
| Notes: per-note version vectors, `notes-vv.json`, conflict copies, `kept` result | `Sync/NotesSyncV2.swift`, `ManifestEntry.vv` |
| Tombstones over 500: cursor paging, `tombs-req`/`tombs`, 50 pages max, all pages collected before applying | `Sync/TombstonePaging.swift`, `SyncService` |
| Negotiation: `PeerRecord.proto`, `caps` carries `protocolVersion`, `caps-r` answers it only to a peer that announced one, `Config.protocolVersion` (default 2), unknown peer is asked once, a failed v2 session forgets the cached version | `SyncService` |
| Pairing v2: `pair-commit` (I) -> `pair-commit-r` (R) -> `pair-i` -> `pair-r`; initiator commitment is the v1 hash `sha256(eph||n)` with `v:2` in the first frame, responder label `hariai-pair2-R`, `pair2`, `hariai-sas/2`, `hariai-pairkey/2`; mismatched or early reveal aborts; `requireV2Pairing`; `pair(onCode:)` shows the initiator's digits too | `SyncService`, `FramedConnection.hasPendingFrames` |
| Wipe stays queued (no address needed), `pendingNotices()`, `cancelPending(id)`, 120 s ack for `wipe` (110 s for the person), refusal counts as delivered | `SyncService`, `SyncStore.pendingList` |
| Null-id brain error in v2 (`id: null`), client fails its request with `BrainError.refused(code)`; `stop` carries `usage` like Node | `SyncService` |
| Memory merge rules (kit spec): key trims/collapses only U+0020 and U+0009, order is UTF-8 bytes, `removed`/`revived` in first-seen order, CRLF split fixed | `Memory/MemoryFile.swift` |

Test hook: `WireTap.shared.observer` sees every JSON message a device sends (used to compare the real traffic with `wire.json` and `wire-v2.json`).

## Tests

`VectorTests.swift` runs every vector (ordering, roles, tombstones, v1 and spec memory merge, brain request rules, pairing commit, memory-v2, tombstones-v2, notes-v2). `SyncV2Tests.swift` runs two devices over the in-memory network: negotiation both ways, pairing attacks (mismatched, pipelined, misplaced reveal, both sides), memory edit/concurrent/delete, notes conflict copies, 1934 paged tombstones, queued wipe (cancel, delivered later, unanswered confirmation), null-id brain error, home brain over v2, and the recorded frames (`WireVectorTests`) against `wire.json` and `wire-v2.json` message by message and key by key. The v1 end-to-end tests still run with `protocolVersion: 1` (helper default) so v1 stays covered.

## Differences from Node worth knowing (for the lead)

1. **FIXED (negotiation before the commit; a v2 responder not told `v:2` marks its reveal `max:2`, a v2 initiator refuses that).** Was: a v2 initiator could not pair with a v1 responder. The spec says it falls back to v1, but the v2 commitment is `sha256("hariai-pair2-I" || eph || n)` and a v1 responder checks `sha256(eph || n)`, so the v1 responder aborts at the reveal. Node behaves the same (its test only covers the v1 device as the initiator and `requireV2Pairing`). Swift matches Node; a real fallback needs the initiator to know the peer is v1 first (for example the person picks "older device" in the pairing UI).
2. **FIXED (`systemGenerated` recipe in brain.json).** Was: `wire-v2.json` / `brain.json` generator: the `system too long` case in `brain.json` lost its `system` field (only a size summary was kept), so as written it expects an error for a valid request. The Swift test rebuilds that input by name.
3. `reconcileRemote` in Node returns early when `extensions` is false, even in a v2 session (where tombstones are always on). Swift uses "extensions or v2", so a note that was just deleted is not asked for again. Wire output is the same.
4. Fact length: Node counts UTF-16 units (`f.fact.length > 500`); the spec text says code points. Swift counts UTF-16 units like Node so a fact Swift sends is never dropped by Node.
5. `plan()` stays fail-closed for a peer with no recorded role (nothing sensitive flows); `roles.json` says `sensitiveAllowed(me, null) = true`. The pure rule (`Roles.sensitiveAllowed(me:peer: DeviceRole?)`) matches the vector; `plan` is stricter on purpose (review fix, not changed).
6. Pairing early-reveal check uses `FramedConnection.hasPendingFrames`. `MemoryConnection` implements it; `NWFramedConnection` (Apple only, not compiled on Windows) answers `false`, so the pipelined-reveal refusal is enforced on the in-memory transport and by the commitment check on TCP, but not by a read-ahead peek yet. Needs a Mac build to add (a small receive buffer).
7. Unchanged from v1 and not in scope: the kit spec fixture's `accepted_entries` / `rejected_entries` (secret-like digits with spaces or hyphens) are validation rules of `MemoryFormat.validate`; Node's own spec test runs only the merge cases, and so does Swift.

## Not done / not verified

- Not built on a Mac (Network.framework code paths, `AppModel`): `pair(host:peerRole:promptCode:)` keeps its call shape (`onCode` is optional). The app has no UI yet for `pendingNotices()` / `cancelPending(_:)` (a "waiting to be wiped" list with Cancel) or for choosing "older device" at pairing; both are API-ready.
- Fact merge order inside the clock (`receive` over merged facts) uses id order; Node uses insertion order. The clock counter can differ between devices; stamps stay valid and monotonic.
