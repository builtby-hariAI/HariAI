<!-- Built by Hari - MIT License -->
# HariAI device sync

Opt-in (off by default), no cloud. Syncs `memory.md`, the notes folder and an allowlist of settings between your own devices. Never syncs logs, `actions.log`, tokens or models (no code path reads them).

## Transport: Tailscale first
- The listener binds **only** to this device's Tailscale IP (from `tailscale status --json`), never `0.0.0.0`, on fixed port 47821. If Tailscale is missing or stopped, sync refuses to start; there is no silent fallback.
- `listTailnetPeers()` returns your own online devices (same Tailscale user, 100.x address) to pick from. Connections from non-100.x addresses are dropped.
- Optional fallback for friends without Tailscale: `transport: 'lan'` (all interfaces) and `lanDiscovery: true` (UDP broadcast beacon with only id/name/port). Both off by default. mDNS is not implemented.

## Pairing and encryption
A tailnet can hold other people's devices, so WireGuard is not the trust boundary. We keep our own layer:
- Pairing: X25519 key exchange with a commit-then-reveal; a 6-digit code (a short authentication string over the whole transcript) is shown on one device and typed on the other. A man-in-the-middle gets different keys per side, so codes differ (1 in a million to guess, one attempt per pairing window, 2 minute timeout). The showing device also asks for approval.
- Paired devices keep a 256-bit pair key (`<dataDir>/sync/peers.json`, owner-only, never synced). Each session is mutually authenticated with it, uses fresh ephemeral X25519 keys (forward secrecy) and ChaCha20-Poly1305 frames with counter nonces (tamper, replay and reorder detected).
- Unpair (`unpair(id)`) deletes that peer's key and sync state; `forgetAll()` wipes identity and all peers.

## What merges how
- `memory.md`: union by fact text; newer date wins, tie goes owner > claude > local; deterministic, newest first. No tombstones: a fact deleted on one device can return from the other until deleted on both.
- Notes (`.md`/`.txt`): last-writer-wins per file; if both changed since the last sync the loser is kept as `name (conflict <device> <time>).md` on both. Deletes are not propagated.
- Settings: per-key last-writer-wins, only allowlisted keys, and names matching token/secret/key/log/model/path are refused regardless.

Tests: `node --test services/sync/test/sync.test.js services/sync/test/tailscale.test.js`

## Roles, deletes, home brain (feat/win-sync-roles)

- Roles (`roles.js`): hub or satellite, from LOCAL records only (this device's setting, the role the person recorded for each peer when pairing: `peerRole` on `openPairing`/`pairWith`). No message carries a role.
- Wire format is spec 1, as the Swift side speaks it: `offer`/`reply`/`want`/`file`/`end`, `caps`/`caps-r`, `brain-req`/`brain-evt`/`brain-cancel`. `extensions: true` (Swift `Config.extensions`) adds tombstones (`tombs`, 90 days, Trash, 500 per message), `wipe`, `unpair`, `ok`, `refused`.
- Wipe: obeyed only by a satellite, only from the peer recorded as hub, only after `confirmWipe()` says yes; files go to the system Trash (`trasher`) or `<sync>/trash/wipe/<ms>/`.
- A missing notes folder never creates tombstones; mass deletes are held back. LAN mode binds the private address only and drops other sources.
- `keychain.js`: DPAPI on Windows (or Electron safeStorage), macOS Keychain, else owner-only file.
- `hlc.js`: hybrid logical clock and version vectors, vectors only (not on the wire yet).
- Vectors for Swift: `node services/sync/tools/gen-vectors.js` writes `apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors/*.json`; `test/cross-language.test.js` fails when they drift.

## Protocol v2 (feat/sync-protocol-v2)

Spec text: `docs/proposals/sync-protocol-v2.md`. `protocolVersion` is advertised in caps; v2 is used only when both sides say 2, otherwise v1 (unchanged). v2 adds two-sided commit pairing, stable-id + HLC memory facts (`memory-v2.js`, sidecar `facts.json`), per-note version vectors (`notes-sync.js`, sidecar `notes-vv.json`), tombstone paging (cursor), queued wipes that stay pending until delivered or cancelled (`pendingNotices()`, `cancelPending(id)`), a 120 s wipe ack, and null-id brain errors. Memory merge follows the kit spec string rules (UTF-8 byte order, only space/tab collapse).
