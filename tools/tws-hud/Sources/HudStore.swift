import AppKit
import Combine
import Foundation
import UniformTypeIdentifiers

@MainActor
final class HudStore: ObservableObject {
    // MARK: - Connection & Bridge State
    @Published var connection: BridgeConnection?
    @Published var configError: String?
    @Published var status: BridgeStatus?
    @Published var connectionError: String?
    @Published var orders: [BridgeOrderRecord] = []
    @Published var bridgeProcessState: BridgeProcessState = .stopped

    // MARK: - Active Ticker & Chrome Sync
    @Published var ticker: String = "" {
        didSet {
            let clean = ticker.uppercased().filter { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }
            if clean != ticker {
                ticker = clean
                return
            }
            if oldValue != clean {
                // Critical safety rule: never carry a custom price or preview across tickers!
                customPrice = ""
                sellLimitPrice = ""
                emaPreview = nil
                emaPreviewError = nil
                slInput = ""
                tpInput = ""
                lastTickerChangeAt = Date()
            }
        }
    }
    @Published var detectedFromChrome: Bool = false
    @Published var chromePermissionDenied: Bool = false
    @Published var isEditingTicker: Bool = false
    @Published var isPanelKey: Bool = false
    @Published var focusTickerRequest: Int = 0
    private var lastSyncedChromeTicker: String?

    // MARK: - Quick Order Persisted Settings
    @Published var amountUsd: String = "" { didSet { persist("amountUsd", amountUsd) } }
    @Published var takeProfitPct: String = "20" { didSet { persist("takeProfitPct", takeProfitPct) } }
    @Published var stopPct: String = "10" { didSet { persist("stopPct", stopPct) } }
    @Published var askOffsetPct: String = "1" { didSet { persist("askOffsetPct", askOffsetPct) } }
    @Published var maxSpreadPct: String = "0" { didSet { persist("maxSpreadPct", maxSpreadPct) } }
    @Published var customPrice: String = ""

    // MARK: - EMA / Bounce Persisted Settings
    @Published var emaLen: String = "7" { didSet { persist("emaLen", emaLen); clearPreview() } }
    @Published var emaTf: EmaTimeframe = .m15 { didSet { persist("emaTf", emaTf.rawValue); clearPreview() } }
    @Published var emaOffsetPct: String = "1" { didSet { persist("emaOffsetPct", emaOffsetPct); clearPreview() } }
    @Published var gtd: GtdOption = .auto { didSet { persist("gtd", gtd.rawValue); clearPreview() } }
    @Published var followEma: Bool = false { didSet { persist("followEma", followEma) } }
    @Published var projectEma: Bool = true { didSet { persist("projectEma", projectEma); clearPreview() } }
    @Published var confirmBounce: Bool = true { didSet { persist("confirmBounce", confirmBounce) } }
    @Published var bouncePct: String = "2" { didSet { persist("bouncePct", bouncePct) } }
    @Published var maxDipPct: String = "5" { didSet { persist("maxDipPct", maxDipPct) } }
    @Published var maxPullbackPct: String = "20" { didSet { persist("maxPullbackPct", maxPullbackPct) } }
    @Published var confirmSec: String = "15" { didSet { persist("confirmSec", confirmSec) } }
    @Published var reclaimTarget: Bool = true { didSet { persist("reclaimTarget", reclaimTarget) } }
    @Published var eodExit: EodExitOption = .rthClose { didSet { persist("eodExit", eodExit.rawValue); clearPreview() } }

    // MARK: - Position Management Drafts
    @Published var partialSellPct: String = "33"
    @Published var sellLimitPrice: String = ""
    @Published var slInput: String = ""
    @Published var tpInput: String = ""
    @Published var slEmaLen: String = "7" { didSet { persist("slEmaLen", slEmaLen) } }
    @Published var slEmaTf: EmaTimeframe = .m1 { didSet { persist("slEmaTf", slEmaTf.rawValue) } }
    @Published var slEmaOffsetPct: String = "0.5" { didSet { persist("slEmaOffsetPct", slEmaOffsetPct) } }

    // MARK: - HUD Behavior Preferences
    @Published var pinned: Bool = false { didSet { persist("pinned", pinned); onPinChanged?(pinned) } }
    @Published var autoSyncChrome: Bool = true { didSet { persist("autoSyncChrome", autoSyncChrome) } }
    @Published var autoStartBridge: Bool = true { didSet { persist("autoStartBridge", autoStartBridge) } }
    @Published var showEmaSection: Bool = true { didSet { persist("showEmaSection", showEmaSection) } }
    @Published var showPositionAdvanced: Bool = false { didSet { persist("showPositionAdvanced", showPositionAdvanced) } }
    @Published var hotKeyPreset: HotKeyPreset = .optionSpace {
        didSet {
            persist("hotKeyPreset", hotKeyPreset.rawValue)
            onHotKeyChanged?(hotKeyPreset)
        }
    }

    // MARK: - Transient UI State
    @Published var isVisible: Bool = false
    @Published var sendingKind: String? = nil // "buy" | "ema" | "order:<id>" | "arm:<id>"
    @Published var previewLoading: Bool = false
    @Published var emaPreview: BridgePreview? = nil
    @Published var emaPreviewError: String? = nil
    @Published var bannerText: String? = nil
    @Published var bannerIsError: Bool = false

