// Built by Hari - MIT License
import SwiftUI
import HariAICore

/// The app's face: HariFace from HariAICore (four styles). `level` is the mic or speaker loudness from the voice
/// layer (VoiceFaceLink). The route colour is not used any more; the brain is passed to the face instead.
struct FaceView: View {
    var state: FaceState
    var level: Double = 0
    var brain: FaceBrain = .local
    var style: FaceStyle = .minimal
    var glow: Color = Signature.accent   // kept so old call sites compile

    var body: some View {
        HariFace(state: state, style: style, brain: brain, level: level)
    }
}

extension FaceBrain {
    init(route: RouteTarget?) {
        switch route {
        case .some(.cloud): self = .cloud
        case .some(.home): self = .home
        default: self = .local
        }
    }
}
