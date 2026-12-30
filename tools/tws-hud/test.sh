#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
TMP_DIR="$(mktemp -d /tmp/tws-hud-tests.XXXXXX)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/main.swift" <<'EOF'
import Foundation

func expect(_ cond: Bool, _ msg: String) {
    if !cond {
        fputs("FAIL: \(msg)\n", stderr)
        exit(1)
    }
}

// Chrome TradingView title & URL parsing tests
expect(ChromeTickerDetector.parseTickerFromTitle("HTCR 2.49 ▲ +125.99% — TradingView") == "HTCR", "live TV title")
expect(ChromeTickerDetector.parseTickerFromTitle("UK 0.2275 ▼ −15.2% — TradingView") == "UK", "2-letter TV title")
expect(ChromeTickerDetector.parseTickerFromTitle("NASDAQ:RETO 9.15 +93.04% — TradingView") == "RETO", "exchange-prefixed title")
expect(ChromeTickerDetector.parseTickerFromTitle("BRK.B 412.50 — TradingView") == "BRK.B", "class suffix title")
expect(ChromeTickerDetector.parseTickerFromTitle("Chart — TradingView") == nil, "generic chart title ignored")
expect(ChromeTickerDetector.parseTickerFromURL("https://www.tradingview.com/chart/abc123/?symbol=NASDAQ%3AHTCR") == "HTCR", "URL query symbol")
expect(ChromeTickerDetector.parseTickerFromURL("https://www.tradingview.com/symbols/AMEX-AIMD/") == "AIMD", "URL symbols path")
expect(ChromeTickerDetector.parseTickerFromURL("https://www.tradingview.com/chart/abc123/") == nil, "URL without symbol")

// Price & GTD formatting tests
expect(BridgeFormat.px(2.49) == "2.49", "px >= 1")
expect(BridgeFormat.px(0.7461) == "0.7461", "px < 1")
expect(BridgeFormat.usd(500) == "$500", "whole usd")
expect(BridgeFormat.usd(412.5) == "$412.50", "fractional usd")
expect(BridgeFormat.gtdMin(60) == "1h GTD", "1h GTD")
expect(BridgeFormat.gtdMin(15) == "15m GTD", "15m GTD")
expect(BridgeFormat.gtdMin(1440) == "1d GTD", "1d GTD")
expect(BridgeFormat.gtdMin(4320) == "3d GTD", "3d GTD")

// Higher timeframes & auto-scaled GTD defaults
expect(EmaTimeframe.m30.defaultGtdMin == 120 && EmaTimeframe.m30.isSwing, "30m default 2h")
expect(EmaTimeframe.h1.defaultGtdMin == 240 && EmaTimeframe.h1.isSwing, "1h default 4h")
expect(EmaTimeframe.h2.defaultGtdMin == 360 && EmaTimeframe.h2.isSwing, "2h default 6h")
expect(EmaTimeframe.h4.defaultGtdMin == 480 && EmaTimeframe.h4.isSwing, "4h default 8h")
expect(EmaTimeframe.d1.rawValue == "1d" && EmaTimeframe.d1.label == "D" && EmaTimeframe.d1.defaultGtdMin == 1440 && EmaTimeframe.d1.isSwing, "D maps to 1d / 1d GTD")
expect(!EmaTimeframe.m15.isSwing && EmaTimeframe.m15.label == "15m", "15m stays short-term")

// BridgeSupervisor helper tests
let nodePath = BridgeSupervisor.resolveNodePath()
expect(nodePath != nil && FileManager.default.isExecutableFile(atPath: nodePath!), "resolves executable node binary")
expect(BridgeSupervisor.bridgeDirectory(fromConfigPath: "/tmp/repo/tools/tws-bridge/config.json").path == "/tmp/repo/tools/tws-bridge", "bridge directory from config.json")
expect(BridgeProcessState.runningManaged(pid: 123).isRunning && BridgeProcessState.runningExternal.isRunning, "isRunning covers managed and external")
expect(!BridgeProcessState.stopped.isRunning && !BridgeProcessState.starting.isRunning && !BridgeProcessState.failed("err").isRunning, "isRunning false for non-running states")
expect(BridgeSupervisor.findExternalBridgePids(port: 59997, bridgeDir: URL(fileURLWithPath: "/tmp/nonexistent-tws-bridge")).isEmpty, "unused port returns no external PIDs")

