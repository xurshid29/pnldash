import SwiftUI

struct HudView: View {
    @ObservedObject var store: HudStore
    var onClose: () -> Void

    @FocusState private var tickerFocused: Bool

    private let bg = Color(red: 0.075, green: 0.08, blue: 0.09)
    private let cardBg = Color(red: 0.11, green: 0.115, blue: 0.13)
    private let fieldBg = Color(red: 0.13, green: 0.135, blue: 0.15)
    private let border = Color.white.opacity(0.11)
    private let muted = Color(white: 0.56)
    private let blue = Color(red: 0.09, green: 0.47, blue: 0.95)
    private let teal = Color(red: 0.075, green: 0.76, blue: 0.76)
    private let amber = Color(red: 0.98, green: 0.68, blue: 0.08)
    private let green = Color(red: 0.38, green: 0.80, blue: 0.25)
    private let red = Color(red: 0.95, green: 0.30, blue: 0.31)

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            headerBar
            if !store.activeTickersSummary.isEmpty {
                activeTickersStrip
            }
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
                HStack(spacing: 5) {
                    Circle()
                        .fill(store.bannerIsError ? red : green)
                        .frame(width: 6, height: 6)
                    Text(msg)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundColor(store.bannerIsError ? Color(red: 1.0, green: 0.60, blue: 0.60) : Color(red: 0.72, green: 0.93, blue: 0.56))
                        .lineLimit(2)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background((store.bannerIsError ? red : green).opacity(0.12))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.bannerIsError ? red : green).opacity(0.35), lineWidth: 1))
                .cornerRadius(6)
            }
        }
        .padding(10)
        .frame(width: 356)
        .background(bg.opacity(0.96))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(store.status?.isLiveAccount == true ? red.opacity(0.6) : border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .preferredColorScheme(.dark)
        .onChange(of: tickerFocused) { _, focused in
            store.isEditingTicker = focused
        }
    }

    // MARK: - Header Bar

    private var headerBar: some View {
        HStack(spacing: 6) {
            // Ticker input with Chrome indicator
            HStack(spacing: 4) {
                TextField("TICKER", text: $store.ticker)
                    .textFieldStyle(.plain)
                    .font(.system(size: 15, weight: .bold, design: .monospaced))
                    .foregroundColor(.white)
                    .focused($tickerFocused)
                    .frame(width: 78)
                    .onSubmit {
                        tickerFocused = false
                    }
                Button {
                    Task { await store.syncTickerFromChrome(silent: false) }
                } label: {
                    Image(systemName: store.detectedFromChrome ? "globe" : "arrow.clockwise")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(store.detectedFromChrome ? teal : muted)
                }
                .buttonStyle(.plain)
                .help("Sync ticker from Google Chrome's active TradingView tab (⌘R)")
            }
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(fieldBg)
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(tickerFocused ? blue : border, lineWidth: 1))
            .cornerRadius(6)

            // Live status pill
            HStack(spacing: 4) {
                Circle()
                    .fill(statusDotColor)
                    .frame(width: 6, height: 6)
                Text(store.status?.statusLine ?? (store.connectionError != nil ? "bridge off" : "checking…"))
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(statusTextColor)
                    .lineLimit(1)
            }

            Spacer(minLength: 4)

            // Chrome auto-sync toggle
            Button {
                store.autoSyncChrome.toggle()
            } label: {
                Image(systemName: "link")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(store.autoSyncChrome ? teal : muted)
                    .frame(width: 22, height: 22)
                    .background(store.autoSyncChrome ? teal.opacity(0.15) : Color.clear)
                    .cornerRadius(5)
            }
            .buttonStyle(.plain)
            .help(store.autoSyncChrome ? "Chrome auto-sync ON (follows active TV tab)" : "Chrome auto-sync OFF")

            // Pin on top toggle
            Button {
                store.pinned.toggle()
            } label: {
                Image(systemName: store.pinned ? "pin.fill" : "pin")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(store.pinned ? amber : muted)
                    .frame(width: 22, height: 22)
                    .background(store.pinned ? amber.opacity(0.16) : Color.clear)
                    .cornerRadius(5)
            }
            .buttonStyle(.plain)
            .help(store.pinned ? "Pinned on top (click to unpin)" : "Pin floating over all windows")

            // Hide button
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundColor(muted)
                    .frame(width: 22, height: 22)
            }
            .buttonStyle(.plain)
            .help("Hide (\(store.hotKeyPreset.label) or Esc)")
        }
    }

    private var statusDotColor: Color {
        guard let st = store.status else { return amber }
        if st.isLiveAccount { return red }
        if st.canOrder { return green }
        return amber
    }

    private var statusTextColor: Color {
        guard let st = store.status else { return muted }
        if st.isLiveAccount { return Color(red: 1.0, green: 0.55, blue: 0.55) }
        if st.canOrder { return Color(red: 0.65, green: 0.89, blue: 0.45) }
        return amber
    }

    // MARK: - Active Tickers Strip (jump to any open position / arm in 1 click)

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
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(selected ? tone.opacity(0.22) : cardBg)
                        .overlay(RoundedRectangle(cornerRadius: 5).stroke(selected ? tone : border, lineWidth: 1))
                        .cornerRadius(5)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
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
                    HStack(spacing: 2) {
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
                    .frame(width: 86, height: 30)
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
                                    .opacity(0.7)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 30)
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
                    .foregroundColor(store.overMaxNotional || (store.usingCustomPrice && !store.customPriceValid) ? Color(red: 1.0, green: 0.52, blue: 0.52) : muted)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .center)
            }

            Divider().background(border)

            // Row 3: EMA / TF / +% / GTD
            HStack(spacing: 5) {
                numField("EMA", text: $store.emaLen, placeholder: "7", invalid: store.emaLenVal == nil)
                VStack(alignment: .leading, spacing: 2) {
                    Text("TF")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundColor(muted)
                    Picker("", selection: $store.emaTf) {
                        ForEach(EmaTimeframe.allCases) { tf in
                            Text(tf.rawValue).tag(tf)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .frame(maxWidth: .infinity)
                    .frame(height: 22)
                    .background(fieldBg)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(border, lineWidth: 1))
                    .cornerRadius(5)
                }
                numField("+%", text: $store.emaOffsetPct, placeholder: "1", invalid: store.emaOffVal == nil)
                VStack(alignment: .leading, spacing: 2) {
                    Text("GTD")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundColor(muted)
                    Picker("", selection: $store.gtd) {
                        ForEach(GtdOption.allCases) { opt in
                            Text(opt.label).tag(opt)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .frame(maxWidth: .infinity)
                    .frame(height: 22)
                    .background(fieldBg)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(border, lineWidth: 1))
                    .cornerRadius(5)
                }
            }

            // Row 4: Follow ↑ / Proj +1 / Confirm bounce
            HStack(spacing: 10) {
                toggleChip("Follow ↑", isOn: $store.followEma, tint: .white)
                toggleChip("Proj +1", isOn: $store.projectEma, tint: teal)
                toggleChip("Confirm bounce", isOn: $store.confirmBounce, tint: amber)
                Spacer(minLength: 0)
            }

            // Row 4b: Bounce tuning strip
            if store.confirmBounce {
                HStack(spacing: 8) {
                    inlineTinyField("BOUNCE +%", text: $store.bouncePct, tint: amber)
                    inlineTinyField("ABORT −%", text: $store.maxDipPct, tint: Color(red: 1.0, green: 0.55, blue: 0.55))
                    Spacer(minLength: 0)
                    toggleChip("Reclaim ≥ lvl", isOn: $store.reclaimTarget, tint: amber)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(Color(red: 0.14, green: 0.11, blue: 0.06))
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(amber.opacity(0.35), lineWidth: 1))
                .cornerRadius(5)
            }

            // Row 5: EMA Limit / Arm bounce + Preview
            VStack(spacing: 3) {
                HStack(spacing: 5) {
                    Button { store.submitEma() } label: {
                        HStack(spacing: 4) {
                            Text(store.emaButtonTitle)
                                .font(.system(size: 11.5, weight: .bold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 30)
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
                            .padding(.horizontal, 8)
                            .frame(height: 30)
                            .background(bg)
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.confirmBounce ? amber : teal).opacity(0.7), lineWidth: 1))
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
                    .frame(maxWidth: .infinity, alignment: .center)
            }

            // Inline Preview result
            if let pErr = store.emaPreviewError {
                Text("Preview: \(pErr)")
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.55, blue: 0.55))
            } else if let p = store.emaPreview {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(store.confirmBounce ? "Target" : "Limit") \(BridgeFormat.px(p.limit)) (\(p.qty) sh · $\(Int(p.notional.rounded()))) · TP \(p.take_profit.map(BridgeFormat.px) ?? "off") · SL \(p.stop.map(BridgeFormat.px) ?? "off")")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundColor(store.confirmBounce ? amber : teal)
                    if let note = p.note, !note.isEmpty {
                        Text(note)
                            .font(.system(size: 9.5))
                            .foregroundColor(muted)
                            .lineLimit(2)
                    }
                }
                .padding(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background((store.confirmBounce ? amber : teal).opacity(0.10))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke((store.confirmBounce ? amber : teal).opacity(0.35), lineWidth: 1))
                .cornerRadius(6)
            }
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
            if let qErr = a.quote_error, !qErr.isEmpty {
                Text("⚠ no live quotes: \(qErr)")
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.55, blue: 0.55))
            }
            if a.state != "triggering" {
                Button { store.disarm(a) } label: {
                    Text(busy ? "disarming…" : "Disarm")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(amber)
                        .frame(maxWidth: .infinity)
                        .frame(height: 28)
                        .background(amber.opacity(0.12))
                        .overlay(RoundedRectangle(cornerRadius: 6).stroke(amber, lineWidth: 1))
                        .cornerRadius(6)
                }
                .buttonStyle(.plain)
                .disabled(store.sendingKind != nil)
            }
        }
        .padding(8)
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
        let sellLabel = o.isExitWorking
            ? (live ? "Sell LIVE lower" : "Sell lower")
            : (live ? "Sell LIVE \(o.held)" : (o.held == o.sent.qty ? "Sell" : "Sell \(o.held)"))

        return VStack(alignment: .leading, spacing: 6) {
            Text(BridgeFormat.orderSummary(o))
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(isHeld ? Color(red: 0.65, green: 0.90, blue: 0.45) : .white)

            if let f = o.follow, f.active {
                Text("following \(f.ema_tf) \(f.project_ema == true ? "Proj " : "")EMA\(f.ema_len) (\(BridgeFormat.px(f.ema))\(f.moves > 0 ? ", moved \(f.moves)×" : ""))")
                    .font(.system(size: 10))
                    .foregroundColor(teal)
            }
            if let err = o.error, !err.isEmpty {
                Text(err)
                    .font(.system(size: 10))
                    .foregroundColor(Color(red: 1.0, green: 0.55, blue: 0.55))
            }

            // Sell / Partial Sell row
            if isHeld && store.status?.canSell == true {
                HStack(spacing: 4) {
                    Button { store.sellOrder(o) } label: {
                        Text(busy ? "…" : sellLabel)
                            .font(.system(size: 12, weight: .bold))
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 28)
                            .background(red)
                            .cornerRadius(6)
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)

                    if !o.isExitWorking && store.status?.position_manage == true {
                        miniDangerBtn("50%", disabled: busy || !canPartial) { store.sellOrder(o, pct: 50) }
                        miniDangerBtn("25%", disabled: busy || !canPartial) { store.sellOrder(o, pct: 25) }
                        TextField("33", text: $store.partialSellPct)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .multilineTextAlignment(.center)
                            .frame(width: 34, height: 28)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 5).stroke(border, lineWidth: 1))
                            .cornerRadius(5)
                        miniDangerBtn("%", disabled: busy || !canPartial) {
                            if let p = Double(store.partialSellPct), p >= 1, p < 100 {
                                store.sellOrder(o, pct: p)
                            }
                        }
                    }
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
                                .frame(height: 26)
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
                                .frame(height: 26)
                                .background(fieldBg)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(border, lineWidth: 1))
                                .cornerRadius(6)
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                }
            }

            // Position management: SL->BE, SL->EMA, custom SL, custom TP, × TP
            if isHeld && !o.isExitWorking && store.status?.position_manage == true {
                Divider().background(border)
                HStack(spacing: 4) {
                    miniOutlineBtn("SL→BE", tint: green, disabled: busy || !canMoveSl) { store.moveStopBE(o) }
                    miniOutlineBtn("SL→EMA", tint: teal, disabled: busy || !canMoveSl) { store.moveStopEma(o) }
                    TextField("7", text: $store.slEmaLen)
                        .textFieldStyle(.plain)
                        .font(.system(size: 10.5, design: .monospaced))
                        .multilineTextAlignment(.center)
                        .frame(width: 28, height: 22)
                        .background(fieldBg)
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                        .cornerRadius(4)
                    Picker("", selection: $store.slEmaTf) {
                        ForEach(EmaTimeframe.allCases) { tf in
                            Text(tf.rawValue).tag(tf)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .frame(width: 48, height: 22)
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
                }

                HStack(spacing: 4) {
                    Text("SL")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(muted)
                        .frame(width: 18, alignment: .leading)
                    TextField("$ or ±% (e.g. 2.10 / +5%)", text: $store.slInput)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11, design: .monospaced))
                        .padding(.horizontal, 5)
                        .frame(height: 22)
                        .background(fieldBg)
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
                        .cornerRadius(4)
                        .onSubmit { store.moveStopCustom(o) }
                    miniOutlineBtn("Set SL", tint: .white, disabled: busy || !canMoveSl || store.slInput.isEmpty) {
                        store.moveStopCustom(o)
                    }
                }

                HStack(spacing: 4) {
                    Text("TP")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(muted)
                        .frame(width: 18, alignment: .leading)
                    TextField("$ or +% (e.g. 3.10 / +30%)", text: $store.tpInput)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11, design: .monospaced))
                        .padding(.horizontal, 5)
                        .frame(height: 22)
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
        .padding(8)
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

    private func numField(_ label: String, text: Binding<String>, placeholder: String, invalid: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(muted)
                .lineLimit(1)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 11, design: .monospaced))
                .foregroundColor(.white)
                .padding(.horizontal, 5)
                .frame(height: 22)
                .background(fieldBg)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(invalid ? red : border, lineWidth: 1))
                .cornerRadius(5)
        }
        .frame(maxWidth: .infinity)
    }

    private func inlineTinyField(_ label: String, text: Binding<String>, tint: Color) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.system(size: 8.5, weight: .bold))
                .foregroundColor(tint)
            TextField("", text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 10.5, design: .monospaced))
                .multilineTextAlignment(.center)
                .frame(width: 34, height: 20)
                .background(fieldBg)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(border, lineWidth: 1))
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
                .foregroundColor(Color(red: 1.0, green: 0.55, blue: 0.55))
                .padding(.horizontal, 6)
                .frame(height: 28)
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
                .padding(.horizontal, 6)
                .frame(height: 22)
                .background(tint.opacity(0.10))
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
