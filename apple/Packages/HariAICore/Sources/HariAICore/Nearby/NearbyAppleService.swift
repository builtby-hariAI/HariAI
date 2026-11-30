// Built by Hari - MIT License
#if canImport(Network) && canImport(Security)
import Foundation

// APPLE ONLY, not compiled on Windows: the Mac must build and run this.

/// Ties the pieces together: identity, receiver, HTTPS server, multicast discovery, sender.
/// Starts only on start(); stop() closes the listeners, the multicast group and any open sessions. No autostart.
public final class NearbyService: @unchecked Sendable {
    public let alias: String
    public private(set) var pin: String?
    public let downloadsDir: URL
    private let identity: NearbyIdentity
    private let receiver: NearbyReceiver
    private let transport: NearbyURLSessionTransport
    private var server: NearbyServer?
    private var multicast: NearbyMulticast?
    private let lock = NSLock()
    private var peerMap: [String: NearbyPeer] = [:]     // by fingerprint
    public var onPeersChanged: (@Sendable ([NearbyPeer]) -> Void)?

    /// `onIncoming` is the accept prompt (decline on no answer). `pin: nil` generates a random 6-digit PIN; pass "" to turn the PIN off.
    public init(alias: String, downloadsDir: URL, pin: String? = nil, deviceType: String = "mobile", deviceModel: String? = nil,
                onIncoming: @escaping @Sendable (NearbyOffer) async -> NearbyVerdict,
                onReceived: @escaping @Sendable (String, String, [URL]) -> Void = { _, _, _ in },
                onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in },
                isTrusted: @escaping @Sendable (String) -> Bool = { _ in false }) throws {
        self.alias = alias; self.downloadsDir = downloadsDir
        identity = try NearbyIdentityStore.loadOrCreate()
        let thePin = pin == nil ? NearbyPIN.generate() : (pin!.isEmpty ? nil : pin)
        self.pin = thePin
        let info = NearbyInfo(alias: alias, fingerprint: identity.fingerprint, port: NearbyProto.defaultPort, deviceModel: deviceModel, deviceType: deviceType)
        var hooks = NearbyReceiverHooks(getInfo: { info }, onIncoming: onIncoming)
        hooks.onReceived = onReceived; hooks.onProgress = onProgress; hooks.isTrusted = isTrusted
        receiver = NearbyReceiver(config: NearbyReceiverConfig(downloadsDir: downloadsDir, pin: thePin), hooks: hooks)
        transport = NearbyURLSessionTransport(identity: identity)
        self.myInfo = info
    }
    private let myInfo: NearbyInfo
    public var fingerprint: String { identity.fingerprint }

    public var peers: [NearbyPeer] { lock.lock(); defer { lock.unlock() }; return Array(peerMap.values) }
    private func add(_ p: NearbyPeer) {
        lock.lock(); peerMap[p.fingerprint] = p; lock.unlock()
        onPeersChanged?(peers)
    }

    public func start() throws {
        let s = NearbyServer(identity: identity, receiver: receiver)
        try s.start(addresses: nearbyLocalIPv4Addresses())
        server = s
        let m = NearbyMulticast(getInfo: { [myInfo] in myInfo }, onHeard: { [weak self] heard in
            guard let self else { return }
            self.add(heard.peer)
            if heard.replyNeeded {
                // Preferred reply: HTTP register to the announcer. Fallback: multicast reply with announce:false.
                Task {
                    var p = heard.peer; p.verifyFingerprint = true
                    let r = try? await self.transport.request(to: p, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: self.myInfo.json())
                    if r?.status != 200 { self.multicast?.announce(false) }
                }
            }
        })
        try? m.start()     // no LAN multicast (or no entitlement): typed addresses still work
        m.announce(true)
        multicast = m
    }

    public func stop() {
        multicast?.stop(); multicast = nil
        server?.stop(); server = nil
    }

    public func refresh() { multicast?.announce(true) }

    /// Add a typed "host[:port]" by registering with it. The fingerprint is learnt from the answer.
    public func addPeer(address: String) async throws -> NearbyPeer? {
        let parts = address.split(separator: ":", maxSplits: 1).map(String.init)
        let port = parts.count > 1 ? Int(parts[1]) ?? NearbyProto.defaultPort : NearbyProto.defaultPort
        let probe = NearbyPeer(info: NearbyInfo(alias: "?", fingerprint: "0", port: port), address: parts[0], port: port, verifyFingerprint: false)
        let r = try await transport.request(to: probe, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: myInfo.json())
        guard r.status == 200, let info = NearbyInfo.parse(r.json) else { return nil }
        let p = NearbyPeer(info: info, address: parts[0], port: port)
        add(p); return p
    }

    public func send(_ items: [NearbyFileSource], to peer: NearbyPeer, pin: String? = nil,
                     onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in }) async throws -> NearbySendResult {
        try await NearbySender(transport: transport, myInfo: myInfo).send(items, to: peer, pin: pin, onProgress: onProgress)
    }
}
#endif
