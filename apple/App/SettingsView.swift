// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if os(macOS)
import AppKit
#endif

/// Settings as pages, never a scroll. Top: every topic as a wrapping grid of tabs.
/// Bottom: a fixed panel with the picked topic's controls, split into pages when there are too many.
struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage("hari.settings.dark") private var dark = false
    @State private var pager = SettingsPager(topicCount: 1)
    @State private var apiKey = ""
    @State private var shortcutsText = ""
    @State private var host = ""
    @State private var code = ""
    @State private var approveCode = ""

    #if os(macOS)
    private let platform = SettingsPlatform.mac
    #else
    private let platform = SettingsPlatform.ios
    #endif

    private let rowHeight: CGFloat = 44
    private var topics: [SettingsTopic] { SettingsLayout.topics(platform: platform) }
    private var capacity: Int { SettingsLayout.panelCapacity(platform) }
    private var topic: SettingsTopic { topics[min(pager.topicIndex, topics.count - 1)] }

    private var pages: [[SettingsControl]] {
        SettingsLayout.pages(SettingsLayout.controls(for: topic.id, platform: platform, peerCount: model.peers.count), capacity: capacity)
    }

    var body: some View {
        ZStack {
            SignatureBackground()
            VStack(spacing: 12) {
                header
                topicGrid
                panel
                pagerBar
            }
            .padding(16)
            keyboardShortcuts
        }
        .font(.custom("Inter", size: 14, relativeTo: .body))
        .foregroundColor(Signature.text)
        .preferredColorScheme(dark ? .dark : .light)
        #if os(macOS)
        .frame(width: 560, height: 620)
        #endif
        .onAppear {
            pager = SettingsPager(topicCount: topics.count, pageCount: pages.count)
            shortcutsText = model.settings.values.allowedShortcuts.joined(separator: ", ")
        }
        .onDisappear { saveShortcuts() }
        .onChange(of: model.peers.count) { _ in pager.update(pageCount: pages.count) }
        .alert("Pair this device?", isPresented: Binding(get: { model.pairApproval != nil }, set: { _ in }),
               actions: {
                   Button("Pair") { model.answerPairApproval(true) }
                   Button("Cancel", role: .cancel) { model.answerPairApproval(false) }
               },
               message: { Text("\(model.pairApproval?.peerName ?? "A device") entered code \(model.pairApproval?.code ?? ""). Pair only if you just started this on your own device.") })
    }

    // MARK: Top: topics

    private var header: some View {
        HStack {
            Text("Settings").font(.system(size: 20, weight: .bold))
            Spacer()
            Button { dark.toggle() } label: { Image(systemName: dark ? "sun.max" : "moon").font(.system(size: 15, weight: .light)) }
                .buttonStyle(QuietButtonStyle())
                .accessibilityLabel(Text(dark ? "Use light mode" : "Use dark mode"))
            #if !os(macOS)
            Button("Done") { saveShortcuts(); dismiss() }.buttonStyle(PrimaryButtonStyle())
            #endif
        }
    }

    private var topicGrid: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8), count: platform == .mac ? 4 : 3)
        return LazyVGrid(columns: columns, spacing: 8) {
            ForEach(Array(topics.enumerated()), id: \.element.id) { index, t in
                let selected = index == pager.topicIndex
                Button { select(index) } label: {
                    VStack(spacing: 4) {
                        Image(systemName: t.symbol).font(.system(size: 17, weight: .light))
                        Text(t.title).font(.system(size: 12, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .foregroundColor(selected ? Signature.onAccent : Signature.text)
                    .background(selected ? Signature.accent : Signature.surface)
                    .overlay(RoundedRectangle(cornerRadius: Signature.radius).stroke(selected ? Signature.accent : Signature.border, lineWidth: 1))
                    .clipShape(RoundedRectangle(cornerRadius: Signature.radius))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(t.title))
            }
        }
    }

    // MARK: Bottom: fixed panel

    private var panel: some View {
        let all = pages
        let current = all[min(pager.page, all.count - 1)]
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(current, id: \.self) { control in
                controlView(control)
                    .frame(height: rowHeight * CGFloat(control.rows), alignment: .center)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: rowHeight * CGFloat(capacity), maxHeight: rowHeight * CGFloat(capacity), alignment: .top)
        .signatureCard()
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 30).onEnded { v in
            if v.translation.width < -50 { flip(1) } else if v.translation.width > 50 { flip(-1) }
        })
    }

    private var pagerBar: some View {
        HStack {
            Button { flip(-1) } label: { Label("Previous", systemImage: "chevron.left") }
                .buttonStyle(QuietButtonStyle()).disabled(!pager.hasPrevious).opacity(pager.hasPrevious ? 1 : 0.35)
            Spacer()
            if pager.pageCount > 1 {
                HStack(spacing: 6) {
                    ForEach(0..<pager.pageCount, id: \.self) { i in
                        Circle().fill(i == pager.page ? Signature.accent : Signature.border).frame(width: 7, height: 7)
                    }
                }
                Text(pager.label ?? "").font(.system(size: 12)).foregroundColor(Signature.muted)
            } else {
                Text(topic.title).font(.system(size: 12)).foregroundColor(Signature.muted)
            }
            Spacer()
            Button { flip(1) } label: { Label("Next", systemImage: "chevron.right").labelStyle(TrailingIconLabelStyle()) }
                .buttonStyle(QuietButtonStyle()).disabled(!pager.hasNext).opacity(pager.hasNext ? 1 : 0.35)
        }
        .frame(height: 36)
    }

    /// Mac keys. Command+arrows always work; plain arrows too on macOS 14+ when no text box is being edited.
    @ViewBuilder private var keyboardShortcuts: some View {
        #if os(macOS)
        Group {
            Button("") { flip(-1) }.keyboardShortcut(.leftArrow, modifiers: .command)
            Button("") { flip(1) }.keyboardShortcut(.rightArrow, modifiers: .command)
            Button("") { moveTopic(-1) }.keyboardShortcut(.upArrow, modifiers: .command)
            Button("") { moveTopic(1) }.keyboardShortcut(.downArrow, modifiers: .command)
            Button("") { moveTopic(1) }.keyboardShortcut(.tab, modifiers: .control)
        }
        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
        .background(KeyCatcher(onLeft: { flip(-1) }, onRight: { flip(1) }, onUp: { moveTopic(-1) }, onDown: { moveTopic(1) }))
        #else
        EmptyView()
        #endif
    }

    // MARK: Actions

    private func select(_ index: Int) {
        saveShortcuts()
        let count = SettingsLayout.pages(SettingsLayout.controls(for: topics[index].id, platform: platform, peerCount: model.peers.count), capacity: capacity).count
        pager.select(topic: index, pageCount: count)
    }

    private func moveTopic(_ delta: Int) { select(pager.topicIndex(moving: delta)) }

    private func flip(_ delta: Int) {
        if delta > 0 { pager.nextPage() } else { pager.previousPage() }
    }

    private func saveShortcuts() {
        let list = shortcutsText.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if list != model.settings.values.allowedShortcuts { model.settings.update { $0.allowedShortcuts = list } }
    }

    // MARK: Bindings

    private func binding<T>(_ keyPath: WritableKeyPath<SettingsValues, T>) -> Binding<T> {
        Binding(get: { model.settings.values[keyPath: keyPath] },
                set: { value in
                    model.settings.update { $0[keyPath: keyPath] = value }
                    model.settingsChanged()
                })
    }

    private var nameBinding: Binding<String> {
        Binding(get: { model.settings.values.assistantName },
                set: { model.settings.setAssistantName($0) })
    }

    // MARK: Controls

    @ViewBuilder private func controlView(_ control: SettingsControl) -> some View {
        switch control {
        case .assistantName:
            TextField("Name", text: nameBinding).textFieldStyle(.roundedBorder)
        case .personality:
            Picker("Personality", selection: binding(\.personality)) {
                Text("Friendly, light roast").tag(Personality.friendlyRoast)
                Text("No-nonsense").tag(Personality.noNonsense)
            }
        case .personaNotes:
            VStack(alignment: .leading, spacing: 4) {
                Text("Extra persona notes").font(.system(size: 12)).foregroundColor(Signature.muted)
                TextField("Optional", text: binding(\.personaNotes)).textFieldStyle(.roundedBorder)
            }
        case .routeMode:
            Picker("Use", selection: binding(\.routeMode)) {
                Text("Automatic").tag(RouteMode.auto)
                Text("Always Claude").tag(RouteMode.alwaysCloud)
                Text("Always home device").tag(RouteMode.alwaysHome)
                Text("Always local").tag(RouteMode.alwaysLocal)
            }
        case .useClaudeCLI:
            Toggle("Use my logged-in Claude Code (subscription)", isOn: binding(\.useClaudeCLI))
        case .useClaudeAPI:
            Toggle("Use my own Claude API key", isOn: binding(\.useClaudeAPI))
        case .apiKey:
            apiKeyView
        case .ollamaURL:
            TextField("Ollama address", text: binding(\.ollamaURL)).textFieldStyle(.roundedBorder)
        case .ollamaModel:
            TextField("Ollama model", text: binding(\.ollamaModel)).textFieldStyle(.roundedBorder)
        case .dryRun:
            Toggle("Dry run (describe actions, do nothing)", isOn: binding(\.dryRun))
        case .undoLast:
            HStack {
                Button("Undo last action") { model.undoLast() }.buttonStyle(QuietButtonStyle())
                if let n = model.notice { Text(n).font(.system(size: 12)).foregroundColor(Signature.muted).lineLimit(1) }
            }
        case .allowedShortcuts:
            VStack(alignment: .leading, spacing: 4) {
                Text("Shortcuts the assistant may run (comma separated)").font(.system(size: 12)).foregroundColor(Signature.muted)
                TextField("Shortcut names", text: $shortcutsText).textFieldStyle(.roundedBorder).onSubmit { saveShortcuts() }
            }
        case .devicesEnabled:
            Toggle("Connect my devices (off by default)", isOn: Binding(
                get: { model.settings.values.devicesEnabled },
                set: { model.setDevices(enabled: $0) }))
        case .lanMode:
            #if os(macOS)
            Toggle("Home network mode (no Tailscale)", isOn: Binding(
                get: { model.settings.values.lanMode },
                set: { v in model.settings.update { $0.lanMode = v }; model.setDevices(enabled: model.settings.values.devicesEnabled) }))
                .disabled(!model.settings.values.devicesEnabled)
            #else
            EmptyView()
            #endif
        case .syncStatus:
            Text(syncText).font(.system(size: 13)).foregroundColor(Signature.muted)
        case .peer(let i):
            if i < model.peers.count { peerRow(model.peers[i]) }
        case .showPairingCode:
            pairingCodeView
        case .pairWithDevice:
            pairView
        case .dataNote:
            Text("Everything stays on your devices: memory.md, notes, actions.log.").font(.system(size: 13)).foregroundColor(Signature.muted)
        case .showDataFolder:
            #if os(macOS)
            Button("Show data folder") { NSWorkspace.shared.open(model.paths.root) }.buttonStyle(QuietButtonStyle())
            #else
            EmptyView()
            #endif
        }
    }

    private var syncText: String {
        if !model.settings.values.devicesEnabled { return "Devices are off. Turn them on under Devices." }
        if !model.syncStatus.isEmpty { return model.syncStatus }
        return model.peers.isEmpty ? "No paired devices yet." : "\(model.peers.count) paired."
    }

    private var apiKeyView: some View {
        Group {
            if model.settings.values.useClaudeAPI {
                VStack(alignment: .leading, spacing: 4) {
                    SecureField(model.hasAPIKey ? "Key saved (type to replace)" : "Paste your key", text: $apiKey).textFieldStyle(.roundedBorder)
                    HStack {
                        Button("Save key") { model.saveAPIKey(apiKey); apiKey = "" }.buttonStyle(QuietButtonStyle()).disabled(apiKey.isEmpty)
                        if model.hasAPIKey { Button("Remove key") { model.saveAPIKey("") }.buttonStyle(QuietButtonStyle()) }
                        Text("Stored in this device's Keychain.").font(.system(size: 12)).foregroundColor(Signature.muted)
                    }
                }
            } else {
                Text("Turn on your own key to add it here.").font(.system(size: 13)).foregroundColor(Signature.muted)
            }
        }
    }

    private func peerRow(_ peer: PeerRecord) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(peer.name)
                Text(peer.role == .hub ? "Hub" : "Satellite").font(.system(size: 12)).foregroundColor(Signature.muted)
            }
            Spacer()
            Button("Sync") { model.syncNow(with: peer) }.buttonStyle(QuietButtonStyle())
            Button("Unpair", role: .destructive) { model.unpair(peer) }.buttonStyle(QuietButtonStyle())
        }
    }

    #if os(macOS)
    private var pairingCodeView: some View {
        HStack {
            Button("Show a pairing code on this device") { model.startPairingAsHost() }
                .buttonStyle(QuietButtonStyle()).disabled(!model.settings.values.devicesEnabled)
            if let c = model.pairingCode { Text(c).font(.system(size: 26, weight: .bold, design: .monospaced)) }
        }
    }
    #else
    private var pairingCodeView: some View { EmptyView() }
    #endif

    private var pairView: some View {
        let enabled = model.settings.values.devicesEnabled
        return VStack(alignment: .leading, spacing: 6) {
            TextField("Name or address of the device to join", text: $host).textFieldStyle(.roundedBorder).disabled(!enabled)
            Button("Pair with that device") { model.pair(with: host) }
                .buttonStyle(QuietButtonStyle())
                .disabled(!enabled || host.trimmingCharacters(in: .whitespaces).isEmpty)
            if model.askingForCode {
                HStack {
                    TextField("Type the 6-digit code it shows", text: $code).textFieldStyle(.roundedBorder)
                    Button("Confirm code") { model.submitCode(code); code = "" }.buttonStyle(QuietButtonStyle())
                }
            }
        }
    }
}

