// Built by Hari - MIT License
import Foundation
import HariAICore

public enum CaptureKind: String, CaseIterable, Identifiable, Sendable {
    case note, reminder
    public var id: String { rawValue }
    public var title: String { self == .note ? "Note" : "Reminder" }
}

/// Saves a quick note. Production writes into the notes folder (which syncs to the hub); tests use a fake.
public protocol NoteSink: Sendable {
    func save(text: String, title: String?) throws -> String
}

public struct NotesStoreSink: NoteSink {
    private let store: NotesStore
    public init(store: NotesStore) { self.store = store }
    /// All quick captures of a day append to one inbox note, so the notes list stays tidy and syncs as one small file.
    public func save(text: String, title: String?) throws -> String {
        try store.add(text: text, title: title)
    }
}

/// Schedules a local notification. The iOS layer uses UNUserNotificationCenter.
public protocol ReminderScheduler: Sendable {
    func requestAuthorization() async -> Bool
    func pendingCount() async -> Int
    func schedule(text: String, at date: Date) async throws
}

public enum CaptureReminderError: Error, Equatable, Sendable { case denied, tooMany, past }

/// Small natural-language due-time reader: "in 20 minutes", "in 2 hours", "tomorrow", "tomorrow at 9", "at 18:30", "at 6pm".
/// Everything else returns no time, and the screen asks for one with a date picker.
public enum ReminderParser {
    public struct Parsed: Equatable, Sendable {
        public var text: String
        public var due: Date?
    }

    public static func parse(_ input: String, now: Date, calendar: Calendar = .current) -> Parsed {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = text.lowercased()

        // in N minutes / hours / days
        if let r = lower.range(of: #"\bin (\d{1,3}) ?(min|mins|minute|minutes|hour|hours|hr|hrs|day|days)\b"#, options: .regularExpression) {
            let chunk = String(lower[r])
            let n = Double(chunk.filter(\.isNumber)) ?? 0
            let unit: Double = chunk.contains("min") ? 60 : (chunk.contains("h") ? 3600 : 86_400)
            text = strip(text, lowerRange: r, in: lower)
            return Parsed(text: clean(text), due: now.addingTimeInterval(n * unit))
        }

        // tomorrow [at H[:MM][am|pm]]   |   at H[:MM][am|pm]
        var dayOffset = 0
        var working = text
        var lw = lower
        if let r = lw.range(of: #"\btomorrow\b"#, options: .regularExpression) {
            dayOffset = 1
            working = strip(working, lowerRange: r, in: lw)
            lw = working.lowercased()
        }
        let timePattern = #"\b(?:at )?(\d{1,2})(?::(\d{2}))? ?(am|pm)?\b"#
        if let r = lw.range(of: #"\bat (\d{1,2})(?::(\d{2}))? ?(am|pm)?\b"#, options: .regularExpression)
            ?? (dayOffset == 1 ? lw.range(of: timePattern, options: .regularExpression) : nil) {
            let chunk = String(lw[r])
            let nums = chunk.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
            if var h = nums.first, h <= 23 {
                let m = nums.count > 1 ? nums[1] : 0
                let isPM = chunk.contains("pm"), isAM = chunk.contains("am")
                if isPM && h < 12 { h += 12 }
                if isAM && h == 12 { h = 0 }
                if m < 60 {
                    var comps = calendar.dateComponents([.year, .month, .day], from: now)
                    comps.hour = h; comps.minute = m
                    if var d = calendar.date(from: comps) {
                        d = calendar.date(byAdding: .day, value: dayOffset, to: d) ?? d
                        if dayOffset == 0 && d <= now { d = calendar.date(byAdding: .day, value: 1, to: d) ?? d }
                        let rest = strip(working, lowerRange: r, in: lw)
                        return Parsed(text: clean(rest), due: d)
                    }
                }
            }
        } else if dayOffset == 1 {
            var comps = calendar.dateComponents([.year, .month, .day], from: now)
            comps.hour = 9; comps.minute = 0
            if let d = calendar.date(from: comps), let t = calendar.date(byAdding: .day, value: 1, to: d) {
                return Parsed(text: clean(working), due: t)     // "tomorrow" alone means 9:00
            }
        }
        return Parsed(text: clean(text), due: nil)
    }

    private static func strip(_ original: String, lowerRange r: Range<String.Index>, in lower: String) -> String {
        let lo = lower.distance(from: lower.startIndex, to: r.lowerBound)
        let hi = lower.distance(from: lower.startIndex, to: r.upperBound)
        var chars = Array(original)
        guard lo <= hi, hi <= chars.count else { return original }
        chars.removeSubrange(lo..<hi)
        return String(chars)
    }

    private static func clean(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        while let f = t.first, ",.;:-".contains(f) { t.removeFirst(); t = t.trimmingCharacters(in: .whitespaces) }
        while let l = t.last, ",.;:-".contains(l) { t.removeLast(); t = t.trimmingCharacters(in: .whitespaces) }
        return t.replacingOccurrences(of: "  ", with: " ")
    }
}

@MainActor
public final class QuickCaptureViewModel: ViewModel {
    public static let maxChars = 2000
    public static let maxPendingReminders = 60     // iOS keeps at most 64 pending local notifications

