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
