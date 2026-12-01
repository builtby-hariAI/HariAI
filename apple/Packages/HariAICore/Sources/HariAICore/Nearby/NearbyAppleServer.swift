// Built by Hari - MIT License
#if canImport(Network) && canImport(Security)
import Foundation
import Network
import Security

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// HTTPS listener (Network.framework) with mutual TLS. One NWListener per allowed local address, never a wildcard.
/// It only parses HTTP and hands requests, with the client-certificate fingerprint, to NearbyReceiver.
public final class NearbyServer: @unchecked Sendable {
    private let identity: NearbyIdentity
    private let receiver: NearbyReceiver
    private let queue = DispatchQueue(label: "hari.nearby.server")
    private var listeners: [NWListener] = []
    public private(set) var port: UInt16 = 0

    public init(identity: NearbyIdentity, receiver: NearbyReceiver) { self.identity = identity; self.receiver = receiver }

    private func tlsParameters() -> NWParameters {
        let tls = NWProtocolTLS.Options()
        let o = tls.securityProtocolOptions
        sec_protocol_options_set_local_identity(o, sec_identity_create(identity.secIdentity)!)
        sec_protocol_options_set_min_tls_protocol_version(o, .TLSv12)
        // Ask the client for its certificate (mutual TLS). Trust is by fingerprint at the application layer, so accept any here.
        sec_protocol_options_set_peer_authentication_required(o, true)
        sec_protocol_options_set_verify_block(o, { _, _, complete in complete(true) }, queue)
        return NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
    }

    private let lock = NSLock()
    private var stopped = true
    private var conns: [UUID: NWConnection] = [:]
    private var tasks: [UUID: Task<Void, Never>] = [:]

    /// Listen on every allowed address (see NearbyBind) and wait until each listener is .ready (5 s).
    /// Throws rejected if no address is allowed, listenFailed if a listener fails or times out (all are torn down first).
    public func start(addresses: [String], port: UInt16 = UInt16(NearbyProto.defaultPort), readyTimeout: TimeInterval = 5) async throws {
        let bind = NearbyBind.chosen(from: addresses)
        if bind.isEmpty { throw NearbyError.rejected }
        guard let nwPort = NWEndpoint.Port(rawValue: port) else { throw NearbyError.listenFailed("bad port") }
        await receiver.resume()
        lock.withLock { stopped = false }
        let waiter = NearbyReadyWaiter(count: bind.count)
        do {
            for a in bind {
                let p = tlsParameters()
                p.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(a), port: nwPort)
                p.allowLocalEndpointReuse = true
                let l = try NWListener(using: p)
                l.stateUpdateHandler = { state in
                    switch state {
                    case .ready: waiter.markReady()
                    case .failed(let e): waiter.fail("\(a):\(port) \(e)")
                    case .waiting(let e): waiter.note("\(a):\(port) \(e)")
                    default: break
                    }
                }
                l.newConnectionHandler = { [weak self] c in self?.accept(c) }
                lock.withLock { listeners.append(l) }
                l.start(queue: queue)
            }
        } catch {
            await stopAndWait()
            throw NearbyError.listenFailed("\(error)")
        }
        if let why = await waiter.wait(timeout: readyTimeout) {
            await stopAndWait()
            throw NearbyError.listenFailed(why)
        }
        self.port = port
    }

    /// Cancel listeners, every accepted connection and every serving task, then close the receiver (503 from now on).
    public func stop() { Task { await stopAndWait() } }

    /// Same as `stop()` but returns only when everything is down and the receiver is shut. `NearbyService.start` awaits this
    /// so an old shutdown can never land after the new server's `receiver.resume()`.
    public func stopAndWait() async {
        let (ls, cs, ts) = lock.withLock { () -> ([NWListener], [NWConnection], [Task<Void, Never>]) in
            stopped = true
            let snap = (listeners, Array(conns.values), Array(tasks.values))
            listeners.removeAll(); conns.removeAll(); tasks.removeAll()
            return snap
        }
        for l in ls { l.cancel() }
        for t in ts { t.cancel() }
        for c in cs { c.cancel() }
        await receiver.shutdown()
    }

    private var isStopped: Bool { lock.lock(); defer { lock.unlock() }; return stopped }

    // MARK: connection

    private func accept(_ c: NWConnection) {
        let id = UUID()
        lock.lock()
        if stopped || conns.count >= NearbyTimeouts.maxConnections { lock.unlock(); c.cancel(); return }
        conns[id] = c
        lock.unlock()
        c.start(queue: queue)
        let t = Task { [receiver, queue, weak self] in
            let h = NearbyConnection(c, queue: queue)
            await h.serve(receiver, isStopped: { self?.isStopped ?? true })
            c.cancel()
            self?.forget(id)
        }
        lock.lock()
        if stopped { lock.unlock(); t.cancel(); c.cancel() } else { tasks[id] = t; lock.unlock() }
    }

    private func forget(_ id: UUID) { lock.lock(); conns[id] = nil; tasks[id] = nil; lock.unlock() }
}

