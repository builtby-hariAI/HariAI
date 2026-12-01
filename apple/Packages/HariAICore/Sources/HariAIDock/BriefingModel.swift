// Built by Hari - MIT License
import Foundation

// MORNING BRIEFING (text to be read ALOUD). Pure logic, no UI, no network. Market part is QUOTES ONLY: no positions,
// quantity, P&L, balances, accounts or orders exist in these types. Every input is optional; a section with no data is
// left out silently. Output has no markdown, no emojis and no symbols that read badly aloud.

public struct BriefingWeather: Equatable, Sendable {
    public var nowDegrees: Double?, highDegrees: Double?, lowDegrees: Double?, rainChancePercent: Double?
    public init(nowDegrees: Double? = nil, highDegrees: Double? = nil, lowDegrees: Double? = nil, rainChancePercent: Double? = nil) {
        self.nowDegrees = nowDegrees; self.highDegrees = highDegrees; self.lowDegrees = lowDegrees; self.rainChancePercent = rainChancePercent
    }
}

public struct BriefingEvent: Equatable, Sendable {
    public let title: String, start: Date
    public init(title: String, start: Date) { self.title = title; self.start = start }
}

public struct BriefingTodo: Equatable, Sendable {
    public let title: String, created: Date
    public init(title: String, created: Date) { self.title = title; self.created = created }
}

public struct BriefingCommit: Equatable, Sendable {
    public let repo: String, subject: String, date: Date?
    public init(repo: String, subject: String, date: Date? = nil) { self.repo = repo; self.subject = subject; self.date = date }
}

public struct BriefingInput: Equatable, Sendable {
    public var weather: BriefingWeather?
    public var events: [BriefingEvent]?          // nil = unknown (skipped); empty = a clear calendar
    public var es: DeskQuote?, nq: DeskQuote?, vix: DeskQuote?
    public var deskQuotes: [DeskQuote]           // the desk list; movers are ranked from here
    public var todos: [BriefingTodo]
    public var commits: [BriefingCommit]
    public var sinceLastSleep: Date?             // commits older than this are ignored
    public init(weather: BriefingWeather? = nil, events: [BriefingEvent]? = nil, es: DeskQuote? = nil, nq: DeskQuote? = nil,
                vix: DeskQuote? = nil, deskQuotes: [DeskQuote] = [], todos: [BriefingTodo] = [],
                commits: [BriefingCommit] = [], sinceLastSleep: Date? = nil) {
        self.weather = weather; self.events = events; self.es = es; self.nq = nq; self.vix = vix
        self.deskQuotes = deskQuotes; self.todos = todos; self.commits = commits; self.sinceLastSleep = sinceLastSleep
    }
}

public enum BriefingKind: String, Equatable, Sendable { case morning, catchUp }

public enum BriefingSectionID: String, Equatable, Sendable { case weatherCalendar, market, tasks, recap }

public struct BriefingSection: Equatable, Sendable {
    public let id: BriefingSectionID
    public var sentences: [String]
    public var text: String { sentences.joined(separator: " ") }
}

public struct Briefing: Equatable, Sendable {
    public let kind: BriefingKind
    public let title: String                     // "Morning briefing" or "Catch-up" (display only)
    public let sections: [BriefingSection]
    public let marketReadsAsClose: Bool          // true from 16:00 US Eastern
    public let recapStaysUntilKeyPress: Bool     // flag for the view: catch-up keeps the recap up until a key press
    public let intro: String
    public var text: String { ([intro] + sections.map(\.text)).filter { !$0.isEmpty }.joined(separator: "\n") }
    public var wordCount: Int { text.split(whereSeparator: { $0.isWhitespace }).count }
    public var recapText: String? { sections.first { $0.id == .recap }?.text }
}

public struct BriefingComposer: Sendable {
    public var calendar: Calendar
    public var maxWords = 220                    // about 90 seconds of speech
    public var maxTodos = 3, maxMovers = 3, maxHighlights = 3
    public var closeHour = 16
    public init(calendar: Calendar = .current) { self.calendar = calendar }

