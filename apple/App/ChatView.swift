// Built by Hari - MIT License
import SwiftUI
import HariAICore

struct ChatView: View {
    @State private var held = false
    @EnvironmentObject var model: AppModel
    /// The dock screen uses bigger text (22 pt minimum on the 5-inch panel).
    var large = false

    var body: some View {
        VStack(spacing: 10) {
            statusRow
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if model.availableBrains.isEmpty { AddBrainCard() }
                        ForEach(model.messages) { m in
                            MessageBubble(message: m, large: large).id(m.id)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .onChange(of: model.messages.last?.text) { _ in
                    if let last = model.messages.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
                }
            }
            if let notice = model.notice {
                Text(notice).font(large ? Font.system(size: 18) : Font.caption).foregroundColor(Signature.muted)
            }
            if let chip = model.toolChip { ToolChip(text: chip, large: large) }
            InputBar(large: large)
        }
    }

    private var statusRow: some View {
        HStack(spacing: 8) {
            RouteBadge(route: model.activeRoute ?? model.availableBrains.first, large: large)
            Spacer()
            if model.settings.values.dryRun {
                Text("Dry run").font(large ? Font.system(size: 16, weight: .semibold) : Font.caption2.weight(.semibold))
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Signature.coral.opacity(0.2)).clipShape(Capsule())
            }
        }
    }
}

struct RouteBadge: View {
    var route: RouteTarget?
    var large = false

    private var text: String {
        switch route {
        case .cloud: return "Claude"
        case .home: return "Home"
        case .local: return "Local"
        case .none: return "No brain yet"
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(Signature.color(for: route)).frame(width: 8, height: 8)
            Text(text).font(large ? Font.system(size: 18, weight: .semibold) : Font.caption.weight(.semibold)).foregroundColor(Signature.muted)
        }
        .padding(.horizontal, 10).padding(.vertical, 4)
        .background(Signature.surface2.opacity(0.6))
        .clipShape(Capsule())
        .accessibilityLabel(Text("Answering with \(text)"))
    }
}

struct MessageBubble: View {
    @EnvironmentObject var model: AppModel
    var message: DisplayMessage
    var large = false

    private var isUser: Bool { message.role == .user }

    var body: some View {
        HStack {
            if isUser { Spacer(minLength: 40) }
            VStack(alignment: .leading, spacing: 4) {
                if !isUser {
                    Text(model.assistantName).font(large ? Font.system(size: 16, weight: .semibold) : Font.caption2.weight(.semibold)).foregroundColor(Signature.muted)
                }
                Text(message.text.isEmpty ? "..." : message.text)
                    .font(large ? Font.system(size: 22) : Font.callout)
                    .foregroundColor(isUser ? Signature.onAccent : (message.isError ? Signature.bad : Signature.text))
                    .textSelection(.enabled)
            }
            .padding(12)
            .background(isUser ? Signature.accent : Signature.surface)
            .overlay(RoundedRectangle(cornerRadius: Signature.radius).stroke(isUser ? Color.clear : Signature.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Signature.radius))
            if !isUser { Spacer(minLength: 40) }
        }
    }
}

struct ToolChip: View {
    var text: String
    var large = false
    var body: some View {
        Text(text)
            .font(large ? Font.system(size: 18, weight: .semibold) : Font.caption.weight(.semibold))
            .foregroundColor(Signature.text)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Signature.accent.opacity(0.18))
            .clipShape(Capsule())
    }
}

/// Shown when no brain is connected. Missing parts are an "add this" card, never an error.
struct AddBrainCard: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Connect a brain").font(.callout.weight(.semibold)).foregroundColor(Signature.text)
            #if os(macOS)
            Text("Install Ollama and a model for a local brain, or log in to Claude Code (`claude`) to use your own Claude. Settings has the switches.")
                .font(.footnote).foregroundColor(Signature.muted)
            #else
            Text("Pair this device with your Mac or PC in Settings > Devices to use its model, or add your own Claude key.")
                .font(.footnote).foregroundColor(Signature.muted)
            #endif
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .signatureCard()
    }
}

struct InputBar: View {
    @EnvironmentObject var model: AppModel
    var large = false

    var body: some View {
        HStack(spacing: 8) {
            TextField("Message \(model.assistantName)", text: $model.draft)
                .textFieldStyle(.plain)
                .font(large ? Font.system(size: 22) : Font.callout)
                .padding(10)
                .background(Signature.surface)
                .overlay(RoundedRectangle(cornerRadius: Signature.radius).stroke(Signature.border, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: Signature.radius))
                .onSubmit { model.send() }
            talkButton
            Button(action: { model.send() }) {
                Image(systemName: "arrow.up").font(large ? Font.system(size: 22, weight: .bold) : Font.callout.weight(.bold))
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(model.draft.trimmingCharacters(in: .whitespaces).isEmpty)
            .accessibilityLabel(Text("Send"))
        }
    }

    /// Push-to-talk: hold to listen, release to send. The face follows the mic level through the voice layer.
    private var talkButton: some View {
        Image(systemName: "mic.fill")
            .font(large ? Font.system(size: 22) : Font.callout)
            .foregroundColor(Signature.muted)
            .padding(10)
            .overlay(Circle().stroke(Signature.border, lineWidth: 1))
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { _ in if !held { held = true; model.talkDown() } }
                .onEnded { _ in held = false; model.talkUp() })
            .accessibilityLabel(Text("Hold to talk"))
    }
}
