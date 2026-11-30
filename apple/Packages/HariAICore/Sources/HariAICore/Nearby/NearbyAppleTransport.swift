// Built by Hari - MIT License
#if canImport(Security) && canImport(Network)
import Foundation
import Security

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Sender transport: URLSession over HTTPS with our client certificate, pinned to the peer's fingerprint.
/// The default trust evaluation is replaced by "the leaf certificate's SHA-256 equals the fingerprint we know".
final class TaskBox: @unchecked Sendable { var task: URLSessionTask? }

public final class NearbyURLSessionTransport: NSObject, NearbyTransport, URLSessionTaskDelegate, @unchecked Sendable {
    private let identity: NearbyIdentity
    private let lock = NSLock()
    private var expected: [Int: String] = [:]          // task id -> fingerprint to verify (absent = do not verify)
    private var progress: [Int: @Sendable (Int64) -> Void] = [:]
    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 24 * 3600   // prepare-upload waits for the owner; uploads are long
        cfg.timeoutIntervalForResource = 7 * 24 * 3600
        cfg.waitsForConnectivity = false
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    public init(identity: NearbyIdentity) { self.identity = identity }

    private func makeRequest(_ peer: NearbyPeer, _ method: String, _ pathAndQuery: String) throws -> URLRequest {
        var c = URLComponents(); c.scheme = peer.proto; c.host = NearbyAddress.urlHost(peer.address); c.port = peer.port
        guard let base = c.url, let url = URL(string: pathAndQuery, relativeTo: base)?.absoluteURL else { throw NearbyError.invalidBody }
        var r = URLRequest(url: url); r.httpMethod = method
        return r
    }

    public func request(to peer: NearbyPeer, method: String, pathAndQuery: String, body: JSONValue?) async throws -> NearbyResponse {
        var r = try makeRequest(peer, method, pathAndQuery)
        if let b = body { r.httpBody = try b.serialized(); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let box = TaskBox()
        let (data, resp) = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (k: CheckedContinuation<(Data, URLResponse), Error>) in
                let t = session.dataTask(with: r) { d, resp, e in
                    if let e = e { k.resume(throwing: e) } else { k.resume(returning: (d ?? Data(), resp!)) }
                }
                box.task = t; arm(t, peer); t.resume()
            }
        } onCancel: { box.task?.cancel() }
        return NearbyResponse((resp as? HTTPURLResponse)?.statusCode ?? 0, try? JSONValue.parse(data))
    }

    public func upload(to peer: NearbyPeer, pathAndQuery: String, source: NearbyFileSource, size: Int64, progress: @escaping @Sendable (Int64) -> Void) async throws -> Int {
        var r = try makeRequest(peer, "POST", pathAndQuery)
        r.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        r.setValue(String(size), forHTTPHeaderField: "Content-Length")
        return try await withCheckedThrowingContinuation { (k: CheckedContinuation<Int, Error>) in
            let done: @Sendable (Data?, URLResponse?, Error?) -> Void = { _, resp, e in
                if let e = e { k.resume(throwing: e) } else { k.resume(returning: (resp as? HTTPURLResponse)?.statusCode ?? 0) }
            }
            let t: URLSessionUploadTask
            switch source {
            case .file(let u): t = session.uploadTask(with: r, fromFile: u, completionHandler: done)   // streamed from disk
            case .data(_, let d): t = session.uploadTask(with: r, from: d, completionHandler: done)
            }
            arm(t, peer); lock.lock(); self.progress[t.taskIdentifier] = progress; lock.unlock()
            t.resume()
        }
    }

    private func arm(_ t: URLSessionTask, _ peer: NearbyPeer) {
        lock.lock(); defer { lock.unlock() }
        if peer.proto == "https" && peer.verifyFingerprint { expected[t.taskIdentifier] = nearbyNormFingerprint(peer.fingerprint) }
    }

    // MARK: delegate

    public func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        switch challenge.protectionSpace.authenticationMethod {
        case NSURLAuthenticationMethodClientCertificate:
            completionHandler(.useCredential, URLCredential(identity: identity.secIdentity, certificates: nil, persistence: .none))
        case NSURLAuthenticationMethodServerTrust:
            guard let trust = challenge.protectionSpace.serverTrust else { return completionHandler(.cancelAuthenticationChallenge, nil) }
            lock.lock(); let want = expected[task.taskIdentifier]; lock.unlock()
            guard let want = want else { return completionHandler(.useCredential, URLCredential(trust: trust)) }   // register probe: fingerprint unknown
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate]
            if let leaf = chain?.first, nearbyFingerprint(ofDER: SecCertificateCopyData(leaf) as Data) == want {
                completionHandler(.useCredential, URLCredential(trust: trust))
            } else {
                completionHandler(.cancelAuthenticationChallenge, nil)   // fingerprint_mismatch
            }
        default:
            completionHandler(.performDefaultHandling, nil)
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        lock.lock(); let p = progress[task.taskIdentifier]; lock.unlock()
        p?(totalBytesSent)
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); expected[task.taskIdentifier] = nil; progress[task.taskIdentifier] = nil; lock.unlock()
    }
}
#endif
