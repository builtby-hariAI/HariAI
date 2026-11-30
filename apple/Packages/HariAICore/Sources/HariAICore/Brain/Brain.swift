// Built by Hari - MIT License
import Foundation

public struct ChatMessage: Codable, Equatable, Sendable {
    public enum Role: String, Codable, Sendable { case system, user, assistant }
    public var role: Role
    public var content: String
    public init(role: Role, content: String) { self.role = role; self.content = content }
    public static func user(_ s: String) -> ChatMessage { .init(role: .user, content: s) }
    public static func assistant(_ s: String) -> ChatMessage { .init(role: .assistant, content: s) }
}

/// Fast model for chat, smart model for planning, code and long asks.
public enum ModelTier: String, Sendable { case fast, smart }

public struct BrainRequest: Sendable {
    public var system: String?
    public var messages: [ChatMessage]
    public var maxTokens: Int
    public var tier: ModelTier

    public init(system: String? = nil, messages: [ChatMessage], maxTokens: Int = 1024, tier: ModelTier = .fast) {
        self.system = system; self.messages = messages; self.maxTokens = maxTokens; self.tier = tier
    }
}

/// What kind of brain answered. `home` logs as local in actions.log (it is a model on your own device).
public enum BrainKind: String, Sendable { case cloud, local, home

    public var logName: String { self == .cloud ? "cloud" : "local" }
}

public enum BrainError: Error, Equatable, Sendable {
    case notConfigured(String)
    case unavailable(String)
    case http(Int, String)
    case refused(String)         // home brain refused: game_mode, app_closed, no_model, busy, bad_request
    case provider(String)        // error event from the model server
    case badResponse(String)
    case emptyReply
    case process(Int32, String)  // claude CLI exited with an error
    case timeout
}

public protocol Brain: Sendable {
    /// Stable id for logs and badges: "ollama", "claude-cli", "claude-api", "home".
    var id: String { get }
    var kind: BrainKind { get }
    /// Stream the reply as text chunks. Thinking text is never included.
    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error>
    /// A cheap reachability check (2 s timeout) used by the router.
    func probe() async -> Bool
}

extension Brain {
    /// Collect a whole reply (used by tests and the agent loop).
    public func complete(_ request: BrainRequest) async throws -> String {
        var out = ""
        for try await chunk in stream(request) { out += chunk }
        return out
    }
}

/// Helper to build a stream from an async body.
func makeStream(_ body: @escaping @Sendable (AsyncThrowingStream<String, Error>.Continuation) async throws -> Void)
    -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
        let task = Task {
            do { try await body(continuation); continuation.finish() }
            catch { continuation.finish(throwing: error) }
        }
        continuation.onTermination = { _ in task.cancel() }
    }
}

/// Picks Sonnet-class models for long or multi-step asks. Local rules only; nothing is logged.
public enum TierClassifier {
    private static let keywords = ["think hard", "step by step", "plan ", "write code", "debug", "refactor", "analyze", "analyse", "essay"]

    public static func tier(for text: String) -> ModelTier {
        let lower = text.lowercased()
        if text.count > 400 { return .smart }
        return keywords.contains(where: { lower.contains($0) }) ? .smart : .fast
    }
}
