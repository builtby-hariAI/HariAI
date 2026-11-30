<!-- Built by Hari - MIT License -->
# Stats consumer: how Primus binds to it

Hub side of the stats feed ([proposal](../proposals/stats-feed.md) on `feat/win-stats-feed`). Code: `apple/Packages/HariAICore/Sources/HariAICore/StatsFeed/`. Local only, no cloud, no push; the feed rides the existing encrypted sync session.

## Pieces

| Type | Job |
|---|---|
| `StatsManager` (actor) | One `PeerStatsSubscriber` per connected PC. Owns the `PeerStatsStore`. |
| `PeerStatsSubscriber` (actor) | `stats-sub`, `stats-mode`, `stats-unsub`; reads replies and snapshots; staleness watchdog. |
| `PeerStatsStore` | What the dock binds to. `ObservableObject` on Apple (`objectWillChange` fires before each change); plain class elsewhere, with `onChange`. |
| `DeviceStats` | Per PC: `link`, `mode`, `latest: PeerStats?`, `gaming`, `gameMode`, `game`, `pcmPresent`, `receivedAt`. |
| `PeerStats` | The `stats` snapshot, decoded strictly. Every null is `nil` (never 0). |
| `StatsFormat` | Pure strings for the dock. Unknown is "—". |
| `StatsSession` | `send`, `recv`, `close`. `SecureChannelStatsSession` wraps the sync `SecureChannel`. |

## Wiring

```swift
let stats = StatsManager()                       // keep one for the app
// when a paired PC's encrypted session is up (hub is the initiator):
await stats.deviceConnected(peerID, session: SecureChannelStatsSession(channel: ch, conn: conn))
// when it drops or the user unpairs:
await stats.deviceDisconnected(peerID)
// dock visible and in use -> .live (5 s), dock idle -> .idle (30 s); applies to all PCs and to later ones:
await stats.setMode(.live)
```

Primus view (SwiftUI):

```swift
struct PCStatsView: View {
    @ObservedObject var store: PeerStatsStore    // stats.store
    let id: String
    var body: some View {
        let d = store.device(id)
        Text(StatsFormat.dockLine(d))            // "CPU 34% · 61 °C · GPU 72%", + " · Stale" / "Offline" badge
            .opacity(d?.link == .live ? 1 : 0.5)
    }
}
```

`objectWillChange` can fire from a background task: observe it with `.receive(on: DispatchQueue.main)` (or hop to the main actor in `onChange`). The store itself is thread-safe.

## Rules the consumer follows

- **Subscribe-only.** Nothing is requested for a PC until `deviceConnected`; `deviceDisconnected` sends `stats-unsub` and closes. A PC that comes back (wake) is a new `deviceConnected`: seq restarts at 1.
- **Null is unknown.** Never default to 0; the formatter prints "—". Real zeros print as 0.
- **Strict decode.** Wrong type, missing key, extra key, out of range, unknown `t`: the message is dropped and the last good snapshot is kept.
- **Link states** (`DeviceStats.link`): `connecting` (no snapshot yet), `live`, `stale` (silent for more than 2 intervals; interval from `stats-r`, else 5 s live / 30 s idle), `offline` (60 s silent or the session dropped), `refused(code)` (`disabled`, `not_connected`, `busy`, `bad_request`), `ended(reason)` (`sleep` shows "Asleep"). In idle mode 2 intervals equal 60 s, so it goes live to offline directly. Stale/offline keep `latest` so the UI can dim the last values instead of blanking them.
- **Replays.** A snapshot with `seq` not above the last one is ignored.
- **Game name.** `DeviceStats.game` is only set when the PC's owner opted in; show it only if non-nil.
- **Privacy.** Nothing is stored beyond the latest snapshot in memory.

## Tests

`Tests/HariAICoreTests/StatsFeedTests.swift` loads `Tests/HariAICoreTests/Vectors/stats-feed.json` (copied from the contract) and drives a fake session and a fake clock. Run `swift test --filter Stats` (Windows: run the scratchpad `env.ps1` first).