    var onPinChanged: ((Bool) -> Void)?
    var onHotKeyChanged: ((HotKeyPreset) -> Void)?
    var onStatusBarNeedsUpdate: (() -> Void)?

    private let client = BridgeClient()
    private let supervisor = BridgeSupervisor()
    private let defaults = UserDefaults.standard
    private let prefix = "twsHud."
    private var pollTask: Task<Void, Never>?
    private var chromeTask: Task<Void, Never>?
    private var bannerTask: Task<Void, Never>?
    private var lastTickerChangeAt: Date = .distantPast
    private var lastFastPollUntil: Date = .distantPast
    private var bootstrappedBridge = false

    init() {
        supervisor.onStateChange = { [weak self] st in
            self?.bridgeProcessState = st
            self?.onStatusBarNeedsUpdate?()
        }
        loadPrefs()
        reloadConfig()
        startPolling()
    }

    private func persist(_ key: String, _ value: Any) {
        defaults.set(value, forKey: prefix + key)
    }

    private func loadPrefs() {
        if let s = defaults.string(forKey: prefix + "amountUsd") { amountUsd = s }
        if let s = defaults.string(forKey: prefix + "takeProfitPct") { takeProfitPct = s }
        if let s = defaults.string(forKey: prefix + "stopPct") { stopPct = s }
        if let s = defaults.string(forKey: prefix + "askOffsetPct") { askOffsetPct = s }
        if let s = defaults.string(forKey: prefix + "maxSpreadPct") { maxSpreadPct = s }
        if let s = defaults.string(forKey: prefix + "emaLen") { emaLen = s }
        if let s = defaults.string(forKey: prefix + "emaTf"), let tf = EmaTimeframe(rawValue: s) { emaTf = tf }
        if let s = defaults.string(forKey: prefix + "emaOffsetPct") { emaOffsetPct = s }
        if let s = defaults.string(forKey: prefix + "gtd"), let g = GtdOption(rawValue: s) { gtd = g }
        if defaults.object(forKey: prefix + "followEma") != nil { followEma = defaults.bool(forKey: prefix + "followEma") }
        if defaults.object(forKey: prefix + "projectEma") != nil { projectEma = defaults.bool(forKey: prefix + "projectEma") }
        if defaults.object(forKey: prefix + "confirmBounce") != nil { confirmBounce = defaults.bool(forKey: prefix + "confirmBounce") }
        if let s = defaults.string(forKey: prefix + "bouncePct") { bouncePct = s }
        if let s = defaults.string(forKey: prefix + "maxDipPct") { maxDipPct = s }
        if let s = defaults.string(forKey: prefix + "maxPullbackPct") { maxPullbackPct = s }
        if let s = defaults.string(forKey: prefix + "confirmSec") { confirmSec = s }
        if defaults.object(forKey: prefix + "reclaimTarget") != nil { reclaimTarget = defaults.bool(forKey: prefix + "reclaimTarget") }
        if let s = defaults.string(forKey: prefix + "eodExit"), let opt = EodExitOption(rawValue: s) { eodExit = opt } else { eodExit = emaTf.defaultBouncePreset.eodExit }
        if let s = defaults.string(forKey: prefix + "slEmaLen") { slEmaLen = s }
        if let s = defaults.string(forKey: prefix + "slEmaTf"), let tf = EmaTimeframe(rawValue: s) { slEmaTf = tf }
        if let s = defaults.string(forKey: prefix + "slEmaOffsetPct") { slEmaOffsetPct = s }
        if defaults.object(forKey: prefix + "pinned") != nil { pinned = defaults.bool(forKey: prefix + "pinned") }
        if defaults.object(forKey: prefix + "autoSyncChrome") != nil { autoSyncChrome = defaults.bool(forKey: prefix + "autoSyncChrome") }
        if defaults.object(forKey: prefix + "autoStartBridge") != nil { autoStartBridge = defaults.bool(forKey: prefix + "autoStartBridge") }
        if defaults.object(forKey: prefix + "showEmaSection") != nil { showEmaSection = defaults.bool(forKey: prefix + "showEmaSection") }
        if defaults.object(forKey: prefix + "showPositionAdvanced") != nil { showPositionAdvanced = defaults.bool(forKey: prefix + "showPositionAdvanced") }
        if let s = defaults.string(forKey: prefix + "hotKeyPreset"), let hk = HotKeyPreset(rawValue: s) { hotKeyPreset = hk }
    }

    func clearPreview() {
        emaPreview = nil
        emaPreviewError = nil
    }

    /// Switches EMA timeframe and loads its recommended bounce guard defaults (user can still edit freely afterwards).
    func selectEmaTimeframe(_ tf: EmaTimeframe) {
        guard tf != emaTf else { return }
        emaTf = tf
        let preset = tf.defaultBouncePreset
        bouncePct = preset.bouncePct
        maxDipPct = preset.maxDipPct
        maxPullbackPct = preset.maxPullbackPct
        confirmSec = preset.confirmSec
        eodExit = preset.eodExit
    }

    func reloadConfig() {
        switch BridgeConfigLoader.load() {
        case .ok(let conn):
            connection = conn
            configError = nil
            Task { await bootstrapOrRefresh() }
        case .error(let msg):
            connection = nil
            configError = msg
            status = nil
            orders = []
            onStatusBarNeedsUpdate?()
        }
    }

