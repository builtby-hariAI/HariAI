// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class SSETests: XCTestCase {
    func testParserBuildsEventsOnBlankLines() {
        var p = SSEParser()
        XCTAssertNil(p.feed(line: "event: content_block_delta"))
        XCTAssertNil(p.feed(line: #"data: {"a":1}"#))
        let e = p.feed(line: "")
        XCTAssertEqual(e?.event, "content_block_delta")
        XCTAssertEqual(e?.data, #"{"a":1}"#)
        XCTAssertNil(p.feed(line: ": keep-alive"))
        XCTAssertNil(p.flush())
    }

    func testDecoderSkipsThinkingAndStopsAtMessageStop() throws {
        var d = MessagesEventDecoder()
        let think = SSEEvent(event: nil, data: #"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}"#)
        let text = SSEEvent(event: nil, data: #"{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}"#)
        XCTAssertEqual(try d.decode(think), [])
        XCTAssertEqual(try d.decode(text), ["Hi"])
        XCTAssertFalse(d.finished)
        _ = try d.decode(SSEEvent(event: nil, data: #"{"type":"message_stop"}"#))
        XCTAssertTrue(d.finished)
    }

    func testDecoderThrowsOnErrorEvent() {
        var d = MessagesEventDecoder()
        let e = SSEEvent(event: "error", data: #"{"type":"error","error":{"message":"overloaded"}}"#)
        XCTAssertThrowsError(try d.decode(e)) { XCTAssertEqual($0 as? BrainError, .provider("overloaded")) }
    }

    func testNativeDecoder() throws {
        var d = OllamaNativeDecoder()
        XCTAssertEqual(try d.decode(line: #"{"message":{"role":"assistant","content":"Yo"},"done":false}"#), ["Yo"])
        XCTAssertEqual(try d.decode(line: #"{"message":{"content":""},"done":true}"#), [])
        XCTAssertTrue(d.finished)
        XCTAssertThrowsError(try d.decode(line: #"{"error":"model not found"}"#))
    }
}

final class MessagesClientTests: XCTestCase {
    func testNormalizeMovesSystemAndMergesSameRoles() {
        let n = MessagesClient.normalize(system: "S", messages: [
            ChatMessage(role: .system, content: "T"), .user("a"), .user("b"), .assistant("c"),
        ])
        XCTAssertEqual(n.system, "S\n\nT")
        XCTAssertEqual(n.turns, [.user("a\n\nb"), .assistant("c")])
    }

    func testRequestShapeHasNoToolChoiceOrCacheFields() throws {
        let client = MessagesClient(baseURL: URL(string: "https://example.test")!, thinkingOff: true) { "k" }
        let req = try client.buildRequest(model: "m", request: BrainRequest(system: "S", messages: [.user("hi")]))
        XCTAssertEqual(req.url?.path, "/v1/messages")
        XCTAssertEqual(req.value(forHTTPHeaderField: "x-api-key"), "k")
        XCTAssertEqual(req.value(forHTTPHeaderField: "anthropic-version"), "2023-06-01")
        let body = try JSONValue.parse(try XCTUnwrap(req.httpBody))
        XCTAssertEqual(body["model"]?.string, "m")
        XCTAssertEqual(body["stream"]?.bool, true)
        XCTAssertEqual(body["thinking"]?["type"]?.string, "disabled")
        XCTAssertNil(body["tool_choice"])
        XCTAssertNil(body["cache_control"])
    }

    func testStreamsTextAndSkipsThinking() async throws {
        let t = FakeTransport { _ in sseReply(["Hel", "lo"], thinking: ["pondering"]) }
        let client = MessagesClient(baseURL: URL(string: "http://x.test")!, transport: t) { nil }
        let out = try await collect(client.stream(model: "m", request: BrainRequest(messages: [.user("hi")])))
        XCTAssertEqual(out.joined(), "Hello")
    }

    func testHTTPErrorSurfaces() async {
        let t = FakeTransport { _ in lines(429, [#"{"error":"slow down"}"#]) }
        let client = MessagesClient(baseURL: URL(string: "http://x.test")!, transport: t) { nil }
        do {
            _ = try await collect(client.stream(model: "m", request: BrainRequest(messages: [.user("hi")])))
            XCTFail("expected error")
        } catch let e as BrainError {
            if case .http(let status, _) = e { XCTAssertEqual(status, 429) } else { XCTFail("wrong error \(e)") }
        } catch { XCTFail("wrong error \(error)") }
    }
}

final class OllamaBrainTests: XCTestCase {
    func testUsesMessagesEndpointFirst() async throws {
        let t = FakeTransport { _ in sseReply(["fine"]) }
        let brain = OllamaBrain(transport: t)
        let out = try await brain.complete(BrainRequest(messages: [.user("hi")]))
        XCTAssertEqual(out, "fine")
        XCTAssertEqual(t.paths, ["/v1/messages"])
    }

    func testFallsBackToNativeChatWhenMessagesEndpointIsMissing() async throws {
        let t = FakeTransport { req in
            if req.url?.path == "/v1/messages" { return lines(404, ["not found"]) }
            return lines(200, [#"{"message":{"content":"na"},"done":false}"#, #"{"message":{"content":"tive"},"done":false}"#, #"{"done":true}"#])
        }
        let brain = OllamaBrain(transport: t)
        let out = try await brain.complete(BrainRequest(system: "S", messages: [.user("hi")]))
        XCTAssertEqual(out, "native")
        XCTAssertEqual(t.paths, ["/v1/messages", "/api/chat"])
        let body = try JSONValue.parse(try XCTUnwrap(t.requests[1].httpBody))
        XCTAssertEqual(body["think"]?.bool, false)
        XCTAssertEqual(body["messages"]?.array?.first?["role"]?.string, "system")
    }

    func testFallsBackWhenOnlyThinkingArrives() async throws {
        let t = FakeTransport { req in
            if req.url?.path == "/v1/messages" { return sseReply([], thinking: ["only thoughts"]) }
            return lines(200, [#"{"message":{"content":"answer"},"done":true}"#])
        }
        let out = try await OllamaBrain(transport: t).complete(BrainRequest(messages: [.user("hi")]))
        XCTAssertEqual(out, "answer")
    }

    func testServerErrorDoesNotFallBack() async {
        let t = FakeTransport { _ in lines(500, ["boom"]) }
        do { _ = try await OllamaBrain(transport: t).complete(BrainRequest(messages: [.user("hi")])); XCTFail("expected error") }
        catch { XCTAssertEqual(t.paths, ["/v1/messages"]) }
    }

    func testProbeUsesTags() async {
        let up = FakeTransport { _ in lines(200, ["{}"]) }
        let ok = await OllamaBrain(transport: up).probe()
        XCTAssertTrue(ok)
        XCTAssertEqual(up.paths, ["/api/tags"])
        let down = FakeTransport { _ in throw URLError(.cannotConnectToHost) }
        let bad = await OllamaBrain(transport: down).probe()
        XCTAssertFalse(bad)
    }
}

final class ClaudeAPIBrainTests: XCTestCase {
    func testNoKeyMeansNotConfigured() async {
        let brain = ClaudeAPIBrain(secrets: InMemorySecretStore(), transport: FakeTransport { _ in sseReply(["x"]) })
        XCTAssertFalse(brain.hasKey)
        do { _ = try await brain.complete(BrainRequest(messages: [.user("hi")])); XCTFail("expected error") }
        catch { XCTAssertEqual(error as? BrainError, .notConfigured("No Claude API key")) }
        let up = await brain.probe()
        XCTAssertFalse(up)
    }

    func testSendsKeyAndPicksModelByTier() async throws {
        let secrets = InMemorySecretStore()
        try secrets.set(ClaudeAPIBrain.keyAccount, value: "not-a-real-key-2")
        let t = FakeTransport { _ in sseReply(["ok"]) }
        let brain = ClaudeAPIBrain(secrets: secrets, transport: t)
        _ = try await brain.complete(BrainRequest(messages: [.user("hi")], tier: .fast))
        _ = try await brain.complete(BrainRequest(messages: [.user("hi")], tier: .smart))
        XCTAssertEqual(t.requests[0].value(forHTTPHeaderField: "x-api-key"), "not-a-real-key-2")
        let m0 = try JSONValue.parse(try XCTUnwrap(t.requests[0].httpBody))["model"]?.string
        let m1 = try JSONValue.parse(try XCTUnwrap(t.requests[1].httpBody))["model"]?.string
        XCTAssertEqual(m0, "claude-haiku-5-5")
        XCTAssertEqual(m1, "claude-sonnet-5-5")
    }

    func testBadKeyProbeIsDown() async throws {
        let secrets = InMemorySecretStore()
        try secrets.set(ClaudeAPIBrain.keyAccount, value: "bad")
        let brain = ClaudeAPIBrain(secrets: secrets, transport: FakeTransport { _ in lines(401, ["{}"]) })
        let up = await brain.probe()
        XCTAssertFalse(up)
    }
}

final class ClaudeCLITests: XCTestCase {
    func testStreamJSONPartialsAndResult() throws {
        var p = ClaudeStreamJSONParser()
        XCTAssertEqual(try p.parse(line: #"{"type":"system","subtype":"init"}"#), [])
        XCTAssertEqual(try p.parse(line: #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi "}}}"#), ["Hi "])
        XCTAssertEqual(try p.parse(line: #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"there"}}}"#), ["there"])
        XCTAssertEqual(try p.parse(line: #"{"type":"result","result":"Hi there","is_error":false}"#), [])
    }

    func testResultUsedWhenNoPartials() throws {
        var p = ClaudeStreamJSONParser()
        XCTAssertEqual(try p.parse(line: #"{"type":"assistant","message":{"content":[{"type":"text","text":"Whole"}]}}"#), [])
        XCTAssertEqual(try p.parse(line: #"{"type":"result","result":"Whole","is_error":false}"#), ["Whole"])
    }

    func testErrorResultThrows() {
        var p = ClaudeStreamJSONParser()
        XCTAssertThrowsError(try p.parse(line: #"{"type":"result","result":"Not logged in","is_error":true}"#))
    }

    struct FakeRunner: CLIProcessRunner, @unchecked Sendable {
        let lines: [String]
        let capture: Capture
        final class Capture: @unchecked Sendable {
            var args: [String] = []; var stdin = ""; var env: [String: String] = [:]
            var options: CLIRunOptions?; var systemFileText: String?; var systemFileMode: Int?
        }
        func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String], options: CLIRunOptions) -> AsyncThrowingStream<String, Error> {
            capture.args = arguments; capture.stdin = String(decoding: stdin, as: UTF8.self); capture.env = environment; capture.options = options
            // The system prompt file must exist while the process runs.
            if let i = arguments.firstIndex(of: "--append-system-prompt-file"), i + 1 < arguments.count {
                capture.systemFileText = try? String(contentsOfFile: arguments[i + 1], encoding: .utf8)
                capture.systemFileMode = (try? FileManager.default.attributesOfItem(atPath: arguments[i + 1]))?[.posixPermissions] as? Int
            }
            let ls = lines
            return AsyncThrowingStream { c in for l in ls { c.yield(l) }; c.finish() }
        }
    }

    func testCLIBrainNeverPassesAnAPIKeyAndSendsPromptOnStdin() async throws {
        let cap = FakeRunner.Capture()
        let runner = FakeRunner(lines: [#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}}"#], capture: cap)
        let work = tempDir("cli-cwd"), scratch = tempDir("cli-tmp")
        let brain = ClaudeCLIBrain(executable: URL(fileURLWithPath: "/usr/bin/true"), runner: runner,
                                   environment: ["PATH": "/usr/bin", "ANTHROPIC_API_KEY": "not-a-real-key"], workDir: work, scratchDir: scratch)
        let out = try await brain.complete(BrainRequest(system: "Be brief.", messages: [.user("hello there")]))
        XCTAssertEqual(out, "ok")
        XCTAssertNil(cap.env["ANTHROPIC_API_KEY"])
        XCTAssertEqual(cap.stdin, "hello there")
        XCTAssertTrue(cap.args.contains("-p"))
        XCTAssertFalse(cap.args.contains("hello there"))
        // The system prompt (memory facts, persona notes) is in a private file, never in argv, so `ps` cannot show it.
        XCTAssertFalse(cap.args.contains("Be brief."))
        XCTAssertFalse(cap.args.contains("--append-system-prompt"))
        XCTAssertEqual(cap.systemFileText, "Be brief.")
        #if !os(Windows)
        XCTAssertEqual(cap.systemFileMode, 0o600)
        #endif
        // No tools at all, a dedicated working folder, and time limits.
        let t = try XCTUnwrap(cap.args.firstIndex(of: "--tools"))
        XCTAssertEqual(cap.args[t + 1], "")
        XCTAssertEqual(cap.options?.workingDirectory, work)
        XCTAssertEqual(cap.options?.idleTimeout, 60)
        XCTAssertEqual(cap.options?.totalTimeout, 300)
        // The temp file is gone afterwards.
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: scratch.path))?.count, 0)
    }

    func testCLIBrainWithoutASystemPromptWritesNoFile() async throws {
        let cap = FakeRunner.Capture()
        let runner = FakeRunner(lines: [#"{"type":"result","result":"fine"}"#], capture: cap)
        let brain = ClaudeCLIBrain(executable: URL(fileURLWithPath: "/usr/bin/true"), runner: runner, environment: ["PATH": "/usr/bin"],
                                   workDir: tempDir("cli-cwd"), scratchDir: tempDir("cli-tmp"))
        _ = try await brain.complete(BrainRequest(messages: [.user("x")]))
        XCTAssertFalse(cap.args.contains("--append-system-prompt-file"))
    }

    #if !os(Windows)   // the child PATH is a POSIX concept (":" separators); Windows temp paths contain "C:"
    func testCLIChildPathHasNodeNextToClaudeAndTheUsualPlaces() throws {
        let home = tempDir("home").path
        let nvm = "\(home)/.nvm/versions/node"
        for v in ["v18.19.0", "v20.11.1", "v9.0.0"] { try FileManager.default.createDirectory(atPath: "\(nvm)/\(v)/bin", withIntermediateDirectories: true) }
        let exe = URL(fileURLWithPath: "\(nvm)/v20.11.1/bin/claude")
        let path = ClaudeCLIBrain.childPath(environment: ["PATH": "/usr/bin:/custom/bin"], executable: exe, home: home)
        let parts = path.split(separator: ":").map(String.init)
        XCTAssertEqual(parts.first, "\(nvm)/v20.11.1/bin", "claude's own folder first: nvm keeps node next to it")
        XCTAssertTrue(parts.contains("/custom/bin"))
        XCTAssertTrue(parts.contains("/opt/homebrew/bin") && parts.contains("/usr/local/bin"))
        XCTAssertEqual(parts.count, Set(parts).count, "no duplicates")
        let newest = parts.filter { $0.contains(".nvm/versions/node/") }
        XCTAssertEqual(newest.first, "\(nvm)/v20.11.1/bin")
        XCTAssertLessThan(try XCTUnwrap(parts.firstIndex(of: "\(nvm)/v18.19.0/bin")), try XCTUnwrap(parts.firstIndex(of: "\(nvm)/v9.0.0/bin")), "numeric version order")
    }

    #endif

    func testMissingCLIIsNotConfigured() async {
        let brain = ClaudeCLIBrain(executable: nil, runner: FakeRunner(lines: [], capture: .init()), environment: ["PATH": "/nonexistent"],
                                   workDir: tempDir("cli-cwd"), scratchDir: tempDir("cli-tmp"))
        if brain.executable == nil {
            do { _ = try await brain.complete(BrainRequest(messages: [.user("x")])); XCTFail("expected error") }
            catch { if case BrainError.notConfigured = error {} else { XCTFail("wrong error \(error)") } }
        }
    }
}

final class TierTests: XCTestCase {
    func testClassifier() {
        XCTAssertEqual(TierClassifier.tier(for: "what time is it"), .fast)
        XCTAssertEqual(TierClassifier.tier(for: "Please think hard about this"), .smart)
        XCTAssertEqual(TierClassifier.tier(for: String(repeating: "a", count: 500)), .smart)
    }
}
