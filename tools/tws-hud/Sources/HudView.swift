import AppKit
import SwiftUI

/// Native macOS frosted dark HUD backdrop (`NSVisualEffectView` `.hudWindow` + deep charcoal tint).
private struct HudBackdrop: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .hudWindow
        view.blendingMode = .behindWindow
        view.state = .active
        view.wantsLayer = true
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

struct HudView: View {
    @ObservedObject var store: HudStore
    var onClose: () -> Void
    var onHeightChange: (CGFloat) -> Void

    @FocusState private var tickerFocused: Bool

    private let tintBg = Color(red: 0.065, green: 0.072, blue: 0.088).opacity(0.84)
    private let cardBg = Color.white.opacity(0.055)
    private let fieldBg = Color(red: 0.11, green: 0.12, blue: 0.14).opacity(0.92)
    private let border = Color.white.opacity(0.12)
    private let subtleBorder = Color.white.opacity(0.08)
    private let muted = Color(white: 0.58)
    private let blue = Color(red: 0.11, green: 0.49, blue: 0.96)
    private let teal = Color(red: 0.08, green: 0.78, blue: 0.78)
    private let amber = Color(red: 0.98, green: 0.69, blue: 0.10)
    private let green = Color(red: 0.36, green: 0.82, blue: 0.28)
    private let red = Color(red: 0.94, green: 0.29, blue: 0.31)

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            headerBar

            if !store.activeTickersSummary.isEmpty {
                activeTickersStrip
            }

            statusAlerts

            if store.status != nil {
                if let arm = store.tickerActiveArm {
                    armedSection(arm)
                } else if !store.tickerLiveOrders.isEmpty {
                    ForEach(store.tickerLiveOrders) { order in
                        orderSection(order)
                    }
                } else {
                    quickOrderSection
                }
            }

            if let msg = store.bannerText {
                bannerView(msg)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 10)
        .frame(width: FloatingHudPanel.panelWidth)
        .fixedSize(horizontal: false, vertical: true)
        .background(
            ZStack {
                HudBackdrop()
                tintBg
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .stroke(
                    store.status?.isLiveAccount == true ? red.opacity(0.75) : Color.white.opacity(0.16),
                    lineWidth: 1
                )
        )
        .background(
            GeometryReader { geo in
                Color.clear
                    .onAppear {
                        let h = geo.size.height
                        DispatchQueue.main.async { onHeightChange(h) }
                    }
                    .onChange(of: geo.size.height) { _, h in
                        DispatchQueue.main.async { onHeightChange(h) }
                    }
            }
        )
        .preferredColorScheme(.dark)
        .onChange(of: tickerFocused) { _, focused in
            store.isEditingTicker = focused
        }
        .onChange(of: store.isPanelKey) { _, isKey in
            if !isKey && tickerFocused {
                tickerFocused = false
            }
        }
        .onChange(of: store.focusTickerRequest) { _, _ in
            tickerFocused = true
        }
    }

    // MARK: - Header Bar (Always Visible, Draggable)

