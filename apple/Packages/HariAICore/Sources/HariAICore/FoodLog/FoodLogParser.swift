// Built by Hari - MIT License
import Foundation

public enum FoodParseResult: Equatable, Sendable {
    case food(FoodLogDraft)
    case notFood

    public var draft: FoodLogDraft? { if case .food(let d) = self { return d } else { return nil } }
}

/// Turns typed or transcribed text ("I ate two eggs and toast for breakfast") into food entries.
/// Pure text parsing: no audio, no network. Calories are taken only when the text states them.
public struct FoodLogParser: Sendable {
    public var calendar: Calendar
    /// When no meal word is given, guess the meal from the clock. If false the meal stays `.unknown`.
    public var inferMealFromTime: Bool

    public init(calendar: Calendar = .current, inferMealFromTime: Bool = true) {
        self.calendar = calendar
        self.inferMealFromTime = inferMealFromTime
    }

    public func parse(_ text: String, now: Date = Date()) -> FoodParseResult {
        var t = Self.normalize(text)
        if t.isEmpty || Self.isQuestionOrNonPast(t) { return .notFood }

        let stated = Self.extractTime(&t)

        // Meal words: "for lunch", "with dinner", "this morning".
        var mealsSeen: [FoodMeal] = []
        Self.extractMealPhrases(&t, into: &mealsSeen)

        guard let (obj, verbMeal) = Self.objectAfterVerb(t) else { return .notFood }
        if let vm = verbMeal { mealsSeen.append(vm) }
        // Bare meal words left in the sentence ("had breakfast burrito") still say which meal.
        for w in t.split(separator: " ") {
            if let m = Self.mealWords[String(w)] { mealsSeen.append(m) }
        }

        let time = stated.flatMap { calendar.date(bySettingHour: $0.0, minute: $0.1, second: 0, of: now) } ?? now

        // Split into items, parse each.
        var parsed: [(item: String, qty: FoodQty?, kcal: Int?)] = []
        var looseKcal: Int?
        for seg in Self.splitItems(obj) {
            var s = Self.stripFillers(seg)
            let kcal = Self.extractKcal(&s)
            s = Self.stripFillers(Self.stripTrailing(s))
            if s.isEmpty {
                if let k = kcal { looseKcal = k }
                continue
            }
            let (qty, item) = Self.parseQty(s)
            guard Self.looksLikeFood(item) else { continue }
            parsed.append((item, qty, kcal))
        }
        guard !parsed.isEmpty else { return .notFood }
        // A lone trailing "300 calories" belongs to the one item; with several items we cannot tell, so leave it off.
        if let k = looseKcal, parsed.count == 1, parsed[0].kcal == nil { parsed[0].kcal = k }

        let distinct = Set(mealsSeen)
        let meal: FoodMeal
        if distinct.count == 1 { meal = distinct.first! }
        else if distinct.count > 1 { meal = .unknown }
        else if inferMealFromTime {
            let hour = stated?.0 ?? calendar.component(.hour, from: now)
            meal = Self.mealForHour(hour)
        } else { meal = .unknown }

        let entries = parsed.map { FoodEntry(item: $0.item, meal: meal, time: time, qty: $0.qty, kcal: $0.kcal) }
        return .food(FoodLogDraft(entries: entries, sourceText: text))
    }

    public static func mealForHour(_ h: Int) -> FoodMeal {
        switch h {
        case 5..<11: return .breakfast
        case 11..<15: return .lunch
        case 15..<17: return .snack
        case 17..<22: return .dinner
        default: return .snack
        }
    }

    // MARK: - Text cleanup

