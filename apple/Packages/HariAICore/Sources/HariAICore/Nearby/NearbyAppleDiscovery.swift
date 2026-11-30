// Built by Hari - MIT License
#if canImport(Network) && canImport(Security)
import Foundation
import Network
import Darwin

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.
// iOS needs the com.apple.developer.networking.multicast entitlement and NSLocalNetworkUsageDescription (see the handoff doc).

/// Local IPv4 addresses of up, non-loopback interfaces (input to NearbyBind.chosen).
public func nearbyLocalIPv4Addresses() -> [String] {
    var out: [String] = []
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0, let first = head else { return [] }
    defer { freeifaddrs(head) }
    var p: UnsafeMutablePointer<ifaddrs>? = first
    while let i = p {
        let f = Int32(i.pointee.ifa_flags)
        if let sa = i.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET), f & IFF_UP != 0, f & IFF_LOOPBACK == 0 {
            var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { var a = $0.pointee.sin_addr; inet_ntop(AF_INET, &a, &buf, socklen_t(INET_ADDRSTRLEN)) }
            out.append(String(cString: buf))
        }
        p = i.pointee.ifa_next
    }
    return out
}

/// UDP multicast 224.0.0.167:53317: announce our info, listen for others. Runs only between start() and stop().
public final class NearbyMulticast: @unchecked Sendable {
    private var group: NWConnectionGroup?
    private let queue = DispatchQueue(label: "hari.nearby.multicast")
    private let getInfo: @Sendable () -> NearbyInfo
    private let onHeard: @Sendable (NearbyDiscovery.Heard) -> Void

    public init(getInfo: @escaping @Sendable () -> NearbyInfo, onHeard: @escaping @Sendable (NearbyDiscovery.Heard) -> Void) {
        self.getInfo = getInfo; self.onHeard = onHeard
    }

    public func start() throws {
        let mg = try NWMulticastGroup(for: [.hostPort(host: NWEndpoint.Host(NearbyProto.multicastAddress), port: NWEndpoint.Port(rawValue: UInt16(NearbyProto.defaultPort))!)])
        let params = NWParameters.udp
        params.allowLocalEndpointReuse = true
        let g = NWConnectionGroup(with: mg, using: params)
        g.setReceiveHandler(maximumMessageSize: 16 * 1024, rejectOversizedMessages: true) { [weak self] msg, content, _ in
            guard let self, let content, case .hostPort(let host, _)? = msg.remoteEndpoint else { return }
            let addr = "\(host)".split(separator: "%").first.map(String.init) ?? "\(host)"
            if let heard = NearbyDiscovery.decode(content, ownFingerprint: self.getInfo().fingerprint, from: addr) { self.onHeard(heard) }
        }
        g.start(queue: queue)
        group = g
    }

    /// announce: true asks receivers to answer (by HTTP register, or a multicast reply with announce false).
    public func announce(_ announce: Bool = true) {
        group?.send(content: NearbyDiscovery.encode(getInfo(), announce: announce)) { _ in }
    }

    public func stop() { group?.cancel(); group = nil }
}
#endif
