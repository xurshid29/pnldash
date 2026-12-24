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

// BridgeSupervisor helper tests
let nodePath = BridgeSupervisor.resolveNodePath()
expect(nodePath != nil && FileManager.default.isExecutableFile(atPath: nodePath!), "resolves executable node binary")
expect(BridgeSupervisor.bridgeDirectory(fromConfigPath: "/tmp/repo/tools/tws-bridge/config.json").path == "/tmp/repo/tools/tws-bridge", "bridge directory from config.json")

print("OK: all TWS HUD unit checks passed (16/16)")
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
