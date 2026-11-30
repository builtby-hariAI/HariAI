// Built by Hari - MIT License
import Foundation
#if os(macOS)
import AppKit
#endif
#if canImport(UIKit)
import UIKit
#endif

/// Things only the operating system can do. Faked in tests; iOS uses UnsupportedHostActions.
public protocol HostActions: Sendable {
    func openApp(named: String) async throws
    func openFile(path: String) async throws
    func frontmostApp() async -> String?
    func findFiles(matching query: String, limit: Int) async throws -> [String]
    func runShortcut(named: String) async throws -> String
}

public struct UnsupportedHostActions: HostActions {
    public init() {}
    public func openApp(named: String) async throws { throw ToolError.unsupported("Opening apps is not available on this device.") }
    public func openFile(path: String) async throws { throw ToolError.unsupported("Opening files is not available on this device.") }
    public func frontmostApp() async -> String? { nil }
    public func findFiles(matching query: String, limit: Int) async throws -> [String] { throw ToolError.unsupported("File search is not available on this device.") }
    public func runShortcut(named: String) async throws -> String { throw ToolError.unsupported("Shortcuts from the assistant are not available on this device.") }
}

public protocol StatsProvider: Sendable {
    func snapshot() async -> JSONValue
}

/// A small, dependency-free snapshot. PC Manager's richer numbers come later through its local API.
public struct BasicStatsProvider: StatsProvider {
    public init() {}

    public func snapshot() async -> JSONValue {
        let info = ProcessInfo.processInfo
        var obj: [String: JSONValue] = [
            "cpu_cores": .number(Double(info.activeProcessorCount)),
            "ram_total_gb": .number((Double(info.physicalMemory) / 1_073_741_824 * 10).rounded() / 10),
            "uptime_hours": .number((info.systemUptime / 3600 * 10).rounded() / 10),
            "thermal": .string(Self.thermal(info)),
        ]
        #if canImport(Darwin)
        let diskKeys: Set<URLResourceKey> = [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey]
        #else
        let diskKeys: Set<URLResourceKey> = [.volumeAvailableCapacityKey, .volumeTotalCapacityKey]
        #endif
        if let v = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: diskKeys),
           let free = Self.freeBytes(v), let total = v.volumeTotalCapacity {
            obj["disk_free_gb"] = .number((Double(free) / 1_000_000_000 * 10).rounded() / 10)
            obj["disk_total_gb"] = .number((Double(total) / 1_000_000_000 * 10).rounded() / 10)
        }
        #if canImport(UIKit) && !os(watchOS)
        let battery = await MainActor.run { () -> (Float, Bool) in
            UIDevice.current.isBatteryMonitoringEnabled = true
            return (UIDevice.current.batteryLevel, UIDevice.current.batteryState == .charging)
        }
        if battery.0 >= 0 { obj["battery_percent"] = .number(Double((battery.0 * 100).rounded())); obj["charging"] = .bool(battery.1) }
        #endif
        return .object(obj)
    }

    private static func freeBytes(_ v: URLResourceValues) -> Int64? {
        #if canImport(Darwin)
        return v.volumeAvailableCapacityForImportantUsage
        #else
        return v.volumeAvailableCapacity.map { Int64($0) }
        #endif
    }

    private static func thermal(_ info: ProcessInfo) -> String {
        #if canImport(Darwin)
        switch info.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
        #else
        return "unknown"
        #endif
    }
}

/// On-screen widgets the assistant can show (timers, lists, notes). Held in memory; the UI observes `onChange`.
public final class WidgetStore: @unchecked Sendable {
    public struct Widget: Equatable, Sendable { public var id: String; public var title: String; public var text: String }

    private let lock = NSLock()
    private var items: [Widget] = []
    public var onChange: (@Sendable ([Widget]) -> Void)?

    public init() {}

    public func list() -> [Widget] { lock.lock(); defer { lock.unlock() }; return items }

