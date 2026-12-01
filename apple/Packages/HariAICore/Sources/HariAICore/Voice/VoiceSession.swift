// Built by Hari - MIT License
import Foundation

/// Runs push-to-talk end to end: orb / hotkey / Action button call `pressDown` and `pressUp`.
/// Wires the portable state machine to a recogniser, a speaker, sound cues and the brain.
public actor VoiceSession {
    public typealias Ask = @Sendable (String) async throws -> String

    private var machine = PushToTalkMachine()
    private let transcriber: SpeechTranscribing
    private let speaker: SpeechSpeaking
    private let cues: CuePlaying
    private var gate: SoundCueGate
    private let ask: Ask
    private let events: VoiceEventHub
    private var brainTask: Task<Void, Never>?
    private var speakTask: Task<Void, Never>?
    /// True while `transcriber.start` is suspended (permission prompt, model download). A release in that window must not leave the mic open.
    private var starting = false

    public init(transcriber: SpeechTranscribing, speaker: SpeechSpeaking, cues: CuePlaying = SilentCuePlayer(),
                gate: SoundCueGate = SoundCueGate(), events: VoiceEventHub = VoiceEventHub(),
                spokenLimit: (sentences: Int, chars: Int)? = (3, 360), ask: @escaping Ask) {
        machine.spokenLimit = spokenLimit
        self.transcriber = transcriber; self.speaker = speaker; self.cues = cues
        self.gate = gate; self.events = events; self.ask = ask
    }

    public var phase: VoicePhase { machine.phase }
    public var isPaused: Bool { machine.isPaused }
    public nonisolated var eventHub: VoiceEventHub { events }

    public func setMuted(_ muted: Bool) { gate.muted = muted }

    /// Game Mode: stop listening and talking until resumed.
    public func setPaused(_ on: Bool) async {
        let fx = machine.handle(.setPaused(on))
        await apply(fx)
        events.send(.paused(on))
    }

    public func pressDown() async {
        let fx = machine.handle(.pressDown)
        await apply(fx)
    }

    public func pressUp() async {
        guard machine.phase == .listening else { return }
        if starting {
            // Released before listening really began: abandon the turn; the start below closes the mic when it completes.
            let fx = machine.handle(.cancel)
            await apply(fx)
            return
        }
        let turn = machine.turn
        let text = await transcriber.finish()
        // A cancel and a new press may have happened while finishing: this transcript belongs to an old turn.
        guard machine.turn == turn, machine.phase == .listening else { return }
        events.send(.heard(text))
        let fx = machine.handle(.pressUp(transcript: text))
        await apply(fx, alreadyStopped: true)
    }

    public func cancel() async {
        let fx = machine.handle(.cancel)
        await apply(fx)
    }

    private func apply(_ effects: [PTTEffect], alreadyStopped: Bool = false) async {
        for fx in effects {
            switch fx {
            case .cue(let c):
                if gate.shouldPlay(c, paused: machine.isPaused) { cues.play(c) }
            case .startListening:
                let hub = events
                let myTurn = machine.turn
                starting = true
                do {
                    try await transcriber.start(onPartial: { hub.send(.partialText($0)) }, onLevel: { hub.send(.micLevel($0)) })
                    starting = false
                } catch {
                    starting = false
                    if error as? VoiceStartError == .noMicrophone { hub.send(.problem(.noMicrophone)) }
                    guard machine.turn == myTurn else { return }
                    let more = machine.handle(.failed)
                    await apply(more)
                    return
                }
                if machine.turn != myTurn || machine.phase != .listening {
                    // Released or cancelled while the recogniser was starting: close the microphone now.
                    await transcriber.cancel()
                    hub.send(.micLevel(0))
                    return
                }
            case .stopListening:
                if !alreadyStopped { _ = await transcriber.finish() }
                events.send(.micLevel(0))
            case .discardAudio:
                await transcriber.cancel()
            case .askBrain(let text, let turn):
                brainTask?.cancel()
                let ask = self.ask
                brainTask = Task { [weak self] in
                    do {
                        let reply = try await ask(text)
                        if Task.isCancelled { return }
                        await self?.replyArrived(reply, turn: turn)
                    } catch {
                        if Task.isCancelled { return }
                        await self?.brainFailed(turn: turn)
                    }
                }
            case .cancelBrain:
                brainTask?.cancel(); brainTask = nil
            case .speak(let text):
                let speaker = self.speaker
                let hub = events
                let speakTurn = machine.turn
                speakTask = Task { [weak self] in
                    await speaker.speak(text, onLevel: { hub.send(.outputLevel($0)) })
                    hub.send(.outputLevel(0))
                    await self?.speechEnded(turn: speakTurn)
                }
            case .stopSpeaking:
                speaker.stop()
                speakTask?.cancel(); speakTask = nil
                events.send(.outputLevel(0))
            }
        }
        events.send(.phase(machine.phase))
    }

    private func replyArrived(_ text: String, turn: Int) async {
        let fx = machine.handle(.reply(text: text, turn: turn))
        await apply(fx)
    }

    private func brainFailed(turn: Int) async {
        guard machine.turn == turn, machine.phase == .thinking else { return }
        let fx = machine.handle(.failed)
        await apply(fx)
    }

    private func speechEnded(turn: Int) async {
        let fx = machine.handle(.speechFinished(turn: turn))
        await apply(fx)
    }
}
