// Built by Hari - MIT License
import Foundation

/// Where a spoken turn is. `paused` is Game-Mode-style: the assistant neither listens nor talks.
public enum VoicePhase: String, Equatable, Sendable { case idle, listening, thinking, speaking }

/// Why listening could not start. The UI shows a plain message instead of a silent failure.
public enum VoiceProblem: String, Equatable, Sendable { case noMicrophone, permissionDenied, other }

/// Thrown by a transcriber before it touches the audio hardware.
public enum VoiceStartError: Error, Equatable, Sendable { case noMicrophone }

/// An error that knows how to describe itself on screen. Messages never carry what the owner said.
public protocol VoiceReportableError: Error {
    var voiceProblem: VoiceProblem { get }
    var voiceMessage: String { get }
}

extension VoiceStartError: VoiceReportableError {
    public var voiceProblem: VoiceProblem { .noMicrophone }
    public var voiceMessage: String { "No microphone found." }
}

/// Runs an async job against a clock. Returns nil when the clock wins; the job is then abandoned (it cannot be forced to stop).
enum VoiceTimeout {
    private final class Gate<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var cont: CheckedContinuation<T?, Never>?
        init(_ c: CheckedContinuation<T?, Never>) { cont = c }
        func resume(_ v: T?) {
            lock.lock(); let c = cont; cont = nil; lock.unlock()
            c?.resume(returning: v)
        }
    }

    static func run<T: Sendable>(_ seconds: TimeInterval, _ op: @escaping @Sendable () async -> T) async -> T? {
        await withCheckedContinuation { (c: CheckedContinuation<T?, Never>) in
            let gate = Gate<T>(c)
            let timer = Task {
                try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
                gate.resume(nil)
            }
            Task {
                let v = await op()
                timer.cancel()
                gate.resume(v)
            }
        }
    }
}

public enum SoundCue: String, Equatable, Sendable { case listenStart, listenStop, cancelled, error, timerSet }

public enum PTTEvent: Equatable, Sendable {
    case pressDown
    /// Button released. `transcript` is the final text from the recogniser.
    case pressUp(transcript: String)
    case cancel
    case reply(text: String, turn: Int)
    /// The utterance of turn `turn` ended. Ignored when the machine has moved on (an older utterance was aborted).
    case speechFinished(turn: Int)
    case failed
    case setPaused(Bool)
}

public enum PTTEffect: Equatable, Sendable {
    case startListening
    case stopListening
    case discardAudio
    case askBrain(text: String, turn: Int)
    case cancelBrain
    case speak(String)
    case stopSpeaking
    case cue(SoundCue)
}

/// Pure push-to-talk state machine. No audio, no timers, so it is tested on any platform.
/// Rules: a reply is only spoken for a turn the owner started by voice; talking again interrupts speech;
/// cancel always returns to idle; a stale reply (from a cancelled turn) is dropped; paused blocks everything.
public struct PushToTalkMachine: Sendable {
    public private(set) var phase: VoicePhase = .idle
    public private(set) var isPaused = false
    public private(set) var turn = 0
    /// How much of a reply is said out loud. The default keeps spoken answers short; pass `nil` to say it all.
    public var spokenLimit: (sentences: Int, chars: Int)? = (3, 360)
    public init() {}

    public mutating func handle(_ event: PTTEvent) -> [PTTEffect] {
        switch event {
        case .pressDown:
            guard !isPaused else { return [] }
            var fx: [PTTEffect] = []
            switch phase {
            case .listening: return []
            case .speaking: fx.append(.stopSpeaking)
            case .thinking: fx.append(.cancelBrain)
            case .idle: break
            }
            turn += 1
            phase = .listening
            fx += [.cue(.listenStart), .startListening]
            return fx

        case .pressUp(let transcript):
            guard phase == .listening else { return [] }
            let text = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty {
                phase = .idle
                return [.stopListening, .cue(.cancelled)]
            }
            phase = .thinking
            return [.stopListening, .cue(.listenStop), .askBrain(text: text, turn: turn)]

        case .cancel:
            guard phase != .idle else { return [] }
            return abort(cue: true)

        case .reply(let text, let t):
            guard phase == .thinking, t == turn else { return [] }
            let spoken = spokenLimit.map { SpokenText.prepare(text, maxSentences: $0.sentences, maxChars: $0.chars) }
                ?? SpokenText.prepare(text, maxSentences: .max, maxChars: .max)
            if isPaused || spoken.isEmpty { phase = .idle; return [] }
            phase = .speaking
            return [.speak(spoken)]

        case .speechFinished(let t):
            if phase == .speaking, t == turn { phase = .idle }
            return []

        case .failed:
            guard phase != .idle else { return [] }
            var fx = abort(cue: false)
            fx.append(.cue(.error))
            return fx

        case .setPaused(let on):
            isPaused = on
            return on && phase != .idle ? abort(cue: false) : []
        }
    }

    private mutating func abort(cue: Bool) -> [PTTEffect] {
        var fx: [PTTEffect]
        switch phase {
        case .listening: fx = [.stopListening, .discardAudio]
        case .thinking: fx = [.cancelBrain]
        case .speaking: fx = [.stopSpeaking]
        case .idle: fx = []
        }
        phase = .idle
        turn += 1
        if cue { fx.append(.cue(.cancelled)) }
        return fx
    }
}

/// Soft sound cues, with a mute switch. Nothing plays while paused.
public struct SoundCueGate: Sendable {
    public var muted: Bool
    public init(muted: Bool = false) { self.muted = muted }
    public func shouldPlay(_ cue: SoundCue, paused: Bool = false) -> Bool { !muted && !paused }
}

/// Makes a reply short enough to say out loud: no markdown, no links, no code, at most a few sentences.
public enum SpokenText {
    public static func prepare(_ text: String, maxSentences: Int = 3, maxChars: Int = 360) -> String {
        var s = text
        // fenced code blocks go away entirely
        while let open = s.range(of: "```") {
            if let close = s.range(of: "```", range: open.upperBound..<s.endIndex) { s.removeSubrange(open.lowerBound..<close.upperBound) }
            else { s.removeSubrange(open.lowerBound..<s.endIndex) }
        }
        // [label](url) -> label
        while let m = s.range(of: "](") {
            guard let close = s.range(of: ")", range: m.upperBound..<s.endIndex) else { break }
            s.removeSubrange(m.lowerBound..<close.upperBound)
        }
        let dropped: Set<Character> = ["*", "_", "`", "#", ">", "[", "]", "~"]
        let words = s.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\t" || $0 == "\r" })
            .map { String($0.filter { !dropped.contains($0) }) }
            .filter { !$0.isEmpty && !$0.hasPrefix("http://") && !$0.hasPrefix("https://") && $0 != "-" && $0 != "•" }
        let flat = words.joined(separator: " ")
        var sentences: [String] = []
        var cur = ""
        for ch in flat {
            cur.append(ch)
            if ch == "." || ch == "!" || ch == "?" {
                // do not split inside numbers like 3.5
                continue
            }
            if ch == " ", let last = cur.dropLast().last, last == "." || last == "!" || last == "?" {
                sentences.append(cur.trimmingCharacters(in: .whitespaces)); cur = ""
            }
        }
        if !cur.trimmingCharacters(in: .whitespaces).isEmpty { sentences.append(cur.trimmingCharacters(in: .whitespaces)) }
        var out = ""
        for sentence in sentences.prefix(maxSentences) {
            let next = out.isEmpty ? sentence : out + " " + sentence
            if next.count > maxChars { if out.isEmpty { out = String(sentence.prefix(maxChars)) }; break }
            out = next
        }
        return out
    }
}
