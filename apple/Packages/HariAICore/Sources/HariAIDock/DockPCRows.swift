// Built by Hari - MIT License
import Foundation
import HariAICore

/// One PC line on the idle screen. The rules (packet section 2): never show 0 or an invented number;
/// offline, stale, asleep and "sharing off" are said in words; a PC with no snapshot shows dashes.
public struct DockPCRow: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    /// "PC offline", "Stale", "PC asleep", "Connecting", "Stats sharing off" (see DockStrings); nil while live.
    public var status: String?
    /// "CPU 34% · GPU 72% · RAM 21.4/32 GB" (dashes for unknown). nil when stats sharing is off: nothing to show.
    public var numbers: String?
    /// True for anything but live: the view draws the last numbers faded.
    public var dimmed: Bool
    /// Game badge. Only trusted while the feed is live (an old snapshot must not claim the PC is gaming).
    public var gaming: Bool
    /// The whole row as one string: name, game badge, status, numbers.
    public var line: String {
        var parts = [name]
        if gaming { parts.append(DockStrings.gameBadge) }
        if let s = status { parts.append(s) }
        if let n = numbers { parts.append(n) }
        return parts.joined(separator: DockStrings.separator)
    }
}

public enum DockPCRows {
    public static func status(_ link: DockLink) -> String? {
        switch link {
        case .live: return nil
        case .connecting: return DockStrings.connecting
        case .stale: return DockStrings.stale
        case .offline: return DockStrings.pcOffline
        case .asleep: return DockStrings.pcAsleep
        case .unavailable: return DockStrings.statsSharingOff
        }
    }

    public static func build(_ pcs: [DockPCStats], now: Date, settings: DockSettings) -> [DockPCRow] {
        pcs.sorted { ($0.name.lowercased(), $0.deviceID) < ($1.name.lowercased(), $1.deviceID) }
            .prefix(settings.maxPCs)
            .map { pc in
                let link = DockIdleBuilder.effectiveLink(pc, now: now, settings: settings)
                return DockPCRow(id: pc.deviceID,
                                 name: DockFormat.truncated(pc.name.isEmpty ? DockStrings.defaultPCName : pc.name, max: 16),
                                 status: status(link),
                                 numbers: link == .unavailable ? nil : DockFormat.pcLine(pc),
                                 dimmed: link != .live,
                                 gaming: link == .live && (pc.gaming ?? false))
            }
    }

    /// "CPU 12% · 48 °C · RAM 9.1/16 GB"; dashes when a sensor is unavailable.
    public static func macText(_ s: DockMacStats?) -> String { DockFormat.macLine(s) }
}
