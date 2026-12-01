// Built by Hari - MIT License
import Foundation

/// What the UI shows before saving: "Log 2 eggs + toast for breakfast?". Nothing is stored until `confirm`.
public struct FoodLogDraft: Equatable, Sendable {
    public var entries: [FoodEntry]
    public let sourceText: String

    public init(entries: [FoodEntry], sourceText: String = "") {
        self.entries = entries; self.sourceText = sourceText
    }

    public var meal: FoodMeal {
        let meals = Set(entries.map { $0.meal })
        return meals.count == 1 ? meals.first! : .unknown
    }

    public var isEmpty: Bool { entries.isEmpty }

    /// The yes/no question for the UI.
    public var prompt: String {
        guard !entries.isEmpty else { return "Nothing to log." }
        let items = entries.map { $0.displayText }.joined(separator: " + ")
        let mealPart = meal == .unknown ? "" : " for \(meal.rawValue)"
        return "Log \(items)\(mealPart)?"
    }

    /// The user can drop one item before confirming.
    public mutating func remove(id: UUID) { entries.removeAll { $0.id == id } }

    /// Saves the entries. The receipt holds their ids so the UI can offer Undo.
    @discardableResult
    public func confirm(into store: FoodLogStore) -> FoodLogReceipt {
        store.add(entries)
        return FoodLogReceipt(entryIDs: entries.map { $0.id })
    }
}

public struct FoodLogReceipt: Equatable, Sendable {
    public let entryIDs: [UUID]
    public func undo(in store: FoodLogStore) { store.remove(ids: entryIDs) }
}
