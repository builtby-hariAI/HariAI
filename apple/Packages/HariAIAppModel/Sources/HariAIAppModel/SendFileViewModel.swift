// Built by Hari - MIT License
import Foundation

public struct OutgoingFile: Equatable, Identifiable, Sendable {
    public var id: String { url.path }
    public var url: URL
    public var sizeBytes: Int64
    /// Basename only. Folders and paths never leave the phone.
    public var name: String { url.lastPathComponent }
    public init(url: URL, sizeBytes: Int64) { self.url = url; self.sizeBytes = sizeBytes }
}

public struct NearbyPeerInfo: Equatable, Identifiable, Sendable {
    public enum Transport: String, Sendable { case localSend, taildrop }
    public var id: String
    public var name: String
    public var transport: Transport
    public init(id: String, name: String, transport: Transport) { self.id = id; self.name = name; self.transport = transport }
}

public enum NearbyProgress: Equatable, Sendable {
    case waitingForAccept        // the receiver is asked each time
    case sending(fraction: Double)
    case done
    case declined
}

public enum NearbyError: Error, Equatable, Sendable { case unavailable, failed(String) }

/// The Nearby / Taildrop interface (spec/nearby.md). The real implementation arrives with the Nearby module
/// (LocalSend v2 over HTTPS, plus `tailscale file cp` style Taildrop). Until it lands, `StubNearbySender` keeps the screen honest.
public protocol NearbySending: Sendable {
    var isAvailable: Bool { get }
    func peers() async -> [NearbyPeerInfo]
    func send(_ files: [OutgoingFile], to peer: NearbyPeerInfo) -> AsyncThrowingStream<NearbyProgress, Error>
}

public struct StubNearbySender: NearbySending {
    public init() {}
    public var isAvailable: Bool { false }
    public func peers() async -> [NearbyPeerInfo] { [] }
    public func send(_ files: [OutgoingFile], to peer: NearbyPeerInfo) -> AsyncThrowingStream<NearbyProgress, Error> {
        AsyncThrowingStream { $0.finish(throwing: NearbyError.unavailable) }
    }
}

@MainActor
public final class SendFileViewModel: ViewModel {
    // Same limits as spec/nearby.md, so the phone never starts a send the receiver would refuse.
    public static let maxFiles = 500
    public static let maxFileBytes: Int64 = 4 * 1000 * 1000 * 1000
    public static let maxTotalBytes: Int64 = 16 * 1000 * 1000 * 1000

    public private(set) var files: [OutgoingFile] = [] { willSet { changed() } }
    public private(set) var peers: [NearbyPeerInfo] = [] { willSet { changed() } }
    public var selectedPeerID: String? { willSet { changed() } }
    public private(set) var progress: NearbyProgress? { willSet { changed() } }
    public private(set) var message: String? { willSet { changed() } }
    public private(set) var isSending = false { willSet { changed() } }

    private let sender: NearbySending
    private var task: Task<Void, Never>?

    public init(sender: NearbySending) { self.sender = sender; super.init() }

    public var isAvailable: Bool { sender.isAvailable }
    public var totalBytes: Int64 { files.reduce(0) { $0 + $1.sizeBytes } }
    public var totalText: String { "\(files.count) file\(files.count == 1 ? "" : "s"), \(Format.bytes(totalBytes))" }
    public var selectedPeer: NearbyPeerInfo? { peers.first { $0.id == selectedPeerID } }
    public var canSend: Bool { sender.isAvailable && !isSending && !files.isEmpty && selectedPeer != nil }

    public func refreshPeers() async {
        peers = await sender.peers()
        if selectedPeer == nil { selectedPeerID = peers.first?.id }
    }

    /// Add files from the picker, the share sheet or "Open in". Returns how many were refused.
    @discardableResult
    public func add(_ new: [OutgoingFile]) -> Int {
        var list = files
        var refused = 0
        for f in new {
            if list.contains(where: { $0.id == f.id }) { continue }
            if f.sizeBytes > Self.maxFileBytes || list.count >= Self.maxFiles || totalOf(list) + f.sizeBytes > Self.maxTotalBytes {
                refused += 1
                continue
            }
            list.append(f)
        }
        files = list
        message = refused > 0 ? "\(refused) file\(refused == 1 ? " was" : "s were") too big or too many to send." : nil
        return refused
    }

    private func totalOf(_ list: [OutgoingFile]) -> Int64 { list.reduce(0) { $0 + $1.sizeBytes } }

    public func remove(_ id: String) { files.removeAll { $0.id == id } }

    public func clear() { task?.cancel(); files = []; progress = nil; message = nil }

    @discardableResult
    public func send() -> Task<Void, Never>? {
        guard canSend, let peer = selectedPeer else {
            if !sender.isAvailable { message = "Sending to nearby devices is not set up in this build yet." }
            return nil
        }
        isSending = true
        progress = .waitingForAccept
        message = nil
        let batch = files
        let s = sender
        let t = Task { [weak self] in
            do {
                for try await p in s.send(batch, to: peer) {
                    self?.progress = p
                    if p == .done { self?.message = "Sent to \(peer.name)."; self?.files = [] }
                    if p == .declined { self?.message = "\(peer.name) said no. Nothing was sent." }
                }
            } catch {
                self?.message = (error as? NearbyError) == .unavailable
                    ? "Sending to nearby devices is not set up in this build yet."
                    : "Could not send to \(peer.name). Is it on, awake and on Tailscale?"
                self?.progress = nil
            }
            self?.isSending = false
            self?.task = nil
        }
        task = t
        return t
    }

    public func cancel() { task?.cancel() }
}
