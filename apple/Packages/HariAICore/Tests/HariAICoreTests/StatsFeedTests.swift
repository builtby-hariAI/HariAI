// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class FailingStatsSession: StatsSession, @unchecked Sendable {
    private let lock = NSLock()
    private var _closed = false
    var isClosed: Bool { lock.lock(); defer { lock.unlock() }; return _closed }
    func send(_ v: JSONValue) async throws { throw SyncError.closed }
    func recv() async throws -> JSONValue { throw SyncError.closed }
    func close() async { lock.lock(); _closed = true; lock.unlock() }
}

final class FakeStatsSession: StatsSession, @unchecked Sendable {
    private let lock = NSLock()
    private var sentLog: [JSONValue] = []
    private var closed = false
    private let stream: AsyncStream<JSONValue>
    private let cont: AsyncStream<JSONValue>.Continuation
    private var iter: AsyncStream<JSONValue>.AsyncIterator
    init() {
        var c: AsyncStream<JSONValue>.Continuation!
        stream = AsyncStream { c = $0 }
        cont = c
        iter = stream.makeAsyncIterator()
    }
    var sent: [JSONValue] { lock.lock(); defer { lock.unlock() }; return sentLog }
    var isClosed: Bool { lock.lock(); defer { lock.unlock() }; return closed }
    func send(_ v: JSONValue) async throws { lock.lock(); sentLog.append(v); lock.unlock() }
    func recv() async throws -> JSONValue {
        guard let v = await iter.next() else { throw SyncError.closed }
        return v
    }
    func close() async { lock.lock(); closed = true; lock.unlock(); cont.finish() }
    func push(_ v: JSONValue) { cont.yield(v) }
    func hangUp() { cont.finish() }
}

final class StatsTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var t = Date(timeIntervalSince1970: 1_764_500_000)
    var now: Date { lock.lock(); defer { lock.unlock() }; return t }
    func advance(_ s: TimeInterval) { lock.lock(); t = t.addingTimeInterval(s); lock.unlock() }
}

private struct VectorFile {
    let valid: [(name: String, message: JSONValue)]
    let invalid: [(name: String, message: JSONValue)]
    static func load() throws -> VectorFile {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Vectors/stats-feed.json")
        let root = try JSONValue.parse(try Data(contentsOf: url))
        func list(_ k: String) -> [(String, JSONValue)] {
            (root[k]?.array ?? []).map { ($0["name"]?.string ?? "?", $0["message"] ?? .null) }
        }
        return VectorFile(valid: list("valid").map { (name: $0.0, message: $0.1) }, invalid: list("invalid").map { (name: $0.0, message: $0.1) })
    }
}

private func snap(_ seq: Int, cpu: Int? = 34, temp: Int? = 61, gpu: Int? = 72) -> JSONValue {
    func n(_ v: Int?) -> JSONValue { v.map { .number(Double($0)) } ?? .null }
    return .object(["t": .string("stats"), "v": .number(1), "seq": .number(Double(seq)), "ts": .number(1764500000000),
                    "src": .string("sensors"), "age": .number(1),
                    "cpu": .object(["load": n(cpu), "temp": n(temp)]),
                    "gpu": .object(["load": n(gpu), "temp": .null, "vram_used": .null, "vram_total": .null]),
                    "ram": .object(["used": .null, "total": .null]), "fans": .null,
                    "game_mode": .null, "gaming": .bool(true)])
}

final class StatsDecodeTests: XCTestCase {
    func testValidVectorsDecode() throws {
        let f = try VectorFile.load()
        XCTAssertGreaterThan(f.valid.count, 10)
        for v in f.valid { XCTAssertNoThrow(try StatsMessage.decode(v.message), v.name) }
    }

    func testInvalidVectorsRefused() throws {
        let f = try VectorFile.load()
        XCTAssertGreaterThan(f.invalid.count, 5)
        for v in f.invalid { XCTAssertThrowsError(try StatsMessage.decode(v.message), v.name) }
    }

