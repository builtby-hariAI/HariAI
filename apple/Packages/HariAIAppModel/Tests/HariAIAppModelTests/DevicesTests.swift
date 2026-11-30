// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIAppModel

@MainActor
final class DevicesViewModelTests: XCTestCase {
    func make(enabled: Bool = true) -> (DevicesViewModel, FakeDeviceService, FakeControl) {
        let s = FakeDeviceService(); s.enabled = enabled
        let c = FakeControl()
        return (DevicesViewModel(service: s, control: c, now: { t0 }), s, c)
    }

    func testPairInputRules() {
        XCTAssertEqual(PairInput.normalizedCode("123456"), "123456")
        XCTAssertEqual(PairInput.normalizedCode("123 456"), "123456")
        XCTAssertEqual(PairInput.normalizedCode("123-456"), "123456")
        XCTAssertNil(PairInput.normalizedCode("12345"))
        XCTAssertNil(PairInput.normalizedCode("1234567"))
        XCTAssertNil(PairInput.normalizedCode("12a456"))
        XCTAssertNil(PairInput.normalizedCode("\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}"), "only ASCII digits")
        XCTAssertEqual(PairInput.cleanHost(" mac-mini.tail1234.ts.net "), "mac-mini.tail1234.ts.net")
        XCTAssertEqual(PairInput.cleanHost("100.64.0.7"), "100.64.0.7")
        XCTAssertNil(PairInput.cleanHost("http://x"))
        XCTAssertNil(PairInput.cleanHost("a b"))
        XCTAssertNil(PairInput.cleanHost(""))
    }

    func testPairSuccessSelectsHubAndClearsCode() async {
        let (vm, svc, _) = make()
        await vm.load()
        vm.host = "mac-mini.tail1.ts.net"; vm.code = "123 456"
        XCTAssertTrue(vm.canPair)
        await vm.pair()
        XCTAssertEqual(svc.pairCalls.first?.0, "mac-mini.tail1.ts.net")
        XCTAssertEqual(svc.pairCalls.first?.1, "123456")
        XCTAssertEqual(vm.code, "")
        XCTAssertEqual(vm.selectedPeerID, "hub1")
        XCTAssertEqual(vm.status, "Paired with mac-mini.tail1.ts.net.")
        XCTAssertEqual(vm.rows.first?.roleText, "Hub")
        XCTAssertEqual(vm.rows.first?.canServeBrain, true)
    }

    func testWrongCodeClearsCodeAndExplains() async {
        let (vm, svc, _) = make()
        svc.pairError = SyncError.codeMismatch
        await vm.load()
        vm.host = "mac-mini.tail1.ts.net"; vm.code = "000000"
        await vm.pair()
        XCTAssertEqual(vm.code, "", "a failed single-use code is never kept")
        XCTAssertTrue(vm.status.hasPrefix("The code did not match"))
        XCTAssertTrue(vm.peers.isEmpty)
    }

    func testCannotPairWhileDevicesOffOrInputBad() async {
        let (vm, svc, _) = make(enabled: false)
        await vm.load()
        vm.host = "mac.tail1.ts.net"; vm.code = "123456"
        XCTAssertFalse(vm.canPair, "devices are off by default")
        await vm.pair()
        XCTAssertTrue(svc.pairCalls.isEmpty)
        await vm.setDevices(true)
        XCTAssertTrue(vm.devicesOn)
        vm.code = "12"
        await vm.pair()
        XCTAssertEqual(vm.status, "The code is 6 digits.")
        XCTAssertTrue(svc.pairCalls.isEmpty)
    }

    func testNonTailscaleHostBlockedUnlessLANFallback() async {
        var lan = false
        let s = FakeDeviceService(); s.enabled = true
        let vm = DevicesViewModel(service: s, control: FakeControl(), allowLAN: { lan }, now: { t0 })
        await vm.load()
        vm.host = "192.168.1.5"; vm.code = "123456"
        XCTAssertFalse(vm.canPair)
        await vm.pair()
        XCTAssertTrue(s.pairCalls.isEmpty)
        XCTAssertTrue(vm.status.contains("LAN fallback"))
        lan = true
        XCTAssertTrue(vm.canPair)
        await vm.pair()
        XCTAssertEqual(s.pairCalls.first?.0, "192.168.1.5")
    }

