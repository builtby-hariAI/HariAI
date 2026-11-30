// Built by Hari - MIT License
import Foundation

/// Pure text for the dock. Unknown is always "—", never 0. English only, no Locale, so output is identical on every platform.
public enum DockFormat {
    public static let unknown = "—"
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

    public static func percent(_ v: Int?) -> String { v.map { "\($0)%" } ?? unknown }
    public static func temp(_ v: Int?) -> String { v.map { "\($0) °C" } ?? unknown }

    /// "9.1/16 GB"
    public static func ram(used: Double?, total: Double?) -> String {
        guard let u = used, let t = total else { return unknown }
        return "\(gb(u))/\(gb(t)) GB"
    }

    /// "7:05 pm" or "19:05".
    public static func clock(_ date: Date, calendar: Calendar = .current, use24Hour: Bool = false) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        let h = c.hour ?? 0, m = c.minute ?? 0
        let mm = m < 10 ? "0\(m)" : "\(m)"
        if use24Hour { return (h < 10 ? "0\(h)" : "\(h)") + ":" + mm }
        let h12 = h % 12 == 0 ? 12 : h % 12
        return "\(h12):\(mm) " + (h < 12 ? "am" : "pm")
    }

    /// "Mon 30 Nov"
    public static func date(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.weekday, .day, .month], from: date)
        guard let w = c.weekday, let d = c.day, let m = c.month, (1...7).contains(w), (1...12).contains(m) else { return unknown }
        return "\(days[w - 1]) \(d) \(months[m - 1])"
    }

    /// "4:32", "1:04:32". Never negative.
    public static func countdown(_ seconds: TimeInterval) -> String {
        let s = SafeInt.clamped(seconds, in: 0...(100 * 3600 * 24), rule: .up)
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        let ss = sec < 10 ? "0\(sec)" : "\(sec)"
        if h > 0 { return "\(h):" + (m < 10 ? "0\(m)" : "\(m)") + ":" + ss }
        return "\(m):\(ss)"
    }

    /// "today 3:30 pm", "tomorrow 9:00 am", "Wed 9:00 am" (within a week), "Wed 9 Dec 9:00 am", "overdue".
    public static func due(_ due: Date, now: Date, calendar: Calendar = .current, use24Hour: Bool = false) -> String {
        if due <= now { return "overdue" }
        let t = clock(due, calendar: calendar, use24Hour: use24Hour)
        if calendar.isDate(due, inSameDayAs: now) { return "today \(t)" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(due, inSameDayAs: tomorrow) { return "tomorrow \(t)" }
        let gap = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: due)).day ?? 99
        if gap < 7, let w = calendar.dateComponents([.weekday], from: due).weekday { return "\(days[w - 1]) \(t)" }
        return "\(date(due, calendar: calendar)) \(t)"
    }

    /// Cuts to `max` characters with an ellipsis; never returns more than `max`.
    public static func truncated(_ s: String, max: Int) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard max > 0 else { return "" }
        if t.count <= max { return t }
        if max == 1 { return "…" }
        return String(t.prefix(max - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    public static func brainBadge(_ b: DockBrain?) -> String {
        switch b {
        case .cloud: return "Cloud"
        case .home: return "Home"
        case .local: return "On-device"
        case nil: return unknown
        }
    }

    /// "CPU 12% · 48 °C · RAM 9.1/16 GB"
    public static func macLine(_ s: DockMacStats?) -> String {
        "CPU \(percent(s?.cpuLoad)) · \(temp(s?.cpuTemp)) · RAM \(ram(used: s?.ramUsedGB, total: s?.ramTotalGB))"
    }

    /// "CPU 34% · GPU 72% · RAM 21.4/32 GB" (name and link badge are separate fields on the idle snapshot).
    public static func pcLine(_ s: DockPCStats?) -> String {
        "CPU \(percent(s?.cpuLoad)) · GPU \(percent(s?.gpuLoad)) · RAM \(ram(used: s?.ramUsedGB, total: s?.ramTotalGB))"
    }

    public static func linkBadge(_ l: DockLink) -> String? {
        switch l {
        case .live: return nil
        case .connecting: return "Connecting"
        case .stale: return "Stale"
        case .offline: return "Offline"
        case .asleep: return "Asleep"
        case .unavailable: return "Unavailable"
        }
    }

    public static func nowPlaying(_ n: DockNowPlaying?) -> String? {
        guard let n, !n.title.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let t = n.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let a = n.artist?.trimmingCharacters(in: .whitespacesAndNewlines), !a.isEmpty else { return t }
        return "\(t) · \(a)"
    }

    static func gb(_ v: Double) -> String {
        guard v.isFinite, v >= 0, v < 1_000_000_000 else { return "\u{2014}" }
        let r = (v * 10).rounded() / 10
        if let i = SafeInt.exact(r) { return String(i) }
        return String(format: "%.1f", r)
    }
}
