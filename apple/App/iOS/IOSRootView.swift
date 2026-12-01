// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAIAppModel

/// iPhone: tab bar. iPad (wide window): sidebar + detail split view. The app lock cover sits on top of everything.
struct IOSRootView: View {
    @EnvironmentObject var services: IOSServices
    @Environment(\.scenePhase) private var phase

    var body: some View {
        RootContent(nav: services.nav, lock: services.lock, settings: services.settings)
            .onChange(of: phase) { p in
                switch p {
                case .active:
                    services.lock.sceneBecameActive()
                    // Numbers on screen are older than the time away: fetch them again.
                    if services.devices.selectedPeerID != nil { Task { await services.devices.refreshStats() } }
                case .inactive:
                    services.lock.sceneBecameInactive()
                    services.app.talkCancel()                    // never keep the microphone open while not in front
                case .background:
                    services.lock.sceneEnteredBackground()
                    // iOS suspends the app soon: stop the answer stream and the network work now, not mid-request.
                    services.chat.stop()
                    services.app.talkCancel()
                    services.devices.cancelControlPairing()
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
    @ObservedObject var settings: SettingsViewModel
    @Environment(\.horizontalSizeClass) private var sizeClass

    private func layout(_ width: CGFloat) -> LayoutMode {
        LayoutMode.forSizeClass(regularWidth: sizeClass.map { $0 == .regular }, width: Double(width))
    }

    var body: some View {
        GeometryReader { geo in
            // The size class is known on the very first frame, so an iPad does not start in the tab bar and flip.
            let mode = layout(geo.size.width)
            ZStack {
                Group {
                    if mode == .split { SplitShell(nav: nav, title: settings.assistantName) } else { TabShell(nav: nav) }
                }
                // Locked: nothing underneath may be read by VoiceOver, tapped, or typed into.
                .accessibilityHidden(lock.shieldVisible)
                .allowsHitTesting(!lock.shieldVisible)
                .blur(radius: lock.shieldVisible ? 20 : 0)
                if lock.shieldVisible { LockCover(lock: lock, name: settings.assistantName) }
            }
            .onAppear { nav.layout = mode }
            .onChange(of: mode) { nav.layout = $0 }
            .onChange(of: lock.shieldVisible) { shown in
                if shown { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }   // drop the keyboard
            }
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
    let title: String
    var body: some View {
        NavigationSplitView {
            List(nav.sections, selection: Binding(get: { Optional(nav.selection) }, set: { if let s = $0 { nav.selection = s } })) { s in
                Label(s.title, systemImage: s.symbol).tag(s)
            }
            .navigationTitle(title)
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
    let name: String
    var body: some View {
        ZStack {
            SoftGridBackground()
            VStack(spacing: 14) {
                Image(systemName: "lock.fill").font(.largeTitle).foregroundColor(Signature.accent)
                Text("\(name) is locked").font(.title3.weight(.semibold))
                if lock.isLocked {
                    Button("Unlock") { Task { await lock.unlock() } }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(lock.isUnlocking)
                    if lock.failedAttempts > 0 {
                        Text("Not recognised. Try again or use your passcode.").font(.caption).foregroundColor(Signature.muted)
                    }
                }
            }
            .foregroundColor(Signature.text)
        }
        .contentShape(Rectangle())                  // swallow every tap: nothing falls through to the content
        .accessibilityAddTraits(.isModal)
        .accessibilityElement(children: .contain)
        .task(id: lock.isInactive) { if lock.isLocked && !lock.isInactive { await lock.unlock() } }   // asks again after returning from the background
    }
}
#endif