    static func normalize(_ s: String) -> String {
        var t = s.lowercased()
        for ch in ["\u{2019}", "'", "\u{2018}"] { t = t.replacingOccurrences(of: ch, with: "") }
        t = t.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
        t = t.replacingOccurrences(of: "(", with: " ").replacingOccurrences(of: ")", with: " ")
        t = rx(#"(\d),(\d{3})"#).stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: "$1$2")
        t = rx(#"\s+"#).stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: " ")
        let junk = CharacterSet(charactersIn: " .!;:-")
        return t.trimmingCharacters(in: junk)
    }

    private static let blockedPhrases = [
        "going to", "gonna", "want to", "wanna", "will", "tomorrow", "should", "plan to", "about to", "need to",
        "havent", "hadnt", "didnt", "did not", "never", "dont", "not", "cant", "wont", "skipped", "skip",
    ]
    private static let questionStarters: Set<String> = [
        "what", "did", "do", "does", "how", "when", "why", "should", "can", "could", "would", "where", "who", "which",
        "is", "are", "will", "whats", "hows",
    ]

    static func isQuestionOrNonPast(_ t: String) -> Bool {
        if t.hasSuffix("?") { return true }
        if let first = t.split(separator: " ").first, questionStarters.contains(String(first)) { return true }
        let padded = " " + t + " "
        return blockedPhrases.contains { padded.contains(" " + $0 + " ") }
    }

    private static func rx(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p) }

    // MARK: - Time

    /// Finds "at 1pm", "at 13:30", "at noon", removes it from `t`, returns (hour, minute).
    static func extractTime(_ t: inout String) -> (Int, Int)? {
        let ns = t as NSString
        let full = NSRange(location: 0, length: ns.length)

        if let m = rx(#"(?:\b(?:at|around|about|by)\s*)?\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])"#).firstMatch(in: t, range: full) {
            var h = Int(ns.substring(with: m.range(at: 1)))!
            let min = m.range(at: 2).location != NSNotFound ? Int(ns.substring(with: m.range(at: 2)))! : 0
            let pm = ns.substring(with: m.range(at: 3)).hasPrefix("p")
            if (1...12).contains(h) && min < 60 {
                if h == 12 { h = pm ? 12 : 0 } else if pm { h += 12 }
                t = ns.replacingCharacters(in: m.range, with: " ")
                return (h, min)
            }
        }
        if let m = rx(#"\b(?:at|around|about|by)\s+(\d{1,2}):(\d{2})\b"#).firstMatch(in: t, range: full) {
            let h = Int(ns.substring(with: m.range(at: 1)))!, min = Int(ns.substring(with: m.range(at: 2)))!
            if h < 24 && min < 60 {
                t = ns.replacingCharacters(in: m.range, with: " ")
                return (h, min)
            }
        }
        if let m = rx(#"\b(?:at|around|about|by)\s+(noon|midnight)\b"#).firstMatch(in: t, range: full) {
            let noon = ns.substring(with: m.range(at: 1)) == "noon"
            t = ns.replacingCharacters(in: m.range, with: " ")
            return (noon ? 12 : 0, 0)
        }
        return nil
    }

    // MARK: - Meals

    static let mealWords: [String: FoodMeal] = [
        "breakfast": .breakfast, "brunch": .breakfast, "lunch": .lunch, "dinner": .dinner, "supper": .dinner,
        "snack": .snack, "snacks": .snack, "dessert": .snack,
    ]

    static func extractMealPhrases(_ t: inout String, into meals: inout [FoodMeal]) {
        let patterns: [(String, Int)] = [
            (#"\b(?:for|as|at|during|with)\s+(?:(?:my|a|an|the|some)\s+)?(breakfast|brunch|lunch|dinner|supper|snack|dessert)\b"#, 1),
            (#"\b(this morning|tonight|this evening|last night)\b"#, 1),
        ]
        for (p, g) in patterns {
            let r = rx(p)
            while true {
                let ns = t as NSString
                guard let m = r.firstMatch(in: t, range: NSRange(location: 0, length: ns.length)) else { break }
                let word = ns.substring(with: m.range(at: g))
                if let meal = mealWords[word] { meals.append(meal) }
                else if word == "this morning" { meals.append(.breakfast) }
                else { meals.append(.dinner) }
                t = ns.replacingCharacters(in: m.range, with: " ")
            }
        }
        t = rx(#"\s+"#).stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: " ")
            .trimmingCharacters(in: .whitespaces)
    }

    // MARK: - Verb

    /// The words after the eating verb, and a meal if the verb implies one ("snacked on").
    static func objectAfterVerb(_ t: String) -> (String, FoodMeal?)? {
        let w = t.split(separator: " ").map(String.init)
        for (i, word) in w.enumerated() {
            let prev = i > 0 ? w[i - 1] : ""
            let next = i + 1 < w.count ? w[i + 1] : ""
            var start = i + 1
            var meal: FoodMeal?
            switch word {
            case "ate", "drank": break
            case "had": if next == "eaten" || next == "been" { continue }
            case "having", "eating": if prev != "im" && prev != "am" { continue }
            case "eaten": if !["ive", "have", "had"].contains(prev) { continue }
            case "snacked": meal = .snack; if next == "on" { start += 1 }
            default: continue
            }
            guard start < w.count else { return nil }
            return (w[start...].joined(separator: " "), meal)
        }
        return nil
    }

    // MARK: - Items

    private static let protectedCompounds = [
        "mac and cheese", "fish and chips", "salt and pepper", "peanut butter and jelly", "pb and j",
        "rice and beans", "bread and butter", "surf and turf", "half and half", "chips and salsa",
    ]

    static func splitItems(_ obj: String) -> [String] {
        var s = obj
        for c in protectedCompounds { s = s.replacingOccurrences(of: c, with: c.replacingOccurrences(of: " and ", with: " \u{1} ")) }
        let r = rx(#"\s*(?:,|&|\+|;|\band\b|\bplus\b|\bthen\b|\balong with\b)\s*"#)
        s = r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "\u{2}")
        return s.split(separator: "\u{2}").map {
            $0.replacingOccurrences(of: " \u{1} ", with: " and ").trimmingCharacters(in: .whitespaces)
        }.filter { !$0.isEmpty }
    }

    private static let fillerPrefixes = ["some", "my", "the", "just", "also", "another", "like", "about", "around", "roughly", "approximately", "approx"]

    static func stripFillers(_ s: String) -> String {
        var w = s.split(separator: " ").map(String.init)
        while let f = w.first, fillerPrefixes.contains(f) { w.removeFirst() }
        return w.joined(separator: " ")
    }

    static func stripTrailing(_ s: String) -> String {
        var t = s.trimmingCharacters(in: CharacterSet(charactersIn: " .,!"))
        for suffix in [" as well", " too", " again", " today", " please", " earlier", " just now", " already"] where t.hasSuffix(suffix) {
            t = String(t.dropLast(suffix.count))
        }
        return t.trimmingCharacters(in: .whitespaces)
    }

    /// Pulls a stated calorie number ("300 calories", "a 500 calorie", "250 kcal") out of the segment.
    static func extractKcal(_ s: inout String) -> Int? {
        let r = rx(#"(?:\b(?:about|around|roughly|approximately|approx)\s+|~\s*)?\b(\d+(?:\.\d+)?)\s*-?\s*(?:kcal|calories|calorie|cals|cal)\b(?:\s+of\b)?"#)
        let ns = s as NSString
        guard let m = r.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)),
              let v = Double(ns.substring(with: m.range(at: 1))) else { return nil }
        s = ns.replacingCharacters(in: m.range, with: " ")
        s = rx(#"\s+"#).stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: " ")
            .trimmingCharacters(in: .whitespaces)
        return Int(v.rounded())
    }

    // MARK: - Quantity

    private static let numberWords: [String: Double] = [
        "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
        "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "twenty": 20,
    ]

    private static let unitMap: [String: String] = [
        "g": "g", "gram": "g", "grams": "g", "kg": "kg", "oz": "oz", "ounce": "oz", "ounces": "oz",
        "lb": "lb", "lbs": "lb", "pound": "lb", "pounds": "lb", "cup": "cup", "cups": "cup",
        "tbsp": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp", "tsp": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
        "slice": "slice", "slices": "slice", "piece": "piece", "pieces": "piece", "bowl": "bowl", "bowls": "bowl",
        "glass": "glass", "glasses": "glass", "can": "can", "cans": "can", "bottle": "bottle", "bottles": "bottle",
        "serving": "serving", "servings": "serving", "handful": "handful", "handfuls": "handful",
        "scoop": "scoop", "scoops": "scoop", "ml": "ml", "l": "l", "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    ]

    static func parseQty(_ seg: String) -> (FoodQty?, String) {
        let w = seg.split(separator: " ").map(String.init)
        guard let first = w.first else { return (nil, "") }
        var value: Double?
        var unit: String?
        var i = 0

        func number(_ s: String) -> Double? {
            if let n = numberWords[s] { return n }
            if let d = Double(s) { return d }
            let parts = s.split(separator: "/")
            if parts.count == 2, let a = Double(parts[0]), let b = Double(parts[1]), b != 0 { return a / b }
            return nil
        }

        if first == "half" {
            value = 0.5; i = 1
            if i < w.count, w[i] == "of" { i += 1 }
            if i < w.count, w[i] == "a" || w[i] == "an" { i += 1 }
        } else if first == "a" || first == "an" {
            i = 1
            if i < w.count {
                let n = w[i]
                if unitMap[n] != nil { value = 1 }
                else if n == "dozen" { value = 12; i += 1 }
                else if n == "couple" { value = 2; i += 1; if i < w.count, w[i] == "of" { i += 1 } }
                else if n == "lot" || n == "few" || n == "bunch" { i += 1; if i < w.count, w[i] == "of" { i += 1 } }
            }
        } else if let n = number(first) {
            value = n; i = 1
            // mixed number: "1 1/2 cups"
            if i < w.count, w[i].contains("/"), let f = number(w[i]), !first.contains("/") { value = n + f; i += 1 }
        } else if let m = rx(#"^(\d+(?:\.\d+)?)([a-z]+)$"#).firstMatch(in: first, range: NSRange(first.startIndex..., in: first)),
                  let u = unitMap[(first as NSString).substring(with: m.range(at: 2))] {
            value = Double((first as NSString).substring(with: m.range(at: 1)))
            unit = u; i = 1
        }

        if unit == nil, value != nil, i < w.count, let u = unitMap[w[i]] { unit = u; i += 1 }
        if (value != nil || i > 0), i < w.count, w[i] == "of" { i += 1 }

        var rest = w[i...].joined(separator: " ")
        if rest.isEmpty, let u = unit {
            // "two bars", "a bowl": the unit word is the item.
            let typed = i > 0 ? w[max(0, i - 1)] : u
            rest = typed
            return (value.map { FoodQty(value: $0) }, rest)
        }
        for p in ["of ", "the ", "some "] where rest.hasPrefix(p) { rest = String(rest.dropFirst(p.count)) }
        return (value.map { FoodQty(value: $0, unit: unit) }, rest)
    }

    // MARK: - Is it food at all?

    private static let nonFoodWords: Set<String> = [
        "meeting", "meetings", "call", "calls", "idea", "day", "week", "weekend", "time", "appointment", "fun",
        "problem", "problems", "headache", "fever", "accident", "talk", "conversation", "dream", "argument", "flight",
        "class", "shower", "nap", "workout", "trouble", "feeling", "thought", "chat", "interview", "haircut", "surgery",
        "issue", "issues", "moment", "chance", "trip", "fight", "doctor", "work", "homework", "errands", "exam", "lesson",
        "session", "bath", "walk", "sleep", "rest", "to", "it", "enough", "better", "been",
    ]

    static func looksLikeFood(_ item: String) -> Bool {
        let words = item.split(separator: " ").map(String.init)
        guard !words.isEmpty, words.count <= 6 else { return false }
        if words.count == 1, mealWords[words[0]] != nil { return false }   // "had lunch" names a meal, not a food
        guard words.contains(where: { $0.contains(where: { $0.isLetter }) }) else { return false }
        return !words.contains { nonFoodWords.contains($0) }
    }
}


