// Built by Hari - MIT License
import Foundation
import HariAICore

/// Holds the brain badge. The router publishes `.route` events (the controller sets this); the app may also set it from `BrainRouter.currentTarget()`.
public final class DockBrainBox: DockBrainProvider, @unchecked Sendable {
    private let lock = NSLock()
    private var value: DockBrain?
    public init(_ initial: DockBrain? = nil) { value = initial }
    public func set(_ b: DockBrain?) { lock.lock(); value = b; lock.unlock() }
    public func currentBrain() -> DockBrain? { lock.lock(); defer { lock.unlock() }; return value }
}

/// Everything a view needs for one picture, already formatted. The view only draws this.
public struct DockFrame: Equatable, Sendable {
    public var screen: DockScreen
    public var plan: DockDisplayPlan
    public var layout: DockLayoutPlan
    /// Idle-screen rows, already worded, cut to fit and placed. Rows that did not fit are simply absent.
    public var lines: [DockLine]
    public var transcriptText: String
    public var replyText: String
    public var clock: String
    public var date: String
    public var brain: DockBrain?
    public var brainText: String
    public var macText: String
    public var pcRows: [DockPCRow]
    public var nowPlaying: String?
    public var nowPlayingPaused: Bool
    public var next: DockNextItem?
    public var face: FaceState
    public var faceBrain: FaceBrain
    public var caption: String?
    /// Label of the ringing timer or alarm, for the alert screen.
    public var alertText: String?
}

/// The dock brain in one object: the state machine, the idle model, the conversation and the burn-in rules.
/// Pure Swift (no SwiftUI), so it is tested on Windows; `HariAIDockUI.DockStore` only republishes its frames.
///
/// Wiring (see docs/handoff/dock-skin.md):
/// ```
/// let hub = VoiceEventHub()
/// let dock = DockController(router: router, mac: ..., pcs: ..., nowPlaying: ..., schedule: ...)
/// dock.attach(to: hub)
/// let voice = VoiceSession(transcriber: ..., speaker: ..., events: hub, ask: dock.ask)
/// let input = DockInputController(voice: voice, screen: { dock.frame.screen }, send: dock.send, dismissAlert: { stopRingingTimers() })
/// ```
public final class DockController: @unchecked Sendable {
    /// Claude first (Hari's rule), then the home brain, then on-device so the dock never goes silent.
    /// The packet's hub-first order is superseded.
    public static let brainOrder: [RouteTarget] = [.cloud, .home, .local]

    /// A router in the dock's order. Register `ClaudeCLIBrain` (or the API brain) under `.cloud`.
    public static func makeRouter(brains: [RouteTarget: Brain]) -> BrainRouter {
        BrainRouter(brains: brains, order: brainOrder)
    }

    public let brainBox: DockBrainBox
    public let model: DockIdleModel
    public var settings: DockSettings {
        get { lock.lock(); defer { lock.unlock() }; return model.settings }
        set { lock.lock(); model.settings = newValue; lock.unlock() }
    }

    private let lock = NSLock()
    private let router: BrainRouter?
    private let pcs: DockPCStatsProvider?
    private let schedule: DockScheduleProvider?
    private let clock: @Sendable () -> Date
    private var machine: DockStateMachine
    private var conversation = DockConversation()
    private var idleClock = DockIdleClock()
    private var size: (width: Double, height: Double) = (DockLayout.designWidth, DockLayout.designHeight)
    private var micLevel = 0.0, outLevel = 0.0
    private var last: DockFrame?
    private var onFrame: (@Sendable (DockFrame) -> Void)?
    private var token: (VoiceEventHub, Int)?
    private let systemPrompt: String?

