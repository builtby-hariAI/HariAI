// Built by Hari - MIT License
import SwiftUI
import HariAICore

@main
struct HariAIApp: App {
    @StateObject private var model = AppModel()

    private var content: some View {
        #if os(macOS)
        RootView().environmentObject(model).frame(minWidth: 420, minHeight: 520)
        #else
        IOSHost(model: model)     // phone and iPad screens: App/iOS
        #endif
    }

    var body: some Scene {
        #if os(macOS)
        WindowGroup { content }
            .defaultSize(width: 1280, height: 720)
            .commands { DockCommands(model: model) }
        Settings { SettingsView().environmentObject(model) }
        #else
        WindowGroup { content }
        #endif
    }
}

#if os(macOS)
struct DockCommands: Commands {
    @ObservedObject var model: AppModel

    var body: some Commands {
        CommandGroup(after: .toolbar) {
            Toggle("Dock screen mode", isOn: $model.dockMode)
                .keyboardShortcut("d", modifiers: [.command, .shift])
        }
    }
}
#endif
