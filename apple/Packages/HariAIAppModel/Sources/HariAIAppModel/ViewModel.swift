// Built by Hari - MIT License
import Foundation
#if canImport(Combine)
import Combine
#endif

/// Base class of every view model. On Apple it is an `ObservableObject`, so SwiftUI redraws when a property
/// calls `changed()` from `willSet`. Off Apple (Windows tests) it is a plain class that only counts changes.
#if canImport(Combine)
@MainActor open class ViewModel: ObservableObject {
    public private(set) var changeCount = 0
    public init() {}
    public final func changed() { changeCount += 1; objectWillChange.send() }
}
#else
@MainActor open class ViewModel {
    public private(set) var changeCount = 0
    public init() {}
    public final func changed() { changeCount += 1 }
}
#endif

/// Small key-value seam for things that must not sync (app lock on/off). UserDefaults in the app, memory in tests.
public protocol KeyValueStore: AnyObject, Sendable {
    func bool(_ key: String) -> Bool
    func setBool(_ value: Bool, for key: String)
}

public final class MemoryKeyValueStore: KeyValueStore, @unchecked Sendable {
    private var items: [String: Bool] = [:]
    private let lock = NSLock()
    public init() {}
    public func bool(_ key: String) -> Bool { lock.lock(); defer { lock.unlock() }; return items[key] ?? false }
    public func setBool(_ value: Bool, for key: String) { lock.lock(); items[key] = value; lock.unlock() }
}
