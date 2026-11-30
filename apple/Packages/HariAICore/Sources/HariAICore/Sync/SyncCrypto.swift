// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
#if canImport(Security)
import Security
#endif

public enum SyncError: Error, Equatable, Sendable {
    case closed
    case timeout
    case badMessage(String)
    case authFailed
    case codeMismatch
    case pairingDeclined
    case pairingNotOpen
    case unknownPeer
    case disabled
    case tailscaleNotRunning
    case noAddress
    case refused(String)
}

/// Crypto for device sync. Must match services/sync/crypto.js byte for byte:
/// X25519 key agreement, HKDF-SHA256, ChaCha20-Poly1305 with a 12-byte nonce (4 zero bytes + 8-byte big-endian counter).
public enum SyncCrypto {
    public static let proto = "hariai-sync/1"
    public static let maxFrame = 4 * 1024 * 1024

    public struct Ephemeral {
        public let privateKey: Curve25519.KeyAgreement.PrivateKey
        public var pub: Data { privateKey.publicKey.rawRepresentation }
        public init() { privateKey = Curve25519.KeyAgreement.PrivateKey() }
        public init(rawPrivate: Data) throws { privateKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: rawPrivate) }
    }

    public static func dh(_ priv: Curve25519.KeyAgreement.PrivateKey, _ rawPub: Data) throws -> Data {
        guard rawPub.count == 32 else { throw SyncError.badMessage("bad public key") }
        let pub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: rawPub)
        let secret = try priv.sharedSecretFromKeyAgreement(with: pub)
        let bytes = secret.withUnsafeBytes { Data($0) }
        if bytes.allSatisfy({ $0 == 0 }) { throw SyncError.badMessage("degenerate shared secret") }
        return bytes
    }

    public static func hkdf(_ ikm: Data, salt: Data, info: Data, length: Int = 32) -> Data {
        let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: info, outputByteCount: length)
        return key.withUnsafeBytes { Data($0) }
    }

    public static func hmac(_ key: Data, _ parts: Data...) -> Data {
        var h = HMAC<SHA256>(key: SymmetricKey(data: key))
        for p in parts { h.update(data: p) }
        return Data(h.finalize())
    }

    public static func sha256(_ parts: Data...) -> Data {
        var h = SHA256()
        for p in parts { h.update(data: p) }
        return Data(h.finalize())
    }

    /// Constant-time comparison.
    public static func safeEqual(_ a: Data, _ b: Data) -> Bool {
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for (x, y) in zip(a, b) { diff |= x ^ y }
        return diff == 0
    }

    /// 6-digit short authentication string over the whole handshake transcript.
    public static func sas(transcript: Data, version: Int = 1) -> String {
        let h = sha256(Data((version >= 2 ? "hariai-sas/2" : "hariai-sas").utf8), transcript)
        let n = (UInt32(h[0]) << 24 | UInt32(h[1]) << 16 | UInt32(h[2]) << 8 | UInt32(h[3])) % 1_000_000
        return String(format: "%06d", n)
    }

    /// 64 bytes of key material split into initiator-to-responder and responder-to-initiator keys.
    public static func sessionKeys(secret: Data, salt: Data, info: Data) -> (i2r: Data, r2i: Data) {
        let k = hkdf(secret, salt: salt, info: info, length: 64)
        return (Data(k.prefix(32)), Data(k.suffix(32)))
    }

    public static func randomBytes(_ n: Int) -> Data {
        #if canImport(Security)
        var d = Data(count: n)
        let status = d.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, n, $0.baseAddress!) }
        precondition(status == errSecSuccess, "random bytes failed")
        return d
        #else
        var g = SystemRandomNumberGenerator()
        return Data((0..<n).map { _ in UInt8.random(in: 0...255, using: &g) })
        #endif
    }

    public static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    public static func fromHex(_ s: String) -> Data? {
        guard s.count % 2 == 0 else { return nil }
        var out = Data(); var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            guard let b = UInt8(s[i..<j], radix: 16) else { return nil }
            out.append(b); i = j
        }
        return out
    }
}

/// Length-prefixed frames. The 4-byte big-endian length is handled by the transport.
public protocol FramedConnection: AnyObject, Sendable {
    func send(_ frame: Data) async throws
    func recv(timeout: TimeInterval) async throws -> Data
    func close()
    /// True when a whole frame has already arrived and is waiting to be read. Pairing v2 uses it to refuse a reveal that was sent
    /// before the receiver sent its own commitment (or reveal). A transport that cannot tell answers false.
    var hasPendingFrames: Bool { get }
}

extension FramedConnection {
    public var hasPendingFrames: Bool { false }
}

/// Test hook: sees every JSON message a device sends (plain pairing messages and encrypted-channel messages, before encryption).
/// Off unless a test sets `observer`.
public final class WireTap: @unchecked Sendable {
    public static let shared = WireTap()
    private let lock = NSLock()
    private var _observer: (@Sendable (JSONValue) -> Void)?
    public var observer: (@Sendable (JSONValue) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return _observer }
        set { lock.lock(); _observer = newValue; lock.unlock() }
    }
    func saw(_ v: JSONValue) { observer?(v) }
}

extension FramedConnection {
    public func sendJSON(_ v: JSONValue) async throws { WireTap.shared.saw(v); try await send(try v.serialized()) }
    public func recvJSON(timeout: TimeInterval) async throws -> JSONValue { try JSONValue.parse(try await recv(timeout: timeout)) }
}

/// Encrypted, ordered, authenticated message channel. Tampering, replay or reordering fails the AEAD tag,
/// because the nonce is an implicit per-direction counter.
public final class SecureChannel: @unchecked Sendable {
    let conn: FramedConnection
    private let sendKey: SymmetricKey
    private let recvKey: SymmetricKey
    private var sendCtr: UInt64 = 0
    private var recvCtr: UInt64 = 0
    private let aad = Data(SyncCrypto.proto.utf8)

    public init(conn: FramedConnection, sendKey: Data, recvKey: Data) {
        self.conn = conn
        self.sendKey = SymmetricKey(data: sendKey)
        self.recvKey = SymmetricKey(data: recvKey)
    }

    static func nonce(_ ctr: UInt64) throws -> ChaChaPoly.Nonce {
        var n = Data(count: 12)
        for i in 0..<8 { n[4 + i] = UInt8((ctr >> UInt64(8 * (7 - i))) & 0xff) }
        return try ChaChaPoly.Nonce(data: n)
    }

    /// ciphertext || 16-byte tag
    public func seal(data: Data) throws -> Data {
        let box = try ChaChaPoly.seal(data, using: sendKey, nonce: Self.nonce(sendCtr), authenticating: aad)
        sendCtr += 1
        return box.ciphertext + box.tag
    }

    public func open(frame: Data) throws -> Data {
        guard frame.count >= 17 else { throw SyncError.badMessage("short frame") }
        let ct = frame.prefix(frame.count - 16)
        let tag = frame.suffix(16)
        let box = try ChaChaPoly.SealedBox(nonce: Self.nonce(recvCtr), ciphertext: ct, tag: tag)
        let pt = try ChaChaPoly.open(box, using: recvKey, authenticating: aad)
        recvCtr += 1
        return pt
    }

    public func send(_ v: JSONValue) async throws { WireTap.shared.saw(v); try await conn.send(try seal(data: try v.serialized())) }

    public func recv(timeout: TimeInterval = 30) async throws -> JSONValue {
        do { return try JSONValue.parse(try open(frame: try await conn.recv(timeout: timeout))) }
        catch { conn.close(); throw error }
    }
}
