// Built by Hari - MIT License
import Foundation

/// Asks a paired hub device to answer (its model, streamed back over the encrypted channel).
public protocol HomeBrainClient: Sendable {
    func ask(messages: [ChatMessage]) -> AsyncThrowingStream<String, Error>
    /// True when a paired hub can be reached right now.
    func isReachable() async -> Bool
}

/// "Home brain": the phone (or a device without a model) uses the paired hub's model over Tailscale.
/// The hub refuses while it is busy, closed or in Game Mode; that arrives as BrainError.refused(reason).
public struct HomeBrain: Brain {
    public let id = "home"
    public let kind: BrainKind = .home
    private let client: HomeBrainClient

    public init(client: HomeBrainClient) { self.client = client }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        var messages = request.messages
        if let s = request.system, !s.isEmpty { messages.insert(.init(role: .system, content: s), at: 0) }
        return client.ask(messages: messages)
    }

    public func probe() async -> Bool { await client.isReachable() }
}
