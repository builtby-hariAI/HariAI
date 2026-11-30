// Built by Hari - MIT License
import Foundation

/// Who Tailscale says is on the other end of a tailnet connection (`tailscale whois`).
public struct TailscaleNode: Sendable, Equatable {
    public var id: String      // stable node id
    public var name: String
    public var login: String?
    public init(id: String, name: String, login: String? = nil) { self.id = id; self.name = name; self.login = login }
}

public protocol TailscaleWhois: Sendable {
    /// nil when Tailscale cannot say (the hub then refuses the request).
    func whois(ip: String) async -> TailscaleNode?
}

public enum TailscaleWhoisParser {
    /// Parses `tailscale whois --json <ip>` (also the LocalAPI `/localapi/v0/whois?addr=` answer).
    public static func parse(_ json: JSONValue) -> TailscaleNode? {
        guard let n = json["Node"], let id = n["StableID"]?.string, !id.isEmpty else { return nil }
        let name = n["ComputedName"]?.string ?? n["Name"]?.string ?? "device"
        return TailscaleNode(id: id, name: name, login: json["UserProfile"]?["LoginName"]?.string)
    }
}

#if os(macOS)
/// Runs the `tailscale` command line tool. Needs no permission prompt; the Mac app only reads local state.
public struct CLITailscaleWhois: TailscaleWhois {
    public init() {}
    public func whois(ip: String) async -> TailscaleNode? {
        guard Tailscale.isTailscaleIP(ip) else { return nil }
        for path in Tailscale.candidates where FileManager.default.isExecutableFile(atPath: path) {
            if let (code, data) = try? await HostProcess.run(path, ["whois", "--json", ip]), code == 0,
               let json = try? JSONValue.parse(data) { return TailscaleWhoisParser.parse(json) }
        }
        return nil
    }
}
#endif

/// Commit-then-reveal pairing over HTTP, the same exchange as the sync protocol's `pair-commit`/`pair-r`/`pair-i`:
///  1. device: `commit` = SHA-256(ephI || nI)           hub: its ephemeral key + nonce
///  2. device: reveals ephI, nI (hub checks the commitment, so keys cannot be ground to force a code match)
///  3. both show the 6-digit SAS of the whole transcript; the hub person types the digits the phone shows (`approve`),
///     the phone person types the digits the hub shows (`confirm`). A man in the middle has different keys on each side,
///     so the digits differ. One attempt per window.
///  4. the device token is derived from the shared secret, so it never crosses the wire.
actor HubPairing {
    struct Window { var onCode: @Sendable (String) -> Void; var approve: @Sendable (String) async -> String?; var expires: Int }
    private struct Session {
        var commit: Data; var eph: SyncCrypto.Ephemeral; var nR: Data; var window: Window; var expires: Int
        var sas: String?; var secret: Data?; var transcript: Data?
    }
    private var window: Window?
    private var sessions: [String: Session] = [:]

    func open(onCode: @escaping @Sendable (String) -> Void, approve: @escaping @Sendable (String) async -> String?, expires: Int) {
        window = Window(onCode: onCode, approve: approve, expires: expires)
    }
    func close() { window = nil; sessions.removeAll() }
    func isOpen(now: Int) -> Bool { guard let w = window else { return false }; return now <= w.expires }

    func commit(_ c: Data, now: Int) -> (sid: String, eph: Data, n: Data)? {
        // A stranger's bad or late commit must not burn the window the person at the keyboard just opened:
        // only an expired window closes itself, and only a well-formed commit uses up the single attempt.
        guard let w = window else { return nil }
        if now > w.expires { window = nil; return nil }
        guard c.count == 32 else { return nil }
        window = nil   // one attempt per window
        let eph = SyncCrypto.Ephemeral(), nR = SyncCrypto.randomBytes(16)
        let sid = SyncCrypto.hex(SyncCrypto.randomBytes(8))
        sessions[sid] = Session(commit: c, eph: eph, nR: nR, window: w, expires: now + 120_000)
        return (sid, eph.pub, nR)
    }

    /// Checks the commitment and shows the digits on the hub.
    func reveal(sid: String, ephI: Data, nI: Data, now: Int) -> Bool {
        guard var s = sessions[sid], now <= s.expires, s.sas == nil, ephI.count == 32, nI.count == 16,
              SyncCrypto.safeEqual(SyncCrypto.sha256(ephI, nI), s.commit),
              let secret = try? SyncCrypto.dh(s.eph.privateKey, ephI) else { sessions[sid] = nil; return false }
        let t = ephI + nI + s.eph.pub + s.nR
        s.transcript = t; s.secret = secret; s.sas = SyncCrypto.sas(transcript: t)
        sessions[sid] = s
        s.window.onCode(s.sas!)
        return true
    }

    /// The phone's typed digits and the hub person's typed digits must both equal the SAS. Returns the derived token.
    func confirm(sid: String, typed: String, now: Int) async -> String? {
        guard let s = sessions.removeValue(forKey: sid), now <= s.expires, let sas = s.sas, let secret = s.secret, let t = s.transcript,
              SyncCrypto.safeEqual(Data(typed.filter { !$0.isWhitespace }.utf8), Data(sas.utf8)) else { return nil }
        guard let back = await s.window.approve(sas),
              SyncCrypto.safeEqual(Data(back.filter { !$0.isWhitespace }.utf8), Data(sas.utf8)) else { return nil }
        let key = SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8))
        return HubDeviceStore.base64url(key)
    }
}
