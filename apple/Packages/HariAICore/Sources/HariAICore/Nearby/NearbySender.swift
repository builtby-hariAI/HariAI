// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// A device we can send to: its info plus where to reach it.
public struct NearbyPeer: Equatable, Sendable {
    public var info: NearbyInfo
    public var address: String
    public var port: Int
    /// Check the peer's TLS certificate against info.fingerprint. Off only for register probes of typed addresses, where it is unknown.
    public var verifyFingerprint = true
    public init(info: NearbyInfo, address: String, port: Int? = nil, verifyFingerprint: Bool = true) {
        self.info = info; self.address = address; self.port = port ?? info.port ?? NearbyProto.defaultPort; self.verifyFingerprint = verifyFingerprint
    }
    public var proto: String { info.proto }
    public var fingerprint: String { info.fingerprint }
}

public enum NearbyFileSource: Sendable {
    case file(URL)
    case data(name: String, Data)
}

public enum NearbyError: Error, Equatable, Sendable {
    case noFiles
    case notAFile(String)
    case pinRequiredOrInvalid   // 401
    case rejected               // 403
    case busy                   // 409
    case tooManyRequests        // 429
    case invalidBody            // 400
    case checksumMismatch       // 422
    case fingerprintMismatch    // the peer's certificate is not the fingerprint we know
    case http(Int)
    case uploadFailed(Int)
    case cancelled
    case listenFailed(String)   // the HTTPS listener did not reach ready (port in use, no address, timeout)
    case badAddress(String)     // typed host[:port] did not parse

    static func fromPrepare(_ status: Int) -> NearbyError {
        switch status {
        case 401: return .pinRequiredOrInvalid; case 403: return .rejected; case 409: return .busy
        case 429: return .tooManyRequests; case 400: return .invalidBody; default: return .http(status)
        }
    }
}

/// What the sender needs from the network layer. Apple: URLSession with mutual TLS pinned to the peer fingerprint.
/// Tests: an in-process loopback straight into NearbyReceiver.
public protocol NearbyTransport: Sendable {
    /// JSON request. `pathAndQuery` includes the query string. No timeout is applied to prepare-upload (the owner may be deciding).
    func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse
    /// Stream one file as the request body (content-length = size). Returns the status code.
    func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int
}

public struct NearbySendResult: Equatable, Sendable {
    public var sessionId: String?
    public var sent: [String]
    public var skipped: [String]
    public var nothingToDo = false
}

public struct NearbySender: Sendable {
    public let transport: NearbyTransport
    public let myInfo: NearbyInfo
    public init(transport: NearbyTransport, myInfo: NearbyInfo) { self.transport = transport; self.myInfo = myInfo }

    static func describe(_ s: NearbyFileSource) throws -> (name: String, size: Int64) {
        switch s {
        case .data(let n, let d): return (n, Int64(d.count))
        case .file(let u):
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue else { throw NearbyError.notAFile(u.lastPathComponent) }
            let size = (try FileManager.default.attributesOfItem(atPath: u.path)[.size] as? NSNumber)?.int64Value ?? 0
            return (u.lastPathComponent, size)
        }
    }

    static func sha256(_ s: NearbyFileSource) throws -> String {
        var h = SHA256()
        switch s {
        case .data(_, let d): h.update(data: d)
        case .file(let u):
            let fh = try FileHandle(forReadingFrom: u); defer { try? fh.close() }
            while let c = try fh.read(upToCount: 1 << 20), !c.isEmpty { h.update(data: c) }
        }
        return h.finalize().map { NearbyProto.hex2($0) }.joined()
    }

    public func send(_ items: [NearbyFileSource], to peer: NearbyPeer, pin: String? = nil,
                     onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in }) async throws -> NearbySendResult {
        if items.isEmpty { throw NearbyError.noFiles }
        var meta: [(src: NearbyFileSource, m: NearbyFileMeta)] = []
        for it in items {
            let d = try Self.describe(it)
            meta.append((it, NearbyFileMeta(id: NearbyProto.randomId(bytes: 8), fileName: d.name, size: d.size, fileType: NearbyProto.mimeFor(d.name), sha256: try Self.sha256(it))))
        }
        var q = "\(NearbyProto.api)/prepare-upload"
        if let pin = pin { q += "?pin=" + (pin.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "") }
        let body = NearbyPrepareUpload.build(info: myInfo, files: meta.map(\.m))
        let prep = try await transport.request(to: peer, method: "POST", pathAndQuery: q, body: body)
        if prep.status == 204 { return NearbySendResult(sessionId: nil, sent: [], skipped: [], nothingToDo: true) }
        guard prep.status == 200, let sid = prep.json?["sessionId"]?.string else { throw NearbyError.fromPrepare(prep.status) }
        let tokens = prep.json?["files"]?.object ?? [:]
        var sent: [String] = [], skipped: [String] = []
        let enc = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }
        do {
            for (src, m) in meta {
                guard let token = tokens[m.id]?.string else { skipped.append(m.fileName); continue }
                try Task.checkCancellation()
                let url = "\(NearbyProto.api)/upload?sessionId=\(enc(sid))&fileId=\(enc(m.id))&token=\(enc(token))"
                let status = try await transport.upload(to: peer, pathAndQuery: url, source: src, size: m.size) { bytes in
                    onProgress(NearbyProgress(sessionId: sid, fileId: m.id, fileName: m.fileName, bytes: bytes, total: m.size, peer: peer.info.alias, done: false))
                }
                if status != 200 { throw status == 422 ? NearbyError.checksumMismatch : NearbyError.uploadFailed(status) }
                sent.append(m.fileName)
            }
        } catch {
            // tell the receiver so it removes partial files
            _ = try? await transport.request(to: peer, method: "POST", pathAndQuery: "\(NearbyProto.api)/cancel?sessionId=\(enc(sid))", body: nil)
            throw error
        }
        return NearbySendResult(sessionId: sid, sent: sent, skipped: skipped)
    }
}

/// Multicast announce datagrams (UDP 224.0.0.167:53317). Device info only: no keys, no content.
public enum NearbyDiscovery {
    public static func encode(_ info: NearbyInfo, announce: Bool) -> Data {
        guard case .object(var o) = info.json() else { return Data() }
        o["announce"] = .bool(announce)
        return (try? JSONValue.object(o).serialized()) ?? Data()
    }

    public struct Heard: Equatable, Sendable { public var peer: NearbyPeer; public var replyNeeded: Bool }

    /// nil for garbage, our own announce, or a message without a port.
    public static func decode(_ data: Data, ownFingerprint: String, from address: String) -> Heard? {
        guard let json = try? JSONValue.parse(data), let info = NearbyInfo.parse(json), info.fingerprint != ownFingerprint, let port = info.port else { return nil }
        return Heard(peer: NearbyPeer(info: info, address: address, port: port), replyNeeded: info.announce)
    }
}
