// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HariAICore

/// Scripted HTTP: the handler decides the answer for each request.
final class FakeTransport: HTTPTransport, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) async throws -> HTTPLineStream
    var handler: Handler
    private let lock = NSLock()
    private(set) var requests: [URLRequest] = []

    init(_ handler: @escaping Handler) { self.handler = handler }

    func stream(_ request: URLRequest) async throws -> HTTPLineStream {
        lock.lock(); requests.append(request); lock.unlock()
        return try await handler(request)
    }

    func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        lock.lock(); requests.append(request); lock.unlock()
        let r = try await handler(request)
        var s = ""
        for try await l in r.lines { s += l }
        return (r.status, Data(s.utf8))
    }

    var paths: [String] { lock.lock(); defer { lock.unlock() }; return requests.compactMap { $0.url?.path } }
}

func lines(_ status: Int, _ ls: [String]) -> HTTPLineStream {
    HTTPLineStream(status: status, lines: AsyncThrowingStream { c in for l in ls { c.yield(l) }; c.finish() })
}

/// An Anthropic-format SSE stream with the given text deltas.
func sseReply(_ chunks: [String], thinking: [String] = []) -> HTTPLineStream {
    var ls: [String] = ["event: message_start", #"data: {"type":"message_start"}"#, ""]
    for t in thinking {
        ls += ["event: content_block_delta", #"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"\#(t)"}}"#, ""]
    }
    for c in chunks {
        ls += ["event: content_block_delta", #"data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"\#(c)"}}"#, ""]
    }
    ls += ["event: message_stop", #"data: {"type":"message_stop"}"#, ""]
    return lines(200, ls)
}

/// A brain with a scripted outcome, for router and agent tests.
final class FakeBrain: Brain, @unchecked Sendable {
    enum Outcome { case tokens([String]), fail(Error), partialThenFail([String], Error) }

    let id: String
    let kind: BrainKind
    private let lock = NSLock()
    private var _outcomes: [Outcome]
    private var _probe = true
    private(set) var requests: [BrainRequest] = []

    init(id: String, kind: BrainKind = .local, outcomes: [Outcome]) { self.id = id; self.kind = kind; self._outcomes = outcomes }

    var probeResult: Bool { get { lock.lock(); defer { lock.unlock() }; return _probe } set { lock.lock(); _probe = newValue; lock.unlock() } }

    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        lock.lock()
        requests.append(request)
        let o = _outcomes.isEmpty ? Outcome.tokens(["ok"]) : (_outcomes.count > 1 ? _outcomes.removeFirst() : _outcomes[0])
        lock.unlock()
        return AsyncThrowingStream { c in
            switch o {
            case .tokens(let ts): for t in ts { c.yield(t) }; c.finish()
            case .fail(let e): c.finish(throwing: e)
            case .partialThenFail(let ts, let e): for t in ts { c.yield(t) }; c.finish(throwing: e)
            }
        }
    }

    func probe() async -> Bool { probeResult }
}

func tempDir(_ name: String = "hariai") -> URL {
    let u = FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(UUID().uuidString)", isDirectory: true)
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
}

/// Collect a stream into an array.
func collect<T>(_ s: AsyncThrowingStream<T, Error>) async throws -> [T] {
    var out: [T] = []
    for try await x in s { out.append(x) }
    return out
}

final class FakeTrasher: Trasher, @unchecked Sendable {
    let trashDir: URL
    init() { trashDir = tempDir("fake-trash") }
    func trash(_ url: URL) throws -> URL {
        let dest = trashDir.appendingPathComponent(UUID().uuidString + "-" + url.lastPathComponent)
        try FileManager.default.moveItem(at: url, to: dest)
        return dest
    }
    func restore(from trashed: URL, to original: URL) throws {
        try FileManager.default.createDirectory(at: original.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: trashed, to: original)
    }
}

struct FakeHost: HostActions {
    var shortcutResult = "done"
    func openApp(named: String) async throws {}
    func openFile(path: String) async throws {}
    func frontmostApp() async -> String? { "Notes" }
    func findFiles(matching query: String, limit: Int) async throws -> [String] { ["/tmp/\(query).txt"] }
    func runShortcut(named: String) async throws -> String { shortcutResult }
}

struct AlwaysYes: ActionConfirmer { func confirm(_ message: String) async -> Bool { true } }
