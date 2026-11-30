// Built by Hari - MIT License
import XCTest
import Foundation
@testable import HariAICore

private let vec: JSONValue = try! JSONValue.parse(Data(NearbyVectors.json.utf8))

private func infoJSON(_ i: NearbyInfo?) -> JSONValue {
    guard let i = i else { return .null }
    return .object(["alias": .string(i.alias), "fingerprint": .string(i.fingerprint), "port": i.port.map { .number(Double($0)) } ?? .null,
                    "version": .string(i.version), "deviceModel": i.deviceModel.map(JSONValue.string) ?? .null, "deviceType": .string(i.deviceType),
                    "protocol": .string(i.proto), "download": .bool(i.download), "announce": .bool(i.announce)])
}
private func hex(_ s: String) -> Data {
    var d = Data(); var i = s.startIndex
    while i < s.endIndex { let j = s.index(i, offsetBy: 2); d.append(UInt8(s[i..<j], radix: 16)!); i = j }
    return d
}

final class NearbyVectorTests: XCTestCase {
    func testParseInfoMatchesNode() {
        for c in vec["info"]!.array! {
            XCTAssertEqual(infoJSON(NearbyInfo.parse(c["input"])), c["expected"], "input: \(String(describing: try? c["input"]!.serialized()))")
        }
    }

    func testOwnInfoJSONMatchesNode() {
        let o = vec["own"]!
        let mine = NearbyInfo(alias: "Hari Test", fingerprint: String(repeating: "a", count: 64), port: 53317, deviceModel: "Test Model", deviceType: "mobile")
        XCTAssertEqual(mine.json(), o)
    }

    func testPrepareUploadMatchesNode() {
        func norm(_ v: JSONValue?) -> JSONValue {
            guard case .object(let o)? = v, case .array(let fs)? = o["files"] else { return .null }
            return .object(["info": o["info"]!, "files": .array(fs.sorted { ($0["id"]!.string!) < ($1["id"]!.string!) })])
        }
        for c in vec["prepare"]!.array! {
            let parsed = NearbyPrepareUpload.parse(c["body"], maxFiles: Int(c["maxFiles"]!.number!))
            var got: JSONValue = .null
            if let p = parsed {
                let files = p.files.map { f in JSONValue.object(["id": .string(f.id), "fileName": .string(f.fileName), "size": .number(Double(f.size)),
                                                               "fileType": .string(f.fileType), "sha256": f.sha256.map(JSONValue.string) ?? .null]) }
                got = norm(.object(["info": infoJSON(p.info), "files": .array(files)]))
            }
            XCTAssertEqual(got, norm(c["expected"]), "body: \(String(describing: try? c["body"]!.serialized()))")
        }
    }

    func testBuildPrepareUploadMatchesNode() {
        let b = vec["build"]!
        let info = NearbyInfo.parse(b["info"])!
        let files = b["files"]!.array!.map { NearbyFileMeta(id: $0["id"]!.string!, fileName: $0["fileName"]!.string!, size: Int64($0["size"]!.number!), fileType: $0["fileType"]!.string!, sha256: $0["sha256"]?.string) }
        XCTAssertEqual(NearbyPrepareUpload.build(info: info, files: files), b["expected"])
    }

    func testSanitizeMatchesNode() {
        for c in vec["names"]!.array! {
            XCTAssertEqual(NearbySafeName.sanitize(c["input"]?.string), c["expected"]!.string!, "input: \(String(describing: c["input"]))")
        }
    }

    func testMimeMatchesNode() {
        for c in vec["mimes"]!.array! { XCTAssertEqual(NearbyProto.mimeFor(c["input"]!.string!), c["expected"]!.string!) }
    }

