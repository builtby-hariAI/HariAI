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
    private let book = NearbyPeerBook()                  // by fingerprint, dedupes repeat sightings
    private let gate = NearbyRunGate()                   // prompts decline unless fully started
    private final class Relay: @unchecked Sendable { var fire: (@Sendable () -> Void)? }
    private let relay = Relay()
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
        let gate = self.gate, book = self.book, relay = self.relay
        var hooks = NearbyReceiverHooks(getInfo: { info }, onIncoming: { offer in await gate.ask(onIncoming, offer) })
        hooks.onReceived = onReceived; hooks.onProgress = onProgress; hooks.isTrusted = isTrusted
        // peers that register over HTTPS (the preferred discovery reply) or send an offer show up in the list, once per change
        hooks.onPeerSeen = { i, address in if book.note(i, address: address) { relay.fire?() } }
        receiver = NearbyReceiver(config: NearbyReceiverConfig(downloadsDir: downloadsDir, pin: thePin), hooks: hooks)
        transport = NearbyURLSessionTransport(identity: identity)
        self.myInfo = info
        relay.fire = { [weak self] in guard let self else { return }; self.onPeersChanged?(self.peers) }
    }
    private let myInfo: NearbyInfo
    public var fingerprint: String { identity.fingerprint }

    public var peers: [NearbyPeer] { book.all }
    private func add(_ p: NearbyPeer) {
        if book.note(p) { onPeersChanged?(peers) }
    }

    /// Starts the HTTPS listener(s) and waits until they are ready. On any failure everything is stopped and the error thrown.
    public func start() async throws {
        await stop()      // a clean slate, and the old server is fully down before the new one resumes the shared receiver
        let s = NearbyServer(identity: identity, receiver: receiver)
        server = s
        do { try await s.start(addresses: nearbyLocalIPv4Addresses()) } catch { await stop(); throw error }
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
        gate.set(true)      // only now may offers reach the owner
    }

    public func stop() async {
        gate.set(false)
        multicast?.stop(); multicast = nil
        let old = server; server = nil
        await old?.stopAndWait()
    }

    public func refresh() { multicast?.announce(true) }

    /// Add a typed "host[:port]" by registering with it. The fingerprint is learnt from the answer.
    public func addPeer(address: String) async throws -> NearbyPeer? {
        guard let a = NearbyAddress.parse(address) else { throw NearbyError.badAddress(address) }
        let probe = NearbyPeer(info: NearbyInfo(alias: "?", fingerprint: "0", port: a.port), address: a.host, port: a.port, verifyFingerprint: false)
        let r = try await transport.request(to: probe, method: "POST", pathAndQuery: "\(NearbyProto.api)/register", body: myInfo.json())
        guard r.status == 200, let info = NearbyInfo.parse(r.json) else { return nil }
        let p = NearbyPeer(info: info, address: a.host, port: a.port)
        add(p); return p
    }

    public func send(_ items: [NearbyFileSource], to peer: NearbyPeer, pin: String? = nil,
                     onProgress: @escaping @Sendable (NearbyProgress) -> Void = { _ in }) async throws -> NearbySendResult {
        try await NearbySender(transport: transport, myInfo: myInfo).send(items, to: peer, pin: pin, onProgress: onProgress)
    }
}
#endif
