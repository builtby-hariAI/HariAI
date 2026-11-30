// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Wire shapes for Nearby share, matching hari-app-kit spec/nearby.md (LocalSend protocol v2, written from the spec).
public enum NearbyProto {
    public static let api = "/api/localsend/v2"
    public static let version = "2.0"
    public static let defaultPort = 53317
    public static let multicastAddress = "224.0.0.167"
    public static let deviceTypes = ["mobile", "desktop", "web", "headless", "server"]

    public static func randomId(bytes: Int = 16) -> String {
        var g = SystemRandomNumberGenerator()
        return (0..<bytes).map { _ in hex2(UInt8.random(in: 0...255, using: &g)) }.joined()
    }

    static func hex2(_ b: UInt8) -> String {
        let d = Array("0123456789abcdef")
        return String([d[Int(b >> 4)], d[Int(b & 15)]])
    }

    /// JS-style `slice(0, max)` on UTF-16 units; nil when the value is not a string.
    static func str(_ v: JSONValue?, _ max: Int) -> String? {
        guard case .string(let s)? = v else { return nil }
        let u = Array(s.utf16)
        return u.count <= max ? s : String(decoding: u[0..<max], as: UTF16.self)
    }

    /// JS `Number(v)` for the value kinds a peer could plausibly send.
    static func jsNumber(_ v: JSONValue) -> Double? {
        switch v {
        case .number(let n): return n
        case .bool(let b): return b ? 1 : 0
        case .string(let s):
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return 0 }
            return Double(t)
        default: return nil
        }
    }

    public static func mimeFor(_ name: String) -> String {
        let ext = (name.split(separator: ".", omittingEmptySubsequences: false).last.map(String.init) ?? "").lowercased()
        return mime[ext] ?? "application/octet-stream"
    }
    static let mime: [String: String] = [
        "txt": "text/plain", "md": "text/markdown", "json": "application/json", "pdf": "application/pdf", "png": "image/png",
        "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "heic": "image/heic", "mp4": "video/mp4",
        "mov": "video/quicktime", "mp3": "audio/mpeg", "zip": "application/zip", "html": "text/html", "csv": "text/csv",
    ]
}

/// A device as announced / registered / sent in prepare-upload.
public struct NearbyInfo: Equatable, Sendable {
    public var alias: String
    public var version: String
    public var deviceModel: String?
    public var deviceType: String
    public var fingerprint: String
    public var port: Int?
    public var proto: String          // "https" or "http" (JSON key "protocol")
    public var download: Bool
    public var announce: Bool

    public init(alias: String, fingerprint: String, port: Int? = nil, proto: String = "https", deviceModel: String? = nil,
                deviceType: String = "desktop", download: Bool = false, announce: Bool = false, version: String = NearbyProto.version) {
        self.alias = alias; self.fingerprint = fingerprint; self.port = port; self.proto = proto
        self.deviceModel = deviceModel; self.deviceType = deviceType; self.download = download
        self.announce = announce; self.version = version
    }

    /// Our own info as sent in announce / register / prepare-upload.
    public func json() -> JSONValue {
        .object([
            "alias": .string(alias), "version": .string(version),
            "deviceModel": deviceModel.map(JSONValue.string) ?? .null, "deviceType": .string(deviceType),
            "fingerprint": .string(fingerprint), "port": port.map { .number(Double($0)) } ?? .null,
            "protocol": .string(proto), "download": .bool(download),
        ])
    }

    /// Validate and normalise a peer's info object. nil when unusable.
    public static func parse(_ v: JSONValue?) -> NearbyInfo? {
        guard case .object(let o)? = v else { return nil }
        guard let alias = NearbyProto.str(o["alias"], 64), !alias.isEmpty,
              let fp = NearbyProto.str(o["fingerprint"], 128), !fp.isEmpty else { return nil }
        var port: Int? = nil
        if let p = o["port"], p != .null {
            guard let n = NearbyProto.jsNumber(p), n == n.rounded(), n > 0, n < 65536 else { return nil }
            port = Int(n)
        }
        var type = "desktop"
        if case .string(let t)? = o["deviceType"], NearbyProto.deviceTypes.contains(t) { type = t }
        let ver = NearbyProto.str(o["version"], 16).flatMap { $0.isEmpty ? nil : $0 } ?? "2.0"
        return NearbyInfo(alias: alias, fingerprint: fp, port: port, proto: o["protocol"]?.string == "http" ? "http" : "https",
                          deviceModel: NearbyProto.str(o["deviceModel"], 64), deviceType: type,
                          download: o["download"]?.bool == true, announce: o["announce"]?.bool == true, version: ver)
    }
}

