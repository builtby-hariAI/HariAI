<!-- Built by Hari - MIT License -->
# Windows pre-compile of HariAICore

Done on the Windows PC with Swift 6.4.3 (x86_64-unknown-windows-msvc) so the Mac mini does not have to find the portable errors.

## Result on Windows
- `swift build`: passes.
- `swift test`: 78 tests, 0 failures. The Node-generated vectors (sync key agreement, pairing, session keys and frames, memory merge) all pass, using swift-crypto.
- Skipped on Windows: `ToolsTests.testMoveToTrashAsksLogsAndUndoes` (`#if !os(Windows)`; `PathPolicy` is POSIX-path based).

## What changed to make that possible (Apple behaviour unchanged)
- `Package.swift`: `swift-crypto` (3.x) dependency, linked only on `.windows/.linux/.android`. Apple builds keep system CryptoKit, but SwiftPM/Xcode will still resolve the package once (needs network; `Package.resolved` is committed).
- `#if canImport(CryptoKit) ... #else import Crypto` in SyncCrypto, NotesSync, SyncTests.
- `#if canImport(Network)`: BrainRouter's `NetworkWatcher`, `NWFramedConnection` (SyncTransport), `NWListener` use in SyncService. `MemoryConnection` stays everywhere. Off Apple, listening and the default connector throw `SyncError.refused`.
- `#if canImport(Security)`: `KeychainSecretStore`; `SyncCrypto.randomBytes` uses `SystemRandomNumberGenerator` otherwise.
- `#if canImport(Combine)`: `SettingsStore` keeps `ObservableObject` and `@Published` on Apple.
- `FoundationNetworking` imports; off Apple `URLSessionTransport.stream` buffers the whole body (no `URLSession.bytes`). Apple still streams.
- `#if canImport(Darwin)`: `trashItem` (Trash.swift, SyncStore), `ProcessInfo.thermalState`, `volumeAvailableCapacityForImportantUsage`. Off Apple the Trasher refuses rather than deleting.

## Still for the Mac
Windows never compiled: Network.framework code, Keychain, Combine, CryptoKit itself, `URLSession.bytes` streaming, AppKit/UIKit, `HostProcess`/`ClaudeCLIBrain` (macOS-only), FoundationModels, the SwiftUI app under `apple/App`, the Xcode project.

```sh
cd apple/Packages/HariAICore
swift build
swift test            # expect 79 tests (78 + the trash test)
# then the app, per apple/BUILD.md
```
If `swift build` on the Mac fails, the most likely spot is one of the `#if` edits above; the diff is the only thing changed vs the unverified Apple code.

## Windows commands used
Needs VS 2022 Build Tools env (vcvars64.bat) and `SDKROOT=%LOCALAPPDATA%\Programs\Swift\Platforms\6.4.3\Windows.platform\Developer\SDKs\Windows.sdk`, then `swift build` / `swift test`.
