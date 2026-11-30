// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Transport-independent receiver for Nearby share (spec/nearby.md "Security defaults" + "Behaviour").
/// The TLS layer (Network.framework on Apple) feeds it requests together with the SHA-256 fingerprint of the client
/// certificate the peer presented. Everything below is pure logic and is tested on Windows.
public struct NearbyRequest: Sendable {
    public var method: String
    public var path: String
    public var query: [String: String]
    public var body: Data
    public var peerFingerprint: String?   // fingerprint of the client certificate from the TLS handshake (nil = none)
    public var ip: String
    public init(method: String, path: String, query: [String: String] = [:], body: Data = Data(), peerFingerprint: String? = nil, ip: String) {
        self.method = method; self.path = path; self.query = query; self.body = body; self.peerFingerprint = peerFingerprint; self.ip = ip
    }
}

public struct NearbyResponse: Error, Equatable, Sendable {
    public var status: Int
    public var json: JSONValue?
    public init(_ status: Int, _ json: JSONValue? = nil) { self.status = status; self.json = json }
    static func msg(_ status: Int, _ m: String) -> NearbyResponse { NearbyResponse(status, .object(["message": .string(m)])) }
}

public struct NearbyOffer: Equatable, Sendable {
    public struct Sender: Equatable, Sendable {
        public var alias: String, deviceModel: String?, deviceType: String, fingerprint: String, address: String, trusted: Bool
    }
    public struct File: Equatable, Sendable { public var id: String, name: String, size: Int64, type: String }
    public var sessionId: String
    public var from: Sender
    public var files: [File]
    public var totalSize: Int64
}

/// The accept prompt answer: everything, nothing, or a subset of file ids.
public enum NearbyVerdict: Sendable { case all, none, some([String]) }

public struct NearbyProgress: Equatable, Sendable {
    public var sessionId: String, fileId: String, fileName: String, bytes: Int64, total: Int64, peer: String, done: Bool
}

public enum NearbyEvent: Equatable, Sendable {
    case accepted(sessionId: String, files: Int)
    case declined(sessionId: String)
    case cancelled(sessionId: String)
    case sessionTimeout(sessionId: String)
    case offerAbandoned(sessionId: String)
    case closed(sessionId: String)
    case received(sessionId: String, files: Int)
    case peerRegistered(alias: String, address: String)
}

public struct NearbyReceiverConfig: Sendable {
    public var downloadsDir: URL
    /// nil = no PIN. Unknown devices must send it as `?pin=`; own paired devices (isTrusted) skip it.
    public var pin: String?
    public var maxFileSize: Int64 = 4096 * 1024 * 1024
    public var maxTotalSize: Int64 = 16384 * 1024 * 1024
    public var maxFiles = 500
    public var promptTimeout: TimeInterval = 60
    public var sessionIdle: TimeInterval = 5 * 60
    public var maxSessions = 4
    /// Mutual TLS: requests without a client certificate get 403. Switch off only in tests.
    public var requireClientCertificate = true
    public var pinMaxFailures = 5
    public var pinLockout: TimeInterval = 60
    public init(downloadsDir: URL, pin: String? = nil) { self.downloadsDir = downloadsDir; self.pin = pin }
}

public struct NearbyReceiverHooks: Sendable {
    public var getInfo: @Sendable () -> NearbyInfo
    /// The accept prompt. No hook, or no answer within promptTimeout, means decline (403). Nothing is written before accept.
    public var onIncoming: (@Sendable (NearbyOffer) async -> NearbyVerdict)?
    public var onProgress: @Sendable (NearbyProgress) -> Void = { _ in }
    public var onReceived: @Sendable (_ sessionId: String, _ from: String, _ files: [URL]) -> Void = { _, _, _ in }
    public var onPeerSeen: @Sendable (NearbyInfo, _ address: String) -> Void = { _, _ in }
    public var onEvent: @Sendable (NearbyEvent) -> Void = { _ in }
    public var isTrusted: @Sendable (String) -> Bool = { _ in false }
    public var markFile: @Sendable (URL) -> Void = { _ = NearbyMotW.markReceived($0) }
    public var now: @Sendable () -> Date = { Date() }
    public init(getInfo: @escaping @Sendable () -> NearbyInfo, onIncoming: (@Sendable (NearbyOffer) async -> NearbyVerdict)? = nil) {
        self.getInfo = getInfo; self.onIncoming = onIncoming
    }
}