    func testOutboundMatchesVectors() throws {
        let f = try VectorFile.load()
        let byName = Dictionary(uniqueKeysWithValues: f.valid.map { ($0.name, $0.message) })
        XCTAssertEqual(StatsMessage.sub(.live).json, byName["sub_live"])
        XCTAssertEqual(StatsMessage.sub(.idle).json, byName["sub_idle"])
        XCTAssertEqual(StatsMessage.mode(.idle).json, byName["mode_idle"])
        XCTAssertEqual(StatsMessage.unsub.json, byName["unsub"])
    }

    func testNullsStayNilAndZerosStayZero() throws {
        let f = try VectorFile.load()
        let by = Dictionary(uniqueKeysWithValues: f.valid.map { ($0.name, $0.message) })
        guard case .stats(let sparse) = try StatsMessage.decode(by["sparse_nulls"]!) else { return XCTFail() }
        XCTAssertNil(sparse.cpuTemp)   // sparse_nulls: key present, value null
        guard case .stats(let none) = try StatsMessage.decode(by["sensors_stopped"]!) else { return XCTFail() }
        XCTAssertEqual(none.source, .none)
        XCTAssertNil(none.cpuLoad); XCTAssertNil(none.gpuLoad); XCTAssertNil(none.vramTotalMB)
        XCTAssertNil(none.ramUsedGB); XCTAssertNil(none.fans); XCTAssertNil(none.ageSeconds)
        guard case .stats(let zeros) = try StatsMessage.decode(by["real_zeros"]!) else { return XCTFail() }
        XCTAssertEqual(zeros.cpuLoad, 0); XCTAssertEqual(zeros.vramUsedMB, 0); XCTAssertEqual(zeros.ramUsedGB, 0)
        XCTAssertEqual(zeros.gameMode, false); XCTAssertNil(zeros.fans)
        guard case .stats(let full) = try StatsMessage.decode(by["full_gaming"]!) else { return XCTFail() }
        XCTAssertEqual(full.fans, [1180, 1650]); XCTAssertEqual(full.ramUsedGB, 21.4); XCTAssertNil(full.game)
        guard case .stats(let named) = try StatsMessage.decode(by["full_gaming_with_game_name_opt_in"]!) else { return XCTFail() }
        XCTAssertEqual(named.game, "Example Game")
    }

    func testFormatting() throws {
        let f = try VectorFile.load()
        let by = Dictionary(uniqueKeysWithValues: f.valid.map { ($0.name, $0.message) })
        guard case .stats(let full) = try StatsMessage.decode(by["full_gaming"]!),
              case .stats(let none) = try StatsMessage.decode(by["sensors_stopped"]!),
              case .stats(let zeros) = try StatsMessage.decode(by["real_zeros"]!) else { return XCTFail() }
        XCTAssertEqual(StatsFormat.dockLine(full), "CPU 23% · 55 °C · GPU 97%")
        XCTAssertEqual(StatsFormat.dockLine(none), "CPU — · — · GPU —")
        XCTAssertEqual(StatsFormat.dockLine(zeros), "CPU 0% · 31 °C · GPU 0%")
        XCTAssertEqual(StatsFormat.dockLine(nil as PeerStats?), "CPU — · — · GPU —")
        XCTAssertEqual(StatsFormat.vram(full), "8.9/12 GB")
        XCTAssertEqual(StatsFormat.ram(full), "21.4/32 GB")
        XCTAssertEqual(StatsFormat.fans(full), "1180 / 1650 rpm")
        XCTAssertEqual(StatsFormat.fans(none), "—")
        XCTAssertEqual(StatsFormat.vram(none), "—")
        XCTAssertEqual(StatsFormat.flag(nil), "—")
    }
}

final class StatsSubscriberTests: XCTestCase {
    private func make(mode: StatsMode = .live) -> (PeerStatsSubscriber, FakeStatsSession, PeerStatsStore, StatsTestClock) {
        let s = FakeStatsSession(), store = PeerStatsStore(), clock = StatsTestClock()
        return (PeerStatsSubscriber(deviceID: "pc1", session: s, store: store, mode: mode, clock: { clock.now }), s, store, clock)
    }

