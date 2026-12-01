// Built by Hari - MIT License
import Foundation
import HariAICore

/// Which view the dock draws. One route per dock view: the state machine's screens collapse to `idle` / `voice` / `night` / `alert`,
/// and the day plan's slots add `home`, `desk` and `monitor`.
public enum DockRoute: String, CaseIterable, Sendable {
    case idle      // face and clock (evening, free mode)
    case home      // home hub
    case monitor   // PC and Mac monitor
    case desk      // read-only trading desk
    case voice     // listening, thinking, speaking
    case night     // clock only, no face
    case alert     // ringing timer or alarm
    case off       // display asleep: draws nothing, ticks nothing
}

/// Pure routing rules (no clock, no state), so the whole table is tested on Windows.
public enum DockRouter {
    /// Priority: a ringing alarm, then a voice turn (a hotkey wakes a night display), then night / off, then the slot.
    public static func route(screen: DockScreen, plan: DockPlan) -> DockRoute {
        switch screen {
        case .alert: return .alert
        case .listening, .thinking, .speaking: return .voice
        case .night: return plan.isOff ? .off : .night
        case .idle: return route(for: plan.slot)
        }
    }

    public static func route(for slot: DockSlot) -> DockRoute {
        switch slot {
        case .home: return .home
        case .desk: return .desk
        case .monitor: return .monitor
        case .evening, .free: return .idle
        }
    }

    /// Seconds between content refreshes of a route, nil = never (nothing ticks). Home 1 s, monitor 2 s, desk 15 s.
    public static func refreshInterval(_ r: DockRoute) -> TimeInterval? {
        switch r {
        case .home, .idle, .voice, .alert: return 1
        case .monitor: return 2
        case .desk: return 15
        case .night: return 30     // the clock minute only
        case .off: return nil
        }
    }

    /// The face is only drawn on idle and voice. Night and off never show it, and the face pacer is told to pause.
    public static func showsFace(_ r: DockRoute) -> Bool { r == .idle || r == .voice }
    public static func facePaused(_ r: DockRoute) -> Bool { !showsFace(r) }

    /// A ringing timer must still wake an off display, so the dock keeps one cheap check this often while off.
    public static let offGuardInterval: TimeInterval = 30
}

/// The frames of the three slot screens. Only the screen on show is rebuilt.
public struct DockScreenFrames: Equatable, Sendable {
    public var home: HomeHubFrame?
    public var monitor: MonitorFrame?
    public var desk: DeskFrame?
    public init() {}
}

/// Owns the screen models, decides the route each tick and rebuilds only what is due.
/// The app creates one, calls `tick(screen:)` from the dock's 1 s timer and passes `frames` and `route` to the view.
public final class DockScreenHub: @unchecked Sendable {
    private let lock = NSLock()
    public let control: DockControl
    public let monitor: MonitorModel
    private let sources: HomeHubSources
    private let makeDesk: @Sendable (DeskOptions) -> TradingDeskModel
    private let calendar: Calendar
    private let clock: @Sendable () -> Date
    private var frames = DockScreenFrames()
    private var lastBuilt: [DockRoute: Date] = [:]
    private var lastRoute: DockRoute?
    public private(set) var monitorRange = MonitorRange.tenMinutes
    public private(set) var buildCount: [DockRoute: Int] = [:]

    public init(control: DockControl, sources: HomeHubSources, monitor: MonitorModel = MonitorModel(),
                desk: @escaping @Sendable (DeskOptions) -> TradingDeskModel, calendar: Calendar = .current,
                clock: @escaping @Sendable () -> Date = { Date() }) {
        self.control = control; self.sources = sources; self.monitor = monitor; self.makeDesk = desk
        self.calendar = calendar; self.clock = clock
    }

    public var currentFrames: DockScreenFrames { lock.lock(); defer { lock.unlock() }; return frames }

    public func route(screen: DockScreen) -> DockRoute { DockRouter.route(screen: screen, plan: control.plan()) }

    public func setMonitorRange(_ r: MonitorRange) {
        lock.lock(); monitorRange = r; lastBuilt[.monitor] = nil; lock.unlock()
    }

    /// Feed a PC reading (about every 2 s from the stats feed). The "PC started gaming" event shows the monitor only when
    /// `MonitorOptions.autoSwitchOnGaming` is on; the override lasts until the next schedule boundary, like any manual choice.
    @discardableResult
    public func ingestPC(_ s: MonitorPCSample, now: Date? = nil) -> [MonitorEvent] {
        let opts = control.currentSettings.monitor
        monitor.options = opts
        let events = monitor.ingestPC(s, now: now ?? clock())
        for e in events {
            if case .pcStartedGaming = e, opts.autoSwitchOnGaming { control.setOverride(.monitor) }
        }
        return events
    }

    public func pcLost() { monitor.pcLost() }

    /// Decide the route and rebuild its frame if its interval has passed (or the route just changed). Returns the route.
    /// While off nothing is built and the Mac sensors are not polled.
    @discardableResult
    public func tick(screen: DockScreen, now: Date? = nil) -> DockRoute {
        let now = now ?? clock()
        let r = route(screen: screen)
        lock.lock()
        let changed = lastRoute != r
        lastRoute = r
        guard let every = DockRouter.refreshInterval(r) else { lock.unlock(); return r }
        let due = changed || (lastBuilt[r].map { now.timeIntervalSince($0) >= every } ?? true)
        let range = monitorRange
        lock.unlock()
        guard due else { return r }
        let settings = control.currentSettings
        switch r {
        case .home:
            let f = HomeHubModel.build(now: now, sources: sources, options: settings.homeHub, calendar: calendar)
            lock.lock(); frames.home = f; mark(r, now); lock.unlock()
        case .monitor:
            monitor.options = settings.monitor
            monitor.pollMac(now: now)
            let f = monitor.frame(range: range, now: now)
            lock.lock(); frames.monitor = f; mark(r, now); lock.unlock()
        case .desk:
            let f = makeDesk(settings.desk).frame(now: now, elapsed: now.timeIntervalSinceReferenceDate)
            lock.lock(); frames.desk = f; mark(r, now); lock.unlock()
        default:
            lock.lock(); mark(r, now); lock.unlock()   // idle, voice, alert, night: the controller's own frame is the content
        }
        return r
    }

    private func mark(_ r: DockRoute, _ now: Date) { lastBuilt[r] = now; buildCount[r, default: 0] += 1 }
}
