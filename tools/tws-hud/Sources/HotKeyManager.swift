import Carbon
import Foundation

enum HotKeyPreset: String, CaseIterable, Identifiable {
    case optionSpace = "option_space"
    case ctrlShiftSpace = "ctrl_shift_space"
    case cmdShiftT = "cmd_shift_t"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .optionSpace: return "⌥ Space"
        case .ctrlShiftSpace: return "⌃⇧ Space"
        case .cmdShiftT: return "⌘⇧ T"
        }
    }

    var keyCode: UInt32 {
        switch self {
        case .optionSpace, .ctrlShiftSpace: return UInt32(kVK_Space)
        case .cmdShiftT: return UInt32(kVK_ANSI_T)
        }
    }

    var modifiers: UInt32 {
        switch self {
        case .optionSpace: return UInt32(optionKey)
        case .ctrlShiftSpace: return UInt32(controlKey | shiftKey)
        case .cmdShiftT: return UInt32(cmdKey | shiftKey)
        }
    }
}

/// Registers a system-wide macOS hotkey via Carbon `RegisterEventHotKey` (works over every app &
/// fullscreen Spaces without requiring Accessibility permissions).
final class HotKeyManager {
    private var hotKeyRef: EventHotKeyRef?
    private var handlerRef: EventHandlerRef?
    private let onTrigger: () -> Void
    private let signature: OSType = 0x54575348 // 'TWSH'

    init(onTrigger: @escaping () -> Void) {
        self.onTrigger = onTrigger
        installHandler()
    }

    deinit {
        unregister()
        if let handlerRef {
            RemoveEventHandler(handlerRef)
        }
    }

    private func installHandler() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let selfPtr = UnsafeMutableRawPointer(Unmanaged.passUnretained(self).toOpaque())
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, userData in
                guard let userData else { return noErr }
                let mgr = Unmanaged<HotKeyManager>.fromOpaque(userData).takeUnretainedValue()
                if Thread.isMainThread {
                    mgr.onTrigger()
                } else {
                    DispatchQueue.main.async {
                        mgr.onTrigger()
                    }
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            &handlerRef
        )
    }

    func register(preset: HotKeyPreset) {
        unregister()
        let hotKeyID = EventHotKeyID(signature: signature, id: 1)
        RegisterEventHotKey(
            preset.keyCode,
            preset.modifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    func unregister() {
        if let hotKeyRef {
            UnregisterEventHotKey(hotKeyRef)
            self.hotKeyRef = nil
        }
    }
}
