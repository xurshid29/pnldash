import CoreGraphics
import Foundation

// MARK: - Top-anchored HUD frame geometry (pure, unit-tested)

enum HudGeometry {
    static let margin: CGFloat = 8

    /// Resizes a floating panel while anchoring its TOP edge (`maxY`) and keeping it strictly
    /// inside `visibleFrame` (never overlapping the macOS menu bar or Dock).
    static func resizedFrame(
        current: CGRect,
        width: CGFloat,
        targetHeight: CGFloat,
        visibleFrame: CGRect
    ) -> CGRect {
        let maxH = max(120, visibleFrame.height - margin * 2)
        let h = min(max(ceil(targetHeight), 48), maxH)
        let w = min(width, max(200, visibleFrame.width - margin * 2))
        let topY = current.maxY
        let raw = CGRect(x: current.minX, y: topY - h, width: w, height: h)
        return clamped(raw, inside: visibleFrame)
    }

    static func defaultFrame(width: CGFloat, height: CGFloat, visibleFrame: CGRect) -> CGRect {
        let maxH = max(120, visibleFrame.height - margin * 2)
        let h = min(max(ceil(height), 48), maxH)
        let x = visibleFrame.maxX - width - 16
        let y = visibleFrame.maxY - h - 12
        return clamped(CGRect(x: x, y: y, width: width, height: h), inside: visibleFrame)
    }

    static func frameFromTopLeft(
        x: CGFloat,
        topY: CGFloat,
        width: CGFloat,
        height: CGFloat,
        visibleFrame: CGRect
    ) -> CGRect {
        let maxH = max(120, visibleFrame.height - margin * 2)
        let h = min(max(ceil(height), 48), maxH)
        return clamped(CGRect(x: x, y: topY - h, width: width, height: h), inside: visibleFrame)
    }

    static func clamped(_ rect: CGRect, inside vf: CGRect) -> CGRect {
        let minX = vf.minX + margin
        let maxX = max(minX, vf.maxX - rect.width - margin)
        let minY = vf.minY + margin
        let maxY = max(minY, vf.maxY - rect.height - margin)
        let x = min(max(rect.origin.x, minX), maxX)
        let y = min(max(rect.origin.y, minY), maxY)
        return CGRect(x: floor(x), y: floor(y), width: rect.width, height: rect.height)
    }

    /// Decides whether an incoming Chrome TradingView ticker should replace the HUD's active ticker.
    /// - `force == true` (panel shown, ⌘R, manual sync click): always adopt Chrome's ticker.
    /// - `force == false` (background tab-switch watcher): adopt when Chrome switched to a new
    ///   tab/symbol (`detected != lastSynced`) or when the HUD ticker is currently empty, so manual
    ///   selection (e.g. clicking a `JUNS HOLD` pill) isn't overwritten while Chrome stays put.
    static func shouldAdoptChromeTicker(
        detected: String,
        currentTicker: String,
        lastSynced: String?,
        force: Bool
    ) -> Bool {
        if force { return true }
        if currentTicker.isEmpty { return true }
        return detected != lastSynced
    }
}

// MARK: - Bridge config discovery (reads local tools/tws-bridge/config.json; never prints token)

struct BridgeConfigFile: Decodable {
    struct HttpSection: Decodable {
        let port: Int
    }
    let http: HttpSection?
    let token: String
}

struct BridgeConnection: Equatable {
    let baseURL: URL
    let token: String
    let configPath: String
}

enum ConfigLoadResult {
    case ok(BridgeConnection)
    case error(String)
}

enum BridgeConfigLoader {
    private static let savedPathKey = "twsHud.bridgeConfigPath"

