// Built by Hari - MIT License
import Foundation

/// Demo mode: the app shows made-up data so it can be filmed without private details.
/// On when the launch flag `--hariai-demo` is given, HARIAI_DEMO=1, or the app preference `defaultsFlag` (UserDefaults
/// key "hariai.demo") is true. None of these is read from the data folder, so deciding never touches real data.
/// `AppWiring.build` then builds the demo services instead of the real ones.
public enum DemoMode {
    public static let flag = "--hariai-demo"

    public static func isOn(defaultsFlag: Bool = false,
                            environment: [String: String] = ProcessInfo.processInfo.environment,
                            arguments: [String] = CommandLine.arguments) -> Bool {
        if defaultsFlag { return true }
        if arguments.contains(flag) { return true }
        let v = environment["HARIAI_DEMO"]?.trimmingCharacters(in: .whitespaces).lowercased()
        return v == "1" || v == "true" || v == "yes"
    }
}

/// The fixed pages the apps ask data for.
public enum DemoPage: String, CaseIterable, Sendable {
    case home, notes, timers, stats, food, weather, markets
}

/// A brain with believable fake data. Same `Brain` protocol as the real brains (ask), plus the two other fixed calls the
/// apps make: `log` (an entry is saved) and `pageData` (each screen's data), plus the dock providers.
/// Every answer is deterministic. It holds no paths and no store, makes no network calls and writes nothing to disk,
/// so the real store cannot be touched while demo mode is on. Markets show index quotes only, never positions or P&L.
public final class DemoBrain: Brain, DockMacStatsProvider, DockPCStatsProvider, DockNowPlayingProvider,
                              DockScheduleProvider, DockBrainProvider, StatsProvider, @unchecked Sendable {
    public static let personName = "Alex"
    public let id = "demo"
    public let kind: BrainKind = .local

    private let lock = NSLock()
    private var entries: [ActionRecord] = []
    /// A fixed moment so every answer is the same on every run.
    public let now: Date

    public init(now: Date = Date(timeIntervalSince1970: 1_767_268_800)) { self.now = now }   // 2026-01-01 12:00 UTC

    // MARK: ask

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        let reply = DemoBrain.answer(for: request.messages.last(where: { $0.role == .user })?.content ?? "")
        return AsyncThrowingStream { c in
            for word in reply.split(separator: " ", omittingEmptySubsequences: false) { c.yield(String(word) + " ") }
            c.finish()
        }
    }

    public func probe() async -> Bool { true }

    public static func answer(for question: String) -> String {
        let q = question.lowercased()
        if q.contains("weather") || q.contains("rain") { return "It is 18 degrees and partly cloudy in Demo City, Alex, with a light breeze. A good day for a walk." }
        if q.contains("timer") { return "You have two timers running: Tea, 4 minutes left, and Laundry, 22 minutes left." }
        if q.contains("note") { return "Your latest note is Weekend plans. You also have Grocery list and Book ideas." }
        if q.contains("eat") || q.contains("food") || q.contains("calorie") || q.contains("lunch") { return "So far today you logged oatmeal, a chicken wrap and an apple, about 1,240 calories." }
        if q.contains("stock") || q.contains("market") || q.contains("spy") || q.contains("index") { return "The sample index DEMO1 is at 612.40, up 0.4 percent. These are made-up demo quotes, not real prices." }
        if q.contains("hello") || q.contains("hi ") || q == "hi" || q.contains("who am i") { return "Hi Alex! What can I do for you today?" }
        return "Sure, Alex. This is a demo answer, so nothing here comes from your real data."
    }

    // MARK: log

    /// Keeps the entry in memory only. Nothing is written to actions.log or anywhere else.
    public func log(_ record: ActionRecord) { lock.lock(); entries.append(record); lock.unlock() }
    public func loggedEntries() -> [ActionRecord] { lock.lock(); defer { lock.unlock() }; return entries }

    // MARK: page data

    public func pageData(_ page: DemoPage) -> JSONValue {
        switch page {
        case .home:
            return .object(["person": .string(Self.personName), "greeting": .string("Good afternoon, Alex"),
                            "next": .string("Call the dentist at 15:00"), "brain": .string("demo")])
        case .notes:
            return .object(["notes": .array(Self.notes.map { .object(["title": .string($0.0), "text": .string($0.1)]) })])
        case .timers:
            return .object(["timers": .array(timers().map {
                .object(["id": .string($0.id), "label": .string($0.label), "seconds_left": .number($0.endsAt.timeIntervalSince(now)), "ringing": .bool($0.isRinging)])
            })])
        case .stats:
            return .object(["cpu_load": .number(23), "cpu_temp": .number(48), "ram_used_gb": .number(9.4), "ram_total_gb": .number(32), "uptime_hours": .number(31.5)])
        case .food:
            return .object(["day": .string("2026-01-01"), "total_calories": .number(1240),
                            "items": .array(Self.food.map { .object(["meal": .string($0.0), "item": .string($0.1), "calories": .number($0.2)]) })])
        case .weather:
            return .object(["place": .string("Demo City"), "temp_c": .number(18), "summary": .string("Partly cloudy"), "wind_kph": .number(11),
                            "week": .array(["Sun", "Mon", "Tue", "Wed", "Thu"].enumerated().map { .object(["day": .string($1), "high_c": .number(Double(19 + $0 % 3)), "low_c": .number(Double(11 + $0 % 2))]) })])
        case .markets:
            return .object(["sample": .bool(true), "label": .string("Demo data"), "quotes": .array(Self.quotes.map {
                .object(["symbol": .string($0.0), "name": .string($0.1), "price": .number($0.2), "change_pct": .number($0.3)])
            })])
        }
    }

    public func snapshot() async -> JSONValue { pageData(.stats) }

    static let notes: [(String, String)] = [
        ("Weekend plans", "Hike on Saturday, board games with friends in the evening."),
        ("Grocery list", "Oats, bananas, chicken, rice, olive oil, coffee."),
        ("Book ideas", "A short story about a lighthouse keeper who collects postcards."),
    ]
    static let food: [(String, String, Double)] = [("Breakfast", "Oatmeal with berries", 320), ("Lunch", "Chicken wrap", 640), ("Snack", "Apple", 95), ("Snack", "Yogurt", 185)]
    /// Clearly fictional symbols (no real ticker carries a made-up price). Never positions, never P&L.
    static let quotes: [(String, String, Double, Double)] = [
        ("DEMO1", "Demo Large Index (sample)", 612.40, 0.4), ("DEMO2", "Demo Tech Index (sample)", 538.15, 0.7),
        ("DEMO3", "Demo Industrial Index (sample)", 441.90, 0.2), ("DEMO4", "Demo Small Cap Index (sample)", 231.35, -0.3),
    ]

    // MARK: dock providers

    public func macStats() -> DockMacStats? { DockMacStats(cpuLoad: 23, cpuTemp: 48, ramUsedGB: 9.4, ramTotalGB: 32) }
    public func pcStats() -> [DockPCStats] {
        [DockPCStats(deviceID: "demo-pc", name: "Alex's PC", link: .live, receivedAt: now, cpuLoad: 31, cpuTemp: 55, gpuLoad: 12, gpuTemp: 44,
                     ramUsedGB: 14.2, ramTotalGB: 32, gaming: false)]
    }
    public func nowPlaying() -> DockNowPlaying? { DockNowPlaying(title: "Sample Song", artist: "Demo Band", isPlaying: true) }
    public func timers() -> [DockTimerItem] {
        [DockTimerItem(id: "demo-timer-1", label: "Tea", endsAt: now.addingTimeInterval(240)),
         DockTimerItem(id: "demo-timer-2", label: "Laundry", endsAt: now.addingTimeInterval(1320))]
    }
    public func reminders() -> [DockReminderItem] {
        [DockReminderItem(id: "demo-rem-1", title: "Call the dentist", due: now.addingTimeInterval(10_800)),
         DockReminderItem(id: "demo-rem-2", title: "Water the plants", due: nil, isDone: true)]
    }
    public func currentBrain() -> DockBrain? { .local }
}
