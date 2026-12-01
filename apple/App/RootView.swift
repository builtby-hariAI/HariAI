// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if os(macOS)
import AppKit
#endif

/// One adaptive screen. Compact (iPhone, narrow window): face on top, chat below. Regular (iPad, Mac window):
/// face beside the chat. Dock screen mode (the 1280x720 panel): big face and big text, full screen.
struct RootView: View {
    @EnvironmentObject var model: AppModel
    @State private var showSettings = false

    var body: some View {
        ZStack {
            SignatureBackground()
            GeometryReader { geo in
                if model.dockMode {
                    dockLayout
                } else if geo.size.width < 700 {
                    compactLayout(height: geo.size.height)
                } else {
                    regularLayout
                }
            }
            .padding(16)
        }
        .foregroundColor(Signature.text)
        .sheet(isPresented: $showSettings) {
            SettingsView().environmentObject(model)
        }
        .alert("Allow this action?", isPresented: Binding(get: { model.pendingConfirm != nil }, set: { _ in }),
               actions: {
                   Button("Allow") { model.answerConfirmation(true) }
                   Button("Cancel", role: .cancel) { model.answerConfirmation(false) }
               },
               message: { Text(model.pendingConfirm ?? "") })
        .onChange(of: model.dockMode) { on in
            #if os(macOS)
            DockWindow.apply(on)
            #endif
        }
    }

    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 0) {
                Text(model.assistantName).font(.title2.weight(.bold))
                Text(ProductCredit.text).font(.caption2).foregroundColor(Signature.muted)
            }
            Spacer()
            #if !os(macOS)
            Button { showSettings = true } label: { Image(systemName: "gearshape") }
                .buttonStyle(QuietButtonStyle())
                .accessibilityLabel(Text("Settings"))
            #endif
        }
    }

    private var face: some View {
        FaceView(state: model.faceState, level: model.faceLevel, brain: FaceBrain(route: model.activeRoute), style: model.faceStyle)
    }

    private func compactLayout(height: CGFloat) -> some View {
        VStack(spacing: 10) {
            header
            face.frame(height: max(120, min(220, height * 0.28)))
            ChatView()
        }
    }

    private var regularLayout: some View {
        VStack(spacing: 12) {
            header
            HStack(spacing: 16) {
                face.frame(maxWidth: 320).signatureCard()
                ChatView().frame(maxWidth: .infinity)
            }
        }
    }

    private var dockLayout: some View {
        HStack(spacing: 24) {
            VStack {
                face
                Text(model.assistantName).font(.system(size: 28, weight: .bold))   // fixed: the dock is a fixed-size panel
                Text(statusText).font(.system(size: 22)).foregroundColor(Signature.muted)
            }
            .frame(maxWidth: 520)
            ChatView(large: true).frame(maxWidth: .infinity)
        }
    }

    private var statusText: String {
        switch model.faceState {
        case .idle: return "Ready"
        case .listening: return "Listening"
        case .thinking: return "Thinking"
        case .speaking: return "Answering"
        case .sleep: return "Asleep"
        }
    }
}

#if os(macOS)
/// Full-screen dock mode: put the window on the whole screen, or back to a normal window.
enum DockWindow {
    static func apply(_ dock: Bool) {
        guard let window = NSApp.keyWindow ?? NSApp.windows.first(where: { $0.isVisible }) else { return }
        let isFull = window.styleMask.contains(.fullScreen)
        if dock != isFull { window.toggleFullScreen(nil) }
    }
}
#endif
