// Built by Hari - MIT License
import Foundation

// Pure logic for the dock's free-mode screen (weekends / free time). The view is built elsewhere.
// Real sources (vault reader, weather, music, city events) plug in through the protocols below.

public enum FreeModeStrings {
    public static let finishTitle = "Finish"
    public static let ideasTitle = "Ideas"
    public static let gymFoodTitle = "Gym + food"
    public static let funTitle = "Fun"
    public static let dash = "—"
    public static let nothingOpen = "Nothing open"
    public static let noIdeas = "No ideas yet"
    public static let restDay = "Rest day"
    public static let noPlan = "No plan"
    public static let notConnected = "Not connected"
    public static let nothingPlaying = "Nothing playing"
    public static let nothingToDo = "Nothing nearby"
    public static let today = "today"
    public static let day = "day", days = "days"
    public static func ageText(_ n: Int) -> String { n <= 0 ? today : "\(n) \(n == 1 ? day : days)" }
}

// MARK: Source types

public struct FreeModeTask: Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case project, todo }
    public var title: String
    public var file: String
    public var date: Date
    public var kind: Kind
    public init(title: String, file: String, date: Date, kind: Kind = .todo) {
        self.title = title; self.file = file; self.date = date; self.kind = kind
    }
}

public struct FreeModeIdea: Equatable, Sendable {
    public var title: String
    public var firstLine: String
    public var date: Date
    public init(title: String, firstLine: String = "", date: Date) {
        self.title = title; self.firstLine = firstLine; self.date = date
    }
}

public struct FreeModeGymPlan: Equatable, Sendable {
    public var isTrainingDay: Bool
    public var title: String
    public var items: [String]
    public init(isTrainingDay: Bool, title: String, items: [String]) {
        self.isTrainingDay = isTrainingDay; self.title = title; self.items = items
    }
}

public struct FreeModeWeather: Equatable, Sendable {
    public var temperature: Double
    public var high: Double
    public var low: Double
    public var condition: String
    public init(temperature: Double, high: Double, low: Double, condition: String = "") {
        self.temperature = temperature; self.high = high; self.low = low; self.condition = condition
    }
}

public struct FreeModeNowPlaying: Equatable, Sendable {
    public var title: String
    public var artist: String
    public init(title: String, artist: String = "") { self.title = title; self.artist = artist }
}

public struct FreeModeActivity: Equatable, Sendable {
    public var title: String
    public var detail: String
    public init(title: String, detail: String = "") { self.title = title; self.detail = detail }
}

// MARK: Provider protocols (nil / empty = nothing to show)

public protocol FreeModeTaskSource: Sendable { func openTasks() -> [FreeModeTask] }
public protocol FreeModeIdeaSource: Sendable { func inboxIdeas() -> [FreeModeIdea] }
public protocol FreeModeGymSource: Sendable { func gymPlan(on day: Date) -> FreeModeGymPlan? }
/// nil means no food data for the day.
public protocol FreeModeFoodSource: Sendable { func foodToday(on day: Date) -> [String]? }
public protocol FreeModeWeatherSource: Sendable { func weatherNow() -> FreeModeWeather? }
public protocol FreeModeNowPlayingSource: Sendable { func nowPlaying() -> FreeModeNowPlaying? }
public protocol FreeModeActivitySource: Sendable { func thingsToDo(limit: Int) -> [FreeModeActivity] }

/// Everything the model reads. A nil member means that source is not connected.
public struct FreeModeSources: Sendable {
    public var tasks: FreeModeTaskSource?
    public var ideas: FreeModeIdeaSource?
    public var gym: FreeModeGymSource?
    public var food: FreeModeFoodSource?
    public var weather: FreeModeWeatherSource?
    public var nowPlaying: FreeModeNowPlayingSource?
    public var activities: FreeModeActivitySource?
    public init(tasks: FreeModeTaskSource? = nil, ideas: FreeModeIdeaSource? = nil, gym: FreeModeGymSource? = nil,
                food: FreeModeFoodSource? = nil, weather: FreeModeWeatherSource? = nil,
                nowPlaying: FreeModeNowPlayingSource? = nil, activities: FreeModeActivitySource? = nil) {
        self.tasks = tasks; self.ideas = ideas; self.gym = gym; self.food = food
        self.weather = weather; self.nowPlaying = nowPlaying; self.activities = activities
    }
}

// MARK: Stubs (fixed data; used until real sources exist, and in tests)

