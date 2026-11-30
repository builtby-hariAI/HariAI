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
        lock.lock(); generation += 1; let gen = generation; lock.unlock()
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

        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let state = PlaybackState(done: done)
            lock.lock(); finishCurrent = { state.abort() }; lock.unlock()
            var meter = LevelMeter()
            r.synth.write(utterance) { [weak self] buffer in
                guard let self, let pcm = buffer as? AVAudioPCMBuffer else { return }
                self.lock.lock(); let current = self.generation == gen; self.lock.unlock()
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
        lock.lock(); finishCurrent = nil; lock.unlock()
    }

    public func stop() {
        lock.lock(); generation += 1; let f = finishCurrent; finishCurrent = nil; lock.unlock()
        if rig.isLoaded, let r = try? rig.acquire() {
            r.synth.stopSpeaking(at: .immediate)
            r.player.stop()
            rig.relinquish()
        }
        f?()
    }
}

/// Counts buffers handed to the player and played, and resumes the waiter once speech has ended and all played.
private final class PlaybackState: @unchecked Sendable {
    private let lock = NSLock()
    private var scheduledCount = 0, playedCount = 0
    private var ended = false, resumed = false
    private let done: CheckedContinuation<Void, Never>
    init(done: CheckedContinuation<Void, Never>) { self.done = done }

    func scheduled() { lock.lock(); scheduledCount += 1; lock.unlock() }
    func played() { lock.lock(); playedCount += 1; lock.unlock(); check() }
    func endOfSpeech() { lock.lock(); ended = true; lock.unlock(); check() }
    func abort() { finish() }
    private func check() {
        lock.lock(); let ready = ended && playedCount >= scheduledCount; lock.unlock()
        if ready { finish() }
    }
    private func finish() {
        lock.lock(); let first = !resumed; resumed = true; lock.unlock()
        if first { done.resume() }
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