    func testSubscribeSnapshotModeUnsub() async throws {
        let (sub, session, store, _) = make()
        try await sub.start()
        XCTAssertEqual(session.sent, [StatsMessage.sub(.live).json])
        XCTAssertEqual(store.device("pc1")?.link, .connecting)
        await sub.handle(.object(["t": .string("stats-r"), "ok": .bool(true), "interval_ms": .number(5000), "pcm": .bool(true)]))
        await sub.handle(snap(1))
        let d = store.device("pc1")!
        XCTAssertEqual(d.link, .live); XCTAssertEqual(d.latest?.cpuLoad, 34); XCTAssertEqual(d.gaming, true)
        XCTAssertNil(d.gameMode); XCTAssertEqual(d.pcmPresent, true)
        XCTAssertEqual(StatsFormat.dockLine(d), "CPU 34% · 61 °C · GPU 72%")
        try await sub.setMode(.idle)
        try await sub.setMode(.idle)   // no duplicate
        XCTAssertEqual(session.sent.count, 2)
        XCTAssertEqual(session.sent[1], StatsMessage.mode(.idle).json)
        await sub.stop()
        XCTAssertEqual(session.sent.last, StatsMessage.unsub.json)
        XCTAssertTrue(session.isClosed)
    }

    func testStaleThenOfflineThenRecovers() async throws {
        let (sub, _, store, clock) = make()
        try await sub.start()
        await sub.handle(.object(["t": .string("stats-r"), "ok": .bool(true), "interval_ms": .number(5000)]))
        await sub.handle(snap(1))
        clock.advance(10); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .live)       // exactly 2 intervals: not yet
        clock.advance(1); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .stale)
        XCTAssertEqual(store.device("pc1")?.latest?.cpuLoad, 34)   // last value kept, not zeroed
        clock.advance(48); await sub.evaluate()                 // 59 s
        XCTAssertEqual(store.device("pc1")?.link, .stale)
        clock.advance(1); await sub.evaluate()                  // 60 s
        XCTAssertEqual(store.device("pc1")?.link, .offline)
        await sub.handle(snap(2))
        XCTAssertEqual(store.device("pc1")?.link, .live)
    }

    func testIdleModeGoesStraightToOfflineAtSixtySeconds() async throws {
        let (sub, _, store, clock) = make(mode: .idle)
        try await sub.start()
        await sub.handle(.object(["t": .string("stats-r"), "ok": .bool(true), "interval_ms": .number(30000)]))
        await sub.handle(snap(1))
        clock.advance(59); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .live)
        clock.advance(1); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .offline)
    }

    func testSilenceBeforeFirstSnapshot() async throws {
        let (sub, _, store, clock) = make()
        try await sub.start()
        clock.advance(11); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .stale)
        XCTAssertNil(store.device("pc1")?.latest)
        XCTAssertEqual(StatsFormat.dockLine(store.device("pc1")), "Stale")
        clock.advance(60); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .offline)
    }

    func testNullsAndBadMessages() async throws {
        let (sub, _, store, _) = make()
        try await sub.start()
        await sub.handle(snap(1, cpu: nil, temp: nil, gpu: nil))
        XCTAssertNil(store.device("pc1")?.latest?.cpuLoad)
        XCTAssertEqual(StatsFormat.dockLine(store.device("pc1")), "CPU — · — · GPU —")
        await sub.handle(snap(2, cpu: 10))
        await sub.handle(snap(2, cpu: 99))                      // replayed seq ignored
        await sub.handle(snap(1, cpu: 98))                      // older seq ignored
        XCTAssertEqual(store.device("pc1")?.latest?.cpuLoad, 10)
        await sub.handle(snap(3, cpu: 101))                     // out of range: refused, state untouched
        await sub.handle(.object(["t": .string("stats-now")]))
        XCTAssertEqual(store.device("pc1")?.latest?.cpuLoad, 10)
        XCTAssertEqual(store.device("pc1")?.latest?.seq, 2)
    }

    func testRefusalAndEnd() async throws {
        let (sub, _, store, clock) = make()
        try await sub.start()
        await sub.handle(.object(["t": .string("stats-r"), "ok": .bool(false), "code": .string("busy")]))
        XCTAssertEqual(store.device("pc1")?.link, .refused(.busy))
        clock.advance(100); await sub.evaluate()
        XCTAssertEqual(store.device("pc1")?.link, .refused(.busy))   // watchdog does not overwrite a terminal state

        let (sub2, _, store2, _) = make()
        try await sub2.start()
        await sub2.handle(snap(1))
        await sub2.handle(.object(["t": .string("stats-end"), "reason": .string("sleep")]))
        XCTAssertEqual(store2.device("pc1")?.link, .ended(.sleep))
        XCTAssertEqual(StatsFormat.dockLine(store2.device("pc1")), "CPU 34% · 61 °C · GPU 72% · Asleep")
        await sub2.handle(snap(2))
        XCTAssertEqual(store2.device("pc1")?.latest?.seq, 1)
    }

    func testPcmEvents() async throws {
        let (sub, _, store, _) = make()
        try await sub.start()
        await sub.handle(.object(["t": .string("stats-evt"), "ev": .string("pcm_absent")]))
        XCTAssertEqual(store.device("pc1")?.pcmPresent, false)
        await sub.handle(.object(["t": .string("stats-evt"), "ev": .string("pcm_present")]))
        XCTAssertEqual(store.device("pc1")?.pcmPresent, true)
    }

    func testRunLoopEndsOfflineWhenSessionDrops() async throws {
        let (sub, session, store, _) = make()
        try await sub.start()
        session.push(snap(1))
        session.hangUp()
        await sub.run(tick: nil)
        XCTAssertEqual(store.device("pc1")?.latest?.seq, 1)
        XCTAssertEqual(store.device("pc1")?.link, .offline)
    }
}

