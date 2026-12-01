// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if os(macOS)
import AppKit
#endif

/// Settings as pages, never a scroll. Top: every topic as a wrapping grid of tabs.
/// Bottom: a panel that fills the room left over and shows the picked topic's controls, split into pages
/// when they do not fit. How many rows fit is measured, so bigger text or an on-screen keyboard just means more pages.
struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage("hari.settings.dark") private var dark = false
    @AppStorage("hari.settings.lanConfirmed") private var lanConfirmed = false
    @State private var pager: SettingsPager
    @State private var panelHeight: CGFloat = 0
    /// Real height of each control of the open topic, measured by the hidden copy behind the panel.
    @State private var measured: [SettingsControl: CGFloat] = [:]
    @State private var apiKey = ""
    @State private var shortcutsText = ""
    @State private var shortcutRejects: [String] = []
    @State private var ollamaDraft = ""
    @State private var host = ""
    @State private var code = ""
    @State private var showLANConfirm = false
    @State private var previousFocus: Field?
    @FocusState private var focus: Field?
    /// Focus target for the hidden measuring copy, so it never takes the cursor from the real text boxes.
    @FocusState private var ghostFocus: Field?
    @ScaledMetric(relativeTo: .body) private var rowHeight: CGFloat = 44
    @ScaledMetric(relativeTo: .body) private var tileHeight: CGFloat = 52

    /// Every text box that can hold the keyboard, and the control it belongs to.
    private enum Field: Hashable {
        case name, notes, key, ollamaURL, ollamaModel, shortcuts, host, code
        var control: SettingsControl {
            switch self {
            case .name: return .assistantName
            case .notes: return .personaNotes
            case .key: return .apiKey
            case .ollamaURL: return .ollamaURL
            case .ollamaModel: return .ollamaModel
            case .shortcuts: return .allowedShortcuts
            case .host, .code: return .pairWithDevice
            }
        }
    }

    #if os(macOS)
    private static let platform = SettingsPlatform.mac
    #else
    private static let platform = SettingsPlatform.ios
    #endif
    private var platform: SettingsPlatform { Self.platform }

    private let panelPadding: CGFloat = 6

    init() {
        let p = Self.platform
        let first = SettingsLayout.topics(platform: p)
        let firstPages = SettingsLayout.pages(SettingsLayout.controls(for: first[0].id, platform: p), capacity: SettingsLayout.panelCapacity(p))
        _pager = State(initialValue: SettingsPager(topicCount: first.count, pageCount: firstPages.count))
    }

    private var topics: [SettingsTopic] { SettingsLayout.topics(platform: platform) }
    private var topic: SettingsTopic { topics[min(pager.topicIndex, topics.count - 1)] }
    private var isEditing: Bool { focus != nil }

    /// Room for controls inside the panel right now (the keyboard shrinks the panel, so this shrinks too).
    private var availableHeight: Double { Double(max(0, panelHeight - 2 * panelPadding)) }

    /// Pages are split on measured control heights against the measured panel height. Until the first
    /// measurement arrives, the old row-count estimate is used.
    private func pages(for index: Int) -> [[SettingsControl]] {
        let controls = SettingsLayout.controls(for: topics[index].id, platform: platform, peerCount: model.peers.count)
        guard panelHeight > 0 else {
            return SettingsLayout.pages(controls, capacity: SettingsLayout.panelCapacity(platform))
        }
        return SettingsLayout.pages(controls, heights: measured.mapValues { Double($0) },
                                    available: availableHeight, fallbackRowHeight: Double(rowHeight))
    }
    private var pages: [[SettingsControl]] { pages(for: min(pager.topicIndex, topics.count - 1)) }

    var body: some View {
        ZStack {
            SignatureBackground()
            VStack(spacing: 12) {
                header
                topicGrid
                panel
            }
            .padding(16)
            keyboardShortcuts
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            pagerBar.padding(.horizontal, 16).padding(.bottom, 8)
        }
        .font(.custom("Inter", size: 14, relativeTo: .body))
        .dynamicTypeSize(...DynamicTypeSize.accessibility3)
        .foregroundColor(Signature.text)
        .preferredColorScheme(dark ? .dark : .light)
        #if os(macOS)
        .frame(width: 560, height: 620)
        #endif
        .onAppear {
            shortcutsText = model.settings.values.allowedShortcuts.joined(separator: ", ")
            ollamaDraft = model.settings.values.ollamaURL
        }
        .onDisappear { saveShortcuts() }
        .onChangeOf(model.peers.count) { _ in repage() }
        .onChangeOf(panelHeight) { _ in repage() }
        .onChangeOf(measured) { _ in repage() }
        .onChangeOf(focus) { new in
            if previousFocus == .shortcuts && new != .shortcuts { saveShortcuts() }
            previousFocus = new
            if let c = new?.control, let i = SettingsLayout.pageIndex(of: c, in: pages) { pager.show(page: i) }
        }
        .alert("Pair this device?", isPresented: Binding(
            get: { model.pairApproval != nil },
            set: { shown in if !shown && model.pairApproval != nil { model.answerPairApproval(false) } }),
               actions: {
                   Button("Pair") { model.answerPairApproval(true) }
                   Button("Cancel", role: .cancel) { model.answerPairApproval(false) }
               },
               message: { Text("\(model.pairApproval?.peerName ?? "A device") entered code \(model.pairApproval?.code ?? ""). Pair only if you just started this on your own device.") })
        .alert("Turn on home network mode?", isPresented: $showLANConfirm,
               actions: {
                   Button("Turn on") { lanConfirmed = true; applyLAN(true) }
                   Button("Cancel", role: .cancel) {}
               },
               message: { Text("Other devices on this Wi-Fi will be able to find this one and ask to pair. Pairing still needs a code that you approve. Only use this on a network you trust.") })
    }

    // MARK: Top: topics

    private var header: some View {
        HStack {
            Text("Settings").font(.title3.weight(.bold))
            Spacer()
            Button { dark.toggle() } label: { Image(systemName: dark ? "sun.max" : "moon").font(.body.weight(.light)) }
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
                        Image(systemName: t.symbol).font(.title3.weight(.light))
                        Text(t.title).font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity, minHeight: tileHeight)
                    .foregroundColor(selected ? Signature.onAccent : Signature.text)
                    .background(selected ? Signature.accent : Signature.surface)
                    .overlay(RoundedRectangle(cornerRadius: Signature.radius).stroke(selected ? Signature.accent : Signature.border, lineWidth: 1))
                    .clipShape(RoundedRectangle(cornerRadius: Signature.radius))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(t.title))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        // The tabs are chrome: keep them from eating the room the panel needs at the biggest text sizes.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    // MARK: Bottom: the panel fills the space that is left; the pager bar stays pinned below it

    private var panel: some View {
        let all = pages
        let current = all[min(pager.page, all.count - 1)]
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(current, id: \.self) { control in
                controlRow(control, measuring: false)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, panelPadding)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .signatureCard()
        .background(GeometryReader { g in
            Color.clear
                .onAppear { panelHeight = g.size.height }
                .onChangeOf(g.size.height) { panelHeight = $0 }
        })
        .background(measuringCopy)
        // Swipe only on the empty panel background, and only for clearly horizontal drags, so text selection keeps working.
        .background(Rectangle().fill(Color.clear).contentShape(Rectangle()).simultaneousGesture(
            DragGesture(minimumDistance: 30).onEnded { v in
                let dx = v.translation.width, dy = v.translation.height
                guard abs(dx) > 60, abs(dx) > 2 * abs(dy) else { return }
                flip(dx < 0 ? 1 : -1)
            }))
    }

    /// One control with the height the panel gives it: its natural height, at least one row.
    private func controlRow(_ control: SettingsControl, measuring: Bool) -> some View {
        controlView(control, measuring: measuring)
            .frame(minHeight: rowHeight, alignment: .center)
    }

    /// An invisible copy of every control of the open topic, laid out at the panel's width, that reports each
    /// control's real height. It is disabled, not hit-testable, hidden from accessibility, and uses its own focus state.
    private var measuringCopy: some View {
        let controls = SettingsLayout.controls(for: topic.id, platform: platform, peerCount: model.peers.count)
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(controls, id: \.self) { control in
                controlRow(control, measuring: true)
                    .background(GeometryReader { g in
                        Color.clear.preference(key: ControlHeightKey.self, value: [control: g.size.height])
                    })
            }
        }
        .padding(.horizontal, 14)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxHeight: .infinity, alignment: .top)
        .opacity(0)
        // Disabled takes the copy's buttons and fields out of the Tab order, so nothing invisible can be pressed.
        .disabled(true)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onPreferenceChange(ControlHeightKey.self) { measured = $0 }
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
                Text(pager.label ?? "").font(.caption).foregroundColor(Signature.muted)
            } else {
                Text(topic.title).font(.caption).foregroundColor(Signature.muted)
            }
            Spacer()
            Button { flip(1) } label: { Label("Next", systemImage: "chevron.right").labelStyle(TrailingIconLabelStyle()) }
                .buttonStyle(QuietButtonStyle()).disabled(!pager.hasNext).opacity(pager.hasNext ? 1 : 0.35)
        }
        .frame(minHeight: 36)
    }

    /// Mac keys. Command+arrows are switched off while a text box has focus, so they never fight editing.
    /// Plain arrows are caught by `KeyCatcher`, which also stays out of the way of text editing.
    @ViewBuilder private var keyboardShortcuts: some View {
        #if os(macOS)
        Group {
            Button("") { flip(-1) }.keyboardShortcut(.leftArrow, modifiers: .command)
            Button("") { flip(1) }.keyboardShortcut(.rightArrow, modifiers: .command)
            Button("") { moveTopic(-1) }.keyboardShortcut(.upArrow, modifiers: .command)
            Button("") { moveTopic(1) }.keyboardShortcut(.downArrow, modifiers: .command)
        }
        .disabled(isEditing)
        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
        .background(KeyCatcher(onLeft: { flip(-1) }, onRight: { flip(1) }, onUp: { moveTopic(-1) }, onDown: { moveTopic(1) }))
        #else
        EmptyView()
        #endif
    }

    // MARK: Actions

    private func select(_ index: Int) {
        focus = nil
        saveShortcuts()
        pager.select(topic: index, pages: pages(for: index))
    }

    private func moveTopic(_ delta: Int) { select(pager.topicIndex(moving: delta)) }

    private func flip(_ delta: Int) {
        if delta > 0 { pager.nextPage() } else { pager.previousPage() }
    }

    /// The room or the content changed (bigger text, keyboard, a device paired): re-split into pages,
    /// keep the page of the text box being edited on screen, and hand the cursor back if the move dropped it.
    private func repage() {
        let saved = focus
        pager.update(pages: pages)
        if let c = saved?.control, let i = SettingsLayout.pageIndex(of: c, in: pages) { pager.show(page: i) }
        if let saved {
            DispatchQueue.main.async { if focus == nil { focus = saved } }
        }
    }

    /// Validate and save the shortcut list. Saves only when it really changed; names that were refused are shown.
    private func saveShortcuts() {
        let result = SettingsValidation.shortcutNames(from: shortcutsText)
        shortcutRejects = result.rejected
        if result.accepted != model.settings.values.allowedShortcuts {
            model.settings.update { $0.allowedShortcuts = result.accepted }
        }
        let clean = result.accepted.joined(separator: ", ")
        if clean != shortcutsText { shortcutsText = clean }
    }

    private func applyLAN(_ on: Bool) {
        model.settings.update { $0.lanMode = on }
        model.setDevices(enabled: model.settings.values.devicesEnabled)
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

    private var notesBinding: Binding<String> {
        Binding(get: { model.settings.values.personaNotes },
                set: { v in
                    model.settings.update { $0.personaNotes = SettingsValidation.personaNotes(v) }
                    model.settingsChanged()
                })
    }

    /// The address is kept as a draft while typing and saved only once it is a valid http(s) address.
    private var ollamaBinding: Binding<String> {
        Binding(get: { ollamaDraft },
                set: { v in
                    ollamaDraft = v
                    if let ok = SettingsValidation.ollamaURL(v) {
                        model.settings.update { $0.ollamaURL = ok }
                        model.settingsChanged()
                    }
                })
    }

    private var codeBinding: Binding<String> {
        Binding(get: { code }, set: { code = SettingsValidation.pairingCodeInput($0) })
    }

    // MARK: Controls

    private func caption(_ text: String, color: Color = Signature.muted) -> some View {
        Text(text).font(.caption).foregroundColor(color)
    }

    @ViewBuilder private func controlView(_ control: SettingsControl, measuring: Bool) -> some View {
        let focus = measuring ? $ghostFocus : $focus
        switch control {
        case .assistantName:
            TextField("Name", text: nameBinding).textFieldStyle(.roundedBorder).focused(focus, equals: .name)
        case .personality:
            Picker("Personality", selection: binding(\.personality)) {
                Text("Friendly, light roast").tag(Personality.friendlyRoast)
                Text("No-nonsense").tag(Personality.noNonsense)
            }
        case .personaNotes:
            VStack(alignment: .leading, spacing: 4) {
                caption("Extra persona notes (up to \(SettingsValidation.maxPersonaNotesLength) characters)")
                TextField("Optional", text: notesBinding).textFieldStyle(.roundedBorder).focused(focus, equals: .notes)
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
            apiKeyView(focus)
        case .ollamaURL:
            let valid = SettingsValidation.ollamaURL(ollamaDraft) != nil
            VStack(alignment: .leading, spacing: 4) {
                if valid { caption("Ollama address") } else { caption("Not saved: use http:// or https:// and a host", color: Signature.bad) }
                TextField("http://127.0.0.1:11434", text: ollamaBinding).textFieldStyle(.roundedBorder).focused(focus, equals: .ollamaURL)
                    #if os(iOS)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    #endif
            }
        case .ollamaModel:
            TextField("Ollama model", text: binding(\.ollamaModel)).textFieldStyle(.roundedBorder).focused(focus, equals: .ollamaModel)
        case .dryRun:
            Toggle("Dry run (describe actions, do nothing)", isOn: binding(\.dryRun))
        case .undoLast:
            HStack {
                Button("Undo last action") { model.undoLast() }.buttonStyle(QuietButtonStyle())
                if let n = model.notice { Text(n).font(.caption).foregroundColor(Signature.muted).lineLimit(1) }
            }
        case .allowedShortcuts:
            VStack(alignment: .leading, spacing: 4) {
                if shortcutRejects.isEmpty {
                    caption("Shortcuts the assistant may run (comma separated)")
                } else {
                    caption("Removed (letters, numbers, space, _ and - only, 60 characters, 50 names): " + shortcutRejects.map { String($0.prefix(24)) }.joined(separator: ", "), color: Signature.bad)
                }
                TextField("Shortcut names", text: $shortcutsText).textFieldStyle(.roundedBorder)
                    .focused(focus, equals: .shortcuts).onSubmit { saveShortcuts() }
            }
        case .devicesEnabled:
            Toggle("Connect my devices (off by default)", isOn: Binding(
                get: { model.settings.values.devicesEnabled },
                set: { model.setDevices(enabled: $0) }))
        case .lanMode:
            #if os(macOS)
            VStack(alignment: .leading, spacing: 2) {
                Toggle("Home network mode (no Tailscale)", isOn: Binding(
                    get: { model.settings.values.lanMode },
                    set: { v in if v && !lanConfirmed { showLANConfirm = true } else { applyLAN(v) } }))
                    .disabled(!model.settings.values.devicesEnabled)
                caption("Lets devices on your Wi-Fi find this one. Off by default.")
            }
            #else
            EmptyView()
            #endif
        case .syncStatus:
            Text(syncText).font(.footnote).foregroundColor(Signature.muted)
        case .peer(let i):
            if i < model.peers.count { peerRow(model.peers[i]) }
        case .showPairingCode:
            pairingCodeView
        case .pairWithDevice:
            pairView(focus)
        case .dataNote:
            Text("Everything stays on your devices: memory.md, notes, actions.log.").font(.footnote).foregroundColor(Signature.muted)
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

    private func apiKeyView(_ focus: FocusState<Field?>.Binding) -> some View {
        Group {
            if model.settings.values.useClaudeAPI {
                VStack(alignment: .leading, spacing: 4) {
                    SecureField(model.hasAPIKey ? "Key saved (type to replace)" : "Paste your key", text: $apiKey)
                        .textFieldStyle(.roundedBorder).focused(focus, equals: .key)
                    HStack {
                        Button("Save key") { model.saveAPIKey(apiKey); apiKey = "" }.buttonStyle(QuietButtonStyle()).disabled(apiKey.isEmpty)
                        if model.hasAPIKey { Button("Remove key") { model.saveAPIKey("") }.buttonStyle(QuietButtonStyle()) }
                        caption("Stored in this device's Keychain.")
                    }
                }
            } else {
                Text("Turn on your own key to add it here.").font(.footnote).foregroundColor(Signature.muted)
            }
        }
    }

    private func peerRow(_ peer: PeerRecord) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(peer.name)
                Text(peer.role == .hub ? "Hub" : "Satellite").font(.caption).foregroundColor(Signature.muted)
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
            if let c = model.pairingCode { Text(c).font(.system(.title, design: .monospaced).weight(.bold)) }
        }
    }
    #else
    private var pairingCodeView: some View { EmptyView() }
    #endif

    /// One control, so the address box, its button and the code row always sit on the same page.
    private func pairView(_ focus: FocusState<Field?>.Binding) -> some View {
        let enabled = model.settings.values.devicesEnabled
        let cleanHost = SettingsValidation.pairHost(host)
        return VStack(alignment: .leading, spacing: 6) {
            TextField("Name or address of the device to join", text: $host).textFieldStyle(.roundedBorder)
                .focused(focus, equals: .host).disabled(!enabled)
                #if os(iOS)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                #endif
            Button("Pair with that device") { model.pair(with: cleanHost) }
                .buttonStyle(QuietButtonStyle())
                .disabled(!enabled || cleanHost.isEmpty)
            if model.askingForCode {
                HStack {
                    TextField("Type the 6-digit code it shows", text: codeBinding).textFieldStyle(.roundedBorder)
                        .focused(focus, equals: .code)
                        #if os(iOS)
                        .keyboardType(.numberPad)
                        #endif
                    Button("Confirm code") { model.submitCode(code); code = "" }
                        .buttonStyle(QuietButtonStyle())
                        .disabled(!SettingsValidation.isValidPairingCode(code))
                }
            }
        }
    }
}

/// Carries each control's measured height up from the hidden measuring copy.
private struct ControlHeightKey: PreferenceKey {
    static var defaultValue: [SettingsControl: CGFloat] { [:] }
    static func reduce(value: inout [SettingsControl: CGFloat], nextValue: () -> [SettingsControl: CGFloat]) {
        value.merge(nextValue()) { $1 }
    }
}

private struct TrailingIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.title; configuration.icon }
    }
}

