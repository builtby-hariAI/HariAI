// Built by Hari - MIT License
#if canImport(Speech) && canImport(AVFoundation)
import Foundation
import AVFoundation
import Speech
#if canImport(HariAIObjCSupport)
import HariAIObjCSupport
#endif

public enum VoicePermissionError: Error, Equatable, Sendable {
    case microphoneDenied, speechDenied, noRecogniser
    public var message: String {
        switch self {
        case .microphoneDenied: return "Microphone access is off. Turn it on in System Settings, Privacy, Microphone."
        case .speechDenied: return "Speech Recognition access is off. Turn it on in System Settings, Privacy, Speech Recognition."
        case .noRecogniser: return "On-device speech recognition is not available for this language."
        }
    }
}

extension VoicePermissionError: VoiceReportableError {
    public var voiceProblem: VoiceProblem {
        switch self {
        case .microphoneDenied, .speechDenied: return .permissionDenied
        case .noRecogniser: return .other
        }
    }
    public var voiceMessage: String { message }
}

public enum VoicePermissions {
    /// Shows the microphone and speech prompts the first time. Throws if the owner said no.
    public static func ensure() async throws {
        let speech: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { c in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard speech == .authorized else { throw VoicePermissionError.speechDenied }
        guard await requestMic() else { throw VoicePermissionError.microphoneDenied }
    }

    private static func requestMic() async -> Bool {
        #if os(macOS)
        return await AVCaptureDevice.requestAccess(for: .audio)
        #else
        return await withCheckedContinuation { c in
            AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) }
        }
        #endif
    }
}

/// One listening run: audio buffers go in, final text comes out.
protocol RecognitionRun: AnyObject, Sendable {
    func append(_ buffer: AVAudioPCMBuffer)
    func finish() async -> String
    func cancel()
}

/// Speech to text on the device. macOS/iOS 26 use SpeechAnalyzer; older systems (and any SpeechAnalyzer failure)
/// use SFSpeechRecognizer with on-device recognition forced on, so audio never leaves the machine.
/// Nothing heavy is kept while idle: SpeechAnalyzer objects live for one run, and the SFSpeechRecognizer is released after 2 minutes.
public final class AppleSpeechTranscriber: SpeechTranscribing, @unchecked Sendable {
    private let locale: Locale
    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var run: RecognitionRun?
    private var legacyHeld = false
    // The level meter lives inside the tap closure, so the audio thread never takes a lock.
    /// Bumped by every finish/cancel. A start that began before the bump is stale and tears itself down.
    private var generation = 0
    private let legacy: IdleReleasingResource<SFSpeechRecognizer>

    public init(locale: Locale = Locale(identifier: "en-GB"), idleReleaseSeconds: TimeInterval = 120) {
        self.locale = locale
        self.legacy = IdleReleasingResource<SFSpeechRecognizer>(idleAfter: idleReleaseSeconds, make: {
            guard let r = SFSpeechRecognizer(locale: locale), r.supportsOnDeviceRecognition else { throw VoicePermissionError.noRecogniser }
            return r
        })
        legacy.startWatchdog()
    }