final class StatsManagerTests: XCTestCase {
    func testPerDeviceLifecycleAndModeSwitch() async throws {
        let clock = StatsTestClock()
        let mgr = StatsManager(clock: { clock.now })
        let a = FakeStatsSession(), b = FakeStatsSession()
        await mgr.deviceConnected("a", session: a, tick: nil)
        await mgr.setMode(.idle)
        await mgr.deviceConnected("b", session: b, tick: nil)      // joins in the current mode
        XCTAssertEqual(a.sent, [StatsMessage.sub(.live).json, StatsMessage.mode(.idle).json])
        XCTAssertEqual(b.sent, [StatsMessage.sub(.idle).json])
        let connected = await mgr.connectedDevices()
        XCTAssertEqual(connected, ["a", "b"])
        a.push(snap(1)); b.push(snap(1, cpu: 5))
        for _ in 0..<200 where mgr.store.device("a")?.latest == nil || mgr.store.device("b")?.latest == nil {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(mgr.store.device("a")?.latest?.cpuLoad, 34)
        XCTAssertEqual(mgr.store.device("b")?.latest?.cpuLoad, 5)
        await mgr.deviceDisconnected("a")
        XCTAssertEqual(a.sent.last, StatsMessage.unsub.json)
        XCTAssertNil(mgr.store.device("a"))
        XCTAssertNotNil(mgr.store.device("b"))
        await mgr.deviceDisconnected("b")
    }

    func testReconnectResetsSequence() async throws {
        let mgr = StatsManager()
        let s1 = FakeStatsSession(), s2 = FakeStatsSession()
        await mgr.deviceConnected("a", session: s1, tick: nil)
        s1.push(snap(7))
        for _ in 0..<200 where mgr.store.device("a")?.latest == nil { try await Task.sleep(nanoseconds: 10_000_000) }
        await mgr.deviceConnected("a", session: s2, tick: nil)     // PC came back
        s2.push(snap(1, cpu: 9))
        for _ in 0..<200 where mgr.store.device("a")?.latest?.cpuLoad != 9 { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(mgr.store.device("a")?.latest?.cpuLoad, 9)
        await mgr.deviceDisconnected("a")
    }
}
