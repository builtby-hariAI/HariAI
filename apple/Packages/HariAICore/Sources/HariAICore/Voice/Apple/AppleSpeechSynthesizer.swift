// Built by Hari - MIT License
#if canImport(AVFoundation)
import Foundation
import AVFoundation

/// Everything the speaker needs, built only when something is said and dropped after 2 idle minutes.
final class SpeechRig: @unchecked Sendable {
    let synth = AVSpeechSynthesizer()
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    var connectedFormat: AVAudioFormat?
    init() { engine.attach(player) }
    func shutdown() {
        synth.stopSpeaking(at: .immediate)
        player.stop()
        if engine.isRunning { engine.stop() }
    }
}

/// Spoken output. AVSpeechSynthesizer renders to buffers, which play through our own engine so the output device
/// can be pinned (macOS) and the loudness can drive the face. Interrupted at once by `stop()`.
public final class AppleSpeechSynthesizer: SpeechSpeaking, @unchecked Sendable {
    private let settings: @Sendable () -> VoiceSettings
    private let rig: IdleReleasingResource<SpeechRig>
    private let lock = NSLock()
    private var generation = 0
    private var finishCurrent: (() -> Void)?

    public init(settings: @escaping @Sendable () -> VoiceSettings = { VoiceSettings() }, idleReleaseSeconds: TimeInterval = 120) {
        self.settings = settings
        self.rig = IdleReleasingResource<SpeechRig>(idleAfter: idleReleaseSeconds, make: { SpeechRig() }, onRelease: { $0.shutdown() })
        rig.startWatchdog()
    }

    public func availableVoices() -> [VoiceChoice] {
        AVSpeechSynthesisVoice.speechVoices().map { v in
            let q: VoiceChoice.Quality = v.quality == .premium ? .premium : (v.quality == .enhanced ? .enhanced : .standard)
            return VoiceChoice(id: v.identifier, name: v.name, language: v.language, quality: q)
        }
    }

    public func speak(_ text: String, onLevel: @escaping @Sendable (Float) -> Void) async {
        stop()
        let gen: Int = lock.withLock { generation += 1; return generation }
        guard let r = try? rig.acquire() else { return }
        defer { rig.relinquish() }

        let s = settings()
        let utterance = AVSpeechUtterance(string: text)
        let choices = availableVoices()
        if let pick = VoicePicker.pick(choices, language: s.language, preferredID: s.voiceID) {
            utterance.voice = AVSpeechSynthesisVoice(identifier: pick.id)
        }
        utterance.rate = s.speakingRate

        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
        #endif

        // The gate is registered BEFORE the utterance starts, so a stop() at any moment either aborts it here or finds
        // it in finishCurrent. A stop() that already happened bumped the generation, so the gate is aborted at once.
        let state = PlaybackState()
        let stillCurrent: Bool = lock.withLock {
            guard generation == gen else { return false }
            finishCurrent = { state.abort() }
            return true
        }
        if !stillCurrent { state.abort() }
        // Safety net: if the finish callbacks never arrive, give up after the expected duration plus a margin.
        let limit = PlaybackState.timeoutSeconds(forCharacters: text.count)
        let watchdog = Task { [state] in
            try? await Task.sleep(nanoseconds: UInt64(limit * 1_000_000_000))
            state.abort()
        }
        defer { watchdog.cancel() }

        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            state.install(done)
            var meter = LevelMeter()
            r.synth.write(utterance) { [weak self] buffer in
                guard let self, let pcm = buffer as? AVAudioPCMBuffer else { return }
                let current = self.lock.withLock { self.generation == gen }
                guard current else { return }
                if pcm.frameLength == 0 { state.endOfSpeech(); return }
                if r.connectedFormat != pcm.format {
                    r.player.stop()
                    if r.engine.isRunning { r.engine.stop() }
                    r.engine.connect(r.player, to: r.engine.mainMixerNode, format: pcm.format)
                    r.connectedFormat = pcm.format
                    #if os(macOS)
                    AudioOutputDevices.pin(r.engine, uid: s.outputDeviceUID)
                    #endif
                }
                if !r.engine.isRunning { r.engine.prepare(); try? r.engine.start() }
                if !r.player.isPlaying { r.player.play() }
                if let ch = pcm.floatChannelData {
                    onLevel(meter.process(Array(UnsafeBufferPointer(start: ch[0], count: Int(pcm.frameLength)))))
                }
                state.scheduled()
                r.player.scheduleBuffer(pcm, completionCallbackType: .dataPlayedBack) { _ in state.played() }
            }
        }
        lock.withLock { finishCurrent = nil }
    }

    public func stop() {
        let f: (() -> Void)? = lock.withLock { generation += 1; let f = finishCurrent; finishCurrent = nil; return f }
        if rig.isLoaded, let r = try? rig.acquire() {
            r.synth.stopSpeaking(at: .immediate)
            r.player.stop()
            rig.relinquish()
        }
        f?()
    }
}

/// Counts buffers handed to the player and played, and resumes the waiter once speech has ended and all played.
/// The waiter is installed after the gate exists, so abort() may arrive first: it is remembered and the waiter is
/// resumed the moment it is installed. The continuation is resumed exactly once.
final class PlaybackState: @unchecked Sendable {
    private let lock = NSLock()
    private var scheduledCount = 0, playedCount = 0
    private var ended = false, finished = false
    private var done: CheckedContinuation<Void, Never>?

    /// Expected speaking time (about 12 characters a second) doubled, plus a 5 second margin.
    static func timeoutSeconds(forCharacters n: Int) -> TimeInterval { 2 * Double(n) / 12 + 5 }

    func install(_ c: CheckedContinuation<Void, Never>) {
        let resumeNow: Bool = lock.withLock {
            if finished { return true }
            done = c
            return false
        }
        if resumeNow { c.resume() }
    }
    func scheduled() { lock.withLock { scheduledCount += 1 } }
    func played() { lock.withLock { playedCount += 1 }; check() }
    func endOfSpeech() { lock.withLock { ended = true }; check() }
    func abort() { finish() }
    private func check() {
        let ready = lock.withLock { ended && playedCount >= scheduledCount }
        if ready { finish() }
    }
    private func finish() {
        let c: CheckedContinuation<Void, Never>? = lock.withLock { finished = true; let c = done; done = nil; return c }
        c?.resume()
    }
}

/// Soft push-to-talk ticks, made in code. Respects the mute switch.
public final class AppleCuePlayer: CuePlaying, @unchecked Sendable {
    private let settings: @Sendable () -> VoiceSettings
    private let lock = NSLock()
    private var players: [SoundCue: AVAudioPlayer] = [:]

    public init(settings: @escaping @Sendable () -> VoiceSettings = { VoiceSettings() }) { self.settings = settings }

    public func play(_ cue: SoundCue) {
        guard SoundCueGate(muted: settings().cuesMuted).shouldPlay(cue) else { return }
        DispatchQueue.main.async { [self] in
            lock.lock(); defer { lock.unlock() }
            if players[cue] == nil {
                let rising = cue == .listenStart || cue == .timerSet
                players[cue] = try? AVAudioPlayer(data: AlarmTone.cueWav(rising: rising))
                players[cue]?.volume = 0.5
            }
            players[cue]?.currentTime = 0
            players[cue]?.play()
        }
    }
}
#endif