    public var isModernAvailable: Bool {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) { return true }
        #endif
        return false
    }

    public func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws {
        await cancel()
        let myGeneration = currentGeneration()
        try await VoicePermissions.ensure()
        let newRun = try await makeRun(onPartial: onPartial)

        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers])
            try session.setActive(true)
        } catch {
            newRun.cancel(); releaseLegacy()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            throw error
        }
        #endif
        // Every AVAudioEngine call below can raise an Objective-C exception on a device change (a headset plugged in or
        // pulled out mid-press), and Swift cannot catch those. The whole block runs under the catcher.
        final class Built: @unchecked Sendable {
            var engine: AVAudioEngine?
            var noInput = false
            var startError: Error?
        }
        let built = Built()
        var meter = LevelMeter()
        let tap: AVAudioNodeTapBlock = { buffer, _ in
            newRun.append(buffer)
            guard let ch = buffer.floatChannelData else { return }
            let samples = Array(UnsafeBufferPointer(start: ch[0], count: Int(buffer.frameLength)))
            let level = meter.process(samples)
            onLevel(level)
        }
        let reason = HariAICatchException({
            let engine = AVAudioEngine()
            built.engine = engine
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            // No input device (a Mac mini without a microphone, or access just revoked) gives a 0 Hz format.
            guard format.sampleRate > 0, format.channelCount > 0 else { built.noInput = true; return }
            input.installTap(onBus: 0, bufferSize: 4096, format: format, block: tap)
            do { engine.prepare(); try engine.start() } catch { built.startError = error }
        })
        func teardown() {
            if let e = built.engine {
                _ = HariAICatchException({ e.inputNode.removeTap(onBus: 0); e.stop() })
            }
            newRun.cancel(); releaseLegacy()
            #if os(iOS)
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            #endif
        }
        if let reason {
            NSLog("Primus voice: stage=mic-setup raised: %@", reason)
            teardown()
            throw VoiceStartError.noMicrophone
        }
        if built.noInput { teardown(); throw VoiceStartError.noMicrophone }
        if let error = built.startError {
            NSLog("Primus voice: stage=engine-start failed: %@", error.localizedDescription)
            teardown()
            throw error
        }
        guard let engine = built.engine else { teardown(); throw VoiceStartError.noMicrophone }
        guard claim(engine: engine, run: newRun, generation: myGeneration) else {
            // A cancel or a newer start happened while this one was suspended: do not take over the microphone.
            teardown()
            throw CancellationError()
        }
    }

    private func currentGeneration() -> Int { lock.lock(); defer { lock.unlock() }; return generation }

    private func claim(engine: AVAudioEngine, run: RecognitionRun, generation expected: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard generation == expected else { return false }
        // Never leave an earlier engine running with its tap installed: stop it before replacing it.
        if let old = self.engine { old.inputNode.removeTap(onBus: 0); old.stop() }
        self.run?.cancel()
        self.engine = engine; self.run = run
        return true
    }

    /// Turns an audio file into text through the same recogniser the microphone uses. No microphone, no prompts.
    /// Used by the self-test.
    public func transcribe(fileAt url: URL) async throws -> String {
        let file = try AVAudioFile(forReading: url)
        let run = try await makeRun(onPartial: { _ in })
        if run is LegacyRecognitionRun, SFSpeechRecognizer.authorizationStatus() != .authorized {
            run.cancel(); releaseLegacy()
            throw VoicePermissionError.speechDenied
        }
        let frames: AVAudioFrameCount = 4096
        while file.framePosition < file.length {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else { break }
            try file.read(into: buffer, frameCount: frames)
            if buffer.frameLength == 0 { break }
            run.append(buffer)
        }
        let text = await run.finish()
        releaseLegacy()
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public func finish() async -> String {
        let (e, r) = takeActive()
        e?.inputNode.removeTap(onBus: 0); e?.stop()
        guard let r else { return "" }
        let text = await r.finish()
        releaseLegacy()
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public func cancel() async {
        let (e, r) = takeActive()
        e?.inputNode.removeTap(onBus: 0); e?.stop()
        r?.cancel()
        releaseLegacy()
    }

    private func takeActive() -> (AVAudioEngine?, RecognitionRun?) {
        lock.lock(); defer { lock.unlock() }
        generation += 1
        let r = (engine, run); engine = nil; run = nil
        return r
    }

    private func releaseLegacy() {
        lock.lock(); let held = legacyHeld; legacyHeld = false; lock.unlock()
        if held { legacy.relinquish() }
    }

    private func makeRun(onPartial: @escaping @Sendable (String) -> Void) async throws -> RecognitionRun {
        #if compiler(>=6.2)
        var modernError: Error?
        if #available(macOS 26.0, iOS 26.0, *) {
            do { return try await ModernRecognitionRun.make(locale: locale, onPartial: onPartial) }
            catch {
                NSLog("Primus voice: stage=recogniser-modern failed (%@): %@", String(describing: type(of: error)), error.localizedDescription)
                modernError = error
            }
        }
        #else
        let modernError: Error? = nil
        #endif
        do {
            let recogniser = try legacy.acquire()
            lock.withLock { legacyHeld = true }
            return LegacyRecognitionRun(recogniser: recogniser, onPartial: onPartial)
        } catch {
            NSLog("Primus voice: stage=recogniser-legacy failed (%@)", String(describing: type(of: error)))
            // The first failure is the more useful one to show (a model download, say), so it wins.
            throw modernError ?? error
        }
    }
}

/// SFSpeechRecognizer, on-device only (macOS 13+, iOS 16+).
final class LegacyRecognitionRun: RecognitionRun, @unchecked Sendable {
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?
    private let lock = NSLock()
    private var latest = ""
    private var finished = false
    private var waiter: CheckedContinuation<String, Never>?

    init(recogniser: SFSpeechRecognizer, onPartial: @escaping @Sendable (String) -> Void) {
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        task = recogniser.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            if let r = result {
                let text = r.bestTranscription.formattedString
                self.lock.lock(); self.latest = text; self.lock.unlock()
                onPartial(text)
                if r.isFinal { self.complete() }
            }
            if error != nil { self.complete() }
        }
    }

    func append(_ buffer: AVAudioPCMBuffer) { request.append(buffer) }

    func finish() async -> String {
        request.endAudio()
        // Do not wait forever for the final result.
        Task { [weak self] in try? await Task.sleep(nanoseconds: 3_000_000_000); self?.complete() }
        return await withCheckedContinuation { (c: CheckedContinuation<String, Never>) in
            lock.lock()
            if finished { let t = latest; lock.unlock(); c.resume(returning: t) } else { waiter = c; lock.unlock() }
        }
    }

    func cancel() { task?.cancel(); complete() }

    private func complete() {
        lock.lock()
        guard !finished else { lock.unlock(); return }
        finished = true
        let w = waiter; waiter = nil; let t = latest
        lock.unlock()
        w?.resume(returning: t)
    }
}