    public init(router: BrainRouter?, mac: DockMacStatsProvider? = nil, pcs: DockPCStatsProvider? = nil,
                nowPlaying: DockNowPlayingProvider? = nil, schedule: DockScheduleProvider? = nil,
                brain: DockBrainBox = DockBrainBox(), systemPrompt: String? = nil,
                nightSchedule: NightSchedule = .standard, settings: DockSettings = DockSettings(),
                calendar: Calendar = .current, clock: @escaping @Sendable () -> Date = { Date() }) {
        self.router = router; self.pcs = pcs; self.schedule = schedule; self.clock = clock
        self.brainBox = brain; self.systemPrompt = systemPrompt
        self.machine = DockStateMachine(schedule: nightSchedule, calendar: calendar)
        self.model = DockIdleModel(mac: mac, pcs: pcs, nowPlaying: nowPlaying, schedule: schedule, brain: brain,
                                   settings: settings, calendar: calendar, clock: clock)
    }

    deinit { if let t = token { t.0.unsubscribe(t.1) } }

    // MARK: outputs

    public var frame: DockFrame {
        lock.lock(); defer { lock.unlock() }
        return last ?? build(clock())
    }

    /// Mic level while listening, speaker level while speaking, else 0. The face polls this at 30 fps; it is not part of `DockFrame`.
    public var faceLevel: Double {
        lock.lock(); defer { lock.unlock() }
        switch machine.screen {
        case .listening: return micLevel
        case .speaking: return outLevel
        default: return 0
        }
    }

    /// Called whenever the frame changes (from any thread). The UI hops to the main thread.
    public func setFrameHandler(_ h: (@Sendable (DockFrame) -> Void)?) { lock.lock(); onFrame = h; lock.unlock() }

    public func resize(width: Double, height: Double) {
        guard width.isFinite, height.isFinite, width > 0, height > 0 else { return }
        lock.lock(); size = (width, height); lock.unlock()
        publish { _ in }
    }

    // MARK: inputs

    public func send(_ event: DockEvent) { publish { $0.applyMachine(event) } }

    /// About once a second: re-read the cached providers, wake for ringing timers, advance night and burn-in.
    @discardableResult
    public func tick() -> DockFrame {
        publish { $0.applyMachine(.ringing($0.model.ringing())) }
        return frame
    }

    public func attach(to hub: VoiceEventHub) {
        lock.lock()
        if let t = token { t.0.unsubscribe(t.1) }
        lock.unlock()
        let id = hub.subscribe { [weak self] in self?.handle($0) }
        lock.lock(); token = (hub, id); lock.unlock()
    }

    public func handle(_ e: VoiceEvent) {
        publish { me in
            let now = me.clock()
            me.conversation.apply(e, now: now)
            switch e {
            case .micLevel(let v): me.micLevel = FaceLevel.normalize(Double(v))
            case .outputLevel(let v): me.outLevel = FaceLevel.normalize(Double(v))
            case .phase(let p):
                if p != .listening { me.micLevel = 0 }
                if p != .speaking { me.outLevel = 0 }
                me.applyMachine(.voice(DockVoice(p)))
            default: break
            }
        }
    }

    /// The `VoiceSession.Ask`. Streams into the conversation, shows the brain badge and failover caption,
    /// and tells the state machine the brain is busy. Asks once: a refusal (for example Game Mode on the PC)
    /// is shown, never retried in a loop; the router itself moves on to the next brain once.
    public func ask(_ text: String) async throws -> String {
        guard let router else { throw BrainError.unavailable("No brain is available.") }
        send(.brainBusy(true))
        defer { send(.brainBusy(false)) }
        let request = BrainRequest(system: systemPrompt, messages: [.user(text)], tier: TierClassifier.tier(for: text))
        var reply = ""
        do {
            for try await ev in router.respond(request) {
                switch ev {
                case .route(let t, _): brainBox.set(DockBrain(t)); reply = ""
                case .token(let s): reply += s
                case .failover(_, let to): brainBox.set(DockBrain(to)); reply = ""
                case .done: break
                }
                publish { $0.conversation.apply(ev, now: $0.clock()) }
            }
        } catch {
            if !(error is CancellationError) { publish { $0.conversation.fail(error, now: $0.clock()) } }
            throw error
        }
        return reply
    }

