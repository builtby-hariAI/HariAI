// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAICore
import HariAIAppModel

/// Pair with the 6-digit code, see the PC or Mac status (temps, Game Mode), open allowed apps.
struct DevicesScreen: View {
    @ObservedObject var vm: DevicesViewModel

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
                if vm.selectedPeerID == row.id { Image(systemName: "checkmark.circle.fill").foregroundColor(IOSPalette.up) }
            }
            HStack {
                Button("Status") { vm.selectedPeerID = row.id; Task { await vm.refreshStats() } }.buttonStyle(QuietButtonStyle())
                Button("Sync") { Task { await vm.syncNow(row.id) } }.buttonStyle(QuietButtonStyle())
                Button("Unpair", role: .destructive) { Task { await vm.unpair(row.id) } }.buttonStyle(QuietButtonStyle())
            }
        }
    }

    private var statusCard: some View {
        IOSCard(title: "Status of \(vm.selectedPeer?.name ?? "")") {
            if let err = vm.statsError { Text(err).font(.system(size: 13)).foregroundColor(IOSPalette.dn) }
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
                Toggle("Game Mode", isOn: Binding(get: { s.gameMode }, set: { on in Task { await vm.setGameMode(on) } }))
                    .disabled(vm.gameModeBusy)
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