private extension View {
    /// `onChange` with the new value only, using the two-argument form where the system has it.
    @ViewBuilder func onChangeOf<V: Equatable>(_ value: V, _ action: @escaping (V) -> Void) -> some View {
        if #available(iOS 17, macOS 14, *) {
            onChange(of: value) { _, new in action(new) }
        } else {
            onChange(of: value, perform: action)
        }
    }
}

#if os(macOS)
/// Plain arrow keys on the Mac: left/right flip pages, up/down move between topics.
/// Ignored while a text box is being edited, and for any window other than the one this view is in.
private struct KeyCatcher: NSViewRepresentable {
    var onLeft: () -> Void, onRight: () -> Void, onUp: () -> Void, onDown: () -> Void

    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        context.coordinator.view = v
        context.coordinator.install()
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) { context.coordinator.parent = self }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    static func dismantleNSView(_ nsView: NSView, coordinator: Coordinator) { coordinator.remove() }

    @MainActor final class Coordinator {
        var parent: KeyCatcher
        weak var view: NSView?
        private var monitor: Any?
        init(_ p: KeyCatcher) { parent = p }
        func install() {
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
                // AppKit calls local monitors on the main thread.
                MainActor.assumeIsolated { self?.handle(e) ?? e }
            }
        }
        private func handle(_ e: NSEvent) -> NSEvent? {
            guard let window = view?.window, e.window === window,
                  e.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
                  !(window.firstResponder is NSText) else { return e }
            switch e.keyCode {
            case 123: parent.onLeft(); return nil
            case 124: parent.onRight(); return nil
            case 126: parent.onUp(); return nil
            case 125: parent.onDown(); return nil
            default: return e
            }
        }
        func remove() { if let m = monitor { NSEvent.removeMonitor(m); monitor = nil } }
    }
}
#endif
