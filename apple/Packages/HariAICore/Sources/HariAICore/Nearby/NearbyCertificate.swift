// Built by Hari - MIT License
import Foundation

/// Hand-written DER for the self-signed certificate (v3, RSA-2048, sha256WithRSAEncryption), same layout as the Node
/// package. Portable: the RSA key and signature come from Security on Apple (see NearbyIdentity.swift).
/// The LocalSend fingerprint in HTTPS mode is the SHA-256 of the DER certificate.
public enum NearbyCertificate {
    static func len(_ n: Int) -> [UInt8] {
        if n < 128 { return [UInt8(n)] }
        var b: [UInt8] = []; var x = n
        while x > 0 { b.insert(UInt8(x & 255), at: 0); x >>= 8 }
        return [UInt8(0x80 | b.count)] + b
    }
    static func tlv(_ tag: UInt8, _ parts: [UInt8]...) -> [UInt8] { let body = parts.flatMap { $0 }; return [tag] + len(body.count) + body }
    static func seq(_ p: [UInt8]...) -> [UInt8] { tlv(0x30, p.flatMap { $0 }) }
    static func set(_ p: [UInt8]...) -> [UInt8] { tlv(0x31, p.flatMap { $0 }) }
    static func oid(_ s: String) -> [UInt8] {
        let n = s.split(separator: ".").map { Int($0)! }
        var out = [UInt8(n[0] * 40 + n[1])]
        for v in n.dropFirst(2) {
            var t = [UInt8(v & 127)]; var x = v >> 7
            while x > 0 { t.insert(UInt8((x & 127) | 128), at: 0); x >>= 7 }
            out += t
        }
        return tlv(0x06, out)
    }
    static func utcTime(_ d: Date) -> [UInt8] {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let c = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: d)
        func p(_ x: Int) -> String { x < 10 ? "0\(x)" : "\(x)" }
        return tlv(0x17, Array("\(p(c.year! % 100))\(p(c.month!))\(p(c.day!))\(p(c.hour!))\(p(c.minute!))\(p(c.second!))Z".utf8))
    }
    static let sha256RSA = seq(oid("1.2.840.113549.1.1.11"), [0x05, 0x00])

    /// SubjectPublicKeyInfo around a PKCS#1 RSAPublicKey (what SecKeyCopyExternalRepresentation returns for an RSA public key).
    public static func spki(fromPKCS1 pkcs1: Data) -> Data {
        Data(seq(seq(oid("1.2.840.113549.1.1.1"), [0x05, 0x00]), tlv(0x03, [0], [UInt8](pkcs1))))
    }

    /// The to-be-signed part. `serial` is 16 random bytes; the first byte is forced positive and non-zero.
    public static func tbs(commonName: String, serial: Data, notBefore: Date, notAfter: Date, spki: Data) -> Data {
        var ser = [UInt8](serial); if ser.isEmpty { ser = [1] }
        ser[0] &= 0x7f; ser[0] |= 0x01
        let name = seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Array(commonName.utf8)))))
        return Data(seq(tlv(0xa0, tlv(0x02, [2])), tlv(0x02, ser), sha256RSA, name,
                        seq(utcTime(notBefore), utcTime(notAfter)), name, [UInt8](spki)))
    }

    public static func assemble(tbs: Data, signature: Data) -> Data {
        Data(seq([UInt8](tbs), sha256RSA, tlv(0x03, [0], [UInt8](signature))))
    }

    /// Subject for a new identity: random, no personal data.
    public static func randomCommonName() -> String { "Nearby " + NearbyProto.randomId(bytes: 4) }
}
