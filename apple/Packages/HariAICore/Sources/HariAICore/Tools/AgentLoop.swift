// Built by Hari - MIT License
import Foundation

/// A chat turn with tool use: ask the router, run a requested tool, feed the result back, repeat (max 5 rounds).
/// Works with every brain because tool calls travel as text (`<tool_call>{...}</tool_call>`).
public final class AgentLoop: @unchecked Sendable {
    public enum Event: Sendable, Equatable {
        case route(RouteTarget, brainID: String)
        case token(String)               // streamed text of the current round
        case failover(from: RouteTarget, to: RouteTarget)   // clear the partial text
        case toolStarted(String)         // "Setting timer..." chips
        case toolFinished(String, ToolResult)
        case finished(String)            // the final visible reply
    }

    private let router: BrainRouter
    private let tools: ToolRunner?
    public let maxRounds: Int

    public init(router: BrainRouter, tools: ToolRunner?, maxRounds: Int = 5) {
        self.router = router; self.tools = tools; self.maxRounds = maxRounds
    }

    public func run(system: String?, history: [ChatMessage], tier: ModelTier = .fast) -> AsyncThrowingStream<Event, Error> {
        let me = self
        return AsyncThrowingStream { continuation in
            let task = Task {
                do { try await me.loop(system: system, history: history, tier: tier, out: continuation) }
                catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func loop(system: String?, history: [ChatMessage], tier: ModelTier,
                      out: AsyncThrowingStream<Event, Error>.Continuation) async throws {
        var messages = history
        var sys = system ?? ""
        if let tools { sys += (sys.isEmpty ? "" : "\n\n") + tools.promptSection() }
        var lastKind: BrainKind = .local
        // One failover per USER MESSAGE, not per round: after a brain failed, later rounds skip it and may not fail over again.
        var failed: Set<RouteTarget> = []
        for _ in 0..<maxRounds {
            var text = ""
            let stream = router.respond(BrainRequest(system: sys.isEmpty ? nil : sys, messages: messages, tier: tier),
                                        excluding: failed, allowFailover: failed.isEmpty)
            for try await ev in stream {
                switch ev {
                case .route(let t, let id):
                    lastKind = (t == .cloud) ? .cloud : (t == .home ? .home : .local)
                    out.yield(.route(t, brainID: id))
                case .token(let s): text += s; out.yield(.token(s))
                case .failover(let a, let b): text = ""; failed.insert(a); out.yield(.failover(from: a, to: b))
                case .done: break
                }
            }
            guard let tools, let call = ToolCallParser.parse(text) else {
                out.yield(.finished(ToolCallParser.visibleText(text)))
                out.finish()
                return
            }
            out.yield(.toolStarted(call.name))
            let result = await tools.execute(name: call.name, input: call.input, brain: lastKind)
            out.yield(.toolFinished(call.name, result))
            messages.append(.assistant(text))
            messages.append(.user("Tool result for \(call.name): \(result.text)"))
        }
        out.yield(.finished("I stopped after \(maxRounds) steps. Ask me again if something is missing."))
        out.finish()
    }
}
