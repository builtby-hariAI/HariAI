<!-- Built by Hari - MIT License -->
# Handoff: one conversation, one device speaks (proposal, Node implemented; Swift follows on this text)

Status: implemented in `win/services/sync/handoff.js` and `index.js` (branch `feat/s19-handoff`). Rides on sync protocol v2 (`sync-protocol-v2.md`); nothing here changes v1 or the v2 messages. The kit spec `spec/assistant-v3.md` (branch `feat/spec-v3`) did not exist when this was written; fold this text in when it does.

## 1. Rules

1. Opt-in per device. Default off. A device that has not opted in neither sends nor accepts conversation messages, and does not advertise the capability.
2. Only the device where the person pressed to talk speaks the reply. Every other device receives text and shows it. No device ever speaks because a message arrived. There is no always-on listening anywhere in this feature.
3. Game Mode: a device in Game Mode does not speak (it still stores and shows text).
4. Roles: the same rule as other sensitive data. A satellite never exchanges conversations with another satellite; hub and satellite do, and two hubs the person set up do. The role is the one this device recorded for the peer, never one the peer claims.
5. Wipe: the person can wipe conversations on this device at any time, and optionally ask opted-in peers to wipe theirs. Unpairing everything, and a hub's wipe of a satellite, also remove conversations.

## 2. Messages (inside the normal encrypted session, protocol v2 only)

Capability: the string `handoff` in `caps-r.features`, offered only when the device opted in and speaks v2. A sender pushes only to a peer whose cached `caps` list contains `handoff`; if absent or stale it asks `caps` once. An old device never advertises it (unknown features are dropped by `cleanFeatures`) and so is never sent anything. A device that nonetheless receives an unknown first message closes the session, as before.

- `{t:'convo-push', thread, msgs:[Msg]}` -> `{t:'convo-ok', n}` (n = new messages stored) or `{t:'convo-no', code}` (`off`, `too_large`).
- `{t:'convo-wipe'}` -> `{t:'convo-ok', n:0}` or `{t:'convo-no', code:'off'}`.

`Msg = {id, role:'user'|'assistant', text, ts, from, pressed?}`. `id` matches `^[A-Za-z0-9_-]{8,40}$` (96 random bits, base64url). `ts` is epoch ms, at most 24 h ahead of the receiver. `from` is the writing device id. `pressed` is the id of the device where the person pressed to talk, informational only. `thread` matches `^[A-Za-z0-9_-]{1,40}$`.

## 3. Caps

Text 1..8000 characters. At most 20 messages and 128 KiB per push. At most 100 messages per thread (oldest dropped) and 20 threads (least recently updated dropped). Invalid messages are ignored; duplicates (same id) are ignored. Messages sort by `ts`, then `id`.

## 4. Speaking and "Continue from"

`shouldSpeak(msgId)` is true only when: the message was written on this device (a local-only record, never taken from the wire), it is an assistant message, its `pressed` is this device, and Game Mode is off. A peer setting `pressed` to our id changes nothing.

"Continue from <device>": the list of threads whose latest message came from another device (`deviceId`, `deviceName`, `threadId`, `preview`, newest first). The chat page shows a button for the newest; choosing it loads that thread as text. Nothing is spoken and no model runs until the person sends something.

## 5. Swift

`HariAICore` mirrors `Conversations` (validate, merge by id, caps, `shouldSpeak`) and the three message kinds. Fixtures to add to the vector folder: a valid and an invalid `Msg` list, a merge with a duplicate, and a trim at 100.
