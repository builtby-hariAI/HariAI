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
    private var timer: AnyCancellable?

    public init(controller: DockController) {
        self.controller = controller
        self.frame = controller.frame
        controller.setFrameHandler { [weak self] f in
            Task { @MainActor in self?.frame = f }
        }
    }

    /// Start the 1 s tick. Safe to call twice.
    public func start() {
        guard timer == nil else { return }
        timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect().sink { [weak self] _ in
            self?.controller.tick()
        }
        controller.tick()
    }

    public func stop() { timer?.cancel(); timer = nil }

    /// The root view reports the real window size; the layout is recomputed for it (1280x720 is only the default).
    public func resize(_ size: CGSize) { controller.resize(width: Double(size.width), height: Double(size.height)) }
}
#endif
