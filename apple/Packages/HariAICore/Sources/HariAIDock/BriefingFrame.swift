// Built by Hari - MIT License
import Foundation

// DISPLAY model for the dock's briefing screen (the spoken text lives in BriefingModel.swift). Pure logic, no UI.
// All counting, caps, "N more" text and formatting happen here so the view only draws. Market is QUOTES ONLY.
// Fail soft: a missing source shows "Not connected", a source with nothing in it shows a dash or a short empty line.

public enum BriefingStrings {
    public static let dash = "—"
    public static let notConnected = "Not connected"
    public static let weatherTitle = "Weather + calendar"
    public static let marketTitle = "Market"
    public static let tasksTitle = "Tasks"
    public static let recapTitle = "Overnight"
    public static let preOpen = "Pre-open", close = "Close"
    public static let clearCalendar = "Calendar clear"
    public static let nothingOpen = "Nothing open"
    public static let noCommits = "No commits"
    public static func more(_ n: Int) -> String { "+\(n) more" }
}

public enum BriefingCardID: String, Equatable, Sendable { case weatherCalendar, market, tasks, recap }

public struct BriefingRow: Equatable, Sendable {
    public let label: String       // left column
    public let value: String       // right column, "" when none
    public init(label: String, value: String = "") { self.label = label; self.value = value }
}

public struct BriefingCard: Equatable, Sendable {
    public let id: BriefingCardID
    public let title: String
    public let rows: [BriefingRow]       // already capped
    public let moreText: String?         // "+N more" when rows were cut
    public let emptyText: String?        // shown when there are no rows
}

public struct BriefingFrame: Equatable, Sendable {
    public let title: String             // "Morning briefing" or "Catch-up"
    public let cards: [BriefingCard]     // always 4, in a fixed order, so the grid never reflows
    public let keepRecapUntilKeyPress: Bool
}

public struct BriefingFrameBuilder: Sendable {
    public var composer: BriefingComposer
    public var maxEvents = 3, maxTodos = 3, maxMovers = 3, maxRepos = 3
    public init(composer: BriefingComposer = BriefingComposer()) { self.composer = composer }

    public func build(_ input: BriefingInput, kind: BriefingKind = .morning, now: Date) -> BriefingFrame {
        let b = composer.compose(input, kind: kind, now: now)
        return BriefingFrame(title: b.title,
                             cards: [weatherCalendar(input), market(input, close: b.marketReadsAsClose), tasks(input), recap(input)],
                             keepRecapUntilKeyPress: b.recapStaysUntilKeyPress)
    }

    private func weatherCalendar(_ i: BriefingInput) -> BriefingCard {
        var rows: [BriefingRow] = []
        if let w = i.weather {
            let hl = [w.highDegrees.map { "High \(Self.deg($0))" }, w.lowDegrees.map { "Low \(Self.deg($0))" }].compactMap { $0 }
            if let n = w.nowDegrees { rows.append(BriefingRow(label: "Now", value: Self.deg(n))) }
            if !hl.isEmpty { rows.append(BriefingRow(label: hl.joined(separator: "  "))) }
            if let r = w.rainChancePercent { rows.append(BriefingRow(label: "Rain", value: "\(Int((min(max(r, 0), 100) / 10).rounded()) * 10)%")) }
            if rows.isEmpty { rows.append(BriefingRow(label: "Weather", value: BriefingStrings.dash)) }
        } else { rows.append(BriefingRow(label: "Weather", value: BriefingStrings.notConnected)) }
        var more: String?
        if let events = i.events {
            let sorted = events.sorted { $0.start < $1.start }
            if sorted.isEmpty { rows.append(BriefingRow(label: BriefingStrings.clearCalendar)) }
            rows += sorted.prefix(maxEvents).map { BriefingRow(label: Self.text($0.title), value: composer.clock($0.start)) }
            if sorted.count > maxEvents { more = BriefingStrings.more(sorted.count - maxEvents) }
        } else { rows.append(BriefingRow(label: "Calendar", value: BriefingStrings.notConnected)) }
        return BriefingCard(id: .weatherCalendar, title: BriefingStrings.weatherTitle, rows: rows, moreText: more, emptyText: nil)
    }

