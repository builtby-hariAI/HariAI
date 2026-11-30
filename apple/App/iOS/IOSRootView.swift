// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAIAppModel

/// iPhone: tab bar. iPad (wide window): sidebar + detail split view. The app lock cover sits on top of everything.
struct IOSRootView: View {
    @EnvironmentObject var services: IOSServices
    @Environment(\.scenePhase) private var phase

    var body: some View {
        RootContent(nav: services.nav, lock: services.lock)
            .onChange(of: phase) { p in
                switch p {
                case .active: services.lock.sceneBecameActive()
                case .inactive: services.lock.sceneBecameInactive()
                case .background: services.lock.sceneEnteredBackground()
                @unknown default: break
                }
            }
            .onOpenURL { _ = services.nav.open($0) }
            .task { await services.devices.load() }
    }
}

/// Observes the nested models directly (SwiftUI does not see changes inside an object held by another object).
private struct RootContent: View {
    @ObservedObject var nav: NavigationState
    @ObservedObject var lock: AppLockModel

    var body: some View {
        GeometryReader { geo in
            ZStack {
                if nav.layout == .split { SplitShell(nav: nav) } else { TabShell(nav: nav) }
                if lock.shieldVisible { LockCover(lock: lock) }
            }
            .onAppear { nav.updateWidth(geo.size.width) }
            .onChange(of: geo.size.width) { nav.updateWidth($0) }
        }
    }
}

struct SectionView: View {
    @EnvironmentObject var services: IOSServices
    let section: AppSection
    var body: some View {
        switch section {
        case .chat: ChatScreen(vm: services.chat, nav: services.nav, app: services.app)
        case .devices: DevicesScreen(vm: services.devices)
        case .capture: CaptureScreen(vm: services.capture, nav: services.nav)
        case .send: SendScreen(vm: services.send, nav: services.nav)
        case .settings: SettingsScreen(vm: services.settings, lock: services.lock)
        }
    }
}

private struct TabShell: View {
    @ObservedObject var nav: NavigationState
    var body: some View {
        TabView(selection: $nav.selection) {
            ForEach(nav.sections) { s in
                NavigationStack { SectionView(section: s) }
                    .tabItem { Label(s.title, systemImage: s.symbol) }
                    .tag(s)
            }
        }
        .tint(Signature.accent)
    }
}

private struct SplitShell: View {
    @ObservedObject var nav: NavigationState
    var body: some View {
        NavigationSplitView {
            List(nav.sections, selection: Binding(get: { Optional(nav.selection) }, set: { if let s = $0 { nav.selection = s } })) { s in
                Label(s.title, systemImage: s.symbol).tag(s)
            }
            .navigationTitle("HariAI")
            .scrollContentBackground(.hidden)
            .background(SoftGridBackground())
        } detail: {
            NavigationStack { SectionView(section: nav.selection) }
        }
    }
}

/// Covers the app when it is locked and in the app switcher, so nothing private shows.
private struct LockCover: View {
    @ObservedObject var lock: AppLockModel
    var body: some View {
        ZStack {
            SoftGridBackground()
            VStack(spacing: 14) {
                Image(systemName: "lock.fill").font(.system(size: 34)).foregroundColor(Signature.accent)
                Text("HariAI is locked").font(.system(size: 18, weight: .semibold))
                if lock.isLocked {
                    Button("Unlock") { Task { await lock.unlock() } }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(lock.isUnlocking)
                    if lock.failedAttempts > 0 {
                        Text("Not recognised. Try again or use your passcode.").font(.system(size: 12)).foregroundColor(Signature.muted)
                    }
                }
            }
            .foregroundColor(Signature.text)
        }
        .task { if lock.isLocked && !lock.isInactive { await lock.unlock() } }
    }
}
#endif
