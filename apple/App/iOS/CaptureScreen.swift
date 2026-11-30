// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAIAppModel

/// Quick capture: a note (saved into the notes folder, syncs to the hub) or a reminder (local notification).
struct CaptureScreen: View {
    @ObservedObject var vm: QuickCaptureViewModel
    @ObservedObject var nav: NavigationState

    var body: some View {
        IOSScreen(title: "Capture") {
            Picker("Kind", selection: $vm.kind) {
                ForEach(CaptureKind.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)

            IOSCard {
                TextField(vm.kind == .note ? "Write a note" : "Remind me to... (try: in 20 minutes)", text: $vm.text, axis: .vertical)
                    .lineLimit(3...8)
                Text("\(vm.remaining) characters left").font(.system(size: 11)).foregroundColor(Signature.muted)
            }

            if vm.kind == .reminder {
                IOSCard(title: "When") {
                    let p = vm.reminderPreview
                    if let due = p.due, vm.customDue == nil {
                        Text("Understood: \(due.formatted(date: .abbreviated, time: .shortened))").font(.system(size: 14))
                    }
                    DatePicker("Pick a time", selection: Binding(get: { vm.customDue ?? Date().addingTimeInterval(3600) }, set: { vm.customDue = $0 }),
                               in: Date()...)
                    if vm.customDue != nil { Button("Use the time from my words") { vm.customDue = nil }.buttonStyle(QuietButtonStyle()) }
                }
            }

            Button(vm.kind == .note ? "Save note" : "Set reminder") { Task { await vm.save() } }
                .buttonStyle(PrimaryButtonStyle()).disabled(!vm.canSave)
            if let r = vm.result { Text(r).font(.system(size: 13)).foregroundColor(vm.isError ? IOSPalette.dn : IOSPalette.up) }
        }
        .onAppear { if let k = nav.consumeCaptureKind() { vm.kind = k } }
    }
}
#endif
