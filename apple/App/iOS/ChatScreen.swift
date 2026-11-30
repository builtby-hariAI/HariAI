// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAICore
import HariAIAppModel

struct ChatScreen: View {
    @ObservedObject var vm: ChatViewModel
    @ObservedObject var nav: NavigationState
    @ObservedObject var app: AppModel
    @State private var held = false
    @FocusState private var focused: Bool

    private func face(_ a: FaceActivity) -> FaceState {
        switch a {
        case .idle: return .idle
        case .listening: return .listening
        case .thinking: return .thinking
        case .speaking: return .speaking
        }
    }

    var body: some View {
        ZStack {
            SoftGridBackground()
            VStack(spacing: 10) {
                FaceView(state: app.faceState != .idle ? app.faceState : face(vm.face), level: app.faceLevel,
                         brain: FaceBrain(route: vm.activeRoute), style: app.faceStyle)
                    .frame(height: 130)
                Text(vm.routeSummary).font(.system(size: 12)).foregroundColor(Signature.muted)
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 10) {
                            ForEach(vm.setupCards) { card in
                                SetupCardView(card: card) { nav.selection = card.action == .openDevices ? .devices : .settings }
                            }
                            ForEach(vm.messages) { m in Bubble(message: m).id(m.id) }
                        }
                        .padding(.vertical, 4)
                    }
                    .onChange(of: vm.messages.last?.text) { _ in
                        if let last = vm.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
                if let n = vm.notice { Text(n).font(.system(size: 12)).foregroundColor(Signature.muted) }
                if let chip = vm.toolChip { Text(chip).font(.system(size: 12, weight: .semibold)).foregroundColor(Signature.accent) }
                composer
            }
            .padding(16)
        }
        .foregroundColor(Signature.text)
        .navigationTitle("Chat")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { vm.clear() } label: { Image(systemName: "trash") }.accessibilityLabel(Text("Clear chat"))
            }
        }
        // The Action button / hariai://talk link starts listening; tap the mic once more (or hold it) to finish.
        .onAppear { if nav.startTalking { nav.startTalking = false; held = true; app.talkDown() } }
    }

    private var composer: some View {
        HStack(spacing: 8) {
            TextField("Ask anything", text: $vm.draft, axis: .vertical)
                .lineLimit(1...4)
                .focused($focused)
                .padding(10)
                .background(Signature.surface)
                .overlay(RoundedRectangle(cornerRadius: CGFloat(SignatureTokens.buttonRadius)).stroke(IOSPalette.strongBorder, lineWidth: 1))
                .submitLabel(.send)
                .onSubmit { vm.send() }
            Image(systemName: "mic.fill")
                .padding(10)
                .foregroundColor(held ? Signature.accent : Signature.muted)
                .overlay(Circle().stroke(Signature.border, lineWidth: 1))
                .gesture(DragGesture(minimumDistance: 0)
                    .onChanged { _ in if !held { held = true; app.talkDown() } }
                    .onEnded { _ in if held { held = false; app.talkUp() } })
                .accessibilityLabel(Text("Hold to talk"))
            if vm.isSending {
                Button("Stop") { vm.stop() }.buttonStyle(QuietButtonStyle())
            } else {
                Button("Send") { vm.send() }.buttonStyle(PrimaryButtonStyle()).disabled(!vm.canSend)
            }
        }
    }
}

private struct Bubble: View {
    let message: HariAIAppModel.DisplayMessage
    var body: some View {
        let mine = message.role == .user
        HStack {
            if mine { Spacer(minLength: 40) }
            VStack(alignment: .leading, spacing: 4) {
                Text(message.text.isEmpty ? "..." : message.text)
                    .font(.system(size: 16))
                    .foregroundColor(message.isError ? IOSPalette.dn : Signature.text)
                    .textSelection(.enabled)
                if !mine, let r = message.route {
                    Text(Format.routeLabel(r)).font(.system(size: 11)).foregroundColor(Signature.color(for: r))
                }
            }
            .padding(10)
            .background(mine ? Signature.surface2 : Signature.surface)
            .overlay(RoundedRectangle(cornerRadius: CGFloat(SignatureTokens.radius)).stroke(Signature.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: CGFloat(SignatureTokens.radius)))
            if !mine { Spacer(minLength: 40) }
        }
    }
}

private struct SetupCardView: View {
    let card: SetupCard
    let open: () -> Void
    var body: some View {
        IOSCard(title: card.title) {
            Text(card.detail).font(.system(size: 14))
            Button(card.action == .openDevices ? "Open Devices" : "Open Settings", action: open).buttonStyle(QuietButtonStyle())
        }
    }
}
#endif
