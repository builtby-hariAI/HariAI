// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAICore
import HariAIAppModel

/// Pair with the 6-digit code, see the PC or Mac status (temps, Game Mode), open allowed apps.
struct DevicesScreen: View {
    @ObservedObject var vm: DevicesViewModel
    @State private var confirmUnpair: DeviceRow?

    var body: some View {
        IOSScreen(title: "Devices") {
            IOSCard(title: "Devices") {
                Toggle("Connect to my other devices", isOn: Binding(get: { vm.devicesOn }, set: { on in Task { await vm.setDevices(on) } }))
                Text("Off by default. Turn on to pair with your Mac or PC over Tailscale.").font(.system(size: 12)).foregroundColor(Signature.muted)
            }
            if vm.devicesOn { pairCard }
            if !vm.status.isEmpty { Text(vm.status).font(.system(size: 13)).foregroundColor(Signature.muted) }
            ForEach(vm.rows) { row in deviceCard(row) }
            if vm.selectedPeer != nil { statusCard }
        }
        .task { await vm.load() }
        .confirmationDialog("Unpair \(confirmUnpair?.name ?? "this device")?", isPresented: Binding(get: { confirmUnpair != nil }, set: { if !$0 { confirmUnpair = nil } }),
                            titleVisibility: .visible) {
            Button("Unpair", role: .destructive) { if let r = confirmUnpair { Task { await vm.unpair(r.id) } }; confirmUnpair = nil }
            Button("Cancel", role: .cancel) { confirmUnpair = nil }
        } message: {
            Text("It will no longer be able to reach this phone, and the saved control key is deleted.")
        }
    }

    private var pairCard: some View {
        IOSCard(title: "Pair with the code") {
            Text("On your Mac or PC open HariAI, Devices, Pair a device. It shows 6 digits.").font(.system(size: 13))
            TextField("Computer name (as Tailscale shows it)", text: $vm.host)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(10).background(Signature.surface2).clipShape(RoundedRectangle(cornerRadius: 8))
            TextField("6-digit code", text: $vm.code)
                .keyboardType(.numberPad).textContentType(.oneTimeCode)
                .padding(10).background(Signature.surface2).clipShape(RoundedRectangle(cornerRadius: 8))
            Button(vm.isPairing ? "Pairing..." : "Pair") { Task { await vm.pair() } }
                .buttonStyle(PrimaryButtonStyle()).disabled(!vm.canPair)
        }
    }

    private func deviceCard(_ row: DeviceRow) -> some View {
        IOSCard {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name).font(.system(size: 16, weight: .semibold))
                    Text("\(row.roleText) - \(row.lastSyncText)").font(.system(size: 12)).foregroundColor(Signature.muted)
                }
                Spacer()
                if vm.selectedPeerID == row.id {
                    Image(systemName: "checkmark.circle.fill").foregroundColor(IOSPalette.up).accessibilityLabel(Text("Selected"))
                }
            }
            HStack {
                Button("Status") { vm.selectedPeerID = row.id; Task { await vm.refreshStats() } }.buttonStyle(QuietButtonStyle())
                    .accessibilityLabel(Text("Status of \(row.name)"))
                Button("Sync") { Task { await vm.syncNow(row.id) } }.buttonStyle(QuietButtonStyle())
                    .accessibilityLabel(Text("Sync with \(row.name)"))
                Button("Unpair", role: .destructive) { confirmUnpair = row }.buttonStyle(QuietButtonStyle())
                    .accessibilityLabel(Text("Unpair \(row.name)"))
            }
        }
    }

    /// Control pairing: the phone shows its 6 digits (typed on the computer), the computer's digits are typed here.
    private var controlSetup: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let digits = vm.controlDigits {
                Text("Type these digits on \(vm.selectedPeer?.name ?? "the computer"):").font(.system(size: 13))
                Text(digits).font(.system(size: 28, weight: .bold, design: .monospaced))
                    .accessibilityLabel(Text(digits.map(String.init).joined(separator: " ")))
                TextField("Digits it shows", text: $vm.controlTyped)
                    .keyboardType(.numberPad)
                    .padding(10).background(Signature.surface2).clipShape(RoundedRectangle(cornerRadius: 8))
                HStack {
                    Button("Finish") { Task { await vm.finishControlPairing() } }.buttonStyle(PrimaryButtonStyle())
                    Button("Cancel") { vm.cancelControlPairing() }.buttonStyle(QuietButtonStyle())
                }
            } else {
                Text("On the computer open HariAI, Devices, Pair a device, then press the button below.").font(.system(size: 13))
                Button("Set up control") { Task { await vm.beginControlPairing() } }.buttonStyle(PrimaryButtonStyle())
            }
        }
    }

    private var statusCard: some View {
        IOSCard(title: "Status of \(vm.selectedPeer?.name ?? "")") {
            if let err = vm.statsError { Text(err).font(.system(size: 13)).foregroundColor(IOSPalette.dn) }
            if vm.needsControlSetup { controlSetup }
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                ForEach(vm.tiles) { t in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(t.label).font(.system(size: 12)).foregroundColor(Signature.muted)
                        Text(t.value).font(.system(size: 22, weight: .bold)).foregroundColor(IOSPalette.color(t.level))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10).background(Signature.surface2).clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }
            if let s = vm.stats {
                if let on = s.gameMode {
                    Toggle("Game Mode", isOn: Binding(get: { on }, set: { new in Task { await vm.setGameMode(new) } }))
                        .disabled(vm.gameModeBusy)
                } else {
                    // The hub did not say: show a dash, never a made-up "off".
                    HStack { Text("Game Mode"); Spacer(); Text("--").foregroundColor(Signature.muted) }
                }
                if !s.openableApps.isEmpty {
                    Text("Open on that computer").font(.system(size: 12)).foregroundColor(Signature.muted)
                    ForEach(s.openableApps, id: \.self) { app in
                        Button(app) { Task { await vm.openApp(app) } }.buttonStyle(QuietButtonStyle())
                    }
                }
            }
            Button("Refresh") { Task { await vm.refreshStats() } }.buttonStyle(QuietButtonStyle())
        }
    }
}
#endif