// HudGeometry top-anchored resize & screen clamping tests
let screenVF = CGRect(x: 0, y: 0, width: 1728, height: 1050)
let initial = HudGeometry.defaultFrame(width: 368, height: 160, visibleFrame: screenVF)
expect(initial.maxY == 1038 && initial.minY == 878, "defaultFrame anchors cleanly below menu bar")

// Expanding downwards keeps top edge (maxY) pinned so header never jumps
let grown = HudGeometry.resizedFrame(current: initial, width: 368, targetHeight: 360, visibleFrame: screenVF)
expect(grown.maxY == initial.maxY && grown.height == 360 && grown.minY == 678, "grow anchors top edge")

// Shrinking back keeps top edge pinned
let shrunk = HudGeometry.resizedFrame(current: grown, width: 368, targetHeight: 150, visibleFrame: screenVF)
expect(shrunk.maxY == initial.maxY && shrunk.height == 150, "shrink anchors top edge")

// Panel dragged near bottom nudges up instead of clipping below Dock
let nearBottom = CGRect(x: 100, y: 20, width: 368, height: 140)
let bottomGrown = HudGeometry.resizedFrame(current: nearBottom, width: 368, targetHeight: 360, visibleFrame: screenVF)
expect(bottomGrown.minY >= screenVF.minY + HudGeometry.margin, "clamps above bottom edge")

// Panel saved above menu bar clamps cleanly under menu bar
let aboveMenu = HudGeometry.frameFromTopLeft(x: 1600, topY: 1120, width: 368, height: 260, visibleFrame: screenVF)
expect(aboveMenu.maxY <= screenVF.maxY - HudGeometry.margin && aboveMenu.maxX <= screenVF.maxX - HudGeometry.margin, "clamps below menu bar and inside right edge")

// Chrome tab-switch vs manual override decision tests
expect(HudGeometry.shouldAdoptChromeTicker(detected: "FOFO", currentTicker: "SGLY", lastSynced: "SGLY", force: false) == true, "tab switch SGLY -> FOFO adopts FOFO")
expect(HudGeometry.shouldAdoptChromeTicker(detected: "SGLY", currentTicker: "JUNS", lastSynced: "SGLY", force: false) == false, "clicking JUNS pill keeps JUNS while Chrome stays on SGLY")
expect(HudGeometry.shouldAdoptChromeTicker(detected: "SGLY", currentTicker: "JUNS", lastSynced: "SGLY", force: true) == true, "explicit sync (⌘R / reopen) adopts Chrome SGLY")
expect(HudGeometry.shouldAdoptChromeTicker(detected: "SGLY", currentTicker: "", lastSynced: "SGLY", force: false) == true, "empty ticker adopts Chrome SGLY")

// Armed bounce TF & EMA tag formatting (static EMA arms without follow)
let armedJson = """
{
  "arm_id": "arm-1",
  "ticker": "SERV",
  "armed_at": "2026-12-29T15:00:00Z",
  "good_until": "2026-12-30T00:00:00Z",
  "target": 2.27,
  "floor": 2.20,
  "max_chase": 2.41,
  "bounce_pct": 2,
  "max_dip_pct": 3,
  "reclaim_target": true,
  "max_pullback_pct": 20,
  "confirm_sec": 15,
  "peak_price": 2.45,
  "confirming_since": null,
  "take_profit_pct": 20,
  "stop_pct": 8,
  "amount_usd": 500,
  "state": "waiting",
  "dip_low": null,
  "trigger_price": null,
  "last": 2.38,
  "bid": 2.37,
  "ask": 2.38,
  "last_tick_at": "2026-12-29T15:02:00Z",
  "quote_error": null,
  "ema_len": 7,
  "ema_tf": "4h",
  "project_ema": true,
  "follow": null,
  "note": null,
  "reason": null,
  "order_id": null,
  "ended_at": null
}
""".data(using: .utf8)!
let armed4h = try JSONDecoder().decode(BridgeArmedBounce.self, from: armedJson)
expect(armed4h.tfLabel == "4h" && armed4h.emaTag == "4h Proj EMA7", "4h static arm exposes tfLabel and emaTag")
let summary4h = BridgeFormat.armedSummary(armed4h)
expect(summary4h.contains("armed @ 2.27 (4h Proj EMA7)"), "armedSummary displays TF & EMA")
expect(summary4h.contains("max drop −20%") && summary4h.contains("hold 15s"), "armedSummary shows max drop and hold guards")

