// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import UniformTypeIdentifiers
import HariAICore
import HariAIAppModel

/// Send files to another device. Files come from the in-app picker or "Open in HariAI" (the share-sheet extension
/// needs an app group, which a free Apple ID cannot sign). Sending goes through the Nearby/Taildrop interface.
struct SendScreen: View {
    @ObservedObject var vm: SendFileViewModel
    @ObservedObject var nav: NavigationState
    @State private var picking = false

    var body: some View {
        IOSScreen(title: "Send") {
            if !vm.isAvailable {
                IOSCard(title: "Nearby is not set up yet") {
                    Text("Sending to nearby devices arrives with the Nearby module. You can already pick files; they wait here.")
                        .font(.footnote)
                }
            }
            Button("Choose files") { picking = true }.buttonStyle(PrimaryButtonStyle())

            if !vm.files.isEmpty {
                IOSCard(title: vm.totalText) {
                    ForEach(vm.files) { f in
                        HStack {
                            Text(f.name).font(.subheadline).lineLimit(1)
                            Spacer()
                            Text(Format.bytes(f.sizeBytes)).font(.caption).foregroundColor(Signature.muted)
                            Button { vm.remove(f.id) } label: { Image(systemName: "xmark.circle") }.accessibilityLabel(Text("Remove \(f.name)"))
                        }
                    }
                }
                IOSCard(title: "Send to") {
                    if vm.peers.isEmpty { Text("No nearby devices found.").font(.footnote).foregroundColor(Signature.muted) }
                    ForEach(vm.peers) { p in
                        Button { vm.selectedPeerID = p.id } label: {
                            HStack {
                                Text(p.name)
                                Spacer()
                                if vm.selectedPeerID == p.id { Image(systemName: "checkmark").foregroundColor(IOSPalette.up) }
                            }
                        }
                        .foregroundColor(Signature.text)
                    }
                    Button(vm.isSending ? "Sending..." : "Send") { vm.send() }
                        .buttonStyle(PrimaryButtonStyle()).disabled(!vm.canSend)
                }
            }
            if let m = vm.message { Text(m).font(.footnote).foregroundColor(Signature.muted) }
            if let p = vm.progress { Text(Self.text(p)).font(.footnote).foregroundColor(Signature.muted) }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { add(urls) }
        }
        .task { await vm.refreshPeers() }
        .onAppear { add(nav.consumeIncomingFiles()) }
        .onChange(of: nav.incomingFiles) { _ in add(nav.consumeIncomingFiles()) }
    }

    private func add(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        let files: [OutgoingFile] = urls.compactMap { url in
            let size = url.withSecurityScopedAccess {
                (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 } ?? 0
            }
            return OutgoingFile(url: url, sizeBytes: Int64(size))
        }
        vm.add(files)
    }

    private static func text(_ p: SendProgress) -> String {
        switch p {
        case .waitingForAccept: return "Waiting for the other device to accept..."
        case .sending(let f): return "Sending \(SafeInt.clamped(f * 100, in: 0...100, rule: .towardZero))%"
        case .done: return "Done."
        case .declined: return "Declined."
        }
    }
}
#endif

extension URL {
    /// Runs `body` with security-scoped access to this URL, and always releases it afterwards (also when `body` throws).
    /// Whoever reads the file later (the sender) must wrap its own reads the same way.
    func withSecurityScopedAccess<T>(_ body: () throws -> T) rethrows -> T {
        let started = startAccessingSecurityScopedResource()
        defer { if started { stopAccessingSecurityScopedResource() } }
        return try body()
    }
}
