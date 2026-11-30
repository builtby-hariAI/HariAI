// Built by Hari - MIT License
import Foundation

/// How a child process may run: where, and for how long.
public struct CLIRunOptions: Sendable, Equatable {
    /// An EMPTY folder owned by the app. A GUI app's own cwd is `/`, and the CLI reads project settings and hooks from its cwd.
    public var workingDirectory: URL?
    /// Terminate when the child writes nothing for this long.
    public var idleTimeout: TimeInterval
    /// Terminate after this long no matter what.
    public var totalTimeout: TimeInterval

    public init(workingDirectory: URL? = nil, idleTimeout: TimeInterval = 60, totalTimeout: TimeInterval = 300) {
        self.workingDirectory = workingDirectory; self.idleTimeout = idleTimeout; self.totalTimeout = totalTimeout
    }
}

/// Runs an external program and streams its stdout lines. Faked in tests.
public protocol CLIProcessRunner: Sendable {
    func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String], options: CLIRunOptions) -> AsyncThrowingStream<String, Error>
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

/// The owner's own Claude: the logged-in Claude Code CLI on their subscription. Never an API key.
/// The brain itself is portable Swift (so its argument and path logic is tested everywhere); only the process runner is macOS.
/// iOS cannot start processes, so the app builds this brain on macOS only.
public struct ClaudeCLIBrain: Brain {
    public let id = "claude-cli"
    public let kind: BrainKind = .cloud
    public var executable: URL?
    public var extraArguments: [String]
    public var modelOverride: String?
    private let runner: CLIProcessRunner
    private let environment: [String: String]
    private let workDir: URL
    private let scratchDir: URL
    private let options: CLIRunOptions

    /// `executable` nil means search the usual places for `claude`.
    /// `workDir` is the dedicated empty folder used as the child's cwd; `scratchDir` holds the short-lived 0600 system-prompt file.
    public init(executable: URL? = nil, extraArguments: [String] = ["--max-turns", "1"], modelOverride: String? = nil,
                runner: CLIProcessRunner? = nil,
                environment: [String: String] = ProcessInfo.processInfo.environment,
                workDir: URL? = nil, scratchDir: URL? = nil,
                idleTimeout: TimeInterval = 60, totalTimeout: TimeInterval = 300) {
        let exe = executable ?? Self.locate(environment: environment)
        self.executable = exe
        self.extraArguments = extraArguments
        self.modelOverride = modelOverride
        self.runner = runner ?? Self.defaultRunner()
        let wd = workDir ?? AppPaths.standard().root.appendingPathComponent("claude-cli-cwd", isDirectory: true)
        self.workDir = wd
        self.scratchDir = scratchDir ?? AppPaths.standard().root.appendingPathComponent("claude-cli-tmp", isDirectory: true)
        self.options = CLIRunOptions(workingDirectory: wd, idleTimeout: idleTimeout, totalTimeout: totalTimeout)
        // The subscription must be used, so an API key in the environment is removed for the child. The GUI app's PATH is minimal,
        // so the child gets the places where node and claude usually live (an npm or nvm `claude` starts with `#!/usr/bin/env node`).
        var env = environment
        env.removeValue(forKey: "ANTHROPIC_API_KEY")
        env.removeValue(forKey: "ANTHROPIC_AUTH_TOKEN")
        env["PATH"] = Self.childPath(environment: environment, executable: exe)
        self.environment = env
    }

    private static func defaultRunner() -> CLIProcessRunner {
        #if os(macOS)
        return FoundationProcessRunner()
        #else
        return UnavailableProcessRunner()
        #endif
    }

    // MARK: finding claude and node

