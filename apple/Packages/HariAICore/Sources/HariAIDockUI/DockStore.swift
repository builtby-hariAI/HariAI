// Built by Hari - MIT License
#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI
import Combine
import HariAICore
import HariAIDock

/// Republishes `DockController` frames for SwiftUI and runs the one 1 s timer that drives everything.
/// No logic lives here. The app sets `onInput` to forward taps to its `DockInputController`.
@MainActor
public final class DockStore: ObservableObject {
    @Published public private(set) var frame: DockFrame
    public let controller: DockController
    /// Face and background taps. The app wires this to `DockInputController.handle` (inside a Task).
    public var onInput: (DockInput) -> Void = { _ in }
    /// The route (which view) and the slot-screen frames. With no `hub` the route is always the controller's own screen (idle or voice).
    @Published public private(set) var route: DockRoute = .idle
    @Published public private(set) var screens = DockScreenFrames()
    public let hub: DockScreenHub?
    private var timer: AnyCancellable?
    private var timerInterval: TimeInterval = 0

    public init(controller: DockController, hub: DockScreenHub? = nil) {
        self.controller = controller
        self.hub = hub
        self.frame = controller.frame
        controller.setFrameHandler { [weak self] f in
            Task { @MainActor in self?.frame = f }
        }
    }

    /// Start the 1 s tick. Safe to call twice. While the display is off (route `.off`) the timer drops to one slow check
    /// (`DockRouter.offGuardInterval`) so a ringing timer can still wake it; nothing else is built or polled.
    public func start() {
        guard timer == nil else { return }
        schedule(every: 1)
        tick()
    }

    private func schedule(every s: TimeInterval) {
        timer?.cancel()
        timerInterval = s
        timer = Timer.publish(every: s, on: .main, in: .common).autoconnect().sink { [weak self] _ in self?.tick() }
    }

    private func tick() {
        let f = controller.tick()
        guard let hub else { return }
        let r = hub.tick(screen: f.screen)
        if r != route { route = r }
        let fr = hub.currentFrames
        if fr != screens { screens = fr }
        let want = r == .off ? DockRouter.offGuardInterval : 1
        if want != timerInterval, timer != nil { schedule(every: want) }
    }

    public func stop() { timer?.cancel(); timer = nil; timerInterval = 0 }

    /// The root view reports the real window size; the layout is recomputed for it (1280x720 is only the default).
    public func resize(_ size: CGSize) { controller.resize(width: Double(size.width), height: Double(size.height)) }
}
#endif
