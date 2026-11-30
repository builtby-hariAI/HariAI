<!-- Built by Hari - MIT License -->
# Stats feed: how to hook it up

Gaming PC (connected device) sends live stats to the hub (Mac, HomeHub / Primus on the Wokyis dock) over the **existing encrypted sync session**. Spec proposal: `docs/proposals/stats-feed.md`. Wire format: `stats-feed.schema.json`. Local only, no new port, no new listener.

## What this package does

- `serve(channel, peer, firstMessage)` runs one subscription on an authenticated `SecureChannel`. The hub sends `stats-sub {mode: live|idle}`; the PC answers `stats-r`, then sends `stats` snapshots: **1 per 5 s (live), 1 per 30 s (idle dock), nothing when nobody is subscribed**, never faster whatever the hub asks.
- Reads PC Manager over loopback (`/v1/system_stats`, `/v1/game_mode`, `/v1/game_detect`, discovery name `pcmanager`). PC Manager not installed: nothing is sent (`stats-r.pcm:false`, then `stats-evt pcm_present` when it appears). Never an error shown to the user.
- Unknown stays `null` (never 0). Stats only: no process names, no window titles. A game name is sent only when the owner enabled "show game name" (`privacy.showGameName`, default off) **and** a game runs **and** the `getGameName` hook returns one (PC Manager does not expose titles today).
- Stops on sleep (`power` `suspend`, plus a clock-gap check for sleeps without an event), on unsubscribe, on unpair, when switched off, and when the hub disconnects. After wake the hub subscribes again; nothing restarts by itself.

## Wiring (three small edits outside this folder, not done here)

1. `services/sync/index.js` `handleSync`: after the session keys exist, read the first encrypted message; `if (m.t === 'stats-sub') return statsFeed.serve(channel, peer, m);` (the same dispatch place as `caps` and `brain-req`, sync-protocol section 6). The listener must stay on the Tailscale/LAN binding it already uses.
2. Main process: 
   ```js
   const { createStatsFeed, policyFromProfile } = require('./services/statsfeed');
   const feed = createStatsFeed({
     isPaired: (id) => { const p = sync.store.getPeer(id); return !!p && !p.pending; },
     enabled: () => policyFromProfile(profile).enabled,
     showGameName: () => policyFromProfile(profile).showGameName,
     power: require('electron').powerMonitor,
   });
   // on quit: feed.dispose()
   ```
3. Hub side (Swift): initiate a session whose first message is `stats-sub`, decode with `Tests/.../Vectors/stats-feed.json` as the reference, send `stats-mode` when the dock goes idle or live, `stats-unsub` to stop.

Add `services/statsfeed/test/statsfeed.test.js` to the `test` script in `win/package.json`.

## Tests

`node --test services/statsfeed/test/statsfeed.test.js` (28 tests: subscription lifecycle, rate limits, PC Manager absent, null handling, Game Mode flag, privacy, schema and vectors, loopback reader, real `SecureChannel` round trip). All sockets are on 127.0.0.1; PC Manager is a fake local server.

After changing the schema or the builder run `node services/statsfeed/tools/gen-vectors.js`; it rewrites `apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors/stats-feed.json` and a copy of the schema there (a test fails when they are stale).
