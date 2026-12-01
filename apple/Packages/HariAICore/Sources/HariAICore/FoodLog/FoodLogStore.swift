// Built by Hari - MIT License
import Foundation

/// Entry counts per meal plus calories summed ONLY from values the user stated.
public struct FoodDayTotals: Equatable, Sendable {
    public var entryCount: Int
    public var countByMeal: [FoodMeal: Int]
    /// Sum of stated kcal, or nil when no entry has one.
    public var kcal: Int?
    /// True when at least one entry has no stated kcal, so `kcal` is a floor, not the full day.
    public var kcalIsPartial: Bool

    public init(entries: [FoodEntry]) {
        entryCount = entries.count
        var counts: [FoodMeal: Int] = [:]
        for m in FoodMeal.allCases { counts[m] = 0 }
        var sum = 0, withKcal = 0
        for e in entries {
            counts[e.meal, default: 0] += 1
            if let k = e.kcal { sum += k; withKcal += 1 }
        }
        countByMeal = counts
        kcal = withKcal > 0 ? sum : nil
        kcalIsPartial = entries.count > withKcal
    }
}

public protocol FoodLogStore: AnyObject {
    func add(_ entries: [FoodEntry])
    /// Removes one entry (used for undo). Returns it, or nil if it was not there.
    @discardableResult func remove(id: UUID) -> FoodEntry?
    func entries(for day: Date) -> [FoodEntry]
    func dayTotals(for day: Date) -> FoodDayTotals
}

public extension FoodLogStore {
    func dayTotals(for day: Date) -> FoodDayTotals { FoodDayTotals(entries: entries(for: day)) }
    /// Undo a whole save at once.
    func remove(ids: [UUID]) { for id in ids { remove(id: id) } }
}

/// In-memory store for tests and previews.
public final class InMemoryFoodLogStore: FoodLogStore, @unchecked Sendable {
    private var all: [FoodEntry] = []
    private let lock = NSLock()
    private let calendar: Calendar

    public init(calendar: Calendar = .current) { self.calendar = calendar }

    public func add(_ entries: [FoodEntry]) {
        lock.lock(); defer { lock.unlock() }
        all.append(contentsOf: entries)
    }

    @discardableResult public func remove(id: UUID) -> FoodEntry? {
        lock.lock(); defer { lock.unlock() }
        guard let i = all.firstIndex(where: { $0.id == id }) else { return nil }
        return all.remove(at: i)
    }

    public func entries(for day: Date) -> [FoodEntry] {
        lock.lock(); defer { lock.unlock() }
        return all.enumerated()
            .filter { calendar.isDate($0.element.time, inSameDayAs: day) }
            .sorted { ($0.element.time, $0.offset) < ($1.element.time, $1.offset) }
            .map { $0.element }
    }
}
