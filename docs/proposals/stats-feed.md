<!-- Built by Hari - MIT License -->
# Proposal: stats feed (spec addition, for hari-app-kit `spec/`)

Lets the hub show a connected gaming PC's live stats (Mac HomeHub, Primus on the Wokyis dock). Rides on the encrypted session of [sync-protocol.md](sync-protocol.md) section 6; same footing as `caps` and `brain-req` ([additions.md](additions.md)). Schema: `win/services/statsfeed/stats-feed.schema.json` (same layout as `messages.schema.json`, to be merged there). Swift vectors: `apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors/stats-feed.json`. Prototype: `win/services/statsfeed` (HariAI, feat/win-stats-feed).

## 1. Conversation

New first message in the session table: **`stats-sub`**. The hub is the initiator.

```
H -> PC  {"t":"stats-sub","mode":"live"}                       mode: live | idle
PC -> H  {"t":"stats-r","ok":true,"interval_ms":5000,"pcm":true}
PC -> H  {"t":"stats", ...}                                    first one at once, then on the timer
H -> PC  {"t":"stats-mode","mode":"idle"}                      dock idle / active, any time
H -> PC  {"t":"stats-unsub"}                                   PC answers stats-end "unsub", closes
PC -> H  {"t":"stats-evt","ev":"pcm_absent"|"pcm_present"}     PC Manager stopped / started
PC -> H  {"t":"stats-end","reason":"sleep"|"unsub"|"disabled"|"unpaired"|"shutdown"}
```

Refusal: `stats-r {ok:false, code}` with `disabled` (owner switch or profile), `not_connected` (peer not paired or not a connected device), `busy` (4 subscribers already), `bad_request`.

## 2. Rules

- **Subscribe-only.** Nobody subscribed means no timers, no PC Manager reads, no traffic. The feed lives and dies with the session; there is no persistent subscription.
- **Rate.** live: one snapshot per 5 s. idle (dock not being looked at): one per 30 s. The PC enforces a floor of 5 s between snapshots whatever the hub sends. First snapshot goes out at once on subscribe; a mode change never sends sooner than the new interval after the last snapshot.
- **Sleep.** The PC stops on suspend (`stats-end sleep`, best effort) and also when its own timer notices a long clock gap. It does not resume by itself; the hub re-subscribes after the PC is reachable again.
- **PC Manager absent** (no `pcmanager` discovery file, dead pid, nothing listening): the feed sends no snapshots, `stats-r.pcm` is false, and `stats-evt` reports changes. Not an error for the user.
- **Size.** A snapshot is under 400 bytes.
- **Null means unknown.** Every unknown value is `null`, the key is never omitted, and it is **never 0**. Real zeros stay zeros. `fans` is `null` when no fan reports an rpm (PC Manager lists only fans above 0). Garbage input (strings, NaN, wrong types) becomes null.

## 3. `stats` message

```json
{"t":"stats","v":1,"seq":12,"ts":1764500000000,"src":"sensors","age":1,
 "cpu":{"load":23,"temp":55},
 "gpu":{"load":97,"temp":71,"vram_used":9120,"vram_total":12288},
 "ram":{"used":21.4,"total":32},
 "fans":[1180,1650],"game_mode":true,"gaming":true}
```

`load` percent 0..100, `temp` degrees C, VRAM in MB, RAM in GB (one decimal), `fans` rpm list (at most 6), `src` `sensors|basic|none` (`none`: PC Manager answered but sensors are stopped, the numbers are null), `age` seconds since the sensors were read. `game_mode` comes from PC Manager `/v1/game_mode` (`active`), `gaming` from `/v1/game_detect` (`detected`); both are separate, nullable booleans. `seq` counts per subscription from 1, `ts` is the PC's wall clock in ms (a client should also stamp arrival time, clocks differ).

## 4. Privacy

Stats only. **No process names, no window titles, no launcher, no device model strings.** The optional `game` field (at most 60 characters) exists only when the owner enabled "show game name" **and** `gaming` is true **and** a name is available. PC Manager's `/v1/game_detect` deliberately returns no title today, so by default the field never appears; supplying a name needs a PC Manager change the owner opts into. Nothing is logged or stored on either side beyond the latest snapshot in memory; the feed never syncs and is not part of `offer`/`reply`.

## 5. Spec edits that go with it

- sync-protocol.md section 6 table: add `stats-sub` -> Stats feed (this file).
- messages.schema.json: merge the `messages` of `stats-feed.schema.json`.
- setup-profile.md: new `privacy.showGameName` (boolean, default false); decision engine adds service `statsFeed` = role `connected` and `pcManager.enabled` and OS win32 and hub reachable. Hub side: `hub` role shows the feed in its device card, nothing else.
- device-roles.md `caps-r.features`: add `stats_feed` so a hub knows a PC can serve it.
- local-api.md: no change (PC Manager's `system_stats`, `game_mode`, `game_detect` are used as they are; add `game_detect` to the PC Manager endpoint table, it is missing there).
