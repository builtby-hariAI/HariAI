<!-- Built by Hari - MIT License -->
# Nearby share and HariFace in Swift: what the Mac must compile

Branch `feat/apple-nearby-face` (from `feat/apple-core`). Only new files were added; `Package.swift` is unchanged (everything lives in the existing `HariAICore` target and test target).

## Windows result (Swift 6.4.3)
`swift build` passes; `swift test`: 132 tests, 0 failures (78 existing + 54 new; the Mac should expect 133 with the trash test). Portable logic builds and passes there; everything marked "Apple only" below was never compiled.

## 1. Nearby share (`Sources/HariAICore/Nearby/`)
Written from `hari-app-kit/spec/nearby.md` (LocalSend protocol v2, wire format only, no app code).

Portable (built and tested on Windows):
- `NearbyProtocol.swift` message models, JSON, info/prepare-upload parsing, mime table, PIN, constant-time compare, fingerprint helpers
- `NearbySafeName.swift` filename sanitising and never-overwrite unique names
- `NearbyMotW.swift` quarantine value; `setxattr(com.apple.quarantine)` under `canImport(Darwin)`, `Zone.Identifier` on Windows
- `NearbyReceiver.swift` actor: session state machine (one session per peer, max 4, idle timeout, accept prompt with 60 s timeout, PIN with 5-try/60 s lockout, mutual-TLS gate, fingerprint binding, size/count limits, streamed upload with size + sha256 checks, partial-file cleanup, cancel)
- `NearbySender.swift` sender logic over a `NearbyTransport` protocol; multicast message encode/decode
- `NearbyHTTP.swift` HTTP/1.1 head parser and response writer
- `NearbyBind.swift` which addresses may be bound (private ranges, link-local, Tailscale; never wildcard)
- `NearbyCertificate.swift` hand-written DER for the self-signed certificate (same bytes as the Node package)

Apple only, NOT compiled on Windows (`#if canImport(Network) && canImport(Security)`):
- `NearbyAppleIdentity.swift` RSA-2048 key + self-signed cert in the Keychain (label "HariAI Nearby"), `SecIdentity`
- `NearbyAppleServer.swift` `NWListener` per allowed IPv4 address, TLS 1.2+, client certificate requested, fingerprint read from the TLS metadata, streaming uploads
- `NearbyAppleTransport.swift` `URLSession` transport: presents our client certificate, pins the server leaf certificate to the peer fingerprint (`fingerprint_mismatch` = cancelled challenge)
- `NearbyAppleDiscovery.swift` `NWConnectionGroup` multicast 224.0.0.167:53317, `getifaddrs` address list
- `NearbyAppleService.swift` facade: `start()` / `stop()` / `peers` / `addPeer(address:)` / `send(...)`. No autostart.

Things most likely to need a fix on the Mac:
- `sec_protocol_options_set_peer_authentication_required` plus `sec_protocol_metadata_access_peer_certificate_chain`: confirm a client without a certificate really arrives with no chain (the code then answers 403) and one with a certificate gives the right fingerprint. Test with `scripts/interop.js` from the kit or the LocalSend app.
- `SecItemCopyMatching` for `kSecClassIdentity` by label (macOS and iOS differ on how the key/cert pair is matched).
- `SecTrustCopyCertificateChain` needs macOS 12 / iOS 15 (package targets macOS 13 / iOS 16, fine).
- URLSession delegate: auth challenges for `dataTask`/`uploadTask` with completion handlers go to the session delegate (`NearbyURLSessionTransport`).
- Swift 6 language mode would flag some `@unchecked Sendable` classes; the package is tools-version 5.9 (Swift 5 mode).

App configuration (not in this branch, in the Xcode project / Info.plist):
- iOS: `NSLocalNetworkUsageDescription`; the multicast entitlement `com.apple.developer.networking.multicast` (must be requested from Apple; without it multicast fails and typed addresses still work).
- macOS sandbox: `com.apple.security.network.server` and `com.apple.security.network.client`; the receive folder must be writable (user-selected folder or the app container).
- The app supplies the accept prompt (`onIncoming`), shows the PIN (`service.pin`) and the fingerprint.

## 2. HariFace (`Sources/HariAICore/Face/`)
From `hari-app-kit/packages/face/SWIFT-PORT.md`.

Portable (built and tested on Windows): `FaceModel.swift` (enums, normalisers, level envelope, `needsLoop`), `FaceSpec.swift` (geometry, colours), `FaceMotion.swift` (blink, drift, bars, dots, z bob, hologram flicker as functions of time, CSS easing), `FaceAnimator.swift` (state transitions 0.25/0.3/0.5 s, reduce motion, produces a `FaceFrame` per tick).

Apple only: `FaceView.swift` (`#if canImport(SwiftUI)`), `HariFace(state:style:brain:level:)`: `TimelineView(.animation)` + `Canvas`, reads `accessibilityReduceMotion` and `colorScheme`, pauses on `scenePhase == .background`, on macOS window occlusion, and (reduce motion only) once the level has caught up.

Check on the Mac: it compiles; the four styles look like the web component side by side (`packages/face/demo.html`); glow via `.shadow` filters looks right; the "z" anchor (`.bottomLeading` at the SVG baseline point); the pixel style has no glow and crisp edges.

## 3. Tests
- `Tests/HariAICoreTests/NearbyTests.swift`, `FaceTests.swift`
- `NearbyVectors.swift` is generated: `node apple/tools/gen-nearby-vectors.js [path-to-hari-app-kit]`. It holds Node's own output for info/prepare-upload parsing, filename sanitising, mime, discovery messages, quarantine value, and the certificate DER (the Swift builder must reproduce Node's bytes given the same key, serial and dates).
- Receiver and sender are tested end to end through an in-process loopback transport (no sockets, no TLS), so the protocol logic is verified; the TLS and socket layer is what the Mac verifies.

```sh
cd apple/Packages/HariAICore
swift build
swift test
```
