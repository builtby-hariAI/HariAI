// Built by Hari - MIT License
#if os(macOS)
import XCTest
@testable import HariAICore

/// Opt-in live check of the owner's logged-in Claude Code CLI. Skipped unless HARIAI_LIVE_CLI=1,
/// so normal test runs never call out. Run: HARIAI_LIVE_CLI=1 swift test --filter LiveClaudeCLITests
final class LiveClaudeCLITests: XCTestCase {
    private func liveBrain() throws -> ClaudeCLIBrain {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["HARIAI_LIVE_CLI"] == "1", "set HARIAI_LIVE_CLI=1 to run")
        let brain = ClaudeCLIBrain()
        try XCTSkipIf(brain.executable == nil, "claude CLI not installed")
        return brain
    }

    private struct TimedOut: Error {}

    /// Collects the reply, failing after `seconds`. Cancelling the stream terminates the claude process.
    private func reply(_ brain: ClaudeCLIBrain, _ request: BrainRequest, seconds: Double = 90) async throws -> String {
        try await withThrowingTaskGroup(of: String?.self) { group in
            group.addTask {
                var text = ""
                for try await chunk in brain.stream(request) { text += chunk }
                return text
            }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                return nil
            }
            defer { group.cancelAll() }
            guard let first = try await group.next(), let text = first else { throw TimedOut() }
            return text
        }
    }

    func testSingleTurnReply() async throws {
        let text = try await reply(try liveBrain(), BrainRequest(messages: [.user("Reply with only the word: pong")]))
        XCTAssertTrue(text.lowercased().contains("pong"), text)
    }

    func testMultiTurnKeepsContext() async throws {
        let req = BrainRequest(system: "Answer in one word.", messages: [
            .user("My favourite colour is teal. Remember it."), .assistant("Noted."),
            .user("What is my favourite colour?")])
        let text = try await reply(try liveBrain(), req)
        XCTAssertTrue(text.lowercased().contains("teal"), text)
    }
}
#endif