    static func candidatePaths() -> [String] {
        var paths: [String] = []
        if let env = ProcessInfo.processInfo.environment["TWS_BRIDGE_CONFIG"], !env.isEmpty {
            paths.append((env as NSString).expandingTildeInPath)
        }
        if let saved = UserDefaults.standard.string(forKey: savedPathKey), !saved.isEmpty {
            paths.append((saved as NSString).expandingTildeInPath)
        }
        if let plistPath = Bundle.main.object(forInfoDictionaryKey: "TwsBridgeConfigPath") as? String, !plistPath.isEmpty {
            paths.append((plistPath as NSString).expandingTildeInPath)
        }
        // Relative to <repo>/tools/tws-hud/build/TWS HUD.app
        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let repoTools = bundleDir.deletingLastPathComponent().deletingLastPathComponent()
        paths.append(repoTools.appendingPathComponent("tws-bridge/config.json").path)
        // Relative to current working directory
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        paths.append(cwd.appendingPathComponent("tools/tws-bridge/config.json").path)
        paths.append(cwd.deletingLastPathComponent().appendingPathComponent("tws-bridge/config.json").path)
        return paths
    }

    static func saveCustomPath(_ path: String) {
        UserDefaults.standard.set(path, forKey: savedPathKey)
    }

    static func load() -> ConfigLoadResult {
        let fm = FileManager.default
        for path in candidatePaths() {
            guard fm.fileExists(atPath: path) else { continue }
            do {
                let data = try Data(contentsOf: URL(fileURLWithPath: path))
                let cfg = try JSONDecoder().decode(BridgeConfigFile.self, from: data)
                let port = cfg.http?.port ?? 8765
                guard !cfg.token.isEmpty else {
                    return .error("config.json has an empty token")
                }
                guard let url = URL(string: "http://127.0.0.1:\(port)") else {
                    return .error("invalid bridge port \(port)")
                }
                return .ok(BridgeConnection(baseURL: url, token: cfg.token, configPath: path))
            } catch {
                return .error("failed to parse bridge config.json")
            }
        }
        return .error("tools/tws-bridge/config.json not found — pick it from the menu")
    }
}

// MARK: - Bridge API models (mirror tools/tws-bridge/src/bridge.ts)

struct BridgeEnvelope<T: Decodable>: Decodable {
    let data: T
}

struct BridgeErrorEnvelope: Decodable {
    let error: String?
    let code: String?
}

struct BridgeApiError: Error, LocalizedError {
    let message: String
    let code: String
    let status: Int

    var errorDescription: String? { message }
}

struct BridgeTwsInfo: Decodable, Equatable {
    let connected: Bool
    let port: Int
    let paper: Bool
    let accounts: [String]
    let offline: Bool?
    let market_data_error: String?
    let market_data_code: Int?
}

struct BridgeOrderSettings: Decodable, Equatable {
    let qty: Int
    let priceFrom: String
    let limitOffsetPct: Double
    let quickLimitOffsetPct: Double?
    let maxChasePct: Double
    let takeProfitPct: Double
    let stopPct: Double
    let stopLimitOffsetPct: Double
    let maxChases: Int?
    let sellOffsetPct: Double?
    let amountUsd: Double?
    let entryLimitOffsetPct: Double?
    let entryLimitValidSec: Int?
    let entryLimitMaxBelowPct: Double?
    let watchStop: Bool?
}

struct BridgeLimits: Decodable, Equatable {
    let maxShares: Int
    let maxNotionalUsd: Double
    let maxOrdersPerDay: Int
    let duplicateWindowSec: Int
}

struct BridgeToday: Decodable, Equatable {
    let orders: Int
    let filled: Int
}

struct BridgeArmedFollow: Decodable, Equatable {
    let ema_len: Int
    let ema_tf: String
    let offset_pct: Double
    let project_ema: Bool
    let ema: Double
    let moves: Int
    let last_checked_at: String?
}

