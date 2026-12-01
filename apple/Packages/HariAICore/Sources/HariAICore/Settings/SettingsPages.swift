// Built by Hari - MIT License
import Foundation

/// Which device family the settings screen is on. Some controls only exist on the Mac.
public enum SettingsPlatform: Sendable { case mac, ios }

/// One control in the settings panel. `rows` is how much vertical room it needs, in panel rows.
public enum SettingsControl: Hashable, Sendable {
    case assistantName
    case personality
    case personaNotes
    case routeMode
    case useClaudeCLI
    case useClaudeAPI
    case apiKey
    case ollamaURL
    case ollamaModel
    case dryRun
    case undoLast
    case allowedShortcuts
    case devicesEnabled
    case lanMode
    case syncStatus
    case peer(Int)
    case showPairingCode
    case pairWithDevice
    case dataNote
    case showDataFolder

    public var rows: Int {
        switch self {
        case .personaNotes, .syncStatus, .dataNote: return 2
        case .apiKey, .allowedShortcuts, .ollamaURL: return 2
        case .showPairingCode: return 2
        case .pairWithDevice: return 3
        case .lanMode: return 2   // toggle plus its one-line note
        default: return 1
        }
    }
}

public enum SettingsTopicID: String, CaseIterable, Sendable {
    case assistantName, personality, brain, claudeCode, claudeKey, localModel
    case safety, shortcuts, devices, pairedDevices, pairing, data
}

public struct SettingsTopic: Equatable, Sendable {
    public let id: SettingsTopicID
    public let title: String
    /// SF Symbol name (thin line icon).
    public let symbol: String
}

public enum SettingsLayout {
    /// Rows of controls that fit in the bottom panel.
    public static func panelCapacity(_ platform: SettingsPlatform) -> Int { platform == .mac ? 6 : 5 }

    public static let allTopics: [SettingsTopic] = [
        .init(id: .assistantName, title: "Name", symbol: "textformat"),
        .init(id: .personality, title: "Personality", symbol: "face.smiling"),
        .init(id: .brain, title: "Brain", symbol: "brain.head.profile"),
        .init(id: .claudeCode, title: "Claude Code", symbol: "terminal"),
        .init(id: .claudeKey, title: "Claude key", symbol: "key"),
        .init(id: .localModel, title: "Local model", symbol: "cpu"),
        .init(id: .safety, title: "Safety", symbol: "shield"),
        .init(id: .shortcuts, title: "Shortcuts", symbol: "bolt"),
        .init(id: .devices, title: "Devices", symbol: "laptopcomputer.and.iphone"),
        .init(id: .pairedDevices, title: "Paired", symbol: "link"),
        .init(id: .pairing, title: "Pairing", symbol: "plus.circle"),
        .init(id: .data, title: "Data", symbol: "externaldrive"),
    ]

    /// Controls for a topic on a platform. `peerCount` is how many paired devices exist now.
    public static func controls(for topic: SettingsTopicID, platform: SettingsPlatform, peerCount: Int = 0) -> [SettingsControl] {
        let mac = platform == .mac
        switch topic {
        case .assistantName: return [.assistantName]
        case .personality: return [.personality, .personaNotes]
        case .brain: return [.routeMode]
        case .claudeCode: return mac ? [.useClaudeCLI] : []
        case .claudeKey: return [.useClaudeAPI, .apiKey]
        case .localModel: return mac ? [.ollamaURL, .ollamaModel] : []
        case .safety: return [.dryRun, .undoLast]
        case .shortcuts: return [.allowedShortcuts]
        case .devices: return mac ? [.devicesEnabled, .lanMode] : [.devicesEnabled]
        case .pairedDevices: return [.syncStatus] + (0..<max(0, peerCount)).map { SettingsControl.peer($0) }
        case .pairing: return mac ? [.showPairingCode, .pairWithDevice] : [.pairWithDevice]
        case .data: return mac ? [.dataNote, .showDataFolder] : [.dataNote]
        }
    }

    /// Topics that have at least one control on this platform, in display order.
    public static func topics(platform: SettingsPlatform) -> [SettingsTopic] {
        allTopics.filter { !controls(for: $0.id, platform: platform).isEmpty }
    }