public struct NearbyUploadTicket: Equatable, Sendable { public var sessionId: String, fileId: String }

public actor NearbyReceiver {
    enum FileStatus { case offered, accepted, receiving, done }
    final class FileState {
        var meta: NearbyFileMeta
        let token = NearbyProto.randomId()
        var status = FileStatus.offered
        var part: URL?
        var handle: FileHandle?
        var hasher = SHA256()
        var received: Int64 = 0
        var finalURL: URL?
        init(_ m: NearbyFileMeta) { meta = m }
    }
    final class Session {
        let id = NearbyProto.randomId()
        let ip: String, peerKey: String, fp: String?, trusted: Bool, sender: NearbyInfo
        var files: [String: FileState] = [:]
        var order: [String] = []
        var pending = true, closed = false, aborted = false
        var lastTouch: Date
        init(ip: String, peerKey: String, fp: String?, trusted: Bool, sender: NearbyInfo, now: Date) {
            self.ip = ip; self.peerKey = peerKey; self.fp = fp; self.trusted = trusted; self.sender = sender; lastTouch = now
        }
    }

    public let config: NearbyReceiverConfig
    var hooks: NearbyReceiverHooks
    private var sessions: [String: Session] = [:]
    private var pinFails: [String: (n: Int, until: Date)] = [:]

    public init(config: NearbyReceiverConfig, hooks: NearbyReceiverHooks) { self.config = config; self.hooks = hooks }

    public var sessionCount: Int { sessions.count }

    /// Set by shutdown(): every request gets 503 and no session or prompt is created, until resume().
    private var stopped = false
    public var isStopped: Bool { stopped }
    /// The service stopped: close every session and refuse everything (late connections must not create prompts).
    public func shutdown() { stopped = true; closeAll() }
    public func resume() { stopped = false }

    // MARK: session housekeeping

    private func drop(_ s: Session, _ reason: NearbyEvent? = nil) {
        if s.closed { return }
        s.closed = true
        for f in s.files.values {
            try? f.handle?.close(); f.handle = nil
            if let p = f.part, f.status != .done { try? FileManager.default.removeItem(at: p) }
        }
        sessions[s.id] = nil
        if let r = reason { hooks.onEvent(r) }
    }

    /// Drop sessions that have been idle longer than `sessionIdle`. Called on every request; the server may also call it on a timer.
    public func sweep() {
        let t = hooks.now()
        for s in Array(sessions.values) where t.timeIntervalSince(s.lastTouch) > config.sessionIdle { drop(s, .sessionTimeout(sessionId: s.id)) }
    }

    public func closeAll() { for s in Array(sessions.values) { drop(s, .closed(sessionId: s.id)) } }

    /// The connection that carried a still-pending prepare-upload went away before the owner answered.
    public func abandonOffer(sessionId: String) {
        if let s = sessions[sessionId], s.pending { s.aborted = true; drop(s, .offerAbandoned(sessionId: sessionId)) }
    }

    private func touch(_ s: Session) { s.lastTouch = hooks.now() }

    // MARK: JSON endpoints

    private func requirePeer(_ r: NearbyRequest) -> (ok: Bool, fp: String?) {
        if !config.requireClientCertificate { return (true, r.peerFingerprint) }
        guard let fp = r.peerFingerprint, !fp.isEmpty else { return (false, nil) }
        return (true, fp)
    }

    /// info, register, prepare-upload and cancel. `upload` goes through beginUpload / write / finishUpload.
    /// `onSession` is told the session id as soon as an offer is pending, so the transport can call abandonOffer if the connection drops.
    public func handle(_ r: NearbyRequest, onSession: (@Sendable (String) -> Void)? = nil) async -> NearbyResponse {
        if stopped { return .msg(503, "Not receiving") }
        sweep()
        let base = NearbyProto.api
        if r.method == "GET" && r.path == "\(base)/info" {
            guard case .object(var o) = hooks.getInfo().json() else { return NearbyResponse(500) }
            o["port"] = nil; o["protocol"] = nil
            return NearbyResponse(200, .object(o))
        }
        if r.method == "POST" && r.path == "\(base)/register" {
            guard r.body.count <= 1024 * 1024, let info = NearbyInfo.parse(try? JSONValue.parse(r.body)) else { return .msg(400, "Invalid body") }
            let own = hooks.getInfo()
            let proven = !config.requireClientCertificate || (r.peerFingerprint.map { nearbyNormFingerprint($0) == nearbyNormFingerprint(info.fingerprint) } ?? false)
            if info.fingerprint != own.fingerprint && proven { hooks.onPeerSeen(info, r.ip) }
            hooks.onEvent(.peerRegistered(alias: info.alias, address: r.ip))
            return NearbyResponse(200, own.json())
        }
        if r.method == "POST" && r.path == "\(base)/prepare-upload" { return await prepare(r, onSession: onSession) }
        if r.method == "POST" && r.path == "\(base)/cancel" {
            let p = requirePeer(r)
            if !p.ok { return .msg(403, "Client certificate required") }
            guard let id = r.query["sessionId"], let s = sessions[id], s.ip == r.ip, s.fp == nil || s.fp == p.fp else { return .msg(403, "Invalid session") }
            drop(s, .cancelled(sessionId: id))
            return NearbyResponse(200)
        }
        return .msg(404, "Not found")
    }

    private func prepare(_ r: NearbyRequest, onSession: (@Sendable (String) -> Void)?) async -> NearbyResponse {
        let p = requirePeer(r)
        if !p.ok { return .msg(403, "Client certificate required") }
        let peerFp = p.fp
        let trusted = peerFp.map { hooks.isTrusted($0) } ?? false
        let now = hooks.now()
        if let pin = config.pin, !trusted {
            if let f = pinFails[r.ip], f.n >= config.pinMaxFailures, now < f.until { return .msg(429, "Too many requests") }
            let given = r.query["pin"]
            if given == nil || !nearbyConstantTimeEqual(given!, pin) {
                var f = pinFails[r.ip].flatMap { now < $0.until ? $0 : nil } ?? (n: 0, until: now)
                f.n += 1; f.until = now.addingTimeInterval(config.pinLockout); pinFails[r.ip] = f
                return .msg(401, given == nil ? "PIN required" : "Invalid PIN")
            }
            pinFails[r.ip] = nil
        }
        guard r.body.count <= 4 * 1024 * 1024, let parsed = NearbyPrepareUpload.parse(try? JSONValue.parse(r.body), maxFiles: config.maxFiles) else { return .msg(400, "Invalid body") }
        // the claimed identity must be the presented certificate (no alias or fingerprint spoofing)
        if let fp = peerFp, nearbyNormFingerprint(parsed.info.fingerprint) != nearbyNormFingerprint(fp) { return .msg(403, "Fingerprint does not match certificate") }
        let peerKey = peerFp ?? r.ip
        if sessions.values.contains(where: { $0.peerKey == peerKey }) { return .msg(409, "Blocked by another session") }
        if sessions.count >= config.maxSessions { return .msg(429, "Too many requests") }
        let total = parsed.files.reduce(Int64(0)) { $0 + $1.size }
        if parsed.files.contains(where: { $0.size > config.maxFileSize }) || total > config.maxTotalSize { return .msg(403, "Rejected: too large") }

        let s = Session(ip: r.ip, peerKey: peerKey, fp: peerFp, trusted: trusted, sender: parsed.info, now: now)
        sessions[s.id] = s
        for f in parsed.files { s.files[f.id] = FileState(f); s.order.append(f.id) }
        hooks.onPeerSeen(parsed.info, r.ip)
        onSession?(s.id)

        var verdict = NearbyVerdict.none
        if let hook = hooks.onIncoming {
            let offer = NearbyOffer(
                sessionId: s.id,
                from: .init(alias: parsed.info.alias, deviceModel: parsed.info.deviceModel, deviceType: parsed.info.deviceType,
                            fingerprint: parsed.info.fingerprint, address: r.ip, trusted: trusted),
                files: parsed.files.map { .init(id: $0.id, name: NearbySafeName.sanitize($0.fileName), size: $0.size, type: $0.fileType) },
                totalSize: total)
            verdict = await Self.race(timeout: config.promptTimeout, hook, offer)
        }
        s.pending = false
        if stopped { drop(s); return .msg(503, "Not receiving") }
        if s.aborted || s.closed { return .msg(499, "Offer abandoned") }
        let accepted: [String]
        switch verdict {
        case .all: accepted = s.order
        case .some(let ids): accepted = ids.filter { s.files[$0] != nil }
        case .none: accepted = []
        }
        if accepted.isEmpty { drop(s, .declined(sessionId: s.id)); return .msg(403, "Rejected") }
        var tokens: [String: JSONValue] = [:]
        for id in s.order {
            if accepted.contains(id), let f = s.files[id] { f.status = .accepted; tokens[id] = .string(f.token) } else { s.files[id] = nil }
        }
        s.order = s.order.filter { s.files[$0] != nil }
        touch(s)
        hooks.onEvent(.accepted(sessionId: s.id, files: accepted.count))
        return NearbyResponse(200, .object(["sessionId": .string(s.id), "files": .object(tokens)]))
    }

    /// Prompt with a deadline. The hook may ignore cancellation, so this does not wait for it after the deadline.
    static func race(timeout: TimeInterval, _ hook: @escaping @Sendable (NearbyOffer) async -> NearbyVerdict, _ offer: NearbyOffer) async -> NearbyVerdict {
        await withCheckedContinuation { (c: CheckedContinuation<NearbyVerdict, Never>) in
            let once = Once(c)
            Task { once.resolve(await hook(offer)) }
            Task { try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000)); once.resolve(.none) }
        }
    }
    final class Once: @unchecked Sendable {
        private let lock = NSLock(); private var c: CheckedContinuation<NearbyVerdict, Never>?
        init(_ c: CheckedContinuation<NearbyVerdict, Never>) { self.c = c }
        func resolve(_ v: NearbyVerdict) { lock.lock(); let x = c; c = nil; lock.unlock(); x?.resume(returning: v) }
    }

    // MARK: upload (streamed)

    /// Check the token and open the partial file. On failure the response to send is returned.
    public func beginUpload(query: [String: String], peerFingerprint: String?, ip: String) -> Result<NearbyUploadTicket, NearbyResponse> {
        if stopped { return .failure(.msg(503, "Not receiving")) }
        sweep()
        guard let sid = query["sessionId"], let fid = query["fileId"], let token = query["token"] else { return .failure(.msg(400, "Missing parameters")) }
        let probe = NearbyRequest(method: "POST", path: "", peerFingerprint: peerFingerprint, ip: ip)
        let p = requirePeer(probe)
        if !p.ok { return .failure(.msg(403, "Client certificate required")) }
        guard let s = sessions[sid], !s.pending, let f = s.files[fid], nearbyConstantTimeEqual(token, f.token), s.ip == ip, s.fp == nil || s.fp == p.fp else {
            return .failure(.msg(403, "Invalid token or IP address"))
        }
        if f.status != .accepted { return .failure(.msg(409, "Blocked by another session")) }
        do {
            try FileManager.default.createDirectory(at: config.downloadsDir, withIntermediateDirectories: true)
            let rand = String(NearbyProto.randomId(bytes: 4))
            let part = config.downloadsDir.appendingPathComponent(".nearby-\(s.id.prefix(8))-\(rand).part")
            guard FileManager.default.createFile(atPath: part.path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw CocoaError(.fileWriteUnknown) }
            f.handle = try FileHandle(forWritingTo: part)
            f.part = part
        } catch { return .failure(.msg(500, "Unknown error by receiver")) }
        f.status = .receiving; f.received = 0; f.hasher = SHA256()
        touch(s)
        return .success(NearbyUploadTicket(sessionId: sid, fileId: fid))
    }

    private func discardPart(_ f: FileState) {
        try? f.handle?.close(); f.handle = nil
        if let p = f.part { try? FileManager.default.removeItem(at: p) }
        f.part = nil; f.status = .accepted; f.received = 0
    }

    /// Append a chunk. Returns an error response to send when the upload must stop (more bytes than declared: 413).
    public func writeChunk(_ t: NearbyUploadTicket, _ data: Data) -> NearbyResponse? {
        guard let s = sessions[t.sessionId], let f = s.files[t.fileId], f.status == .receiving else { return .msg(409, "Blocked by another session") }
        let next = f.received + Int64(data.count)
        if next > f.meta.size { discardPart(f); return .msg(413, "Size exceeded") }
        do { try f.handle?.write(contentsOf: data) } catch { discardPart(f); return .msg(500, "Unknown error by receiver") }
        f.hasher.update(data: data)
        f.received = next
        touch(s)
        hooks.onProgress(.init(sessionId: s.id, fileId: f.meta.id, fileName: NearbySafeName.sanitize(f.meta.fileName), bytes: next, total: f.meta.size, peer: s.sender.alias, done: false))
        return nil
    }

    /// The connection ended without a complete body.
    public func abortUpload(_ t: NearbyUploadTicket) {
        if let f = sessions[t.sessionId]?.files[t.fileId], f.status == .receiving { discardPart(f) }
    }

    /// All bytes arrived: verify size and checksum, move to a unique safe name, quarantine-mark it.
    public func finishUpload(_ t: NearbyUploadTicket) -> NearbyResponse {
        guard let s = sessions[t.sessionId], let f = s.files[t.fileId], f.status == .receiving, let part = f.part else { return .msg(409, "Blocked by another session") }
        if f.received != f.meta.size { discardPart(f); return .msg(400, "Size mismatch") }
        let digest = f.hasher.finalize().map { NearbyProto.hex2($0) }.joined()
        if let want = f.meta.sha256, want != digest { discardPart(f); return .msg(422, "Checksum mismatch") }
        try? f.handle?.close(); f.handle = nil
        do {
            let final = try NearbySafeName.uniqueURL(in: config.downloadsDir, name: f.meta.fileName)
            try FileManager.default.moveItem(at: part, to: final)
            f.finalURL = final
        } catch { discardPart(f); return .msg(500, "Unknown error by receiver") }
        hooks.markFile(f.finalURL!)
        f.status = .done; f.part = nil
        hooks.onProgress(.init(sessionId: s.id, fileId: f.meta.id, fileName: f.finalURL!.lastPathComponent, bytes: f.meta.size, total: f.meta.size, peer: s.sender.alias, done: true))
        if s.files.values.allSatisfy({ $0.status == .done }) {
            let saved = s.order.compactMap { s.files[$0]?.finalURL }
            let from = s.sender.alias, sid = s.id
            drop(s)
            hooks.onEvent(.received(sessionId: sid, files: saved.count))
            hooks.onReceived(sid, from, saved)
        }
        return NearbyResponse(200)
    }
}