struct BridgeArmedBounce: Decodable, Equatable, Identifiable {
    var id: String { arm_id }
    let arm_id: String
    let ticker: String
    let armed_at: String
    let good_until: String
    let target: Double
    let floor: Double
    let max_chase: Double
    let bounce_pct: Double
    let max_dip_pct: Double
    let reclaim_target: Bool?
    let max_pullback_pct: Double?
    let confirm_sec: Int?
    let peak_price: Double?
    let confirming_since: String?
    let take_profit_pct: Double
    let stop_pct: Double
    let amount_usd: Double?
    let state: String
    let dip_low: Double?
    let trigger_price: Double?
    let last: Double?
    let bid: Double?
    let ask: Double?
    let last_tick_at: String?
    let quote_error: String?
    let ema_len: Int?
    let ema_tf: String?
    let project_ema: Bool?
    let eod_exit: String?
    let eod_exit_at: String?
    let follow: BridgeArmedFollow?
    let note: String?
    let reason: String?
    let order_id: Int?
    let ended_at: String?

    var isActive: Bool {
        state == "waiting" || state == "touched" || state == "triggering"
    }

    var tfLabel: String? {
        guard let raw = ema_tf ?? follow?.ema_tf, !raw.isEmpty else { return nil }
        return raw == "1d" ? "D" : raw
    }

    var emaTag: String? {
        guard let tf = tfLabel else { return nil }
        if let len = ema_len ?? follow?.ema_len {
            let proj = (project_ema ?? follow?.project_ema) == true ? "Proj " : ""
            return "\(tf) \(proj)EMA\(len)"
        }
        return tf
    }
}

struct BridgeStatus: Decodable, Equatable {
    let version: String
    let tws: BridgeTwsInfo
    let enabled: Bool
    let halted: Bool
    let paper_only: Bool
    let order: BridgeOrderSettings
    let limits: BridgeLimits
    let today: BridgeToday
    let ema_limit: Bool?
    let position_manage: Bool?
    let ema_project: Bool?
    let ema_valid_sec: Bool?
    let bounce_entry: Bool?
    let quick_controls: Bool?
    let sell_limit_price: Bool?
    let armed: [BridgeArmedBounce]?

    var isLiveAccount: Bool {
        !tws.accounts.isEmpty && !tws.paper
    }

    var hasMarketDataIssue: Bool {
        tws.connected && tws.market_data_error != nil
    }

    var canOrder: Bool {
        guard tws.connected, tws.offline != true, !tws.accounts.isEmpty else { return false }
        if !tws.paper && paper_only { return false }
        if halted || !enabled { return false }
        if today.orders >= limits.maxOrdersPerDay { return false }
        return true
    }

    var canSell: Bool {
        tws.connected && tws.offline != true
    }

    var statusLine: String {
        if !tws.connected { return "TWS disconnected" }
        if tws.offline == true { return "TWS offline" }
        if tws.accounts.isEmpty { return "TWS connected (no account)" }
        let acct = tws.paper ? "paper" : "LIVE"
        if !tws.paper && paper_only { return "\(acct) · paper-only" }
        if halted { return "\(acct) · halted" }
        if !enabled { return "\(acct) · disabled" }
        if today.orders >= limits.maxOrdersPerDay {
            return "\(acct) · cap \(today.orders)/\(limits.maxOrdersPerDay)"
        }
        if hasMarketDataIssue {
            return "\(acct) · NO DATA"
        }
        return "\(acct) · ready"
    }
}

struct BridgeLeg: Decodable, Equatable {
    let order_id: Int
    let status: String
    let filled_qty: Int
    let avg_fill_price: Double?

    var isAlive: Bool { !BridgeFormat.isDone(status) }
}

struct BridgeExit: Decodable, Equatable {
    let via: String
    let order_id: Int
    let qty: Int
    let limit: Double
    let first_limit: Double?
    let bid: Double?
    let reprices: Int?
    let status: String
    let filled_qty: Int
    let avg_fill_price: Double?
    let exit_pct: Double?

    var isWorking: Bool { !BridgeFormat.isDone(status) }
}