private struct TrailingIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.title; configuration.icon }
    }
}

#if os(macOS)
/// Plain arrow keys on the Mac: left/right flip pages, up/down move between topics.
/// Ignored while a text box is being edited, so arrows still move the cursor there.
private struct KeyCatcher: NSViewRepresentable {
    var onLeft: () -> Void, onRight: () -> Void, onUp: () -> Void, onDown: () -> Void

    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        context.coordinator.install(self)
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) { context.coordinator.parent = self }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    static func dismantleNSView(_ nsView: NSView, coordinator: Coordinator) { coordinator.remove() }

    final class Coordinator {
        var parent: KeyCatcher
        private var monitor: Any?
        init(_ p: KeyCatcher) { parent = p }
        func install(_ p: KeyCatcher) {
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
                guard let self, e.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
                      !(NSApp.keyWindow?.firstResponder is NSText) else { return e }
                switch e.keyCode {
                case 123: self.parent.onLeft(); return nil
                case 124: self.parent.onRight(); return nil
                case 126: self.parent.onUp(); return nil
                case 125: self.parent.onDown(); return nil
                default: return e
                }
            }
        }
        func remove() { if let m = monitor { NSEvent.removeMonitor(m); monitor = nil } }
        deinit { remove() }
    }
}
#endif
