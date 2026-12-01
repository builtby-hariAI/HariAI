// Built by Hari - MIT License
import Foundation

/// Why a voice draft deserves a closer look before the user says yes.
public enum FoodVoiceDoubt: String, Equatable, Sendable {
    /// No meal was spoken; the meal comes from the time of day.
    case mealGuessedFromTime
    /// A calorie number came after several items ("eggs and toast 400 calories"); it may belong to one or all.
    case caloriesUnclear
}

public enum FoodVoiceResult: Equatable, Sendable {
    case empty
    case notFood
    /// A draft the user must confirm. Nothing has been saved.
    case draft(FoodLogDraft, doubts: [FoodVoiceDoubt])

    /// True for every draft: a spoken line never saves itself. Call `FoodLogDraft.confirm(into:)` only after a yes.
    public var needsConfirmation: Bool { if case .draft = self { return true } else { return false } }
    public var draft: FoodLogDraft? { if case .draft(let d, _) = self { return d } else { return nil } }
    public var doubts: [FoodVoiceDoubt] { if case .draft(_, let d) = self { return d } else { return [] } }
}

/// Turns a spoken line ("log two eggs and toast for breakfast", "add a protein shake") into a food-log draft.
/// Deterministic text rules only: no network, no AI, no audio. It builds on `FoodLogParser`.
public struct FoodVoiceParser: Sendable {
    public var base: FoodLogParser
    public init(calendar: Calendar = .current) { base = FoodLogParser(calendar: calendar, inferMealFromTime: true) }

    public func parse(_ line: String, now: Date = Date()) -> FoodVoiceResult {
        var t = FoodLogParser.normalize(line)
        if t.isEmpty { return .empty }
        t = t.replacingOccurrences(of: ",", with: " ")
        t = t.split(separator: " ").joined(separator: " ")
        t = Self.numberWordsToDigits(t)
        t = Self.stripPoliteness(t)
        let (body, isCommand) = Self.stripCommand(t)
        if body.isEmpty { return .notFood }

        // "I had ..." / "ate ..." is kept as is; "log ..." / "add ..." gets an eating verb in front.
        let hasVerb = FoodLogParser.objectAfterVerb(body) != nil
        if !hasVerb && !isCommand { return .notFood }   // bare "two eggs" with no verb or command: too loose
        let sentence = Self.rewriteToMeal(hasVerb ? body : "ate " + body)

        guard let parsed = base.parse(sentence, now: now).draft else { return .notFood }
        let draft = FoodLogDraft(entries: parsed.entries, sourceText: line)

        var doubts: [FoodVoiceDoubt] = []
        var noInfer = base
        noInfer.inferMealFromTime = false
        if noInfer.parse(sentence, now: now).draft?.meal == FoodMeal.unknown, draft.meal != .unknown {
            doubts.append(.mealGuessedFromTime)
        }
        if draft.entries.count > 1, Self.trailingCalories(sentence) { doubts.append(.caloriesUnclear) }
        return .draft(draft, doubts: doubts)
    }

    // MARK: - Spoken-line cleanup

    private static let politePrefixes = [
        "hey", "ok", "okay", "please", "can you", "could you", "would you", "will you", "id like you to",
        "i want you to", "i need you to", "go ahead and", "just", "also",
    ]

    static func stripPoliteness(_ s: String) -> String {
        var t = s
        var changed = true
        while changed {
            changed = false
            for p in politePrefixes where t.hasPrefix(p + " ") {
                t = String(t.dropFirst(p.count + 1)).trimmingCharacters(in: .whitespaces); changed = true
            }
        }
        for tail in [" for me", " please", " thanks", " thank you"] where t.hasSuffix(tail) {
            t = String(t.dropLast(tail.count))
        }
        return t
    }

    private static let commands = [
        "write down", "put down", "make a note of", "make a note that", "log that", "track that", "record that", "add that",
        "log", "add", "track", "record", "enter", "note", "save",
    ]

