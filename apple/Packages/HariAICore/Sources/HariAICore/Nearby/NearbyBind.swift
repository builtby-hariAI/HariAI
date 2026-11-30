// Built by Hari - MIT License
import Foundation

/// Which local addresses the receiver may listen on (spec/nearby.md "Where it listens"): IPv4 private ranges
/// (10/8, 172.16/12, 192.168/16, link-local) and Tailscale (100.64/10). Never a wildcard, never a global address, no IPv6.
public enum NearbyBind {
    public enum Kind: Equatable, Sendable { case privateLAN, linkLocal, tailscale }

    static func octets(_ s: String) -> [Int]? {
        let p = s.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        guard p.count == 4, p.allSatisfy({ $0 != nil && (0...255).contains($0!) }) else { return nil }
        return p.map { $0! }
    }

    public static func classify(_ ip: String) -> Kind? {
        guard let o = octets(ip) else { return nil }
        if o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && (16...31).contains(o[1])) { return .privateLAN }
        if o[0] == 169 && o[1] == 254 { return .linkLocal }
        if o[0] == 100 && (64...127).contains(o[1]) { return .tailscale }
        return nil
    }

    public static func isWildcard(_ ip: String) -> Bool { ip == "0.0.0.0" || ip == "::" }

    /// Keep only addresses we may bind (order preserved, duplicates removed).
    public static func chosen(from addresses: [String]) -> [String] {
        var seen = Set<String>()
        return addresses.filter { !isWildcard($0) && classify($0) != nil && seen.insert($0).inserted }
    }

    /// The multicast announce is sent only from private LAN addresses.
    public static func announceable(from addresses: [String]) -> [String] { chosen(from: addresses).filter { classify($0) == .privateLAN } }
}
