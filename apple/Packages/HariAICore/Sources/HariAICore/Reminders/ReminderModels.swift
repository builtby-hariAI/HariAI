// Built by Hari - MIT License
import Foundation

public enum ReminderError: Error, Equatable, Sendable {
    case invalid(String)
    case notFound
    case ambiguous([String])
    case accessDenied
    case unavailable
    var message: String {
        switch self {
        case .invalid(let s): return s
        case .notFound: return "No such reminder."
        case .ambiguous(let l): return "Which one? " + l.joined(separator: "; ") + "."
        case .accessDenied: return "Reminders access is off. Turn it on in System Settings, Privacy, Reminders."
        case .unavailable: return "Reminders are not available on this device."
        }
    }
}

/// A due date as written in the tool spec: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS][Z|+HH:MM]`.
/// Kept as plain numbers so it works on every platform; Apple code turns it into DateComponents.
public struct ReminderDue: Equatable, Codable, Sendable {
    public var year: Int, month: Int, day: Int
    public var hour: Int?, minute: Int?, second: Int?
    /// nil means the device's own time zone.
    public var utcOffsetSeconds: Int?

    public var hasTime: Bool { hour != nil }

    public static func parse(_ raw: String) throws -> ReminderDue {
        let bad = ReminderError.invalid("due must look like 2026-12-01 or 2026-12-01T09:30.")
        let s = raw.trimmingCharacters(in: .whitespaces)
        let parts = s.split(separator: "T", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let d = parts[0].split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard d.count == 3, d[0].count == 4, d[1].count == 2, d[2].count == 2,
              d.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),     // digits only: no "+123", no "-1"
              let y = Int(d[0]), y >= 1, let mo = Int(d[1]), let da = Int(d[2]) else { throw bad }
        guard (1...12).contains(mo), da >= 1, da <= daysIn(month: mo, year: y) else {
            throw ReminderError.invalid("That date does not exist.")
        }
        var due = ReminderDue(year: y, month: mo, day: da)
        if parts.count == 1 { return due }

        var t = parts[1]
        if t.hasSuffix("Z") { due.utcOffsetSeconds = 0; t.removeLast() }
        else if let i = t.lastIndex(where: { $0 == "+" || $0 == "-" }) {
            let off = String(t[t.index(after: i)...])
            let sign = t[i] == "-" ? -1 : 1
            let o = off.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            guard o.count == 2, o[0].count == 2, o[1].count == 2, let oh = Int(o[0]), let om = Int(o[1]), oh <= 14, om < 60 else { throw bad }
            due.utcOffsetSeconds = sign * (oh * 3600 + om * 60)
            t = String(t[..<i])
        }
        let c = t.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard c.count == 2 || c.count == 3, c.allSatisfy({ $0.count == 2 }),
              let h = Int(c[0]), let mi = Int(c[1]) else { throw bad }
        let sec = c.count == 3 ? Int(c[2]) : 0
        guard let sec, h < 24, mi < 60, sec < 60 else { throw ReminderError.invalid("That time does not exist.") }
        due.hour = h; due.minute = mi; due.second = sec
        return due
    }

    public var text: String {
        func p(_ n: Int, _ w: Int = 2) -> String { let s = String(n); return String(repeating: "0", count: max(0, w - s.count)) + s }
        var out = "\(p(year, 4))-\(p(month))-\(p(day))"
        if let h = hour, let m = minute { out += " \(p(h)):\(p(m))" }
        return out
    }

    /// The moment in time, for notifications. Date-only reminders use 09:00.
    public func date(deviceTimeZone: TimeZone = .current) -> Date? {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = utcOffsetSeconds.flatMap(TimeZone.init(secondsFromGMT:)) ?? deviceTimeZone
        return cal.date(from: DateComponents(year: year, month: month, day: day, hour: hour ?? 9, minute: minute ?? 0, second: second ?? 0))
    }

    static func daysIn(month: Int, year: Int) -> Int {
        switch month {
        case 2: return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }
}

/// A checked request to add a reminder. Build it with `validated`.
public struct ReminderDraft: Equatable, Sendable {
    public static let maxText = 300
    public static let maxList = 60
    public var text: String
    public var list: String?
    public var due: ReminderDue?

    public static func validated(text: String?, list: String?, due: String?) throws -> ReminderDraft {
        let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { throw ReminderError.invalid("Missing text.") }
        guard t.count <= maxText else { throw ReminderError.invalid("text is too long (300 characters at most).") }
        let l = list?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let l, l.count > maxList { throw ReminderError.invalid("list name is too long.") }
        let d = try due.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : try ReminderDue.parse($0) }
        return ReminderDraft(text: t, list: (l?.isEmpty ?? true) ? nil : l, due: d)
    }
}

public struct ReminderItem: Equatable, Codable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var list: String
    public var due: ReminderDue?
    public var completed: Bool
    public init(id: String, text: String, list: String, due: ReminderDue? = nil, completed: Bool = false) {
        self.id = id; self.text = text; self.list = list; self.due = due; self.completed = completed
    }
}

/// Where reminders live. Apple: EventKit (gated). Tests and unsupported platforms: in memory.
public protocol ReminderStore: Sendable {
    func add(_ draft: ReminderDraft) async throws -> ReminderItem
    func list(inList: String?, includeCompleted: Bool, limit: Int) async throws -> [ReminderItem]
    func complete(id: String) async throws -> ReminderItem
    /// Deletes a reminder this app just added (the undo of `add_reminder`).
    func remove(id: String) async throws
}

extension ReminderStore {
    public func remove(id: String) async throws { throw ReminderError.unavailable }
}

public enum ReminderMatcher {
    /// Finds the one open reminder the person means. Exact text first, then a unique "contains".
    public static func find(_ query: String, in items: [ReminderItem]) throws -> ReminderItem {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { throw ReminderError.invalid("Missing reminder text.") }
        let open = items.filter { !$0.completed }
        let exact = open.filter { $0.text.lowercased() == q }
        let pool = exact.isEmpty ? open.filter { $0.text.lowercased().contains(q) } : exact
        if pool.count == 1 { return pool[0] }
        if pool.isEmpty { throw ReminderError.notFound }
        throw ReminderError.ambiguous(pool.prefix(4).map { $0.text })
    }
}

public actor InMemoryReminderStore: ReminderStore {
    private var items: [ReminderItem] = []
    private var counter = 0
    public init() {}

    public func add(_ draft: ReminderDraft) async throws -> ReminderItem {
        counter += 1
        let item = ReminderItem(id: "r\(counter)", text: draft.text, list: draft.list ?? "Reminders", due: draft.due)
        items.append(item)
        return item
    }

    public func list(inList: String?, includeCompleted: Bool, limit: Int) async throws -> [ReminderItem] {
        let want = inList?.lowercased()
        return Array(items.filter { (includeCompleted || !$0.completed) && (want == nil || $0.list.lowercased() == want) }.prefix(limit))
    }

    public func complete(id: String) async throws -> ReminderItem {
        guard let i = items.firstIndex(where: { $0.id == id }) else { throw ReminderError.notFound }
        items[i].completed = true
        return items[i]
    }

    public func remove(id: String) async throws {
        guard let i = items.firstIndex(where: { $0.id == id }) else { throw ReminderError.notFound }
        items.remove(at: i)
    }
}
