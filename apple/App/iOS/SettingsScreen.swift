// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAICore
import HariAIAppModel

/// Assistant name, face style, personality, brain order, Claude key, app lock.
struct SettingsScreen: View {
    @ObservedObject var vm: SettingsViewModel
    @ObservedObject var lock: AppLockModel
    @State private var keyDraft = ""

    var body: some View {
        IOSScreen(title: "Settings") {
            IOSCard(title: "Assistant name") {
                TextField("HariAI", text: $vm.nameDraft)
                    .textInputAutocapitalization(.words)
                    .onSubmit { vm.commitName() }
                Button("Save name") { vm.commitName() }.buttonStyle(QuietButtonStyle())
            }
            IOSCard(title: "Face style") {
                Picker("Face style", selection: Binding(get: { vm.faceStyle }, set: { vm.faceStyle = $0 })) {
                    ForEach(FaceStyleChoice.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
            }
            IOSCard(title: "Personality") {
                Picker("Personality", selection: Binding(get: { vm.personality }, set: { vm.personality = $0 })) {
                    Text("Friendly roast").tag(Personality.friendlyRoast)
                    Text("No nonsense").tag(Personality.noNonsense)
                }
                .pickerStyle(.segmented)
            }
            IOSCard(title: "Who answers") {
                Picker("Who answers", selection: Binding(get: { vm.routeMode }, set: { vm.routeMode = $0 })) {
                    Text("Auto (home brain first)").tag(RouteMode.auto)
                    Text("Always my computer").tag(RouteMode.alwaysHome)
                    Text("Always Claude").tag(RouteMode.alwaysCloud)
                }
            }
            IOSCard(title: "Claude key (optional)") {
                SecureField(vm.hasClaudeKey ? "Key saved. Paste a new one to replace it." : "Paste your own key", text: $keyDraft)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                HStack {
                    Button("Save") { vm.saveClaudeKey(keyDraft); keyDraft = "" }.buttonStyle(QuietButtonStyle()).disabled(keyDraft.isEmpty)
                    if vm.hasClaudeKey { Button("Remove") { vm.saveClaudeKey("") }.buttonStyle(QuietButtonStyle()) }
                }
                if let m = vm.keyMessage { Text(m).font(.system(size: 12)).foregroundColor(Signature.muted) }
            }
            IOSCard(title: "App lock") {
                Toggle("Face ID or passcode to open HariAI", isOn: Binding(get: { lock.isEnabled }, set: { on in Task { await vm.setLock(on) } }))
                if let m = vm.lockMessage { Text(m).font(.system(size: 12)).foregroundColor(Signature.muted) }
                if let w = lock.warning { Text(w).font(.system(size: 12)).foregroundColor(IOSPalette.dn) }
            }
            Text("Built by Hari").font(.system(size: 11)).foregroundColor(Signature.muted)
        }
    }
}
#endif
