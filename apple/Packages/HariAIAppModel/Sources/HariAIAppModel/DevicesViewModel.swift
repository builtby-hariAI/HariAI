// Built by Hari - MIT License
import Foundation
import HariAICore

// MARK: seams

/// Pairing and syncing with the user's own devices. Production wraps `SyncService`; tests use a fake.
public protocol DeviceService: Sendable {
    var isEnabled: Bool { get async }
    func setEnabled(_ on: Bool) async
    func peers() async -> [PeerRecord]
    /// Join a device that is showing a 6-digit code.
    func pair(host: String, code: String) async throws -> PeerRecord
    func unpair(_ id: String) async
    func sync(peerID: String) async throws -> SyncService.Summary
}

/// What a PC or Mac reports about itself (PC Manager / HariAI on the hub).
public struct HubStats: Equatable, Sendable {
    public var cpuTempC: Double?
    public var gpuTempC: Double?
    public var cpuLoadPercent: Double?
    public var ramUsedPercent: Double?
    /// nil when the hub did not say: the screen shows a dash and disables the switch, never a made-up "off".
    public var gameMode: Bool?
    /// Names the hub allows to be opened remotely (its own allow-list). The phone never invents app names.
    public var openableApps: [String]
    public init(cpuTempC: Double? = nil, gpuTempC: Double? = nil, cpuLoadPercent: Double? = nil, ramUsedPercent: Double? = nil,
                gameMode: Bool? = nil, openableApps: [String] = []) {
        self.cpuTempC = cpuTempC; self.gpuTempC = gpuTempC; self.cpuLoadPercent = cpuLoadPercent
        self.ramUsedPercent = ramUsedPercent; self.gameMode = gameMode; self.openableApps = openableApps
    }
}

public enum HubControlFailure: Error, Equatable, Sendable {
    case unreachable
    case notPaired            // 401: the hub does not know this phone's token
    case noControlToken       // this phone has no hub token yet (it paired for sync only)
    case peerMismatch         // 403 peer_mismatch: Tailscale says the caller is not the device that paired
    case unsupported          // an older hub without the control endpoints
    case refused(String)
}

/// The hub's control API (paired devices only, over Tailscale). The endpoints are a spec addition, see docs/handoff/ios-app.md.
public struct HubCaps: Equatable, Sendable {
    public var controlSupported: Bool
    public var gameMode: Bool?
    public init(controlSupported: Bool, gameMode: Bool? = nil) { self.controlSupported = controlSupported; self.gameMode = gameMode }
}

public protocol HubControl: Sendable {
    /// `GET /api/caps`, called before the control buttons are shown. A hub without the `control` block is "needs a newer HariAI".
    func capabilities(peerID: String) async throws -> HubCaps
    func stats(peerID: String) async throws -> HubStats
    func setGameMode(peerID: String, on: Bool) async throws -> Bool
    func openApp(peerID: String, name: String) async throws
}

extension HubControl {
    public func capabilities(peerID: String) async throws -> HubCaps { HubCaps(controlSupported: true) }
}

// MARK: pairing input rules

public enum PairInput {
    /// "123 456" and "123-456" are fine. Returns nil unless exactly six digits remain.
    public static func normalizedCode(_ raw: String) -> String? {
        let digits = raw.filter { $0.isASCII && $0.isNumber }
        let extra = raw.filter { !($0.isASCII && $0.isNumber) && !" -".contains($0) }
        return digits.count == 6 && extra.isEmpty ? digits : nil
    }

    /// A Tailscale name or address: letters, digits, dot, dash, underscore, colon (IPv6); at most 253 characters. No scheme, path or spaces.
    public static func cleanHost(_ raw: String) -> String? {
        let h = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty, h.count <= 253 else { return nil }
        let ok = h.allSatisfy { ($0.isASCII && ($0.isLetter || $0.isNumber)) || ".-_:".contains($0) }
        return ok ? h : nil
    }
}

public struct DeviceRow: Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var roleText: String
    public var lastSyncText: String
    public var canServeBrain: Bool
}

public struct StatTile: Equatable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var value: String
    public var level: TempLevel
}

/// Pairs this phone with a hub's HTTP control API (the bearer token for /api/*). Two steps, like the sync pairing:
/// `begin` returns the 6 digits to show on the phone; `finish` takes the digits the hub shows.
public protocol HubControlPairing: Sendable {
    func begin(peerID: String) async throws -> String
    func finish(peerID: String, typed: String) async throws
}

@MainActor
public final class DevicesViewModel: ViewModel {
    public private(set) var devicesOn = false { willSet { changed() } }
    public private(set) var peers: [PeerRecord] = [] { willSet { changed() } }
    public var selectedPeerID: String? { willSet { changed() } }
    public var host = "" { willSet { changed() } }
    public var code = "" { willSet { changed() } }
    public private(set) var status = "" { willSet { changed() } }
    public private(set) var isPairing = false { willSet { changed() } }
    public private(set) var stats: HubStats? { willSet { changed() } }
    public private(set) var statsError: String? { willSet { changed() } }
    public private(set) var gameModeBusy = false { willSet { changed() } }
    public private(set) var lastStatsAt: Date? { willSet { changed() } }