public struct StubTaskSource: FreeModeTaskSource {
    public var items: [FreeModeTask]
    public init(_ items: [FreeModeTask] = []) { self.items = items }
    public func openTasks() -> [FreeModeTask] { items }
}
public struct StubIdeaSource: FreeModeIdeaSource {
    public var items: [FreeModeIdea]
    public init(_ items: [FreeModeIdea] = []) { self.items = items }
    public func inboxIdeas() -> [FreeModeIdea] { items }
}
public struct StubGymSource: FreeModeGymSource {
    public var plan: FreeModeGymPlan?
    public init(_ plan: FreeModeGymPlan? = nil) { self.plan = plan }
    public func gymPlan(on day: Date) -> FreeModeGymPlan? { plan }
}
public struct StubFoodSource: FreeModeFoodSource {
    public var items: [String]?
    public init(_ items: [String]? = nil) { self.items = items }
    public func foodToday(on day: Date) -> [String]? { items }
}
public struct StubWeatherSource: FreeModeWeatherSource {
    public var value: FreeModeWeather?
    public init(_ value: FreeModeWeather? = nil) { self.value = value }
    public func weatherNow() -> FreeModeWeather? { value }
}
public struct StubNowPlayingSource: FreeModeNowPlayingSource {
    public var value: FreeModeNowPlaying?
    public init(_ value: FreeModeNowPlaying? = nil) { self.value = value }
    public func nowPlaying() -> FreeModeNowPlaying? { value }
}
public struct StubActivitySource: FreeModeActivitySource {
    public var items: [FreeModeActivity]
    public init(_ items: [FreeModeActivity] = []) { self.items = items }
    public func thingsToDo(limit: Int) -> [FreeModeActivity] { Array(items.prefix(max(0, limit))) }
}

// MARK: Options

public struct FreeModeOptions: Equatable, Codable, Sendable {
    public var showFinish = true
    public var showIdeas = true
    public var showGymFood = true
    public var showFun = true
    public var finishCount = 5
    public var ideaCount = 4
    public var activityCount = 3
    public var useFahrenheit = false
    public init() {}
    enum Keys: String, CodingKey {
        case showFinish, showIdeas, showGymFood, showFun, finishCount, ideaCount, activityCount, useFahrenheit
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        showFinish = (try? c.decodeIfPresent(Bool.self, forKey: .showFinish)) ?? showFinish
        showIdeas = (try? c.decodeIfPresent(Bool.self, forKey: .showIdeas)) ?? showIdeas
        showGymFood = (try? c.decodeIfPresent(Bool.self, forKey: .showGymFood)) ?? showGymFood
        showFun = (try? c.decodeIfPresent(Bool.self, forKey: .showFun)) ?? showFun
        finishCount = (try? c.decodeIfPresent(Int.self, forKey: .finishCount)) ?? finishCount
        ideaCount = (try? c.decodeIfPresent(Int.self, forKey: .ideaCount)) ?? ideaCount
        activityCount = (try? c.decodeIfPresent(Int.self, forKey: .activityCount)) ?? activityCount
        useFahrenheit = (try? c.decodeIfPresent(Bool.self, forKey: .useFahrenheit)) ?? useFahrenheit
    }
}

// MARK: Frame

public struct FreeModeRow: Equatable, Sendable {
    public var title: String
    public var detail: String
    public init(_ title: String, _ detail: String = "") { self.title = title; self.detail = detail }
}

public struct FreeModeFinishSection: Equatable, Sendable {
    public var title: String
    public var rows: [FreeModeRow]
    public var totalCount: Int
    public var emptyText: String?        // set when rows is empty, never blank
    /// "3 more" when some open tasks don't fit, else nil.
    public var moreText: String? { totalCount > rows.count ? "\(totalCount - rows.count) more" : nil }
}
public struct FreeModeIdeasSection: Equatable, Sendable {
    public var title: String
    public var rows: [FreeModeRow]
    public var emptyText: String?
}
public struct FreeModeGymFoodSection: Equatable, Sendable {
    public var title: String
    public var gymHeadline: String
    public var gymItems: [String]
    public var isRestDay: Bool
    public var foodLines: [String]       // ["Not connected"] when no source
}
public struct FreeModeFunSection: Equatable, Sendable {
    public var title: String
    public var weatherNow: String
    public var weatherRange: String      // "hi / lo"
    public var nowPlaying: String
    public var activities: [FreeModeRow]
    public var activitiesEmptyText: String?
}

/// A nil section is switched off in the options.
public struct FreeModeFrame: Equatable, Sendable {
    public var finish: FreeModeFinishSection?
    public var ideas: FreeModeIdeasSection?
    public var gymFood: FreeModeGymFoodSection?
    public var fun: FreeModeFunSection?
}

