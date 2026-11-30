// Built by Hari - MIT License
import Foundation
import Network

public struct TailscaleDevice: Equatable, Sendable {
    public var name: String
    public var dnsName: String
    public var ip: String
}

public struct TailscaleStatus: Equatable, Sendable {
    public var running: Bool
    public var selfDevice: TailscaleDevice?
    public var peers: [TailscaleDevice]
}

/// Reads `tailscale status --json` (macOS only; iOS lets the person type a device name instead).
public enum Tailscale {
    /// 100.64.0.0/10, the range Tailscale uses for IPv4.
    public static func isTailscaleIP(_ ip: String) -> Bool {
        let p = ip.split(separator: ".").compactMap { Int($0) }
        return p.count == 4 && p[0] == 100 && (64...127).contains(p[1]) && p.allSatisfy { (0...255).contains($0) }
    }

    private static func pickIP(_ v: JSONValue?) -> String? {
        (v?.array ?? []).compactMap { $0.string }.first(where: isTailscaleIP)
    }

    private static func shortName(_ n: JSONValue) -> String {
        if let h = n["HostName"]?.string, !h.isEmpty { return h }
        let dns = n["DNSName"]?.string ?? ""
        let first = dns.split(separator: ".").first.map(String.init) ?? ""
        return first.isEmpty ? "device" : first
    }

    private static func device(_ n: JSONValue, ip: String) -> TailscaleDevice {
        var dns = n["DNSName"]?.string ?? ""
        if dns.hasSuffix(".") { dns.removeLast() }
        return TailscaleDevice(name: shortName(n), dnsName: dns, ip: ip)
    }

    /// Only the person's own online devices (same Tailscale user). Pairing is still needed on top.
    public static func parse(_ json: JSONValue) -> TailscaleStatus {
        guard let me = json["Self"], me.object != nil else { return TailscaleStatus(running: false, selfDevice: nil, peers: []) }
        let running = json["BackendState"]?.string.map { $0 == "Running" } ?? true
        let selfIP = pickIP(me["TailscaleIPs"])
        var peers: [TailscaleDevice] = []
        for (_, p) in json["Peer"]?.object ?? [:] {
            guard p["Online"]?.bool == true, let ip = pickIP(p["TailscaleIPs"]) else { continue }
            if let uid = me["UserID"], p["UserID"] != uid { continue }
            peers.append(device(p, ip: ip))
        }
        peers.sort { $0.name.localizedCompare($1.name) == .orderedAscending }
        return TailscaleStatus(running: running, selfDevice: selfIP.map { device(me, ip: $0) }, peers: peers)
    }

    #if os(macOS)
    public static let candidates = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]

    public static func status() async throws -> TailscaleStatus {
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            if let (code, data) = try? await HostProcess.run(path, ["status", "--json"]), code == 0,
               let json = try? JSONValue.parse(data) {
                return parse(json)
            }
        }
        throw SyncError.tailscaleNotRunning
    }
    #endif
}
