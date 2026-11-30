// Built by Hari - MIT License
import Foundation

/// Which hub hosts a person may type. Default: Tailscale only (100.64.0.0/10, fd7a:115c:a1e0::/48, or a *.ts.net name).
/// With the "LAN fallback" setting on, private LAN addresses, `.local` names and plain one-word names are accepted too.
public enum HubHostPolicy {
    public static func isTailscaleIPv6(_ host: String) -> Bool {
        var s = host
        if s.hasPrefix("[") && s.hasSuffix("]") { s = String(s.dropFirst().dropLast()) }
        if let pct = s.firstIndex(of: "%") { s = String(s[..<pct]) }
        let low = s.lowercased()
        guard low.contains(":"), low.allSatisfy({ $0.isASCII && ($0.isHexDigit || $0 == ":") }) else { return false }
        var head: [String]
        if low.contains("::") {
            // Expand "::" so the first three 16-bit groups can be compared.
            let parts = low.components(separatedBy: "::")
            guard parts.count == 2 else { return false }
            let left = parts[0].isEmpty ? [] : parts[0].components(separatedBy: ":")
            let right = parts[1].isEmpty ? [] : parts[1].components(separatedBy: ":")
            guard left.count + right.count <= 7 else { return false }
            head = left + Array(repeating: "0", count: 8 - left.count - right.count) + right
        } else {
            head = low.components(separatedBy: ":")
        }
        guard head.count == 8, head.allSatisfy({ !$0.isEmpty && $0.count <= 4 }) else { return false }
        let v = head.prefix(3).compactMap { UInt16($0, radix: 16) }
        return v == [0xfd7a, 0x115c, 0xa1e0]
    }

    public static func isTailnetName(_ host: String) -> Bool {
        let h = host.lowercased()
        guard h.hasSuffix(".ts.net"), h.count > ".ts.net".count else { return false }
        return h.dropLast(".ts.net".count).split(separator: ".", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty }
    }

    public static func isAllowed(_ host: String, lanFallback: Bool = false) -> Bool {
        let h = host.trimmingCharacters(in: .whitespaces)
        guard !h.isEmpty else { return false }
        if Tailscale.isTailscaleIP(h) || isTailscaleIPv6(h) || isTailnetName(h) { return true }
        guard lanFallback else { return false }
        if Tailscale.isPrivateLAN(h) { return true }
        let l = h.lowercased()
        if l.hasSuffix(".local") && l.count > ".local".count { return true }
        // A one-word name such as "mac-mini" (not an IP-looking string, no colons).
        return !l.contains(".") && !l.contains(":") && !l.allSatisfy { $0.isNumber }
    }
}