    public func compose(_ input: BriefingInput, kind: BriefingKind = .morning, now: Date) -> Briefing {
        // US market close is 16:00 in America/New_York, whatever the device's zone is.
        var eastern = Calendar(identifier: .gregorian)
        eastern.timeZone = TimeZone(identifier: "America/New_York") ?? calendar.timeZone
        let close = eastern.component(.hour, from: now) >= closeHour
        let intro = kind == .catchUp ? "Here is your catch up." : "Good morning."
        func build(highlights: Bool) -> [BriefingSection] {
            [BriefingSection(id: .weatherCalendar, sentences: weatherCalendar(input)),
             BriefingSection(id: .market, sentences: market(input, close: close)),
             BriefingSection(id: .tasks, sentences: tasks(input)),
             BriefingSection(id: .recap, sentences: recap(input, highlights: highlights))].filter { !$0.sentences.isEmpty }
        }
        func words(_ s: [BriefingSection]) -> Int {
            ([intro] + s.flatMap(\.sentences)).reduce(0) { $0 + $1.split(whereSeparator: { $0.isWhitespace }).count }
        }
        var sections = build(highlights: true)
        if words(sections) > maxWords { sections = build(highlights: false) }
        while words(sections) > maxWords, !sections.isEmpty {       // last resort: drop trailing sentences
            sections[sections.count - 1].sentences.removeLast()
            if sections[sections.count - 1].sentences.isEmpty { sections.removeLast() }
        }
        return Briefing(kind: kind, title: kind == .catchUp ? "Catch-up" : "Morning briefing", sections: sections,
                        marketReadsAsClose: close, recapStaysUntilKeyPress: kind == .catchUp, intro: intro)
    }

    // MARK: 1. weather + calendar
    private func weatherCalendar(_ i: BriefingInput) -> [String] {
        var out: [String] = []
        if let w = i.weather {
            if let n = w.nowDegrees { out.append("Right now it is \(Self.degrees(n)).") }
            switch (w.highDegrees, w.lowDegrees) {
            case let (h?, l?): out.append("Today's high is \(Self.degrees(h)) and the low is \(Self.degrees(l)).")
            case let (h?, nil): out.append("Today's high is \(Self.degrees(h)).")
            case let (nil, l?): out.append("Today's low is \(Self.degrees(l)).")
            default: break
            }
            if let r = w.rainChancePercent {
                let p = Int((min(max(r, 0), 100) / 10).rounded()) * 10
                out.append(p == 0 ? "No rain is expected." : "The chance of rain is \(p) percent.")
            }
        }
        if let events = i.events {
            let sorted = events.sorted { $0.start < $1.start }
            if let first = sorted.first {
                out.append(sorted.count == 1 ? "You have one event today." : "You have \(sorted.count) events today.")
                out.append("First up is \(Self.speakable(first.title, maxWords: 10)) at \(clock(first.start)).")
            } else { out.append("Your calendar is clear today.") }
        }
        return out
    }

    // MARK: 2. market (quotes only)
    private func market(_ i: BriefingInput, close: Bool) -> [String] {
        var out: [String] = []
        let verb = close ? "finished" : "are"
        var first = true
        func line(_ name: String, _ q: DeskQuote?) {
            guard let q, let c = Self.change(q) else { return }
            let lead = first ? (close ? "At the close, " : "Before the open, ") : ""
            out.append("\(lead)\(name) \(verb) \(Self.move(c)).")
            first = false
        }
        line("S and P futures", i.es)
        line("Nasdaq futures", i.nq)
        if let v = i.vix?.price, v > 20 {
            out.append("The VIX \(close ? "closed" : "is") at \(Self.level(v)).\(v > 25 ? " That is high." : "")")
        }
        let skip: Set<String> = ["VIX", "^VIX", "ES", "NQ", "ES=F", "NQ=F", "/ES", "/NQ",
                                 (i.es?.symbol ?? "").uppercased(), (i.nq?.symbol ?? "").uppercased(), (i.vix?.symbol ?? "").uppercased()]
        let movers = i.deskQuotes.compactMap { q -> (DeskQuote, Double)? in
            guard !skip.contains(q.symbol.uppercased()), let c = Self.change(q) else { return nil }
            return (q, c)
        }.sorted { abs($0.1) != abs($1.1) ? abs($0.1) > abs($1.1) : $0.0.symbol < $1.0.symbol }.prefix(maxMovers)
        if !movers.isEmpty {
            let items = movers.map { "\(Self.speakable($0.0.symbol, maxWords: 1)) \(Self.move($0.1))" }
            out.append((close ? "Biggest movers today: " : "Top movers: ") + Self.join(items) + ".")
        }
        return out
    }

    // MARK: 3. tasks
    private func tasks(_ i: BriefingInput) -> [String] {
        let open = i.todos.sorted { $0.created < $1.created }
        guard !open.isEmpty else { return [] }
        let top = open.prefix(maxTodos).map { Self.speakable($0.title, maxWords: 10) }.filter { !$0.isEmpty }
        let count = open.count == 1 ? "You have one open task" : "You have \(open.count) open tasks"
        return top.isEmpty ? ["\(count)."] : ["\(count). Oldest first: \(Self.join(top))."]
    }