    /// Folders that hold an npm / nvm / volta / bun / asdf `node` or `claude`, newest nvm version first.
    static func toolDirs(home: String, fileManager: FileManager = .default) -> [String] {
        var dirs = ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin",
                    "\(home)/.volta/bin", "\(home)/.bun/bin", "\(home)/.asdf/shims", "\(home)/.npm-global/bin"]
        let nvm = "\(home)/.nvm/versions/node"
        if let versions = try? fileManager.contentsOfDirectory(atPath: nvm) {
            let newest = versions.sorted { $0.compare($1, options: .numeric) == .orderedDescending }
            dirs += newest.map { "\(nvm)/\($0)/bin" }
        }
        return dirs
    }

    /// PATH for the child: the folder of `claude` itself first (nvm puts `node` next to it), the app's PATH, then the usual places.
    static func childPath(environment: [String: String], executable: URL?, home: String = NSHomeDirectory(),
                          fileManager: FileManager = .default) -> String {
        var out: [String] = []
        func add(_ d: String) { if !d.isEmpty, !out.contains(d) { out.append(d) } }
        if let exe = executable { add(exe.deletingLastPathComponent().path) }
        for d in (environment["PATH"] ?? "").split(separator: ":").map(String.init) { add(d) }
        for d in toolDirs(home: home, fileManager: fileManager) { add(d) }
        for d in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] { add(d) }
        return out.joined(separator: ":")
    }

    public static func locate(environment: [String: String], fileManager: FileManager = .default,
                              home: String = NSHomeDirectory()) -> URL? {
        var dirs = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        dirs += toolDirs(home: home, fileManager: fileManager)
        for d in dirs {
            let path = (d as NSString).appendingPathComponent("claude")
            if fileManager.isExecutableFile(atPath: path) { return URL(fileURLWithPath: path) }
        }
        return nil
    }

    // MARK: running

    /// The conversation as plain text on stdin (nothing on the command line, so it never shows in `ps`).
    static func prompt(for request: BrainRequest) -> String {
        let turns = request.messages.filter { $0.role != .system }
        if turns.count == 1, let only = turns.first { return only.content }
        return turns.map { ($0.role == .user ? "User: " : "Assistant: ") + $0.content }.joined(separator: "\n\n") + "\n\nAssistant:"
    }

    /// Writes the system prompt (persona notes and memory facts) to a private file instead of argv, where `ps` would show it.
    private func writeSystemFile(_ text: String) throws -> URL {
        let fm = FileManager.default
        try fm.createDirectory(at: scratchDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = scratchDir.appendingPathComponent("system-\(UUID().uuidString).txt")
        guard fm.createFile(atPath: file.path, contents: Data(text.utf8), attributes: [.posixPermissions: 0o600]) else {
            throw BrainError.unavailable("Could not prepare the Claude Code request.")
        }
        return file
    }

    /// Arguments for one request. No tools at all: `claude -p` here only writes text, so a prompt-injected note cannot make it
    /// read files or run commands. The system prompt is a file path, never text.
    static func arguments(extra: [String], model: String?, systemFile: URL?) -> [String] {
        var args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", ""]
        if let f = systemFile { args += ["--append-system-prompt-file", f.path] }
        args += extra
        if let m = model { args += ["--model", m] }
        return args
    }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        guard let exe = executable else {
            return AsyncThrowingStream { $0.finish(throwing: BrainError.notConfigured("Claude Code CLI not found. Install it and run `claude` once to log in.")) }
        }
        var system = request.system ?? ""
        for m in request.messages where m.role == .system { system += (system.isEmpty ? "" : "\n\n") + m.content }
        let stdin = Data(Self.prompt(for: request).utf8)
        let extra = extraArguments, model = modelOverride, env = environment, opts = options, runner = runner
        let makeFile: (String) throws -> URL = { try self.writeSystemFile($0) }
        return makeStream { continuation in
            let fm = FileManager.default
            try? fm.createDirectory(at: opts.workingDirectory ?? fm.temporaryDirectory, withIntermediateDirectories: true,
                                    attributes: [.posixPermissions: 0o700])
            var file: URL?
            if !system.isEmpty { file = try makeFile(system) }
            defer { if let file { try? fm.removeItem(at: file) } }   // our own temp file, never user data
            let lines = runner.run(executable: exe, arguments: Self.arguments(extra: extra, model: model, systemFile: file),
                                   stdin: stdin, environment: env, options: opts)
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

/// Used where no process can be started (iOS, tests on other platforms).
struct UnavailableProcessRunner: CLIProcessRunner {
    func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String], options: CLIRunOptions) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { $0.finish(throwing: BrainError.unavailable("Claude Code can only be started on a Mac.")) }
    }
}

#if os(macOS)
/// Foundation Process wrapper that streams stdout line by line.
///  - stdout is read in ONE place (a reader thread) until EOF, so lines never arrive twice or out of order;
///  - stderr is drained on its own thread, so a chatty child cannot block on a full pipe;
///  - stdin is written on its own thread and SIGPIPE is ignored, so a child that exits early cannot kill the app;
///  - a watchdog ends the child after an idle or a total timeout and reports `BrainError.timeout`.
public final class FoundationProcessRunner: CLIProcessRunner, @unchecked Sendable {
    public init() {}

    private static let ignoreSIGPIPE: Void = { signal(SIGPIPE, SIG_IGN) }()

    /// Best-effort kill of the child's own children (a shell shim or version manager that did not `exec` leaves a
    /// grandchild holding the stdout pipe, so the reader would never see EOF).
    private static func killChildren(of pid: Int32, signal sig: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
        p.arguments = ["-\(sig)", "-P", String(pid)]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
        p.waitUntilExit()
    }