    func testStatsTilesAndLevels() async {
        let (vm, svc, _) = make()
        svc.list = [peer(id: "hub1", name: "Mac mini", role: .hub, caps: ["model"])]
        await vm.load()
        XCTAssertEqual(vm.selectedPeerID, "hub1")
        await vm.refreshStats()
        XCTAssertEqual(vm.tiles.map(\.value), ["61 \u{00B0}C", "72 \u{00B0}C", "12%", "40%"])
        XCTAssertEqual(vm.tiles.map(\.level), [.ok, .warm, .unknown, .unknown])
        XCTAssertEqual(vm.lastStatsAt, t0)
    }

    func testGameModeShowsHubAnswerNotGuess() async {
        let (vm, svc, ctl) = make()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub)]
        await vm.load()
        await vm.refreshStats()
        ctl.gameModeAnswer = false          // the hub refused to switch
        await vm.setGameMode(true)
        XCTAssertEqual(ctl.gameModeRequests, [true])
        XCTAssertEqual(vm.stats?.gameMode, false)
        ctl.gameModeAnswer = nil
        await vm.setGameMode(true)
        XCTAssertEqual(vm.stats?.gameMode, true)
        XCTAssertFalse(vm.gameModeBusy)
    }

    func testControlErrorsAreFriendly() async {
        let (vm, svc, ctl) = make()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub)]
        await vm.load()
        ctl.error = HubControlFailure.unreachable
        await vm.refreshStats()
        XCTAssertEqual(vm.statsError, "I could not reach PC. Is it on, with HariAI open, and on Tailscale?")
        ctl.error = HubControlFailure.unsupported
        await vm.setGameMode(true)
        XCTAssertEqual(vm.statsError, "PC needs a newer HariAI to be controlled from the phone.")
    }

    func testOpenAppOnlyFromHubAllowList() async {
        let (vm, svc, ctl) = make()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub)]
        await vm.load()
        await vm.refreshStats()
        await vm.openApp("Calculator")
        XCTAssertTrue(ctl.opened.isEmpty)
        XCTAssertNotNil(vm.statsError)
        await vm.openApp("Steam")
        XCTAssertEqual(ctl.opened, ["Steam"])
    }

    func testUnpairAndSync() async {
        let (vm, svc, _) = make()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub, lastSync: "2026-11-30T07:00:00Z")]
        await vm.load()
        await vm.syncNow("hub1")
        XCTAssertEqual(vm.status, "Synced with PC. Notes updated: 2. Conflicts: 0.")
        svc.syncError = SyncError.tailscaleNotRunning
        await vm.syncNow("hub1")
        XCTAssertEqual(vm.status, "Start Tailscale on this phone, then try again.")
        await vm.unpair("hub1")
        XCTAssertTrue(vm.peers.isEmpty)
        XCTAssertNil(vm.selectedPeerID)
        XCTAssertNil(vm.stats)
    }

    // MARK: round-2 review (stale numbers, races, caps)

    func testFailureClearsOldNumbersInsteadOfShowingThemAsLive() async {
        let svc = FakeDeviceService(), ctl = FakeControl()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub)]
        let vm = DevicesViewModel(service: svc, control: ctl)
        await vm.load()
        await vm.refreshStats()
        XCTAssertNotNil(vm.stats)
        ctl.error = HubControlFailure.unreachable
        await vm.refreshStats()
        XCTAssertNil(vm.stats, "the tiles show dashes, not a CPU temperature from minutes ago")
        XCTAssertTrue(vm.tiles.isEmpty)
        XCTAssertNotNil(vm.statsError)
    }

    func testPeerMismatchShowsItsOwnMessage() async {
        let svc = FakeDeviceService(), ctl = FakeControl()
        svc.list = [peer(id: "hub1", name: "PC", role: .hub)]
        let vm = DevicesViewModel(service: svc, control: ctl)
        await vm.load()
        ctl.error = HubControlFailure.peerMismatch
        await vm.refreshStats()
        XCTAssertTrue(vm.statsError?.contains("isn't the paired one") == true)
    }

    func testLateAnswerForAnotherDeviceIsDropped() async {
        let svc = FakeDeviceService()
        final class Slow: HubControl, @unchecked Sendable {
            func stats(peerID: String) async throws -> HubStats {
                if peerID == "a" { try? await Task.sleep(nanoseconds: 120_000_000); return HubStats(cpuTempC: 11) }
                return HubStats(cpuTempC: 99)
            }
            func setGameMode(peerID: String, on: Bool) async throws -> Bool { on }
            func openApp(peerID: String, name: String) async throws {}
        }
        svc.list = [peer(id: "a", name: "A", role: .hub), peer(id: "b", name: "B")]
        let vm = DevicesViewModel(service: svc, control: Slow())
        await vm.load()
        vm.selectedPeerID = "a"
        let slowA = Task { await vm.refreshStats() }
        try? await Task.sleep(nanoseconds: 20_000_000)
        vm.selectedPeerID = "b"
        await vm.refreshStats()
        await slowA.value
        XCTAssertEqual(vm.stats?.cpuTempC, 99, "A's slow reply must not overwrite B's numbers")
    }

    func testCapsWithoutControlMeansNeedsNewerHariAI() async {
        let svc = FakeDeviceService()
        final class NoControl: HubControl, @unchecked Sendable {
            func capabilities(peerID: String) async throws -> HubCaps { HubCaps(controlSupported: false) }
            func stats(peerID: String) async throws -> HubStats { XCTFail("stats must not be called"); return HubStats() }
            func setGameMode(peerID: String, on: Bool) async throws -> Bool { on }
            func openApp(peerID: String, name: String) async throws {}
        }
        svc.list = [peer(id: "a", name: "A", role: .hub)]
        let vm = DevicesViewModel(service: svc, control: NoControl())
        await vm.load()
        await vm.refreshStats()
        XCTAssertTrue(vm.statsError?.contains("newer HariAI") == true)
    }

    // MARK: control pairing and layout

    final class FakePairing: HubControlPairing, @unchecked Sendable {
        var digits = "123456"
        var failFinish: Error?
        private(set) var finished: [String] = []
        func begin(peerID: String) async throws -> String { digits }
        func finish(peerID: String, typed: String) async throws { if let failFinish { throw failFinish }; finished.append(typed) }
    }

    func testNoTokenOffersSetupAndThenWorks() async {
        let svc = FakeDeviceService(), ctl = FakeControl(), pairing = FakePairing()
        svc.list = [peer(id: "a", name: "Mac mini", role: .hub)]
        let vm = DevicesViewModel(service: svc, control: ctl, controlPairing: pairing)
        await vm.load()
        ctl.error = HubControlFailure.noControlToken
        await vm.refreshStats()
        XCTAssertTrue(vm.needsControlSetup)
        XCTAssertFalse(vm.statsError?.contains("Pair again") == true && !(vm.statsError?.contains("Pair it again") == true))
        await vm.beginControlPairing()
        XCTAssertEqual(vm.controlDigits, "123456")
        vm.controlTyped = "654 321"
        ctl.error = nil
        await vm.finishControlPairing()
        XCTAssertEqual(pairing.finished, ["654321"])
        XCTAssertNil(vm.controlDigits)
        XCTAssertNotNil(vm.stats, "stats load right after the setup")
    }

    func testWrongControlDigitsAreNotKept() async {
        let svc = FakeDeviceService(), ctl = FakeControl(), pairing = FakePairing()
        pairing.failFinish = HubPairingError.wrongDigits
        svc.list = [peer(id: "a", name: "Mac mini", role: .hub)]
        let vm = DevicesViewModel(service: svc, control: ctl, controlPairing: pairing)
        await vm.load()
        await vm.beginControlPairing()
        vm.controlTyped = "000000"
        await vm.finishControlPairing()
        XCTAssertNil(vm.controlDigits)
        XCTAssertEqual(vm.controlTyped, "")
        XCTAssertTrue(vm.status.contains("did not match"))
    }

    func testLayoutUsesTheSizeClassNotTheWidth() {
        XCTAssertEqual(LayoutMode.forSizeClass(regularWidth: false, width: 932), .compact, "iPhone Pro Max landscape keeps tabs")
        XCTAssertEqual(LayoutMode.forSizeClass(regularWidth: true, width: 500), .split, "iPad Split View regular width")
        XCTAssertEqual(LayoutMode.forSizeClass(regularWidth: nil, width: 800), .split)
        XCTAssertEqual(LayoutMode.forSizeClass(regularWidth: nil, width: 400), .compact)
    }
}
