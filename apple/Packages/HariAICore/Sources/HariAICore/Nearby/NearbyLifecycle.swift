// Built by Hari - MIT License
import Foundation

// Portable pieces of the Nearby service lifecycle (typed addresses, run gate, peer book, listener-ready wait).
// The Apple-only NearbyService / NearbyServer use them; everything here is tested on Windows.

/// A typed "host[:port]" target. Accepts `host`, `host:port`, `1.2.3.4:port`, `[v6]`, `[v6]:port` and a bare IPv6 literal.
public struct NearbyAddress: Equatable, Sendable {
    public var host: String   // never bracketed
    public var port: Int

    public static func parse(_ raw: String, defaultPort: Int = NearbyProto.defaultPort) -> NearbyAddress? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        var host: String, portText: String?
        if s.hasPrefix("[") {
            guard let close = s.firstIndex(of: "]") else { return nil }
            host = String(s[s.index(after: s.startIndex)..<close])
            let after = s[s.index(after: close)...]
            if !after.isEmpty {
                guard after.hasPrefix(":") else { return nil }
                portText = String(after.dropFirst())
            }
            guard host.contains(":") else { return nil }   // brackets are for IPv6 only
        } else {
            let colons = s.filter { $0 == ":" }.count
            if colons > 1 { host = s }                      // bare IPv6: no port possible
            else if colons == 1 { let i = s.firstIndex(of: ":")!; host = String(s[..<i]); portText = String(s[s.index(after: i)...]) }
            else { host = s }
        }
        guard validHost(host) else { return nil }
        var port = defaultPort
        if let t = portText {
            guard !t.isEmpty, t.utf8.count <= 5, t.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }), let n = Int(t), (1...65535).contains(n) else { return nil }
            port = n
        }
        return NearbyAddress(host: host, port: port)
    }

    private static func validHost(_ h: String) -> Bool {
        if h.isEmpty || h.utf8.count > 255 { return false }
        let ok = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_:%")
        return h.allSatisfy { ok.contains($0) } && !h.hasPrefix("-")
    }

    /// The form URLComponents.host needs: IPv6 literals in brackets, everything else unchanged.
    public static func urlHost(_ host: String) -> String {
        if host.contains(":") && !host.hasPrefix("[") { return "[\(host)]" }
        return host
    }
}

/// True only while the service is fully started. The accept prompt is wrapped so it declines otherwise
/// (an offer queued during startup, a failed startup, or after stop must never reach the owner).
public final class NearbyRunGate: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false
    public init() {}
    public var running: Bool { lock.lock(); defer { lock.unlock() }; return on }
    public func set(_ v: Bool) { lock.lock(); on = v; lock.unlock() }
    public func ask(_ hook: (@Sendable (NearbyOffer) async -> NearbyVerdict)?, _ offer: NearbyOffer) async -> NearbyVerdict {
        guard running, let hook else { return .none }
        let v = await hook(offer)
        return running ? v : .none      // stopped while the owner was deciding
    }
}

/// Known peers by fingerprint. `note` returns the peer only when it is new or changed, so repeated registers do not re-notify.
public final class NearbyPeerBook: @unchecked Sendable {
    private let lock = NSLock()
    private var map: [String: NearbyPeer] = [:]
    public init() {}
    public var all: [NearbyPeer] { lock.lock(); defer { lock.unlock() }; return Array(map.values) }
    public func clear() { lock.lock(); map.removeAll(); lock.unlock() }

    @discardableResult
    public func note(_ p: NearbyPeer) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let key = nearbyNormFingerprint(p.fingerprint)
        if let old = map[key], old.address == p.address, old.port == p.port, old.info.alias == p.info.alias { return false }
        map[key] = p
        return true
    }
    @discardableResult
    public func note(_ info: NearbyInfo, address: String) -> Bool { note(NearbyPeer(info: info, address: address)) }
}

/// Waits for N listeners to become ready, or for the first failure, or a timeout.
public final class NearbyReadyWaiter: @unchecked Sendable {
    private let lock = NSLock()
    private var need: Int
    private var failure: String?
    private var last: String?
    private var done = false
    private var cont: CheckedContinuation<String?, Never>?

    public init(count: Int) { need = count }

    public func markReady() { lock.lock(); need -= 1; let fin = need <= 0; lock.unlock(); if fin { finish(nil) } }
    public func fail(_ message: String) { finish(message) }
    /// A transient state (e.g. NWListener .waiting): remembered for the timeout message only.
    public func note(_ message: String) { lock.lock(); last = message; lock.unlock() }

    private func finish(_ result: String?) {
        lock.lock()
        if done { lock.unlock(); return }
        done = true; failure = result
        let c = cont; cont = nil
        lock.unlock()
        c?.resume(returning: result)
    }

    /// nil = every listener is ready; otherwise the reason it is not.
    public func wait(timeout: TimeInterval = 5) async -> String? {
        let timer = Task { [self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
            finish("Timed out waiting for the listener" + (lastNote().map { " (\($0))" } ?? ""))
        }
        let r: String? = await withCheckedContinuation { (c: CheckedContinuation<String?, Never>) in park(c) }
        timer.cancel()
        return r
    }

    private func lastNote() -> String? { lock.lock(); defer { lock.unlock() }; return last }
    private func park(_ c: CheckedContinuation<String?, Never>) {
        lock.lock()
        if done { let f = failure; lock.unlock(); c.resume(returning: f); return }
        cont = c
        lock.unlock()
    }
}

/// Read limits for the Nearby receiver (a LAN device with any self-signed certificate can connect, so none may wait forever).
public enum NearbyTimeouts {
    /// One read (head, JSON body or upload chunk) must produce bytes within this long, or the connection is closed.
    public static let readIdle: TimeInterval = 30
    /// The whole request head must arrive within this long, however slowly the bytes trickle in.
    public static let headTotal: TimeInterval = 15
    /// Open connections at once.
    public static let maxConnections = 32

    /// The wait for the next read of the head: the idle limit, but never beyond the head deadline.
    public static func headReadWait(elapsed: TimeInterval) -> TimeInterval { max(0.1, min(readIdle, headTotal - elapsed)) }
}