    /// Stops the child and everything under it, escalating from TERM to KILL, without ever blocking the caller.
    private static func stopTree(_ process: Process) {
        let pid = process.processIdentifier
        guard pid > 0 else { return }
        killChildren(of: pid, signal: "TERM")
        if process.isRunning { process.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) {
            killChildren(of: pid, signal: "KILL")
            if process.isRunning { kill(pid, SIGKILL) }
        }
    }

    private final class LineBuffer: @unchecked Sendable {
        private var data = Data()
        func append(_ d: Data) -> [String] {
            data.append(d)
            var out: [String] = []
            while let i = data.firstIndex(of: 10) {
                out.append(String(decoding: data[data.startIndex..<i], as: UTF8.self))
                data = Data(data[(i + 1)...])
            }
            return out
        }
        func rest() -> String? { data.isEmpty ? nil : String(decoding: data, as: UTF8.self) }
    }

    private final class RunState: @unchecked Sendable {
        private let lock = NSLock()
        private var last = Date()
        private(set) var timedOut = false
        private(set) var finished = false
        private var err = Data()
        func touch() { lock.lock(); last = Date(); lock.unlock() }
        func idle() -> TimeInterval { lock.lock(); defer { lock.unlock() }; return Date().timeIntervalSince(last) }
        func markTimedOut() { lock.lock(); timedOut = true; lock.unlock() }
        func markFinished() { lock.lock(); finished = true; lock.unlock() }
        var isFinished: Bool { lock.lock(); defer { lock.unlock() }; return finished }
        var didTimeOut: Bool { lock.lock(); defer { lock.unlock() }; return timedOut }
        func addErr(_ d: Data) { lock.lock(); if err.count < 4096 { err.append(d.prefix(4096 - err.count)) }; lock.unlock() }
        func errText() -> String { lock.lock(); defer { lock.unlock() }; return String(decoding: err, as: UTF8.self) }
    }

    public func run(executable: URL, arguments: [String], stdin: Data, environment: [String: String],
                    options: CLIRunOptions) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            _ = Self.ignoreSIGPIPE
            let process = Process()
            process.executableURL = executable
            process.arguments = arguments
            process.environment = environment
            if let wd = options.workingDirectory { process.currentDirectoryURL = wd }
            let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
            process.standardInput = inPipe
            process.standardOutput = outPipe
            process.standardError = errPipe
            do { try process.run() } catch { continuation.finish(throwing: error); return }
            let started = Date()
            let state = RunState()
            let inH = inPipe.fileHandleForWriting, outH = outPipe.fileHandleForReading, errH = errPipe.fileHandleForReading
            _ = fcntl(inH.fileDescriptor, F_SETNOSIGPIPE, 1)   // belt and braces next to signal(SIGPIPE, SIG_IGN)

            let side = DispatchGroup()
            side.enter()
            DispatchQueue.global().async {
                defer { side.leave() }
                try? inH.write(contentsOf: stdin)   // throws EPIPE if the child already left; that is fine
                try? inH.close()
            }
            side.enter()
            DispatchQueue.global().async {
                defer { side.leave() }
                while let d = try? errH.read(upToCount: 4096), !d.isEmpty { state.addErr(d) }
            }
            DispatchQueue.global().async {
                let buffer = LineBuffer()
                while let d = try? outH.read(upToCount: 65536), !d.isEmpty {
                    state.touch()
                    for line in buffer.append(d) { continuation.yield(line) }
                }
                if let last = buffer.rest() { continuation.yield(last) }
                process.waitUntilExit()
                side.wait()
                state.markFinished()
                if state.didTimeOut { continuation.finish(throwing: BrainError.timeout) }
                else if process.terminationStatus != 0 {
                    continuation.finish(throwing: BrainError.process(process.terminationStatus, String(state.errText().prefix(300))))
                } else { continuation.finish() }
            }
            DispatchQueue.global().async {
                while !state.isFinished {
                    Thread.sleep(forTimeInterval: 1)
                    if state.isFinished { return }
                    if state.idle() > options.idleTimeout || Date().timeIntervalSince(started) > options.totalTimeout {
                        state.markTimedOut()
                        // Finish the stream now. Waiting for stdout EOF would hang forever when a grandchild keeps the pipe open.
                        continuation.finish(throwing: BrainError.timeout)
                        Self.stopTree(process)
                        // Closing our read ends makes the reader threads return even if some process still holds the pipe.
                        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { try? outH.close(); try? errH.close() }
                        return
                    }
                }
            }
            continuation.onTermination = { _ in if process.isRunning { Self.stopTree(process) } }
        }
    }
}
#endif