    // MARK: internals

    private func applyMachine(_ event: DockEvent) {
        let now = clock()
        let out = machine.handle(event, now: now)
        idleClock.update(screen: out.screen, now: now)
    }

    /// Mutates under the lock, rebuilds the frame, and calls the handler (outside the lock) only if the picture changed.
    private func publish(_ change: (DockController) -> Void) {
        lock.lock()
        change(self)
        let f = build(clock())
        let changed = f != last
        last = f
        let handler = onFrame
        lock.unlock()
        if changed { handler?(f) }
    }

    private func build(_ now: Date) -> DockFrame {
        let snap = model.snapshot()
        let out = machine.output(now: now)
        let rows = DockPCRows.build(pcs?.pcStats() ?? [], now: now, settings: model.settings)
        let content = DockContent(hasNext: snap.next != nil, hasNowPlaying: snap.nowPlaying != nil,
                                  hasMac: true, hasBrain: true, pcCount: rows.count)
        let plan = DockDisplayPlan.make(output: out, idleFor: idleClock.idleFor(now),
                                        elapsed: now.timeIntervalSinceReferenceDate)
        let ringing = (schedule?.timers() ?? []).filter(\.isRinging)
        var alert: String?
        if let first = ringing.first {
            let label = DockFormat.truncated(first.label.isEmpty ? DockStrings.defaultTimerLabel : first.label, max: 40)
            alert = ringing.count > 1 ? "\(label) +\(ringing.count - 1)" : label
        }
        let layout = DockLayout.plan(screen: out.screen, content: content, width: size.width, height: size.height)
        var lines: [DockLine] = []
        func add(_ w: DockWidget, _ i: Int, _ text: String, _ tone: DockTone) {
            guard let p = layout.placement(w, index: i) else { return }   // dropped for space: no line
            lines.append(DockLine(id: "\(w.rawValue)\(i)", text: DockFormat.truncated(text, max: p.maxCharacters), tone: tone, placement: p))
        }
        if let n = snap.next { add(.next, 0, n.text, n.isOverdue ? .warning : .primary) }
        if let np = snap.nowPlaying { add(.nowPlaying, 0, snap.nowPlayingPaused ? "\(DockStrings.pausedPrefix)\(DockStrings.separator)\(np)" : np, .accent) }
        add(.mac, 0, snap.macText, .muted)
        for (i, r) in rows.enumerated() { add(.pc, i, r.line, r.dimmed ? .dimmed : .primary) }
        add(.brain, 0, "\(DockStrings.brainPrefix)\(DockStrings.separator)\(snap.brainText)", .muted)
        let capChars = layout.placement(.caption)?.maxCharacters ?? 120
        return DockFrame(
            screen: out.screen, plan: plan, layout: layout, lines: lines,
            transcriptText: DockFormat.truncated(conversation.transcript, max: capChars),
            replyText: DockFormat.truncated(conversation.reply, max: capChars),
            clock: DockClockText.render(snap.clock, colonVisible: DockClockText.colonVisible(screen: out.screen, now: now)),
            date: snap.date, brain: snap.brain, brainText: snap.brainText,
            macText: snap.macText,
            pcRows: rows, nowPlaying: snap.nowPlaying, nowPlayingPaused: snap.nowPlayingPaused, next: snap.next,
            face: Self.faceState(out.screen), faceBrain: Self.faceBrain(snap.brain),
            caption: conversation.visibleCaption(now), alertText: alert)
    }

    public static func faceState(_ s: DockScreen) -> FaceState {
        switch s {
        case .idle, .alert: return .idle
        case .listening: return .listening
        case .thinking: return .thinking
        case .speaking: return .speaking
        case .night: return .sleep
        }
    }

    public static func faceBrain(_ b: DockBrain?) -> FaceBrain {
        switch b {
        case .cloud: return .cloud
        case .home: return .home
        case .local, nil: return .local
        }
    }
}
