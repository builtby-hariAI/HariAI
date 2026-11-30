// Built by Hari - MIT License
import Foundation

/// Pure text for the dock. Unknown is always "—", never 0.
public enum StatsFormat {
    public static let unknown = "—"

    public static func percent(_ v: Int?) -> String { v.map { "\($0)%" } ?? unknown }
    public static func temp(_ v: Int?) -> String { v.map { "\($0) °C" } ?? unknown }

    /// "CPU 34% · 61 °C · GPU 72%"; each unknown part reads "—".
    public static func dockLine(_ s: PeerStats?) -> String {
        "CPU \(percent(s?.cpuLoad)) · \(temp(s?.cpuTemp)) · GPU \(percent(s?.gpuLoad))"
    }

    public static func gpuLine(_ s: PeerStats?) -> String { "GPU \(percent(s?.gpuLoad)) · \(temp(s?.gpuTemp))" }

    /// "9.1/12 GB" (VRAM, MB in).
    public static func vram(_ s: PeerStats?) -> String {
        guard let u = s?.vramUsedMB, let t = s?.vramTotalMB else { return unknown }
        return "\(gb(Double(u) / 1024))/\(gb(Double(t) / 1024)) GB"
    }

    /// "21.4/32 GB".
    public static func ram(_ s: PeerStats?) -> String {
        guard let u = s?.ramUsedGB, let t = s?.ramTotalGB else { return unknown }
        return "\(gb(u))/\(gb(t)) GB"
    }

    /// "1180 / 1650 rpm"; "—" when no fan reports.
    public static func fans(_ s: PeerStats?) -> String {
        guard let f = s?.fans, !f.isEmpty else { return unknown }
        return f.map(String.init).joined(separator: " / ") + " rpm"
    }

    public static func flag(_ v: Bool?) -> String { v.map { $0 ? "On" : "Off" } ?? unknown }

    /// Badge for the link state; nil when live (show nothing).
    public static func linkBadge(_ l: StatsLink) -> String? {
        switch l {
        case .live: return nil
        case .connecting: return "Connecting"
        case .stale: return "Stale"
        case .offline: return "Offline"
        case .refused(let c): return "Unavailable (\(c.rawValue))"
        case .ended(let r): return r == .sleep ? "Asleep" : "Offline"
        }
    }

    /// Whole line for a device: dim/badge text is up to the UI, this is the string.
    public static func dockLine(_ d: DeviceStats?) -> String {
        let base = dockLine(d?.latest)
        guard let d = d, let b = linkBadge(d.link) else { return base }
        return d.latest == nil ? b : "\(base) · \(b)"
    }

    static func gb(_ v: Double) -> String {
        guard v.isFinite, v >= 0, v < 1_000_000_000 else { return "\u{2014}" }
        let r = (v * 10).rounded() / 10
        if let i = SafeInt.exact(r) { return String(i) }
        return String(format: "%.1f", r)
    }
}
