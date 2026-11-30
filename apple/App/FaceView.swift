// Built by Hari - MIT License
import SwiftUI

enum FaceState: Equatable { case idle, listening, thinking, speaking }

/// Placeholder robot face: two glowing eyes that blink and drift, a pulse ring while answering, and a waveform
/// while listening. The four final styles (Minimal, Metallic, Pixel, Hologram) come later behind this same view.
struct FaceView: View {
    var state: FaceState
    var glow: Color = Signature.accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion && state == .idle)) { timeline in
            let t = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
            GeometryReader { geo in
                let size = min(geo.size.width, geo.size.height)
                ZStack {
                    pulseRing(size: size, t: t)
                    face(size: size, t: t)
                    if state == .listening { waveform(size: size, t: t) }
                }
                .frame(width: geo.size.width, height: geo.size.height)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(label))
    }

    private var label: String {
        switch state {
        case .idle: return "Assistant face, idle"
        case .listening: return "Assistant face, listening"
        case .thinking: return "Assistant face, thinking"
        case .speaking: return "Assistant face, answering"
        }
    }

    /// 0 when open, 1 when shut, for a quick blink every few seconds.
    private func blink(_ t: Double) -> Double {
        let phase = t.truncatingRemainder(dividingBy: 4.2)
        return phase < 0.14 ? sin(phase / 0.14 * .pi) : 0
    }

    private func pulseRing(size: CGFloat, t: Double) -> some View {
        let active = state == .speaking
        let p = active ? (sin(t * 3) + 1) / 2 : 0
        return Circle()
            .stroke(glow.opacity(active ? 0.55 - 0.3 * p : 0.12), lineWidth: 3 + 5 * p)
            .frame(width: size * (0.82 + 0.06 * p), height: size * (0.82 + 0.06 * p))
    }

    private func face(size: CGFloat, t: Double) -> some View {
        let eyeW = size * 0.15
        let openH = size * 0.24
        let shut = blink(t)
        let eyeH = max(size * 0.02, openH * (1 - 0.92 * shut))
        let drift = state == .thinking ? CGFloat(sin(t * 1.6)) * size * 0.04 : CGFloat(sin(t * 0.5)) * size * 0.012
        let lookUp = state == .thinking ? -size * 0.02 : 0
        return HStack(spacing: size * 0.16) {
            eye(width: eyeW, height: eyeH)
            eye(width: eyeW, height: eyeH)
        }
        .offset(x: drift, y: lookUp)
    }

    private func eye(width: CGFloat, height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: width * 0.45)
            .fill(glow)
            .frame(width: width, height: height)
            .shadow(color: glow.opacity(0.8), radius: 14)
    }

    private func waveform(size: CGFloat, t: Double) -> some View {
        HStack(spacing: size * 0.02) {
            ForEach(0..<9, id: \.self) { i in
                let h = size * (0.04 + 0.05 * abs(sin(t * 6 + Double(i) * 0.7)))
                Capsule().fill(glow.opacity(0.85)).frame(width: size * 0.018, height: h)
            }
        }
        .offset(y: size * 0.27)
    }
}