    private var headerBar: some View {
        HStack(spacing: 6) {
            // Subtle drag handle indicator
            Image(systemName: "line.3.horizontal")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(Color.white.opacity(0.28))
                .padding(.trailing, 1)

            // Ticker input + Chrome sync refresh button
            HStack(spacing: 4) {
                TextField("TICKER", text: $store.ticker)
                    .textFieldStyle(.plain)
                    .font(.system(size: 14.5, weight: .bold, design: .monospaced))
                    .foregroundColor(.white)
                    .focused($tickerFocused)
                    .frame(width: 74)
                    .onSubmit {
                        tickerFocused = false
                    }
                Button {
                    Task { await store.syncTickerFromChrome(silent: false, force: true) }
                } label: {
                    Image(systemName: store.detectedFromChrome ? "globe" : "arrow.clockwise")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(store.detectedFromChrome ? teal : muted)
                }
                .buttonStyle(.plain)
                .help("Sync ticker from Chrome's active TradingView tab (⌘R)")
            }
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(fieldBg)
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(tickerFocused ? blue : border, lineWidth: 1))
            .cornerRadius(6)

            // Bridge / TWS status pill
            HStack(spacing: 4) {
                Circle()
                    .fill(statusDotColor)
                    .frame(width: 6, height: 6)
                Text(store.status?.statusLine ?? (store.connectionError != nil ? "bridge off" : "checking…"))
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(statusTextColor)
                    .lineLimit(1)
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(Color.white.opacity(0.04))
            .cornerRadius(5)

            Spacer(minLength: 2)

            // Chrome auto-sync toggle
            headerIconBtn(
                systemName: "link",
                active: store.autoSyncChrome,
                tint: teal,
                help: store.autoSyncChrome ? "Chrome TV auto-sync ON" : "Chrome TV auto-sync OFF"
            ) {
                store.autoSyncChrome.toggle()
            }

            // Pin (ignore Esc) toggle
            headerIconBtn(
                systemName: store.pinned ? "pin.fill" : "pin",
                active: store.pinned,
                tint: amber,
                help: store.pinned ? "Pinned (Esc won't hide HUD)" : "Pin to prevent Esc from hiding HUD"
            ) {
                store.pinned.toggle()
            }

            // Hide HUD
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundColor(muted)
                    .frame(width: 22, height: 22)
                    .background(Color.white.opacity(0.04))
                    .cornerRadius(5)
            }
            .buttonStyle(.plain)
            .help("Hide HUD (\(store.hotKeyPreset.label) or Esc)")
        }
    }

    private func headerIconBtn(
        systemName: String,
        active: Bool,
        tint: Color,
        help: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(active ? tint : muted)
                .frame(width: 22, height: 22)
                .background(active ? tint.opacity(0.16) : Color.white.opacity(0.04))
                .cornerRadius(5)
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private var statusDotColor: Color {
        guard let st = store.status else { return amber }
        if st.isLiveAccount { return red }
        if st.hasMarketDataIssue { return amber }
        if st.canOrder { return green }
        return amber
    }

    private var statusTextColor: Color {
        guard let st = store.status else { return muted }
        if st.isLiveAccount { return Color(red: 1.0, green: 0.56, blue: 0.56) }
        if st.hasMarketDataIssue { return amber }
        if st.canOrder { return Color(red: 0.66, green: 0.90, blue: 0.48) }
        return amber
    }

    // MARK: - Status / Error / Live-Account Banners

    @ViewBuilder
    private var statusAlerts: some View {
        if let cfgErr = store.configError {
            errorBox(cfgErr, actionLabel: "Locate config.json") {
                store.chooseConfigFile()
            }
        } else if case .starting = store.bridgeProcessState, store.status == nil {
            errorBox("Starting local tws-bridge…", actionLabel: "Log") {
                store.openBridgeLog()
            }
        } else if case .failed(let why) = store.bridgeProcessState, store.status == nil {
            errorBox("tws-bridge failed: \(why)", actionLabel: "Start Bridge") {
                store.startBridge()
            }
        } else if let connErr = store.connectionError {
            if store.bridgeProcessState.isManaged {
                errorBox("Waiting for tws-bridge…", actionLabel: "Log") {
                    store.openBridgeLog()
                }
            } else {
                errorBox(connErr, actionLabel: "Start Bridge") {
                    store.startBridge()
                }
            }
        } else if store.status?.isLiveAccount == true {
            HStack(spacing: 5) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 10))
                Text("LIVE ACCOUNT")
                    .font(.system(size: 10, weight: .bold))
                Spacer()
                Text(store.status?.paper_only == true ? "blocked (paperOnly)" : "REAL MONEY")
                    .font(.system(size: 10, weight: .semibold))
            }
            .foregroundColor(.white)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(red.opacity(0.85))
            .cornerRadius(6)
        }
        if store.status?.hasMarketDataIssue == true {
            let codeTxt = store.status?.tws.market_data_code.map { " (\($0))" } ?? ""
            HStack(alignment: .top, spacing: 6) {
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 10.5, weight: .bold))
                    .foregroundColor(amber)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text("TWS market data down\(codeTxt) — restart/reconnect TWS")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(amber)
                    if let msg = store.status?.tws.market_data_error, !msg.isEmpty {
                        Text(msg)
                            .font(.system(size: 9.5))
                            .foregroundColor(Color.white.opacity(0.76))
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(amber.opacity(0.13))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(amber.opacity(0.45), lineWidth: 1))
            .cornerRadius(6)
        }
    }

    private func bannerView(_ msg: String) -> some View {
        HStack(spacing: 5) {
            Circle()
                .fill(store.bannerIsError ? red : green)
                .frame(width: 6, height: 6)
            Text(msg)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundColor(store.bannerIsError ? Color(red: 1.0, green: 0.62, blue: 0.62) : Color(red: 0.72, green: 0.94, blue: 0.56))
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((store.bannerIsError ? red : green).opacity(0.13))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.bannerIsError ? red : green).opacity(0.38), lineWidth: 1))
        .cornerRadius(6)
    }

    // MARK: - Active Tickers Strip (1-click jump to any open position / arm / limit)

    private var activeTickersStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 5) {
                ForEach(store.activeTickersSummary, id: \.ticker) { item in
                    let tone: Color = item.kind == "held" ? green : (item.kind == "armed" ? amber : teal)
                    let selected = item.ticker == store.ticker
                    Button {
                        store.ticker = item.ticker
                        store.detectedFromChrome = false
                    } label: {
                        HStack(spacing: 4) {
                            Circle().fill(tone).frame(width: 5, height: 5)
                            Text(item.ticker)
                                .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                            Text(item.badge)
                                .font(.system(size: 9, weight: .bold))
                                .foregroundColor(tone)
                        }
                        .foregroundColor(.white)
                        .padding(.horizontal, 7)
                        .frame(height: 22)
                        .background(selected ? tone.opacity(0.22) : cardBg)
                        .overlay(RoundedRectangle(cornerRadius: 5).stroke(selected ? tone : border, lineWidth: 1))
                        .cornerRadius(5)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(height: 24)
    }

    // MARK: - Quick Order Entry Section

    private var quickOrderSection: some View {
        VStack(alignment: .leading, spacing: 7) {
            // Row 1: Shared trade params ($, TP%, SL%) + Instant Buy (Ask +%, Spr <=%)
            HStack(spacing: 5) {
                numField("$", text: $store.amountUsd, placeholder: defaultUsdPlaceholder, invalid: store.usdInvalid || store.overMaxNotional)
                numField("TP%", text: $store.takeProfitPct, placeholder: "20", invalid: store.tpVal == nil)
                numField("SL%", text: $store.stopPct, placeholder: "10", invalid: store.slVal == nil)
                numField("ASK +%", text: $store.askOffsetPct, placeholder: "1", invalid: !store.usingCustomPrice && store.askOffVal == nil)
                    .opacity(store.usingCustomPrice ? 0.45 : 1.0)
                numField("SPR ≤%", text: $store.maxSpreadPct, placeholder: "0", invalid: !store.usingCustomPrice && store.maxSprVal == nil)
                    .opacity(store.usingCustomPrice ? 0.45 : 1.0)
            }

            // Row 2: Optional @ $ + Primary Buy button
            VStack(spacing: 3) {
                HStack(spacing: 5) {
                    HStack(spacing: 3) {
                        Text("@")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(store.usingCustomPrice ? (store.confirmBounce ? amber : teal) : muted)
                        TextField("ask", text: $store.customPrice)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundColor(.white)
                        if store.usingCustomPrice {
                            Button { store.customPrice = "" } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 10))
                                    .foregroundColor(muted)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 6)
                    .frame(width: 90, height: 31)
                    .background(fieldBg)
                    .overlay(
                        RoundedRectangle(cornerRadius: 6)
                            .stroke(
                                store.usingCustomPrice
                                    ? (!store.customPriceValid ? red : (store.confirmBounce ? amber : teal))
                                    : border,
                                lineWidth: 1
                            )
                    )
                    .cornerRadius(6)

                    Button { store.submitBuy() } label: {
                        HStack(spacing: 4) {
                            Text(store.buyButtonTitle)
                                .font(.system(size: 12, weight: .bold))
                                .lineLimit(1)
                            if store.canClickBuy {
                                Text("⌘↩")
                                    .font(.system(size: 9.5, weight: .medium))
                                    .opacity(0.75)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 31)
                        .background(buyButtonBg)
                        .foregroundColor(buyButtonFg)
                        .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canClickBuy)
                    .opacity(store.canClickBuy ? 1.0 : 0.45)
                }

                Text(store.buySubline)
                    .font(.system(size: 9.5))
                    .foregroundColor(store.overMaxNotional || (store.usingCustomPrice && !store.customPriceValid) ? Color(red: 1.0, green: 0.54, blue: 0.54) : muted)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .center)
            }

            // Collapsible EMA / Bounce Drawer Bar
            Button {
                store.showEmaSection.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: store.showEmaSection ? "chevron.down" : "chevron.right")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundColor(muted)
                    Text("EMA / Bounce")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(Color.white.opacity(0.78))
                    if !store.showEmaSection {
                        Text("· \(store.emaCollapsedSummary)")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundColor(store.confirmBounce ? amber.opacity(0.9) : teal.opacity(0.9))
                            .lineLimit(1)
                    }
                    Spacer()
                    Text(store.showEmaSection ? "hide" : "⌘⇧↩")
                        .font(.system(size: 9))
                        .foregroundColor(muted)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(Color.white.opacity(0.04))
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(subtleBorder, lineWidth: 1))
                .cornerRadius(5)
            }
            .buttonStyle(.plain)

            if store.showEmaSection {
                emaExpandedControls
            }
        }
    }

    private var emaExpandedControls: some View {
        VStack(alignment: .leading, spacing: 7) {
            // Row 3: EMA / TF / +% / GTD
            HStack(spacing: 5) {
                numField("EMA", text: $store.emaLen, placeholder: "7", invalid: store.emaLenVal == nil)
                darkMenuField(
                    "TF",
                    label: store.emaTf.label,
                    labelColor: store.emaTf.isSwing ? amber : (store.emaTf == .m15 || store.emaTf == .m10 ? green : .white)
                ) {
                    ForEach(EmaTimeframe.allCases) { tf in
                        Button(tf.label) { store.selectEmaTimeframe(tf) }
                    }
                }
                numField("+%", text: $store.emaOffsetPct, placeholder: "1", invalid: store.emaOffVal == nil)
                darkMenuField("GTD", label: store.gtd.label) {
                    ForEach(GtdOption.allCases) { opt in
                        Button(opt.label) { store.gtd = opt }
                    }
                }
            }

            // Row 4: Follow ↑ / Proj +1 / Confirm bounce / EOD exit
            HStack(spacing: 8) {
                toggleChip("Follow ↑", isOn: $store.followEma, tint: .white)
                toggleChip("Proj +1", isOn: $store.projectEma, tint: teal)
                toggleChip("Confirm bounce", isOn: $store.confirmBounce, tint: amber)
                Spacer(minLength: 2)
                Menu {
                    ForEach(EodExitOption.allCases) { opt in
                        Button(opt == .off ? "EOD: Off (allow overnight)" : "EOD: Flatten at \(opt.label)") {
                            store.eodExit = opt
                        }
                    }
                } label: {
                    HStack(spacing: 2) {
                        Text(store.eodExit.shortLabel)
                            .font(.system(size: 9.5, weight: store.eodExit == .off ? .regular : .bold, design: .monospaced))
                            .foregroundColor(store.eodExit == .off ? muted : amber)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 7))
                            .foregroundColor(muted)
                    }
                    .padding(.horizontal, 5)
                    .frame(height: 19)
                    .background(store.eodExit == .off ? fieldBg : amber.opacity(0.14))
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(store.eodExit == .off ? border : amber.opacity(0.5), lineWidth: 1))
                    .cornerRadius(4)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .help("Auto-flatten 100% before regular close (15:55 ET) or before overnight (19:50 ET). Auto-sets to 15:55 ET on ≤15m and Off on ≥30m swings; cancellable on any open order.")
            }

            // Row 4b: Bounce tuning strip
            if store.confirmBounce {
                VStack(spacing: 4) {
                    HStack(spacing: 8) {
                        inlineTinyField("BOUNCE +%", text: $store.bouncePct, tint: amber, invalid: store.bounceVal == nil)
                            .help("Rebound % above dip low required to confirm bounce (0.5–10%)")
                        inlineTinyField("ABORT −%", text: $store.maxDipPct, tint: Color(red: 1.0, green: 0.56, blue: 0.56), invalid: store.maxDipVal == nil)
                            .help("Max % drop below target before aborting as a falling knife (1–15%)")
                        Spacer(minLength: 0)
                        toggleChip("Reclaim ≥ lvl", isOn: $store.reclaimTarget, tint: amber)
                    }
                    HStack(spacing: 8) {
                        inlineTinyField("MAX DROP %", text: $store.maxPullbackPct, tint: Color(red: 1.0, green: 0.56, blue: 0.56), invalid: store.maxPullbackVal == nil)
                            .help("Max % pullback from arm/peak high to target (default 20%, 0 = off; blocks waterfall crashes like AKAN)")
                        inlineTinyField("HOLD s", text: $store.confirmSec, tint: teal, invalid: store.confirmSecVal == nil)
                            .help("Seconds price must hold ≥ trigger before firing buy (default 15s, 0 = instant)")
                        Spacer(minLength: 0)
                    }
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 5)
                .background(amber.opacity(0.09))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(amber.opacity(0.32), lineWidth: 1))
                .cornerRadius(6)
            }

            // Row 5: EMA Limit / Arm bounce + Preview
            VStack(spacing: 3) {
                HStack(spacing: 5) {
                    Button { store.submitEma() } label: {
                        HStack(spacing: 4) {
                            Text(store.emaButtonTitle)
                                .font(.system(size: 11.5, weight: .bold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.84)
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 31)
                        .background(emaButtonBg)
                        .foregroundColor(emaButtonFg)
                        .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canClickEma)
                    .opacity(store.canClickEma ? 1.0 : 0.45)

                    Button { store.runEmaPreview() } label: {
                        Text(store.previewLoading ? "…" : "Preview")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(store.confirmBounce ? amber : teal)
                            .padding(.horizontal, 9)
                            .frame(height: 31)
                            .background(Color.white.opacity(0.04))
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.confirmBounce ? amber : teal).opacity(0.65), lineWidth: 1))
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canClickEma || store.previewLoading)
                    .opacity((store.canClickEma && !store.previewLoading) ? 1.0 : 0.45)
                    .help("Preview exact TWS EMA, limit, shares, TP & SL (⌘P)")
                }

                Text(store.emaSubline)
                    .font(.system(size: 9.5))
                    .foregroundColor(muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
                    .frame(maxWidth: .infinity, alignment: .center)
            }

            // Inline Preview result
            if let pErr = store.emaPreviewError {
                Text("Preview: \(pErr)")
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.56, blue: 0.56))
                    .fixedSize(horizontal: false, vertical: true)
            } else if let p = store.emaPreview {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(store.confirmBounce ? "Target" : "Limit") \(BridgeFormat.px(p.limit)) (\(p.qty) sh · $\(Int(p.notional.rounded()))) · TP \(p.take_profit.map(BridgeFormat.px) ?? "off") · SL \(p.stop.map(BridgeFormat.px) ?? "off")")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundColor(store.confirmBounce ? amber : teal)
                        .fixedSize(horizontal: false, vertical: true)
                    if let note = p.note, !note.isEmpty {
                        Text(note)
                            .font(.system(size: 9.5))
                            .foregroundColor(muted)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(7)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background((store.confirmBounce ? amber : teal).opacity(0.10))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.confirmBounce ? amber : teal).opacity(0.35), lineWidth: 1))
                .cornerRadius(6)
            }

            // Subtle keyboard shortcut hint
            Text("\(store.hotKeyPreset.label) toggle · ⌘↩ buy · ⌘⇧↩ EMA · ⌘P preview · ⌘R sync")
                .font(.system(size: 9))
                .foregroundColor(Color.white.opacity(0.35))
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.top, 1)
        }
    }

    // MARK: - Armed Bounce Card

    private func armedSection(_ a: BridgeArmedBounce) -> some View {
        let tone = a.state == "touched" ? teal : amber
        let busy = store.sendingKind == "arm:\(a.arm_id)"
        return VStack(alignment: .leading, spacing: 6) {
            Text(BridgeFormat.armedSummary(a))
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(tone)
                .fixedSize(horizontal: false, vertical: true)
            if let qErr = a.quote_error, !qErr.isEmpty {
                Text("⚠ no live quotes: \(qErr)")
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.56, blue: 0.56))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if a.state != "triggering" {
                Button { store.disarm(a) } label: {
                    Text(busy ? "disarming…" : "Disarm")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(amber)
                        .frame(maxWidth: .infinity)
                        .frame(height: 29)
                        .background(amber.opacity(0.12))
                        .overlay(RoundedRectangle(cornerRadius: 6).stroke(amber, lineWidth: 1))
                        .cornerRadius(6)
                }
                .buttonStyle(.plain)
                .disabled(store.sendingKind != nil)
            }
        }
        .padding(9)
        .background(cardBg)
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(tone.opacity(0.45), lineWidth: 1))
        .cornerRadius(8)
    }

    // MARK: - Active Order & Position Management Card

    private func orderSection(_ o: BridgeOrderRecord) -> some View {
        let busy = store.sendingKind != nil
        let isHeld = o.held > 0
        let canPartial = o.held >= 2
        let canMoveSl = o.hasWorkingStop || !o.hasWorkingTp
        let canMoveTp = o.hasWorkingTp || !o.hasWorkingStop
        let live = store.status?.isLiveAccount == true
        let manualPx = store.sellLimitPriceValid ? store.parsedSellLimitPrice : nil
        let manualInvalid = store.usingSellLimitPrice && !store.sellLimitPriceValid
        let pxSuffix = manualPx.map { " @ \(BridgeFormat.px($0))" } ?? ""
        let sellLabel = o.isExitWorking
            ? (live ? "Sell LIVE lower\(pxSuffix)" : "Sell lower\(pxSuffix)")
            : (live ? "Sell LIVE \(o.held)\(pxSuffix)" : "Sell \(o.held)\(pxSuffix)")
        let supportsSellPx = store.status?.sell_limit_price == true
        let dataDown = store.status?.hasMarketDataIssue == true

        return VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .top, spacing: 6) {
                Text(BridgeFormat.orderSummary(o))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(isHeld ? Color(red: 0.66, green: 0.91, blue: 0.46) : .white)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 2)
                if !o.isExitWorking {
                    let activeEod = o.eod_exit.flatMap { $0.isEmpty ? nil : $0 }
                    Menu {
                        if activeEod != nil {
                            Button("Cancel EOD exit (allow overnight)") { store.setOrderEod(o, to: .off) }
                            Divider()
                        }
                        Button("Flatten at 15:55 ET") { store.setOrderEod(o, to: .rthClose) }
                        Button("Flatten at 19:50 ET") { store.setOrderEod(o, to: .ahClose) }
                    } label: {
                        HStack(spacing: 2) {
                            Text(activeEod.map { "EOD \($0)" } ?? "EOD off")
                                .font(.system(size: 9.5, weight: activeEod != nil ? .bold : .regular, design: .monospaced))
                                .foregroundColor(activeEod != nil ? amber : muted)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.system(size: 7))
                                .foregroundColor(muted)
                        }
                        .padding(.horizontal, 5)
                        .frame(height: 19)
                        .background(activeEod != nil ? amber.opacity(0.14) : Color.white.opacity(0.04))
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(activeEod != nil ? amber.opacity(0.55) : subtleBorder, lineWidth: 1))
                        .cornerRadius(4)
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .disabled(busy)
                    .help(activeEod != nil ? "Auto-flatten 100% at \(activeEod!) ET — click to cancel or change" : "Set an EOD auto-flatten time (15:55 ET or 19:50 ET)")
                }
            }

            if let f = o.follow, f.active {
                let tfLabel = f.ema_tf == "1d" ? "D" : f.ema_tf
                Text("following \(tfLabel) \(f.project_ema == true ? "Proj " : "")EMA\(f.ema_len) (\(BridgeFormat.px(f.ema))\(f.moves > 0 ? ", moved \(f.moves)×" : ""))")
                    .font(.system(size: 10))
                    .foregroundColor(teal)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let err = o.error, !err.isEmpty {
                Text(err)
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.56, blue: 0.56))
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Sell / Partial Sell row
            if isHeld && store.status?.canSell == true {
                HStack(spacing: 4) {
                    if o.isExitWorking && supportsSellPx {
                        sellLimitInput(height: 29, highlightAmber: dataDown)
                    }
                    Button { store.sellOrder(o) } label: {
                        Text(busy ? "…" : sellLabel)
                            .font(.system(size: 12, weight: .bold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 29)
                            .background(red)
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(busy || manualInvalid)
                    .opacity((busy || manualInvalid) ? 0.45 : 1.0)

                    if !o.isExitWorking && store.status?.position_manage == true {
                        miniDangerBtn("50%", disabled: busy || !canPartial || manualInvalid) { store.sellOrder(o, pct: 50) }
                        miniDangerBtn("25%", disabled: busy || !canPartial || manualInvalid) { store.sellOrder(o, pct: 25) }
                        TextField("33", text: $store.partialSellPct)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .multilineTextAlignment(.center)
                            .frame(width: 34, height: 29)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 5).stroke(border, lineWidth: 1))
                            .cornerRadius(5)
                        miniDangerBtn("%", disabled: busy || !canPartial || manualInvalid) {
                            if let p = Double(store.partialSellPct), p >= 1, p < 100 {
                                store.sellOrder(o, pct: p)
                            }
                        }
                    }
                }
                if dataDown && supportsSellPx && manualPx == nil {
                    Text("No TWS bid — type a @ $ limit from TradingView to sell immediately")
                        .font(.system(size: 9.5))
                        .foregroundColor(amber.opacity(0.9))
                }
            }

            // Chase / Cancel row
            if o.canChase || o.isCancellable {
                HStack(spacing: 5) {
                    if o.canChase {
                        Button { store.chaseOrder(o) } label: {
                            Text("Chase ask")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .frame(height: 27)
                                .background(fieldBg)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(border, lineWidth: 1))
                                .cornerRadius(6)
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                    if o.isCancellable {
                        Button { store.cancelOrder(o) } label: {
                            Text(o.filled_qty > 0 ? "Cancel rest" : "Cancel")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .frame(height: 27)
                                .background(fieldBg)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(border, lineWidth: 1))
                                .cornerRadius(6)
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                }
            }

            // Position management: 1-click SL->BE & SL->EMA + optional @ bid manual sell limit
            if isHeld && !o.isExitWorking && store.status?.position_manage == true {
                HStack(spacing: 5) {
                    miniOutlineBtn("SL→BE", tint: green, disabled: busy || !canMoveSl) { store.moveStopBE(o) }
                    miniOutlineBtn("SL→\(store.slEmaTf.label) EMA\(store.slEmaLen)", tint: teal, disabled: busy || !canMoveSl) {
                        store.moveStopEma(o)
                    }
                    if supportsSellPx {
                        sellLimitInput(height: 23, highlightAmber: dataDown)
                    }
                    Spacer(minLength: 2)
                    Button {
                        store.showPositionAdvanced.toggle()
                    } label: {
                        HStack(spacing: 3) {
                            Text("SL/TP")
                                .font(.system(size: 10, weight: .semibold))
                            Image(systemName: store.showPositionAdvanced ? "chevron.up" : "chevron.down")
                                .font(.system(size: 8.5, weight: .bold))
                        }
                        .foregroundColor(muted)
                        .padding(.horizontal, 6)
                        .frame(height: 23)
                        .background(Color.white.opacity(0.05))
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(subtleBorder, lineWidth: 1))
                        .cornerRadius(4)
                    }
                    .buttonStyle(.plain)
                }

                if store.showPositionAdvanced {
                    Divider().background(subtleBorder)

                    // EMA SL tuning
                    HStack(spacing: 4) {
                        Text("EMA SL")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundColor(muted)
                        TextField("7", text: $store.slEmaLen)
                            .textFieldStyle(.plain)
                            .font(.system(size: 10.5, design: .monospaced))
                            .multilineTextAlignment(.center)
                            .frame(width: 28, height: 22)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                            .cornerRadius(4)
                        Menu {
                            ForEach(EmaTimeframe.allCases) { tf in
                                Button(tf.label) { store.slEmaTf = tf }
                            }
                        } label: {
                            HStack(spacing: 2) {
                                Text(store.slEmaTf.label)
                                    .font(.system(size: 10.5, design: .monospaced))
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 7.5))
                                    .foregroundColor(muted)
                            }
                            .foregroundColor(.white)
                            .padding(.horizontal, 6)
                            .frame(height: 22)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                            .cornerRadius(4)
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        TextField("0.5", text: $store.slEmaOffsetPct)
                            .textFieldStyle(.plain)
                            .font(.system(size: 10.5, design: .monospaced))
                            .multilineTextAlignment(.center)
                            .frame(width: 34, height: 22)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                            .cornerRadius(4)
                        Text("-%")
                            .font(.system(size: 9.5))
                            .foregroundColor(muted)
                        Spacer(minLength: 0)
                    }

                    // Custom SL
                    HStack(spacing: 4) {
                        Text("SL")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(muted)
                            .frame(width: 18, alignment: .leading)
                        TextField("$ or ±% (e.g. 2.10 / +5%)", text: $store.slInput)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .padding(.horizontal, 5)
                            .frame(height: 23)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                            .cornerRadius(4)
                            .onSubmit { store.moveStopCustom(o) }
                        miniOutlineBtn("Set SL", tint: .white, disabled: busy || !canMoveSl || store.slInput.isEmpty) {
                            store.moveStopCustom(o)
                        }
                    }

                    // Custom TP
                    HStack(spacing: 4) {
                        Text("TP")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(muted)
                            .frame(width: 18, alignment: .leading)
                        TextField("$ or +% (e.g. 3.10 / +30%)", text: $store.tpInput)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .padding(.horizontal, 5)
                            .frame(height: 23)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                            .cornerRadius(4)
                            .onSubmit { store.moveTargetCustom(o) }
                        miniOutlineBtn("Set TP", tint: .white, disabled: busy || !canMoveTp || store.tpInput.isEmpty) {
                            store.moveTargetCustom(o)
                        }
                        miniOutlineBtn("× TP", tint: red, disabled: busy || !o.hasWorkingTp) {
                            store.cancelTarget(o)
                        }
                    }
                }
            }
        }
        .padding(9)
        .background(cardBg)
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(isHeld ? green.opacity(0.45) : border, lineWidth: 1))
        .cornerRadius(8)
    }

    // MARK: - Helpers

    private var defaultUsdPlaceholder: String {
        if let v = store.status?.order.amountUsd, v > 0 { return String(Int(v)) }
        return "500"
    }

    private var buyButtonBg: Color {
        if store.status?.isLiveAccount == true { return red }
        if store.usingCustomPrice && store.customPriceValid {
            return store.confirmBounce ? amber : teal
        }
        return blue
    }

    private var buyButtonFg: Color {
        if store.status?.isLiveAccount == true { return .white }
        if store.usingCustomPrice && store.customPriceValid { return Color(white: 0.08) }
        return .white
    }

    private var emaButtonBg: Color {
        if store.status?.isLiveAccount == true { return red }
        return store.confirmBounce ? amber : teal
    }

    private var emaButtonFg: Color {
        store.status?.isLiveAccount == true ? .white : Color(white: 0.08)
    }

    private func sellLimitInput(height: CGFloat, highlightAmber: Bool) -> some View {
        let strokeColor: Color = store.usingSellLimitPrice
            ? (!store.sellLimitPriceValid ? red : teal)
            : (highlightAmber ? amber : border)
        return HStack(spacing: 2) {
            Text("@")
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(store.usingSellLimitPrice ? teal : (highlightAmber ? amber : muted))
            TextField("bid", text: $store.sellLimitPrice)
                .textFieldStyle(.plain)
                .font(.system(size: 11, design: .monospaced))
                .foregroundColor(.white)
            if store.usingSellLimitPrice {
                Button { store.sellLimitPrice = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 9.5))
                        .foregroundColor(muted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 5)
        .frame(width: 78, height: height)
        .background(fieldBg)
        .overlay(RoundedRectangle(cornerRadius: 5).stroke(strokeColor, lineWidth: 1))
        .cornerRadius(5)
        .help("Optional manual sell limit $ (works even if TWS market data is down)")
    }

    private func numField(_ label: String, text: Binding<String>, placeholder: String, invalid: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(muted)
                .lineLimit(1)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundColor(.white)
                .padding(.horizontal, 5)
                .frame(height: 23)
                .background(fieldBg)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(invalid ? red : border, lineWidth: 1))
                .cornerRadius(5)
        }
        .frame(maxWidth: .infinity)
    }

    private func darkMenuField<MenuContent: View>(
        _ title: String,
        label: String,
        labelColor: Color = .white,
        @ViewBuilder content: () -> MenuContent
    ) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(muted)
                .lineLimit(1)
            Menu {
                content()
            } label: {
                HStack(spacing: 2) {
                    Text(label)
                        .font(.system(size: 11, weight: labelColor == .white ? .regular : .bold, design: .monospaced))
                        .foregroundColor(labelColor)
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 7.5))
                        .foregroundColor(muted)
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity)
                .frame(height: 23)
                .background(fieldBg)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(border, lineWidth: 1))
                .cornerRadius(5)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity)
    }

    private func inlineTinyField(_ label: String, text: Binding<String>, tint: Color, invalid: Bool = false) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.system(size: 8.5, weight: .bold))
                .foregroundColor(tint)
            TextField("", text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 10.5, design: .monospaced))
                .multilineTextAlignment(.center)
                .frame(width: 34, height: 21)
                .background(fieldBg)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(invalid ? red : border, lineWidth: 1))
                .cornerRadius(4)
        }
    }

    private func toggleChip(_ label: String, isOn: Binding<Bool>, tint: Color) -> some View {
        Button { isOn.wrappedValue.toggle() } label: {
            HStack(spacing: 4) {
                Image(systemName: isOn.wrappedValue ? "checkmark.square.fill" : "square")
                    .font(.system(size: 11))
                    .foregroundColor(isOn.wrappedValue ? blue : muted)
                Text(label)
                    .font(.system(size: 10.5, weight: isOn.wrappedValue ? .semibold : .regular))
                    .foregroundColor(isOn.wrappedValue ? tint : muted)
            }
        }
        .buttonStyle(.plain)
    }

    private func miniDangerBtn(_ title: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(Color(red: 1.0, green: 0.56, blue: 0.56))
                .padding(.horizontal, 6)
                .frame(height: 29)
                .background(red.opacity(0.14))
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(red.opacity(0.6), lineWidth: 1))
                .cornerRadius(5)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1.0)
    }

    private func miniOutlineBtn(_ title: String, tint: Color, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(tint)
                .padding(.horizontal, 7)
                .frame(height: 23)
                .background(tint.opacity(0.11))
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(tint.opacity(0.55), lineWidth: 1))
                .cornerRadius(4)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1.0)
    }

    private func errorBox(_ msg: String, actionLabel: String, action: @escaping () -> Void) -> some View {
        HStack(spacing: 6) {
            Text(msg)
                .font(.system(size: 10.5))
                .foregroundColor(amber)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(actionLabel, action: action)
                .font(.system(size: 10.5, weight: .semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
        .padding(7)
        .background(amber.opacity(0.12))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(amber.opacity(0.4), lineWidth: 1))
        .cornerRadius(6)
    }
}
