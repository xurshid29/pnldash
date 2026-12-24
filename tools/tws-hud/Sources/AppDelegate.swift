import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var statusItem: NSStatusItem!
    private var panel: FloatingHudPanel!
    private var hotKeyManager: HotKeyManager!
    private let store = HudStore()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        setupMenuBar()
        setupPanel()
        setupHotKey()

        store.onPinChanged = { [weak self] pinned in
            self?.panel.level = pinned ? .floating : .floating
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
        let view = HudView(store: store) { [weak self] in
            self?.hidePanel()
        }
        panel = FloatingHudPanel(rootView: view)
        panel.delegate = self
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
            Task { await self?.store.syncTickerFromChrome(silent: false) }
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

        let pin = NSMenuItem(title: "Pin Floating on Top", action: #selector(menuTogglePin), keyEquivalent: "")
        pin.state = store.pinned ? .on : .off
        pin.target = self
        menu.addItem(pin)

        let sync = NSMenuItem(title: "Auto-sync Ticker from Chrome TV", action: #selector(menuToggleSync), keyEquivalent: "")
        sync.state = store.autoSyncChrome ? .on : .off
        sync.target = self
        menu.addItem(sync)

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
    @objc private func menuTogglePin() { store.pinned.toggle() }
    @objc private func menuToggleSync() { store.autoSyncChrome.toggle() }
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

    func togglePanel() {
        if panel.isVisible && (NSApp.isActive || panel.isKeyWindow) {
            hidePanel()
        } else {
            showPanel()
        }
    }

    func showPanel() {
        panel.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
        store.onPanelShown()
    }

    func hidePanel() {
        panel.savePosition()
        panel.orderOut(nil)
        store.onPanelHidden()
    }

    func windowDidMove(_ notification: Notification) {
        panel.savePosition()
    }
}
