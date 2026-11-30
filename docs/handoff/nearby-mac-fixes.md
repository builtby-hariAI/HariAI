# Nearby: Mac builder fixes mirrored into HariAICore, and the Node Nearby review

## Swift (apple/Packages/HariAICore, Nearby/)

| # | Fix | Where | Test (NearbyFixTests) |
|---|-----|-------|-----------------------|
| 1 | Content-Length: ASCII digits only, non-negative, max 16 GiB, one header, else 400 | NearbyHTTP.swift | testContentLengthMustBeDigitsNonNegativeAndSingle |
| 2 | stop() cancels accepted connections and tasks; receiver `shutdown()` makes every call 503 and drops pending offers | NearbyAppleServer.swift, NearbyReceiver.swift | testStoppedReceiverAnswers503..., testShutdownWhileOwnerIsDeciding... |
| 3 | onPeerSeen wired in NearbyService, deduped by fingerprint (NearbyPeerBook) | NearbyAppleService.swift, NearbyLifecycle.swift | testPeerBookDedupes..., testRegisterReachesOnPeerSeen |
| 4 | Listener start awaits .ready (5 s), throws `listenFailed`, full stop() on failure. `NearbyService.start()` and `NearbyServer.start()` are now `async throws` | NearbyAppleServer.swift, NearbyAppleService.swift | testReadyWaiter |
| 5 | `NearbyAddress.parse` (host, port 1-65535, bracketed and bare IPv6); `urlHost` brackets IPv6 for URLComponents; addPeer throws `badAddress` | NearbyLifecycle.swift, NearbyAppleTransport.swift | testAddressParse |
| 6 | Accept prompt declines unless fully running (`NearbyRunGate`) | NearbyAppleService.swift | testPromptDeclinesUnlessRunning |

String literals: all of Nearby/ (and every non-test Swift file under apple/) scanned, no real newline inside a "..." literal.
testNoRealNewlinesInsideSingleLineStringLiterals keeps it that way. No About/licence text exists in this package.

The Apple-only files (NearbyApple*.swift) are not compiled on Windows. The Mac must build them (callers of `start()` need `try await`).

## Node Nearby (hari-app-kit packages/nearby, committed HEAD of kit-train2; not edited)

Node's http parser rejects a bad Content-Length itself, so finding 1 does not apply.

- src/index.js:99-104 (equivalent of 4/6): if `discovery.start()` throws, `start()` rejects but `started` is already true and the receiver keeps listening and keeps calling `onIncoming`. Wrap lines 99-104 in try/catch and call `stop()` on failure.
- src/index.js:131-133 (equivalent of 5): the address regex has no IPv6 support, and the port is not range-checked (0 and 99999 pass). Add bracketed/bare IPv6 and 1-65535.
- src/server.js:108-122 (equivalent of 2): there is no `stopped` flag. A prepare-upload whose body was already read when `close()` runs can still create a session and call `onIncoming`. Add `if (closed) return reply(res, 503)` after `readJson` and again after the prompt (line 140).
- src/index.js:89: `onIncoming` is passed straight through, so nothing declines while `started` is false (for example the window between `listen()` resolving at line 94 and `started = true` at line 99). Wrap it: `(offer) => (started ? o.onIncoming(offer) : false)`.
- src/server.js:245 (low): `requestTimeout = 0` lets a client with a valid certificate hold a prepare-upload body open forever (readJson at line 50 has no idle timeout). Add one.
- Not a bug: onPeerSeen is wired (index.js:91) and deduped by `addPeer` (index.js:48); listen() awaits each server's listen callback and rejects on EADDRINUSE (server.js:246).
