// Built by Hari - MIT License
import Foundation

/// Voice -> Face: turns VoiceEvents into the face state and level. Mic level drives the face while listening,
/// speaker level while speaking; every other phase shows level 0. Portable, so it is tested on Windows.
public final class VoiceFaceLink: @unchecked Sendable {
    public struct Output: Equatable, Sendable {
        public var state: FaceState
        public var level: Double
    }

    private let lock = NSLock()
    private var phase: VoicePhase = .idle
    private var mic: Double = 0
    private var out: Double = 0
    private var paused = false
    private var token: Int?
    private weak var hub: VoiceEventHub?
    private let onChange: @Sendable (Output) -> Void

    public init(hub: VoiceEventHub, onChange: @escaping @Sendable (Output) -> Void) {
        self.hub = hub
        self.onChange = onChange
        token = hub.subscribe { [weak self] in self?.handle($0) }
    }

    deinit { if let t = token { hub?.unsubscribe(t) } }

    public var output: Output { lock.lock(); defer { lock.unlock() }; return compute() }

    private func compute() -> Output {
        if paused { return Output(state: .sleep, level: 0) }
        switch phase {
        case .idle: return Output(state: .idle, level: 0)
        case .listening: return Output(state: .listening, level: mic)
        case .thinking: return Output(state: .thinking, level: 0)
        case .speaking: return Output(state: .speaking, level: out)
        }
    }

    private func handle(_ e: VoiceEvent) {
        lock.lock()
        switch e {
        case .phase(let p):
            phase = p
            if p != .listening { mic = 0 }
            if p != .speaking { out = 0 }
        case .micLevel(let v): mic = FaceLevel.normalize(Double(v))
        case .outputLevel(let v): out = FaceLevel.normalize(Double(v))
        case .paused(let on): paused = on
        case .partialText, .heard, .problem, .notice: lock.unlock(); return
        }
        let o = compute()
        lock.unlock()
        onChange(o)
    }
}