// Confirming state formatting when holding above trigger
let confirmingJson = """
{
  "arm_id": "arm-2",
  "ticker": "SERV",
  "armed_at": "2026-12-29T15:00:00Z",
  "good_until": "2026-12-30T00:00:00Z",
  "target": 2.27,
  "floor": 2.20,
  "max_chase": 2.41,
  "bounce_pct": 2,
  "max_dip_pct": 3,
  "reclaim_target": true,
  "max_pullback_pct": 20,
  "confirm_sec": 15,
  "peak_price": 2.45,
  "confirming_since": "2026-12-29T15:05:00Z",
  "take_profit_pct": 20,
  "stop_pct": 8,
  "amount_usd": 500,
  "state": "touched",
  "dip_low": 2.25,
  "trigger_price": 2.30,
  "last": 2.31,
  "bid": 2.30,
  "ask": 2.31,
  "last_tick_at": "2026-12-29T15:05:02Z",
  "quote_error": null,
  "ema_len": 7,
  "ema_tf": "2h",
  "project_ema": false,
  "follow": null,
  "note": null,
  "reason": null,
  "order_id": null,
  "ended_at": null
}
""".data(using: .utf8)!
let confirming2h = try JSONDecoder().decode(BridgeArmedBounce.self, from: confirmingJson)
expect(BridgeFormat.armedSummary(confirming2h).contains("confirming (15s)"), "armedSummary displays confirming countdown")

// Timeframe-scaled bounce presets (including EOD auto-flatten defaults)
expect(EmaTimeframe.m5.defaultBouncePreset == BouncePreset(bouncePct: "1.5", maxDipPct: "3", maxPullbackPct: "15", confirmSec: "10", eodExit: .rthClose), "5m bounce preset defaults EOD 15:55")
expect(EmaTimeframe.m15.defaultBouncePreset == BouncePreset(bouncePct: "1.5", maxDipPct: "4", maxPullbackPct: "18", confirmSec: "15", eodExit: .rthClose), "15m bounce preset defaults EOD 15:55")
expect(EmaTimeframe.h1.defaultBouncePreset == BouncePreset(bouncePct: "2", maxDipPct: "5", maxPullbackPct: "20", confirmSec: "30", eodExit: .off), "1h bounce preset defaults EOD off")
expect(EmaTimeframe.h2.defaultBouncePreset == BouncePreset(bouncePct: "2.5", maxDipPct: "5", maxPullbackPct: "20", confirmSec: "45", eodExit: .off), "2h bounce preset defaults EOD off")
expect(EmaTimeframe.d1.defaultBouncePreset == BouncePreset(bouncePct: "3", maxDipPct: "6", maxPullbackPct: "22", confirmSec: "60", eodExit: .off), "D bounce preset defaults EOD off")

print("OK: all TWS HUD unit checks passed (45/45)")
EOF

swiftc \
  -module-cache-path /tmp/tws-hud-modcache \
  -framework AppKit \
  "$DIR/Sources/Models.swift" \
  "$DIR/Sources/ChromeTickerDetector.swift" \
  "$DIR/Sources/BridgeSupervisor.swift" \
  "$TMP_DIR/main.swift" \
  -o "$TMP_DIR/runner"

"$TMP_DIR/runner"
