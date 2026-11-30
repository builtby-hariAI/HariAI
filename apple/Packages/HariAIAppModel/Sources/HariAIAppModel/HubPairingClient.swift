// Built by Hari - MIT License
import Foundation
import HariAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum HubPairingError: Error, Equatable, Sendable {
    case unreachable
    case closed            // no pairing window is open on the hub
    case wrongDigits       // the hub refused the digits typed on the phone, or the hub person did not confirm ours
    case tooManyTries
    case notThisDevice     // 403 peer_mismatch: Tailscale does not name this phone as the caller
    case failed(String)
}

/// The phone's side of the hub's commit-then-reveal pairing (HomeHub/HubPairing.swift, same exchange as the sync
/// protocol's pair-commit/pair-r/pair-i). It ends with the bearer token for `/api/*`, which is derived from the key
/// exchange and never crosses the wire:
///   1. `begin`: POST /api/pair/commit {c = SHA-256(ephI || nI)}, then /reveal {sid, eph, n}. Both screens now show the
///      same 6 digits (`session.digits`): the person at the hub types the digits the phone shows.
///   2. `session.finish(typed:)`: the person types the digits the hub shows into the phone; POST /api/pair/confirm.
public struct HubPairingClient: Sendable {
    private let transport: HTTPTransport
    public init(transport: HTTPTransport = URLSessionTransport()) { self.transport = transport }

    public struct Session: Sendable {
        let client: HubPairingClient
        let base: URL
        let sid: String
        let secret: Data
        let transcript: Data
        /// The 6 digits to show on the phone.
        public let digits: String

        /// `typed`: the digits the hub shows. Returns the hub's device id and the bearer token to store.
        public func finish(typed: String, deviceName: String) async throws -> (id: String, token: String) {
            let clean = typed.filter { $0.isASCII && $0.isNumber }
            let j = try await client.post(base, "api/pair/confirm", .object(["sid": .string(sid), "code": .string(clean), "name": .string(deviceName)]))
            guard let id = j["id"]?.string else { throw HubPairingError.failed("bad_response") }
            let key = SyncCrypto.hkdf(secret, salt: transcript, info: Data("hariai-pairkey".utf8))
            return (id, HubDeviceStore.base64url(key))
        }
    }

    public func begin(base: URL) async throws -> Session {
        let eph = SyncCrypto.Ephemeral(), nI = SyncCrypto.randomBytes(16)
        let c = try await post(base, "api/pair/commit", .object(["c": .string(SyncCrypto.sha256(eph.pub, nI).base64EncodedString())]))
        guard let sid = c["sid"]?.string, let ephR = c["eph"]?.string.flatMap({ Data(base64Encoded: $0) }),
              let nR = c["n"]?.string.flatMap({ Data(base64Encoded: $0) }), ephR.count == 32, nR.count == 16 else { throw HubPairingError.failed("bad_response") }
        _ = try await post(base, "api/pair/reveal", .object(["sid": .string(sid), "eph": .string(eph.pub.base64EncodedString()), "n": .string(nI.base64EncodedString())]))
        guard let secret = try? SyncCrypto.dh(eph.privateKey, ephR) else { throw HubPairingError.failed("bad_key") }
        let t = eph.pub + nI + ephR + nR
        return Session(client: self, base: base, sid: sid, secret: secret, transcript: t, digits: SyncCrypto.sas(transcript: t))
    }

    fileprivate func post(_ base: URL, _ path: String, _ body: JSONValue) async throws -> [String: JSONValue] {
        guard let url = URL(string: path, relativeTo: base)?.absoluteURL else { throw HubPairingError.unreachable }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 10
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try body.serialized()
        let r: (status: Int, body: Data)
        do { r = try await transport.data(req) }
        catch is CancellationError { throw CancellationError() }
        catch { throw HubPairingError.unreachable }
        let o: [String: JSONValue] = (try? JSONValue.parse(r.body)).flatMap { v in if case .object(let o) = v { return o } else { return nil } } ?? [:]
        switch r.status {
        case 200..<300: return o
        case 403:
            switch o["error"]?.string {
            case "peer_mismatch": throw HubPairingError.notThisDevice
            case "bad_code": throw HubPairingError.wrongDigits
            default: throw HubPairingError.closed
            }
        case 429: throw HubPairingError.tooManyTries
        default: throw HubPairingError.failed(o["error"]?.string ?? "http_\(r.status)")
        }
    }
}

/// The real `HubControlPairing` for the Devices screen: pairs with the hub at the host stored in the peer record and saves
/// the endpoint and token in the Keychain (through `HubCredentialStore`).
public final class HubControlPairer: HubControlPairing, @unchecked Sendable {
    private let client: HubPairingClient
    private let credentials: HubCredentialStore
    private let hostFor: @Sendable (String) async -> String?
    private let deviceName: String
    private let port: Int
    private let lock = NSLock()
    private var sessions: [String: (HubPairingClient.Session, URL)] = [:]

    public init(client: HubPairingClient = HubPairingClient(), credentials: HubCredentialStore, deviceName: String,
                port: Int = Int(HubLimits.defaultPort), hostFor: @escaping @Sendable (String) async -> String?) {
        self.client = client; self.credentials = credentials; self.deviceName = deviceName; self.port = port; self.hostFor = hostFor
    }

    public func begin(peerID: String) async throws -> String {
        guard let host = await hostFor(peerID), let base = URL(string: "http://\(host):\(port)") else { throw HubPairingError.unreachable }
        let s = try await client.begin(base: base)
        lock.lock(); sessions[peerID] = (s, base); lock.unlock()
        return s.digits
    }

    public func finish(peerID: String, typed: String) async throws {
        lock.lock(); let entry = sessions.removeValue(forKey: peerID); lock.unlock()
        guard let (session, base) = entry else { throw HubPairingError.closed }
        let r = try await session.finish(typed: typed, deviceName: deviceName)
        credentials.save(peerID: peerID, endpoint: HubEndpoint(base: base, token: r.token))
    }
}

public protocol HubPairPrompt: Sendable {
    /// Show these digits on the phone (the person at the hub types them).
    func show(digits: String) async
    /// Ask the person for the digits the hub shows. nil = cancelled.
    func askDigits() async -> String?
}

/// Real `HubTokenSource`: after the sync pairing, pairs with the hub's HTTP API too and returns the endpoint for the Keychain.
/// The phone shows its digits and asks for the hub's digits through `prompt`, so the same two-screen check protects this link.
public struct HubPairingTokenSource: HubTokenSource {
    private let client: HubPairingClient
    private let prompt: HubPairPrompt
    private let deviceName: String
    private let port: Int

    public init(client: HubPairingClient = HubPairingClient(), prompt: HubPairPrompt, deviceName: String, port: Int = Int(HubLimits.defaultPort)) {
        self.client = client; self.prompt = prompt; self.deviceName = deviceName; self.port = port
    }

    public func endpoint(afterPairingWith peer: PeerRecord, host: String) async -> HubEndpoint? {
        guard let base = URL(string: "http://\(host):\(port)") else { return nil }
        do {
            let session = try await client.begin(base: base)
            await prompt.show(digits: session.digits)
            guard let typed = await prompt.askDigits() else { return nil }
            let r = try await session.finish(typed: typed, deviceName: deviceName)
            return HubEndpoint(base: base, token: r.token)
        } catch {
            return nil     // sync pairing already succeeded; control just stays off ("pair control" can be retried)
        }
    }
}
