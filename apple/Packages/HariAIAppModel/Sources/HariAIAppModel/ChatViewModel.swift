// Built by Hari - MIT License
import Foundation
import HariAICore

public struct DisplayMessage: Identifiable, Equatable, Sendable {
    public let id: UUID
    public var role: ChatMessage.Role
    public var text: String
    public var route: RouteTarget?
    public var isError: Bool
    public init(role: ChatMessage.Role, text: String, route: RouteTarget? = nil, isError: Bool = false, id: UUID = UUID()) {
        self.id = id; self.role = role; self.text = text; self.route = route; self.isError = isError
    }
}

public enum FaceActivity: String, Equatable, Sendable { case idle, listening, thinking, speaking }

/// Runs one chat turn. Production wraps `AgentLoop` over the phone's `BrainRouter` (home brain first, Claude if a key is set);
/// tests pass a scripted fake. Async so the app can fetch the router that is current right now.
public protocol ChatRunner: Sendable {
    func run(history: [ChatMessage], spoken: Bool) async -> AsyncThrowingStream<AgentLoop.Event, Error>
}

public struct AgentChatRunner: ChatRunner {
    public let makeLoop: @Sendable () async -> AgentLoop
    public let system: @Sendable () async -> String
    public init(makeLoop: @escaping @Sendable () async -> AgentLoop, system: @escaping @Sendable () async -> String) {
        self.makeLoop = makeLoop; self.system = system
    }

    public func run(history: [ChatMessage], spoken: Bool) async -> AsyncThrowingStream<AgentLoop.Event, Error> {
        var sys = await system()
        if spoken { sys += (sys.isEmpty ? "" : "\n\n") + SpokenStyle.systemHint }
        let lastUser = history.last(where: { $0.role == .user })?.content ?? ""
        return await makeLoop().run(system: sys.isEmpty ? nil : sys, history: history,
                                    tier: spoken ? .fast : TierClassifier.tier(for: lastUser))
    }
}

/// "Add this" cards shown above the chat when a brain is missing. Never errors.
public struct SetupCard: Equatable, Sendable, Identifiable {
    public enum Action: Equatable, Sendable { case openDevices, openSettings }
    public var id: String
    public var title: String
    public var detail: String
    public var action: Action
}

@MainActor
public final class ChatViewModel: ViewModel {
    public static let maxDisplayed = 100        // low memory: old turns drop off the screen list
    public static let historyTurns = 20         // what the brain gets

    public private(set) var messages: [DisplayMessage] = [] { willSet { changed() } }
    public var draft = "" { willSet { changed() } }
    public private(set) var isSending = false { willSet { changed() } }
    public private(set) var notice: String? { willSet { changed() } }
    public private(set) var toolChip: String? { willSet { changed() } }
    public private(set) var activeRoute: RouteTarget? { willSet { changed() } }
    public private(set) var face: FaceActivity = .idle { willSet { changed() } }
    /// Set by the voice layer: true while the answer is read aloud. Spoken turns get the short-answer hint.
    public var spokenMode = false { willSet { changed() } }
    /// Brains this phone can use right now, in order (home first). The app model keeps it current.
    public var availableBrains: [RouteTarget] = [] { willSet { changed() } }
    public var hasPairedHub = false { willSet { changed() } }
    public var hasClaudeKey = false { willSet { changed() } }

    private let runner: ChatRunner
    private var task: Task<Void, Never>?

    public init(runner: ChatRunner) { self.runner = runner; super.init() }

    public var canSend: Bool { !isSending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Which "add this" cards to show. With a hub, or a key, there is nothing to add.
    public var setupCards: [SetupCard] {
        var cards: [SetupCard] = []
        if !hasPairedHub {
            cards.append(SetupCard(id: "pair", title: "Pair your Mac or PC",
                                   detail: "Your computer's AI answers here over Tailscale. Open Devices and enter the 6-digit code.",
                                   action: .openDevices))
        }
        if !hasClaudeKey && !hasPairedHub {
            cards.append(SetupCard(id: "claude", title: "Or add a Claude key",
                                   detail: "Optional. Used only when your computer cannot answer.", action: .openSettings))
        }
        return cards
    }

    /// One line under the header: who answers first.
    public var routeSummary: String {
        if availableBrains.isEmpty { return "No AI connected yet" }
        return availableBrains.map { Format.routeLabel($0) }.joined(separator: ", then ")
    }

    @discardableResult
    public func send(spoken: Bool? = nil) -> Task<Void, Never>? {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isSending else { return nil }
        let isSpoken = spoken ?? spokenMode
        draft = ""
        notice = nil
        append(DisplayMessage(role: .user, text: text))
        let history = messages.suffix(Self.historyTurns).filter { !$0.isError && !$0.text.isEmpty }
            .map { ChatMessage(role: $0.role, content: $0.text) }
        let reply = DisplayMessage(role: .assistant, text: "")
        append(reply)
        isSending = true
        face = .thinking
        let runner = self.runner
        let t = Task { [weak self] in
            do {
                let stream = await runner.run(history: history, spoken: isSpoken)
                for try await event in stream {
                    guard let self else { return }
                    self.handle(event, replyID: reply.id, spoken: isSpoken)
                }
            } catch {
                self?.fail(error, replyID: reply.id)
            }
            self?.finish(replyID: reply.id)
        }
        task = t
        return t
    }

    public func stop() { task?.cancel() }

    public func clear() {
        task?.cancel()
        messages = []
        notice = nil
        toolChip = nil
        face = .idle
    }

    private func append(_ m: DisplayMessage) {
        var list = messages
        list.append(m)
        if list.count > Self.maxDisplayed { list.removeFirst(list.count - Self.maxDisplayed) }
        messages = list
    }

    private func update(_ id: UUID, _ change: (inout DisplayMessage) -> Void) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        var list = messages
        change(&list[i])
        messages = list
    }

    private func handle(_ event: AgentLoop.Event, replyID: UUID, spoken: Bool) {
        switch event {
        case .route(let target, _):
            activeRoute = target
            update(replyID) { $0.route = target }
        case .token(let s):
            face = .speaking
            update(replyID) { $0.text += s }
        case .failover:
            update(replyID) { $0.text = "" }
            notice = "That brain failed, so I switched to another one."
        case .toolStarted(let name):
            update(replyID) { $0.text = "" }
            toolChip = "Running \(name)..."
        case .toolFinished:
            toolChip = nil
            face = .thinking
        case .finished(let text):
            update(replyID) { $0.text = spoken ? SpokenStyle.forSpeech(text) : text }
        }
    }

    private func fail(_ error: Error, replyID: UUID) {
        if error is CancellationError { return }
        let msg = Format.friendly(error)
        update(replyID) { $0.text = msg; $0.isError = true }
    }

    private func finish(replyID: UUID) {
        // A cancelled turn leaves an empty bubble; drop it.
        if let m = messages.first(where: { $0.id == replyID }), m.text.isEmpty, !m.isError {
            var list = messages
            list.removeAll { $0.id == replyID }
            messages = list
        }
        isSending = false
        toolChip = nil
        face = .idle
        task = nil
    }
}