    private func bootstrapOrRefresh() async {
        await refreshNow()
        guard !bootstrappedBridge else { return }
        bootstrappedBridge = true
        guard autoStartBridge, status == nil, let conn = connection else { return }
        // Bridge is not running yet — auto-start it as a managed child process!
        supervisor.start(configPath: conn.configPath, autoRestartOnCrash: true)
        lastFastPollUntil = Date().addingTimeInterval(15)
        for _ in 0..<8 {
            try? await Task.sleep(nanoseconds: 350_000_000)
            await refreshNow()
            if status != nil { break }
        }
    }

    func startBridge() {
        guard let conn = connection else {
            chooseConfigFile()
            return
        }
        if status != nil {
            showBanner("tws-bridge is already running", isError: false)
            return
        }
        supervisor.start(configPath: conn.configPath, autoRestartOnCrash: autoStartBridge)
        lastFastPollUntil = Date().addingTimeInterval(15)
        showBanner("Starting tws-bridge…", isError: false)
        Task {
            for _ in 0..<10 {
                try? await Task.sleep(nanoseconds: 350_000_000)
                await refreshNow()
                if status != nil {
                    showBanner("tws-bridge started", isError: false)
                    break
                }
            }
        }
    }

    func restartBridge() {
        guard let conn = connection else { return }
        let port = conn.baseURL.port ?? 8765
        let wasExternal = !supervisor.state.isManaged && status != nil
        showBanner(wasExternal ? "Taking over & restarting tws-bridge…" : "Restarting tws-bridge…", isError: false)
        Task {
            if let err = await supervisor.restartOrTakeOver(
                configPath: conn.configPath,
                port: port,
                autoRestartOnCrash: autoStartBridge
            ) {
                showBanner(err, isError: true)
                return
            }
            lastFastPollUntil = Date().addingTimeInterval(15)
            for _ in 0..<12 {
                try? await Task.sleep(nanoseconds: 350_000_000)
                await refreshNow()
                if status != nil {
                    showBanner("tws-bridge restarted", isError: false)
                    break
                }
            }
        }
    }

    func stopBridge() {
        if supervisor.state.isManaged {
            supervisor.stop()
            status = nil
            orders = []
            connectionError = "tws-bridge stopped"
            showBanner("tws-bridge stopped", isError: false)
            onStatusBarNeedsUpdate?()
            return
        }
        guard let conn = connection else { return }
        let port = conn.baseURL.port ?? 8765
        showBanner("Stopping tws-bridge…", isError: false)
        Task {
            let res = await supervisor.stopExternal(configPath: conn.configPath, port: port)
            if let err = res.error {
                showBanner(err, isError: true)
                return
            }
            status = nil
            orders = []
            connectionError = "tws-bridge stopped"
            showBanner("tws-bridge stopped", isError: false)
            onStatusBarNeedsUpdate?()
        }
    }

    func openBridgeLog() {
        if let url = supervisor.logFileURL, FileManager.default.fileExists(atPath: url.path) {
            NSWorkspace.shared.open(url)
            return
        }
        if let conn = connection {
            let logDir = BridgeSupervisor.bridgeDirectory(fromConfigPath: conn.configPath).appendingPathComponent("logs")
            NSWorkspace.shared.open(logDir)
        }
    }

    func shutdownManagedBridge() {
        supervisor.stop()
    }

    func chooseConfigFile() {
        let panel = NSOpenPanel()
        panel.title = "Locate tools/tws-bridge/config.json"
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        if panel.runModal() == .OK, let url = panel.url {
            BridgeConfigLoader.saveCustomPath(url.path)
            reloadConfig()
            showBanner("Loaded bridge config", isError: false)
        }
    }