final class NearbyConnection: @unchecked Sendable {
    let c: NWConnection
    let queue: DispatchQueue
    var buffer = Data()
    init(_ c: NWConnection, queue: DispatchQueue) { self.c = c; self.queue = queue }

    /// One read. When nothing arrives within `timeout` the connection is cancelled (the pending receive then fails and
    /// this returns nil). `timeout: nil` waits without limit (only for the "did the sender hang up" watcher).
    func recv(timeout: TimeInterval? = NearbyTimeouts.readIdle) async -> Data? {
        var timer: DispatchWorkItem?
        if let timeout {
            let w = DispatchWorkItem { [c] in c.cancel() }
            timer = w
            queue.asyncAfter(deadline: .now() + timeout, execute: w)
        }
        defer { timer?.cancel() }
        return await withCheckedContinuation { (k: CheckedContinuation<Data?, Never>) in
            c.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { data, _, isComplete, error in
                k.resume(returning: (error != nil || (data == nil && isComplete)) ? nil : (data ?? Data()))
            }
        }
    }
    func send(_ d: Data) async {
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in c.send(content: d, completion: .contentProcessed { _ in k.resume() }) }
    }

    /// SHA-256 fingerprint of the certificate the client presented in the handshake (nil if it sent none).
    func peerFingerprint() -> String? {
        guard let md = c.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata else { return nil }
        var der: Data?
        sec_protocol_metadata_access_peer_certificate_chain(md.securityProtocolMetadata) { cert in
            if der == nil { der = SecCertificateCopyData(sec_certificate_copy_ref(cert).takeRetainedValue()) as Data }
        }
        return der.map { nearbyFingerprint(ofDER: $0) }
    }

    func remoteIP() -> String {
        if case .hostPort(let h, _)? = c.currentPath?.remoteEndpoint {
            return "\(h)".split(separator: "%").first.map(String.init) ?? "\(h)"
        }
        return ""
    }

    func serve(_ receiver: NearbyReceiver, isStopped: @Sendable () -> Bool = { false }) async {
        if isStopped() { await send(NearbyHTTPHead.response(.msg(503, "Not receiving"))); return }
        // read the head
        var headEnd: Int?
        let started = Date()
        while headEnd == nil {
            if buffer.count > NearbyHTTPHead.maxHead { await send(NearbyHTTPHead.response(.init(400))); return }
            guard let d = await recv(timeout: NearbyTimeouts.headReadWait(elapsed: Date().timeIntervalSince(started))) else { return }
            if Date().timeIntervalSince(started) > NearbyTimeouts.headTotal { return }
            buffer.append(d)
            headEnd = NearbyHTTPHead.headEnd(in: buffer)
        }
        guard let end = headEnd, let head = NearbyHTTPHead.parse(buffer.prefix(end)) else { await send(NearbyHTTPHead.response(.init(400))); return }
        var rest = Data(buffer.dropFirst(end))
        let fp = peerFingerprint(), ip = remoteIP()

        if head.method == "POST" && head.path == "\(NearbyProto.api)/upload" {
            switch await receiver.beginUpload(query: head.query, peerFingerprint: fp, ip: ip) {
            case .failure(let r): await send(NearbyHTTPHead.response(r)); return
            case .success(let ticket):
                var got = 0
                let want = head.contentLength
                while true {
                    if !rest.isEmpty {
                        // never read past the declared length; extra bytes are a size error (413)
                        got += rest.count
                        if let bad = await receiver.writeChunk(ticket, rest) { await send(NearbyHTTPHead.response(bad)); return }
                        rest = Data()
                    }
                    if got >= want { break }
                    guard let d = await recv() else { await receiver.abortUpload(ticket); return }
                    rest = d
                }
                await send(NearbyHTTPHead.response(await receiver.finishUpload(ticket)))
            }
            return
        }

        // small JSON bodies: read fully (4 MB cap)
        if head.contentLength > 4 * 1024 * 1024 { await send(NearbyHTTPHead.response(.msg(413, "Too big"))); return }
        while rest.count < head.contentLength {
            guard let d = await recv() else { return }
            rest.append(d)
        }
        // contentLength is validated non-negative by NearbyHTTPHead.parse; max() is belt and braces against a trap
        let req = NearbyRequest(method: head.method, path: head.path, query: head.query, body: Data(rest.prefix(max(0, head.contentLength))), peerFingerprint: fp, ip: ip)
        // The owner may hold the offer open for a while: if the sender hangs up meanwhile, drop the offer.
        let pendingId = PendingBox()
        let watcher = Task { [self] in
            _ = await recv(timeout: nil)
            if !Task.isCancelled, let sid = pendingId.get() { await receiver.abandonOffer(sessionId: sid) }
        }
        let resp = await receiver.handle(req, onSession: { pendingId.set($0) })
        watcher.cancel()
        await send(NearbyHTTPHead.response(resp))
    }
}

final class PendingBox: @unchecked Sendable {
    private let l = NSLock(); private var v: String?
    func set(_ s: String) { l.lock(); v = s; l.unlock() }
    func get() -> String? { l.lock(); defer { l.unlock() }; return v }
}
#endif
