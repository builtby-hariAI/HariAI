// Built by Hari - MIT License
import Foundation

/// Which meal an entry belongs to.
public enum FoodMeal: String, Codable, CaseIterable, Sendable {
    case breakfast, lunch, dinner, snack, unknown
}

/// A quantity exactly as the user said it: a number and, if stated, a unit ("2" + "slice").
public struct FoodQty: Equatable, Codable, Sendable {
    public var value: Double
    public var unit: String?
    public init(value: Double, unit: String? = nil) { self.value = value; self.unit = unit }
}

/// One logged food. `kcal` is set ONLY when the user stated a calorie number; it is never estimated.
public struct FoodEntry: Identifiable, Equatable, Codable, Sendable {
    public var id: UUID
    public var item: String
    public var meal: FoodMeal
    public var time: Date
    public var qty: FoodQty?
    public var kcal: Int?
    public init(id: UUID = UUID(), item: String, meal: FoodMeal, time: Date, qty: FoodQty? = nil, kcal: Int? = nil) {
        self.id = id; self.item = item; self.meal = meal; self.time = time; self.qty = qty; self.kcal = kcal
    }

    /// "2 eggs", "2 slices of pizza", "200 g chicken", "toast".
    public var displayText: String {
        guard let q = qty else { return item }
        let n = FoodEntry.formatNumber(q.value)
        guard let u = q.unit else { return "\(n) \(item)" }
        if FoodEntry.shortUnits.contains(u) { return "\(n) \(u) \(item)" }
        let plural = q.value == 1 ? u : (u.hasSuffix("s") || u.hasSuffix("ch") ? u + "es" : u + "s")
        return "\(n) \(plural) of \(item)"
    }

    static let shortUnits: Set<String> = ["g", "kg", "oz", "lb", "ml", "l", "tbsp", "tsp"]

    static func formatNumber(_ v: Double) -> String {
        if v == v.rounded() { return String(Int(v)) }
        if v == 0.5 { return "half" }
        return String(v)
    }
}