    func testDiscoveryMessagesMatchNode() {
        let d = vec["discovery"]!
        let info = NearbyInfo.parse(d["announce"])!
        guard case .object(var enc) = try! JSONValue.parse(NearbyDiscovery.encode(info, announce: true)) else { return XCTFail() }
        XCTAssertEqual(JSONValue.object(enc), d["announce"])
        enc = [:]
        guard case .object(let enc2) = try! JSONValue.parse(NearbyDiscovery.encode(info, announce: false)) else { return XCTFail() }
        XCTAssertEqual(JSONValue.object(enc2), d["reply"])
        // decoding: own fingerprint ignored, others heard, announce asks for a reply
        let data = try! d["announce"]!.serialized()
        XCTAssertNil(NearbyDiscovery.decode(data, ownFingerprint: info.fingerprint, from: "10.0.0.2"))
        let heard = NearbyDiscovery.decode(data, ownFingerprint: "other", from: "10.0.0.2")
        XCTAssertEqual(heard?.peer.address, "10.0.0.2"); XCTAssertEqual(heard?.peer.port, 53317); XCTAssertEqual(heard?.replyNeeded, true)
        XCTAssertNil(NearbyDiscovery.decode(Data("junk".utf8), ownFingerprint: "x", from: "10.0.0.2"))
        let noPort = try! JSONValue.object(["alias": .string("A"), "fingerprint": .string("f")]).serialized()
        XCTAssertNil(NearbyDiscovery.decode(noPort, ownFingerprint: "x", from: "10.0.0.2"))
    }

    func testMarkOfTheWebMatchesNode() {
        let m = vec["motw"]!
        XCTAssertEqual(NearbyMotW.quarantineValue(now: Date(timeIntervalSince1970: m["now"]!.number! / 1000)), m["quarantine"]!.string!)
        XCTAssertEqual(NearbyMotW.zoneIdentifierContent, m["zone"]!.string!)
    }

    func testCertificateDERMatchesNode() {
        let c = vec["cert"]!
        XCTAssertEqual(NearbyCertificate.spki(fromPKCS1: hex(c["pkcs1Hex"]!.string!)), hex(c["spkiHex"]!.string!))
        let tbs = NearbyCertificate.tbs(commonName: c["commonName"]!.string!, serial: hex(c["serialHex"]!.string!),
                                        notBefore: Date(timeIntervalSince1970: c["notBeforeMs"]!.number! / 1000),
                                        notAfter: Date(timeIntervalSince1970: c["notAfterMs"]!.number! / 1000), spki: hex(c["spkiHex"]!.string!))
        XCTAssertEqual(tbs, hex(c["tbsHex"]!.string!))
        let der = NearbyCertificate.assemble(tbs: tbs, signature: hex(c["signatureHex"]!.string!))
        XCTAssertEqual(der, hex(c["derHex"]!.string!))
        XCTAssertEqual(nearbyFingerprint(ofDER: der), c["fingerprint"]!.string!)
    }
}

final class NearbyPortableTests: XCTestCase {
    func testPINIsSixDigitsAndComparisonIsExact() {
        for _ in 0..<50 { let p = NearbyPIN.generate(); XCTAssertEqual(p.count, 6); XCTAssertTrue(p.allSatisfy(\.isNumber)) }
        XCTAssertTrue(nearbyConstantTimeEqual("123456", "123456"))
        XCTAssertFalse(nearbyConstantTimeEqual("123456", "123457"))
        XCTAssertFalse(nearbyConstantTimeEqual("123456", ""))
    }

    func testBindRules() {
        XCTAssertEqual(NearbyBind.classify("192.168.1.5"), .privateLAN)
        XCTAssertEqual(NearbyBind.classify("10.1.2.3"), .privateLAN)
        XCTAssertEqual(NearbyBind.classify("172.16.0.1"), .privateLAN)
        XCTAssertNil(NearbyBind.classify("172.32.0.1"))
        XCTAssertEqual(NearbyBind.classify("169.254.3.4"), .linkLocal)
        XCTAssertEqual(NearbyBind.classify("100.64.0.9"), .tailscale)
        XCTAssertNil(NearbyBind.classify("100.128.0.1"))
        XCTAssertNil(NearbyBind.classify("8.8.8.8"))
        XCTAssertNil(NearbyBind.classify("::1"))
        XCTAssertEqual(NearbyBind.chosen(from: ["0.0.0.0", "::", "8.8.8.8", "192.168.1.5", "192.168.1.5", "100.100.1.1"]), ["192.168.1.5", "100.100.1.1"])
        XCTAssertEqual(NearbyBind.announceable(from: ["192.168.1.5", "100.100.1.1"]), ["192.168.1.5"])
    }

