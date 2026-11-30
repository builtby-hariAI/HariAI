// Built by Hari - MIT License
#if os(macOS)
import Foundation
import AVFoundation
import CoreAudio
import AudioToolbox

public struct AudioOutputDevice: Equatable, Sendable, Identifiable {
    public var id: String          // CoreAudio UID, stable across reboots
    public var name: String
    public var isBuiltIn: Bool
    var deviceID: AudioDeviceID
}

/// Output devices on the Mac. The dock or a monitor can silently become the default output,
/// so voice and alarms are pinned to a chosen device (built-in speaker by default).
public enum AudioOutputDevices {
    public static func all() -> [AudioOutputDevice] {
        var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return [] }
        return ids.compactMap { id in
            guard hasOutput(id), let uid = string(id, kAudioDevicePropertyDeviceUID) else { return nil }
            let name = string(id, kAudioObjectPropertyName) ?? uid
            return AudioOutputDevice(id: uid, name: name, isBuiltIn: isBuiltIn(id), deviceID: id)
        }
    }

    public static func builtInSpeaker() -> AudioOutputDevice? { all().first { $0.isBuiltIn } }

    /// Point an engine's output at a device. `uid` nil means the built-in speaker. Call before `engine.start()`.
    /// Returns false if the device is gone or could not be set (the engine then keeps the system default).
    @discardableResult
    public static func pin(_ engine: AVAudioEngine, uid: String?) -> Bool {
        let list = all()
        guard let dev = (uid.flatMap { u in list.first { $0.id == u } }) ?? list.first(where: { $0.isBuiltIn }),
              let unit = engine.outputNode.audioUnit else { return false }
        var id = dev.deviceID
        let st = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &id,
                                      UInt32(MemoryLayout<AudioDeviceID>.size))
        return st == noErr
    }

    // MARK: CoreAudio helpers

    private static func hasOutput(_ id: AudioDeviceID) -> Bool {
        var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeOutput,
                                              mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        return AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr && size > 0
    }

    private static func isBuiltIn(_ id: AudioDeviceID) -> Bool {
        var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyTransportType, mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        var t: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &t) == noErr && t == kAudioDeviceTransportTypeBuiltIn
    }

    private static func string(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
        var addr = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        var ref: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &ref) == noErr, let r = ref else { return nil }
        return r.takeRetainedValue() as String
    }
}
#endif
