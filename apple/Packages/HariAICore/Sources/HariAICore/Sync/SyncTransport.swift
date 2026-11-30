// Built by Hari - MIT License
import Foundation
#if canImport(Network)
import Network

/// TCP with 4-byte big-endian length prefixes, over Network.framework. Matches `Conn` in services/sync/crypto.js.
public final class NWFramedConnection: FramedConnection, @unchecked Sendable {
    private let conn: NWConnection
    private let queue = DispatchQueue(label: "hariai.sync.conn")

    init(_ conn: NWConnection) { self.conn = conn }

    /// Open a connection and wait until it is ready (or fails / times out).
    public static func connect(host: String, port: UInt16, timeout: TimeInterval = 10) async throws -> NWFramedConnection {
        guard let p = NWEndpoint.Port(rawValue: port) else { throw SyncError.noAddress }
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let nw = NWConnection(host: NWEndpoint.Host(host), port: p, using: NWParameters(tls: nil, tcp: tcp))
        let wrapper = NWFramedConnection(nw)
        try await wrapper.start(timeout: timeout)
        return wrapper
    }

    /// Wrap a connection accepted by a listener.
    static func accepted(_ nw: NWConnection) async throws -> NWFramedConnection {
        let w = NWFramedConnection(nw)
        try await w.start(timeout: 10)
        return w
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func run(_ f: () -> Void) { lock.lock(); let first = !done; done = true; lock.unlock(); if first { f() } }
    }

    private func start(timeout: TimeInterval) async throws {
        let once = Once()
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready: once.run { cont.resume() }
                case .failed(let e): once.run { cont.resume(throwing: e) }
                case .cancelled: once.run { cont.resume(throwing: SyncError.closed) }
                case .waiting: break   // keeps retrying; the timeout below ends it
                default: break
                }
            }
            conn.start(queue: queue)
            queue.asyncAfter(deadline: .now() + timeout) { [weak self] in
                var timedOut = false
                once.run { timedOut = true; cont.resume(throwing: SyncError.timeout) }
                if timedOut { self?.conn.cancel() }
            }
        }
        conn.stateUpdateHandler = nil
    }

    public func close() { conn.cancel() }

    public func send(_ frame: Data) async throws {
        guard frame.count <= SyncCrypto.maxFrame else { throw SyncError.badMessage("frame too large") }
        var header = Data(count: 4)
        let n = UInt32(frame.count)
        header[0] = UInt8((n >> 24) & 0xff); header[1] = UInt8((n >> 16) & 0xff)
        header[2] = UInt8((n >> 8) & 0xff); header[3] = UInt8(n & 0xff)
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            conn.send(content: header + frame, completion: .contentProcessed { error in
                if let error { cont.resume(throwing: error) } else { cont.resume() }
            })
        }
    }

    private func receiveExactly(_ n: Int) async throws -> Data {
        if n == 0 { return Data() }
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
            conn.receive(minimumIncompleteLength: n, maximumLength: n) { data, _, _, error in
                if let error { cont.resume(throwing: error); return }
                if let data, data.count == n { cont.resume(returning: data); return }
                cont.resume(throwing: SyncError.closed)
            }
        }
    }

    private func readFrame() async throws -> Data {
        let h = try await receiveExactly(4)
        let len = Int(h[h.startIndex]) << 24 | Int(h[h.startIndex + 1]) << 16 | Int(h[h.startIndex + 2]) << 8 | Int(h[h.startIndex + 3])
        guard len <= SyncCrypto.maxFrame else { close(); throw SyncError.badMessage("frame too large") }
        return try await receiveExactly(len)
    }

    public func recv(timeout: TimeInterval) async throws -> Data {
        try await withThrowingTaskGroup(of: Data.self) { group in
            group.addTask { try await self.readFrame() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                self.close()
                throw SyncError.timeout
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw SyncError.closed }
            return first
        }
    }
}

#endif

/// An in-memory pair of connected endpoints, for tests and previews.
public final class MemoryConnection: FramedConnection, @unchecked Sendable {
    private let lock = NSLock()
    private var queue: [Data] = []
    private var waiter: CheckedContinuation<Data, Error>?
    private var closedError: Error?
    private weak var peer: MemoryConnection?

    public init() {}

    /// A frame that already arrived and has not been read (pairing v2 refuses a reveal that is waiting too early).
    public var hasPendingFrames: Bool { lock.lock(); defer { lock.unlock() }; return !queue.isEmpty }

    public static func pair() -> (MemoryConnection, MemoryConnection) {
        let a = MemoryConnection(), b = MemoryConnection()
        a.peer = b; b.peer = a
        return (a, b)
    }

    fileprivate func deliver(_ d: Data) {
        lock.lock()
        if let w = waiter { waiter = nil; lock.unlock(); w.resume(returning: d) }
        else { queue.append(d); lock.unlock() }
    }

    fileprivate func fail(_ e: Error) {
        lock.lock()
        if closedError == nil { closedError = e }
        let w = waiter; waiter = nil
        let err = closedError!
        lock.unlock()
        w?.resume(throwing: err)
    }

    public func send(_ frame: Data) async throws {
        lock.lock(); let err = closedError; lock.unlock()
        if let err { throw err }
        peer?.deliver(frame)
    }

    public func recv(timeout: TimeInterval) async throws -> Data {
        try await withThrowingTaskGroup(of: Data.self) { group in
            group.addTask { try await self.next() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                self.fail(SyncError.timeout)
                throw SyncError.timeout
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw SyncError.closed }
            return first
        }
    }

    private func next() async throws -> Data {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
            lock.lock()
            if !queue.isEmpty { let d = queue.removeFirst(); lock.unlock(); cont.resume(returning: d); return }
            if let e = closedError { lock.unlock(); cont.resume(throwing: e); return }
            waiter = cont
            lock.unlock()
        }
    }

    public func close() {
        fail(SyncError.closed)
        peer?.fail(SyncError.closed)
    }
}
