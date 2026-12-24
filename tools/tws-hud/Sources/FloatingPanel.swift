import AppKit
import SwiftUI

/// Always-on-top borderless floating HUD panel (Wispr Flow / Raycast style):
/// - Zero show/hide animation latency (`animationBehavior = .none`)
/// - Deterministic top-anchored height sizing (never clips header/footer or slides behind menu bar)
/// - Floats over Chrome, TradingView, TWS, and fullscreen Spaces while remaining draggable anywhere
final class FloatingHudPanel: NSPanel {
    static let panelWidth: CGFloat = 368

    var onEscape: (() -> Void)?
    var onCmdEnter: (() -> Void)?
    var onCmdShiftEnter: (() -> Void)?
    var onCmdP: (() -> Void)?
    var onCmdR: (() -> Void)?
    var onCmdL: (() -> Void)?

    // Stores [minX, maxY] (top-left anchor) so height changes never shift the top header bar.
    private static let topLeftKey = "twsHud.panelTopLeft"

    private var hostingView: NSHostingView<AnyView>?
    private var isProgrammaticResize = false

    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: Self.panelWidth, height: 180),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        isFloatingPanel = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        isMovableByWindowBackground = true
        hidesOnDeactivate = false
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        animationBehavior = .none

        restorePosition()
    }

    func setContent<Content: View>(_ rootView: Content) {
        let hv = NSHostingView(rootView: AnyView(rootView))
        hv.frame = NSRect(x: 0, y: 0, width: Self.panelWidth, height: frame.height)
        hv.autoresizingMask = [.width, .height]
        hostingView = hv
        contentView = hv
        syncHeightFromHosting()
    }

    func syncHeightFromHosting() {
        guard let hv = hostingView else { return }
        hv.layoutSubtreeIfNeeded()
        let fit = hv.fittingSize
        if fit.height.isFinite && fit.height >= 48 {
            updateContentHeight(fit.height)
        }
    }

    func updateContentHeight(_ rawHeight: CGFloat) {
        guard rawHeight.isFinite, rawHeight >= 48 else { return }
        let vf = activeVisibleFrame()
        let next = HudGeometry.resizedFrame(
            current: frame,
            width: Self.panelWidth,
            targetHeight: rawHeight,
            visibleFrame: vf
        )
        let sameHeight = abs(frame.height - next.height) < 0.5
        let sameWidth = abs(frame.width - next.width) < 0.5
        let sameOrigin = abs(frame.origin.x - next.origin.x) < 0.5 && abs(frame.origin.y - next.origin.y) < 0.5
        guard !(sameHeight && sameWidth && sameOrigin) else { return }

        isProgrammaticResize = true
        setFrame(next, display: true, animate: false)
        hostingView?.frame = NSRect(x: 0, y: 0, width: next.width, height: next.height)
        invalidateShadow()
        isProgrammaticResize = false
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
        // ⌘L -> Focus ticker box for manual entry
        if flags == [.command] && event.charactersIgnoringModifiers?.lowercased() == "l" {
            onCmdL?()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    func savePositionIfUserMoved() {
        guard !isProgrammaticResize else { return }
        savePosition()
    }

    func savePosition() {
        UserDefaults.standard.set([Double(frame.minX), Double(frame.maxY)], forKey: Self.topLeftKey)
    }

    func restorePosition() {
        if let arr = UserDefaults.standard.array(forKey: Self.topLeftKey) as? [Double], arr.count == 2 {
            let savedX = CGFloat(arr[0])
            let savedTopY = CGFloat(arr[1])
            let anchorPt = NSPoint(x: savedX + Self.panelWidth * 0.5, y: savedTopY - 24)
            if let screen = NSScreen.screens.first(where: { $0.visibleFrame.insetBy(dx: -40, dy: -40).contains(anchorPt) }) {
                let next = HudGeometry.frameFromTopLeft(
                    x: savedX,
                    topY: savedTopY,
                    width: Self.panelWidth,
                    height: frame.height,
                    visibleFrame: screen.visibleFrame
                )
                isProgrammaticResize = true
                setFrame(next, display: false, animate: false)
                isProgrammaticResize = false
                return
            }
        }
        resetPosition()
    }

    func resetPosition() {
        let vf = screenForCursorOrMain().visibleFrame
        let next = HudGeometry.defaultFrame(width: Self.panelWidth, height: frame.height, visibleFrame: vf)
        isProgrammaticResize = true
        setFrame(next, display: true, animate: false)
        hostingView?.frame = NSRect(x: 0, y: 0, width: next.width, height: next.height)
        invalidateShadow()
        isProgrammaticResize = false
        savePosition()
    }

    private func activeVisibleFrame() -> CGRect {
        let mid = NSPoint(x: frame.midX, y: frame.maxY - 20)
        if let s = NSScreen.screens.first(where: { $0.frame.contains(mid) }) {
            return s.visibleFrame
        }
        return screenForCursorOrMain().visibleFrame
    }

    private func screenForCursorOrMain() -> NSScreen {
        let mouse = NSEvent.mouseLocation
        if let s = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) {
            return s
        }
        return self.screen ?? NSScreen.main ?? NSScreen.screens.first!
    }
}
