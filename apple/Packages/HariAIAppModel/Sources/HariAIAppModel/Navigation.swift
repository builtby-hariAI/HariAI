// Built by Hari - MIT License
import Foundation

public enum AppSection: String, CaseIterable, Identifiable, Sendable {
    case chat, devices, capture, send, settings
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .chat: return "Chat"
        case .devices: return "Devices"
        case .capture: return "Capture"
        case .send: return "Send"
        case .settings: return "Settings"
        }
    }
    /// SF Symbol names (iOS 16 has all of these).
    public var symbol: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right"
        case .devices: return "desktopcomputer"
        case .capture: return "square.and.pencil"
        case .send: return "paperplane"
        case .settings: return "gearshape"
        }
    }
}

public enum LayoutMode: Equatable, Sendable {
    /// iPhone and narrow iPad windows (Slide Over, Split View thirds): a tab bar.
    case compact
    /// iPad: sidebar plus detail (split view).
    case split

    /// Same 700 pt breakpoint as the Mac/iPad RootView.
    public static func forWidth(_ points: Double) -> LayoutMode { points < 700 ? .compact : .split }

    /// The layout the screen should use. The size class is the primary signal: an iPhone Pro Max in landscape is about
    /// 932 pt wide but still has a compact horizontal size class, and must keep the tab bar. Width is only the fallback
    /// when the environment gives no size class.
    public static func forSizeClass(regularWidth: Bool?, width: Double) -> LayoutMode {
        if let regularWidth { return regularWidth ? .split : .compact }
        return forWidth(width)
    }
}

/// What the app was asked to do from outside: the Action button / Shortcuts / a link (`hariai://...`) or a shared file.
public enum DeepLink: Equatable, Sendable {
    case talk
    case capture(CaptureKind)
    case devices
    case send(files: [URL])
    case settings

    public static let scheme = "hariai"

    public static func parse(_ url: URL) -> DeepLink? {
        if url.isFileURL { return .send(files: [url]) }
        guard url.scheme?.lowercased() == scheme else { return nil }
        let host = (url.host ?? url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))).lowercased()
        switch host {
        case "talk", "chat": return .talk
        case "devices": return .devices
        case "settings": return .settings
        case "capture":
            let kind = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "kind" }?.value
            return .capture(kind == "reminder" ? .reminder : .note)
        default: return nil
        }
    }
}

@MainActor
public final class NavigationState: ViewModel {
    public var selection: AppSection = .chat { willSet { changed() } }
    public var layout: LayoutMode = .compact { willSet { changed() } }
    /// The capture screen reads this once to open on the right tab.
    public var requestedCaptureKind: CaptureKind? { willSet { changed() } }
    /// Files handed to the app (Open in... or a shared link), waiting for the Send screen.
    public var incomingFiles: [URL] = [] { willSet { changed() } }
    /// True when the chat should start listening as soon as it appears (Action button / "talk" link).
    public var startTalking = false { willSet { changed() } }

    public override init() { super.init() }

    /// iPad shows every section in the sidebar; the phone's tab bar shows all five too (they are few).
    public var sections: [AppSection] { AppSection.allCases }

    public func updateWidth(_ points: Double) { let m = LayoutMode.forWidth(points); if m != layout { layout = m } }

    @discardableResult
    public func open(_ url: URL) -> Bool {
        guard let link = DeepLink.parse(url) else { return false }
        handle(link)
        return true
    }

    public func handle(_ link: DeepLink) {
        switch link {
        case .talk: selection = .chat; startTalking = true
        case .capture(let kind): selection = .capture; requestedCaptureKind = kind
        case .devices: selection = .devices
        case .settings: selection = .settings
        case .send(let files): selection = .send; incomingFiles.append(contentsOf: files)
        }
    }

    public func consumeIncomingFiles() -> [URL] { let f = incomingFiles; incomingFiles = []; return f }
    public func consumeCaptureKind() -> CaptureKind? { let k = requestedCaptureKind; requestedCaptureKind = nil; return k }
}
