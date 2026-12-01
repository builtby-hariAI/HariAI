// Built by Hari - MIT License
#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI
import HariAICore
import HariAIDock

/// The whole dock window. Pass a `DockStore`; call `store.start()` once (for example in `.onAppear`).
/// Brightness is applied here (night dims the clock to 15%); the app decides what to do when `frame.plan.displayAsleep` is true.
public struct DockRootView: View {
    @ObservedObject var store: DockStore
    public init(store: DockStore) { self.store = store }

    public var body: some View {
        let f = store.frame
        GeometryReader { geo in
            ZStack {
                DockBackground(plan: f.plan)
                content(f)
                    .offset(x: f.plan.orbit.x, y: f.plan.orbit.y)
                    .opacity(f.plan.brightness)
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .contentShape(Rectangle())
            .onTapGesture { store.onInput(.touchElsewhere) }
            .onAppear { store.resize(geo.size) }
            .onChange(of: geo.size) { store.resize($0) }
        }
        .preferredColorScheme(.dark)
    }

    private static func fallbackRoute(_ s: DockScreen) -> DockRoute {
        switch s {
        case .idle: return .idle
        case .listening, .thinking, .speaking: return .voice
        case .night: return .night
        case .alert: return .alert
        }
    }

    @ViewBuilder private func content(_ f: DockFrame) -> some View {
        // One route per view. Without a hub the route follows the controller's screen (the old behaviour).
        switch store.hub == nil ? Self.fallbackRoute(f.screen) : store.route {
        case .idle: DockIdleView(frame: f, store: store)
        case .voice: DockActiveView(frame: f, store: store)
        case .night: DockNightView(frame: f)
        case .alert: DockAlertView(frame: f)
        case .off: Color.clear
        case .home: if let h = store.screens.home { HomeHubScreen(frame: h) } else { DockNightView(frame: f) }
        case .monitor: if let m = store.screens.monitor { MonitorScreen(frame: m) } else { DockNightView(frame: f) }
        case .desk: if let d = store.screens.desk { TradingDeskScreen(frame: d) } else { DockNightView(frame: f) }
        }
    }
}

extension View {
    /// Puts a view in the rectangle the layout assigned to it.
    func placed(_ p: DockPlacement?) -> some View {
        Group {
            if let p {
                self.frame(width: p.rect.width, height: p.rect.height, alignment: .leading)
                    .position(x: p.rect.x + p.rect.width / 2, y: p.rect.y + p.rect.height / 2)
            }
        }
    }
}
#endif
