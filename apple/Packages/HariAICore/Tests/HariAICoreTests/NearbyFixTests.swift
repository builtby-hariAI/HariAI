// Built by Hari - MIT License
import XCTest
import Foundation
@testable import HariAICore

/// Regression tests for the Mac builder's Nearby review findings (HTTP parsing, stop, peers, startup, addresses, prompts).
final class NearbyFixTests: XCTestCase {
    func testReadTimeoutsAreBoundedAndTheHeadDeadlineWins() {
        XCTAssertEqual(NearbyTimeouts.readIdle, 30)
        XCTAssertEqual(NearbyTimeouts.headReadWait(elapsed: 0), 15, accuracy: 0.001)
        XCTAssertEqual(NearbyTimeouts.headReadWait(elapsed: 10), 5, accuracy: 0.001)
        XCTAssertEqual(NearbyTimeouts.headReadWait(elapsed: 100), 0.1, accuracy: 0.001, "never zero or negative")
        XCTAssertGreaterThan(NearbyTimeouts.maxConnections, 0)
    }

    private func head(_ lines: String...) -> Data { Data(("POST /x HTTP/1.1\r\n" + lines.map { $0 + "\r\n" }.joined() + "\r\n").utf8) }

    // 1) Content-Length

    func testContentLengthMustBeDigitsNonNegativeAndSingle() {
        XCTAssertEqual(NearbyHTTPHead.parse(head("Content-Length: 12"))?.contentLength, 12)
        XCTAssertEqual(NearbyHTTPHead.parse(head("Content-Length: 0"))?.contentLength, 0)
        XCTAssertEqual(NearbyHTTPHead.parse(head("Host: x"))?.contentLength, 0)
        for bad in ["-1", "+5", "1e3", "0x10", "1 2", "", "abc", "99999999999999999999", "17179869185", "\u{0661}\u{0662}"] {
            XCTAssertNil(NearbyHTTPHead.parse(head("Content-Length: \(bad)")), "should reject '\(bad)'")
        }
        XCTAssertNotNil(NearbyHTTPHead.parse(head("Content-Length: 17179869184")))
        XCTAssertNil(NearbyHTTPHead.parse(head("Content-Length: 5", "content-length: 5")), "two Content-Length headers")
        // a hand-built head can never yield a negative length (rest.prefix(-1) traps)
        let h = NearbyHTTPHead(method: "POST", path: "/", query: [:], headers: ["content-length": "-1"])
        XCTAssertEqual(h.contentLength, 0)
        XCTAssertEqual(NearbyHTTPHead.reason(503), "Service Unavailable")
    }

    // 2) stop

    private func receiver(hook: (@Sendable (NearbyOffer) async -> NearbyVerdict)? = { _ in .all }) -> NearbyReceiver {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("nearby-fix-\(UUID().uuidString)")
        let own = NearbyInfo(alias: "Receiver", fingerprint: String(repeating: "b", count: 64), port: 53317)
        var cfg = NearbyReceiverConfig(downloadsDir: dir)
        cfg.requireClientCertificate = false
        return NearbyReceiver(config: cfg, hooks: NearbyReceiverHooks(getInfo: { own }, onIncoming: hook))
    }
    private func prepare() -> NearbyRequest {
        let body = try! NearbyPrepareUpload.build(info: NearbyInfo(alias: "S", fingerprint: String(repeating: "c", count: 64), port: 53317),
                                                  files: [NearbyFileMeta(id: "f1", fileName: "a.txt", size: 1)]).serialized()
        return NearbyRequest(method: "POST", path: "\(NearbyProto.api)/prepare-upload", body: body, peerFingerprint: nil, ip: "192.168.1.20")
    }