public struct NearbyFileMeta: Equatable, Sendable {
    public var id: String
    public var fileName: String
    public var size: Int64
    public var fileType: String
    public var sha256: String?
    public init(id: String, fileName: String, size: Int64, fileType: String = "application/octet-stream", sha256: String? = nil) {
        self.id = id; self.fileName = fileName; self.size = size; self.fileType = fileType; self.sha256 = sha256
    }
}

public struct NearbyPrepareUpload: Equatable, Sendable {
    public var info: NearbyInfo
    public var files: [NearbyFileMeta]

    /// Validate a prepare-upload request body. nil when invalid.
    public static func parse(_ body: JSONValue?, maxFiles: Int = 1000) -> NearbyPrepareUpload? {
        guard case .object(let b)? = body, let info = NearbyInfo.parse(b["info"]), case .object(let fm)? = b["files"] else { return nil }
        if fm.isEmpty || fm.count > maxFiles { return nil }
        var files: [NearbyFileMeta] = []
        // JSON objects are unordered in Swift; sort the keys so the order is stable.
        for key in fm.keys.sorted() {
            guard case .object(let f)? = fm[key] else { return nil }
            let id = NearbyProto.str(f["id"], 128).flatMap { $0.isEmpty ? nil : $0 } ?? key
            guard case .number(let sz)? = f["size"], sz == sz.rounded(), sz >= 0, sz < 9.0e15 else { return nil }
            guard let name = NearbyProto.str(f["fileName"], 1024), !name.isEmpty else { return nil }
            var sha: String? = nil
            if let s = f["sha256"]?.string, s.count == 64, s.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) || ("A"..."F").contains($0) }) {
                sha = s.lowercased()
            }
            let type = NearbyProto.str(f["fileType"], 128).flatMap { $0.isEmpty ? nil : $0 } ?? "application/octet-stream"
            files.append(NearbyFileMeta(id: id, fileName: name, size: Int64(sz), fileType: type, sha256: sha))
        }
        if Set(files.map(\.id)).count != files.count { return nil }
        return NearbyPrepareUpload(info: info, files: files)
    }

    public static func build(info: NearbyInfo, files: [NearbyFileMeta]) -> JSONValue {
        var out: [String: JSONValue] = [:]
        for f in files {
            out[f.id] = .object(["id": .string(f.id), "fileName": .string(f.fileName), "size": .number(Double(f.size)),
                                 "fileType": .string(f.fileType), "sha256": f.sha256.map(JSONValue.string) ?? .null])
        }
        return .object(["info": info.json(), "files": .object(out)])
    }
}

/// Normalise a fingerprint for comparison: lowercase hex digits only.
public func nearbyNormFingerprint(_ s: String) -> String {
    String(String.UnicodeScalarView(s.lowercased().unicodeScalars.filter { ("0"..."9").contains($0) || ("a"..."f").contains($0) }))
}

public func nearbyFingerprint(ofDER der: Data) -> String {
    SHA256.hash(data: der).map { NearbyProto.hex2($0) }.joined()
}

/// Constant-time string equality (compares SHA-256 digests without early exit).
public func nearbyConstantTimeEqual(_ a: String, _ b: String) -> Bool {
    let x = Array(SHA256.hash(data: Data(a.utf8))), y = Array(SHA256.hash(data: Data(b.utf8)))
    var diff: UInt8 = 0
    for i in 0..<x.count { diff |= x[i] ^ y[i] }
    return diff == 0
}

public enum NearbyPIN {
    /// Random 6-digit PIN.
    public static func generate() -> String {
        var g = SystemRandomNumberGenerator()
        let n = Int.random(in: 0..<1_000_000, using: &g)
        let s = String(n)
        return String(repeating: "0", count: 6 - s.count) + s
    }
}