    public var kind: CaptureKind = .note { willSet { changed() } }
    public var text = "" { willSet { changed() } }
    /// Set by the date picker; wins over a time found in the text.
    public var customDue: Date? { willSet { changed() } }
    public private(set) var result: String? { willSet { changed() } }
    public private(set) var isError = false { willSet { changed() } }
    public private(set) var isSaving = false { willSet { changed() } }

    private let notes: NoteSink
    private let reminders: ReminderScheduler
    private let now: @Sendable () -> Date
    private let calendar: Calendar

    public init(notes: NoteSink, reminders: ReminderScheduler, now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .current) {
        self.notes = notes; self.reminders = reminders; self.now = now; self.calendar = calendar
        super.init()
    }

    public var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var canSave: Bool { !isSaving && !trimmed.isEmpty && trimmed.count <= Self.maxChars }
    public var remaining: Int { Self.maxChars - text.count }

    /// What the reminder would say and when, shown live under the field.
    public var reminderPreview: ReminderParser.Parsed {
        var p = ReminderParser.parse(trimmed, now: now(), calendar: calendar)
        if let d = customDue { p.due = d; if p.text.isEmpty { p.text = trimmed } }
        return p
    }

    public func save() async {
        guard canSave else { return }
        isSaving = true
        defer { isSaving = false }
        switch kind {
        case .note: saveNote()
        case .reminder: await saveReminder()
        }
    }

    private func saveNote() {
        do {
            let path = try notes.save(text: trimmed, title: nil)
            text = ""
            finish("Saved to \(path). It syncs to your computer when you sync.", error: false)
        } catch {
            finish("That note could not be saved.", error: true)
        }
    }

    private func saveReminder() async {
        let p = reminderPreview
        guard let due = p.due else { finish("Pick a time for the reminder.", error: true); return }
        guard due > now() else { finish("That time has already passed.", error: true); return }
        guard await reminders.requestAuthorization() else {
            finish("Notifications are off for HariAI. Turn them on in iOS Settings to get reminders.", error: true); return
        }
        guard await reminders.pendingCount() < Self.maxPendingReminders else {
            finish("You have too many reminders waiting. Let some fire first.", error: true); return
        }
        do {
            try await reminders.schedule(text: p.text.isEmpty ? trimmed : p.text, at: due)
            text = ""
            customDue = nil
            finish("Reminder set.", error: false)
        } catch {
            finish("The reminder could not be set.", error: true)
        }
    }

    private func finish(_ message: String, error: Bool) { result = message; isError = error }
}