    // MARK: - Polling & Chrome Ticker Sync

    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshNow()
                let fast = self?.wantsFastPoll ?? false
                let ns: UInt64 = fast ? 1_500_000_000 : 5_000_000_000
                try? await Task.sleep(nanoseconds: ns)
            }
        }
        chromeTask?.cancel()
        chromeTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 450_000_000)
                guard let self else { continue }
                let activelyTyping = self.isPanelKey && self.isEditingTicker
                if self.isVisible && self.autoSyncChrome && !activelyTyping {
                    await self.syncTickerFromChrome(silent: true, force: false)
                }
            }
        }
    }

    private var wantsFastPoll: Bool {
        isVisible
            || Date() < lastFastPollUntil
            || !liveOrders.isEmpty
            || !activeArmed.isEmpty
    }

    func refreshNow() async {
        guard let conn = connection else {
            onStatusBarNeedsUpdate?()
            return
        }
        do {
            async let s = client.status(conn: conn)
            async let o = client.orders(conn: conn)
            let (st, ord) = try await (s, o)
            self.status = st
            self.orders = ord
            self.connectionError = nil
            if !supervisor.state.isManaged {
                supervisor.markExternalRunning()
            }
        } catch let err as BridgeApiError {
            self.status = nil
            self.connectionError = err.message
            if err.code == "unreachable" {
                supervisor.markExternalGone()
            }
        } catch {
            self.status = nil
            self.connectionError = error.localizedDescription
            supervisor.markExternalGone()
        }
        onStatusBarNeedsUpdate?()
    }

    func syncTickerFromChrome(silent: Bool = false, force: Bool = true) async {
        let res = await ChromeTickerDetector.detectActiveTicker()
        chromePermissionDenied = res.permissionDenied
        if let sym = res.ticker {
            let adopt = HudGeometry.shouldAdoptChromeTicker(
                detected: sym,
                currentTicker: ticker,
                lastSynced: lastSyncedChromeTicker,
                force: force
            )
            lastSyncedChromeTicker = sym
            if adopt {
                if sym != ticker {
                    ticker = sym
                }
                detectedFromChrome = true
            }
        } else if !silent {
            if res.permissionDenied {
                showBanner("Allow Automation for Chrome in System Settings → Privacy", isError: true)
            } else {
                showBanner("No TradingView symbol found in Chrome's active tab", isError: false)
            }
        }
    }

    func onPanelShown() {
        isVisible = true
        Task { await refreshNow() }
        if autoSyncChrome {
            Task { await syncTickerFromChrome(silent: true, force: true) }
        }
    }

    func onPanelHidden() {
        isVisible = false
    }

    // MARK: - Derived State

    var liveOrders: [BridgeOrderRecord] {
        orders.filter { $0.isLive }
            .sorted { $0.placed_at > $1.placed_at }
    }

    var activeArmed: [BridgeArmedBounce] {
        (status?.armed ?? []).filter { $0.isActive }
    }

    var tickerLiveOrders: [BridgeOrderRecord] {
        guard !ticker.isEmpty else { return [] }
        return liveOrders.filter { $0.ticker == ticker }
    }

    var tickerActiveArm: BridgeArmedBounce? {
        guard !ticker.isEmpty else { return nil }
        return activeArmed.first { $0.ticker == ticker }
    }

    var tickerHasActiveWork: Bool {
        !tickerLiveOrders.isEmpty || tickerActiveArm != nil
    }

    var activeTickersSummary: [(ticker: String, badge: String, kind: String)] {
        var map: [String: (String, String)] = [:]
        for a in activeArmed {
            let badge = a.tfLabel.map { "ARM \($0)" } ?? "ARM"
            map[a.ticker] = (badge, "armed")
        }
        for o in liveOrders {
            if o.held > 0 {
                map[o.ticker] = ("HOLD", "held")
            } else if map[o.ticker]?.1 != "held" {
                map[o.ticker] = ("LMT", "waiting")
            }
        }
        return map.keys.sorted().compactMap { k in
            guard let v = map[k] else { return nil }
            return (ticker: k, badge: v.0, kind: v.1)
        }
    }

    var menuBarTitle: String {
        if case .starting = bridgeProcessState {
            return " starting…"
        }
        if configError != nil || connectionError != nil {
            return " off"
        }
        guard let st = status else { return " …" }
        let heldCount = liveOrders.filter { $0.held > 0 }.count
        let waitCount = liveOrders.filter { $0.held == 0 }.count
        let armCount = activeArmed.count
        let dataWarn = st.hasMarketDataIssue ? " ⚠" : ""
        if heldCount > 0 { return " \(heldCount) HOLD\(dataWarn)" }
        if st.hasMarketDataIssue { return " ⚠ DATA" }
        if armCount > 0 { return " \(armCount) ARM" }
        if waitCount > 0 { return " \(waitCount) LMT" }
        if st.isLiveAccount { return st.canOrder ? " LIVE" : " LIVE·off" }
        if st.halted { return " halted" }
        if !st.tws.connected { return " TWS off" }
        return st.canOrder ? " paper" : " off"
    }

    // MARK: - Validation & Display Text

    var validTicker: Bool {
        ticker.range(of: #"^[A-Z]{1,6}(?:[.-][A-Z])?$"#, options: .regularExpression) != nil
    }

    var parsedUsd: Double? {
        let s = amountUsd.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return nil }
        guard let v = Double(s), v >= 1, v <= 100_000 else { return .nan }
        return v
    }

    var usdInvalid: Bool {
        if let v = parsedUsd { return v.isNaN }
        return false
    }

    var overMaxNotional: Bool {
        guard let v = parsedUsd, !v.isNaN, let cap = status?.limits.maxNotionalUsd else { return false }
        return v > cap
    }

    var effectiveSizeLabel: String {
        if let v = parsedUsd, !v.isNaN { return BridgeFormat.usd(v) }
        if let def = status?.order.amountUsd, def > 0 { return BridgeFormat.usd(def) }
        if let q = status?.order.qty { return "\(q) sh" }
        return "$500"
    }

    var usingCustomPrice: Bool {
        !customPrice.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var parsedCustomPrice: Double? {
        let s = customPrice.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "$", with: "")
        if s.isEmpty { return nil }
        guard let v = Double(s), v > 0, v < 100_000 else { return .nan }
        return v
    }

    var customPriceValid: Bool {
        guard let v = parsedCustomPrice else { return false }
        return !v.isNaN
    }

    var usingSellLimitPrice: Bool {
        !sellLimitPrice.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var parsedSellLimitPrice: Double? {
        let s = sellLimitPrice.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "$", with: "")
        if s.isEmpty { return nil }
        guard let v = Double(s), v > 0, v < 100_000 else { return .nan }
        return v
    }

    var sellLimitPriceValid: Bool {
        guard let v = parsedSellLimitPrice else { return false }
        return !v.isNaN
    }

    var tpVal: Double? {
        guard let v = Double(takeProfitPct.trimmingCharacters(in: .whitespaces)), v >= 0, v <= 100 else { return nil }
        return v
    }

    var slVal: Double? {
        guard let v = Double(stopPct.trimmingCharacters(in: .whitespaces)), v >= 0, v <= 50 else { return nil }
        return v
    }

    var askOffVal: Double? {
        guard let v = Double(askOffsetPct.trimmingCharacters(in: .whitespaces)), v >= 0, v <= 5 else { return nil }
        return v
    }

    var maxSprVal: Double? {
        let s = maxSpreadPct.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return 0 }
        guard let v = Double(s), v >= 0, v <= 20 else { return nil }
        return v
    }

    var emaLenVal: Int? {
        guard let v = Int(emaLen.trimmingCharacters(in: .whitespaces)), v >= 2, v <= 200 else { return nil }
        return v
    }

    var emaOffVal: Double? {
        guard let v = Double(emaOffsetPct.trimmingCharacters(in: .whitespaces)), v >= 0, v <= 10 else { return nil }
        return v
    }

    var bounceVal: Double? {
        guard let v = Double(bouncePct.trimmingCharacters(in: .whitespaces)), v >= 0.5, v <= 10 else { return nil }
        return v
    }

    var maxDipVal: Double? {
        guard let v = Double(maxDipPct.trimmingCharacters(in: .whitespaces)), v >= 1, v <= 15 else { return nil }
        return v
    }

    var maxPullbackVal: Double? {
        let s = maxPullbackPct.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return 0 }
        guard let v = Double(s), v >= 0, v <= 60 else { return nil }
        return v
    }

    var confirmSecVal: Int? {
        let s = confirmSec.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return 0 }
        guard let v = Int(s), v >= 0, v <= 300 else { return nil }
        return v
    }

    var canClickBuy: Bool {
        guard let st = status, st.canOrder, validTicker, !tickerHasActiveWork, sendingKind == nil else { return false }
        if usdInvalid || overMaxNotional || tpVal == nil || slVal == nil { return false }
        if usingCustomPrice {
            guard customPriceValid, st.quick_controls == true else { return false }
            if confirmBounce {
                guard st.bounce_entry == true, bounceVal != nil, maxDipVal != nil, maxPullbackVal != nil, confirmSecVal != nil else { return false }
            }
            return true
        }
        return askOffVal != nil && maxSprVal != nil
    }

    var canClickEma: Bool {
        guard let st = status, st.canOrder, st.ema_limit == true, validTicker, !tickerHasActiveWork, sendingKind == nil else { return false }
        if usdInvalid || overMaxNotional || emaLenVal == nil || emaOffVal == nil || tpVal == nil || slVal == nil { return false }
        if projectEma && st.ema_project != true { return false }
        if gtd != .auto && st.ema_valid_sec != true { return false }
        if confirmBounce && (st.bounce_entry != true || bounceVal == nil || maxDipVal == nil || maxPullbackVal == nil || confirmSecVal == nil) { return false }
        return true
    }

    var buyButtonTitle: String {
        if sendingKind == "buy" {
            return (usingCustomPrice && confirmBounce) ? "arming…" : "sending…"
        }
        let live = status?.isLiveAccount == true
        if usingCustomPrice, let px = parsedCustomPrice, !px.isNaN {
            if confirmBounce {
                return "\(live ? "Arm LIVE" : "Arm bounce") \(effectiveSizeLabel) @ \(BridgeFormat.px(px))"
            }
            return "\(live ? "Limit LIVE" : "Limit") \(effectiveSizeLabel) @ \(BridgeFormat.px(px))"
        }
        return "\(live ? "Buy LIVE" : "Buy") \(effectiveSizeLabel)"
    }

    var buySubline: String {
        if overMaxNotional, let v = parsedUsd, let cap = status?.limits.maxNotionalUsd {
            return "\(BridgeFormat.usd(v)) exceeds bridge max (\(BridgeFormat.usd(cap)))"
        }
        if usingCustomPrice && !customPriceValid {
            return "Enter a valid price > 0 (or clear for live ask)"
        }
        let tpTxt = (tpVal ?? 0) > 0 ? "TP +\(BridgeFormat.trimNum(tpVal ?? 0))%" : "no TP"
        let slTxt = (slVal ?? 0) > 0 ? "SL −\(BridgeFormat.trimNum(slVal ?? 0))%" : "no SL"
        if usingCustomPrice, let px = parsedCustomPrice, !px.isNaN {
            let minGtd = gtd.minutes ?? ((status?.order.entryLimitValidSec ?? 600) / 60)
            let gtdTxt = BridgeFormat.gtdMin(minGtd)
            if confirmBounce {
                let bp = BridgeFormat.trimNum(bounceVal ?? 2)
                let ap = BridgeFormat.trimNum(maxDipVal ?? 5)
                let recl = reclaimTarget ? " & ≥lvl" : ""
                let md = (maxPullbackVal ?? 20) > 0 ? " · max −\(BridgeFormat.trimNum(maxPullbackVal ?? 20))%" : ""
                let hs = (confirmSecVal ?? 15) > 0 ? " · \(confirmSecVal ?? 15)s" : ""
                return "touch ≤ \(BridgeFormat.px(px)) → +\(bp)%\(recl)\(hs) · abort −\(ap)%\(md) · \(tpTxt) · \(slTxt) · \(gtdTxt)"
            }
            return "resting limit · \(tpTxt) · \(slTxt) · \(gtdTxt)"
        }
        let off = BridgeFormat.trimNum(askOffVal ?? 1)
        let spr = (maxSprVal ?? 0) > 0 ? " · spr ≤ \(BridgeFormat.trimNum(maxSprVal ?? 0))%" : ""
        return "ask +\(off)%\(spr) · \(tpTxt) · \(slTxt)"
    }

    var emaButtonTitle: String {
        if sendingKind == "ema" {
            return confirmBounce ? "arming…" : "calculating EMA…"
        }
        let live = status?.isLiveAccount == true
        let len = emaLenVal ?? 7
        let kind = projectEma ? "Proj EMA\(len)" : "EMA\(len)"
        let off = (emaOffVal ?? 0) > 0 ? " +\(BridgeFormat.trimNum(emaOffVal ?? 0))%" : ""
        if confirmBounce {
            return "\(live ? "Arm LIVE" : "Arm bounce") \(effectiveSizeLabel) @ \(emaTf.label) \(kind)\(off)"
        }
        return "\(live ? "Limit LIVE" : "Limit") \(effectiveSizeLabel) @ \(emaTf.label) \(kind)\(off)"
    }

    var emaCollapsedSummary: String {
        let len = emaLenVal ?? 7
        let kind = projectEma ? "Proj EMA\(len)" : "EMA\(len)"
        let off = (emaOffVal ?? 0) > 0 ? " +\(BridgeFormat.trimNum(emaOffVal ?? 0))%" : ""
        let mode = confirmBounce ? " · bounce" : ""
        return "\(emaTf.label) \(kind)\(off)\(mode)"
    }

    var emaSubline: String {
        let tpTxt = (tpVal ?? 0) > 0 ? "TP +\(BridgeFormat.trimNum(tpVal ?? 0))%" : "no TP"
        let slTxt = (slVal ?? 0) > 0 ? "SL −\(BridgeFormat.trimNum(slVal ?? 0))%" : "no SL"
        let minGtd = gtd.minutes ?? emaTf.defaultGtdMin
        let gtdTxt = BridgeFormat.gtdMin(minGtd)
        let fol = followEma ? " · follow ↑" : ""
        let eodTxt = eodExit != .off ? " · EOD \(eodExit.rawValue)" : ""
        if confirmBounce {
            let bp = BridgeFormat.trimNum(bounceVal ?? 2)
            let ap = BridgeFormat.trimNum(maxDipVal ?? 5)
            let recl = reclaimTarget ? " & ≥lvl" : ""
            let md = (maxPullbackVal ?? 20) > 0 ? " · max −\(BridgeFormat.trimNum(maxPullbackVal ?? 20))%" : ""
            let hs = (confirmSecVal ?? 15) > 0 ? " · \(confirmSecVal ?? 15)s" : ""
            return "touch → +\(bp)%\(recl)\(hs) · abort −\(ap)%\(md) · \(tpTxt) · \(slTxt) · \(gtdTxt)\(eodTxt)\(fol)"
        }
        return "\(tpTxt) · \(slTxt) · \(gtdTxt)\(eodTxt)\(fol)"
    }

    // MARK: - Actions

    private func buildEmaBody() -> [String: Any]? {
        guard let len = emaLenVal, let off = emaOffVal, let tp = tpVal, let sl = slVal else { return nil }
        var body: [String: Any] = [
            "ticker": ticker,
            "quick": true,
            "entry": "limit",
            "stage": "manual_ema",
            "ema_len": len,
            "ema_tf": emaTf.rawValue,
            "ema_offset_pct": off,
            "take_profit_pct": tp,
            "stop_pct": sl,
        ]
        if status?.quick_controls == true, let usd = parsedUsd, !usd.isNaN {
            body["amount_usd"] = usd
        }
        if followEma { body["follow_ema"] = true }
        if projectEma { body["project_ema"] = true }
        if let m = gtd.minutes { body["valid_sec"] = m * 60 }
        if let eod = eodExit.apiValue { body["eod_exit"] = eod }
        return body
    }

    private func buildBuyBody() -> [String: Any]? {
        guard let tp = tpVal, let sl = slVal else { return nil }
        if usingCustomPrice, let px = parsedCustomPrice, !px.isNaN {
            var body: [String: Any] = [
                "ticker": ticker,
                "quick": true,
                "entry": "limit",
                "stage": "manual_limit",
                "limit_price": px,
                "take_profit_pct": tp,
                "stop_pct": sl,
            ]
            if let usd = parsedUsd, !usd.isNaN { body["amount_usd"] = usd }
            if let m = gtd.minutes { body["valid_sec"] = m * 60 }
            if let eod = eodExit.apiValue { body["eod_exit"] = eod }
            return body
        }
        guard let off = askOffVal, let spr = maxSprVal else { return nil }
        var body: [String: Any] = [
            "ticker": ticker,
            "quick": true,
            "stage": "manual",
        ]
        if status?.quick_controls == true {
            body["limit_offset_pct"] = off
            body["take_profit_pct"] = tp
            body["stop_pct"] = sl
            if let usd = parsedUsd, !usd.isNaN { body["amount_usd"] = usd }
            if spr > 0 { body["max_spread_pct"] = spr }
        }
        return body
    }

    private func tickerJustChangedGuard() -> Bool {
        if Date().timeIntervalSince(lastTickerChangeAt) < 0.5 {
            showBanner("Ticker just changed — press again to confirm \(ticker)", isError: true)
            return true
        }
        return false
    }

    func submitBuy() {
        guard canClickBuy, let conn = connection, var body = buildBuyBody() else { return }
        if tickerJustChangedGuard() { return }
        let isCustomArm = usingCustomPrice && confirmBounce
        let isCustom = usingCustomPrice
        let sym = ticker
        if isCustomArm {
            body["bounce_pct"] = bounceVal ?? 2
            body["max_dip_pct"] = maxDipVal ?? 5
            body["max_pullback_pct"] = maxPullbackVal ?? 20
            body["confirm_sec"] = confirmSecVal ?? 15
            body["reclaim_target"] = reclaimTarget
        }
        if isCustom { customPrice = "" }
        sendingKind = "buy"
        lastFastPollUntil = Date().addingTimeInterval(60)
        Task {
            defer { sendingKind = nil }
            do {
                if isCustomArm {
                    let armed = try await client.arm(conn: conn, body: body)
                    showBanner("Armed \(sym) @ \(BridgeFormat.px(armed.target))", isError: false)
                } else {
                    let res = try await client.order(conn: conn, body: body)
                    showBanner("Sent \(sym): \(res.qty) @ \(BridgeFormat.px(res.limit))", isError: false)
                }
            } catch {
                showBanner(error.localizedDescription, isError: true)
            }
            await refreshNow()
        }
    }

    func submitEma() {
        guard canClickEma, let conn = connection, var body = buildEmaBody() else { return }
        if tickerJustChangedGuard() { return }
        let armMode = confirmBounce
        let sym = ticker
        if armMode {
            body["bounce_pct"] = bounceVal ?? 2
            body["max_dip_pct"] = maxDipVal ?? 5
            body["max_pullback_pct"] = maxPullbackVal ?? 20
            body["confirm_sec"] = confirmSecVal ?? 15
            body["reclaim_target"] = reclaimTarget
        }
        clearPreview()
        sendingKind = "ema"
        lastFastPollUntil = Date().addingTimeInterval(60)
        Task {
            defer { sendingKind = nil }
            do {
                if armMode {
                    let armed = try await client.arm(conn: conn, body: body)
                    showBanner("Armed \(sym) @ \(BridgeFormat.px(armed.target))", isError: false)
                } else {
                    let res = try await client.order(conn: conn, body: body)
                    showBanner("Limit \(sym): \(res.qty) @ \(BridgeFormat.px(res.limit))", isError: false)
                }
            } catch {
                showBanner(error.localizedDescription, isError: true)
            }
            await refreshNow()
        }
    }

    func runEmaPreview() {
        guard canClickEma, !previewLoading, let conn = connection, let body = buildEmaBody() else { return }
        previewLoading = true
        emaPreviewError = nil
        let targetTicker = ticker
        Task {
            defer { previewLoading = false }
            do {
                let p = try await client.preview(conn: conn, body: body)
                if self.ticker == targetTicker {
                    self.emaPreview = p
                    self.emaPreviewError = nil
                }
            } catch {
                if self.ticker == targetTicker {
                    self.emaPreview = nil
                    self.emaPreviewError = error.localizedDescription
                }
            }
        }
    }

    func disarm(_ arm: BridgeArmedBounce) {
        guard let conn = connection, sendingKind == nil else { return }
        sendingKind = "arm:\(arm.arm_id)"
        lastFastPollUntil = Date().addingTimeInterval(30)
        Task {
            defer { sendingKind = nil }
            do {
                _ = try await client.disarm(conn: conn, armId: arm.arm_id)
                showBanner("Disarmed \(arm.ticker)", isError: false)
            } catch {
                showBanner(error.localizedDescription, isError: true)
            }
            await refreshNow()
        }
    }

    func cancelOrder(_ o: BridgeOrderRecord) {
        runOrderAction(o, success: "Cancelled #\(o.order_id)") { conn in
            try await self.client.cancel(conn: conn, orderId: o.order_id)
        }
    }

    func chaseOrder(_ o: BridgeOrderRecord) {
        runOrderAction(o, success: "Chased \(o.ticker) up to ask") { conn in
            try await self.client.chase(conn: conn, orderId: o.order_id)
        }
    }

    func sellOrder(_ o: BridgeOrderRecord, pct: Double? = nil) {
        var manualPx: Double? = nil
        if usingSellLimitPrice {
            guard let px = parsedSellLimitPrice, !px.isNaN else {
                showBanner("Enter a valid sell limit price > 0 (or clear for live bid)", isError: true)
                return
            }
            manualPx = px
            sellLimitPrice = ""
        }
        let pxTxt = manualPx.map { " @ \(BridgeFormat.px($0))" } ?? " at bid"
        let lbl = pct != nil && pct! < 100
            ? "Selling \(Int(pct!))% of \(o.ticker)\(pxTxt)…"
            : "Selling \(o.ticker)\(pxTxt)…"
        runOrderAction(o, success: lbl) { conn in
            try await self.client.sell(conn: conn, orderId: o.order_id, pct: pct, limitPrice: manualPx)
        }
    }

    func moveStopBE(_ o: BridgeOrderRecord) {
        runOrderAction(o, success: "SL → breakeven (\(BridgeFormat.px(o.entryPrice)))") { conn in
            try await self.client.stop(conn: conn, body: ["order_id": o.order_id, "breakeven": true])
        }
    }

    func moveStopEma(_ o: BridgeOrderRecord) {
        guard let len = Int(slEmaLen), len >= 2, len <= 200,
              let off = Double(slEmaOffsetPct), off >= 0, off <= 10 else {
            showBanner("Invalid SL EMA settings", isError: true)
            return
        }
        runOrderAction(o, success: "SL → \(slEmaTf.rawValue) EMA\(len) −\(BridgeFormat.trimNum(off))%") { conn in
            try await self.client.stop(conn: conn, body: [
                "order_id": o.order_id,
                "ema_len": len,
                "ema_tf": self.slEmaTf.rawValue,
                "ema_offset_pct": off,
            ])
        }
    }

    func moveStopCustom(_ o: BridgeOrderRecord) {
        guard let parsed = parseLevel(slInput, maxPct: 500) else {
            showBanner("SL: enter $ price (e.g. 2.10) or ±% (e.g. -5%, +10%)", isError: true)
            return
        }
        var body: [String: Any] = ["order_id": o.order_id]
        switch parsed {
        case .price(let p): body["price"] = p
        case .pct(let pct): body["pct"] = pct
        }
        slInput = ""
        runOrderAction(o, success: "Stop updated") { conn in
            try await self.client.stop(conn: conn, body: body)
        }
    }

    func moveTargetCustom(_ o: BridgeOrderRecord) {
        guard let parsed = parseLevel(tpInput, maxPct: 1000) else {
            showBanner("TP: enter $ price (e.g. 3.10) or +% (e.g. +30%)", isError: true)
            return
        }
        var body: [String: Any] = ["order_id": o.order_id]
        switch parsed {
        case .price(let p): body["price"] = p
        case .pct(let pct): body["pct"] = pct
        }
        tpInput = ""
        runOrderAction(o, success: "Take-profit updated") { conn in
            try await self.client.target(conn: conn, body: body)
        }
    }

    func cancelTarget(_ o: BridgeOrderRecord) {
        runOrderAction(o, success: "Removed TP (stop kept)") { conn in
            try await self.client.target(conn: conn, body: ["order_id": o.order_id, "cancel": true])
        }
    }

    func setOrderEod(_ o: BridgeOrderRecord, to option: EodExitOption) {
        let msg = option == .off ? "EOD exit cancelled (\(o.ticker))" : "EOD exit → \(option.label) (\(o.ticker))"
        runOrderAction(o, success: msg) { conn in
            try await self.client.setEod(conn: conn, orderId: o.order_id, eodExit: option.apiValue)
        }
    }

    func toggleHalt() {
        guard let conn = connection, let st = status else { return }
        let next = !st.halted
        Task {
            do {
                let halted = try await client.halt(conn: conn, halted: next)
                showBanner(halted ? "Orders HALTED" : "Orders resumed", isError: halted)
            } catch {
                showBanner(error.localizedDescription, isError: true)
            }
            await refreshNow()
        }
    }

    private func runOrderAction(
        _ o: BridgeOrderRecord,
        success: String,
        op: @escaping (BridgeConnection) async throws -> Void
    ) {
        guard let conn = connection, sendingKind == nil else { return }
        sendingKind = "order:\(o.order_id)"
        lastFastPollUntil = Date().addingTimeInterval(60)
        Task {
            defer { sendingKind = nil }
            do {
                try await op(conn)
                showBanner(success, isError: false)
            } catch {
                showBanner(error.localizedDescription, isError: true)
            }
            await refreshNow()
        }
    }

    enum ParsedLevel {
        case price(Double)
        case pct(Double)
    }

    func parseLevel(_ raw: String, maxPct: Double) -> ParsedLevel? {
        let s = raw.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "−", with: "-")
        guard !s.isEmpty else { return nil }
        if s.hasSuffix("%") || s.hasPrefix("+") || s.hasPrefix("-") {
            let cleaned = s.hasSuffix("%") ? String(s.dropLast()).trimmingCharacters(in: .whitespaces) : s
            guard let v = Double(cleaned), v >= -50, v <= maxPct else { return nil }
            return .pct(v)
        }
        let cleaned = s.hasPrefix("$") ? String(s.dropFirst()).trimmingCharacters(in: .whitespaces) : s
        guard let v = Double(cleaned), v > 0, v < 100_000 else { return nil }
        return .price(v)
    }

    func showBanner(_ text: String, isError: Bool) {
        bannerTask?.cancel()
        bannerText = text
        bannerIsError = isError
        bannerTask = Task {
            try? await Task.sleep(nanoseconds: isError ? 6_000_000_000 : 3_500_000_000)
            if !Task.isCancelled {
                bannerText = nil
            }
        }
    }
}
