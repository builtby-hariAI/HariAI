// Built by Hari - MIT License
import Foundation

/// Hybrid logical clock for protocol v2 (same rules as services/sync/hlc.js).
/// A stamp is `<15-digit wall ms>-<4 hex counter>-<node id>`; plain string comparison orders stamps.
public enum HLC {
    public static let maxDriftMs: Double = 24 * 3600 * 1000

    public struct Parsed: Equatable, Sendable {
        public var l: Int64
        public var c: Int
        public var node: String
    }

    public struct State: Equatable, Sendable {
        public var l: Int64 = 0
        public var c: Int = 0
        public init(l: Int64 = 0, c: Int = 0) { self.l = l; self.c = c }
    }

    public static func format(l: Int64, c: Int, node: String) -> String {
        let ls = String(l)
        let pad = String(repeating: "0", count: max(0, 15 - ls.count))
        let cs = String(c, radix: 16)
        let cpad = String(repeating: "0", count: max(0, 4 - cs.count))
        return pad + ls + "-" + cpad + cs + "-" + node
    }

    private static func isDigits(_ s: Substring) -> Bool { !s.isEmpty && s.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } }
    private static func isHexLower(_ s: Substring) -> Bool { !s.isEmpty && s.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) } }

    /// `^(\d{15})-([0-9a-f]{4})-([0-9a-f]{1,32})$`
    public static func parse(_ s: String) -> Parsed? {
        let parts = s.split(separator: "-", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].utf8.count == 15, isDigits(parts[0]), parts[1].utf8.count == 4, isHexLower(parts[1]),
              (1...32).contains(parts[2].utf8.count), isHexLower(parts[2]),
              let l = Int64(parts[0]), let c = Int(parts[1], radix: 16) else { return nil }
        return Parsed(l: l, c: c, node: String(parts[2]))
    }

    private static func ms(_ now: Double) -> Int64 { now.isFinite ? Int64(max(0, min(now, 9e15)).rounded(.down)) : 0 }

    /// A local event or a send. Returns the new stamp and the new state.
    public static func tick(_ state: State, now: Double, node: String) -> (stamp: String, state: State) {
        let l = max(state.l, ms(now))
        let c = l == state.l ? state.c + 1 : 0
        return (format(l: l, c: c, node: node), State(l: l, c: c))
    }

    /// Merge a stamp received from a peer. A stamp more than a day ahead of our clock is refused (nil).
    public static func receive(_ state: State, remote: String, now: Double, node: String) -> (stamp: String, state: State)? {
        guard let r = parse(remote), Double(r.l) <= now + maxDriftMs else { return nil }
        let l = max(state.l, r.l, ms(now))
        let c: Int
        if l == state.l && l == r.l { c = max(state.c, r.c) + 1 }
        else if l == state.l { c = state.c + 1 }
        else if l == r.l { c = r.c + 1 }
        else { c = 0 }
        return (format(l: l, c: c, node: node), State(l: l, c: c))
    }
}

/// Per-note version vectors for protocol v2: `{deviceId: counter}`.
public enum VersionVector {
    public typealias VV = [String: Int]
    public enum Order: String, Sendable { case equal, before, after, concurrent }

    public static func bump(_ vv: VV, _ id: String) -> VV { var o = vv; o[id] = (vv[id] ?? 0) + 1; return o }

    public static func compare(_ a: VV, _ b: VV) -> Order {
        var ab = false, ba = false
        for k in Set(a.keys).union(b.keys) {
            let x = a[k] ?? 0, y = b[k] ?? 0
            if x > y { ab = true } else if y > x { ba = true }
        }
        return ab && ba ? .concurrent : ab ? .after : ba ? .before : .equal
    }

    public static func merge(_ a: VV, _ b: VV) -> VV {
        var o = a
        for (k, v) in b { o[k] = max(o[k] ?? 0, v) }
        return o
    }
}

extension String {
    /// Compare by UTF-8 bytes (= Unicode code point order). The kit spec orders memory facts and header lines this way.
    func byteLess(than other: String) -> Bool { self.utf8.lexicographicallyPrecedes(other.utf8) }
}
