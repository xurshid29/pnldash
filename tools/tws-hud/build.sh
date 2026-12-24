#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
BRIDGE_CFG="$(cd "$DIR/.." && pwd)/tws-bridge/config.json"
NODE_BIN="$(node -p 'process.execPath' 2>/dev/null || command -v node || true)"
APP_DIR="$DIR/build/TWS HUD.app"
BIN_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"

rm -rf "$APP_DIR"
mkdir -p "$BIN_DIR" "$RES_DIR"

echo "Compiling TWS HUD (Swift + SwiftUI + AppKit + Carbon)..."
swiftc \
  -O \
  -module-cache-path /tmp/tws-hud-modcache \
  -target arm64-apple-macosx14.0 \
  -framework AppKit \
  -framework SwiftUI \
  -framework Carbon \
  -framework Combine \
  -framework UniformTypeIdentifiers \
  "$DIR"/Sources/*.swift \
  -o "$BIN_DIR/tws-hud"

cat > "$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>tws-hud</string>
  <key>CFBundleIdentifier</key>
  <string>uz.pnldash.tws-hud</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>TWS HUD</string>
  <key>CFBundleDisplayName</key>
  <string>TWS HUD</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>NSAppleEventsUsageDescription</key>
  <string>TWS HUD reads the active TradingView tab title in Google Chrome to auto-fill the ticker symbol.</string>
  <key>TwsBridgeConfigPath</key>
  <string>${BRIDGE_CFG}</string>
  <key>TwsNodePath</key>
  <string>${NODE_BIN}</string>
</dict>
</plist>
EOF

# Ad-hoc sign with a stable identifier so macOS Automation permission sticks across launches.
codesign --force --sign - --identifier "uz.pnldash.tws-hud" "$APP_DIR" >/dev/null 2>&1 || true

echo "Built: $APP_DIR"
echo "Run:   open \"$APP_DIR\""
