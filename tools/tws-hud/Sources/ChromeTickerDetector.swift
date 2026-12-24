import AppKit
import Foundation

/// Reads the active TradingView symbol from Google Chrome's active tab without blocking the UI.
/// Uses a pre-compiled `NSAppleScript` on a dedicated serial queue for minimal (~15-30ms) latency.
enum ChromeTickerDetector {
    private static let serialQueue = DispatchQueue(label: "com.pnldash.twshud.chrome", qos: .userInitiated)
    private nonisolated(unsafe) static var cachedScript: NSAppleScript?

    private static let scriptSource = """
    tell application "Google Chrome"
        if (count of windows) = 0 then return ""
        set t to active tab of front window
        return (URL of t) & linefeed & (title of t)
    end tell
    """

    private static let ignoredWords: Set<String> = [
        "CHART", "CHARTS", "WATCH", "NEWS", "HOME", "LOGIN", "SIGNIN", "SEARCH",
        "TRADE", "MARKET", "STOCKS", "SUPER", "TRADING", "SCREEN", "ALERT", "ALERTS",
        "PNL", "DASH", "ORDERS", "GOOGLE", "CHROME", "NEW", "TAB", "BLANK", "USD",
    ]

    struct Result: Sendable {
        let ticker: String?
        let permissionDenied: Bool
    }

    /// Runs the pre-compiled AppleScript off the main thread to read Chrome's front active tab.
    static func detectActiveTicker() async -> Result {
        await withCheckedContinuation { cont in
            serialQueue.async {
                cont.resume(returning: detectSync())
            }
        }
    }

    private static func detectSync() -> Result {
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").isEmpty else {
            return Result(ticker: nil, permissionDenied: false)
        }

        let script: NSAppleScript
        if let existing = cachedScript {
            script = existing
        } else {
            guard let fresh = NSAppleScript(source: scriptSource) else {
                return Result(ticker: nil, permissionDenied: false)
            }
            var compileErr: NSDictionary?
            fresh.compileAndReturnError(&compileErr)
            cachedScript = fresh
            script = fresh
        }

        var errDict: NSDictionary?
        let desc = script.executeAndReturnError(&errDict)
        if let errDict {
            let code = (errDict[NSAppleScript.errorNumber] as? Int) ?? 0
            // -1743 = errAEEventNotPermitted (Automation permission denied by user)
            return Result(ticker: nil, permissionDenied: code == -1743)
        }
        guard let output = desc.stringValue, !output.isEmpty else {
            return Result(ticker: nil, permissionDenied: false)
        }
        let lines = output.components(separatedBy: .newlines)
        let urlStr = lines.first ?? ""
        let titleStr = lines.dropFirst().joined(separator: " ")

        // Only auto-detect from TradingView tabs (avoid hijacking ticker while reading Gmail/Docs).
        let isTradingView = urlStr.localizedCaseInsensitiveContains("tradingview.com")
            || titleStr.localizedCaseInsensitiveContains("TradingView")
        guard isTradingView else {
            return Result(ticker: nil, permissionDenied: false)
        }

        if let fromTitle = parseTickerFromTitle(titleStr) {
            return Result(ticker: fromTitle, permissionDenied: false)
        }
        if let fromUrl = parseTickerFromURL(urlStr) {
            return Result(ticker: fromUrl, permissionDenied: false)
        }
        return Result(ticker: nil, permissionDenied: false)
    }

    static func parseTickerFromURL(_ urlStr: String) -> String? {
        guard let comps = URLComponents(string: urlStr) else { return nil }
        if let sym = comps.queryItems?.first(where: { $0.name == "symbol" })?.value {
            return cleanSymbol(sym)
        }
        // e.g. https://www.tradingview.com/symbols/NASDAQ-HTCR/
        let pathParts = comps.path.split(separator: "/").map(String.init)
        if let idx = pathParts.firstIndex(of: "symbols"), idx + 1 < pathParts.count {
            let raw = pathParts[idx + 1]
            let bare = raw.contains("-") ? String(raw.split(separator: "-").last ?? "") : raw
            return cleanSymbol(bare)
        }
        return nil
    }

    static func parseTickerFromTitle(_ title: String) -> String? {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        // TradingView live chart titles look like:
        //   "HTCR 2.49 ▲ +125.99% — TradingView"
        //   "HTCR 2.49 ▼ −3.20% (15) — TradingView"
        //   "NASDAQ:HTCR 2.49 ..."
        //   "HTCR / 15m — TradingView"
        //   "HTCR · 15 · NASDAQ"
        let firstToken = trimmed.split(whereSeparator: {
            $0.isWhitespace || $0 == "·" || $0 == "," || $0 == "/" || $0 == "|" || $0 == "—"
        }).first.map(String.init) ?? ""
        if let cleaned = cleanSymbol(firstToken) {
            return cleaned
        }
        return nil
    }

    static func cleanSymbol(_ raw: String) -> String? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let colon = s.lastIndex(of: ":") {
            s = String(s[s.index(after: colon)...])
        }
        s = s.uppercased()
        guard !s.isEmpty, s.count <= 7, !ignoredWords.contains(s) else { return nil }
        // Strict US equity symbol: 1–6 uppercase letters, optional .A / -A class suffix.
        let pattern = #"^[A-Z]{1,6}(?:[.-][A-Z])?$"#
        guard s.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return s
    }
}
