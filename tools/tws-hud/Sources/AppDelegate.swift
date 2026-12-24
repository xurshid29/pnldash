import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var statusItem: NSStatusItem!
    private var panel: FloatingHudPanel!
    private var hotKeyManager: HotKeyManager!
    private var previousApp: NSRunningApplication?
    private let store = HudStore()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupEditMenu()
        setupMenuBar()
        setupPanel()
        setupHotKey()

        store.onPinChanged = { [weak self] _ in
            self?.updateStatusItem()
        }
        store.onHotKeyChanged = { [weak self] preset in
            self?.hotKeyManager.register(preset: preset)
        }
        store.onStatusBarNeedsUpdate = { [weak self] in
            self?.updateStatusItem()
        }

        // Open HUD on first launch so the operator immediately sees it & can position it.
        showPanel()
    }

    func applicationWillTerminate(_ notification: Notification) {
        store.shutdownManagedBridge()
    }

    /// Gives text fields standard ⌘C / ⌘V / ⌘X / ⌘A / ⌘Z even in a menu-bar (.accessory) app.
    private func setupEditMenu() {
        let mainMenu = NSMenu()
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)
        NSApp.mainMenu = mainMenu
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.image = NSImage(systemSymbolName: "chart.line.uptrend.xyaxis", accessibilityDescription: "TWS HUD")
            btn.imagePosition = .imageLeading
            btn.font = NSFont.monospacedSystemFont(ofSize: 11.5, weight: .semibold)
            btn.target = self
            btn.action = #selector(statusItemClicked(_:))
            btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        updateStatusItem()
    }

    private func updateStatusItem() {
        guard let btn = statusItem?.button else { return }
        btn.title = store.menuBarTitle
    }

    private func setupPanel() {
        panel = FloatingHudPanel()
        panel.delegate = self

        let view = HudView(
            store: store,
            onClose: { [weak self] in self?.hidePanel() },
            onHeightChange: { [weak panel] height in
                panel?.updateContentHeight(height)
            }
        )
        panel.setContent(view)

        panel.onEscape = { [weak self] in
            guard let self else { return }
            if self.store.usingCustomPrice {
                self.store.customPrice = ""
            } else if !self.store.pinned {
                self.hidePanel()
            }
        }
        panel.onCmdEnter = { [weak self] in
            self?.store.submitBuy()
        }
        panel.onCmdShiftEnter = { [weak self] in
            self?.store.submitEma()
        }
        panel.onCmdP = { [weak self] in
            self?.store.runEmaPreview()
        }
        panel.onCmdR = { [weak self] in
            Task { await self?.store.syncTickerFromChrome(silent: false, force: true) }
        }
        panel.onCmdL = { [weak self] in
            self?.store.focusTickerRequest += 1
        }
    }

    private func setupHotKey() {
        hotKeyManager = HotKeyManager { [weak self] in
            self?.togglePanel()
        }
        hotKeyManager.register(preset: store.hotKeyPreset)
    }

    @objc private func statusItemClicked(_ sender: NSStatusBarButton) {
        if let event = NSApp.currentEvent, event.type == .rightMouseUp {
            showContextMenu()
        } else {
            togglePanel()
        }
    }

    private func showContextMenu() {
        let menu = NSMenu()
        let toggle = NSMenuItem(
            title: panel.isVisible ? "Hide HUD (\(store.hotKeyPreset.label))" : "Show HUD (\(store.hotKeyPreset.label))",
            action: #selector(menuToggle),
            keyEquivalent: ""
        )
        toggle.target = self
        menu.addItem(toggle)

        let emaToggle = NSMenuItem(title: "Show EMA / Bounce Controls", action: #selector(menuToggleEmaSection), keyEquivalent: "")
        emaToggle.state = store.showEmaSection ? .on : .off
        emaToggle.target = self
        menu.addItem(emaToggle)

        let pin = NSMenuItem(title: "Keep Open on Esc (Pin)", action: #selector(menuTogglePin), keyEquivalent: "")
        pin.state = store.pinned ? .on : .off
        pin.target = self
        menu.addItem(pin)

        let sync = NSMenuItem(title: "Auto-sync Ticker from Chrome TV", action: #selector(menuToggleSync), keyEquivalent: "")
        sync.state = store.autoSyncChrome ? .on : .off
        sync.target = self
        menu.addItem(sync)

        let resetPos = NSMenuItem(title: "Reset HUD Position", action: #selector(menuResetPosition), keyEquivalent: "")
        resetPos.target = self
        menu.addItem(resetPos)

        menu.addItem(.separator())

        // Hotkey submenu
        let hkItem = NSMenuItem(title: "Global Hotkey", action: nil, keyEquivalent: "")
        let hkMenu = NSMenu()
        for preset in HotKeyPreset.allCases {
            let item = NSMenuItem(title: preset.label, action: #selector(menuSelectHotKey(_:)), keyEquivalent: "")
            item.representedObject = preset.rawValue
            item.state = store.hotKeyPreset == preset ? .on : .off
            item.target = self
            hkMenu.addItem(item)
        }
        hkItem.submenu = hkMenu
        menu.addItem(hkItem)

        menu.addItem(.separator())

        // Bridge lifecycle controls
        let bridgeInfo = NSMenuItem(title: "Bridge: \(store.bridgeProcessState.label)", action: nil, keyEquivalent: "")
        bridgeInfo.isEnabled = false
        menu.addItem(bridgeInfo)

        if store.status == nil && !store.bridgeProcessState.isManaged {
            let startItem = NSMenuItem(title: "Start Bridge", action: #selector(menuStartBridge), keyEquivalent: "")
            startItem.target = self
            menu.addItem(startItem)
        }
        if store.bridgeProcessState.isManaged {
            let restartItem = NSMenuItem(title: "Restart Bridge", action: #selector(menuRestartBridge), keyEquivalent: "")
            restartItem.target = self
            menu.addItem(restartItem)

            let stopItem = NSMenuItem(title: "Stop Bridge", action: #selector(menuStopBridge), keyEquivalent: "")
            stopItem.target = self
            menu.addItem(stopItem)
        }

        let autoStart = NSMenuItem(title: "Auto-start Bridge on Launch", action: #selector(menuToggleAutoStart), keyEquivalent: "")
        autoStart.state = store.autoStartBridge ? .on : .off
        autoStart.target = self
        menu.addItem(autoStart)

        let logItem = NSMenuItem(title: "Open Bridge Log…", action: #selector(menuOpenBridgeLog), keyEquivalent: "")
        logItem.target = self
        menu.addItem(logItem)

        if let st = store.status {
            let halt = NSMenuItem(
                title: st.halted ? "Resume Bridge Orders" : "Halt Bridge Orders",
                action: #selector(menuToggleHalt),
                keyEquivalent: ""
            )
            halt.target = self
            menu.addItem(halt)
        }

        let cfg = NSMenuItem(title: "Locate tws-bridge/config.json…", action: #selector(menuChooseConfig), keyEquivalent: "")
        cfg.target = self
        menu.addItem(cfg)

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit TWS HUD", action: #selector(menuQuit), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)

        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func menuToggle() { togglePanel() }
    @objc private func menuToggleEmaSection() { store.showEmaSection.toggle() }
    @objc private func menuTogglePin() { store.pinned.toggle() }
    @objc private func menuToggleSync() { store.autoSyncChrome.toggle() }
    @objc private func menuResetPosition() {
        panel.resetPosition()
        if !panel.isVisible { showPanel() }
    }
    @objc private func menuStartBridge() { store.startBridge() }
    @objc private func menuRestartBridge() { store.restartBridge() }
    @objc private func menuStopBridge() { store.stopBridge() }
    @objc private func menuToggleAutoStart() { store.autoStartBridge.toggle() }
    @objc private func menuOpenBridgeLog() { store.openBridgeLog() }
    @objc private func menuToggleHalt() { store.toggleHalt() }
    @objc private func menuChooseConfig() { store.chooseConfigFile() }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    @objc private func menuSelectHotKey(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let preset = HotKeyPreset(rawValue: raw) {
            store.hotKeyPreset = preset
        }
    }

    /// Single-press toggle: visible -> instant hide, hidden -> instant show & focus.
    func togglePanel() {
        if panel.isVisible {
            hidePanel()
        } else {
            showPanel()
        }
    }

    func showPanel() {
        if let front = NSWorkspace.shared.frontmostApplication,
           front.bundleIdentifier != Bundle.main.bundleIdentifier {
            previousApp = front
        }
        panel.syncHeightFromHosting()
        panel.orderFrontRegardless()
        panel.makeKey()
        panel.makeFirstResponder(nil)
        NSApp.activate(ignoringOtherApps: true)
        store.isPanelKey = true
        store.isEditingTicker = false
        store.onPanelShown()
        // Clear AppKit's automatic first-responder focus on the ticker field after activation
        // unless the user explicitly focused it (⌘L or click).
        let req = store.focusTickerRequest
        DispatchQueue.main.async { [weak self] in
            guard let self, self.store.focusTickerRequest == req else { return }
            self.panel.makeFirstResponder(nil)
            self.store.isEditingTicker = false
        }
    }

    func hidePanel() {
        let wasActive = NSApp.isActive
        panel.savePosition()
        panel.makeFirstResponder(nil)
        panel.orderOut(nil)
        store.isPanelKey = false
        store.isEditingTicker = false
        store.onPanelHidden()
        if wasActive, let prev = previousApp, !prev.isTerminated {
            prev.activate()
        }
        previousApp = nil
    }

    func windowDidBecomeKey(_ notification: Notification) {
        store.isPanelKey = true
    }

    func windowDidResignKey(_ notification: Notification) {
        store.isPanelKey = false
        store.isEditingTicker = false
        panel.makeFirstResponder(nil)
    }

    func windowDidMove(_ notification: Notification) {
        panel.savePositionIfUserMoved()
    }
}
