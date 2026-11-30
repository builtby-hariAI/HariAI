// Built by Hari - MIT License
import Foundation

#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI
import Combine

/// Thin glue: owns the state machine and idle model, republishes both for a SwiftUI view.
/// The view calls `send(_:)` with voice/brain/touch events and `refresh()` about once a second
/// (it also pulls the ringing count from the timers, so a timer always wakes the screen).
@MainActor
public final class DockViewModel: ObservableObject {
    @Published public private(set) var output = DockOutput(screen: .idle, brightness: 1, displayAsleep: false)
    @Published public private(set) var idle: DockIdleSnapshot
    private var machine: DockStateMachine
    public let model: DockIdleModel
    private let clock: @Sendable () -> Date

    public init(model: DockIdleModel, schedule: NightSchedule = .standard, calendar: Calendar = .current,
                clock: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model; self.clock = clock
        self.machine = DockStateMachine(schedule: schedule, calendar: calendar)
        self.idle = model.snapshot()
    }

    public func send(_ event: DockEvent) { output = machine.handle(event, now: clock()) }

    public func refresh() {
        idle = model.snapshot()
        output = machine.handle(.ringing(model.ringing()), now: clock())
    }

    public var layout: DockLayoutPlan { DockLayout.plan(screen: output.screen, content: DockContent(idle)) }
}
#endif