    func testStoppedReceiverAnswers503AndCreatesNoSessionOrPrompt() async {
        let prompts = NBox(0)
        let r = receiver(hook: { _ in prompts.with { $0 += 1 }; return .all })
        await r.shutdown()
        let a = await r.handle(prepare()); XCTAssertEqual(a.status, 503)
        let i = await r.handle(NearbyRequest(method: "GET", path: "\(NearbyProto.api)/info", ip: "1.1.1.1")); XCTAssertEqual(i.status, 503)
        if case .failure(let f) = await r.beginUpload(query: ["sessionId": "a", "fileId": "b", "token": "c"], peerFingerprint: nil, ip: "192.168.1.20") { XCTAssertEqual(f.status, 503) } else { XCTFail() }
        XCTAssertEqual(prompts.with { $0 }, 0)
        let n = await r.sessionCount; XCTAssertEqual(n, 0)
        await r.resume()
        let ok = await r.handle(prepare()); XCTAssertEqual(ok.status, 200)
    }

    func testShutdownWhileOwnerIsDecidingDropsTheSessionWith503() async throws {
        let gate = NBox<CheckedContinuation<Void, Never>?>(nil)
        let asked = NBox(false)
        let r = receiver(hook: { _ in
            asked.with { $0 = true }
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in gate.with { $0 = c } }
            return .all
        })
        let req = prepare()
        let pending = Task { await r.handle(req) }
        for _ in 0..<200 where !(asked.with { $0 } && gate.with { $0 != nil }) { try await Task.sleep(nanoseconds: 10_000_000) }
        await r.shutdown()
        gate.with { $0?.resume() }
        let res = await pending.value
        XCTAssertEqual(res.status, 503)
        let n = await r.sessionCount; XCTAssertEqual(n, 0)
    }

    // 3) peers

    func testPeerBookDedupesByFingerprint() {
        let book = NearbyPeerBook()
        let info = NearbyInfo(alias: "Phone", fingerprint: String(repeating: "A", count: 64), port: 53317)
        XCTAssertTrue(book.note(info, address: "192.168.1.9"))
        XCTAssertFalse(book.note(info, address: "192.168.1.9"), "same sighting is not a change")
        XCTAssertFalse(book.note(NearbyInfo(alias: "Phone", fingerprint: String(repeating: "a", count: 64), port: 53317), address: "192.168.1.9"), "fingerprint case does not matter")
        XCTAssertTrue(book.note(info, address: "192.168.1.10"), "moved address updates")
        XCTAssertEqual(book.all.count, 1)
        XCTAssertEqual(book.all[0].address, "192.168.1.10")
    }

    func testRegisterReachesOnPeerSeen() async {
        let seen = NBox<[String]>([])
        let own = NearbyInfo(alias: "Receiver", fingerprint: String(repeating: "b", count: 64), port: 53317)
        var cfg = NearbyReceiverConfig(downloadsDir: FileManager.default.temporaryDirectory); cfg.requireClientCertificate = false
        var h = NearbyReceiverHooks(getInfo: { own }, onIncoming: nil)
        h.onPeerSeen = { i, a in seen.with { $0.append("\(i.alias)@\(a)") } }
        let r = NearbyReceiver(config: cfg, hooks: h)
        let body = try! NearbyInfo(alias: "Laptop", fingerprint: String(repeating: "d", count: 64), port: 53317).json().serialized()
        let res = await r.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/register", body: body, ip: "192.168.1.30"))
        XCTAssertEqual(res.status, 200)
        XCTAssertEqual(seen.with { $0 }, ["Laptop@192.168.1.30"])
    }

    // 4) listener readiness

    func testReadyWaiter() async {
        let a = NearbyReadyWaiter(count: 2)
        a.markReady(); a.markReady()
        let ra = await a.wait(timeout: 1); XCTAssertNil(ra, "ready before wait")
        let b = NearbyReadyWaiter(count: 2)
        Task { try? await Task.sleep(nanoseconds: 20_000_000); b.markReady(); b.fail("address in use") }
        let rb = await b.wait(timeout: 2); XCTAssertEqual(rb, "address in use")
        let c = NearbyReadyWaiter(count: 1)
        c.note("waiting: no route")
        let t0 = Date()
        let rc = await c.wait(timeout: 0.2)
        XCTAssertTrue(rc?.hasPrefix("Timed out") == true && rc?.contains("no route") == true, rc ?? "nil")
        XCTAssertLessThan(Date().timeIntervalSince(t0), 2)
        XCTAssertEqual(NearbyError.listenFailed("x"), .listenFailed("x"))
    }

    // 5) addresses

    func testAddressParse() {
        XCTAssertEqual(NearbyAddress.parse("192.168.1.5"), NearbyAddress(host: "192.168.1.5", port: 53317))
        XCTAssertEqual(NearbyAddress.parse("192.168.1.5:8080"), NearbyAddress(host: "192.168.1.5", port: 8080))
        XCTAssertEqual(NearbyAddress.parse(" mac.local:1 "), NearbyAddress(host: "mac.local", port: 1))
        XCTAssertEqual(NearbyAddress.parse("x:65535")?.port, 65535)
        XCTAssertEqual(NearbyAddress.parse("[fe80::1]"), NearbyAddress(host: "fe80::1", port: 53317))
        XCTAssertEqual(NearbyAddress.parse("[fe80::1]:9000"), NearbyAddress(host: "fe80::1", port: 9000))
        XCTAssertEqual(NearbyAddress.parse("fe80::1"), NearbyAddress(host: "fe80::1", port: 53317))
        XCTAssertEqual(NearbyAddress.parse("[fe80::1%en0]:7")?.host, "fe80::1%en0")
        for bad in [":", "", "  ", ":80", "host:", "host:0", "host:65536", "host:-1", "host:+1", "host:1x", "[::1", "[::1]x", "[::1]:", "[1.2.3.4]", "[]", "a b", "a/b", "a@b", "-x", "host:99999999999999999999"] {
            XCTAssertNil(NearbyAddress.parse(bad), "should reject '\(bad)'")
        }
        XCTAssertEqual(NearbyAddress.urlHost("fe80::1"), "[fe80::1]")
        XCTAssertEqual(NearbyAddress.urlHost("[fe80::1]"), "[fe80::1]")
        XCTAssertEqual(NearbyAddress.urlHost("10.0.0.1"), "10.0.0.1")
    }

    // 6) prompts only while running

    func testPromptDeclinesUnlessRunning() async {
        let asked = NBox(0)
        let hook: @Sendable (NearbyOffer) async -> NearbyVerdict = { _ in asked.with { $0 += 1 }; return .all }
        let offer = NearbyOffer(sessionId: "s", from: .init(alias: "A", deviceModel: nil, deviceType: "mobile", fingerprint: "f", address: "1.1.1.1", trusted: false), files: [], totalSize: 0)
        let gate = NearbyRunGate()
        var v = await gate.ask(hook, offer); XCTAssertEqual("\(v)", "none"); XCTAssertEqual(asked.with { $0 }, 0, "not started: owner is never asked")
        gate.set(true)
        v = await gate.ask(hook, offer); XCTAssertEqual("\(v)", "all")
        v = await gate.ask(nil, offer); XCTAssertEqual("\(v)", "none", "no hook declines")
        let stopping: @Sendable (NearbyOffer) async -> NearbyVerdict = { _ in gate.set(false); return .all }
        v = await gate.ask(stopping, offer); XCTAssertEqual("\(v)", "none", "stopped while the owner was deciding")
    }

    // string literals

    func testNoRealNewlinesInsideSingleLineStringLiterals() throws {
        let nearby = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HariAICore/Nearby")
        let files = try FileManager.default.contentsOfDirectory(atPath: nearby.path).filter { $0.hasSuffix(".swift") }
        XCTAssertFalse(files.isEmpty)
        let triple = String(repeating: "\"", count: 3)
        for f in files {
            let text = try String(contentsOf: nearby.appendingPathComponent(f), encoding: .utf8)
            var inTriple = false
            for (n, line) in text.components(separatedBy: "\n").enumerated() {
                if line.contains(triple) { inTriple.toggle(); continue }
                if inTriple { continue }
                var l = line
                if let r = l.range(of: " //") { l = String(l[..<r.lowerBound]) }
                if l.trimmingCharacters(in: .whitespaces).hasPrefix("//") { continue }
                l = l.replacingOccurrences(of: "\\\\", with: "").replacingOccurrences(of: "\\\"", with: "")
                let quotes = l.filter { $0 == "\"" }.count
                XCTAssertEqual(quotes % 2, 0, "\(f):\(n + 1) has an unterminated string literal: \(line)")
            }
        }
    }
}
