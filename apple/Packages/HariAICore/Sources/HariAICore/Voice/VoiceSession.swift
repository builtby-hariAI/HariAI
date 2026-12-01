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
    /// The turn whose `transcriber.start` is suspended (permission prompt, model download), if any.
    /// A release in that window must not leave the mic open. Tracked per turn, so a stale start finishing
    /// late can never be mistaken for the newer turn's.
    private var startingTurn: Int?
    /// Starts run one after another: a new turn's start waits for the previous (stale) one to finish and clean up.
    private var lastStart: Task<Void, Never>?
    private let startTimeout: TimeInterval
    private let finishTimeout: TimeInterval
    /// A press can never hold the microphone longer than this, even if the release is lost (focus change, a view going away).
    private let maxListenSeconds: TimeInterval
    private var capTask: Task<Void, Never>?

    public init(transcriber: SpeechTranscribing, speaker: SpeechSpeaking, cues: CuePlaying = SilentCuePlayer(),
                gate: SoundCueGate = SoundCueGate(), events: VoiceEventHub = VoiceEventHub(),
                spokenLimit: (sentences: Int, chars: Int)? = (3, 360),
                startTimeout: TimeInterval = 30, finishTimeout: TimeInterval = 10,
                maxListenSeconds: TimeInterval = 60, ask: @escaping Ask) {
        machine.spokenLimit = spokenLimit
        self.startTimeout = startTimeout; self.finishTimeout = finishTimeout; self.maxListenSeconds = maxListenSeconds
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
        capTask?.cancel(); capTask = nil
        if machine.phase == .listening {
            let turn = machine.turn, limit = maxListenSeconds
            capTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, limit) * 1_000_000_000))
                if !Task.isCancelled { await self?.listenLimitReached(turn: turn) }
            }
        }
        await apply(fx)
    }

    private func listenLimitReached(turn: Int) async {
        guard machine.turn == turn, machine.phase == .listening else { return }
        NSLog("Primus voice: stage=listen hit the %.0fs limit, releasing", maxListenSeconds)
        events.send(.notice("Stopped listening (held too long)."))
        await pressUp()
    }

    public func pressUp() async {
        guard machine.phase == .listening else { return }
        capTask?.cancel(); capTask = nil
        if startingTurn == machine.turn {
            // Released before listening really began: abandon the turn; the start closes the mic when it completes.
            let fx = machine.handle(.cancel)
            await apply(fx)
            return
        }
        let turn = machine.turn
        let heard = await finishTranscriber()
        // A cancel and a new press may have happened while finishing: this transcript belongs to an old turn.
        guard machine.turn == turn, machine.phase == .listening else { return }
        let text = heard ?? ""
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        NSLog("Primus voice: stage=transcribe chars=%d%@", trimmed.count, heard == nil ? " (timed out)" : "")
        if heard == nil { events.send(.notice("Speech recognition took too long.")) }
        else if trimmed.isEmpty { events.send(.notice("Didn't catch that.")) }
        events.send(.heard(text))
        let fx = machine.handle(.pressUp(transcript: text))
        await apply(fx, alreadyStopped: true)
    }

    public func cancel() async {
        capTask?.cancel(); capTask = nil
        let fx = machine.handle(.cancel)
        await apply(fx)
    }

    private func apply(_ effects: [PTTEffect], alreadyStopped: Bool = false) async {
        for fx in effects {
            switch fx {
            case .cue(let c):
                if gate.shouldPlay(c, paused: machine.isPaused) { cues.play(c) }
            case .startListening:
                let myTurn = machine.turn
                let previous = lastStart
                startingTurn = myTurn
                let task = Task { [weak self] in
                    await previous?.value
                    await self?.runStart(turn: myTurn)
                }
                lastStart = task
                await task.value
            case .stopListening:
                if !alreadyStopped { _ = await finishTranscriber() }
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
                        await self?.brainFailed(turn: turn, error: error)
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

    /// Starts the recogniser for `turn`, bounded by a timeout, and reports every outcome on screen.
    private func runStart(turn: Int) async {
        defer { if startingTurn == turn { startingTurn = nil } }
        // Released or replaced before this start even began: nothing to open.
        guard machine.turn == turn, machine.phase == .listening else { return }
        let hub = events
        let transcriber = self.transcriber
        let result: Result<Void, Error>? = await VoiceTimeout.run(startTimeout) {
            do {
                try await transcriber.start(onPartial: { hub.send(.partialText($0)) }, onLevel: { hub.send(.micLevel($0)) })
                return .success(())
            } catch { return .failure(error) }
        }
        let current = machine.turn == turn && machine.phase == .listening
        switch result {
        case .success?:
            if !current {
                // Released or cancelled while the recogniser was starting: close the microphone now.
                await transcriber.cancel()
                hub.send(.micLevel(0))
            }
        case .failure(let error)?:
            NSLog("Primus voice: stage=start failed (%@)", String(describing: type(of: error)))
            guard current else { return }
            let reportable = error as? VoiceReportableError
            hub.send(.problem(reportable?.voiceProblem ?? .other))
            hub.send(.notice(reportable?.voiceMessage ?? "Speech recognition couldn't start: \(error.localizedDescription)"))
            await failTurn()
        case nil:
            NSLog("Primus voice: stage=start timed out after %.0fs", startTimeout)
            await transcriber.cancel()
            hub.send(.micLevel(0))
            guard current else { return }
            hub.send(.problem(.other))
            hub.send(.notice("Speech recognition didn't start in time."))
            await failTurn()
        }
    }

    private func failTurn() async {
        let more = machine.handle(.failed)
        await apply(more)
    }

    /// `finish` with a time limit: nil means the recogniser never answered and has been shut down.
    private func finishTranscriber() async -> String? {
        let transcriber = self.transcriber
        let text = await VoiceTimeout.run(finishTimeout) { await transcriber.finish() }
        if text == nil {
            NSLog("Primus voice: stage=finish timed out after %.0fs", finishTimeout)
            await transcriber.cancel()
        }
        return text
    }

    private func replyArrived(_ text: String, turn: Int) async {
        let fx = machine.handle(.reply(text: text, turn: turn))
        await apply(fx)
    }

    private func brainFailed(turn: Int, error: Error) async {
        guard machine.turn == turn, machine.phase == .thinking else { return }
        NSLog("Primus voice: stage=ask failed (%@)", String(describing: type(of: error)))
        let why = error.localizedDescription
        events.send(.notice(why.isEmpty ? "Couldn't answer." : "Couldn't answer: \(why)"))
        let fx = machine.handle(.failed)
        await apply(fx)
    }

    private func speechEnded(turn: Int) async {
        let fx = machine.handle(.speechFinished(turn: turn))
        await apply(fx)
    }
}
