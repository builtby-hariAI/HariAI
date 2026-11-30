// Built by Hari - MIT License
import Foundation

/// The alarm and cue sounds, generated in code so the app ships no audio files.
/// Returns a 16-bit mono PCM WAV that AVAudioPlayer can loop.
public enum AlarmTone {
    public static let sampleRate = 44_100

    /// Three soft rising beeps then a short rest (about 2.4 s). Loops until dismissed.
    public static func wavData() -> Data {
        var samples: [Int16] = []
        let beep: [(freq: Double, ms: Int)] = [(880, 180), (988, 180), (1175, 260)]
        for b in beep {
            samples += tone(freq: b.freq, ms: b.ms, volume: 0.5)
            samples += silence(ms: 90)
        }
        samples += silence(ms: 1500)
        return wav(samples)
    }

    /// A very short soft tick, for push-to-talk cues. `rising` is for start, falling for stop.
    public static func cueWav(rising: Bool) -> Data {
        let a: Double = rising ? 660 : 880, b: Double = rising ? 880 : 520
        return wav(tone(freq: a, ms: 45, volume: 0.25) + tone(freq: b, ms: 60, volume: 0.25))
    }

    static func tone(freq: Double, ms: Int, volume: Double) -> [Int16] {
        let n = sampleRate * ms / 1000
        return (0..<n).map { i in
            let t = Double(i) / Double(sampleRate)
            let fade = min(1, Double(i) / 400, Double(n - i) / 400)   // no clicks
            return Int16(max(-1, min(1, sin(2 * .pi * freq * t) * volume * fade)) * 32767)
        }
    }

    static func silence(ms: Int) -> [Int16] { [Int16](repeating: 0, count: sampleRate * ms / 1000) }

    static func wav(_ s: [Int16]) -> Data {
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(s.count * 2)
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes); d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate * 2)); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        for v in s { u16(UInt16(bitPattern: v)) }
        return d
    }
}