struct BridgeSentPrices: Decodable, Equatable {
    let qty: Int
    let limit: Double
    let trigger: Double?
    let good_until: String?
    let take_profit: Double?
    let stop: Double?
    let stop_limit: Double?
    let first_limit: Double?
}

struct BridgeLegs: Decodable, Equatable {
    let take_profit: BridgeLeg?
    let stop: BridgeLeg?
}

struct BridgeEmaFollow: Decodable, Equatable {
    let active: Bool
    let ema_len: Int
    let ema_tf: String
    let offset_pct: Double?
    let project_ema: Bool?
    let ema: Double
    let moves: Int
    let stopped_reason: String?
}

struct BridgeExitWatch: Decodable, Equatable {
    let state: String
    let sells: Int?
    let last_error: String?
}

struct BridgeOrderRecord: Decodable, Equatable, Identifiable {
    var id: Int { order_id }
    let order_id: Int
    let ticker: String
    let placed_at: String
    let entry: String?
    let sent: BridgeSentPrices
    let chases: Int?
    let status: String
    let filled_qty: Int
    let avg_fill_price: Double?
    let slip_pct: Double?
    let held_qty: Int?
    let legs: BridgeLegs
    let exit: BridgeExit?
    let loose_exit: Bool?
    let error: String?
    let note: String?
    let source: String?
    let watch: BridgeExitWatch?
    let follow: BridgeEmaFollow?
    let eod_exit: String?
    let eod_exit_at: String?

    var held: Int { held_qty ?? 0 }
    var isDone: Bool { BridgeFormat.isDone(status) }
    var isCancellable: Bool { !isDone && status != "PendingCancel" }
    var isExitWorking: Bool { exit?.isWorking == true }
    var isLive: Bool { !isDone || held > 0 || isExitWorking || loose_exit == true }
    var hasWorkingTp: Bool { legs.take_profit?.isAlive == true }
    var hasWorkingStop: Bool { legs.stop?.isAlive == true }
    var canChase: Bool {
        let e = entry ?? "now"
        return e == "now" && !isDone && status != "PendingCancel" && filled_qty < sent.qty
    }
    var entryPrice: Double { avg_fill_price ?? sent.limit }
}

struct BridgePreview: Decodable, Equatable {
    let ticker: String
    let entry: String?
    let qty: Int
    let limit: Double
    let good_until: String?
    let take_profit: Double?
    let stop: Double?
    let stop_limit: Double?
    let notional: Double
    let note: String?
}

struct BridgeOrderResponse: Decodable {
    let order_id: Int
    let ticker: String
    let qty: Int
    let limit: Double
    let take_profit: Double?
    let stop: Double?
    let status: String
}

struct BridgeHaltResponse: Decodable {
    let halted: Bool
}

// MARK: - Formatting helpers

enum BridgeFormat {
    private static let doneStatuses: Set<String> = ["Filled", "Cancelled", "ApiCancelled", "Inactive"]
    private static let tashkentTZ = TimeZone(identifier: "Asia/Tashkent") ?? .current

    static func isDone(_ status: String) -> Bool {
        doneStatuses.contains(status)
    }

    static func px(_ p: Double) -> String {
        p >= 1.0 ? String(format: "%.2f", p) : String(format: "%.4f", p)
    }

    static func usd(_ v: Double) -> String {
        if v.rounded() == v {
            return "$\(Int(v))"
        }
        return String(format: "$%.2f", v)
    }

    static func pct(_ v: Double, decimals: Int = 1) -> String {
        let sign = v > 0 ? "+" : (v < 0 ? "−" : "")
        return "\(sign)\(String(format: "%.\(decimals)f", abs(v)))%"
    }

    static func gtdMin(_ min: Int) -> String {
        if min >= 1440 && min % 1440 == 0 {
            return "\(min / 1440)d GTD"
        }
        if min >= 60 && min % 60 == 0 {
            return "\(min / 60)h GTD"
        }
        return "\(min)m GTD"
    }

