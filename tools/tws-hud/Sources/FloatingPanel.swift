import AppKit
import SwiftUI

/// Always-on-top floating HUD panel (Wispr Flow style): floats over Chrome, TradingView, TWS, and
/// fullscreen Spaces, accepts keyboard input, remembers its screen position, and supports ⌘↩ / Esc.
final class FloatingHudPanel: NSPanel {
    var onEscape: (() -> Void)?
    var onCmdEnter: (() -> Void)?
    var onCmdShiftEnter: (() -> Void)?
    var onCmdP: (() -> Void)?
    var onCmdR: (() -> Void)?

    private static let frameKey = "twsHud.panelOrigin"

    init<Content: View>(rootView: Content) {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 356, height: 340),
            styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel, .utilityWindow],
            backing: .buffered,
            defer: false
        )
        isFloatingPanel = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        isMovableByWindowBackground = true
        hidesOnDeactivate = false
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        animationBehavior = .utilityWindow

        standardWindowButton(.closeButton)?.isHidden = true
        standardWindowButton(.miniaturizeButton)?.isHidden = true
        standardWindowButton(.zoomButton)?.isHidden = true

        let hosting = NSHostingView(rootView: rootView)
        hosting.sizingOptions = .intrinsicContentSize
        contentView = hosting
        setContentSize(hosting.fittingSize)

        restorePosition()
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let keyCode = event.keyCode
        // ⌘⇧↩ -> EMA Limit / Arm bounce
        if flags == [.command, .shift] && (keyCode == 36 || keyCode == 76) {
            onCmdShiftEnter?()
            return true
        }
        // ⌘↩ -> Primary Buy / custom @ $
        if flags == [.command] && (keyCode == 36 || keyCode == 76) {
            onCmdEnter?()
            return true
        }
        // ⌘P -> Preview EMA
        if flags == [.command] && event.charactersIgnoringModifiers?.lowercased() == "p" {
            onCmdP?()
            return true
        }
        // ⌘R -> Re-sync ticker from Chrome
        if flags == [.command] && event.charactersIgnoringModifiers?.lowercased() == "r" {
            onCmdR?()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    func savePosition() {
        let pt = frame.origin
        UserDefaults.standard.set([Double(pt.x), Double(pt.y)], forKey: Self.frameKey)
    }

    func restorePosition() {
        if let arr = UserDefaults.standard.array(forKey: Self.frameKey) as? [Double], arr.count == 2 {
            let candidate = NSPoint(x: arr[0], y: arr[1])
            // Ensure saved origin is visible on some active screen
            let onScreen = NSScreen.screens.contains { $0.visibleFrame.insetBy(dx: -80, dy: -80).contains(candidate) }
            if onScreen {
                setFrameOrigin(candidate)
                return
            }
        }
        // Default: top-right of the active screen (just under the menu bar, out of chart center)
        if let screen = NSScreen.main ?? NSScreen.screens.first {
            let vf = screen.visibleFrame
            let x = vf.maxX - frame.width - 20
            let y = vf.maxY - frame.height - 20
            setFrameOrigin(NSPoint(x: x, y: y))
        }
    }
}
