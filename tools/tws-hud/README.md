# TWS HUD — Combined macOS Floating Quick Order HUD + `tws-bridge` Launcher

A lightweight native Swift/SwiftUI macOS menu-bar app (`tools/tws-hud`) that **starts and manages `tools/tws-bridge` automatically** (no more opening a terminal to run `npm start`) and floats on top of **any** app (Google Chrome, TradingView Desktop, IBKR TWS, fullscreen Spaces).

## Build & Run

```bash
cd tools/tws-hud
chmod +x build.sh test.sh
./build.sh
open "build/TWS HUD.app"
```

*(Optional)* Copy `build/TWS HUD.app` into `/Applications/` and add it to **System Settings → General → Login Items** — opening `TWS HUD.app` starts both the local `tws-bridge` (serving both the HUD and your web dashboard at `127.0.0.1:8765`) and the floating HUD.

## Built-in `tws-bridge` Management

- **Auto-start on launch (default ON):** checks `127.0.0.1:8765/status` first.
  - If `tws-bridge` is **not running**, launches it directly as a single managed Node process (`node --import tsx src/main.ts`), logs stdout/stderr to `tools/tws-bridge/logs/hud-bridge.log`, and gracefully terminates it (`SIGTERM`) when you quit `TWS HUD.app`.
  - If you **already started `npm start` in a terminal**, adopts it as `running (external)` without starting a duplicate or killing your terminal process on quit.
- **Right-click the top menu-bar icon** for `Start Bridge`, `Restart Bridge`, `Stop Bridge`, `Auto-start Bridge on Launch`, and `Open Bridge Log…`.

## Shortcuts & Controls

| Shortcut | Action |
|---|---|
| **`⌥ Space`** *(global, configurable in menu bar)* | Toggle / focus the floating HUD over any window & auto-fill the active TradingView ticker from Google Chrome |
| **`⌘ ↩`** | Place the primary **Buy** (or custom `@ $` Limit / Arm bounce) |
| **`⌘ ⇧ ↩`** | Place the **EMA Limit** or **Arm bounce** order |
| **`⌘ P`** | Read-only **Preview** of exact TWS EMA, limit price, shares, TP & SL |
| **`⌘ R`** | Re-sync ticker from Chrome's active TradingView tab |
| **`Esc`** | Clear custom `@ $` price (if filled), otherwise hide unpinned HUD |

- **Top macOS Menu Bar:** displays live bridge status (`paper`, `1 HOLD`, `1 ARM`, `1 LMT`, `LIVE`, `off`). Left-click toggles the HUD; right-click opens preferences (Show EMA Controls, Pin, Chrome auto-sync, Reset HUD Position, Global hotkey, Bridge Start/Restart/Stop, Halt/Resume orders, Locate `config.json`, Quit).
- **Compact & Expandable:** collapse **`EMA / Bounce`** into a single summary bar when you only need quick Buy/Sell, and expand **`SL/TP`** inside held positions when adjusting custom Stop / Target levels.
- **Pin (`📌`)**: prevents `Esc` from hiding the HUD (single-press `⌥ Space` always toggles it cleanly; drag anywhere by the header/background — top-left position is remembered).
- **Position Management:** when the selected ticker holds shares, waits to fill, or has an armed bounce, the HUD switches automatically to show `Sell`, `50%`, `25%`, custom `%`, `SL→BE`, `SL→EMA`, expandable custom `SL` / `TP` & `× TP`, `Chase`, `Cancel`, and `Disarm`. Active tickers on other symbols show as clickable status pills at the top.

## Security & Safety

- Reads `tools/tws-bridge/config.json` directly from disk (never copies or logs the token, loopback `127.0.0.1` only, redirects disabled).
- Enforces all `tools/tws-bridge` safety rails (`paperOnly`, `maxNotionalUsd`, `maxShares`, `duplicateWindowSec`, `halted`), clears custom `@ $` prices automatically whenever the ticker changes, and applies a 500ms guard right after a ticker change.
- First time you use Chrome auto-sync, macOS asks once for Automation permission to read Chrome's active tab title; you can always type any ticker manually regardless.
