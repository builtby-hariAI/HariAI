// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIAppModel

final class Clock: @unchecked Sendable {
    var date: Date
    init(_ d: Date) { date = d }
}

@MainActor
final class ChatViewModelTests: XCTestCase {
    func testStreamsReplyAndTracksRoute() async {
        let r = FakeRunner()
        r.events = [.route(.home, brainID: "home"), .token("Hel"), .token("lo"), .finished("Hello")]
        let vm = ChatViewModel(runner: r)
        vm.draft = "  hi  "
        await vm.send()?.value
        XCTAssertEqual(vm.messages.map(\.text), ["hi", "Hello"])
        XCTAssertEqual(vm.messages.last?.route, .home)
        XCTAssertEqual(vm.activeRoute, .home)
        XCTAssertEqual(vm.draft, "")
        XCTAssertFalse(vm.isSending)
        XCTAssertEqual(vm.face, .idle)
        XCTAssertEqual(r.histories.first, [ChatMessage.user("hi")])
    }

    func testEmptyDraftAndBusyAreIgnored() async {
        let r = FakeRunner()
        r.delayForever = true
        let vm = ChatViewModel(runner: r)
        vm.draft = "   "
        XCTAssertNil(vm.send())
        vm.draft = "one"
        let t = vm.send()
        XCTAssertNotNil(t)
        vm.draft = "two"
        XCTAssertNil(vm.send(), "a second send while one is running is refused")
        vm.stop()
        await t?.value
        XCTAssertFalse(vm.isSending)
    }

    func testHomeBrainRefusalShowsFriendlyError() async {
        let r = FakeRunner()
        r.error = BrainError.refused("game_mode")
        let vm = ChatViewModel(runner: r)
        vm.draft = "hi"
        await vm.send()?.value
        XCTAssertTrue(vm.messages.last?.isError == true)
        XCTAssertEqual(vm.messages.last?.text, "Your computer is busy with a game, so it cannot answer right now.")
        // errors are not sent back to the brain as history
        vm.draft = "again"
        r.error = nil
        r.events = [.finished("ok")]
        await vm.send()?.value
        XCTAssertEqual(r.histories.last, [ChatMessage.user("hi"), ChatMessage.user("again")])
    }

    func testFailoverClearsPartialAndNotices() async {
        let r = FakeRunner()
        r.events = [.route(.home, brainID: "home"), .token("par"), .failover(from: .home, to: .cloud), .route(.cloud, brainID: "c"), .finished("full")]
        let vm = ChatViewModel(runner: r)
        vm.draft = "q"
        await vm.send()?.value
        XCTAssertEqual(vm.messages.last?.text, "full")
        XCTAssertEqual(vm.messages.last?.route, .cloud)
        XCTAssertNotNil(vm.notice)
    }

    func testSpokenTurnsAreShortened() async {
        let r = FakeRunner()
        r.events = [.finished("**Sure.** First thing. Second thing. Third thing. Fourth thing.\n- a list")]
        let vm = ChatViewModel(runner: r)
        vm.draft = "talk"
        await vm.send(spoken: true)?.value
        XCTAssertEqual(r.spokenFlags, [true])
        XCTAssertEqual(vm.messages.last?.text, "Sure. First thing. Second thing.")
        vm.draft = "typed"
        r.events = [.finished("**Keep** the markdown. And all of it. Even more. Yes.")]
        await vm.send(spoken: false)?.value
        XCTAssertEqual(vm.messages.last?.text, "**Keep** the markdown. And all of it. Even more. Yes.")
    }

    func testDisplayListIsCapped() async {
        let r = FakeRunner()
        r.events = [.finished("a")]
        let vm = ChatViewModel(runner: r)
        for i in 0..<(ChatViewModel.maxDisplayed) {
            vm.draft = "m\(i)"
            await vm.send()?.value
        }
        XCTAssertEqual(vm.messages.count, ChatViewModel.maxDisplayed)
        XCTAssertEqual(r.histories.last?.count, ChatViewModel.historyTurns)
    }

    func testSetupCardsAndSummary() {
        let vm = ChatViewModel(runner: FakeRunner())
        XCTAssertEqual(vm.setupCards.map(\.id), ["pair", "claude"])
        XCTAssertEqual(vm.routeSummary, "No AI connected yet")
        vm.hasPairedHub = true
        vm.availableBrains = [.home, .cloud]
        XCTAssertTrue(vm.setupCards.isEmpty)
        XCTAssertEqual(vm.routeSummary, "Home brain, then Claude")
    }

    func testClearResetsAndNotifies() async {
        let r = FakeRunner()
        r.events = [.finished("x")]
        let vm = ChatViewModel(runner: r)
        vm.draft = "q"
        await vm.send()?.value
        let before = vm.changeCount
        vm.clear()
        XCTAssertTrue(vm.messages.isEmpty)
        XCTAssertGreaterThan(vm.changeCount, before)
    }

    /// End to end through the real AgentLoop and BrainRouter with fake brains: home first, Claude as the failover.
    func testAgentChatRunnerHomeFirstWithFallback() async {
        let home = FakeBrain(id: "home", kind: .home, chunks: [], error: BrainError.refused("game_mode"))
        let cloud = FakeBrain(id: "claude-api", kind: .cloud, chunks: ["From ", "Claude"])
        let router = BrainRouter(brains: [.home: home, .cloud: cloud], order: BrainRouter.phoneOrder, mode: .auto)
        let runner = AgentChatRunner(makeLoop: { AgentLoop(router: router, tools: nil) }, system: { "sys" })
        let vm = ChatViewModel(runner: runner)
        vm.draft = "hello"
        await vm.send()?.value
        XCTAssertEqual(vm.messages.last?.text, "From Claude")
        XCTAssertEqual(vm.messages.last?.route, .cloud)
        XCTAssertNotNil(vm.notice)
    }

