// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIAppModel

@MainActor
final class SettingsViewModelTests: XCTestCase {
    func make(auth: FakeAuth = FakeAuth()) -> (SettingsViewModel, SettingsStore, InMemorySecretStore, Counter) {
        let store = SettingsStore(url: nil)
        let secrets = InMemorySecretStore()
        let lock = AppLockModel(authenticator: auth, store: MemoryKeyValueStore())
        let counter = Counter()
        let vm = SettingsViewModel(store: store, secrets: secrets, lock: lock, onChange: { counter.n += 1 })
        return (vm, store, secrets, counter)
    }

    @MainActor final class Counter { var n = 0 }

    func testNameIsCleanedOnCommit() {
        let (vm, store, _, counter) = make()
        XCTAssertEqual(vm.nameDraft, "Primus")
        vm.nameDraft = "  Jarvis the Magnificent Assistant of Everything  "
        XCTAssertEqual(store.assistantName, "Primus", "typing alone changes nothing")
        vm.commitName()
        XCTAssertEqual(store.assistantName.count, 24)
        XCTAssertEqual(vm.nameDraft, store.assistantName)
        vm.nameDraft = "   "
        vm.commitName()
        XCTAssertEqual(store.assistantName, "Primus")
        XCTAssertEqual(counter.n, 2)
    }

    func testFaceStyleDefaultsToMinimalAndPersists() {
        let (vm, store, _, _) = make()
        XCTAssertEqual(vm.faceStyle, .minimal)
        vm.faceStyle = .hologram
        XCTAssertEqual(vm.faceStyle, .hologram)
        XCTAssertEqual(store.values.synced["faceStyle"]?.value, .string("hologram"))
        store.setSynced("faceStyle", .string("nonsense"))
        XCTAssertEqual(vm.faceStyle, .minimal, "unknown values fall back to Minimal")
    }

    func testPersonalityAndRoute() {
        let (vm, store, _, _) = make()
        vm.personality = .noNonsense
        vm.routeMode = .alwaysHome
        XCTAssertEqual(store.values.personality, .noNonsense)
        XCTAssertEqual(store.values.routeMode, .alwaysHome)
    }

    func testClaudeKeyGoesToSecretsOnly() throws {
        let (vm, store, secrets, _) = make()
        XCTAssertFalse(vm.hasClaudeKey)
        vm.saveClaudeKey("short")
        XCTAssertFalse(vm.hasClaudeKey)
        vm.saveClaudeKey("sk-ant-" + String(repeating: "x", count: 30))
        XCTAssertTrue(vm.hasClaudeKey)
        XCTAssertTrue(store.values.useClaudeAPI)
        let json = String(data: try JSONEncoder().encode(store.values), encoding: .utf8) ?? ""
        XCTAssertFalse(json.contains("sk-ant"), "the key never lands in settings.json")
        XCTAssertNotNil(try secrets.get(ClaudeAPIBrain.keyAccount))
        vm.saveClaudeKey("")
        XCTAssertFalse(vm.hasClaudeKey)
        XCTAssertFalse(store.values.useClaudeAPI)
    }

    func testLockToggleMessages() async {
        let auth = FakeAuth()
        let (vm, _, _, _) = make(auth: auth)
        auth.can = false
        await vm.setLock(true)
        XCTAssertFalse(vm.lockEnabled)
        XCTAssertTrue(vm.lockMessage?.contains("passcode") == true)
        auth.can = true
        await vm.setLock(true)
        XCTAssertTrue(vm.lockEnabled)
        await vm.setLock(false)
        XCTAssertFalse(vm.lockEnabled)
    }

    func testChangeNotificationsFire() {
        let (vm, _, _, _) = make()
        let before = vm.changeCount
        vm.nameDraft = "Pri"
        XCTAssertGreaterThan(vm.changeCount, before)
    }
}

@MainActor
final class NavigationTests: XCTestCase {
    func testLayoutBreakpoint() {
        XCTAssertEqual(LayoutMode.forWidth(390), .compact)
        XCTAssertEqual(LayoutMode.forWidth(699), .compact)
        XCTAssertEqual(LayoutMode.forWidth(700), .split)
        XCTAssertEqual(LayoutMode.forWidth(1024), .split)
        let nav = NavigationState()
        nav.updateWidth(820)
        XCTAssertEqual(nav.layout, .split)
        nav.updateWidth(320)
        XCTAssertEqual(nav.layout, .compact)
    }

    func testDeepLinks() {
        XCTAssertEqual(DeepLink.parse(URL(string: "hariai://talk")!), .talk)
        XCTAssertEqual(DeepLink.parse(URL(string: "hariai://capture?kind=reminder")!), .capture(.reminder))
        XCTAssertEqual(DeepLink.parse(URL(string: "hariai://capture")!), .capture(.note))
        XCTAssertEqual(DeepLink.parse(URL(string: "hariai://devices")!), .devices)
        XCTAssertNil(DeepLink.parse(URL(string: "https://example.com")!))
        XCTAssertNil(DeepLink.parse(URL(string: "hariai://unknown")!))
        let file = URL(fileURLWithPath: "/tmp/a.pdf")
        XCTAssertEqual(DeepLink.parse(file), .send(files: [file]))
    }

