// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Sliding window: `max` hits per `windowMs` per key. The clock is passed in so tests do not sleep.
public struct HubRateLimiter: Sendable {
    public let max: Int
    public let windowMs: Int
    private var hits: [String: [Int]] = [:]

    public init(max: Int, windowMs: Int = HubLimits.windowMs) { self.max = max; self.windowMs = windowMs }

    public mutating func take(_ key: String, nowMs t: Int) -> (ok: Bool, retryAfterMs: Int) {
        var arr = (hits[key] ?? []).filter { t - $0 < windowMs }
        if arr.count >= max {
            hits[key] = arr
            return (false, windowMs - (t - (arr.first ?? t)))
        }
        arr.append(t)
        hits[key] = arr
        if hits.count > 500 { for (k, v) in hits where !v.contains(where: { t - $0 < windowMs }) { hits[k] = nil } }
        return (true, 0)
    }
}

public enum HubSourceClass: String, Sendable, Equatable {
    /// Allowed to talk to the hub.
    case serve
    /// A tailnet peer reaching the plain-HTTP port (the Node server wants these behind `tailscale serve` HTTPS).
    case httpsRequired = "https_required"
    case lan
    /// Dropped without an answer.
    case refuse
}

/// Who may connect, by source address. Same rules as `classifySource` in the Node brain server.
public enum HubAddress {
    public static func stripV6(_ a: String) -> String { a.hasPrefix("::ffff:") ? String(a.dropFirst(7)) : a }
    public static func isLoopback(_ a: String) -> Bool { a.hasPrefix("127.") || a == "::1" }
    public static func isWildcard(_ h: String) -> Bool { ["0.0.0.0", "::", "", "0", "[::]"].contains(h) }
    public static func isPrivateLAN(_ a: String) -> Bool {
        if a.hasPrefix("10.") || a.hasPrefix("192.168.") { return true }
        guard a.hasPrefix("172.") else { return false }
        let parts = a.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count >= 3, let second = Int(parts[1]) else { return false }
        return (16...31).contains(second)
    }

    public static func classify(_ addr: String, bound: [String] = [], lanMode: Bool = false,
                                httpsRequiredForTailnet: Bool = false) -> HubSourceClass {
        let a = stripV6(addr)
        if isLoopback(a) || bound.contains(where: { $0.lowercased() == a.lowercased() }) { return .serve }
        if Tailscale.isTailscaleIP(a) { return (httpsRequiredForTailnet && !lanMode) ? .httpsRequired : .serve }
        if lanMode && isPrivateLAN(a) { return .lan }
        return .refuse
    }

    /// The addresses the hub may bind: the Mac's Tailscale address, plus its private LAN addresses only when LAN mode is on.
    /// Throws when Tailscale is not running (the hub then does not start). Never a wildcard.
    public static func bindAddresses(status: TailscaleStatus, lanMode: Bool, lanAddresses: [String]) throws -> [String] {
        guard status.running, let me = status.selfDevice, Tailscale.isTailscaleIP(me.ip) else { throw SyncError.tailscaleNotRunning }
        var list = [me.ip]
        if lanMode { list += lanAddresses.filter(isPrivateLAN) }
        guard !list.contains(where: isWildcard) else { throw SyncError.refused("wildcard address") }
        return list
    }
}

public struct HubDevice: Equatable, Sendable {
    public var id: String
    public var name: String
    public var pairedAt: Int
    /// Tailscale node (stable id) this device paired from. Requests over the tailnet must come from the same node.
    public var node: String?
}

/// Paired devices. Only a SHA-256 hash of each token is stored. The file format is the same as the Node server's
/// `<dataDir>/brain/devices.json`: `{"devices":{"<id>":{"id","name","hash","pairedAt"}}}`.
public final class HubDeviceStore: @unchecked Sendable {
    private let lock = NSLock()
    private let fileURL: URL?
    private var devices: [String: (device: HubDevice, hash: String)] = [:]

    public init(fileURL: URL? = nil) {
        self.fileURL = fileURL
        if let u = fileURL, let data = try? Data(contentsOf: u), let json = try? JSONValue.parse(data) {
            for (id, d) in json["devices"]?.object ?? [:] {
                guard let hash = d["hash"]?.string else { continue }
                devices[id] = (HubDevice(id: d["id"]?.string ?? id, name: d["name"]?.string ?? "phone",
                                         pairedAt: SafeInt.clamped(d["pairedAt"]?.number ?? 0, in: 0...Int(Int32.max) * 1000), node: d["node"]?.string), hash)
            }
        }
    }

    public static func hash(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// At most 40 characters of `[A-Za-z0-9_ .-]`, default "phone".
    public static func cleanName(_ raw: String?) -> String {
        var out = ""
        for s in (raw ?? "").unicodeScalars where s.value < 128 && (CharacterSet.alphanumerics.contains(s) || "_ .-".unicodeScalars.contains(s)) {
            out.unicodeScalars.append(s)
        }
        let cut = String(out.prefix(40))
        return cut.isEmpty ? "phone" : cut
    }

    /// Returns the one-time token to hand to the device.
    public func add(name: String?, nowMs: Int) -> (id: String, token: String) {
        let token = Self.base64url(SyncCrypto.randomBytes(32))
        let id = SyncCrypto.randomBytes(8).map { String(format: "%02x", $0) }.joined()
        lock.lock(); defer { lock.unlock() }
        devices[id] = (HubDevice(id: id, name: Self.cleanName(name), pairedAt: nowMs, node: nil), Self.hash(token))
        save()
        return (id, token)
    }

    /// Commit-then-reveal pairing: both sides derived the token from the key exchange, so it never crosses the wire.
    public func addDerived(token: String, name: String?, node: String?, nowMs: Int) -> String {
        let id = SyncCrypto.randomBytes(8).map { String(format: "%02x", $0) }.joined()
        lock.lock(); defer { lock.unlock() }
        devices[id] = (HubDevice(id: id, name: Self.cleanName(name), pairedAt: nowMs, node: node), Self.hash(token))
        save()
        return id
    }

    public func verify(_ token: String) -> HubDevice? {
        guard token.count >= 20, token.count <= 200 else { return nil }
        let h = Array(Self.hash(token).utf8)
        lock.lock(); defer { lock.unlock() }
        var found: HubDevice?
        for (_, entry) in devices where Self.constantTimeEqual(h, Array(entry.hash.utf8)) { found = entry.device }
        return found
    }

    public func list() -> [HubDevice] {
        lock.lock(); defer { lock.unlock() }
        return devices.values.map(\.device).sorted { $0.pairedAt < $1.pairedAt }
    }

    @discardableResult public func remove(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let had = devices.removeValue(forKey: id) != nil
        if had { save() }
        return had
    }

    public static func constantTimeEqual(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<a.count { diff |= a[i] ^ b[i] }
        return diff == 0
    }

    public static func base64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func save() {
        guard let u = fileURL else { return }
        var devs: [String: JSONValue] = [:]
        for (id, e) in devices {
            var o: [String: JSONValue] = ["id": .string(e.device.id), "name": .string(e.device.name),
                                          "hash": .string(e.hash), "pairedAt": .number(Double(e.device.pairedAt))]
            if let n = e.device.node { o["node"] = .string(n) }
            devs[id] = .object(o)
        }
        guard let data = try? JSONValue.object(["devices": .object(devs)]).serialized() else { return }
        try? FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: u, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: u.path)
    }
}