    private func market(_ i: BriefingInput, close: Bool) -> BriefingCard {
        var rows: [BriefingRow] = []
        func line(_ name: String, _ q: DeskQuote?) {
            guard let q, let c = BriefingComposer.change(q) else { return }
            rows.append(BriefingRow(label: name, value: Self.percent(c)))
        }
        line("S&P futures", i.es)
        line("Nasdaq futures", i.nq)
        if let v = i.vix?.price, v > 0 { rows.append(BriefingRow(label: "VIX", value: BriefingComposer.level(v))) }
        let skip: Set<String> = ["VIX", "^VIX", "ES", "NQ", "ES=F", "NQ=F", "/ES", "/NQ",
                                 (i.es?.symbol ?? "").uppercased(), (i.nq?.symbol ?? "").uppercased(), (i.vix?.symbol ?? "").uppercased()]
        let movers = i.deskQuotes.compactMap { q -> (DeskQuote, Double)? in
            guard !skip.contains(q.symbol.uppercased()), let c = BriefingComposer.change(q) else { return nil }
            return (q, c)
        }.sorted { abs($0.1) != abs($1.1) ? abs($0.1) > abs($1.1) : $0.0.symbol < $1.0.symbol }.prefix(maxMovers)
        rows += movers.map { BriefingRow(label: $0.0.symbol, value: Self.percent($0.1)) }
        let title = "\(BriefingStrings.marketTitle) · \(close ? BriefingStrings.close : BriefingStrings.preOpen)"
        return BriefingCard(id: .market, title: title, rows: rows, moreText: nil, emptyText: rows.isEmpty ? BriefingStrings.dash : nil)
    }

    private func tasks(_ i: BriefingInput) -> BriefingCard {
        let open = i.todos.sorted { $0.created < $1.created }
        let rows = open.prefix(maxTodos).map { BriefingRow(label: Self.text($0.title)) }
        let title = open.isEmpty ? BriefingStrings.tasksTitle : "\(BriefingStrings.tasksTitle) · \(open.count)"
        return BriefingCard(id: .tasks, title: title, rows: rows, moreText: open.count > maxTodos ? BriefingStrings.more(open.count - maxTodos) : nil,
                            emptyText: open.isEmpty ? BriefingStrings.nothingOpen : nil)
    }

    private func recap(_ i: BriefingInput) -> BriefingCard {
        let commits = i.commits.filter { c in
            guard let since = i.sinceLastSleep, let d = c.date else { return true }
            return d >= since
        }
        var counts: [String: Int] = [:]
        for c in commits { counts[Self.text(c.repo), default: 0] += 1 }
        let repos = counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
        let rows = repos.prefix(maxRepos).map { BriefingRow(label: $0.key, value: $0.value == 1 ? "1 commit" : "\($0.value) commits") }
        let title = commits.isEmpty ? BriefingStrings.recapTitle : "\(BriefingStrings.recapTitle) · \(commits.count)"
        return BriefingCard(id: .recap, title: title, rows: rows, moreText: repos.count > maxRepos ? BriefingStrings.more(repos.count - maxRepos) : nil,
                            emptyText: commits.isEmpty ? BriefingStrings.noCommits : nil)
    }

    // MARK: formatting (display, not speech)
    static func deg(_ v: Double) -> String { "\(Int(v.rounded()))°" }
    /// Signed, one decimal: "+0.5%", "-2.8%", "0.0%" when it rounds to flat.
    static func percent(_ pct: Double) -> String {
        let tenths = Int((abs(pct) * 10).rounded())
        if tenths == 0 { return "0.0%" }
        return "\(pct > 0 ? "+" : "-")\(tenths / 10).\(tenths % 10)%"
    }
    /// Trimmed single-line text; an empty title becomes a dash.
    static func text(_ s: String) -> String {
        let t = s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return t.isEmpty ? BriefingStrings.dash : t
    }
}