    func testHandlingSetsSelectionAndHandsOverOnce() {
        let nav = NavigationState()
        XCTAssertTrue(nav.open(URL(string: "hariai://capture?kind=reminder")!))
        XCTAssertEqual(nav.selection, .capture)
        XCTAssertEqual(nav.consumeCaptureKind(), .reminder)
        XCTAssertNil(nav.consumeCaptureKind())
        nav.handle(.talk)
        XCTAssertEqual(nav.selection, .chat)
        XCTAssertTrue(nav.startTalking)
        let f = URL(fileURLWithPath: "/tmp/b.txt")
        nav.handle(.send(files: [f]))
        XCTAssertEqual(nav.selection, .send)
        XCTAssertEqual(nav.consumeIncomingFiles(), [f])
        XCTAssertTrue(nav.consumeIncomingFiles().isEmpty)
        XCTAssertFalse(nav.open(URL(string: "mailto:a@b.c")!))
    }

    func testAllFiveSections() {
        XCTAssertEqual(AppSection.allCases.map(\.title), ["Chat", "Devices", "Capture", "Send", "Settings"])
        XCTAssertEqual(NavigationState().sections.count, 5)
    }
}

final class FormatTests: XCTestCase {
    func testTemperatureAndLevels() {
        XCTAssertEqual(Format.temperature(61.4), "61 \u{00B0}C")
        XCTAssertEqual(Format.temperature(nil), "--")
        XCTAssertEqual(Format.tempLevel(69.9), .ok)
        XCTAssertEqual(Format.tempLevel(70), .warm)
        XCTAssertEqual(Format.tempLevel(85), .hot)
        XCTAssertEqual(Format.tempLevel(nil), .unknown)
    }

    func testBytesAndPercent() {
        XCTAssertEqual(Format.bytes(0), "0 B")
        XCTAssertEqual(Format.bytes(999), "999 B")
        XCTAssertEqual(Format.bytes(1500), "1.5 KB")
        XCTAssertEqual(Format.bytes(2_000_000), "2 MB")
        XCTAssertEqual(Format.percent(140), "100%")
        XCTAssertEqual(Format.percent(nil), "--")
    }

    func testAgo() {
        XCTAssertEqual(Format.ago(from: nil, to: t0), "never")
        XCTAssertEqual(Format.ago(from: t0.addingTimeInterval(-10), to: t0), "just now")
        XCTAssertEqual(Format.ago(from: t0.addingTimeInterval(-300), to: t0), "5 min ago")
        XCTAssertEqual(Format.ago(from: t0.addingTimeInterval(-7300), to: t0), "2 h ago")
        XCTAssertEqual(Format.ago(from: t0.addingTimeInterval(-86_400 * 3), to: t0), "3 days ago")
        XCTAssertEqual(Format.ago(fromISO: "2027-01-15T07:55:00Z", to: Date(timeIntervalSince1970: 1_800_000_000)), Format.ago(fromISO: "2027-01-15T07:55:00Z", to: t0))
        XCTAssertEqual(Format.ago(fromISO: nil, to: t0), "never")
    }

    func testShortTitleAndRoute() {
        XCTAssertEqual(Format.shortTitle("hello\nworld"), "hello")
        XCTAssertEqual(Format.shortTitle(String(repeating: "a", count: 60)).count, 40)
        XCTAssertEqual(Format.routeLabel(.home), "Home brain")
        XCTAssertEqual(Format.routeLabel(nil), "")
    }

    func testFriendlyErrors() {
        XCTAssertEqual(Format.friendly(BrainError.refused("app_closed")), "Open HariAI on your Mac or PC first.")
        XCTAssertEqual(Format.friendly(BrainError.http(401, "")), "The Claude key was not accepted. Check it in Settings.")
        XCTAssertEqual(Format.friendly(BrainError.timeout), "That took too long. Try again.")
        XCTAssertEqual(Format.friendly(SyncError.pairingDeclined), "Something went wrong. Try again.")
        XCTAssertEqual(Format.friendly(sync: SyncError.pairingNotOpen, peer: "Mac"), "Open pairing on Mac first, then enter the code it shows.")
    }

    func testSpokenStyle() {
        XCTAssertEqual(SpokenStyle.forSpeech("It is **sunny**. Nice! Really. Extra."), "It is sunny. Nice! Really.")
        XCTAssertLessThanOrEqual(SpokenStyle.forSpeech(String(repeating: "word ", count: 200)).count, 330)
    }

    func testTokensMatchStarter() {
        XCTAssertEqual(SignatureTokens.light.up, 0x0e7a4b)
        XCTAssertEqual(SignatureTokens.light.dn, 0xc0362d)
        XCTAssertEqual(SignatureTokens.dark.up, 0x4fd08a)
        XCTAssertEqual(SignatureTokens.dark.dn, 0xff7b6e)
        XCTAssertEqual(SignatureTokens.light.bg, 0xeef1fb)
        XCTAssertEqual(SignatureTokens.dark.bg, 0x181c3c)
    }
}