    func testAgentChatRunnerUsesHomeWhenUp() async {
        let home = FakeBrain(id: "home", kind: .home, chunks: ["Hi ", "there"])
        let router = BrainRouter(brains: [.home: home], order: BrainRouter.phoneOrder, mode: .auto)
        let runner = AgentChatRunner(makeLoop: { AgentLoop(router: router, tools: nil) }, system: { "" })
        let vm = ChatViewModel(runner: runner)
        vm.draft = "hello"
        await vm.send()?.value
        XCTAssertEqual(vm.messages.last?.text, "Hi there")
        XCTAssertEqual(vm.messages.last?.route, .home)
    }
}

@MainActor
final class AppLockModelTests: XCTestCase {
    func makeLock(_ auth: FakeAuth, _ store: MemoryKeyValueStore = MemoryKeyValueStore(), clock: Clock = Clock(t0), grace: TimeInterval = 30) -> AppLockModel {
        AppLockModel(authenticator: auth, store: store, graceSeconds: grace, now: { clock.date })
    }

    func testPasscodeRemovedLaterFallsBackToNoLockWithWarning() {
        let store = MemoryKeyValueStore()
        store.setBool(true, for: AppLockModel.storageKey)
        let auth = FakeAuth(); auth.can = false
        let lock = makeLock(auth, store)
        XCTAssertFalse(lock.isEnabled)
        XCTAssertFalse(lock.isLocked, "never locked out")
        XCTAssertFalse(lock.shieldVisible)
        XCTAssertNotNil(lock.warning)
        XCTAssertFalse(store.bool(AppLockModel.storageKey), "the saved setting is cleared too")
        lock.dismissWarning()
        XCTAssertNil(lock.warning)
    }

    func testPasscodeRemovedWhileRunningUnlocksOnReturn() async {
        let clock = Clock(t0)
        let auth = FakeAuth()
        let lock = makeLock(auth, clock: clock)
        _ = await lock.enable()
        lock.sceneEnteredBackground()
        clock.date = clock.date.addingTimeInterval(120)
        auth.can = false
        lock.sceneBecameActive()
        XCTAssertFalse(lock.isLocked)
        XCTAssertFalse(lock.isEnabled)
        XCTAssertNotNil(lock.warning)
    }

    func testClockSetBackDoesNotExtendTheGracePeriod() async {
        let clock = Clock(t0)
        let lock = makeLock(FakeAuth(), clock: clock)
        _ = await lock.enable()
        lock.sceneEnteredBackground()
        clock.date = clock.date.addingTimeInterval(-3600)     // the owner (or an attacker) sets the clock back
        lock.sceneBecameActive()
        XCTAssertTrue(lock.isLocked)
    }

    func testOffByDefaultAndNoShield() {
        let lock = makeLock(FakeAuth())
        XCTAssertFalse(lock.isEnabled)
        XCTAssertFalse(lock.isLocked)
        lock.sceneBecameInactive()
        XCTAssertFalse(lock.shieldVisible, "no cover when the lock is off")
    }

    func testEnableNeedsPasscodeAndProof() async {
        let auth = FakeAuth()
        auth.can = false
        let lock = makeLock(auth)
        let r1 = await lock.enable()
        XCTAssertEqual(r1, .noPasscode)
        auth.can = true; auth.result = false
        let r2 = await lock.enable()
        XCTAssertEqual(r2, .cancelled)
        XCTAssertFalse(lock.isEnabled)
        auth.result = true
        let r3 = await lock.enable()
        XCTAssertEqual(r3, .enabled)
        XCTAssertTrue(lock.isEnabled)
        XCTAssertFalse(lock.isLocked)
    }

    func testColdStartWithLockOnStartsLockedAndUnlocks() async {
        let store = MemoryKeyValueStore()
        store.setBool(true, for: AppLockModel.storageKey)
        let auth = FakeAuth()
        let lock = makeLock(auth, store)
        XCTAssertTrue(lock.isLocked)
        XCTAssertTrue(lock.shieldVisible)
        auth.result = false
        await lock.unlock()
        XCTAssertTrue(lock.isLocked)
        XCTAssertEqual(lock.failedAttempts, 1)
        auth.result = true
        await lock.unlock()
        XCTAssertFalse(lock.isLocked)
        XCTAssertEqual(lock.failedAttempts, 0)
    }

    func testRelocksOnlyAfterGracePeriod() async {
        let clock = Clock(t0)
        let lock = makeLock(FakeAuth(), clock: clock, grace: 30)
        _ = await lock.enable()
        lock.sceneEnteredBackground()
        XCTAssertTrue(lock.shieldVisible, "app switcher snapshot is covered")
        clock.date = t0.addingTimeInterval(10)
        lock.sceneBecameActive()
        XCTAssertFalse(lock.isLocked, "a quick look at a notification does not lock")
        XCTAssertFalse(lock.shieldVisible)
        lock.sceneEnteredBackground()
        clock.date = t0.addingTimeInterval(100)
        lock.sceneBecameActive()
        XCTAssertTrue(lock.isLocked)
    }

    func testDisableNeedsAuth() async {
        let auth = FakeAuth()
        let store = MemoryKeyValueStore()
        let lock = makeLock(auth, store)
        _ = await lock.enable()
        auth.result = false
        let denied = await lock.disable()
        XCTAssertFalse(denied)
        XCTAssertTrue(lock.isEnabled)
        auth.result = true
        let allowed = await lock.disable()
        XCTAssertTrue(allowed)
        XCTAssertFalse(store.bool(AppLockModel.storageKey))
    }
}
