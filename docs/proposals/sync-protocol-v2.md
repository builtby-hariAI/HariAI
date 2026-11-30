<!-- Built by Hari - MIT License -->
# Sync protocol v2 (proposal, Node implemented; Swift follows on this text)

Status: implemented in `win/services/sync` (branch `feat/sync-protocol-v2`). Vectors: `apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors/` (`memory-v2.json`, `tombstones-v2.json`, `notes-v2.json`, `wire-v2.json`, plus v1 files unchanged). v1 stays exactly as in `sync-protocol.md`; this text only adds.

Conventions: every "smaller", "sorted", "larger" compares UTF-8 bytes (same as the kit spec). Messages are the same JSON objects inside the same encrypted channel as v1.

## 1. Version negotiation

- A device advertises `protocolVersion` (integer, 2 for this text). `caps` may carry it: `{t:'caps', protocolVersion:2}`. A device answers `caps-r` with `protocolVersion` ONLY when the request carried one, so a v1 device sees the exact v1 messages and a v1 device's `caps-r` (no field) means 1.
- Each device caches the peer's version (`proto` in its peer record) from: a successful v2 pairing (2), a `caps`/`caps-r` exchange, or a received v2 `offer`.
- Negotiated version = min(ours, peer's, 2). v2 runs only when it is 2; otherwise v1 behaviour, unchanged. A new peer with unknown version is asked once with `caps` before the first sync (a failure means v1).
- A v2 `offer` carries `v:2`. A v2 responder seeing `v:2` answers v2; a responder that does not speak v2 refuses it (closes), and the initiator forgets the cached version and asks again next time.
- Features that were v1 "extensions" (tombstones, `wipe`, `unpair`, `ok`, `refused`) are always on in a v2 session.

## 2. Pairing v2 (two-sided commit, then reveal)

Plaintext frames, then the encrypted channel for `pair-ok`:

1. I -> R `{t:'pair-commit', v:2, c}` with `c = base64(sha256(eph_I || n_I))` (the v1 commitment, byte for byte, so a v1 responder can verify it)
2. R -> I `{t:'pair-commit-r', v:2, c}` with `c = base64(sha256("hariai-pair2-R" || eph_R || n_R))`
3. I -> R `{t:'pair-i', eph, n}` (reveal)
4. R verifies the reveal against `c` from step 1, then R -> I `{t:'pair-r', eph, n}` (reveal)
5. I verifies against `c` from step 2.

Neither side reveals before it holds the other's commitment. Abort (close, no pairing) when: a reveal does not match its commitment; a reveal is already waiting (queued or partial) before the receiver sent its own commitment (responder) or its own reveal (initiator); any message is out of order. One attempt per pairing window, as in v1.

Transcript `T = eph_I || n_I || eph_R || n_R`. Keys: `sessionKeys(dh, empty salt, "pair2" || T)`. Digits: first 6 decimal digits of `sha256("hariai-sas/2" || T)` (uint32 big-endian mod 10^6, zero padded). Pair key: `hkdf(secret, salt=T, info="hariai-pairkey/2")`. Both devices show the same 6 digits, both people type the digits shown on the OTHER device, both sides compare and only then exchange `pair-ok {id, name}` (encrypted). Roles are recorded locally as in v1.

Version negotiation for pairing (decided BEFORE any key is derived; the agreed version is bound into the keys, the SAS and the pair key through the labels `pair2`, `hariai-sas/2`, `hariai-pairkey/2`; a v1 run uses the v1 labels, so two devices that disagree on the version derive different digits and the pairing fails at the SAS):

- The announcement is the `v:2` field of the FIRST frame. The initiator's commitment is the v1 hash, so no side has to restart: a pairing window allows one attempt, and a restart against a v1 responder would be impossible.
- v2 responder + `pair-commit` with `v:2` -> `pair-commit-r` (v2 run).
- v1 responder (ignores `v`) -> `pair-r` at once. A v2 initiator continues as v1 (it verifies nothing more than v1 does) unless `requireV2Pairing` is set, then it aborts.
- v2 responder + `pair-commit` WITHOUT `v` (a v1 initiator, or a v2 initiator whose announcement was removed) -> v1 run, but the reveal is marked `{t:'pair-r', eph, n, max:2}`. v1 initiators ignore unknown fields. A v2 initiator that receives `pair-r` with `max:2` ABORTS ("downgrade refused") before it reveals: two v2 devices never end up in v1 by accident or by a middlebox that drops `v`.
- Honest limit: frames before the SAS are not authenticated, so an active attacker who strips BOTH `v` and `max` forces a v1 run. That run still ends in the v1 SAS, which it cannot match (no better than v1 itself); `requireV2Pairing` removes even that.
- After pairing, the agreed version is stored as the peer's `proto` (2 only for a v2 run). Later sessions are authenticated by the pair key and negotiate with `caps` as in section 1.

## 3. Memory v2

A fact: `{id, fact, source, date, hlc, anc?}`. `id` = 128 random bits, RFC 4648 base32 without padding, 26 characters (`^[A-Z2-7]{26}$`). `hlc` = HLC stamp string (`ordering.json`: 15-digit wall ms, `-`, 4 hex counter, `-`, node id; plain string order). `anc` = up to 8 earlier stamps of this fact, newest first (omit when empty). `memory.md` stays the plain file; ids/stamps live in a sidecar.

Local changes (diff of the file against the sidecar before each sync): an unchanged line keeps its id; a changed `source`/`date` or a vanished line that closely resembles a new one (word overlap >= 0.5) is an EDIT (same id, `anc = [old stamp, ...]`, new stamp); a new line is a new fact; a vanished line is a delete (tombstone). A delete wave the mass-delete guard holds back is not announced and the facts stay.

Merge by id, per id with local `l` and remote `r`:
- equal stamps: same.
- `r.hlc` in `l.anc`, or `l.hlc` in `r.anc`: the descendant wins (the newest edit).
- otherwise CONCURRENT: the larger stamp keeps the id; the other is kept as a second fact with id `base32(sha256("hariai-fact-conflict" 0x00 id 0x00 loserStamp)[0..16])` and its own stamp. Both devices derive the same id. Both facts show, newest first.
- tombstone `{id, hlc}`: removes the fact when `tomb.hlc >= fact.hlc`; a fact with a larger stamp (edited after the delete) wins and the tombstone is dropped. Removed local facts go to Trash.
- two facts with the same normalised text (kit spec rule) are one: the smaller id stays.
- validation: id pattern, 1..500 code points, one line, known source, `YYYY-MM-DD` date, parseable stamp not more than 24 h ahead of the receiver's clock; invalid items are ignored. At most 5000 facts per message.
- after merging, the receiver advances its HLC past every accepted stamp.
- output file: other (header) lines unique and sorted, a blank line if any, then facts newest `date` first, ties by fact text; LF, trailing newline.

Tombstones expire 90 days after their stamp's wall time. A device offline longer than that can bring old facts back (they stay in Trash on the device that deleted them).

## 4. Notes v2 (version vectors)

Manifest entry: `{h, m, s, vv}`; `vv` is `{deviceId: counter}` (32 hex device ids, counters 0..2^31, at most 32 entries). A device bumps its own counter when it sees a file's content change; a file written from the peer takes the peer's vector. A file never seen before starts at `{self:1}`, or `{}` when the v1 sync base says it is unchanged (first v2 sync after an upgrade does not turn every note into a conflict).

Per path, local `L` vs remote `R`: same hash -> merge the vectors (both sides end equal); `L` before `R` -> fetch and take `R.vv`; `L` after `R` -> nothing (the peer fetches); concurrent (or equal vectors, different content) -> fetch, then keep both: the older version (by `m`, then the larger `h` loses) becomes a conflict copy; the winner keeps the path with `merge(L.vv, R.vv)` (no bump, so both devices hold identical content and vector); the copy takes the loser's vector.

Conflict copy name: `<path without extension> (conflict <device> <YYYYMMDD-HHMMSS>)<ext>`; `<device>` is the name of the device the losing version came from (characters outside `A-Za-z0-9_-` become `_`, at most 30); the time is the loser's mtime in UTC. Same name on both devices.

## 5. Tombstone paging (over 500)

v1 examined only the first 500 per message. v2 never drops: the list is notes tombstones `{k:'n', p, d, r, h}` (path order) then memory tombstones `{k:'m', id, hlc}` (id order), snapshotted when the session starts. `offer` and `reply` carry the first page (`tombs`, at most 500 items) and `tombs_next` (a cursor, the decimal offset of the next item, or null). To continue, the reader sends `{t:'tombs-req', cursor}` and gets `{t:'tombs', tombs, next}`. The responder pulls the initiator's pages before it replies; the initiator pulls the responder's pages after the reply and before `want`. A reader answers `tombs-req` at any point before `want`. Limits: a page over 500 items, a cursor that is not 1..6 digits, or more than 50 pages per direction aborts the session. All pages are collected before any is applied. Fixture: `tombstones-v2.json`.

## 6. Wipe stays queued

A wipe notice for a device with no known address stays pending on the hub until it is delivered (the device connects, or an address becomes known) or the person cancels it in Settings. Nothing expires it. Pending devices are hidden from the paired list but are shown in a "waiting to be wiped" list with a Cancel action (Node: `pendingNotices()`, `cancelPending(id)`). A refusal by the satellite's person counts as delivered. An `unpair` notice (not a wipe) is dropped when there is no address, as in v1.

## 7. Confirmation timing

The ack wait for `wipe` is 120 s on both implementations (the hub waits 120 s for `ok`/`refused`, both when it dials and when the satellite dials it). The person has 110 s to answer on the satellite, so a refusal always reaches the hub inside its wait. Other acks wait 5 s.

## 8. Invalid `brain-req`

In v2 a `brain-req` whose `id` is missing or not `^[A-Za-z0-9_-]{1,40}$` is answered with `{t:'brain-evt', id:null, ev:'error', code:'bad_request', message}`. v1 echoes the placeholder id `invalid`. A client treats a `brain-evt` error with a null id as the failure of its oldest pending request (rejects it with `brain_refused:bad_request`); it is never "unexpected message".

## 9. Memory merge string rules (spec change, both versions)

Same-fact key: trim and collapse only U+0020 and U+0009 (NBSP is an ordinary character), then Unicode default lower-casing. Order and "smaller": UTF-8 byte order. Node now follows the kit spec fixtures (`test/fixtures/memory-merge.json`, `test/memory-spec.test.js`).

## 10. Swift checklist

Read all `*-v2.json` and `wire-v2.json`; add `protocolVersion` to caps; implement pairing v2 including the early-reveal checks; sidecar with facts/stamps/tombstones and per-note vectors; paging; pending wipes + Cancel; 120 s wipe ack; null-id brain error and client handling.
