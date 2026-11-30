// Built by Hari - MIT License
import Foundation
#if canImport(Network)

struct HubReject: Error { let status: Int; let code: HubErrorCode }
import Network

/// The Mac's front door for the hub: NWListener bound to the Tailscale address only (plus private LAN addresses only when
/// LAN mode is on, never a wildcard). Each connection is one HTTP request; `HubCore` decides everything.
/// Not compiled on Windows. Reviewed against SyncService's listener; build and test on the Mac (docs/handoff/home-hub.md).
public final class HubListener: @unchecked Sendable {
    public typealias StatusProvider = @Sendable () async throws -> TailscaleStatus

    private let core: HubCore
    private let port: UInt16
    private let lanMode: Bool
    private let lanAddresses: @Sendable () -> [String]
    private let tailscaleStatus: StatusProvider
    private let queue = DispatchQueue(label: "hariai.hub")
    private let lock = NSLock()
    private var listeners: [NWListener] = []
    public private(set) var boundAddresses: [String] = []

    public init(core: HubCore, port: UInt16 = HubLimits.defaultPort, lanMode: Bool = false,
                lanAddresses: @escaping @Sendable () -> [String] = { [] }, tailscaleStatus: @escaping StatusProvider) {
        self.core = core; self.port = port; self.lanMode = lanMode; self.lanAddresses = lanAddresses; self.tailscaleStatus = tailscaleStatus
    }

    #if os(macOS)
    public convenience init(core: HubCore, port: UInt16 = HubLimits.defaultPort, lanMode: Bool = false) {
        self.init(core: core, port: port, lanMode: lanMode, tailscaleStatus: { try await Tailscale.status() })
    }
    #endif

    /// Throws `SyncError.tailscaleNotRunning` when Tailscale is off: the hub then simply does not start.
    public func start() async throws {
        if !listeners.isEmpty { return }
        let addresses = try HubAddress.bindAddresses(status: try await tailscaleStatus(), lanMode: lanMode, lanAddresses: lanAddresses())
        guard let p = NWEndpoint.Port(rawValue: port) else { throw SyncError.noAddress }
        var started: [NWListener] = []
        do {
            for host in addresses {
                let params = NWParameters.tcp
                params.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: p)
                let l = try NWListener(using: params)
                l.newConnectionHandler = { [weak self] conn in self?.accept(conn) }
                try await ready(l)
                started.append(l)
            }
        } catch {
            started.forEach { $0.cancel() }
            throw error
        }
        lock.lock(); listeners = started; boundAddresses = addresses; lock.unlock()
        await core.setBound(addresses, port: port)
    }

    public func stop() {
        lock.lock(); let all = listeners; listeners = []; boundAddresses = []; lock.unlock()
        all.forEach { $0.cancel() }
    }

    private func ready(_ l: NWListener) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let gate = NSLock(); var done = false
            l.stateUpdateHandler = { state in
                gate.lock(); defer { gate.unlock() }
                guard !done else { return }
                switch state {
                case .ready: done = true; cont.resume()
                case .failed(let e): done = true; cont.resume(throwing: e)
                case .cancelled: done = true; cont.resume(throwing: SyncError.closed)
                default: break
                }
            }
            l.start(queue: queue)
        }
    }

    // MARK: one connection

    private static func remoteAddress(_ c: NWConnection) -> String {
        guard case .hostPort(let host, _) = c.endpoint else { return "" }
        var s = "\(host)"
        if let pct = s.firstIndex(of: "%") { s = String(s[..<pct]) }   // IPv6 scope id
        return s
    }

    private func accept(_ conn: NWConnection) {
        let remote = Self.remoteAddress(conn)
        let work = Task { [core] in
            defer { conn.cancel() }
            guard let req = await Self.readRequest(conn, remote: remote) else { return }
            switch req {
            case .failure(let reject):
                let (status, code) = (reject.status, reject.code)
                await Self.send(conn, HubHTTP.serialize(status: status, body: HubJSON.error(code)), final: true)
            case .success(let request):
                switch await core.handle(request) {
                case .drop: return
                case .json(let status, let body, let headers):
                    await Self.send(conn, HubHTTP.serialize(status: status, body: body, headers: headers), final: true)
                case .stream(let lines):
                    guard await Self.send(conn, HubHTTP.streamHead(), final: false) else { return }
                    for await line in lines {
                        // A phone that went away makes the send fail; leaving the loop cancels the model.
                        if Task.isCancelled { return }
                        guard await Self.send(conn, Data(line.utf8), final: false) else { return }
                    }
                }
            }
        }
        conn.stateUpdateHandler = { state in
            switch state { case .failed, .cancelled: work.cancel(); default: break }
        }
        conn.start(queue: queue)
        // A slow or silent client must not hold a connection open.
        queue.asyncAfter(deadline: .now() + 600) { work.cancel(); conn.cancel() }
    }

    private static func readRequest(_ conn: NWConnection, remote: String) async -> Result<HubRequest, HubReject>? {
        var buffer = Data()
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, !Task.isCancelled {
            switch HubHTTP.parse(buffer, remoteAddress: remote) {
            case .request(let r): return .success(r)
            case .reject(let status, let code): return .failure(HubReject(status: status, code: code))
            case .needMore: break
            }
            guard let chunk = await receive(conn) else { return nil }
            buffer.append(chunk)
        }
        return nil
    }

    private static func receive(_ conn: NWConnection) async -> Data? {
        await withCheckedContinuation { (cont: CheckedContinuation<Data?, Never>) in
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { data, _, isComplete, error in
                if let data, !data.isEmpty { cont.resume(returning: data) }
                else { cont.resume(returning: nil); _ = (isComplete, error) }
            }
        }
    }

    @discardableResult
    private static func send(_ conn: NWConnection, _ data: Data, final: Bool) async -> Bool {
        await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
            conn.send(content: data, contentContext: final ? .finalMessage : .defaultMessage, isComplete: final,
                      completion: .contentProcessed { cont.resume(returning: $0 == nil) })
        }
    }
}
#endif
