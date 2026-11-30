// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct HTTPLineStream: Sendable {
    public let status: Int
    /// Lines of the body. Empty lines are kept: Server-Sent Events use them to end an event.
    public let lines: AsyncThrowingStream<String, Error>
    public init(status: Int, lines: AsyncThrowingStream<String, Error>) { self.status = status; self.lines = lines }
}

/// The network seam. Production uses URLSession; tests use scripted fakes.
public protocol HTTPTransport: Sendable {
    func stream(_ request: URLRequest) async throws -> HTTPLineStream
    func data(_ request: URLRequest) async throws -> (status: Int, body: Data)
}

public final class URLSessionTransport: HTTPTransport, @unchecked Sendable {
    private let session: URLSession

    public init(session: URLSession = URLSession(configuration: .ephemeral)) { self.session = session }

    #if canImport(FoundationNetworking)
    /// swift-corelibs-foundation has no `URLSession.bytes`, so off Apple the body arrives whole and is split into lines.
    /// Streaming is still incremental on Apple platforms.
    public func stream(_ request: URLRequest) async throws -> HTTPLineStream {
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let lines = AsyncThrowingStream<String, Error> { continuation in
            var buffer = Data()
            for byte in data {
                if byte == 10 { continuation.yield(Self.text(buffer)); buffer.removeAll(keepingCapacity: true) }
                else { buffer.append(byte) }
            }
            if !buffer.isEmpty { continuation.yield(Self.text(buffer)) }
            continuation.finish()
        }
        return HTTPLineStream(status: status, lines: lines)
    }
    #else
    public func stream(_ request: URLRequest) async throws -> HTTPLineStream {
        let (bytes, response) = try await session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let lines = AsyncThrowingStream<String, Error> { continuation in
            let task = Task {
                var buffer = Data()
                do {
                    for try await byte in bytes {
                        if byte == 10 {
                            continuation.yield(Self.text(buffer))
                            buffer.removeAll(keepingCapacity: true)
                        } else {
                            buffer.append(byte)
                        }
                    }
                    if !buffer.isEmpty { continuation.yield(Self.text(buffer)) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
        return HTTPLineStream(status: status, lines: lines)
    }

    #endif

    public func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        let (data, response) = try await session.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    private static func text(_ d: Data) -> String {
        var s = String(decoding: d, as: UTF8.self)
        if s.hasSuffix("\r") { s.removeLast() }
        return s
    }
}
