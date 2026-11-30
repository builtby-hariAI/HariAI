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
        vm.host = "mac-mini"; vm.code = "123 456"
        XCTAssertTrue(vm.canPair)
        await vm.pair()
        XCTAssertEqual(svc.pairCalls.first?.0, "mac-mini")
        XCTAssertEqual(svc.pairCalls.first?.1, "123456")
        XCTAssertEqual(vm.code, "")
        XCTAssertEqual(vm.selectedPeerID, "hub1")
        XCTAssertEqual(vm.status, "Paired with mac-mini.")
        XCTAssertEqual(vm.rows.first?.roleText, "Hub")
        XCTAssertEqual(vm.rows.first?.canServeBrain, true)
    }

    func testWrongCodeClearsCodeAndExplains() async {
        let (vm, svc, _) = make()
        svc.pairError = SyncError.codeMismatch
        await vm.load()
        vm.host = "mac-mini"; vm.code = "000000"
        await vm.pair()
        XCTAssertEqual(vm.code, "", "a failed single-use code is never kept")
        XCTAssertTrue(vm.status.hasPrefix("The code did not match"))
        XCTAssertTrue(vm.peers.isEmpty)
    }

    func testCannotPairWhileDevicesOffOrInputBad() async {
        let (vm, svc, _) = make(enabled: false)
        await vm.load()
        vm.host = "mac"; vm.code = "123456"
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
}