    /// Set while a control pairing waits for the hub's digits: show these on the phone and ask for the hub's.
    public private(set) var controlDigits: String? { willSet { changed() } }
    public var controlTyped = "" { willSet { changed() } }
    public private(set) var isControlPairing = false { willSet { changed() } }

    private let service: DeviceService
    private let control: HubControl
    private let controlPairing: HubControlPairing?
    private let now: @Sendable () -> Date
    /// The "LAN fallback" setting; read each time so a change applies at once. Off by default.
    private let allowLAN: () -> Bool

    public init(service: DeviceService, control: HubControl, controlPairing: HubControlPairing? = nil,
                allowLAN: @escaping () -> Bool = { false },
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.service = service; self.control = control; self.controlPairing = controlPairing; self.now = now; self.allowLAN = allowLAN
        super.init()
    }

    /// True when the status error means this phone has no hub token yet: the screen offers "Set up control".
    public var needsControlSetup: Bool { statsError == Self.controlMessage(HubControlFailure.noControlToken, peer: selectedPeer?.name) && controlPairing != nil }

    // MARK: control pairing (hub bearer token)

    public func beginControlPairing() async {
        guard let id = selectedPeerID, let pairing = controlPairing, !isControlPairing else { return }
        isControlPairing = true
        controlTyped = ""
        do {
            controlDigits = try await pairing.begin(peerID: id)
            status = "Type these digits on \(selectedPeer?.name ?? "the computer"), then type the digits it shows here."
        } catch {
            isControlPairing = false
            controlDigits = nil
            status = Self.controlPairingMessage(error, peer: selectedPeer?.name)
        }
    }

    public func finishControlPairing() async {
        guard let id = selectedPeerID, let pairing = controlPairing, isControlPairing, controlDigits != nil,
              let typed = PairInput.normalizedCode(controlTyped) else { status = "The code is 6 digits."; return }
        do {
            try await pairing.finish(peerID: id, typed: typed)
            status = "Control is set up for \(selectedPeer?.name ?? "that computer")."
            statsError = nil
            controlDigits = nil; controlTyped = ""; isControlPairing = false
            await refreshStats()
        } catch {
            controlDigits = nil; controlTyped = ""; isControlPairing = false     // the digits are single use
            status = Self.controlPairingMessage(error, peer: selectedPeer?.name)
        }
    }

    public func cancelControlPairing() { controlDigits = nil; controlTyped = ""; isControlPairing = false }

    static func controlPairingMessage(_ error: Error, peer: String?) -> String {
        let who = peer ?? "the computer"
        switch error as? HubPairingError {
        case .unreachable?: return "I could not reach \(who). Is it on, with HariAI open, and on Tailscale?"
        case .closed?: return "\(who) is not waiting to pair. On it, open Devices and choose Pair a device first."
        case .wrongDigits?: return "The digits did not match. Try again."
        case .tooManyTries?: return "Too many tries. Wait a minute and try again."
        case .notThisDevice?: return "This device isn't the paired one: Tailscale does not name this phone to \(who)."
        default: return "That did not work. Try again."
        }
    }

    private var hostAllowed: Bool {
        guard let h = PairInput.cleanHost(host) else { return false }
        return HubHostPolicy.isAllowed(h, lanFallback: allowLAN())
    }

    public var canPair: Bool { devicesOn && !isPairing && hostAllowed && PairInput.normalizedCode(code) != nil }

    public var rows: [DeviceRow] {
        let t = now()
        return peers.map {
            DeviceRow(id: $0.id, name: $0.name,
                      roleText: $0.role == .hub ? "Hub" : ($0.role == .satellite ? "Satellite" : "Device"),
                      lastSyncText: "Synced " + Format.ago(fromISO: $0.lastSync, to: t),
                      canServeBrain: $0.caps.contains("model") || $0.role == .hub)
        }
    }

    public var selectedPeer: PeerRecord? { peers.first { $0.id == selectedPeerID } }

    public var tiles: [StatTile] {
        guard let s = stats else { return [] }
        return [
            StatTile(id: "cpu", label: "CPU temp", value: Format.temperature(s.cpuTempC), level: Format.tempLevel(s.cpuTempC)),
            StatTile(id: "gpu", label: "GPU temp", value: Format.temperature(s.gpuTempC), level: Format.tempLevel(s.gpuTempC)),
            StatTile(id: "load", label: "CPU load", value: Format.percent(s.cpuLoadPercent), level: .unknown),
            StatTile(id: "ram", label: "Memory", value: Format.percent(s.ramUsedPercent), level: .unknown),
        ]
    }

    // MARK: lifecycle

