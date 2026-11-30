// Built by Hari - MIT License
import Foundation

/// Runs an external program and streams its stdout lines. Faked in tests.
public protocol CLIProcessRunner: Sendable {
    func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String]) -> AsyncThrowingStream<String, Error>
}

/// Turns `claude -p --output-format stream-json` lines into reply text.
/// Partial `stream_event` deltas are used when present; otherwise the final assistant or result text.
public struct ClaudeStreamJSONParser: Sendable {
    private var sawPartial = false
    private var finalText: String?

    public init() {}

    public mutating func parse(line: String) throws -> [String] {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let obj = try? JSONValue.parse(Data(trimmed.utf8)), let type = obj["type"]?.string else { return [] }
        switch type {
        case "stream_event":
            if let delta = obj["event"]?["delta"], delta["type"]?.string == "text_delta", let t = delta["text"]?.string, !t.isEmpty {
                sawPartial = true
                return [t]
            }
            return []
        case "assistant":
            let blocks = obj["message"]?["content"]?.array ?? []
            let text = blocks.compactMap { $0["type"]?.string == "text" ? $0["text"]?.string : nil }.joined()
            if !text.isEmpty { finalText = text }
            return []
        case "result":
            if obj["is_error"]?.bool == true {
                throw BrainError.provider(obj["result"]?.string ?? "claude reported an error")
            }
            if !sawPartial, let r = obj["result"]?.string ?? finalText, !r.isEmpty { return [r] }
            return []
        default:
            return []
        }
    }
}

#if os(macOS)
/// The owner's own Claude: the logged-in Claude Code CLI on their subscription. Never an API key.
/// macOS only, because iOS cannot start processes. Other users use ClaudeAPIBrain or their own logged-in CLI.
public struct ClaudeCLIBrain: Brain {
    public let id = "claude-cli"
    public let kind: BrainKind = .cloud
    public var executable: URL?
    public var extraArguments: [String]
    public var modelOverride: String?
    private let runner: CLIProcessRunner
    private let environment: [String: String]

    /// `executable` nil means search the usual places for `claude`.
    public init(executable: URL? = nil, extraArguments: [String] = ["--max-turns", "1"], modelOverride: String? = nil,
                runner: CLIProcessRunner = FoundationProcessRunner(),
                environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.executable = executable ?? Self.locate(environment: environment)
        self.extraArguments = extraArguments
        self.modelOverride = modelOverride
        self.runner = runner
        // The subscription must be used, so an API key in the environment is removed for the child.
        var env = environment
        env.removeValue(forKey: "ANTHROPIC_API_KEY")
        env.removeValue(forKey: "ANTHROPIC_AUTH_TOKEN")
        self.environment = env
    }

    public static func locate(environment: [String: String], fileManager: FileManager = .default) -> URL? {
        var dirs = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        let home = fileManager.homeDirectoryForCurrentUser.path
        dirs += ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin"]
        for d in dirs {
            let path = (d as NSString).appendingPathComponent("claude")
            if fileManager.isExecutableFile(atPath: path) { return URL(fileURLWithPath: path) }
        }
        return nil
    }

    /// The conversation as plain text on stdin (nothing on the command line, so it never shows in `ps`).
    static func prompt(for request: BrainRequest) -> String {
        let turns = request.messages.filter { $0.role != .system }
        if turns.count == 1, let only = turns.first { return only.content }
        return turns.map { ($0.role == .user ? "User: " : "Assistant: ") + $0.content }.joined(separator: "\n\n") + "\n\nAssistant:"
    }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        guard let exe = executable else {
            return AsyncThrowingStream { $0.finish(throwing: BrainError.notConfigured("Claude Code CLI not found. Install it and run `claude` once to log in.")) }
        }
        var args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"] + extraArguments
        if let m = modelOverride { args += ["--model", m] }
        var system = request.system ?? ""
        for m in request.messages where m.role == .system { system += (system.isEmpty ? "" : "\n\n") + m.content }
        if !system.isEmpty { args += ["--append-system-prompt", system] }
        let lines = runner.run(executable: exe, arguments: args, stdin: Data(Self.prompt(for: request).utf8), environment: environment)
        return makeStream { continuation in
            var parser = ClaudeStreamJSONParser()
            var produced = false
            for try await line in lines {
                for chunk in try parser.parse(line: line) { produced = true; continuation.yield(chunk) }
            }
            if !produced { throw BrainError.emptyReply }
        }
    }

    /// The CLI is "up" when the binary exists. A logged-out CLI shows up as a failed request and the router fails over.
    public func probe() async -> Bool { executable != nil }
}

/// Foundation Process wrapper that streams stdout line by line.
public final class FoundationProcessRunner: CLIProcessRunner, @unchecked Sendable {
    public init() {}

    private final class LineBuffer: @unchecked Sendable {
        private let lock = NSLock()
        private var data = Data()
        func append(_ d: Data) -> [String] {
            lock.lock(); defer { lock.unlock() }
            data.append(d)
            var out: [String] = []
            while let i = data.firstIndex(of: 10) {
                out.append(String(decoding: data[data.startIndex..<i], as: UTF8.self))
                data = Data(data[(i + 1)...])
            }
            return out
        }
        func rest() -> String? {
            lock.lock(); defer { lock.unlock() }
            defer { data = Data() }
            return data.isEmpty ? nil : String(decoding: data, as: UTF8.self)
        }
    }

    public func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String]) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let process = Process()
            process.executableURL = executable
            process.arguments = arguments
            process.environment = environment
            let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
            process.standardInput = inPipe
            process.standardOutput = outPipe
            process.standardError = errPipe
            let buffer = LineBuffer()
            outPipe.fileHandleForReading.readabilityHandler = { handle in
                let d = handle.availableData
                if d.isEmpty { return }
                for line in buffer.append(d) { continuation.yield(line) }
            }
            process.terminationHandler = { proc in
                outPipe.fileHandleForReading.readabilityHandler = nil
                let tail = outPipe.fileHandleForReading.readDataToEndOfFile()
                for line in buffer.append(tail) { continuation.yield(line) }
                if let last = buffer.rest() { continuation.yield(last) }
                if proc.terminationStatus != 0 {
                    let err = String(decoding: errPipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                    continuation.finish(throwing: BrainError.process(proc.terminationStatus, String(err.prefix(300))))
                } else {
                    continuation.finish()
                }
            }
            do { try process.run() } catch { continuation.finish(throwing: error); return }
            try? inPipe.fileHandleForWriting.write(contentsOf: stdin)
            try? inPipe.fileHandleForWriting.close()
            continuation.onTermination = { _ in if process.isRunning { process.terminate() } }
        }
    }
}
#endif
