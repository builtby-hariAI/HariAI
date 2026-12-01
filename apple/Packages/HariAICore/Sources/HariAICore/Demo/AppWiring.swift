// Built by Hari - MIT License
import Foundation

/// Everything the app builds that reads or writes real data or talks to the network.
/// The real implementation lives in the app; tests use a recording one.
public protocol RealServicesFactory {
    func makePaths() -> AppPaths
    func makeSettings(paths: AppPaths) -> SettingsStore
    func makeMemory(paths: AppPaths) -> MemoryStore
    func makeNotes(paths: AppPaths) -> NotesStore
    func makeActionLog(paths: AppPaths) -> ActionLog
    func makeTimerPersistence(paths: AppPaths) -> TimerPersistence
    /// Sync, hub and stats clients (network). Never called in demo mode.
    func makeDevices(settings: SettingsStore, paths: AppPaths) -> AnyObject?
}

/// The stores and brains the app runs on.
public struct AppServices: @unchecked Sendable {
    public let isDemo: Bool
    public let paths: AppPaths
    public let settings: SettingsStore
    public let memory: MemoryStore
    public let notes: NotesStore
    public let actionLog: ActionLog
    public let timerPersistence: TimerPersistence
    /// Set in demo mode only: the brain, dock and page-data source. The real brain router is not built then.
    public let demo: DemoBrain?
}

public enum AppWiring {
    /// Real services normally. With `demo` on, the real factory is never called: no real folder is resolved, created,
    /// read or written, and no network client exists. Demo stores are in memory, or point into a throwaway temp folder
    /// that is not even created until something is saved.
    public static func build(demo: Bool, factory: RealServicesFactory) -> AppServices {
        if demo {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("hariai-demo-\(UUID().uuidString)", isDirectory: true)
            let p = AppPaths(root: root)
            return AppServices(isDemo: true, paths: p, settings: SettingsStore(url: nil), memory: MemoryStore(url: p.memoryFile),
                               notes: NotesStore(dir: p.notesDir), actionLog: ActionLog(url: p.actionsLog),
                               timerPersistence: MemoryTimerPersistence(), demo: DemoBrain())
        }
        let p = factory.makePaths()
        return AppServices(isDemo: false, paths: p, settings: factory.makeSettings(paths: p), memory: factory.makeMemory(paths: p),
                           notes: factory.makeNotes(paths: p), actionLog: factory.makeActionLog(paths: p),
                           timerPersistence: factory.makeTimerPersistence(paths: p), demo: nil)
    }

    /// Sync, hub and stats clients. nil in demo mode without touching the factory.
    public static func devices(_ services: AppServices, factory: RealServicesFactory) -> AnyObject? {
        services.isDemo ? nil : factory.makeDevices(settings: services.settings, paths: services.paths)
    }
}