    public func load() async {
        devicesOn = await service.isEnabled
        peers = await service.peers()
        if selectedPeer == nil { selectedPeerID = peers.first(where: { $0.role == .hub })?.id ?? peers.first?.id }
    }

    public func setDevices(_ on: Bool) async {
        await service.setEnabled(on)
        await load()
        if !on { stats = nil; statsError = nil }
        status = on ? "Devices are on. Pair with your Mac or PC to use its AI." : ""
    }

    // MARK: pairing

    public func pair() async {
        guard let h = PairInput.cleanHost(host) else { status = "Type the name of your Mac or PC (as Tailscale shows it)."; return }
        guard HubHostPolicy.isAllowed(h, lanFallback: allowLAN()) else {
            status = "Use the Tailscale name (ending in .ts.net) or address of your computer. Turn on LAN fallback in Settings to use a home-network address."
            return
        }
        guard let c = PairInput.normalizedCode(code) else { status = "The code is 6 digits."; return }
        guard devicesOn, !isPairing else { return }
        isPairing = true
        status = "Pairing..."
        defer { isPairing = false }
        do {
            let peer = try await service.pair(host: h, code: c)
            code = ""
            host = ""
            status = "Paired with \(peer.name)."
            await load()
            selectedPeerID = peer.id
        } catch {
            code = ""      // a code is single use; never keep a failed one around
            status = Format.friendly(sync: error, peer: h)
        }
    }

    public func unpair(_ id: String) async {
        await service.unpair(id)
        if selectedPeerID == id { stats = nil; selectedPeerID = nil }
        await load()
        status = "Unpaired. That device can no longer reach this phone."
    }

    public func syncNow(_ id: String) async {
        let name = peers.first { $0.id == id }?.name ?? "the other device"
        do {
            let s = try await service.sync(peerID: id)
            status = "Synced with \(name). Notes updated: \(s.notesUpdated). Conflicts: \(s.conflicts)."
        } catch {
            status = Format.friendly(sync: error, peer: name)
        }
        await load()
    }

    // MARK: control (stats, Game Mode, open apps)

    public func refreshStats() async {
        guard let id = selectedPeerID else { stats = nil; return }
        do {
            let caps = try await control.capabilities(peerID: id)
            guard caps.controlSupported else { throw HubControlFailure.unsupported }
            let fresh = try await control.stats(peerID: id)
            guard selectedPeerID == id else { return }        // the person moved on while we waited: drop the late answer
            stats = fresh
            statsError = nil
            lastStatsAt = now()
        } catch is CancellationError {
            return                                              // the screen went away: not an error
        } catch {
            guard selectedPeerID == id else { return }
            // Old numbers must not look live: after a failure the tiles show dashes, not the last good values.
            stats = nil
            statsError = Self.controlMessage(error, peer: selectedPeer?.name)
        }
    }

    /// Flip Game Mode on the hub. The switch shows the hub's answer, never a guess.
    public func setGameMode(_ on: Bool) async {
        guard let id = selectedPeerID, !gameModeBusy else { return }
        gameModeBusy = true
        defer { gameModeBusy = false }
        do {
            let actual = try await control.setGameMode(peerID: id, on: on)
            guard selectedPeerID == id else { return }
            var s = stats ?? HubStats()
            s.gameMode = actual
            stats = s
            statsError = nil
            status = actual ? "Game Mode is on. The AI is unloaded." : "Game Mode is off."
        } catch is CancellationError {
            return
        } catch {
            guard selectedPeerID == id else { return }
            statsError = Self.controlMessage(error, peer: selectedPeer?.name)
        }
    }

    public func openApp(_ name: String) async {
        guard let id = selectedPeerID else { return }
        guard stats?.openableApps.contains(name) == true else { statsError = "\(name) is not on the allowed list of that computer."; return }
        do {
            try await control.openApp(peerID: id, name: name)
            status = "Opening \(name) on \(selectedPeer?.name ?? "your computer")."
        } catch is CancellationError {
            return
        } catch {
            guard selectedPeerID == id else { return }
            statsError = Self.controlMessage(error, peer: selectedPeer?.name)
        }
    }

    static func controlMessage(_ error: Error, peer: String?) -> String {
        let who = peer ?? "your computer"
        switch error as? HubControlFailure {
        case .unreachable?: return "I could not reach \(who). Is it on, with HariAI open, and on Tailscale?"
        case .notPaired?: return "\(who) does not know this phone any more. Unpair it and pair again."
        case .noControlToken?: return "This phone has not been set up to control \(who) yet. Pair it again to add that."
        case .peerMismatch?: return "This device isn't the paired one: Tailscale says the phone calling \(who) is not the one that paired. Unpair it here and pair again."
        case .unsupported?: return "\(who) needs a newer HariAI to be controlled from the phone."
        case .refused(let why)?: return "\(who) said no (\(why))."
        default: return "That did not work. Try again."
        }
    }
}
