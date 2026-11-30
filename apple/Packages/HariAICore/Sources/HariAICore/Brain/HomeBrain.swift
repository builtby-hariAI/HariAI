// Built by Hari - MIT License
import Foundation

/// Asks a paired hub device to answer (its model, streamed back over the encrypted channel).
public protocol HomeBrainClient: Sendable {
    /// `system` travels as its own field (spec: home-brain.md), never as a message. `messages` are user and assistant turns only.
    func ask(system: String?, messages: [ChatMessage], maxTokens: Int) -> AsyncThrowingStream<String, Error>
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
        // Any system-role message joins the system field; the wire carries only user and assistant turns.
        var system = request.system ?? ""
        for m in request.messages where m.role == .system { system += (system.isEmpty ? "" : "\n\n") + m.content }
        let turns = request.messages.filter { $0.role != .system }
        return client.ask(system: system.isEmpty ? nil : system, messages: turns, maxTokens: request.maxTokens)
    }

    public func probe() async -> Bool { await client.isReachable() }
}