    static func clock(_ iso: String?) -> String? {
        guard let iso else { return nil }
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = parser.date(from: iso)
        if date == nil {
            parser.formatOptions = [.withInternetDateTime]
            date = parser.date(from: iso)
        }
        guard let d = date else { return nil }
        let df = DateFormatter()
        df.timeZone = tashkentTZ
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = tashkentTZ
        df.dateFormat = cal.isDate(d, inSameDayAs: Date()) ? "HH:mm:ss" : "MMM d HH:mm"
        return df.string(from: d)
    }

    static func armedSummary(_ a: BridgeArmedBounce) -> String {
        let until = clock(a.good_until)
        let quote: String? = a.last.map { "now \(px($0))" }
            ?? (a.last_tick_at != nil ? a.ask.map { "ask \(px($0))" } : nil)
        let emaSuffix = a.emaTag.map { " (\($0))" } ?? ""
        switch a.state {
        case "waiting":
            var parts = ["armed @ \(px(a.target))\(emaSuffix)", "waiting touch", "abort < \(px(a.floor))"]
            if let mp = a.max_pullback_pct, mp > 0 { parts.append("max drop −\(trimNum(mp))%") }
            if let cs = a.confirm_sec, cs > 0 { parts.append("hold \(cs)s") }
            if let eod = a.eod_exit, !eod.isEmpty { parts.append("EOD \(eod) ET") }
            if let f = a.follow {
                parts.append(f.moves > 0 ? "follow ↑(\(f.moves)×)" : "follow ↑")
            }
            if let q = quote { parts.append(q) }
            if let u = until { parts.append("until \(u)") }
            return parts.joined(separator: " · ")
        case "touched":
            let holdTxt: String
            if let cs = a.confirm_sec, cs > 0 {
                holdTxt = a.confirming_since != nil ? " · confirming (\(cs)s)" : " · hold \(cs)s"
            } else {
                holdTxt = ""
            }
            var parts = [
                "touched low \(px(a.dip_low ?? a.target))\(emaSuffix)",
                (a.trigger_price.map { "buys ≥ \(px($0)) (+\(trimNum(a.bounce_pct))%)" } ?? "waiting +\(trimNum(a.bounce_pct))%") + holdTxt,
                "abort < \(px(a.floor))",
            ]
            if let q = quote { parts.append(q) }
            if let u = until { parts.append("until \(u)") }
            return parts.joined(separator: " · ")
        case "triggering":
            return a.reason ?? "bounce confirmed · sending order…"
        case "triggered":
            return a.reason ?? "bounce confirmed → #\(a.order_id.map(String.init) ?? "?")"
        default:
            return a.reason ?? "\(a.state) @ \(px(a.target))\(emaSuffix)"
        }
    }

    static func orderSummary(_ o: BridgeOrderRecord) -> String {
        if let ex = o.exit, ex.isWorking {
            var s = "selling \(ex.qty) @ \(px(ex.limit))"
            if let bid = ex.bid, bid > 0 { s += " (bid \(px(bid)))" }
            else if ex.bid == 0 { s += " (manual)" }
            if ex.filled_qty > 0 { s += " · sold \(ex.filled_qty)" }
            return s
        }
        if !o.isDone && o.status != "PendingCancel" {
            let kind = (o.entry == "limit") ? "waiting LMT" : "working"
            var parts = ["\(kind) \(o.sent.qty) @ \(px(o.sent.limit))"]
            if let u = clock(o.sent.good_until) { parts.append("until \(u)") }
            if let tp = o.sent.take_profit { parts.append("TP \(px(tp))") }
            if let sl = o.sent.stop { parts.append("SL \(px(sl))") }
            return parts.joined(separator: " · ")
        }
        if o.status == "PendingCancel" {
            return "cancelling…"
        }
        if o.held > 0 {
            var parts = ["holding \(o.held) @ \(px(o.entryPrice))"]
            var exits: [String] = []
            if o.hasWorkingTp, let tp = o.sent.take_profit { exits.append("TP \(px(tp))") }
            if o.hasWorkingStop, let sl = o.sent.stop { exits.append("SL \(px(sl))") }
            parts.append(exits.isEmpty ? "no exits" : exits.joined(separator: " · "))
            return parts.joined(separator: " · ")
        }
        return o.status
    }