    func testHTTPHead() {
        let raw = "POST /api/localsend/v2/upload?sessionId=a%20b&token=x&empty= HTTP/1.1\r\nHost: x\r\nContent-Length: 12\r\n\r\nBODY"
        let d = Data(raw.utf8)
        let end = NearbyHTTPHead.headEnd(in: d)!
        XCTAssertEqual(d.count - end, 4)
        let h = NearbyHTTPHead.parse(d.prefix(end))!
        XCTAssertEqual(h.method, "POST"); XCTAssertEqual(h.path, "/api/localsend/v2/upload")
        XCTAssertEqual(h.query, ["sessionId": "a b", "token": "x", "empty": ""]); XCTAssertEqual(h.contentLength, 12)
        XCTAssertNil(NearbyHTTPHead.headEnd(in: Data("GET / HTTP/1.1\r\nHost: x\r\n".utf8)))
        XCTAssertNil(NearbyHTTPHead.parse(Data("garbage\r\n\r\n".utf8)))
        let r = String(data: NearbyHTTPHead.response(NearbyResponse(403, .object(["message": .string("Rejected")]))), encoding: .utf8)!
        XCTAssertTrue(r.hasPrefix("HTTP/1.1 403 Forbidden\r\n")); XCTAssertTrue(r.hasSuffix("{\"message\":\"Rejected\"}")); XCTAssertTrue(r.contains("Content-Length: 22"))
    }

    func testUniqueNameNeverOverwritesAndStaysInside() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("nearby-u-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let a = try NearbySafeName.uniqueURL(in: dir, name: "a.txt"); XCTAssertEqual(a.lastPathComponent, "a.txt")
        try Data("x".utf8).write(to: a)
        let b = try NearbySafeName.uniqueURL(in: dir, name: "a.txt"); XCTAssertEqual(b.lastPathComponent, "a (1).txt")
        try Data("x".utf8).write(to: b)
        XCTAssertEqual(try NearbySafeName.uniqueURL(in: dir, name: "a.txt").lastPathComponent, "a (2).txt")
        let evil = try NearbySafeName.uniqueURL(in: dir, name: "../../evil.txt")
        XCTAssertEqual(evil.deletingLastPathComponent().standardizedFileURL.path, dir.standardizedFileURL.path)
    }

    func testFaceFreeCertificateCommonNameIsRandomNoPersonalData() {
        let a = NearbyCertificate.randomCommonName(), b = NearbyCertificate.randomCommonName()
        XCTAssertTrue(a.hasPrefix("Nearby ")); XCTAssertEqual(a.count, "Nearby ".count + 8); XCTAssertNotEqual(a, b)
    }
}

// MARK: receiver + sender end to end (in-process loopback, no sockets)

final class NBox<T>: @unchecked Sendable {
    private let l = NSLock(); private var v: T
    init(_ v: T) { self.v = v }
    func with<R>(_ f: (inout T) -> R) -> R { l.lock(); defer { l.unlock() }; return f(&v) }
}

/// Feeds the sender's requests straight into a receiver, as the TLS server would (with the sender's certificate fingerprint).
private struct Loopback: NearbyTransport {
    let receiver: NearbyReceiver
    let senderFingerprint: String?
    let ip: String
    var chunk = 7

    func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse {
        let parts = pathAndQuery.split(separator: "?", maxSplits: 1).map(String.init)
        var q: [String: String] = [:]
        if parts.count > 1 { for kv in parts[1].split(separator: "&") { let p = kv.split(separator: "=", maxSplits: 1).map(String.init); q[p[0]] = p.count > 1 ? p[1].removingPercentEncoding : "" } }
        return await receiver.handle(NearbyRequest(method: method, path: parts[0], query: q, body: try body?.serialized() ?? Data(), peerFingerprint: senderFingerprint, ip: ip))
    }

    func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int {
        let parts = pathAndQuery.split(separator: "?", maxSplits: 1).map(String.init)
        var q: [String: String] = [:]
        for kv in parts[1].split(separator: "&") { let p = kv.split(separator: "=", maxSplits: 1).map(String.init); q[p[0]] = p[1].removingPercentEncoding }
        let data: Data
        switch source { case .data(_, let d): data = d; case .file(let u): data = try Data(contentsOf: u) }
        switch await receiver.beginUpload(query: q, peerFingerprint: senderFingerprint, ip: ip) {
        case .failure(let r): return r.status
        case .success(let t):
            var i = 0
            while i < data.count {
                let end = min(data.count, i + chunk)
                if let bad = await receiver.writeChunk(t, data[i..<end]) { return bad.status }
                i = end; progress(Int64(i))
            }
            return await receiver.finishUpload(t).status
        }
    }
}

