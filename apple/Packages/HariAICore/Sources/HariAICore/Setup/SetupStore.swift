// Built by Hari - MIT License
import Foundation

public enum SetupLoadResult: Equatable, Sendable {
    case loaded(profile: SetupProfile, migrated: Bool, from: Int)
    case missing
    case corrupt
    case tooNew
    case invalid(errors: [SetupIssue])
}

public struct SetupStoreError: Error, Equatable, Sendable {
    public let errors: [SetupIssue]
}

/// Local-only persistence: one JSON file, written atomically with a .bak of the previous good copy (port of store.js).
public enum SetupStore {
    public static func save(_ profile: SetupProfile, to file: URL) throws {
        let v = SetupValidator.validate(profile.json)
        guard v.ok else { throw SetupStoreError(errors: v.errors) }
        let fm = FileManager.default
        let data = try profile.json.serialized() + Data("\n".utf8)
        if fm.fileExists(atPath: file.path) {
            let bak = URL(fileURLWithPath: file.path + ".bak")
            try? fm.removeItem(at: bak)
            try? fm.copyItem(at: file, to: bak)
        }
        try data.write(to: file, options: .atomic)
        #if !os(Windows)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #endif
    }

    /// A migrated profile is NOT written back until the caller saves it.
    public static func load(from file: URL) -> SetupLoadResult {
        guard let raw = try? Data(contentsOf: file) else { return .missing }
        guard let obj = try? JSONValue.parse(raw) else { return .corrupt }
        let m: SetupMigration
        do { m = try SetupMigrate.migrate(obj) }
        catch SetupMigrateError.tooNew { return .tooNew }
        catch { return .corrupt }
        let v = SetupValidator.validate(m.profile)
        guard v.ok, let p = try? SetupProfile(json: m.profile) else { return .invalid(errors: v.errors) }
        return .loaded(profile: p, migrated: m.steps > 0, from: m.from)
    }
}