    /// Split controls into pages, filling each page up to `capacity` rows without breaking a control apart.
    /// A control taller than the capacity gets a page of its own. Always returns at least one page.
    public static func pages(_ controls: [SettingsControl], capacity: Int) -> [[SettingsControl]] {
        let cap = max(1, capacity)
        var result: [[SettingsControl]] = []
        var current: [SettingsControl] = []
        var used = 0
        for c in controls {
            if !current.isEmpty && used + c.rows > cap {
                result.append(current)
                current = []
                used = 0
            }
            current.append(c)
            used += c.rows
        }
        if !current.isEmpty { result.append(current) }
        for page in result {
            // A page is either within capacity, or one oversized control that has a page to itself.
            precondition(page.count == 1 || page.reduce(0, { $0 + $1.rows }) <= cap, "settings page overflows its capacity")
        }
        return result.isEmpty ? [[]] : result
    }

    /// Split controls into pages using their measured heights (points) instead of a row-count guess.
    /// A control with no measurement yet is estimated as `rows * fallbackRowHeight`. Each page holds as many
    /// controls as fit in `available` points. A control taller than `available` gets a page of its own
    /// (it is never split and never dropped). Always returns at least one page.
    public static func pages(_ controls: [SettingsControl], heights: [SettingsControl: Double],
                             available: Double, fallbackRowHeight: Double) -> [[SettingsControl]] {
        var result: [[SettingsControl]] = []
        var current: [SettingsControl] = []
        var used = 0.0
        for c in controls {
            let h = max(0, heights[c] ?? Double(c.rows) * fallbackRowHeight)
            if !current.isEmpty && used + h > available {
                result.append(current)
                current = []
                used = 0
            }
            current.append(c)
            used += h
        }
        if !current.isEmpty { result.append(current) }
        return result.isEmpty ? [[]] : result
    }

    /// Index of the page that holds `control`, or nil when it is not in any page.
    public static func pageIndex(of control: SettingsControl, in pages: [[SettingsControl]]) -> Int? {
        pages.firstIndex(where: { $0.contains(control) })
    }
}

/// Which topic and page are showing. Pure state so it can be tested without any UI.
public struct SettingsPager: Equatable, Sendable {
    public private(set) var topicIndex: Int
    public private(set) var page: Int
    public let topicCount: Int
    public private(set) var pageCount: Int

    public init(topicCount: Int, pageCount: Int = 1, topicIndex: Int = 0, page: Int = 0) {
        self.topicCount = max(1, topicCount)
        self.pageCount = max(1, pageCount)
        self.topicIndex = min(max(0, topicIndex), self.topicCount - 1)
        self.page = min(max(0, page), self.pageCount - 1)
    }

    public var hasPrevious: Bool { page > 0 }
    public var hasNext: Bool { page < pageCount - 1 }
    /// "Page 2 of 3", or nil when there is only one page.
    public var label: String? { pageCount > 1 ? "Page \(page + 1) of \(pageCount)" : nil }

    public mutating func nextPage() { if hasNext { page += 1 } }
    public mutating func previousPage() { if hasPrevious { page -= 1 } }

    /// Pick a topic; its pages start at page 1.
    public mutating func select(topic index: Int, pageCount newCount: Int) {
        topicIndex = min(max(0, index), topicCount - 1)
        pageCount = max(1, newCount)
        page = 0
    }

    /// Move to the next or previous topic, wrapping around. Returns the new index.
    public func topicIndex(moving delta: Int) -> Int {
        ((topicIndex + delta) % topicCount + topicCount) % topicCount
    }

    /// The topic content changed (for example a device was unpaired): keep the page in range.
    public mutating func update(pageCount newCount: Int) {
        pageCount = max(1, newCount)
        page = min(page, pageCount - 1)
    }

    /// Same as `update(pageCount:)`, but the count comes from the pages themselves so the two can never disagree.
    public mutating func update(pages: [[SettingsControl]]) { update(pageCount: pages.count) }

    /// Same as `select(topic:pageCount:)`, with the count taken from `pages`.
    public mutating func select(topic index: Int, pages: [[SettingsControl]]) { select(topic: index, pageCount: pages.count) }

    /// Jump straight to a page (clamped), for example to keep a focused control on screen.
    public mutating func show(page index: Int) { page = min(max(0, index), pageCount - 1) }
}