final class NearbyReceiverTests: XCTestCase {
    var dir: URL!
    let myFp = String(repeating: "b", count: 64)
    let theirFp = String(repeating: "c", count: 64)

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("nearby-r-\(UUID().uuidString)")
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    struct Rig {
        var receiver: NearbyReceiver
        var offers: NBox<[NearbyOffer]>
        var events: NBox<[NearbyEvent]>
        var received: NBox<[[URL]]>
        var marked: NBox<[URL]>
        var clock: NBox<Date>
    }

    func rig(pin: String? = nil, verdict: @escaping @Sendable (NearbyOffer) async -> NearbyVerdict = { _ in .all },
             hook: Bool = true, tweak: (inout NearbyReceiverConfig) -> Void = { _ in }, trusted: Set<String> = []) -> Rig {
        let offers: NBox<[NearbyOffer]> = NBox<[NearbyOffer]>([])
        let events: NBox<[NearbyEvent]> = NBox<[NearbyEvent]>([])
        let received: NBox<[[URL]]> = NBox<[[URL]]>([])
        let marked: NBox<[URL]> = NBox<[URL]>([])
        let clock: NBox<Date> = NBox<Date>(Date(timeIntervalSince1970: 1_000_000))
        let fp: String = myFp
        var cfg = NearbyReceiverConfig(downloadsDir: dir, pin: pin)
        tweak(&cfg)
        let own: NearbyInfo = NearbyInfo(alias: "Receiver", fingerprint: fp, port: 53317)
        var incoming: (@Sendable (NearbyOffer) async -> NearbyVerdict)? = nil
        if hook {
            incoming = { (o: NearbyOffer) async -> NearbyVerdict in
                offers.with { (a: inout [NearbyOffer]) in a.append(o) }
                return await verdict(o)
            }
        }
        var h = NearbyReceiverHooks(getInfo: { own }, onIncoming: incoming)
        h.onEvent = { (e: NearbyEvent) in events.with { (a: inout [NearbyEvent]) in a.append(e) } }
        h.onReceived = { (_: String, _: String, f: [URL]) in received.with { (a: inout [[URL]]) in a.append(f) } }
        h.markFile = { (u: URL) in marked.with { (a: inout [URL]) in a.append(u) } }
        h.isTrusted = { trusted.contains($0) }
        h.now = { clock.with { $0 } }
        return Rig(receiver: NearbyReceiver(config: cfg, hooks: h), offers: offers, events: events, received: received, marked: marked, clock: clock)
    }