    // MARK: 4. overnight build recap
    private func recap(_ i: BriefingInput, highlights: Bool) -> [String] {
        let commits = i.commits.filter { c in
            guard let since = i.sinceLastSleep, let d = c.date else { return true }
            return d >= since
        }
        guard !commits.isEmpty else { return [] }
        var order: [String] = [], byRepo: [String: [String]] = [:]
        for c in commits {
            let repo = Self.speakable(c.repo, maxWords: 4)
            if byRepo[repo] == nil { order.append(repo) }
            byRepo[repo, default: []].append(c.subject)
        }
        let repos = order.sorted { a, b in
            let ca = byRepo[a]!.count, cb = byRepo[b]!.count
            return ca != cb ? ca > cb : a < b
        }
        var out = ["Overnight build recap."]
        for r in repos {
            let subs = byRepo[r]!
            let n = subs.count
            var s = "\(r) had \(n == 1 ? "one commit" : "\(n) commits")."
            if highlights {
                var seen = Set<String>(), picks: [String] = []
                for sub in subs {
                    let t = Self.speakable(Self.stripPrefix(sub), maxWords: 12)
                    if !t.isEmpty, seen.insert(t.lowercased()).inserted { picks.append(t) }
                    if picks.count == maxHighlights { break }
                }
                if !picks.isEmpty { s += " Highlights: \(Self.join(picks))." }
            }
            out.append(s)
        }
        return out
    }

    // MARK: spoken formatting
    private func clock(_ d: Date) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: d)
        let h = c.hour ?? 0, m = c.minute ?? 0
        let h12 = h % 12 == 0 ? 12 : h % 12
        let ap = h < 12 ? "AM" : "PM"
        if h == 12 && m == 0 { return "noon" }
        return m == 0 ? "\(h12) \(ap)" : "\(h12):\(m < 10 ? "0\(m)" : "\(m)") \(ap)"
    }
    static func degrees(_ v: Double) -> String {
        let r = Int(v.rounded()); return r < 0 ? "minus \(-r) degrees" : "\(r) degrees"
    }
    static func change(_ q: DeskQuote) -> Double? { q.previousClose > 0 ? (q.price - q.previousClose) / q.previousClose * 100 : nil }
    static func move(_ pct: Double) -> String {
        let a = abs(pct)
        let tenth = (a * 10).rounded() / 10
        if tenth == 0 { return "flat" }
        let text = a < 10 ? "\(Int(tenth)).\(Int((tenth * 10).rounded()) % 10)" : String(Int(a.rounded()))
        return "\(pct > 0 ? "up" : "down") \(text) percent"
    }
    static func level(_ v: Double) -> String {
        let t = Int((v * 10).rounded()); return "\(t / 10).\(t % 10)"
    }
    static func join(_ items: [String]) -> String {
        switch items.count {
        case 0: return ""
        case 1: return items[0]
        case 2: return "\(items[0]) and \(items[1])"
        default: return items.dropLast().joined(separator: ", ") + ", and " + items.last!
        }
    }
    static func stripPrefix(_ s: String) -> String {
        s.replacingOccurrences(of: #"^\s*\w+(\([^)]*\))?!?:\s*"#, with: "", options: .regularExpression)
    }
    /// Makes arbitrary text safe to read aloud: no hashes (commit ids or issue numbers), no markdown or symbols, no emojis.
    static func speakable(_ raw: String, maxWords: Int = 12) -> String {
        var s = raw
        s = s.replacingOccurrences(of: #"\b(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{7,40}\b"#, with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\(?#\d+\)?"#, with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: "%", with: " percent ").replacingOccurrences(of: "&", with: " and ")
            .replacingOccurrences(of: "+", with: " plus ").replacingOccurrences(of: "->", with: " to ")
        var kept = String.UnicodeScalarView()
        for u in s.unicodeScalars {
            if u.value >= 0x1F000 || (0x2190...0x2BFF).contains(u.value) || (0xFE00...0xFE0F).contains(u.value) || u.value == 0x200D { continue }
            kept.append(u)
        }
        let bad = CharacterSet(charactersIn: "-_#*`~^|<>[]{}()\\/@=\"$;:!?\u{2013}\u{2014}\u{2022}")
        var cleaned = String.UnicodeScalarView()
        for u in kept { cleaned.append(bad.contains(u) ? " " : u) }
        let edge = CharacterSet(charactersIn: "'\u{2019}\u{2018}")   // keep it's, don't, Hari's; drop stray quote marks
        var w = String(cleaned).split(whereSeparator: { $0.isWhitespace }).map { $0.trimmingCharacters(in: edge) }.filter { !$0.isEmpty }
        if w.count > maxWords { w = Array(w.prefix(maxWords)) }
        return w.joined(separator: " ")
    }
}
