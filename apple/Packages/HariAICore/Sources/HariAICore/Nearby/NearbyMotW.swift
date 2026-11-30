// Built by Hari - MIT License
import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Mark received files as downloaded: macOS/iOS `com.apple.quarantine`; Windows `Zone.Identifier` stream (ZoneId=3).
public enum NearbyMotW {
    public static let zoneIdentifierContent = "[ZoneTransfer]\r\nZoneId=3\r\n"

    /// Same value shape as the Node package: flags;unix-time-hex;origin app;
    public static func quarantineValue(now: Date = Date()) -> String {
        "0083;" + String(Int(now.timeIntervalSince1970), radix: 16) + ";HariApps;"
    }

    /// Mark one saved file. Returns true if a mark was written. Never throws: a missing mark must not lose the file.
    @discardableResult
    public static func markReceived(_ url: URL, now: Date = Date()) -> Bool {
        #if canImport(Darwin)
        let v = quarantineValue(now: now)
        return v.withCString { p in setxattr(url.path, "com.apple.quarantine", p, strlen(p), 0, 0) } == 0
        #elseif os(Windows)
        do { try Data(zoneIdentifierContent.utf8).write(to: URL(fileURLWithPath: url.path + ":Zone.Identifier")); return true } catch { return false }
        #else
        return false
        #endif
    }
}
