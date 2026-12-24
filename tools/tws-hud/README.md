# TWS HUD — Native macOS Floating Quick Order & Menu-Bar App

A lightweight native Swift/SwiftUI macOS menu-bar utility (`tools/tws-hud`) that floats on top of **any** app (Google Chrome, TradingView Desktop, IBKR TWS, fullscreen Spaces) and talks directly to your local `tools/tws-bridge` (`127.0.0.1:8765`).

## Build & Run

```bash
cd tools/tws-hud
chmod +x build.sh test.sh
./build.sh
open "build/TWS HUD.app"
```

*(Optional)* Copy `build/TWS HUD.app` into `/Applications/` and add it to **System Settings → General → Login Items** so it starts automatically in your top menu bar.

## Shortcuts & Controls

| Shortcut | Action |
|---|---|
| **`⌥ Space`** *(global, configurable in menu bar)* | Toggle / focus the floating HUD over any window & auto-fill the active TradingView ticker from Google Chrome |
| **`⌘ ↩`** | Place the primary **Buy** (or custom `@ $` Limit / Arm bounce) |
| **`⌘ ⇧ ↩`** | Place the **EMA Limit** or **Arm bounce** order |
| **`⌘ P`** | Read-only **Preview** of exact TWS EMA, limit price, shares, TP & SL |
| **`⌘ R`** | Re-sync ticker from Chrome's active TradingView tab |
| **`Esc`** | Clear custom `@ $` price (if filled), otherwise hide unpinned HUD |

- **Top macOS Menu Bar:** displays live bridge status (`paper`, `1 HOLD`, `1 ARM`, `1 LMT`, `LIVE`, `off`). Left-click toggles the HUD; right-click opens preferences (Pin on top, Chrome auto-sync, Global hotkey, Halt/Resume orders, Locate `config.json`, Quit).
- **Pin (`📌`)**: keeps the HUD floating cleanly in your corner while watching charts (drag anywhere by the background/header — position is remembered).
- **Position Management:** when the selected ticker holds shares, waits to fill, or has an armed bounce, the HUD switches automatically to show `Sell`, `50%`, `25%`, custom `%`, `SL→BE`, `SL→EMA`, custom `SL` / `TP`, `× TP`, `Chase`, `Cancel`, and `Disarm`. Active tickers on other symbols show as clickable status pills at the top.

## Security & Safety

- Reads `tools/tws-bridge/config.json` directly from disk (never copies or logs the token, loopback `127.0.0.1` only, redirects disabled).
- Enforces all `tools/tws-bridge` safety rails (`paperOnly`, `maxNotionalUsd`, `maxShares`, `duplicateWindowSec`, `halted`), clears custom `@ $` prices automatically whenever the ticker changes, and applies a 500ms guard right after a ticker change.
- First time you use Chrome auto-sync, macOS asks once for Automation permission to read Chrome's active tab title; you can always type any ticker manually regardless.