    @discardableResult
    public func show(id: String?, title: String, text: String) -> String {
        lock.lock()
        let wid = id ?? UUID().uuidString.prefix(8).lowercased()
        if let i = items.firstIndex(where: { $0.id == wid }) { items[i] = Widget(id: wid, title: title, text: text) }
        else { items.append(Widget(id: wid, title: title, text: text)) }
        let snapshot = items
        lock.unlock()
        onChange?(snapshot)
        return wid
    }

    public func update(id: String, text: String) -> Bool {
        lock.lock()
        guard let i = items.firstIndex(where: { $0.id == id }) else { lock.unlock(); return false }
        items[i].text = text
        let snapshot = items
        lock.unlock()
        onChange?(snapshot)
        return true
    }

    public func remove(id: String) -> Bool {
        lock.lock()
        let before = items.count
        items.removeAll { $0.id == id }
        let snapshot = items
        let removed = items.count != before
        lock.unlock()
        if removed { onChange?(snapshot) }
        return removed
    }
}

#if os(macOS)
/// Mac implementation: NSWorkspace, mdfind and the `shortcuts` command.
public struct MacHostActions: HostActions {
    public init() {}

    public func openApp(named name: String) async throws {
        let clean = name.replacingOccurrences(of: ".app", with: "")
        guard !clean.contains("/"), !clean.isEmpty else { throw ToolError.invalid("Use the app name, like Safari.") }
        let home = NSHomeDirectory()
        let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", "\(home)/Applications"]
        guard let path = dirs.map({ "\($0)/\(clean).app" }).first(where: { FileManager.default.fileExists(atPath: $0) }) else {
            throw ToolError.failed("I could not find an app called \(clean).")
        }
        let config = NSWorkspace.OpenConfiguration()
        _ = try await NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: config)
    }

    public func openFile(path: String) async throws {
        guard path.hasPrefix("/"), FileManager.default.fileExists(atPath: path) else { throw ToolError.invalid("That file does not exist.") }
        let ok = await MainActor.run { NSWorkspace.shared.open(URL(fileURLWithPath: path)) }
        if !ok { throw ToolError.failed("It would not open.") }
    }

    public func frontmostApp() async -> String? {
        await MainActor.run { NSWorkspace.shared.frontmostApplication?.localizedName }
    }

    public func findFiles(matching query: String, limit: Int) async throws -> [String] {
        let (status, data) = try await HostProcess.run("/usr/bin/mdfind", ["-name", query])
        guard status == 0 else { throw ToolError.failed("Search failed.") }
        return String(decoding: data, as: UTF8.self).split(separator: "\n").prefix(limit).map(String.init)
    }

    public func runShortcut(named name: String) async throws -> String {
        let (status, data) = try await HostProcess.run("/usr/bin/shortcuts", ["run", name])
        guard status == 0 else { throw ToolError.failed("The shortcut did not finish.") }
        return String(String(decoding: data, as: UTF8.self).prefix(300))
    }
}

enum HostProcess {
    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var v = false
        func set() { lock.lock(); v = true; lock.unlock() }
        var isSet: Bool { lock.lock(); defer { lock.unlock() }; return v }
    }

    /// Runs a helper and returns its output. A helper that hangs (tailscaled down, a slow `mdfind`) is terminated after `timeout`
    /// and the call fails with ToolError.failed instead of waiting forever.
    static func run(_ path: String, _ args: [String], timeout: TimeInterval = 15) async throws -> (Int32, Data) {
        try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global().async {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: path)
                p.arguments = args
                let out = Pipe()
                p.standardOutput = out
                p.standardError = FileHandle.nullDevice
                p.standardInput = FileHandle.nullDevice
                do { try p.run() } catch { cont.resume(throwing: error); return }
                let timedOut = Flag()
                let timer = DispatchWorkItem { if p.isRunning { timedOut.set(); p.terminate() } }
                DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
                let data = out.fileHandleForReading.readDataToEndOfFile()   // returns at EOF, also after terminate()
                p.waitUntilExit()
                timer.cancel()
                if timedOut.isSet { cont.resume(throwing: ToolError.failed("That took too long and was stopped.")); return }
                cont.resume(returning: (p.terminationStatus, data))
            }
        }
    }
}
#endif