    private static let destinations = [
        " to my food log", " in my food log", " to the food log", " in the food log", " to my log", " in my log",
        " to my diary", " in my diary", " to my food diary", " to my tracker", " in my tracker",
    ]

    /// Removes a leading command ("log", "add") and a trailing destination ("to my food log").
    static func stripCommand(_ s: String) -> (String, Bool) {
        var t = s
        var found = false
        for c in commands where t.hasPrefix(c + " ") {
            t = String(t.dropFirst(c.count + 1)); found = true; break
        }
        for d in destinations where t.contains(d + " ") || t.hasSuffix(d) {
            t = t.hasSuffix(d) ? String(t.dropLast(d.count)) : t.replacingOccurrences(of: d + " ", with: " ")
            found = true
        }
        return (t.trimmingCharacters(in: .whitespaces), found)
    }

    /// "add oatmeal to my breakfast" becomes "... for breakfast" so the meal is picked up.
    static func rewriteToMeal(_ s: String) -> String {
        let r = try! NSRegularExpression(pattern: #"\b(?:to|into|under)\s+(?:(?:my|the)\s+)?(breakfast|brunch|lunch|dinner|supper|snack|snacks)\b"#)
        return r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "for $1")
    }

    /// "... 400 calories", "... 400 calories for lunch": the number is not glued to one food ("a 300 calorie bar").
    private static func trailingCalories(_ s: String) -> Bool {
        s.range(of: #"\b\d+\s*-?\s*(kcal|calories|calorie|cals|cal)\s*(?:(?:for|at|with|as|during)\b.*)?$"#, options: .regularExpression) != nil
    }

    // MARK: - Number words

    private static let ones: [String: Int] = [
        "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
        "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
        "seventeen": 17, "eighteen": 18, "nineteen": 19,
    ]
    private static let tens: [String: Int] = [
        "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
    ]

    private enum Piece { case one, ten, hundred, thousand }

    /// "five hundred and fifty" -> "550", "twenty one" -> "21", "a hundred" -> "100". Other words are untouched.
    static func numberWordsToDigits(_ s: String) -> String {
        let words = s.replacingOccurrences(of: "-", with: " ").split(separator: " ").map(String.init)
        func piece(_ w: String) -> Piece? {
            if ones[w] != nil { return .one }
            if tens[w] != nil { return .ten }
            if w == "hundred" { return .hundred }
            if w == "thousand" { return .thousand }
            return nil
        }
        var out: [String] = []
        var i = 0
        while i < words.count {
            let w = words[i]
            let aBig = w == "a" && i + 1 < words.count && (words[i + 1] == "hundred" || words[i + 1] == "thousand")
            guard piece(w) != nil || aBig else { out.append(w); i += 1; continue }

            var total = 0, current = 0
            var last: Piece?
            var j = i
            if aBig { current = 1; last = .one; j += 1 }
            loop: while j < words.count {
                let x = words[j]
                switch piece(x) {
                case .one?:
                    if last == .one || last == .ten && ones[x]! >= 10 { break loop }
                    if last == .one { break loop }
                    current += ones[x]!; last = .one
                case .ten?:
                    if last == .one || last == .ten { break loop }
                    current += tens[x]!; last = .ten
                case .hundred?:
                    if last == .hundred || last == .thousand || (last == nil && current != 0) { break loop }
                    current = (current == 0 ? 1 : current) * 100; last = .hundred
                case .thousand?:
                    if last == .thousand { break loop }
                    total += (current == 0 ? 1 : current) * 1000; current = 0; last = .thousand
                case nil:
                    // "one hundred and fifty": "and" joins only after hundred/thousand and before a small number.
                    if x == "and", last == .hundred || last == .thousand, j + 1 < words.count,
                       let p = piece(words[j + 1]), p == .one || p == .ten { break }
                    break loop
                }
                j += 1
            }
            guard j > i else { out.append(w); i += 1; continue }
            out.append(String(total + current))
            i = j
        }
        return out.joined(separator: " ")
    }
}