    func sender(_ r: Rig, fp: String? = nil, ip: String = "192.168.1.20") -> NearbySender {
        NearbySender(transport: Loopback(receiver: r.receiver, senderFingerprint: fp ?? theirFp, ip: ip),
                     myInfo: NearbyInfo(alias: "Sender", fingerprint: theirFp, port: 53317))
    }
    var peer: NearbyPeer { NearbyPeer(info: NearbyInfo(alias: "Receiver", fingerprint: myFp, port: 53317), address: "192.168.1.10") }
    func prepareBody(_ files: [NearbyFileMeta], fp: String? = nil) -> Data {
        try! NearbyPrepareUpload.build(info: NearbyInfo(alias: "Sender", fingerprint: fp ?? theirFp, port: 53317), files: files).serialized()
    }
    func req(_ path: String, _ body: Data = Data(), query: [String: String] = [:], fp: String? = nil, ip: String = "192.168.1.20", method: String = "POST") -> NearbyRequest {
        NearbyRequest(method: method, path: "\(NearbyProto.api)/\(path)", query: query, body: body, peerFingerprint: fp ?? theirFp, ip: ip)
    }
    func partFiles() -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasSuffix(".part") } }
    func saved() -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { !$0.hasSuffix(".part") }.sorted() }

    func testSendBothFilesAreSavedMarkedAndPromptSawSafeNames() async throws {
        let r = rig()
        let res = try await sender(r).send([.data(name: "../../notes.txt", Data("hello".utf8)), .data(name: "con.txt", Data("world!".utf8))], to: peer)
        XCTAssertEqual(res.sent.count, 2)
        XCTAssertEqual(saved(), ["_con.txt", "notes.txt"])
        XCTAssertEqual(try String(contentsOf: dir.appendingPathComponent("notes.txt")), "hello")
        XCTAssertEqual(r.marked.with { $0.count }, 2, "every received file is marked (quarantine / Zone.Identifier)")
        XCTAssertEqual(r.received.with { $0.count }, 1)
        XCTAssertTrue(partFiles().isEmpty)
        let offer = r.offers.with { $0[0] }
        XCTAssertEqual(offer.files.map(\.name).sorted(), ["_con.txt", "notes.txt"]); XCTAssertEqual(offer.totalSize, 11); XCTAssertEqual(offer.from.alias, "Sender")
        let sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0)
    }

    func testNothingWrittenBeforeAcceptAndDeclineIs403() async throws {
        let r = rig(verdict: { _ in
            return .none
        })
        do { _ = try await sender(r).send([.data(name: "a.txt", Data("x".utf8))], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .rejected) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.path) && !saved().isEmpty)
        XCTAssertTrue(r.events.with { $0.contains { if case .declined = $0 { return true } else { return false } } })
        let sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0)
    }

    func testNoHookDeclines() async throws {
        let r = rig(hook: false)
        do { _ = try await sender(r).send([.data(name: "a.txt", Data("x".utf8))], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .rejected) }
    }

    func testPromptTimeoutDeclines() async throws {
        let r = rig(verdict: { _ in try? await Task.sleep(nanoseconds: 3_000_000_000); return .all }, tweak: { $0.promptTimeout = 0.15 })
        do { _ = try await sender(r).send([.data(name: "a.txt", Data("x".utf8))], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .rejected) }
        XCTAssertTrue(saved().isEmpty)
    }

    func testAcceptSubsetOnlyTokensForAccepted() async throws {
        let r = rig(verdict: { o in .some([o.files.first { $0.name == "b.txt" }!.id]) })
        let res = try await sender(r).send([.data(name: "a.txt", Data("aaa".utf8)), .data(name: "b.txt", Data("bbb".utf8))], to: peer)
        XCTAssertEqual(res.sent, ["b.txt"]); XCTAssertEqual(res.skipped, ["a.txt"]); XCTAssertEqual(saved(), ["b.txt"])
    }

    func testDuplicateNamesNeverOverwrite() async throws {
        let r = rig()
        _ = try await sender(r).send([.data(name: "a.txt", Data("one".utf8))], to: peer)
        _ = try await sender(r).send([.data(name: "a.txt", Data("two".utf8))], to: peer)
        XCTAssertEqual(saved(), ["a (1).txt", "a.txt"])
        XCTAssertEqual(try String(contentsOf: dir.appendingPathComponent("a.txt")), "one")
    }

    func testPINRequiredWrongRightAndTrustedSkips() async throws {
        let r = rig(pin: "246810", trusted: [theirFp])
        // trusted device: no PIN needed
        _ = try await sender(r).send([.data(name: "t.txt", Data("x".utf8))], to: peer)
        let r2 = rig(pin: "246810")
        do { _ = try await sender(r2).send([.data(name: "a.txt", Data("x".utf8))], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .pinRequiredOrInvalid) }
        do { _ = try await sender(r2).send([.data(name: "a.txt", Data("x".utf8))], to: peer, pin: "000000"); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .pinRequiredOrInvalid) }
        let res = try await sender(r2).send([.data(name: "a.txt", Data("x".utf8))], to: peer, pin: "246810")
        XCTAssertEqual(res.sent, ["a.txt"])
        let sc = r2.offers.with { $0.count }; XCTAssertEqual(sc, 1, "the prompt is only reached after a correct PIN")
    }

    func testPINLockoutAfterFiveFailuresThenExpires() async throws {
        let r = rig(pin: "246810")
        let body = prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)])
        for _ in 0..<5 { let x = await r.receiver.handle(req("prepare-upload", body, query: ["pin": "1"])); XCTAssertEqual(x.status, 401) }
        let locked = await r.receiver.handle(req("prepare-upload", body, query: ["pin": "246810"])); XCTAssertEqual(locked.status, 429)
        let other = await r.receiver.handle(req("prepare-upload", body, query: ["pin": "1"], ip: "192.168.1.99")); XCTAssertEqual(other.status, 401, "lockout is per address")
        r.clock.with { $0 = $0.addingTimeInterval(61) }
        let after = await r.receiver.handle(req("prepare-upload", body, query: ["pin": "246810"])); XCTAssertEqual(after.status, 200)
    }

    func testMutualTLSAndIdentityBinding() async throws {
        let r = rig()
        let body = prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)])
        // no client certificate
        let none = await r.receiver.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/prepare-upload", body: body, peerFingerprint: nil, ip: "192.168.1.20"))
        XCTAssertEqual(none.status, 403)
        let cancel = await r.receiver.handle(NearbyRequest(method: "POST", path: "\(NearbyProto.api)/cancel", query: ["sessionId": "x"], peerFingerprint: nil, ip: "192.168.1.20"))
        XCTAssertEqual(cancel.status, 403)
        let up = await r.receiver.beginUpload(query: ["sessionId": "a", "fileId": "b", "token": "c"], peerFingerprint: nil, ip: "192.168.1.20")
        if case .success = up { XCTFail() } else if case .failure(let f) = up { XCTAssertEqual(f.status, 403) }
        // claimed fingerprint differs from the presented certificate
        let spoof = await r.receiver.handle(req("prepare-upload", prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)], fp: String(repeating: "d", count: 64))))
        XCTAssertEqual(spoof.status, 403)
        // register only lists a peer that proves its fingerprint
        let listed = NBox<[String]>([])
        var h = NearbyReceiverHooks(getInfo: { NearbyInfo(alias: "R", fingerprint: self.myFp, port: 1) })
        h.onPeerSeen = { i, _ in listed.with { $0.append(i.alias) } }
        let rr = NearbyReceiver(config: NearbyReceiverConfig(downloadsDir: dir), hooks: h)
        let info = try NearbyInfo(alias: "Them", fingerprint: theirFp, port: 53317).json().serialized()
        _ = await rr.handle(req("register", info, fp: String(repeating: "e", count: 64)))
        XCTAssertEqual(listed.with { $0 }, [])
        let ok = await rr.handle(req("register", info)); XCTAssertEqual(ok.status, 200); XCTAssertEqual(ok.json?["fingerprint"]?.string, myFp)
        XCTAssertEqual(listed.with { $0 }, ["Them"])
    }

    func testInfoEndpointOmitsPortAndProtocol() async {
        let r = rig()
        let x = await r.receiver.handle(req("info", method: "GET"))
        XCTAssertEqual(x.status, 200); XCTAssertNil(x.json?["port"]); XCTAssertNil(x.json?["protocol"]); XCTAssertEqual(x.json?["alias"]?.string, "Receiver")
        let nf = await r.receiver.handle(req("nope", method: "GET")); XCTAssertEqual(nf.status, 404)
    }

    func testOneSessionPerPeerAndSessionCap() async throws {
        let gate = NBox<Bool>(false)
        let r = rig(verdict: { _ in while !gate.with({ $0 }) { try? await Task.sleep(nanoseconds: 5_000_000) }; return .all }, tweak: { $0.maxSessions = 2 })
        let body = prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)])
        let first = Task { await r.receiver.handle(self.req("prepare-upload", body)) }
        try await Task.sleep(nanoseconds: 100_000_000)
        let second = await r.receiver.handle(req("prepare-upload", body)); XCTAssertEqual(second.status, 409, "one session per peer")
        let fpB = String(repeating: "5", count: 64), fpC = String(repeating: "6", count: 64)
        let t2 = Task { await r.receiver.handle(self.req("prepare-upload", self.prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)], fp: fpB), fp: fpB, ip: "192.168.1.21")) }
        try await Task.sleep(nanoseconds: 100_000_000)
        let third = await r.receiver.handle(req("prepare-upload", prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)], fp: fpC), fp: fpC, ip: "192.168.1.22"))
        XCTAssertEqual(third.status, 429, "session cap")
        gate.with { $0 = true }
        let a = await first.value, b = await t2.value
        XCTAssertEqual(a.status, 200); XCTAssertEqual(b.status, 200)
    }

    func testSizeLimits() async {
        let r = rig(tweak: { $0.maxFileSize = 10; $0.maxTotalSize = 15; $0.maxFiles = 2 })
        let big = await r.receiver.handle(req("prepare-upload", prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 11)]))); XCTAssertEqual(big.status, 403)
        let total = await r.receiver.handle(req("prepare-upload", prepareBody([NearbyFileMeta(id: "a", fileName: "a", size: 8), NearbyFileMeta(id: "b", fileName: "b", size: 8)]))); XCTAssertEqual(total.status, 403)
        let many = await r.receiver.handle(req("prepare-upload", prepareBody((0..<3).map { NearbyFileMeta(id: "\($0)", fileName: "f\($0)", size: 1) }))); XCTAssertEqual(many.status, 400)
        let bad = await r.receiver.handle(req("prepare-upload", Data("{".utf8))); XCTAssertEqual(bad.status, 400)
    }

    private func accepted(_ r: Rig, _ meta: NearbyFileMeta) async -> (sid: String, token: String)? {
        let x = await r.receiver.handle(req("prepare-upload", prepareBody([meta])))
        guard x.status == 200, let sid = x.json?["sessionId"]?.string, let t = x.json?["files"]?[meta.id]?.string else { return nil }
        return (sid, t)
    }

    func testUploadSizeAndChecksumErrorsRemovePartialFiles() async throws {
        let r = rig()
        // more bytes than declared -> 413
        var (sid, tok) = await accepted(r, NearbyFileMeta(id: "f", fileName: "a.txt", size: 3))!
        var t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "f", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        XCTAssertEqual(partFiles().count, 1)
        let over = await r.receiver.writeChunk(t, Data("abcd".utf8)); XCTAssertEqual(over?.status, 413); XCTAssertTrue(partFiles().isEmpty)
        // fewer bytes -> 400 (the file stays offered, so the sender can retry)
        t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "f", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        _ = await r.receiver.writeChunk(t, Data("ab".utf8))
        let short = await r.receiver.finishUpload(t); XCTAssertEqual(short.status, 400); XCTAssertTrue(partFiles().isEmpty)
        // retry works
        t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "f", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        _ = await r.receiver.writeChunk(t, Data("abc".utf8)); let ok = await r.receiver.finishUpload(t); XCTAssertEqual(ok.status, 200)
        XCTAssertEqual(saved(), ["a.txt"])
        // checksum mismatch -> 422
        (sid, tok) = await accepted(r, NearbyFileMeta(id: "g", fileName: "b.txt", size: 3, sha256: String(repeating: "0", count: 64)))!
        t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "g", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        _ = await r.receiver.writeChunk(t, Data("abc".utf8)); let bad = await r.receiver.finishUpload(t); XCTAssertEqual(bad.status, 422)
        XCTAssertEqual(saved(), ["a.txt"]); XCTAssertTrue(partFiles().isEmpty)
    }

    func testUploadNeedsTheRightTokenAddressAndCertificate() async throws {
        let r = rig()
        let (sid, tok) = await accepted(r, NearbyFileMeta(id: "f", fileName: "a.txt", size: 3))!
        func status(_ q: [String: String], fp: String? = nil, ip: String = "192.168.1.20") async -> Int {
            switch await r.receiver.beginUpload(query: q, peerFingerprint: fp ?? theirFp, ip: ip) { case .success: return 200; case .failure(let f): return f.status }
        }
        let good = ["sessionId": sid, "fileId": "f", "token": tok]
        let s1 = await status(good.merging(["token": "nope"]) { $1 }); XCTAssertEqual(s1, 403)
        let s2 = await status(good, ip: "192.168.1.77"); XCTAssertEqual(s2, 403)
        let s3 = await status(good, fp: String(repeating: "9", count: 64)); XCTAssertEqual(s3, 403, "a token only works with the certificate that opened the session")
        let s4 = await status(["sessionId": sid]); XCTAssertEqual(s4, 400)
        let s5 = await status(good.merging(["fileId": "zzz"]) { $1 }); XCTAssertEqual(s5, 403)
        let s6 = await status(good); XCTAssertEqual(s6, 200)
        let s7 = await status(good); XCTAssertEqual(s7, 409, "already receiving")
    }

    func testCancelFreesSessionAndDeletesPartials() async throws {
        let r = rig()
        let (sid, tok) = await accepted(r, NearbyFileMeta(id: "f", fileName: "a.txt", size: 10))!
        let t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "f", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        _ = await r.receiver.writeChunk(t, Data("abc".utf8))
        XCTAssertEqual(partFiles().count, 1)
        let wrong = await r.receiver.handle(req("cancel", query: ["sessionId": sid], ip: "192.168.1.99")); XCTAssertEqual(wrong.status, 403)
        let c = await r.receiver.handle(req("cancel", query: ["sessionId": sid])); XCTAssertEqual(c.status, 200)
        XCTAssertTrue(partFiles().isEmpty); let sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0)
        // the peer may start a new session right away
        let again = await accepted(r, NearbyFileMeta(id: "f", fileName: "a.txt", size: 1)); XCTAssertNotNil(again)
    }

    func testSenderFailureSendsCancelAndReceiverCleansUp() async throws {
        let r = rig()
        struct Failing: NearbyTransport {
            let inner: Loopback
            func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse { try await inner.request(to: peer, method: method, pathAndQuery: pathAndQuery, body: body) }
            func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int { throw NearbyError.cancelled }
        }
        let s = NearbySender(transport: Failing(inner: Loopback(receiver: r.receiver, senderFingerprint: theirFp, ip: "192.168.1.20")), myInfo: NearbyInfo(alias: "Sender", fingerprint: theirFp, port: 1))
        do { _ = try await s.send([.data(name: "a.txt", Data("x".utf8))], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .cancelled) }
        let sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0)
        XCTAssertTrue(r.events.with { $0.contains { if case .cancelled = $0 { return true } else { return false } } })
    }

    func testIdleSessionsAreDropped() async throws {
        let r = rig()
        let (sid, tok) = await accepted(r, NearbyFileMeta(id: "f", fileName: "a.txt", size: 5))!
        let t = try await r.receiver.beginUpload(query: ["sessionId": sid, "fileId": "f", "token": tok], peerFingerprint: theirFp, ip: "192.168.1.20").get()
        _ = await r.receiver.writeChunk(t, Data("ab".utf8))
        r.clock.with { $0 = $0.addingTimeInterval(299) }; await r.receiver.sweep()
        var sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 1)
        r.clock.with { $0 = $0.addingTimeInterval(2) }; await r.receiver.sweep()
        sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0); XCTAssertTrue(partFiles().isEmpty)
    }

    func testAbandonedOfferFreesSession() async throws {
        let gate = NBox<Bool>(false)
        let r = rig(verdict: { _ in while !gate.with({ $0 }) { try? await Task.sleep(nanoseconds: 5_000_000) }; return .all })
        let sid = NBox<String?>(nil)
        let body = prepareBody([NearbyFileMeta(id: "f", fileName: "a", size: 1)])
        let t = Task { await r.receiver.handle(self.req("prepare-upload", body), onSession: { s in sid.with { $0 = s } }) }
        try await Task.sleep(nanoseconds: 100_000_000)
        await r.receiver.abandonOffer(sessionId: sid.with { $0 }!)
        gate.with { $0 = true }
        let x = await t.value; XCTAssertEqual(x.status, 499)
        let sc = await r.receiver.sessionCount; XCTAssertEqual(sc, 0)
    }

    func testSendFromFileOnDiskAndProgress() async throws {
        let r = rig()
        let src = FileManager.default.temporaryDirectory.appendingPathComponent("src-\(UUID().uuidString).bin")
        defer { try? FileManager.default.removeItem(at: src) }
        let payload = Data((0..<100_000).map { UInt8($0 % 251) })
        try payload.write(to: src)
        let seen = NBox<Int64>(0)
        var s = sender(r); s = NearbySender(transport: Loopback(receiver: r.receiver, senderFingerprint: theirFp, ip: "192.168.1.20", chunk: 4096), myInfo: s.myInfo)
        let res = try await s.send([.file(src)], to: peer, onProgress: { p in seen.with { $0 = max($0, p.bytes) } })
        XCTAssertEqual(res.sent.count, 1); XCTAssertEqual(seen.with { $0 }, 100_000)
        let got = try Data(contentsOf: dir.appendingPathComponent(src.lastPathComponent))
        XCTAssertEqual(got, payload)
        let nofile = NearbyFileSource.file(dir.appendingPathComponent("missing.bin"))
        do { _ = try await s.send([nofile], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .notAFile("missing.bin")) }
        do { _ = try await s.send([], to: peer); XCTFail() } catch { XCTAssertEqual(error as? NearbyError, .noFiles) }
    }
}