public enum FreeModeModel {
    public static func build(now: Date, sources: FreeModeSources, options: FreeModeOptions = FreeModeOptions(),
                             calendar: Calendar = .current) -> FreeModeFrame {
        FreeModeFrame(
            finish: options.showFinish ? finish(now, sources, options, calendar) : nil,
            ideas: options.showIdeas ? ideas(sources, options) : nil,
            gymFood: options.showGymFood ? gymFood(now, sources) : nil,
            fun: options.showFun ? fun(sources, options) : nil)
    }

    public static func ageDays(from date: Date, to now: Date, calendar: Calendar) -> Int {
        let a = calendar.startOfDay(for: date), b = calendar.startOfDay(for: now)
        return max(0, calendar.dateComponents([.day], from: a, to: b).day ?? 0)
    }

    static func finish(_ now: Date, _ s: FreeModeSources, _ o: FreeModeOptions, _ cal: Calendar) -> FreeModeFinishSection {
        let all = (s.tasks?.openTasks() ?? []).sorted { $0.date < $1.date }   // oldest first
        let rows = all.prefix(max(0, o.finishCount)).map { t -> FreeModeRow in
            let age = FreeModeStrings.ageText(ageDays(from: t.date, to: now, calendar: cal))
            return FreeModeRow(t.title, [t.file, age].filter { !$0.isEmpty }.joined(separator: " · "))
        }
        let empty: String? = rows.isEmpty ? (s.tasks == nil ? FreeModeStrings.notConnected : FreeModeStrings.nothingOpen) : nil
        return FreeModeFinishSection(title: FreeModeStrings.finishTitle, rows: Array(rows), totalCount: all.count, emptyText: empty)
    }

    static func ideas(_ s: FreeModeSources, _ o: FreeModeOptions) -> FreeModeIdeasSection {
        let rows = (s.ideas?.inboxIdeas() ?? []).sorted { $0.date > $1.date }
            .prefix(max(0, o.ideaCount)).map { FreeModeRow($0.title, $0.firstLine) }
        let empty: String? = rows.isEmpty ? (s.ideas == nil ? FreeModeStrings.notConnected : FreeModeStrings.noIdeas) : nil
        return FreeModeIdeasSection(title: FreeModeStrings.ideasTitle, rows: Array(rows), emptyText: empty)
    }

    /// Gym items and food lines shown at most, so the card fits the 720p dock.
    public static let maxListLines = 5

    static func gymFood(_ now: Date, _ s: FreeModeSources) -> FreeModeGymFoodSection {
        let headline: String, items: [String], rest: Bool
        if let p = s.gym?.gymPlan(on: now) {
            rest = !p.isTrainingDay
            headline = p.title.isEmpty ? (rest ? FreeModeStrings.restDay : FreeModeStrings.noPlan) : p.title
            items = Array(p.items.prefix(maxListLines))
        } else {
            rest = false
            headline = s.gym == nil ? FreeModeStrings.notConnected : FreeModeStrings.noPlan
            items = []
        }
        var foodLines = [s.food == nil ? FreeModeStrings.notConnected : FreeModeStrings.dash]
        if let f = s.food?.foodToday(on: now), !f.isEmpty { foodLines = Array(f.prefix(maxListLines)) }
        return FreeModeGymFoodSection(title: FreeModeStrings.gymFoodTitle, gymHeadline: headline, gymItems: items,
                                      isRestDay: rest, foodLines: foodLines)
    }

    static func temp(_ c: Double, _ fahrenheit: Bool) -> String {
        "\(Int((fahrenheit ? c * 9 / 5 + 32 : c).rounded()))°"
    }

    static func fun(_ s: FreeModeSources, _ o: FreeModeOptions) -> FreeModeFunSection {
        var now = FreeModeStrings.dash, range = FreeModeStrings.dash
        if let w = s.weather?.weatherNow() {
            now = [temp(w.temperature, o.useFahrenheit), w.condition].filter { !$0.isEmpty }.joined(separator: " ")
            range = "\(temp(w.high, o.useFahrenheit)) / \(temp(w.low, o.useFahrenheit))"
        }
        var playing = FreeModeStrings.dash
        if let src = s.nowPlaying {
            if let n = src.nowPlaying() { playing = n.artist.isEmpty ? n.title : "\(n.title) · \(n.artist)" }
            else { playing = FreeModeStrings.nothingPlaying }
        }
        let acts = (s.activities?.thingsToDo(limit: o.activityCount) ?? []).prefix(max(0, o.activityCount))
            .map { FreeModeRow($0.title, $0.detail) }
        let empty: String? = acts.isEmpty ? (s.activities == nil ? FreeModeStrings.notConnected : FreeModeStrings.nothingToDo) : nil
        return FreeModeFunSection(title: FreeModeStrings.funTitle, weatherNow: now, weatherRange: range, nowPlaying: playing,
                                  activities: Array(acts), activitiesEmptyText: empty)
    }
}