#if compiler(>=6.2)
/// SpeechAnalyzer + SpeechTranscriber (macOS 26, iOS 26). Built against the Xcode 26 SDK only.
@available(macOS 26.0, iOS 26.0, *)
final class ModernRecognitionRun: RecognitionRun, @unchecked Sendable {
    private let analyzer: SpeechAnalyzer
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?
    private var results: Task<Void, Never>?
    private let lock = NSLock()
    private var finalText = ""
    private var volatileText = ""
    private var droppedFrames = 0
    static let finishTimeoutNanos: UInt64 = 5_000_000_000

    private init(analyzer: SpeechAnalyzer, input: AsyncStream<AnalyzerInput>.Continuation, format: AVAudioFormat) {
        self.analyzer = analyzer; self.input = input; self.format = format
    }

    static func make(locale: Locale, onPartial: @escaping @Sendable (String) -> Void) async throws -> ModernRecognitionRun {
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { throw VoicePermissionError.noRecogniser }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await request.downloadAndInstall()   // one-time model download, then fully on device
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { throw VoicePermissionError.noRecogniser }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        let run = ModernRecognitionRun(analyzer: analyzer, input: continuation, format: format)
        try await analyzer.start(inputSequence: stream)
        run.results = Task { [run] in
            do {
                for try await r in transcriber.results {
                    let text = String(r.text.characters)
                    let all = run.accept(text, isFinal: r.isFinal)
                    onPartial(all)
                }
            } catch {
                NSLog("Primus voice: stage=results failed (%@)", String(describing: type(of: error)))
            }
        }
        return run
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        guard let converted = convert(buffer) else {
            lock.lock(); droppedFrames += 1; let n = droppedFrames; lock.unlock()
            if n == 1 || n % 50 == 0 { NSLog("Primus voice: stage=convert dropped audio buffers (count %d)", n) }
            return
        }
        input.yield(AnalyzerInput(buffer: converted))
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == format { return buffer }
        if converter == nil { converter = AVAudioConverter(from: buffer.format, to: format) }
        guard let converter else { return nil }
        let ratio = format.sampleRate / buffer.format.sampleRate
        guard ratio.isFinite, ratio > 0 else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var supplied = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if supplied { status.pointee = .noDataNow; return nil }
            supplied = true; status.pointee = .haveData; return buffer
        }
        return err == nil ? out : nil
    }

    func finish() async -> String {
        input.finish()
        // A stuck finish must not hang the voice turn: after the timeout, stop the analyzer and answer with what was heard so far.
        // Unstructured tasks race to resume once; a group would wait for the stuck child and defeat the timeout.
        let finished = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            let gate = OneShot(c)
            Task { [analyzer, results] in
                try? await analyzer.finalizeAndFinishThroughEndOfInput()
                await results?.value
                gate.resume(true)
            }
            Task {
                try? await Task.sleep(nanoseconds: Self.finishTimeoutNanos)
                gate.resume(false)
            }
        }
        if !finished {
            results?.cancel()
            await analyzer.cancelAndFinishNow()
        }
        return lock.withLock { finalText + (volatileText.isEmpty ? "" : (finalText.isEmpty ? "" : " ") + volatileText) }
    }

    /// Records one result under the lock and returns everything heard so far. Synchronous, so it is safe from async code.
    fileprivate func accept(_ text: String, isFinal: Bool) -> String {
        lock.withLock {
            if isFinal { finalText += (finalText.isEmpty ? "" : " ") + text; volatileText = "" } else { volatileText = text }
            return finalText + (volatileText.isEmpty ? "" : (finalText.isEmpty ? "" : " ") + volatileText)
        }
    }

    func cancel() {
        input.finish()
        results?.cancel()
        Task { await analyzer.cancelAndFinishNow() }
    }
}
/// Resumes a continuation exactly once, whichever caller gets there first.

private final class OneShot: @unchecked Sendable {

    private let lock = NSLock()

    private var cont: CheckedContinuation<Bool, Never>?

    init(_ c: CheckedContinuation<Bool, Never>) { cont = c }

    func resume(_ v: Bool) {

        lock.lock(); let c = cont; cont = nil; lock.unlock()

        c?.resume(returning: v)

    }

}
#endif
#endif

