// Built by Hari - MIT License
#if canImport(EventKit)
import Foundation
import EventKit

/// Reminders through EventKit. A reminder with a time also gets an alarm, so the Reminders app notifies at that time.
public final class EventKitReminderStore: ReminderStore, @unchecked Sendable {
    private let store = EKEventStore()
    public init() {}

    /// Shows the Reminders permission prompt the first time.
    public func ensureAccess() async throws {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        let granted: Bool
        if #available(macOS 14.0, iOS 17.0, *) {
            switch status {
            case .fullAccess: return
            case .notDetermined: granted = (try? await store.requestFullAccessToReminders()) ?? false
            default: throw ReminderError.accessDenied
            }
        } else {
            switch status {
            case .authorized: return
            case .notDetermined: granted = (try? await store.requestAccess(to: .reminder)) ?? false
            default: throw ReminderError.accessDenied
            }
        }
        if !granted { throw ReminderError.accessDenied }
    }

    public func add(_ draft: ReminderDraft) async throws -> ReminderItem {
        try await ensureAccess()
        let r = EKReminder(eventStore: store)
        r.title = draft.text
        r.calendar = try calendar(named: draft.list, create: true)
        if let due = draft.due {
            var c = DateComponents(year: due.year, month: due.month, day: due.day)
            if due.hasTime { c.hour = due.hour; c.minute = due.minute; c.second = due.second }
            if let off = due.utcOffsetSeconds { c.timeZone = TimeZone(secondsFromGMT: off) }
            r.dueDateComponents = c
            if due.hasTime, let when = due.date() { r.addAlarm(EKAlarm(absoluteDate: when)) }
        }
        do { try store.save(r, commit: true) } catch { throw ReminderError.invalid("Could not save the reminder.") }
        return Self.item(r)
    }

    public func list(inList: String?, includeCompleted: Bool, limit: Int) async throws -> [ReminderItem] {
        try await ensureAccess()
        var cals: [EKCalendar]? = nil
        if let name = inList { guard let c = try calendar(named: name, create: false) else { return [] }; cals = [c] }
        let predicate = includeCompleted
            ? store.predicateForReminders(in: cals)
            : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: cals)
        let items: [ReminderItem] = await withCheckedContinuation { c in
            store.fetchReminders(matching: predicate) { rs in c.resume(returning: (rs ?? []).map(Self.item)) }
        }
        let sorted = items.sorted { a, b in
            switch (a.due?.text, b.due?.text) {
            case let (x?, y?): return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.text.lowercased() < b.text.lowercased()
            }
        }
        return Array(sorted.prefix(limit))
    }

    public func complete(id: String) async throws -> ReminderItem {
        try await ensureAccess()
        guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw ReminderError.notFound }
        r.isCompleted = true
        do { try store.save(r, commit: true) } catch { throw ReminderError.invalid("Could not update the reminder.") }
        return Self.item(r)
    }

    public func remove(id: String) async throws {
        try await ensureAccess()
        guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw ReminderError.notFound }
        do { try store.remove(r, commit: true) } catch { throw ReminderError.invalid("Could not remove the reminder.") }
    }

    private func calendar(named name: String?, create: Bool) throws -> EKCalendar? {
        guard let name else {
            guard let d = store.defaultCalendarForNewReminders() else { throw ReminderError.unavailable }
            return d
        }
        if let c = store.calendars(for: .reminder).first(where: { $0.title.lowercased() == name.lowercased() }) { return c }
        guard create else { return nil }
        let c = EKCalendar(for: .reminder, eventStore: store)
        c.title = name
        guard let source = store.defaultCalendarForNewReminders()?.source ?? store.sources.first(where: { $0.sourceType == .local }) else {
            throw ReminderError.unavailable
        }
        c.source = source
        do { try store.saveCalendar(c, commit: true) } catch { throw ReminderError.invalid("Could not create that list.") }
        return c
    }

    static func item(_ r: EKReminder) -> ReminderItem {
        var due: ReminderDue?
        if let c = r.dueDateComponents, let y = c.year, let m = c.month, let d = c.day {
            due = ReminderDue(year: y, month: m, day: d, hour: c.hour, minute: c.hour == nil ? nil : (c.minute ?? 0),
                              second: c.hour == nil ? nil : (c.second ?? 0), utcOffsetSeconds: c.timeZone?.secondsFromGMT())
        }
        return ReminderItem(id: r.calendarItemIdentifier, text: r.title ?? "", list: r.calendar?.title ?? "Reminders", due: due, completed: r.isCompleted)
    }
}
#endif
