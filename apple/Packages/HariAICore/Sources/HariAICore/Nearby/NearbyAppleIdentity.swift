// Built by Hari - MIT License
#if canImport(Security) && canImport(Network)
import Foundation
import Security
import CryptoKit

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

public enum NearbyIdentityError: Error { case keygen(String), sign(String), cert, keychain(OSStatus) }

/// The self-signed TLS identity (RSA-2048 key + certificate). Kept in the Keychain so the fingerprint is stable.
public struct NearbyIdentity: @unchecked Sendable {
    public let secIdentity: SecIdentity
    public let certDER: Data
    public var fingerprint: String { nearbyFingerprint(ofDER: certDER) }
}

public enum NearbyIdentityStore {
    static let label = "HariAI Nearby"

    static func find() -> NearbyIdentity? {
        let q: [String: Any] = [kSecClass as String: kSecClassIdentity, kSecAttrLabel as String: label, kSecReturnRef as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let ref = out else { return nil }
        let id = ref as! SecIdentity
        var cert: SecCertificate?
        guard SecIdentityCopyCertificate(id, &cert) == errSecSuccess, let c = cert else { return nil }
        return NearbyIdentity(secIdentity: id, certDER: SecCertificateCopyData(c) as Data)
    }

    public static func loadOrCreate(now: Date = Date()) throws -> NearbyIdentity {
        if let id = find() { return id }
        var err: Unmanaged<CFError>?
        let attrs: [String: Any] = [kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits as String: 2048,
                                    kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrLabel as String: label]]
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &err) else { throw NearbyIdentityError.keygen(String(describing: err?.takeRetainedValue())) }
        guard let pub = SecKeyCopyPublicKey(key), let pkcs1 = SecKeyCopyExternalRepresentation(pub, &err) as Data? else { throw NearbyIdentityError.keygen("public key") }
        var serial = Data(count: 16)
        _ = serial.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        let tbs = NearbyCertificate.tbs(commonName: NearbyCertificate.randomCommonName(), serial: serial,
                                        notBefore: now.addingTimeInterval(-86400), notAfter: now.addingTimeInterval(3650 * 86400),
                                        spki: NearbyCertificate.spki(fromPKCS1: pkcs1))
        guard let sig = SecKeyCreateSignature(key, .rsaSignatureMessagePKCS1v15SHA256, tbs as CFData, &err) as Data? else { throw NearbyIdentityError.sign(String(describing: err?.takeRetainedValue())) }
        let der = NearbyCertificate.assemble(tbs: tbs, signature: sig)
        guard let cert = SecCertificateCreateWithData(nil, der as CFData) else { throw NearbyIdentityError.cert }
        let st = SecItemAdd([kSecClass as String: kSecClassCertificate, kSecValueRef as String: cert, kSecAttrLabel as String: label] as CFDictionary, nil)
        guard st == errSecSuccess || st == errSecDuplicateItem else { throw NearbyIdentityError.keychain(st) }
        guard let id = find() else { throw NearbyIdentityError.cert }
        return id
    }
}
#endif