    static func trimNum(_ v: Double) -> String {
        if v.rounded() == v { return String(Int(v)) }
        return String(format: "%.2g", v)
    }
}

enum EmaTimeframe: String, CaseIterable, Identifiable {
    case m1 = "1m"
    case m2 = "2m"
    case m3 = "3m"
    case m5 = "5m"
    case m10 = "10m"
    case m15 = "15m"
    case m30 = "30m"
    case h1 = "1h"
    case h2 = "2h"
    case h4 = "4h"
    case d1 = "1d"

    var id: String { rawValue }

    var label: String {
        self == .d1 ? "D" : rawValue
    }

    var isSwing: Bool {
        switch self {
        case .m30, .h1, .h2, .h4, .d1: return true
        default: return false
        }
    }

    var defaultGtdMin: Int {
        switch self {
        case .m1: return 10
        case .m2: return 15
        case .m3: return 20
        case .m5: return 30
        case .m10: return 45
        case .m15: return 60
        case .m30: return 120
        case .h1: return 240
        case .h2: return 360
        case .h4: return 480
        case .d1: return 1440
        }
    }

    /// Timeframe-scaled defaults applied when the operator switches the TF picker.
    var defaultBouncePreset: BouncePreset {
        switch self {
        case .m1, .m2, .m3, .m5:
            return BouncePreset(bouncePct: "1.5", maxDipPct: "3", maxPullbackPct: "15", confirmSec: "10", eodExit: .rthClose)
        case .m10, .m15:
            return BouncePreset(bouncePct: "1.5", maxDipPct: "4", maxPullbackPct: "18", confirmSec: "15", eodExit: .rthClose)
        case .m30, .h1:
            return BouncePreset(bouncePct: "2", maxDipPct: "5", maxPullbackPct: "20", confirmSec: "30", eodExit: .off)
        case .h2, .h4:
            return BouncePreset(bouncePct: "2.5", maxDipPct: "5", maxPullbackPct: "20", confirmSec: "45", eodExit: .off)
        case .d1:
            return BouncePreset(bouncePct: "3", maxDipPct: "6", maxPullbackPct: "22", confirmSec: "60", eodExit: .off)
        }
    }
}

enum EodExitOption: String, CaseIterable, Identifiable {
    case off = ""
    case rthClose = "15:55"
    case ahClose = "19:50"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .off: return "Off"
        case .rthClose: return "15:55 ET"
        case .ahClose: return "19:50 ET"
        }
    }

    var shortLabel: String {
        switch self {
        case .off: return "EOD off"
        case .rthClose: return "EOD 15:55"
        case .ahClose: return "EOD 19:50"
        }
    }

    var apiValue: String? { self == .off ? nil : rawValue }
}

struct BouncePreset: Equatable {
    let bouncePct: String
    let maxDipPct: String
    let maxPullbackPct: String
    let confirmSec: String
    let eodExit: EodExitOption
}

enum GtdOption: String, CaseIterable, Identifiable {
    case auto = ""
    case m10 = "10"
    case m15 = "15"
    case m30 = "30"
    case m45 = "45"
    case m60 = "60"
    case m120 = "120"
    case m240 = "240"
    case m480 = "480"
    case d1 = "1440"
    case d3 = "4320"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .auto: return "Auto"
        case .m10: return "10m"
        case .m15: return "15m"
        case .m30: return "30m"
        case .m45: return "45m"
        case .m60: return "1h"
        case .m120: return "2h"
        case .m240: return "4h"
        case .m480: return "8h"
        case .d1: return "1d"
        case .d3: return "3d"
        }
    }

    var minutes: Int? { Int(rawValue) }
}
