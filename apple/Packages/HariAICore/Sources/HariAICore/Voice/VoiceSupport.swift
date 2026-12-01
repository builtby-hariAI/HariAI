// Built by Hari - MIT License
import Foundation

/// Mic or speaker loudness for the face (pulse ring). 0...1, smoothed: quick to rise, slower to fall.
public struct LevelMeter: Sendable {
    public private(set) var level: Float = 0
    public var attack: Float
    public var release: Float
    public var floorDB: Float

    public init(attack: Float = 0.6, release: Float = 0.15, floorDB: Float = -50) {
        self.attack = attack; self.release = release; self.floorDB = floorDB
    }

    /// Feed one buffer of samples (-1...1). Returns the new smoothed level.
    @discardableResult
    public mutating func process(_ samples: [Float]) -> Float {
        let raw = Self.normalizedRMS(samples, floorDB: floorDB)
        let k = raw > level ? attack : release
        level += (raw - level) * k
        return level
    }

    public mutating func reset() { level = 0 }

    public static func normalizedRMS(_ samples: [Float], floorDB: Float = -50) -> Float {
        guard !samples.isEmpty else { return 0 }
        var sum: Float = 0
        for x in samples { sum += x * x }
        let rms = (sum / Float(samples.count)).squareRoot()
        guard rms > 0 else { return 0 }
        let db = 20 * log10(rms)
        return min(1, max(0, (db - floorDB) / -floorDB))
    }
}

public enum VoiceEvent: Equatable, Sendable {
    case phase(VoicePhase)
    case micLevel(Float)
    case outputLevel(Float)
    case partialText(String)
    case heard(String)
    case paused(Bool)
    /// Listening could not start (no microphone, permission off). The face stays idle; show `message`.
    case problem(VoiceProblem)
    /// A plain message for the screen: nothing heard, a timeout, a failed answer. Never carries what the owner said.
    case notice(String)
}

/// Fan-out for voice events so the face, the dock and the log can all listen.
public final class VoiceEventHub: @unchecked Sendable {
    private let lock = NSLock()
    private var handlers: [Int: @Sendable (VoiceEvent) -> Void] = [:]
    private var next = 0
    public init() {}

    @discardableResult
    public func subscribe(_ handler: @escaping @Sendable (VoiceEvent) -> Void) -> Int {
        lock.lock(); defer { lock.unlock() }
        next += 1; handlers[next] = handler
        return next
    }
    public func unsubscribe(_ token: Int) { lock.lock(); handlers[token] = nil; lock.unlock() }
    public func send(_ event: VoiceEvent) {
        lock.lock(); let hs = Array(handlers.values); lock.unlock()
        for h in hs { h(event) }
    }
}

/// Holds something heavy (a speech recogniser) only while it is used, and lets go after `idleAfter` seconds.
/// Built for a 16 GB Mac that also runs other things.
public final class IdleReleasingResource<T>: @unchecked Sendable {
    private let lock = NSLock()
    private let make: () throws -> T
    private let onRelease: (T) -> Void
    private let clock: @Sendable () -> Date
    public let idleAfter: TimeInterval
    private var value: T?
    private var busy = 0
    private var lastUsed: Date
    private var watchdog: Task<Void, Never>?

    public init(idleAfter: TimeInterval = 120, clock: @escaping @Sendable () -> Date = { Date() },
                make: @escaping () throws -> T, onRelease: @escaping (T) -> Void = { _ in }) {
        self.idleAfter = idleAfter; self.clock = clock; self.make = make; self.onRelease = onRelease
        self.lastUsed = clock()
    }

    public var isLoaded: Bool { lock.lock(); defer { lock.unlock() }; return value != nil }

    /// Loads on first use. Pair every `acquire` with a `relinquish`.
    public func acquire() throws -> T {
        lock.lock(); defer { lock.unlock() }
        if value == nil { value = try make() }
        busy += 1
        lastUsed = clock()
        return value!
    }

    public func relinquish() {
        lock.lock(); defer { lock.unlock() }
        busy = max(0, busy - 1)
        lastUsed = clock()
    }

    /// Releases the resource when nobody holds it and it has been idle long enough. Returns true if released.
    @discardableResult
    public func releaseIfIdle() -> Bool {
        lock.lock()
        guard let v = value, busy == 0, clock().timeIntervalSince(lastUsed) >= idleAfter else { lock.unlock(); return false }
        value = nil
        lock.unlock()
        onRelease(v)
        return true
    }

    /// Checks every `interval` seconds. Call `stopWatchdog()` when the app quits.
    public func startWatchdog(interval: TimeInterval = 30) {
        lock.lock(); defer { lock.unlock() }
        guard watchdog == nil else { return }
        watchdog = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
                self?.releaseIfIdle()
            }
        }
    }

    public func stopWatchdog() { lock.lock(); watchdog?.cancel(); watchdog = nil; lock.unlock() }
}

/// A voice the owner can pick. Mirrors AVSpeechSynthesisVoice without needing AVFoundation.
public struct VoiceChoice: Equatable, Sendable, Identifiable {
    public enum Quality: Int, Sendable { case standard = 1, enhanced = 2, premium = 3 }
    public var id: String
    public var name: String
    public var language: String   // BCP-47, e.g. en-GB
    public var quality: Quality
    public init(id: String, name: String, language: String, quality: Quality) {
        self.id = id; self.name = name; self.language = language; self.quality = quality
    }
}

public enum VoicePicker {
    /// Voices for a language ("en" matches en-GB and en-US), best quality first, then by name.
    public static func choices(_ all: [VoiceChoice], language: String) -> [VoiceChoice] {
        let prefix = language.lowercased().split(separator: "-").first.map(String.init) ?? language.lowercased()
        return all.filter { $0.language.lowercased().hasPrefix(prefix) }
            .sorted { ($0.quality.rawValue, $1.name) > ($1.quality.rawValue, $0.name) }
    }

    /// The saved voice if it still exists, else the best installed one for the language, else the first voice.
    public static func pick(_ all: [VoiceChoice], language: String, preferredID: String?) -> VoiceChoice? {
        if let id = preferredID, let v = all.first(where: { $0.id == id }) { return v }
        return choices(all, language: language).first ?? all.first
    }
}

/// What the Apple adapters need from the owner's settings.
public struct VoiceSettings: Equatable, Sendable {
    public var language: String = "en-GB"
    public var voiceID: String?
    public var outputDeviceUID: String?   // nil = built-in speaker
    public var cuesMuted = false
    public var speakingRate: Float = 0.5
    public init() {}
}

// MARK: ports (implemented by the Apple adapters, faked in tests)

public protocol SpeechTranscribing: Sendable {
    /// Start listening. Partial text and mic level stream to the callbacks.
    func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws
    /// Stop and return the final text.
    func finish() async -> String
    /// Stop and drop everything.
    func cancel() async
}

public protocol SpeechSpeaking: Sendable {
    /// Returns when the speech ends or `stop()` is called.
    func speak(_ text: String, onLevel: @escaping @Sendable (Float) -> Void) async
    func stop()
    func availableVoices() -> [VoiceChoice]
}

public protocol CuePlaying: Sendable {
    func play(_ cue: SoundCue)
}

public struct SilentCuePlayer: CuePlaying {
    public init() {}
    public func play(_ cue: SoundCue) {}
}
