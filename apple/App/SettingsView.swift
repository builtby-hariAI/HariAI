// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if os(macOS)
import AppKit
#endif

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var apiKey = ""
    @State private var shortcutsText = ""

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

    var body: some View {
        Form {
            Section("Assistant") {
                TextField("Name", text: nameBinding)
                Picker("Personality", selection: binding(\.personality)) {
                    Text("Friendly, light roast").tag(Personality.friendlyRoast)
                    Text("No-nonsense").tag(Personality.noNonsense)
                }
            }

            Section("Brain") {
                Picker("Use", selection: binding(\.routeMode)) {
                    Text("Automatic").tag(RouteMode.auto)
                    Text("Always Claude").tag(RouteMode.alwaysCloud)
                    Text("Always home device").tag(RouteMode.alwaysHome)
                    Text("Always local").tag(RouteMode.alwaysLocal)
                }
                #if os(macOS)
                Toggle("Use my logged-in Claude Code (subscription)", isOn: binding(\.useClaudeCLI))
                TextField("Ollama address", text: binding(\.ollamaURL))
                TextField("Ollama model", text: binding(\.ollamaModel))
                #endif
                Toggle("Use my own Claude API key", isOn: binding(\.useClaudeAPI))
                if model.settings.values.useClaudeAPI {
                    SecureField(model.hasAPIKey ? "Key saved (type to replace)" : "Paste your key", text: $apiKey)
                    HStack {
                        Button("Save key") { model.saveAPIKey(apiKey); apiKey = "" }.disabled(apiKey.isEmpty)
                        if model.hasAPIKey { Button("Remove key") { model.saveAPIKey("") } }
                    }
                    Text("The key is stored in the Keychain on this device only.").font(.footnote).foregroundColor(.secondary)
                }
            }

            Section("Safety") {
                Toggle("Dry run (describe actions, do nothing)", isOn: binding(\.dryRun))
                TextField("Shortcuts the assistant may run (comma separated)", text: $shortcutsText)
                    .onAppear { shortcutsText = model.settings.values.allowedShortcuts.joined(separator: ", ") }
                    .onSubmit { saveShortcuts() }
                Button("Undo last action") { model.undoLast() }
                if let n = model.notice { Text(n).font(.footnote).foregroundColor(.secondary) }
            }

            DevicesSection()

            Section("Data") {
                Text("Everything stays on your devices: memory.md, notes, actions.log.").font(.footnote).foregroundColor(.secondary)
                #if os(macOS)
                Button("Show data folder") { NSWorkspace.shared.open(model.paths.root) }
                #endif
            }

            #if !os(macOS)
            Section { Button("Done") { saveShortcuts(); dismiss() } }
            #endif
        }
        #if os(macOS)
        .formStyle(.grouped)
        .frame(minWidth: 460, minHeight: 560)
        #endif
        .onDisappear { saveShortcuts() }
    }

    private func saveShortcuts() {
        let list = shortcutsText.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        model.settings.update { $0.allowedShortcuts = list }
    }
}

struct DevicesSection: View {
    @EnvironmentObject var model: AppModel
    @State private var host = ""
    @State private var code = ""
    @State private var approveCode = ""
    @State private var peerRoleChoice: DeviceRole?

    var body: some View {
        Section("Devices") {
            Toggle("Connect my devices (off by default)", isOn: Binding(
                get: { model.settings.values.devicesEnabled },
                set: { model.setDevices(enabled: $0) }))
            if model.settings.values.devicesEnabled {
                #if os(macOS)
                Toggle("Home network mode (no Tailscale)", isOn: Binding(
                    get: { model.settings.values.lanMode },
                    set: { v in model.settings.update { $0.lanMode = v }; model.setDevices(enabled: true) }))
                #endif
                if !model.syncStatus.isEmpty { Text(model.syncStatus).font(.footnote).foregroundColor(.secondary) }

                ForEach(model.peers, id: \.id) { peer in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(peer.name)
                            Text(peer.role == .hub ? "Hub" : "Satellite").font(.footnote).foregroundColor(.secondary)
                        }
                        Spacer()
                        Button("Sync") { model.syncNow(with: peer) }
                        Button("Unpair", role: .destructive) { model.unpair(peer) }
                    }
                }

                // The person says what the OTHER device is. Nothing is paired until they choose.
                Picker("The other device is a", selection: $peerRoleChoice) {
                    Text("Choose...").tag(DeviceRole?.none)
                    Text("Hub (my main computer)").tag(DeviceRole?.some(.hub))
                    Text("Satellite (phone, tablet, second device)").tag(DeviceRole?.some(.satellite))
                }
                #if os(macOS)
                Button("Show a pairing code on this device") { if let r = peerRoleChoice { model.startPairingAsHost(peerRole: r) } }
                    .disabled(peerRoleChoice == nil)
                if let c = model.pairingCode {
                    Text(c).font(.system(size: 28, weight: .bold, design: .monospaced))
                }
                #endif
                TextField("Name or address of the device to join", text: $host)
                Button("Pair with that device") { if let r = peerRoleChoice { model.pair(with: host, peerRole: r) } }
                    .disabled(host.trimmingCharacters(in: .whitespaces).isEmpty || peerRoleChoice == nil)
                if model.askingForCode {
                    TextField("Type the 6-digit code it shows", text: $code)
                    Button("Confirm code") { model.submitCode(code); code = "" }
                }
            }
        }
        .alert("Pair this device?", isPresented: Binding(get: { model.pairApproval != nil }, set: { _ in }),
               actions: {
                   TextField("6-digit code", text: $approveCode)
                   Button("Pair") { let c = approveCode; approveCode = ""; model.answerPairApproval(c) }
                   Button("Cancel", role: .cancel) { approveCode = ""; model.answerPairApproval(nil) }
               },
               message: { Text("\(model.pairApproval?.peerName ?? "A device") wants to pair. Type the 6-digit code to continue. Pair only if you just started this on your own device.") })
    }
}
