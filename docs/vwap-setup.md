# 📐 VWAP setup — the operator's edge, detected by TradingView

The single reference for the VWAP/BB setup: what the setup is, what we learned
about it, why TradingView does the detecting, how the Pine script works and how
to tune it, how the signal reaches the dashboard and the phone, and how to grade
and improve it. `docs/detection-layers.md` carries a short summary that points
here; `docs/HANDOVER.md` carries the live status.

| | |
|---|---|
| Shipped | 2026-10-03, commit `d50ebbe` (verified on prod the same day) |
| Detector | `apps/web/src/tv/mvwap-bb-setup.pine` — Pine v6, **script version v58** (history in §12; since v57 it runs POP / BACK (§22) and TAP (§23) from one 3-minute alert, and the four older setups are switched off, §23.5; v58: off the Style tab too, §23.6). **Since v27 (2026-10-28) it carries two setups, the ones the operator kept after trying all four: the PULLBACK setup (§13) and the VWAP + BB cross (§16)**, the cross with its retest (§16.9, v28; the break it replaced is §16.8). Since v28 its VWAP lines come from 30s bars by default (§16.9). v29's three extra VB timeframes ("lanes", §16.10) were removed in v39. Later setups: the EMA cross over VWAP with its filter, its BOUNCE and the band as the line that crosses (§18), (v47) TURN, the bounce off a basis line that fell and turned up (§21), and (v48) POP with its BACK, a pop off the basis as a heads-up and its first pullback's bounce as the entry (§22). The RSI cross with its DIP and the MACD cross after a DIP (§17) and the BASIS cross (§18.6) were removed in v44 (§20); v38's LIFT above a DIP (§17.3) was removed in v39. Each has an on/off switch for the chart and the alerts. v27 removed the reclaim setup (§1–§11, FORMING / READY / GO, v1–v26) and the BB breakout (§14, v17–v26); their sections stay as the record, their code is in git at v26 (`e38c06b`), and their rows stay in `tier_events` |
| Runs as | **since v57 (2026-12-04) one watchlist alert on 3-minute candles** (it carries POP / BACK and TAP; the 30s alert has nothing left to send). Before: two TradingView **watchlist alerts**: 1m and **30s** since 2026-10-05 ~11:40 ET (1m and 2m before). The operator watches 30s charts and missed a 30s-only GO (SDEV 10:59 ET). Premium = 2 watchlist alerts |
| Offline replay | `apps/api/scripts/research/vwap-setup/` — scores a script version on the examples in seconds |
| Delivered by | `POST /api/tv/webhook?key=<TV_WEBHOOK_SECRET>` → 📐 setups sidebar (left rail), toast + sound, Telegram, `tier_events` |
| First live session | Mon 2026-10-05 |
| Grade it | **First live grading 2026-10-18 (§9.1)**, `research/vwap-setup/grade_live.py`; re-grade ~2026-11-01 |
| Status | **Graded live on 10 sessions (§9.1).** PULLBACK: 26% held, about break-even with a stop under the line, the same as the four-month session-line study (§13.5). The month line is no better than the session line, and later touches beat the first. GO: −1.1% a trade, and 💪 predicts the size of the move, not its direction. The B+ cap exemption works as intended |

---

> **§1–§11 and §14 describe setups removed in script v27 (2026-10-28):** the
> reclaim setup (FORMING / READY / GO) and the BB breakout (TOUCH / BREAKOUT /
> TRIGGERED). The operator tried all four and kept PULLBACK (§13) and the VWAP + BB
> cross (§16). Parts of §5 (the lines, the gainer filter), §7 (the webhook, the
> gate, the ⚙ switches) and §10 (the change procedure) still apply to both.

## 1. The setup (the operator's definition)

Described by the operator on 2026-10-03 as the entry they had been trading
"successfully in recent days" (since ~10-01):

1. **The ticker is one of the session's top gainers.** The operator clarified
   it does **not** need to be graded A+ at the moment of entry (in the examples
   it usually wasn't — see §3).
2. **Price is under the month-anchored VWAP** and moving toward it, usually
   less than 10–15% below it.
3. **The Bollinger basis is about to cross up through that VWAP** from about
   5–6% below it.
4. Usually there is a **"rejection confirmation"** first — the first push at the
   VWAP fails, and the pullback holds the rising basis (a higher low). The
   operator says it helps but isn't essential.
5. **MACD 12/26/9** as extra confirmation.
6. **Exit quickly** when the setup goes against them. The edge is not expected
   to work every time.

Chart settings (TradingView, from the operator's screenshots):

| Indicator | Settings |
|---|---|
| VWAP (yellow) | Anchor Period **Month**, Source (H+L+C)/3, bands off, Timeframe Chart, "Wait for timeframe closes" on; chart session **Extended** (pre/post-market included) |
| Bollinger Bands (green) | Length 20, Basis MA **SMA**, Source Close, StdDev 2 — **only the basis line** shown |
| MACD | 12, 26, 9 close |

Timeframes: the screenshots were 2-minute charts; the operator trades from 1m
and 30s charts.

## 2. The evidence so far

Six examples, all session top gainers, read off the operator's 2m screenshots
(times approximate; ET with the operator's UTC+5 in brackets):

| Ticker | Day (ET) | On our screen | Setup | Entry zone | What followed |
|---|---|---|---|---|---|
| AIXI | Fri 10-02 | from 04:56, first A+ 04:59 | basing under mVWAP 07:20–07:50 (16:20–16:50); first push through it 07:52–07:55 rejected; higher low 07:56–08:05 | ~1.48 | 1.89 by 08:13 (+27%); 2.22 after the open |
| NXL | Thu 10-01 | from 08:32, A+ 08:34 | pullback to mVWAP 08:57–09:11 (17:57–18:11), basis rising beneath | ~6.4 | 9.9 on our screen, a ~11 wick on TV around 10:00 |
| VEEA | Thu 10-01 | from 08:03, A+ 08:05 | base 09:00–09:29 (18:00–18:29) at 2.93–3.05 just under mVWAP ~3.06 | ~2.97 | 3.71–3.85 at the open (+25%); a second instance 14:10–15:25 ran to 4.00 |
| NIVF | Wed 09-30 | from 04:56 (before the grade existed) | 08:45–09:28 (17:45–18:28): price ~0.165 vs mVWAP ~0.188, basis ~0.16 | ~0.165 | 0.25 at ~09:40 (+50%) |
| MEDS | Fri 09-18 | from **07:17 — after its VWAP cross** | 06:00–07:09 (15:00–16:09): from ~4.0 up to ~4.6 under mVWAP 4.95 | ~4.5 | 6.83 at ~07:40 (+50%) |
| SOAR | Tue 09-29 | **not on our screen during the session** | several basis crosses that day; the one that ran started ~10:30–13:30 (19:30–22:30) under mVWAP 0.336 | ~0.31 | ~0.42 by 15:30 (+35%) |

**What this evidence cannot tell us.** These are hand-picked winners — the
session's top gainers, chosen after the fact. Bullish patterns tend to show up
on the charts of stocks that went up a lot. What's missing is how often the
same setup appeared on top gainers and failed. Getting that count is the point
of the grading plan (§9).

## 3. What we learned on the first look (2026-10-03)

- **The grade is usually not A+ at the entry.** AIXI on 10-02 went B+/A− while
  basing, briefly A+ on the first push through the VWAP (07:52–07:55), **B+**
  through the higher low (07:56–08:05), and A+ again only once it broke out
  (08:09). The first B+ minutes were the fade cap (≥8% under its 10-minute high)
  and the rest was a genuinely cooling score. VEEA was A/A− through its whole
  base and turned A+ at 09:33 with the opening spike. NXL stayed A+ throughout.
  The dashboard grade therefore looks lukewarm (B+ ▼) exactly when this setup
  wants an entry. The operator's rule is "top gainer today", and the script
  follows it.
- **"Monthly VWAP" is two different lines.** On the 1st trading day of a month
  it *is* the session VWAP (NXL and VEEA on 10-01), and early in a month it is
  a 1–2-day VWAP (AIXI on 10-02 was mostly its own pre-market). Mid- or late
  month, the spike day's volume dominates and the line goes flat: MEDS sat at
  ≈4.95 from its Sep 16–17 run, and SOAR at 0.336 after its 09-28 spike. Both
  can work, but they are different trades, so grading should split them.
- **The setup also chops, even in the operator's own charts.** AIXI around
  13:00 ET 10-02 (the basis reached the VWAP, +3%, then back), VEEA 11:30–14:00
  ET 10-01 (the basis crossed, then two flat hours), SOAR on 09-29 (3–4 crosses
  before the one that ran), and NIVF around 12:00 ET 09-30 (rejected under the
  line). With fast exits that's fine, but it means win rate is the wrong measure.
  What matters is small scratches against +20–60% squeezes.
- **The big moves cluster at clock events.** VEEA, NIVF and AIXI's second leg
  all launched at the 09:30 open, and AIXI's first at ~08:00. A base sitting
  under the VWAP right before the open may simply be riding the open's
  volatility, so time of day needs its own split in grading.
- **We tried the plain version before.** The session-VWAP reclaim layer
  (2026-08-21, retired 08-22) fired 48 reclaims. Of the 41 that "confirmed", 31
  fell back under the VWAP, the median best move was +1.16% above it, and the
  median hold was 10 minutes. It caught chop, not rallies (detection-layers ↑
  section). This setup adds exactly the filters that layer lacked — a top
  gainer, a basis rising under the line, a higher low — so it is a different
  hypothesis, not a disproven one.
- **A+ alone is a coin flip tilted down.** In September (out-of-sample), A+
  rows touched −10% first 29.8% of the time and +10% first 25.0% within 30 min.
  The setup is an attempt to pick out the up-first half: timing on leaders,
  which is the one family our EMA/MACD studies never ruled out (they ruled out
  those indicators as a stock-picking signal).
- **v1 was blind to fast approaches and second-day runners** (found 2026-10-03
  when the operator replayed MEDS on 1m: "missing the opportunity around
  16:00"). On Sep 18 MEDS closed the prior day at 4.60 and traded 4.1–4.5
  pre-market, so its day high was −2% and v1's today-only +20% gate stayed shut
  until 07:11, after the move had started. Its basis also lagged 12–13% under
  the line while price ran from 9.9% to 2.8% under it (07:00–07:07), outside
  FORMING's 10%. NIVF 09-30 (a fast run into the open) and SOAR 09-29 (a
  second-day name) were invisible to v1 for the same two reasons. Turning the
  gate off and widening the bands only reached 4/6 with ~2× the noise, and it
  still missed MEDS: earlier pre-market signals used up the day's setups first.
  That's why v2 changed the logic rather than the settings (§5, §12).
- **After hours, "top gainer" means the move since today's close** (found
  2026-10-03 on AMOD: "why nothing around 02:30?", i.e. 17:30 ET). AMOD fell
  24% on 10-01 (1.565 → 1.19), then ran +70% after hours. Its day high vs the
  prior close was +19.8% on TradingView's bars, just under the 20% gate, so v2
  never armed. The after-hours base under the line (17:00–17:35 ET) was the
  setup, with GO at 17:43 and then 2.10. Finviz and our own screen measure
  after-hours moves against today's close, so v3 does too.
- **Under the basis is no setup** (operator, 2026-10-03). Their rule: price
  must sit *above* the BB basis. v1–v3 let a close sit up to 2% under it
  (`holdTol`), which put a READY triangle under the green line on AMOD
  2026-09-01. The same chart showed a second flaw: a fast READY right after a
  spike *fell back* to the line. That's not an approach from below, though the
  lagging basis made it look like one.
- **A dip under the basis has to end the setup.** The operator's ideal SDEV
  after-hours setup (10-01, ~01:40 UTC+5 = 16:40 ET) went like this: v3 gave
  READY at 15:59 ET, then price dipped 2.2–2.5% under the basis (16:18–16:30)
  and reclaimed it at 16:34. v3's 3% break never triggered, so the stage stayed
  READY and the reclaim, the operator's actual entry, fired nothing. v4 breaks
  at 2% and fires the reclaim as a fresh READY. Breaking on *any* close under
  the basis doubled the noise, and a "N closes in a row under it" rule lost
  SOAR, so 2% it is (replay grid, §12).
- **A basis-cross GO comes too late on fast moves** (operator, NIVF 1m replay:
  "GO is not accurate"). The 20-bar basis lags price, so on NIVF 09-30 it
  crossed the line at 09:38 ET, after a +40% spike, close to the top (0.243 vs
  the 0.255 high). Price itself broke the line at 09:31. Across the replay, GOs
  on the basis cross left a median +6% (1m) of upside in the next 30 min.
  GOs on a decisive price reclaim left +16%, and only 2 of 12 fell back
  under the line within 10 min. v5 fires GO on whichever comes first.
- **Third-session runners are runners too** (operator, AIXI 10-02: "why
  nothing between 13:00–13:20?"). AIXI's +22% day was 09-29, then it went +5%
  and +1%. Its 10-02 pre-market base under the line (1.25) reclaimed at 04:21
  ET and ran to 2.26. With a 2-session look-back the gate was shut until 04:55
  (+20% on the day). With 3 sessions the replay gives READY 04:06 and GO
  04:21, and adds no noise anywhere else in the replay. v7 defaults to 3
  (max 5).
- **Early in a month the line can fall through the basis** (operator, AIXI
  10-01 replay: GO on a crash bar). On the 1st, AIXI's month VWAP rested on a
  few hundred pre-market shares and a ~30K-share opening bar. The 09:38 ET bar
  crashed 1.32 → 1.26 on 26K shares and dragged the line under a flat basis.
  v5 read that as "the basis crossed above the line" and fired GO with price
  under both. Since v6 a cross needs the basis *rising*, and no GO prints on a
  bar that closes below the previous close. The replay can't rebuild TV's
  pre-market line for that day, so `python3 pinesim.py` checks the mechanism
  on a synthetic crash instead.
- **The timeframe changes which setups exist.** On 1m, NXL's 20-bar basis was
  already *above* the line during its 09:00–09:08 pullback (a 20-minute mean
  that still remembered the run to 7.7). On the operator's 2m chart, the
  40-minute basis was −4.4% and crossed at ~09:06, exactly their setup. The
  operator's "5–6%" was learned on 2m, so v2 runs on both 1m and 2m.
- **Free data can't draw this line.** Yahoo's chart API returns real prices
  for pre- and post-market bars but **zero volume** (verified at 1m and 2m on
  AIXI). AIXI's month VWAP at the 10-02 close came out 1.81 from Yahoo
  (regular hours only) vs 1.77 on TradingView, while the BB basis matched to
  the cent (1.63). Our own Finviz snapshots have pre-market volume, but only
  from the moment a ticker reaches our screen, and the `vwap` column is
  anchored at first sight.

## 4. Design decisions

- **TradingView computes the setup; we don't.** The line needs the whole
  month's volume, including pre-market, which neither Yahoo nor our snapshots
  have (§3). Letting TradingView run the rule means the numbers match the
  operator's chart by construction, in real time, on servers TradingView runs,
  and at no extra cost on the Premium plan.
- **Not a headless browser + screenshots + LLM.** The operator floated this
  to watch more charts at once. We rejected it for four reasons:
  - The setup is arithmetic on three numbers (price, VWAP, basis) and a slope,
    and an LLM judging whether a line is 5% or 8% under another is the least
    precise step.
  - Reading the numbers from the chart legend makes the LLM unnecessary anyway.
  - A logged-in automated browser is against TradingView's terms and can clash
    with the operator's own session.
  - Cycling 20–30 charts takes minutes per round, while AIXI's whole entry
    window was ~10 minutes.
- **One watchlist alert over a wide list.** A watchlist alert runs one script
  condition on every symbol in a list. Premium allows 2 active watchlist alerts
  and Ultimate 15
  ([PineConnector, reviewed 2026-09-23](https://www.pineconnector.com/blogs/pico-blog/how-to-use-watchlist-alerts-in-tradingview-for-smarter-trading)).
  Rather than syncing the list with each day's gainers (TradingView has no
  watchlist API), the list is wide — today's screen plus a month of recent
  runners — and the script's own top-gainer gate keeps the quiet names silent.
  All six examples had been on our Momentum screen in the 2–3 weeks before
  their setup day.
- **Two alerts: 1m and 2m.** On the examples (§12), 1m catches fast moves a
  few minutes earlier (MEDS, NIVF) while 2m matches the operator's own 2m eye
  (NXL). Together they caught all six. A stage that fires on both is announced
  once; the second copy is logged only (§7.2).
- **Stages, not one signal.** The operator asked for *earlier* detection.
  FORMING is the heads-up ("open the chart"), READY is the entry zone, and GO
  is the confirmation they described.
- **A fourth opportunity-alert kind (`tv_setup`), not a separate pipeline.**
  It reuses the toasts, sounds, the ⚙ switches, the row badges,
  Telegram and the `tier_events` grading log the other alerts already have.
- **Plan B, not built: an IBKR TWS API bridge** on the operator's Mac.
  IBKR's data includes pre-market volume, so we could compute the line
  ourselves and show live distances on every top gainer. That's more work, and
  it only runs while TWS is open (IBKR allows one session per username, so it
  can't run on the droplet alongside the operator's own TWS).

## 5. The Pine script (`apps/web/src/tv/mvwap-bb-setup.pine`)

The file in the repo is the only copy. The 📐 sidebar's **⋯ → Copy Pine script** item
serves exactly that file (a Vite `?raw` import), so after a deploy the button
always hands out the latest version. The excerpts below explain it; when they
disagree with the file, the file wins.

### 5.1 Inputs — what each one does and how to tune it

Grouped as in the script's settings dialog. The **gainer filter** (formerly
the "Top gainer" group, renamed in v8) is computed per ticker from that
ticker's own bars. It isn't a screener or a ranking: TradingView runs the
script on every symbol of the attached watchlist, and a ticker that fails the
filter stays silent. Set `minDayGain` to −100 to switch the filter off, e.g.
for a short personal watchlist. Our screener only supplies the suggested
watchlist (§7.1).

| Group | Input | Default | Meaning | Higher → / Lower → |
|---|---|---|---|---|
| Gainer filter | `minDayGain` | 20 | "Up at least %": day high vs the prior regular close; −100 = filter off | fewer, stronger names / more names |
| Gainer filter | `runnerDays` | 3 (v2–v6: 2) | "…today, or on any of the last N sessions" (0 = today only, max 5). New in v2 | older runners qualify / today's gainers only |
| Gainer filter | `useAhGain` | on | "After hours, also count the move since today's close". New in v3 | — / off = after-hours names need a +20% day too |
| Setup | `rcLines` | Month + Year | Which lines the reclaim setup runs on: Month + Year, Month, or Year. Each line keeps its own stages. New in v11 | — |
| Setup | `maxPxBelow` | 15 | Price may be at most this % under the line (month or year VWAP) | deeper pullbacks qualify / only near-the-line setups |
| Setup | `formBasis` | 10 | Base FORMING when the basis is within this % under the VWAP | earlier heads-up, noisier / later, fewer |
| Setup | `readyBasis` | 6 | Base READY when the basis is within this % (the operator's "5–6%") | earlier entries / tighter, later |
| Setup | `holdTol` | 0 (v1–v3: 2) | Price may sit this % under the basis and still count as holding it. 0 = must close at/above it (the operator's rule) | allows higher lows under the basis / — |
| Setup | `failPct` | 2 (v1–v3: 3) | The setup breaks on a close this % under the basis (and under the VWAP); the next reclaim is a fresh READY | fewer re-arms, may sit on a stale READY / more re-arms, more pings |
| Setup | `slopeBars` | 3 | The basis must be higher than N bars ago | smoother and later / faster and noisier |
| Fast approach | `useFast` | on | Price-led route for runs at the line while the basis lags. New in v2 | — / off = v1's base-only behavior |
| Fast approach | `fastAbove` | 3 | Price must be at least this % above the basis (the momentum test) | only strong runs / more, incl. drifts |
| Fast approach | `formPx` | 10 | Fast FORMING when price is within this % under the VWAP | earlier heads-up / later |
| Fast approach | `readyPx` | 5 | Fast READY when price is within this % | earlier, more failed tests / later, closer to the line |
| Fast approach | `maxBasis` | 15 | …while the basis is at most this % under the VWAP | catches steeper ramps / only moderate lag |
| Fast approach | `fromBelow` | 10 | The previous N closes must all be under the VWAP; 0 = off. New in v4 | a longer approach required / spike pull-backs can count |
| Alerts | `maxCycles` | 6 (v1: 3, v2–v3: 4) | Max setups per ticker per day (re-arms included), **per line** since v11: up to 6 on the month line and 6 on the year line. GO isn't capped | later setups survive early chop / fewer repeats |
| Alerts | `goMemory` | 60 | GO may fire up to N bars after the last FORMING/READY, even if a break came in between; 0 = only while armed. New in v4 | GO after longer shakeouts / stricter |
| GO | `goOn` | Either | What fires GO: Either (whichever first), Price reclaim, or Basis cross (v1–v4 behavior). New in v5 | — |
| GO | `goAbovePct` | 2 | Price reclaim: the close must be at least this % above the VWAP | fewer pokes, later GO / earlier, more false starts |
| GO | `goWithin` | 5 | …having been at/under the VWAP within the previous N bars | reclaims after longer holds count / only fresh crossings |
| Alerts | `alertWin` | 0400-2000 (v2: 0400-1600) | **New York time** window in which stages can fire — the whole extended session. New in v2 | — / e.g. 0600-1600 drops early pre-market chop and after-hours pings |

**The timeframe changes what the basis means.** The basis is a 20-bar SMA: 20
minutes on a 1m chart, 40 on 2m, 10 on 30s. The operator's "5–6%" came from 2m
screenshots, while the alert runs on 1m, so `readyBasis` / `formBasis` are the
first things to calibrate (bar replay, then grading).

### 5.2 The lines

```pine
mvwap  = ta.vwap(hlc3, timeframe.change("M"))   // resets on the first bar of each month
basis  = ta.sma(close, 20)                       // the BB basis line
crossU = ta.crossover(basis, mvwap)              // computed on EVERY bar — see 5.6
```

This reproduces TradingView's built-in VWAP with anchor Month and source hlc3,
and the BB basis. Volume includes extended hours when the chart or alert
session is Extended.

**v11 adds the year line** (plotted blue). v11–v13 built it like the built-in
VWAP with anchor Year, `ta.vwap(hlc3, timeframe.change("12M"))`; **v14 builds it
from hourly bars** (see below).
The reclaim rules run on each line separately, through `reclaimConds(line)` for
the conditions and `RcLine.advance()` for the stages (a broken month setup
doesn't reset the year one). The same stage on one bar from both lines is one
message with `line both`.

**Caveat — the year line is only as long as the loaded history.** A 1m chart
of a liquid name holds roughly 3–4 weeks of extended-hours bars, and a 2m chart
about twice that. Thin names reach further back, because TradingView only makes
a bar when something trades. So on intraday charts the "year" VWAP — the
script's and TradingView's built-in one alike — usually starts at the first
loaded bar, not at January 1, and the 1m and 2m alerts may see different year
lines. Each message carries `yVWAP`, so the alert engine's value can be checked
against the operator's chart. If it drifts, build the year-to-date part from
60m or daily bars (`request.security`) plus today's part from the chart's bars,
like the month-line fix in §5.7.

**v14: the year line from hourly bars.** The year line now comes from this
year's 60-minute bars, extended hours included, up to the end of yesterday,
fetched with `request.security(ticker.new(prefix, ticker, session.extended),
"60", yearBefore(), lookahead_on)`. Today's part comes from the chart's own
bars:
- `yearBefore()` keeps running sums and returns the totals at the start of the
  current day. They don't depend on the current hour, so `lookahead_on` can't
  leak future data.
- A year of hourly bars is ~4,000. That's within the history a request gets,
  so the line really starts at January 1 (or at listing) on every timeframe.
- The 30s chart, the 1m alert and the 30s alert share one line. (SDEV 10-05:
  30s showed 4.36 and the 2m alert 4.70 before v14.)
- The price is hourly hlc3 for past days, so it's an approximation within a
  fraction of a percent of a minute-built VWAP.
- On liquid names it no longer matches TradingView's built-in "VWAP Year" on an
  intraday chart, because the built-in has the history problem. The script's
  blue line is the reference.

**Every line restarts on the first loaded bar (v12).** This is exactly what
TradingView's built-in VWAP does (`if na(src[1]) … isNewPeriod := true`):
`ta.vwap(hlc3, timeframe.change("12M") or firstBar)`. v11 lacked it. Its year
line was then na until the chart's history reached January, so it showed only
on thin names. On 2026-10-05 SAIQ (1m) had the line and VEEA and PCVX (30s) did
not, and no year-line setup could fire on a liquid name. The same reset keeps
the month line from going blank late in a month on short timeframes.

### 5.3 The top-gainer gate (today, or a recent session — v2)

```pine
newDay = timeframe.change("D")
if newDay
    array.unshift(dayGains, (dayHigh / prevDayClose - 1) * 100)   // the session that just ended (newest first, keep 5)
    prevDayClose := lastRegClose                                   // the last regular-session close of the prior day
    dayHigh      := high
else
    dayHigh := na(dayHigh) ? high : math.max(dayHigh, high)
if session.ismarket
    lastRegClose := close
dayHighGain = (dayHigh / prevDayClose - 1) * 100
if session.ispostmarket
    ahHigh := na(ahHigh) ? high : math.max(ahHigh, high)       // reset with the day
ahGain = session.ispostmarket and not na(ahHigh) ? (ahHigh / lastRegClose - 1) * 100 : na
gainer = (not na(dayHighGain) and dayHighGain >= minDayGain) or recentGain >= minDayGain or
     (useAhGain and not na(ahGain) and ahGain >= minDayGain)   // recentGain = max of the newest runnerDays entries
```

A second- or third-day runner sets up *before* it is up on the day. MEDS on
09-18 was −2% until its move began, but +655% two sessions earlier. The
lookback needs those sessions loaded on the chart; on 1m and 2m they are.
After hours (v3), the high since today's regular close also counts, which is
the same reference as Finviz's AH change. AMOD 10-01 qualified that way.
Because the base gate is a hard 20% line, the data feed matters near the edge:
Yahoo's bars put AMOD at +20.1% and TradingView's at +19.8%.

The prior close is tracked from the last regular-session bar rather than
`request.security("D", close[1])`, because during pre-market the daily series'
"current bar" is ambiguous. This gives the same reference as Finviz's Change.
It needs at least one prior regular session loaded. The gate uses the **day
high** on purpose: the setup is a *pullback*, so the stock may currently be well
off its high.

### 5.4 Distances, conditions and the two shapes

```pine
pxBelow    = (mvwap - close) / mvwap * 100   // > 0 = price under the line
basisBelow = (mvwap - basis) / mvwap * 100   // > 0 = basis under the line
basisUp    = basis > basis[slopeBars]
gapClosing = basisBelow < basisBelow[slopeBars]
holding    = close >= basis * (1 - holdTol / 100)
inZone       = valid and pxBelow > 0 and pxBelow <= maxPxBelow and basisUp and holding
aboveRecent  = math.sum(close >= mvwap ? 1.0 : 0.0, math.max(fromBelow, 1))[1]   // top level, every bar
fromBelowOk  = fromBelow == 0 or aboveRecent == 0
fastApproach = useFast and fromBelowOk and close >= basis * (1 + fastAbove / 100) and basisBelow <= maxBasis
baseForming  = basisBelow > readyBasis and basisBelow <= formBasis
baseReady    = basisBelow > 0 and basisBelow <= readyBasis
forming = inZone and gapClosing and (baseForming or (fastApproach and pxBelow <= formPx))
ready   = inZone and (baseReady or (fastApproach and pxBelow <= readyPx))
go      = valid and crossU
inWindow = not na(time(timeframe.period, alertWin, "America/New_York"))
```

There are two shapes of the same setup:
- **Base:** price consolidates under the line long enough that the 20-bar
  basis converges within 6% (AIXI, VEEA). Stages are reached by the **basis**
  distance, as in v1.
- **Fast** (new in v2): price runs at the line while the basis lags far behind
  (MEDS 09-18, NIVF 09-30). Stages are reached by the **price** distance
  instead. The momentum test is price at least `fastAbove`% over a rising basis,
  which keeps flat drifts out; in flat chop, price ≈ basis. Since v4 the
  previous `fromBelow` (10) closes must also all be under the line. Right after
  a spike the basis lags far below while price falls back to the line, and v3
  mistook that for a fast approach (AMOD 2026-09-01).

Each FORMING/READY message says which shape reached it (`path base|fast`, §5.6).

`holding` has a tolerance because at AIXI's higher low (1.47 at ~08:02) price
sat slightly *under* the 2m basis (~1.49). A strict `close >= basis` would have
fired READY only after the bounce.

### 5.5 The stage machine

```
                 forming                ready              basis crosses above mVWAP
  IDLE (0) ───────────────▶ FORMING (1) ───────▶ READY (2) ──────────────────────▶ GO (3)
     │  └──────────── ready (skips FORMING) ──────────▲                              │
     ▲                                                                                │
     └──── break: close < mVWAP AND close < basis × (1 − failPct%) — from any stage ◀┘
  new ET day → IDLE and cycles = 0; a setup can start from IDLE only while cycles < maxCycles
```

- Each stage fires once per setup, and only forward (`target > stage`).
- **What fires GO (v5):** a decisive **price reclaim** or the **basis cross**,
  whichever comes first. A decisive reclaim is a close at least 2% above the
  line, at/under it within the previous 5 bars, with the basis rising. The
  message says which one fired (`via reclaim|cross`). The basis cross alone
  fired near the top of fast moves (§3).
- **GO sanity (v6):** a basis cross counts only with the basis **rising**, and
  no GO of either kind prints on a bar that closes **below the previous
  close**. This blocks a thin month-start line collapsing under a flat basis
  on one heavy red bar (AIXI 10-01, §3).
- **GO requires an earlier FORMING or READY**, so a vertical spike straight
  through the VWAP is not reported as this setup. Since v4, "earlier" means
  the setup is armed now *or* one fired within `goMemory` (60) bars, even if a
  break came in between. AIXI 2026-10-02 had READY, then a dip under the basis
  (a break), then one bar straight back over both lines; v4 still gives its GO
  at 08:12.
- **The break is now a close 2% under the basis** (and under the VWAP); v1–v3
  used 3%. It ends a setup that lost its basis, so the reclaim fires a fresh
  READY (SDEV's after-hours entry, §3).
- A broken setup re-arms and counts as a new cycle (max 4 per ticker per day).
- **Outside the alert window (default 04:00–20:00 New York, the whole extended
  session) nothing fires and no stage advances.** At the window's start,
  conditions fire fresh, and breaks still re-arm outside it. v2's default was
  04:00–16:00 to keep after-hours pings off the operator's night (UTC+5); the
  operator wants after-hours setups, so v3 opens it. The field is **New York
  time**, not UTC+5.
- On fire, the script sends the alert message and plots a marker (orange
  circle = FORMING, yellow triangle = READY, green "GO" label). Bar replay on
  past days therefore shows exactly where it would have fired.

### 5.6 The alert message — a contract with the server

```
READY AIXI 1.48 | mVWAP 1.57 (-5.7%) | basis 1.49 (-5.1%) | day high +41% | tf 1 | path base
READY AMOD 1.38 | mVWAP 1.42 (-2.5%) | basis 1.35 (-4.6%) | day high +20% | ah +34% | tf 1 | path base
```

`stage ticker close | mVWAP <value> (<price vs VWAP %>) | basis <value> (<basis
vs VWAP %>) | day high <±gain>% [| ah <±gain>%] | tf <timeframe.period> | path <base|fast>`.
- `path` (v2) appears only on FORMING/READY.
- `ah` (v3) appears only after hours.
- `via` (v5) appears only on GO: `reclaim` or `cross`.
- `vol <N>x` and `run <±N>%` (v9) appear on every signal: the signal bar's
  volume ÷ the average of the previous 20 bars, and the close vs 10 bars
  earlier. They feed the GO strength score (§7.5).
- v3 writes a negative day high as `-2%`; v1/v2 wrote `+-2%`, which the parser
  also reads.
- Older messages still parse; missing parts become null. It is built with
`str.tostring(x, format.mintick)`, which keeps sub-dollar precision (0.1259).
It is sent with `alert(msg, alert.freq_once_per_bar_close)`, so it arrives at
the bar close: up to 60 s after the condition on a 1m chart.

**v11** (the year line):
- every reclaim message adds `yVWAP <value> (<price vs it %>)` and
  `line month|year|both` (v14 writes `month+year` for both; see below);
- `basis (%)` is measured against the setup's own line (the month line on
  `month` and `both`);
- the mVWAP percentage gets a `+` when price is above the line.

```
READY SAIQ 6.5 | mVWAP 4.1 (+58.5%) | yVWAP 7.0 (-7.1%) | basis 6.3 (-10.0%) | line year | day high +336% | tf 1 | path base
```

The server stores `yvwap`, `ypx_pct` and `line`; older messages without
`line` are the month line. Telegram mute for the year-line experiment alone:
`ALERTS_DISABLED=tv_year`.

The PULLBACK setup (v10) has its own message, PULLBACK / BROKEN / HELD with
`sVWAP`, `line`, `touch` and `peak` (§13.4). **v14:**
- lines that fire the same stage on one bar are named together in script
  order: `session+month`, `session+year`, `month+year`, `session+month+year`;
- the parser still reads the legacy `both` (session + month for PULLBACK,
  month + year for reclaim);
- PULLBACK messages also carry `yVWAP`;
- Telegram `tv_year` mutes any message about the year line alone.

**The server parses this text** (`parseTvMessage` in
`apps/api/src/services/tv-setups.ts`). If you change the message, change the
parser too and run `npx tsx scripts/verify-tv-setups.ts` from `apps/api`. The
script's last section reads the `.pine` file and fails if the message parts the
parser relies on are gone. The parser also accepts:
- the `alertcondition()` fallbacks, `READY {{ticker}} {{close}} | tf {{interval}}`
  and `GO …`, for when watchlist alerts don't offer "Any alert() function call";
- a JSON body with the same field names as `TvSetupSignal`;
- exchange-prefixed tickers (`NASDAQ:AIXI`), lowercase stages, and the Unicode
  minus sign.

### 5.7 Pine v6 gotchas (learned writing v1)

- **`and` / `or` are lazy in v6.** A `ta.*` call inside a condition may be
  skipped on some bars, which corrupts its internal history. So `ta.crossover`
  is computed at the top level on every bar (`crossU`) and only *combined*
  inside conditions.
- **`var` state rolls back on every real-time tick** until the bar closes, so
  the stage machine effectively commits once per closed bar. Combined with
  once-per-bar-close alerts, nothing fires on an intrabar wiggle.
- **History limits are a known risk.** A 1m chart with extended hours has ~960
  bars a day and 30s has ~1,920. Late in a month the chart, and possibly the
  alert engine, may not hold bars back to the 1st. The month VWAP then starts at
  the first loaded bar, as the built-in one does since v12 (§5.2; before v12
  the script's line was na there), so it may drift from the operator's line if
  the alert engine loads less history than their chart. **Check:** the
  script's yellow line must sit exactly on the built-in "VWAP Month". **Fix if
  it drifts:** compute the month-to-date part from a 60m
  `request.security` and only today's part on the chart timeframe.
- `syminfo.ticker` is the bare ticker (no exchange); the server strips any
  `EXCH:` prefix anyway.
- **Alerts snapshot the script.** TradingView alerts keep running the script
  as it was when the alert was created. After saving a new version, delete and
  recreate the watchlist alert (§10).
- **Wrapping long expressions:** continuation lines must be indented by a
  number of spaces that is not a multiple of 4 (see `recentGain`).
- **`math.sum` must stay at the top level** (`aboveRecent`). Inside a lazily
  evaluated `and`/`or` it would skip bars and miscount.

### 5.8 Offline replay — score a change before shipping it

`apps/api/scripts/research/vwap-setup/` holds `pinesim.py`, a Python mirror of
the script (`V1` / `V2` presets), and `replay.py`, which scores a version on
the six examples on 1m and 2m. A FORMING/READY in the operator's real entry
window counts as caught, and every other FORMING/READY as noise. It was
validated against the operator's MEDS 1m chart (v1 markers on 09-17
reproduced). The month VWAP is read off TradingView per example, because
Yahoo can't build it. Yahoo's 1m bars only reach back ~30 days, so add fresh
examples (failures too) while they are available. See the folder's README.

### 5.9 Other timeframes (30s, 5m, …)

The script runs on any timeframe, and the webhook and the 📐 sidebar label any
interval ("30s", "5m"). Nothing is tied to 1m/2m, but the setup changes with
the bar size, because these are counted in **bars**, not minutes:
- the BB basis (20 bars: 10 min on 30s, 20 on 1m, 40 on 2m, 100 on 5m);
- `slopeBars` 3, `fromBelow` 10, `goWithin` 5 and `goMemory` 60.

The % thresholds were calibrated on 1m/2m charts.

Replay on 5m bars (2026-10-03, v8 defaults; 10 targets):

| | caught | other signals | GO median upside left | GO back under |
|---|---|---|---|---|
| 1m | 9/10 | 24 | +15.7% | 2 of 13 |
| 2m | 9/10 | 16 | +18.7% | 2 of 12 |
| 5m | 7/10 | 7 | +16.3% | 1 of 8 |

On 5m it's much quieter, but it misses the fast ones (NIVF into the open,
NXL, SDEV's morning setup): a 5-minute bar is too coarse for them. Shrinking
the bar counts to match 1m's minutes didn't help (7/10, noisier).

30s can't be replayed (Yahoo has no 30-second bars). Expect a basis that hugs
price, so more crosses and re-arms, i.e. noisier. The month VWAP may also
come out shorter late in the month, because a 30s chart holds fewer days, so
check the yellow line against the built-in "VWAP Month" (§5.7). Whether
watchlist alerts offer second-based intervals on a given plan is
TradingView's call; check the alert's interval list.

Premium has two watchlist-alert slots; **1m + 2m together caught 10/10** in
the replay. For a calmer feed, 2m + 5m is an option. 30s and 5m work fine
for *viewing* the markers on a chart.

## 6. TradingView setup (operator steps)

Everything is on the dashboard's **📐 VWAP setups** tab (the **How to** button
repeats these steps).

1. **Copy Pine script** → TradingView Pine Editor → paste → Save → Add to chart.
   Check that its yellow line sits on the built-in "VWAP Month".
2. **Download .txt** → watchlist menu → Import list (or paste **Copy list**).
   Refresh it each morning; it changes as new runners appear.
3. **Set the indicator's inputs on the chart first**: an alert copies them when
   it's created. VB: candle timeframe (the operator's: 5m), BB timeframe (45S), and
   "VB: alerts from the alert on this chart timeframe" left at **30S**. The chart's
   own timeframe doesn't matter to the alerts; a chart on the VB candle timeframe
   (5m) is the one that draws the VB band and markers.
4. **Create two alerts** → Symbols: that watchlist → Condition: *mVWAP-BB* →
   "Any alert() function call" → session Extended → once per bar close. Make
   one with interval **30 seconds** and one with **1 minute** (1m + 2m until
   2026-10-05); that uses both of Premium's watchlist-alert slots. The 30s alert
   carries PULLBACK and every VB message (CROSS / LEVEL / BREAK, because VB sends
   only on the `vbTf` interval); the 1m alert adds PULLBACKs on 1m closes, and a
   copy of the same event from both is announced once (§7.2).
5. **Notifications** → tick Webhook URL → `https://pnldash.uz/api/tv/webhook?key=<TV_WEBHOOK_SECRET>`.
   The key is in the prod `.env`; the full URL was given to the operator on
   2026-10-03. TradingView may ask for two-factor authentication on the account
   before it allows webhooks. App push and pop-up are optional, since Telegram
   and the dashboard already notify.

**After every script update, delete and recreate both alerts.**

**Setup switches.** Each setup has an on/off switch in the script's Inputs:
"Pullback setup on" and "VWAP + BB cross setup on" (v21–v26 also had "Reclaim
setup on" and "Breakout setup on"; v27 removed those setups). Off means no
markers and no alerts from that setup, and a VWAP line no setup uses isn't
drawn. A chart can show only the setups you want there. An alert copies the
switches (and every other input) when it's created, so set them on the chart
before creating an alert, and leave both on for the two watchlist alerts unless
you mean to silence a setup. New inputs go last in the list (v27 reordered them
once: Reset settings after its paste).

## 7. Our side — how a signal travels

```
TradingView servers                                   pnldash droplet
┌──────────────────────────────┐   HTTPS POST       ┌──────────────────────────────────────────┐
│ watchlist "runners" (≤1000)  │   text/plain        │ nginx  /api/ → api:3001                  │
│ × mVWAP-BB script, 1m, ETH   │ ─────────────────▶  │ routes/tv.ts       key check, dry=1      │
│ alert(): FORMING/READY/GO    │   ?key=SECRET       │ services/tv-setups.ts  parse → gate      │
└──────────────────────────────┘   (answer < 3 s)    │ poller.deliverTvSetup                    │
                                                     │  ├─ tier_events (alert / tv_setup)       │
                                                     │  ├─ payload.alerts (engine recent list)  │
                                                     │  ├─ SSE 'alert' → browser, at once       │
                                                     │  └─ Telegram (unless muted)              │
                                                     └──────────────────────────────────────────┘
```

### 7.1 Endpoints

- **`POST /api/tv/webhook?key=…[&dry=1]`** (no JWT — TradingView can't send
  headers, so the shared secret rides in the URL).
  - Unset `TV_WEBHOOK_SECRET` → 503; wrong key → 401 (constant-time compare).
  - Unparseable message → 400, and the raw text (first 200 chars) is logged.
  - `dry=1` parses and echoes the signal without storing or sending anything.
  - The reply goes out immediately; delivery is fire-and-forget behind it
    (TradingView cancels requests that take over ~3 s).
  - The body is text/plain for the script's `alert()` text, or JSON, which the
    global parser has already turned into an object.
- **`GET /api/tv/feed`** and **`POST /api/tv/feed-token`** (2026-11-28): the read-only
  stream of every delivered setup for the operator's local TWS bridge, and its token. §22.11.
- **`GET /api/tv/watchlist[?days=90&min_chg=30&recent_days=5&recent_min_chg=20]`** (JWT): today's Momentum
  names first, then every name that hit ≥ `min_chg`% on our screen in the last `days` days (repeat runners),
  and every name ≥ `recent_min_chg`% in the last `recent_days` calendar days (≈ 3 sessions, the script's own
  gainer rule, so second-day names make an overnight download), newest first, max 1,000. Since 2026-10-12
  (operator: "too many tickers repeat their big moves once a several days"): of the +30% days since
  mid-August, a list built the night before held 64% at 30 days and 82% with 90 days + the 3-session rule
  (~850–960 symbols with today's names). History comes from `screener_ticker_days` (one row per ticker per
  ET day, max change; filled by its migration, topped up by the endpoint once a day), today from
  `screener_results`: ~0.5 s instead of scanning 30+ days of rows. Nasdaq names get the `NASDAQ:` prefix
  (SEC exchange map — the SPRO index-collision fix). Cached 10 min.

### 7.2 Duplicate, flood and noise gate (`TV_SETUP` in `tv-setups.ts`)

| Rule | Knob | Effect |
|---|---|---|
| Same ticker + stage + timeframe + line within 2 min | `dup_sec` 120 | `drop` — a re-delivery, not stored |
| Same event (ticker + stage + line) from another timeframe within 5 min | `notify_merge_sec` 300 | `log` — stored for grading, not announced |
| A stage switched off in the ⚙ menu's **📐 Stages that alert** (since 2026-10-06; default off: FORMING, BROKEN, HELD — the 10-05 noise cut) | app_settings `tv_alert_stages` (default `TV_SETUP.quiet_stages`) | `quiet` — stored, graded and shown in the 📐 sidebar; no toast, sound, notification or Telegram |
| A READY on a line that already had a READY announced today (ET day; since 2026-10-05) | `ready_once_per_day` | `quiet`. Before the first webhook after a deploy, the gate reloads today's announced READYs from `tier_events` |
| The ticker had this stage announced in the last 5 min (a month READY, then a year READY a minute later). **PULLBACK counts per line** (since 2026-10-05, `a5a5520`): only a line announced in the last 5 min blocks it, in any combination | `notify_merge_sec` 300 | `log`. Only announcements count, so a quiet event never blocks the next one |
| A PULLBACK past the day's cap: `fails` ≥ 2 on every line it names (script v16+; older scripts capped themselves) | `pb_cap` 2, `pb_cap_exempt` 'B+' | `quiet`, unless the ticker is on our Momentum list at grade B+ or better (a trial since 2026-10-10, after WFF) — then it announces, and Telegram says it's past the cap. Rows carry `fails`, `capped`, `cap_exempt` |
| A GO on a ticker that isn't on our Momentum list (since 2026-10-18, `9751510`, after the first live grading §9.1: off-list GOs won 12% and barely moved) | `go_momentum_only` true | `quiet`. The sidebar shows it with a dimmed pill. FORMING/READY/PULLBACK off the list are unaffected |
| A CROSS (script v21, §16): only a re-delivery inside 20 s drops (per line: v22's session, month and year crosses are separate events); there's no other timeframe's copy to merge and no 5-min spacing, since the next candle's cross is a new event. Past the day's cap (`cross N` > 3 on the line) | `vb_dup_sec` 20, `vb_cap` 3, `vb_momentum_only` true, `vb_fresh_gain` 30 (the same for a v25 BREAK, its cap on `break N`; a LEVEL is always stored quietly) | `quiet` past the cap (no B+ exemption), when CROSS is switched off in ⚙, or (since 10-20) on a ticker that isn't on our Momentum list — unless (10-21) the message's day high is ≥ +30%, a runner the screen hasn't caught yet; quiet ones show dimmed in the sidebar |
| More than 120 webhooks a minute | `max_per_min` 120 | `flood` → 429, so a leaked key or runaway alert can't spam the phone |

**The noise cut (operator, 2026-10-05):** "we need to cut noise a little bit
… I hide broken, held, forming setups, and READY also can be limited" — the
chart markers they had switched off. TradingView still sends every stage, so
the cut is ours. Replayed on 10-05 it takes 372 announcements to 154 (READY
145 → 63) and buzzing pushes from 106 to 55; 46 of the 49 GOs had their READY
announced earlier that day. GO and PULLBACK announce every time.

**The ⚙ stage switches (operator, 2026-10-06):** "add a notification settings
for vwap based setups, so I can disable some types when I want … disable READY
alerts, and keep only PULLBACK and GO". The header ⚙ menu lists all six
stages under **📐 Stages that alert**. They're server-side and global (one
row in `app_settings`, key `tv_alert_stages`, via `GET/PUT /api/tv/settings`),
so one click mutes the phone and the dashboard. A switched-off stage is quiet,
not dropped: it's stored and graded, and since `e5ab278` it's also hidden from
the sidebar list (operator: "maybe we should also hide them from the
sidebar?"). BROKEN/HELD still close a pullback while hidden, and a ticker's
day trail still lists every stage. Turning BROKEN/HELD back on sends them as silent messages, as
before. The device-local 📐 checkbox above them still controls sound and
notification on that browser only.

**PULLBACK per line (operator, 2026-10-05, after MI).** The 5-min limit used
to allow one PULLBACK per ticker on any line. MI's 15:21 ET session-line
pullback (5.61 over a 5.36 line, +10% two minutes later) was only logged,
because a year-line PULLBACK (5.68, ~6% higher) had pinged at 15:17. Now a
line that wasn't announced in the last 5 min pings. A line already
announced in another combination is the same level and stays logged (APUS
08:04: `session+month` on 1m, then `session` on 2m, then `month` at 08:08).
Replayed on 10-05: 169 → 174 announcements, all five extra on Momentum names.

### 7.3 What gets stored — `tier_events` row (tier `alert`, event `tv_setup`)

`meta`: `id`, `at`, `stage` (forming/ready/go; pullback/broken/held since
v10), `price`, `mvwap`, `px_pct`,
`basis`, `basis_pct`, `day_gain`, `ah_gain` (v3, after hours), `tf`, `path`
(v2: `base` / `fast`), `go_via` (v5: `reclaim` / `cross`) — all as
TradingView reported them —
plus our context at that moment: `chg`, `grade`, `float_m`, `rv1` (when the
ticker is on our Momentum screen), `on_screen`, `notified` (false = not
announced) and `quiet` (since 2026-10-05: true = a quiet stage or a READY
repeat, the first copy of its event). `notified` false with `quiet` false is
a copy from another timeframe, or a second announcement for the ticker and
stage within 5 min. `GET /api/screener/alerts` returns these rows
with a `setup` object; the boot seeding of the other alert kinds ignores them.

### 7.4 What the operator sees

**Priority (2026-10-04, operator's call): a setup on a ticker that is on our
Momentum list is the one to act on.** "On the list" means in the Momentum
rows of the latest cycle; at signal time that is stored as `on_screen`.
- **Telegram:** priority setups get a ⭐ header and a "⭐ on Momentum · grade …
  · now … · float …" line, and push normally (they buzz). Off-list setups say
  "not on our Momentum list" and arrive as **silent** messages (knob:
  `TV_SETUP.offscreen_silent` in `tv-setups.ts`).
- **Dashboard sound and toast:** priority setups get the stage sounds and a
  gold-edged 20 s toast. Off-list ones get a soft single tone and an 8 s toast.
- **Quiet (since 2026-10-05, §7.2):** FORMING, BROKEN, HELD and repeat READYs
  reach neither Telegram nor the toast, sound and notification. They're
  stored and graded. Since 10-06 any stage can be switched on or off in the
  ⚙ menu (§7.2), and a switched-off stage is hidden from the sidebar list.
- **📐 sidebar:** ⭐ marks tickers on Momentum *right now*; off-list rows are
  dimmed. A dimmed stage pill means "not announced" (quiet, or a copy).
  Each section is sorted newest first (the operator asked on 10-05 to
  order by alert time, so ⭐ names no longer jump the list).

- **📐 setups sidebar** (the left rail, beside Momentum, since 2026-10-05;
  it replaced the 📐 tab). There's one row per ticker with its *current* state:
  - the stage pill with its line (S session / M month / Y year) and touch #;
  - 💪 strength on a GO, and how long ago it fired;
  - on the second line, the **current change %** (bold, green/red) and the
    **grade badge** (as in the Momentum table), then the distance to the line
    for a setup still in play, or "since" (live price vs the signal) once
    it's resolved. Names off the Momentum screen have no grade ("—"). Their
    change % and price come from the server's batched Finviz quote for
    today's 📐 tickers off the screen, every 3rd cycle (~1 min), `payload.tv_quotes`,
    after-hours values after 16:00 ET.

  It has two sections, both newest first. **Live** holds FORMING/READY under
  30 min old, a GO under 15 min, and a PULLBACK with no BROKEN/HELD yet (under
  60 min). Everything else is **Earlier today**, dimmed and collapsible. Each
  row starts with the Finviz and TradingView buttons, then the ticker. The 1m
  and 2m copies of a stage merge into one event, tagged "1m+2m". A click selects
  the ticker and opens its day trail. The ⋯ menu has Copy list, Download .txt,
  Copy Pine script and How to. Under the title, the checkbox **Show only
  Momentum tickers** (2026-11-03, the operator's ask) hides the rows without a
  ⭐ (not on Momentum right now) from both sections; the header counts follow
  it, and the browser remembers it (`tvSidebar.momoOnly`). While it's ticked,
  a 📐 setup on a name off Momentum also gets no toast, sound or browser
  notification on the dashboard (same day, the operator's ask;
  `hooks/useTvMomoOnly.ts`). Telegram and the server's announced / quiet
  decision are unchanged.
  `components/screener/TvSetupsSidebar.tsx`.
- **"Not in your TV list" nudge** (2026-10-05). The alerts only see the symbols
  on the TradingView watchlist, and that list is pasted in by hand. MI ran +634%
  on 10-05 with no alerts all day: it hadn't been a runner when the list was
  copied on Sunday. The sidebar now remembers what the last Copy list or
  Download held (this browser's localStorage, `tvList.lastCopied`). It flags
  today's screen names that weren't in it, with a **Copy** button for just
  those. Watchlist alerts pick up symbols added to the list by themselves, so
  nothing needs recreating
  ([TradingView](https://www.tradingview.com/support/solutions/43000739708-watchlist-alerts-your-trading-edge/)).
- **Toast + sound + browser notification** the moment the webhook lands:
  - GO: the bright pair (same as 🅰️ A+)
  - READY (the first per ticker and line each day) and PULLBACK: a rising triple
  - FORMING, BROKEN, HELD and repeat READYs: nothing since 2026-10-05 (before
    that, FORMING played a soft single tone)

  When alerts arrive together, the loudest one plays. The ⚙ menu has a
  **📐 VWAP setup** switch; the master Alerts ON/OFF applies too.
- **Alerts tab** — removed 2026-10-06 (the operator reads alerts from the
  toasts; the 📐 sidebar keeps the setup trail).
- **Momentum row** — a 📐 badge and a cyan left edge for 15 min, pulsing for
  the first 90 s.
- **Telegram** — a header line (📐, the stage, the ticker and price), a hint
  line, the levels, the context, and TradingView + Finviz links. Mute it with
  `ALERTS_DISABLED`: `tv_setup` mutes all stages, or use `tv_forming` /
  `tv_ready` / `tv_go`. The bot's `/alerts off` command (a pause until
  `/alerts on` or the next API restart) applies too.

### 7.5 GO strength (v9, 2026-10-05)

The operator asked how to avoid entering weak GOs (moves under 10%). Every GO
is scored on four checks (`goStrength` in `tv-setups.ts`, knobs in `TV_SETUP`):

| Check | Passes when | Why |
|---|---|---|
| morning | received 04:00–10:30 ET (pre-market + first hour) | replay: 8/8 unique GOs here ran 10%+ in the next hour; afternoon/after hours 3/7 |
| run-up | price up ≥5% over the 10 bars before the GO (`run`) | replay: 16/18 strong GO alerts vs 4/7 weak |
| volume | GO-bar volume ≥2× the previous-20-bar average (`vol`) | the classic breakout confirmation; NIVF 09-30 (big spike, +30%) vs 10-01 (tiny, ~9%). **Unvalidated:** the replay has no pre-market volume |
| on Momentum | the ticker is on our Momentum list (⭐) | the operator's priority (§7.4) |

It shows as **💪3/4** next to GO in the 📐 sidebar, with the
checks spelled out under "Latest signal". Telegram adds a "💪 GO strength
3/4 · morning ✓ · run-up +8.1% ✓ · volume 3.2× ✓ · on Momentum ✗" line, and
the browser notification adds "strength 3/4". A v8 message has no
volume/run-up, so those checks are skipped (`max` 2).

**It is a tag, not a filter.** Nothing is suppressed. The score, `vol_x`,
`run_pct` and the per-check flags are stored on every signal, so after ~2
weeks of live signals the grading (§9) can tell which checks actually predict
a 10%+ run before any of them becomes a filter. MACD isn't a check: every
GO in the replay already had MACD above zero, so it separates nothing.
Practical rule meanwhile: exit a GO that closes back under the line or makes
no new high within ~3–5 bars. Weak GOs stall at once.

### 7.6 Files

| File | Role |
|---|---|
| `apps/web/src/tv/mvwap-bb-setup.pine` | the detector (the only copy, served by the Copy button) |
| `apps/api/src/routes/tv.ts` | webhook + watchlist endpoints |
| `apps/api/src/services/tv-setups.ts` | `parseTvMessage`, `TvSetupGate` + `TV_SETUP` knobs, `formatTvSetupAlert` |
| `apps/api/src/services/poller.ts` → `deliverTvSetup` | storage, `payload.alerts`, SSE, Telegram |
| `apps/api/src/services/opportunity-alerts.ts` | the `tv_setup` kind, `TvSetupInfo`, `pushExternal` |
| `apps/api/src/routes/screener.ts` → `GET /alerts` | returns `setup` for tv_setup rows |
| `apps/api/src/services/telegram.ts` | mute slugs `tv_setup` / `tv_forming` / `tv_ready` / `tv_go` / `tv_pullback` / `tv_broken` / `tv_held` / `tv_year` |
| `apps/api/scripts/verify-tv-setups.ts` | regression: 118 checks incl. the Pine ↔ parser contract (both setups, both reclaim lines) |
| `apps/api/scripts/research/vwap-pullback/` | the PULLBACK study on our own data (§13.5) |
| `apps/web/src/components/screener/TvSetupsSidebar.tsx` | the 📐 setups sidebar in the left rail (replaced the 📐 tab, `TvSetupsPanel.tsx`, on 2026-10-05) |
| `apps/web/src/components/common/TvStageTag.tsx` | stage pill, level text, timeframe labels |
| `apps/web/src/hooks/useScreenerStream.ts` | merges SSE `alert` events into the payload |
| `apps/web/src/hooks/useScreenerAlerts.ts` | stage sounds + notification text |
| `AlertToasts.tsx`, `ScreenerPanel.tsx`, `AlertKindsMenu.tsx`, `useAlertKinds.ts`, `useTvAlertStages.ts`, `index.css` | toast colour, row badge/tone, ⚙ switch + 📐 stage switches |

## 8. Testing and operations

```bash
# Regression (parser, gate, Telegram format, Pine ↔ parser contract)
cd apps/api && npx tsx scripts/verify-tv-setups.ts

# Parse-only check against prod — nothing stored or sent
curl -s -X POST "https://pnldash.uz/api/tv/webhook?key=$TV_WEBHOOK_SECRET&dry=1" \
  -H 'Content-Type: text/plain' \
  --data 'READY AIXI 1.48 | mVWAP 1.57 (-5.7%) | basis 1.49 (-5.1%) | day high +41% | tf 1'

# Did signals arrive today? (logs reset on every deploy — tier_events is the durable record)
ssh root@165.245.210.95 'cd /root/projects/pnldash && docker compose -f docker-compose.prod.yml logs --since 12h api | grep tv-setup'
```

- **A full end-to-end test** (non-dry) stores a row and sends Telegram. Use
  ticker `TEST`, then delete it so it doesn't pollute grading:
  `DELETE FROM tier_events WHERE tier='alert' AND event='tv_setup' AND ticker='TEST';`
- **Rotating the secret:**
  1. `openssl rand -hex 20`.
  2. On the droplet, back up `.env`, replace the `TV_WEBHOOK_SECRET` line, and
     run `docker compose -f docker-compose.prod.yml up -d api`. A changed
     `env_file` needs the container recreated; `restart` keeps the old value.
  3. Update the webhook URL in the TradingView alert.
- **The secret also lands in nginx access logs** (it's in the query string).
  That's acceptable on our own droplet; never paste it into docs or commits.

## 9. Grading plan (~2026-10-17)

```sql
SELECT at AT TIME ZONE 'America/New_York' AS et, ticker, meta->>'stage' AS stage,
       (meta->>'price')::numeric AS price, (meta->>'px_pct')::numeric AS px_pct,
       (meta->>'basis_pct')::numeric AS basis_pct, (meta->>'day_gain')::numeric AS day_gain,
       meta->>'tf' AS tf, (meta->>'notified')::boolean AS notified,
       (meta->>'on_screen')::boolean AS on_screen, meta->>'grade' AS grade
FROM tier_events
WHERE tier = 'alert' AND event = 'tv_setup'
ORDER BY at;
```

**Forward path.** Take prices after each signal from `screener_results` for
on-screen names, or from Yahoo 1m bars, whose prices are fine (only the volume
is missing).

**Per stage, measure:**
- the race: +10% first vs a close under the basis (or −5%) first;
- the best move within 30 and 60 min;
- time to GO, and how often FORMING becomes READY and READY becomes GO.

**Split by:**
- the line (v11): month vs year vs both — the year line is a live trial;
- GO strength: score and each check (morning, run-up, volume, on Momentum) —
  which ones actually predict a 10%+ run? (v9, §7.5);
- `path`: base vs fast (v2) — did the fast route add winners or chop?
- timeframe: 1m vs 2m;
- early month (days 1–3, where the line is ≈ the session VWAP) vs mid/late month;
- time of day (pre-market, the open, 10:00–11:00, midday);
- the first setup of the day vs re-arms;
- on screen vs off;
- grade at the signal.

**Baselines:** all A+ moments (25.0% up-first / 29.8% down-first in September)
and the 2026-08 session-VWAP reclaim result.

**Decisions it feeds:**
- keep or retune `readyBasis` / `formBasis`;
- whether FORMING (quiet since 10-05) should be announced again;
- whether a time-of-day gate helps;
- whether to try another anchor (§11).

Also ask the operator to import a fresh IBKR `.tlg`. The journal stops at
2026-06-18, and their real P&L on these trades is the other half of the answer.

### 9.1 First live grading — 2026-10-18 (10 sessions, 10-05 → 10-16)

`research/vwap-setup/grade_live.py` (export with `export-live.sql`, ~5 min with
the Yahoo download). 9,721 rows → 6,503 events after merging the 30s/1m/2m
copies, the History tab's rule. The price path is Yahoo 1m bars, with
pre- and post-market prices; 81% of signals sit inside a Yahoo bar's range,
and 78 that are more than 3% off are left out of the price columns.

Measures:
- **held / broke**: TradingView's own outcome messages.
- **tv**: a trade priced on those messages alone. HELD at its price, BROKEN at
  its close: the operator's close-under-the-line exit.
- **win**: +10% before −5%, within 60 min.
- **stop**: a stop 0.5% under the line, a +10% target, out at 60 min. This is
  the rule `research/vwap-pullback` used, so the numbers compare with §13.5.
- **Baseline:** any minute of the same ticker-days, win 13% / loss 29%.

**PULLBACK: a good heads-up, not a mechanical edge. Same as the four-month
session-line study (§13.5).**

| announced PULLBACKs | n | tickers | held | broke | tv | stop |
|---|---:|---:|---:|---:|---:|---:|
| all | 905 | 261 | 26% | 64% | −0.77% | −0.29% |
| session line | 490 | 183 | 28% | 66% | −0.62% | −0.20% |
| month line | 413 | 211 | 26% | 61% | −0.88% | −0.29% |
| year line | 74 | 34 | 22% | 68% | −1.74% | −1.15% |
| touch 1 | 562 | 249 | 24% | 64% | −1.17% | −0.57% |
| touch 2 | 198 | 97 | 27% | 63% | −0.57% | −0.19% |
| touch 3+ | 145 | 51 | 36% | 62% | +0.39% | +0.62% |
| 04:00–07:00 ET | 128 | 55 | 34% | 66% | −0.18% | −0.06% |
| 07:00–12:00 ET | 394 | 178 | 24% | 70% | −1.53% | −0.69% |
| 12:00–16:00 ET | 197 | 94 | 27% | 55% | +0.14% | +0.20% |
| on Momentum, grade A+/A | 160 | 96 | 23% | 75% | −2.16% | −1.45% |
| on Momentum, grade B+ | 343 | 131 | 31% | 67% | −0.28% | +0.02% |
| off Momentum | 306 | 146 | 23% | 55% | −0.62% | +0.09% |

- **The month line is not better than the session line** on these 10 days.
  The operator's impression was that it works more often. The year line is the
  weakest line, on a small sample.
- **Later touches beat the first one, again.** A third touch only exists when
  the line held before, because the cap counts failures. A line that has
  already held is the stronger line. "The first bounce is best" didn't hold
  here either.
- **The operator's main window, 07:00–12:00 ET (16:00–21:00 Tashkent), is the
  weakest stretch for pullbacks.** It has the biggest moves, but they go both
  ways.
- **A name still graded A+/A when it pulls back breaks 75% of the time.** The
  stored grade is fade-capped, so B+ includes A-tier names that faded ≥8% off
  their 10-min high, the faster drops. It fits "A+ is two-way".
- **A stop just under the line beats waiting for BROKEN by ~0.5 points a
  trade** (−0.29% vs −0.77%). A broken pullback's close averages −5.2% from
  the entry. Same finding as §13.5.
- Every day lands between −1.8% and +0.5% (tv). No single day carries the
  result.

**The B+ cap exemption (since 10-10): keep it as it is.**

| v16 PULLBACKs | n | tickers | held | tv | stop |
|---|---:|---:|---:|---:|---:|
| fails 0 | 354 | 156 | 23% | −1.31% | −0.99% |
| fails 1 | 107 | 55 | 21% | −1.87% | −1.00% |
| past the cap, exempt (pinged) | 63 | 22 | 35% | +0.58% | +0.63% |
| past the cap, quiet | 16 | 7 | 6% | −3.67% | −4.23% |

The exemption sorts the two groups as intended. Fourteen of the 16 quiet ones
were off Momentum, mostly after hours. The sample is concentrated: MNDR 9 and
AEHL 9, and without MNDR the exempt group is +1.04%. Don't widen it to B:
B-or-lower pullbacks did −1.9%. Re-grade around 11-01 with more tickers.

**GO (reclaim) is the weaker of the two announced stages.**

| announced GOs | n | tickers | win | loss | ≥+10% in 60 min | stop |
|---|---:|---:|---:|---:|---:|---:|
| all | 868 | 242 | 19% | 59% | 32% | −1.07% |
| month line | 706 | 233 | 19% | 60% | 32% | −1.03% |
| year line | 152 | 41 | 18% | 55% | 29% | −1.17% |
| 💪0 | 95 | 60 | 8% | 26% | 8% | −0.92% |
| 💪2 | 245 | 138 | 20% | 68% | 34% | −0.92% |
| 💪4 | 111 | 67 | 23% | 74% | 48% | −1.75% |
| on Momentum | 528 | 170 | 23% | 66% | 41% | −0.83% |
| off Momentum | 340 | 138 | 12% | 47% | 17% | −1.48% |
| on Momentum, grade A | 98 | 58 | 33% | 60% | 52% | +0.31% |
| first GO of the day (ticker + line) | 423 | 242 | 16% | 60% | 29% | −1.47% |
| a later GO | 445 | 146 | 22% | 58% | 35% | −0.67% |

- **💪 GO strength predicts how far it moves, not which way.** Each check
  (morning, run-up, volume, on Momentum) raises both the +10% and the −5%
  rates, so the trade P&L stays flat. Read 💪 as "this will move". Keep it a
  tag; it makes a bad filter.
- **Off-Momentum GOs barely move** (median best +2.3% in an hour). `via cross`
  GOs barely move either (+2.8%).
- READY (quiet since 10-06): 2,036 events, median best +3.1% in an hour.
  53% of READY ticker-line-timeframe days reached GO.

**Timeframes and limits.**
- Events both alerts caught are the best. 30s-only pullbacks are the weakest
  (tv −1.45%), but each alert still catches events the other misses, so keep
  both.
- TradingView trigger peaks: 7 per symbol per 3 min (30s, WFF; the limit is
  15), and 21 per alert per 3 min (the limit is 1,000).

**Volume.** 150–210 📐 announcements a day since 10-06, about half of them GOs.
95–150 of them buzz, because they're on Momentum.

**What the operator decided (2026-10-18, `9751510`):**
- **GO is announced only on Momentum names** (§7.2, `go_momentum_only`).
- **The year line: wait.** The trial keeps running and nothing is muted.
- **The sidebar marks proven lines:** ↺ held before (199 announced pullbacks:
  33% held, tv +0.26%) or ↺ touch 3+ (39 more: 36%), against 24% held and
  −1.2% for the other 667. Announced pullbacks only.
- The B+ exemption stays; re-grade ~11-01.

## 10. Changing the script — the procedure

1. Edit `apps/web/src/tv/mvwap-bb-setup.pine` and **bump the version** in its
   header comment — since v30, to the next number on TradingView's own version counter for
   the operator's script (each paste + Save adds one; v30 = their save 30). Mirror the logic change in
   `apps/api/scripts/research/vwap-setup/pinesim.py` and run `replay.py`: the
   change should catch at least what the previous version caught, without
   much extra noise.
2. If the alert message changed: update `parseTvMessage`, extend
   `verify-tv-setups.ts`, and run it.
3. `npm run build --workspace=apps/web` (plus `npx tsc --noEmit` in `apps/api`
   if the server changed), then commit. CI deploys, and the 📐 sidebar's Copy
   button now serves the new version.
4. In TradingView: paste the new version into the Pine Editor → Save, then
   **delete and recreate the watchlist alert** (alerts keep the old script
   otherwise).
5. Add a line to the changelog (§12) with the date, version, commit and why.

## 11. Improvement backlog

Ordered roughly by expected value; most should wait for the first grading.

1. **Calibrate on failures, not just winners.** v2's thresholds were shaped on
   the six winners (in-sample). Add the operator's failed setups to `replay.py`
   while Yahoo still has their bars, then use the live grading.
2. **A volume test for the fast path.** It currently relies on price ≥ 3% over
   the basis. A rising-volume condition (e.g. the last N bars' volume vs the
   prior M) may separate real runs from bounces; TradingView has the volume
   even though our replica can't test it.
3. **GO on the price reclaim (option).** On fast moves the basis cross lags:
   MEDS went 07:08 price reclaim → 07:17 basis cross (5.07 → 5.52). An input
   could let GO fire on the first close back above the line after READY. Keep
   the basis cross as the default; it is the operator's definition and it
   filters AIXI-style first pokes that get rejected.
4. **A BROKE stage.** The script re-arms silently today. An explicit "setup
   broke" alert (close under the basis after READY/GO) would support the
   operator's fast exits. It would be a fourth message type: parser + UI + slug.
5. **Rejection confirmation as a stage.** First VWAP test rejected, then a
   higher low on the basis. It is the operator's preferred structure and is
   detectable in Pine (track the session's first close above the VWAP and the
   following low).
6. **Tighter alert window**, if grading confirms the clustering at 07:00–10:00
   ET and the open (`alertWin` already exists).
7. **Optional MACD confirmation:** the 12/26/9 histogram turning up at READY,
   as an input toggle.
8. **Anchor experiments:** session VWAP vs month VWAP vs an anchored VWAP from
   the spike day or first-seen day. The month anchor is a calendar accident; the
   crowd's cost basis may be better anchored at the run's start. Test in Pine
   (one input switching the anchor), grade side by side.
   - **Session line: measured 2026-10-05, no.** `research/vwap-pullback/
     reclaim_session.py` runs the script's own reclaim logic (`pinesim.simulate`)
     with our stored session VWAP as the line (06-12 → 10-05, names on our
     screen). GO fired 37 times a day. 16% reached +10% before a stop 0.5% under
     the line, and the average trade was −1.2% (−1.5% held 60 min with no
     stop). Any plain reclaim of the session line did −0.8% (165 a day). Same
     verdict as the August ↑ VWAP reclaim layer. The likely reason: the session
     line follows the day's own price, so crossing it is routine. A month or
     year line is a slow level, and reclaiming it is a rarer event.
   - **Year line: not measurable from our data** (like the month line, it needs
     volume we never saw). The operator's SAIQ 2026-10-05 chart: the 04:07 ET
     spike stopped at the year VWAP (~7.0), based under it while the basis
     curled up, then reclaimed it at ~04:22 and ran past 13. Only a live trial
     can grade it. **Shipped as that trial in v11** (§5.2); grade it alongside the
     month line (§9, split by `line`). v14 rebuilt the line from hourly bars so
     every timeframe agrees, and added it to PULLBACK too.
9. **Month-to-date from 60m bars**, if the yellow line drifts late in the month
   on 1m (§5.7).
10. **JSON messages** carrying bar time and volume, if the parser needs more
   than the text gives. TradingView then shows raw JSON in its own pop-ups, so
   keep the text format if the operator uses those.
11. **Merge a ticker's stages into one toast** within a few minutes, if
   FORMING → READY → GO in quick succession proves noisy (the same open item as
   the opportunity alerts' cross-cycle merge).
12. **"Since" for off-screen names** from Yahoo prices, and outcome columns on
    the 📐 sidebar once grading exists.
13. **Webhook hardening:** TradingView publishes its webhook source IPs, so an
    nginx allowlist on `/api/tv/webhook` would make a leaked key useless from
    elsewhere.

## 12. Changelog

| Date | Script | Commit | Change |
|---|---|---|---|
| 2026-10-03 | v1 | `d50ebbe` | First version: month VWAP + BB basis, top-gainer gate (day high ≥ +20%), FORMING / READY / GO stage machine with re-arm (max 3/day), once-per-bar-close alerts; webhook, 📐 tab, `tv_setup` alert kind, Telegram slugs, regression script. |
| 2026-10-03 | v2 | `dde023d` | The operator's MEDS replay showed v1 missing 09-18 07:00 ET (§3). Added: `runnerDays` (a gainer in the last 2 sessions also qualifies), the fast-approach route (`useFast`, `fastAbove` 3, `formPx` 10, `readyPx` 5, `maxBasis` 15), `alertWin` 04:00–16:00 New York, `maxCycles` 3 → 4, and a `path base|fast` message segment (parsed and stored; a "fast" tag in the UI). Run on 1m **and** 2m. Replay on the six examples: v1 caught 2/6 (1m) and 3/6 (2m) with 4/5 other signals; v2 caught 5/6 (1m, all but NXL) and 6/6 (2m) with 8/9. MEDS is now FORMING 07:01 → READY 07:05 → GO 07:17 on 1m. The offline replay tool was added in `apps/api/scripts/research/vwap-setup/`. |
| 2026-10-03 | v3 | `88a7093` | The operator asked why AMOD showed nothing around 02:30 UTC+5 (17:30 ET, after hours) (§3). Added `useAhGain`: after hours, the high since today's close also passes the gate (AMOD 10-01: +19.8% day high on TV, +70% after hours). `alertWin` default 0400-1600 → 0400-2000. Message adds `ah ±N%` after hours and writes a negative day high as `-2%` (the parser also reads v1/v2's `+-2%`). AMOD added to the replay as the 7th example. Replay: v3 catches 6/7 on 1m (all but NXL) and 7/7 on 2m, AMOD READY 17:08 / 17:30 ET; other signals 9 / 12 (v2: 8 / 9; the extra are after-hours chop the wider window now reaches). |
| 2026-10-03 | v4 | `3c0076a` | Operator: "a setup under the BB basis should not be a signal", plus three ideal setups (NIVF 09-30 18:30, SDEV 10-01 17:40 and 01:40 UTC+5). `holdTol` 2 → 0 (must close at/above the basis); `failPct` 3 → 2 (a basis loss ends the setup; the reclaim is a fresh READY: SDEV after hours 16:34 ET); new `fromBelow` 10 (the fast route needs the previous 10 closes under the line, which blocks spike pull-backs like AMOD 09-01); new `goMemory` 60 (GO after a break: AIXI 08:12, NXL 09:06 on 2m, SOAR 13:40 on 2m); `maxCycles` 4 → 6. Replay grows to 9 targets + 1 negative (SDEV ×2, AMOD-0901). v3 caught 7/9 on 1m and 7/9 on 2m; v4 caught 8/9 (1m, all but NXL) and 8/9 (2m, all but SDEV-AH), so the two alerts together catch 9/9, and the negative is silent on 2m. Other signals: 1m 14 → 23 (re-fired READYs on basis reclaims in chop), 2m 16 → 16. |
| 2026-10-03 | v5 | `c4a15a3` | Operator: "GO is not accurate" (NIVF 1m: GO at 09:38 ET, near the top of the spike). New `goOn` (Either / Price reclaim / Basis cross, default Either), `goAbovePct` 2, `goWithin` 5. GO now fires on a decisive price reclaim (close ≥2% above the line, at/under it within 5 bars, basis rising) or the basis cross, whichever comes first. The message adds `via reclaim|cross`; it is stored as `go_via`, and Telegram and the notification say which. FORMING/READY are unchanged from v4. Replay GO quality (`python3 replay.py go`): v4 → v5 median upside left over the next 30 min +5.9% → +15.7% (1m) and +11.6% → +18.7% (2m); fell back under the line within 10 min 1 → 2 (1m) and 0 → 2 (2m: AIXI's rejected first push, a MEDS after-hours poke). NIVF GO 18:38 → 18:31 UTC+5 (2m 18:42 → 18:30). |
| 2026-10-03 | v6 | `17f70ab` | Operator: "this one also is not accurate" (AIXI 10-01 1m: GO on the 09:38 ET crash bar). The month-start line, built on thin volume, fell under a flat basis on one 26K-share red bar, and v5 counted that as the basis crossing above it. v6: the cross needs `basisUp` (`crossOk`), and no GO prints on a bar that closes below the previous close. Replay: GOs unchanged except NXL 09:06 on 2m (NXL keeps its 09:12 reclaim GO). The replica gained `python3 pinesim.py`, a synthetic crash test: v5 gives GO, v6 doesn't. AIXI-1001 was added as a should-not-fire replay case (its pre-market line is approximated, since Yahoo has no pre-market volume). |
| 2026-10-03 | v7 | `90d580a` | Operator: "why nothing between 13:00–13:20?" (AIXI 10-02 pre-market). AIXI was a third-session runner (+22% on 09-29), so the 2-session look-back kept the gate shut. `runnerDays` default 2 → 3, max 3 → 5; the gains now live in a 5-entry array instead of gain1..3. Replay with the new AIXI-1002PM case: v6 caught 8/10 on 1m and 8/10 on 2m, v7 caught 9/10 on both (READY 04:06 / 04:08 ET, GO 04:21). Other signals unchanged (24 / 16). |
| 2026-10-03 | v8 | `cbd90a8` | Clarity only, no logic change. The settings group "Top gainer" is renamed "Gainer filter (this ticker's own move)", with titles "Up at least % (day high vs prior close; -100 = filter off)", "…today, or on any of the last N sessions", and "After hours, also count the move since today's close". The operator had asked which screener picks the "top gainers"; none does — it's a per-ticker filter. Renamed inputs may come back at their defaults after the update. |
| 2026-10-05 | v9 | `bf8eff4` | Operator: "how not to enter the weak GOs (under 10%)?" No signal logic change. Every message now carries `vol <N>x` (signal-bar volume ÷ previous-20-bar average) and `run <±N>%` (close vs 10 bars earlier). The server scores each GO 0–4 (morning 04:00–10:30 ET, run-up ≥5%, volume ≥2×, on Momentum) and shows 💪N/M on the 📐 and Alerts tabs, in Telegram and in the notification; all of it is stored for grading (§7.5). A tag, not a filter, until live data says which checks matter. Regression: 71 checks. |
| 2026-10-05 | v10 | `9d3a4f9` | Operator: a second VWAP setup — after a fast run, price comes back down to the session or month VWAP and bounces; alert at ~5% above the line "so I can be ready", exit when it crosses down. Added to the same script (Premium's 2 alert slots are taken) as the PULLBACK setup (§13): a session VWAP line (`ta.vwap(hlc3, timeframe.change("D"))`, purple), per-line state, messages PULLBACK / BROKEN / HELD with `sVWAP`, `line`, `touch`, `peak`; new input group "Pullback to VWAP (v10)" (arm 15, near 5, break 0, held 10, 2 per line per day, 60-bar timeout). The reclaim setup is unchanged. Server, 📐 tab (one row per ticker and setup, S/M line and #touch tags), Telegram (outcomes always silent), the replica (`PullbackLine`, `selftest_pullback`) and the study (`research/vwap-pullback/`) ship with it. Regression: 102 checks. |
| 2026-10-05 | v11 | `50280d1` | Operator: "could we do the same with other VWAP anchors, such as session and yearly?" The session line was measured first: the script's own reclaim logic on our stored session VWAP over four months fired GO 37 times a day, and the average trade was −1.2% (§11 item 8), so it was not added. The year line can't be measured from our data. It's added as a live trial: `yvwap = ta.vwap(hlc3, timeframe.change("12M"))` (blue), new input `rcLines` (Month + Year by default), the reclaim conditions moved into `reclaimConds(line)` and the stages into a per-line `RcLine`. The month line's logic is unchanged. Messages add `yVWAP` and `line month|year|both`; `basis %` is against the setup's line. The server stores `yvwap` / `ypx_pct`; the 📐 tab gets a "year" row and a Y / M+Y tag; Telegram mute `tv_year`. Replica: `simulate_lines()` plus a two-line self-test. Regression: 118 checks. |
| 2026-10-05 | v12 | `02f39eb` | Operator: "yearly VWAP is visible only for SAIQ, but not for others". v11's year line was na until the loaded history reached January. TradingView's built-in VWAP also restarts on the first loaded bar, and the script didn't, so the line showed only on thin names whose sparse bars reach back that far (SAIQ 1m yes; VEEA, PCVX 30s no). All three lines now restart on the first loaded bar like the built-in: `ta.vwap(hlc3, timeframe.change(...) or firstBar)`. No other change. |
| 2026-10-05 | v13 | `b8d338c` | Chart markers only. The year line's FORMING / READY / GO markers are drawn in blue, like its line, so a chart shows which line fired (the operator's AMOD chart had a cluster of unlabeled year-line READYs). No alert logic change, so the alerts don't need recreating. Also answered: `maxCycles` (6) counts per line, so up to 6 month-line and 6 year-line setups per ticker per day; GO isn't capped. |
| 2026-10-05 | v14 | `73aacf4` | Operator, two findings. **SDEV:** a year-line GO on the 30s chart (line 4.36) never reached us, because the 2m alert's year line was 4.70. **MI:** a 12:40 ET pullback to the year line, after a run to 6.6, then +90%, and the PULLBACK setup didn't watch that line. (MI also wasn't on the TradingView watchlist; the sidebar's "not in your TV list" nudge, shipped the same day, covers that.) Changes: the year line is built from this year's hourly bars (extended hours) up to yesterday plus today's chart bars (`request.security`, §5.2), so every timeframe shares one line. PULLBACK gets the year line (`pbSession` / `pbMonth` / `pbYear`). Lines that fire the same event on one bar are named together (`session+month`, `month+year`, …; the legacy `both` still parses). PULLBACK messages carry `yVWAP`, and `tv_year` mutes any year-only message. The replica's `simulate_pullback` takes any set of lines. Regression: 132 checks. |
| 2026-10-05 | v15 | `e34f892` | Operator: "no PULLBACK around the year VWAP" (MI 21:37, i.e. 12:37 ET, after v14). The replica on MI's bars: the year line had six touches; the two alerted ones (10:19, 10:31) both HELD, 10:52 went straight through, and the cap of 2 touches then blocked 11:44, 12:37 and 12:57, which all held +10%. The cap (`pbMax`, still 2) now counts *failed* pullbacks (BROKEN or straight through) instead of every touch, so a line that keeps holding keeps alerting and a line that failed twice stops. Four months of session-line data: at least as good on every exit rule (stop +10%: −0.06% → +0.00%), 14.5 → 16.3 alerts/day (§13.5). Messages unchanged. Replica: `cap_on='failures'` (default) plus a held-held-held self-test. |
| 2026-10-05 | server | `6bc9437` | Noise cut, no script change, so no alert recreation. Operator: "we need to cut noise a little bit … I hide broken, held, forming setups, and READY also can be limited". FORMING, BROKEN and HELD are now quiet (stored with `quiet: true`, graded and shown in the sidebar, never announced), and READY is announced once per ticker and line per ET day (§7.2). The gate spots timeframe copies per line, and its 5-min limit only counts announcements. Replayed on 10-05: 372 → 154 announcements, buzzing pushes 106 → 55. Regression: 153 checks. |
| 2026-10-05 | server | `a5a5520` | The 5-min PULLBACK limit counts per line (§7.2). Operator: "lets do what you suggested" after MI's 15:21 ET session-line pullback (+10% two minutes later) was only logged behind a year-line PULLBACK 3½ min earlier. A line already announced in another combination stays logged. Replayed on 10-05: 169 → 174 announcements. Regression: 164 checks. |
| 2026-10-10 | v16 | `fe6fd4a` | Operator, after WFF 10-09 (a year-line pullback at 12:35 ET, blocked as touch 4 after two BROKEN, ran +40%): "we should not limit pullbacks or increase the cap at least for session top gainers maybe? Or at least, for >B grades?" Measured on the session line (`study.py --cap-strong`, 06-12 → 10-09): the cap blocks 1.8 touches/day at −0.64% (stop, +10%); the bigger the day's gain the worse (+100–200%: −0.88%, +200%+: −0.95%), so no top-gainer exemption; grade B+ or better: +0.90% on n 17, all October, unproven. So the cap moved to the server and the B+ idea runs as a measured trial: the script no longer caps (`pbMax` 0) and every PULLBACK carries `fails N` (failed pullbacks on its line before it, the lowest of the lines named); the server keeps PULLBACKs past 2 failures quiet unless the ticker is on Momentum at B+ or better (`TV_SETUP.pb_cap`, `pb_cap_exempt`), and stores `fails` / `capped` / `cap_exempt`. Chart: past-the-cap pullbacks are gray (`pbCapMark`). The sidebar tags them "past cap"; Telegram says "N failed before". Cap tweaks no longer need a new script. Replica: `max_touches` 0 + `alert_fails`, v16 self-test. Regression: 194 checks. Grade the exemption ~10-24. |
| 2026-10-18 | server + UI | `9751510` | After the first live grading (§9.1), the operator chose: "lets keep only Momentum ones" (GO announcements), wait on the year line, and add the sidebar mark. A GO on a ticker not on our Momentum list is now quiet (`TV_SETUP.go_momentum_only`): stored, graded and shown dimmed, with no toast, sound or Telegram. In the 10 graded days it would have silenced ~34 of ~85 GO pings a day. The 📐 sidebar tags an announced PULLBACK **↺ held before** when its line already HELD today, else **↺ touch 3+**. In the grading these held 33–36%, against 24% for the rest; quiet ones past the cap held 6%, so they get no tag. No script change, so no alert recreation. Regression: 202 checks. |
| 2026-10-18 | v17 | `60cfed0` | The operator's third setup, the BB breakout (§14). Their words: "catch breakouts, when candle crosses over the bb upper row and the next candle crosses prev candle high", on a 1m chart with a 30s BB (20, 2). They asked for an early warning ("some signal when first candle touches … so I'd be prepared"), store and grade only, shown on the dashboard, and no exit message. New stages: TOUCH (the forming 1m candle reaches the band at the half-minute), BREAKOUT (1m close above it, with the buy stop and the stop) and TRIGGERED (the next candle takes the high). They run on the 30s alert only (`boTf`), with today's gainers ≥+20% (`boMinGain`). Server: stored as `tier_events` event `tv_breakout`, never announced, a 20 s re-delivery window (`TV_SETUP.bo_dup_sec`), `GET /api/screener/breakouts` and an SSE `breakout` event. Dashboard: a ⚡ BB BREAKOUTS list in the 📐 sidebar and History → 📐 Setups → ⚡ Breakouts. Replica: `simulate_breakout`, self-test `selftest_breakout`. Regression: 229 checks. **Paste the script and recreate both alerts.** |
| 2026-10-18 | v18 | `4c285bf` | Operator, after pasting v17: "I don't see a bb upper line" on their 1m chart (v17 drew only on the 30s chart), then "lets do a v18 with 30s bars from a 1m chart (or configurable maybe)". A 1m chart now draws the breakout's band and its TOUCH / BO / TRIGGERED marks from the 30s bars inside each candle (`request.security_lower_tf`). The rules are the same: TOUCH = a 30s bar before the candle's last reaching the band; when TOUCH and BREAKOUT fall on one 1m bar, the chart shows the BREAKOUT. New inputs: **BB timeframe** (`boBandTf`, 30S), **Alerts from** (`boTf`, 30S: the soonest; 1 = at the 1m close) and **Draw** (`boShow`). The 30s request is made only when a 1m chart draws or sends; otherwise the script requests the chart's own timeframe, which costs nothing. Fix: a 1m candle whose closing 30s bar had no trades is closed on its last bar when the next minute starts. In v17 it stayed open, so the next candle's "fresh" test used a stale close. Replica: `simulate_breakout_1m` marks exactly what the 30s path sends on 40 random walks (1,314 signals), and a missing-half-minute test. Regression: 232 checks. **Paste the script and recreate both alerts.** |
| 2026-10-18 | v19 | `b66dedc` | Operator, after v18: "some BOs are not very accurate maybe? For example, at 18:14, 18:44, or 19:30?" (XLAB 10-16). All three followed the rule and none triggered: the next candle never took their high, so no trade. But 18:14 (out of a flat, quiet stretch) and 19:30 (a bounce into a band still falling from the 19:14 top, ~12% under the day's high) are the weaker kind. Measured on the 20-session study: band falling >2% −0.58% a trade vs rising >2% +0.23%; ≥10% under the day's high negative vs within 3% of it +0.52%. **Strong** = the band not falling over the last 5 candles and the close within 10% of the day's high: +0.41% a trade vs −0.17% for the rest, the same in both halves; 🔥 strong +1.22% vs 🔥 weak +0.06%. Every signal now carries `slope` (the band over 5 candles) and `off high`. Weak ones are drawn gray on the chart (`boStrSlope` 0, `boStrOff` 10) and dimmed on the dashboard with the reason; the server computes strong (`TV_SETUP.bo_strong_slope` / `bo_strong_off`, `boStrong()`); 🔥 needs strong. Nothing is filtered: every signal is still stored and graded. Replica: the context in both paths, and the 30s and 1m paths agree on strong vs weak for every BREAKOUT and TRIGGERED. Regression: 243 checks. **Paste the script and recreate both alerts.** |
| 2026-10-19 | v20 | `c09bc4d` | Operator, after WORX ran 1.40 → 2.54 with no BO (its first close above the band at +9%, under the +20% filter; by +20% it was riding the band, so never a fresh cross): "+20% would be too late maybe? Maybe earlier, such as 5-10% and some confirmation such as rvol or current vol". Measured on every night-before watchlist name (`research/bb-breakout/early_study.py`, 16,745 ticker-days): first reaching +5/+10/+20% above the band loses (−1.5% to −1.0%), in pre-market clearly (−2.7%). The +2.48% "first-gainer" result from the +20%-days study was hindsight. The one version that holds in both halves: **regular hours, the first candle of the day to reach +10%, closing above the band, candle volume ≥ 2× its last 20** (+0.29% a trade, ~8/day). That's the **early BO**: no +20% filter and no fresh-cross test. Its TRIGGERED doesn't need the +20% filter either. The message carries `early +10%`, the chart draws an orange "E", and the dashboard tags it "early +10%" and rings it at every alarm level but Off. Inputs `boEarlyOn` / `boEarlyGain` 10 / `boEarlyVol` 2. Replica: early logic in both paths plus a self-test. Regression: 252 checks. **Paste the script and recreate both alerts.** |

| 2026-10-20 | v21 | `b6c0bcf` | The operator's fourth setup, the VWAP + BB cross (§16): "the stock market is colder than before, and it's very hard to trade with 1min timeframe … catch when 1 candle crosses over both session vwap and 1/2 timeframe bollinger bands upper row … alert right at that moment or a little bit earlier", with the timeframes configurable (5m chart + 2m BB, 1h + 30m or 45m, …) and per-setup on/off switches. Examples: AIXI, WORX, NWGL on 5m charts (10-19/20). Premium's two alert slots are taken, so it rides the 30s alert: the candle, its session VWAP and the band are built from the 30s bars, CROSS fires at the first 30s close above both lines inside a candle that opened under both (or within `vbTol` 2% over the lower one), once per candle; the candle's chart replays the same 30s bars. New inputs, all last in the list: `rcOn` (the reclaim switch), `vbOn`, `vbCandleTf` 5, `vbBbTf` 2, `vbLen` 20, `vbMult` 2, `vbTol` 2, `vbGainOn`, `vbTf` 30S, `vbShow`. The VWAP lines are drawn only while a setup that uses them is on. Server: stage `cross` (⚙ switch, `vb_cap` 3, `vb_dup_sec` 20), Telegram `tv_cross`, sidebar/History/toast. Replica `simulate_vb_cross` + `selftest_vb` (the band and VWAP arithmetic checked against direct 2m / 5m computations). Regression: 293 checks. Not measured before building: §16.6. |
| 2026-10-20 | v22 | `e6b3e73` | Operator, right after v21: "does our VB setups work with monthly, yearly VWAPs or only with session one?" → "it's ok to add a support for month and year, because I'm currently enabled VB and disabled RECLAIM GO". The cross now runs on the session, month and year VWAP, each line with its own state (once per candle and line, its own daily `cross N`); lines crossing on one 30s bar are one message (`line session+month`, the lowest count). A 30s chart doesn't hold a month of history, so the month and year lines take the days before today from this year's hourly bars (`vbAnchors()`, a request inside `vbStep()`, so the 5m chart's replay asks for it too: a nested request) and add today's candles. A line's first candle (the day's, month's or year's) never counts. New inputs, last: `vbSession` / `vbMonth` / `vbYear` (all on). Markers: teal VB, yellow "VB M", blue "VB Y" (the year's, then the month's, first). Messages carry `sVWAP` / `mVWAP` / `yVWAP` and `line`. Server/UI: a v21 message without a line is the session line; the pill shows S / M / Y; one sidebar thread per line; Telegram and the toast name the line. Replica: per-line `simulate_vb_cross` (`before_of` = the hourly sums) + v22 self-test. Regression: 305 checks. |
| 2026-10-20 | server | `36fb1af` | CROSS announces only for Momentum names (`TV_SETUP.vb_momentum_only`, like GO's `go_momentum_only`). The first morning announced 20–25 crosses an hour (09:00–11:30 ET, session line only, v21), 4–5 of them on Momentum names; the operator: "ok, go ahead". Off-list crosses are quiet: stored, graded, shown dimmed. No script change. Regression: 307 checks. |
| 2026-10-21 | v23 + server | `004a28c` | Operator, on WHLR's 04:00 ET gap-and-go: "this one definitely should be considered as a VB, because what I described was something like, if 1 candle crosses both vwap and bb upper row". The CROSS test now reads the line and the band as they stand at the 30s close, which is what the chart draws for the candle, instead of as they stood at the candle's open; the day's first candle counts (§16.3). A 04:00 gap drags its own VWAP and band over its open, so the body crosses both; v22 was silent on WHLR and RBNE. Server: an off-list CROSS still announces when its day high is ≥ +30% (`vb_fresh_gain`), since a 04:00 runner reaches our 20-s screen after the 30s bar that crossed (RBNE 04:00:34, WHLR 04:01:14); on 10-20 that adds 18 crosses on 11 tickers. Replica: live lines + a WHLR-like self-test. Regression: 309 checks. |
| 2026-10-21 | v24 | `ce14eee` | Operator, on RBNE 04:10 ET (its low tagged the month line's band, ~1.20 over ~1.17, but every close stayed 7–8% above, then +60%): "ok, do the trial for month and year lines". A PULLBACK on the month or year line may now touch on the bar's low, the close holding at or above the line (`pbLowMY`, on, the last input); the session line keeps the close rule, since `--touch low` lost 0.3–0.9 points a trade there over four months (§13.5). The message is unchanged: a trial alert shows its close more than 5% above its line. Replica: `simulate_pullback(low_lines=('month','year'))` + a self-test. Regression: 314 checks. |
| 2026-10-22 | v25 | `f081873` | Operator (TANH, SHFS on 10m charts): "the latest VB candle's high should become a resistance line and I want to be notified when price crosses over that resistance line (or a little bit earlier)". Measured first (`research/vwap-bb-cross`, §16.8): a buy stop over the VB candle's high beat buying the CROSS by 0.6–0.7 points a trade, and a close above it was ~0.7 points worse than the buy stop. So: **LEVEL** when a VB candle closes (its high = the buy stop, its low = the stop; stored, shown on the CROSS row as "break > $X · stop $Y") and **BREAK** when a bar reaches one tick over the high (announced like CROSS, its own ⚙ switch, cap on `break N`). A newer VB candle replaces the level; a close under the line the candle crossed cancels it (`vbBrkCancel`); the day's end clears it. A teal BRK marker, no line. Inputs `vbBreakOn`, `vbBrkCancel` (last); the VB inputs now start with "VB:" and the breakout's with "BO:" (the operator had set the breakout's BB timeframe for VB: no breakouts since 10-20 08:17). Replica + self-test; regression 336 checks. |
| 2026-10-23 | v26 | `e38c06b` | Operator (XXII 10-23, 10m, a horizontal line at the 13:20 Tashkent VB candle's high 0.41): "it acts like a resistance … I think our VB-break should work the same way". v25 kept the level until it broke, but cancelled it on **any 30s close** under the line: XXII's level 0.4099 died on a 30s close at 0.3374 inside the next candle (a wick on the 10m chart, the candle closed ~0.40), and the break of 0.41 one candle later went unalerted; the only BREAK came on the month line at 0.4549, 11% higher. v26 cancels only on a **candle's close** on the VB timeframe under the lowest line the VB candle crossed, the VB candle's own close included (a level that dies there isn't sent). Measured first (§16.8): on 10m with the 2m band, 2R target, 6 candles: 2,755 breaks at −0.08R vs 2,461 at −0.09R (v25-style) and 3,876 at −0.11R (no cancel). Message unchanged, `vbBrkCancel` keeps its place (title only). Replica: `brk_cancel` True = v26, 'bar' = v25, plus an XXII-like self-test. Regression: 341 checks. **Paste the script and recreate the 30s alert.** |
| 2026-10-28 | v27 | `c49c419` | Operator, after testing all four setups: "I liked the most VWAP+BB Cross and Pullback to VWAP types, and currently I'm using only those ones … we can remove/disable others from backend and pine script" → remove everywhere. **The script carries two setups**: RECLAIM (FORMING / READY / GO, v1–v26) and the BB breakout (TOUCH / BREAKOUT / TRIGGERED, v17–v26) are gone with their 31 inputs, the breakout's 30s `request.security_lower_tf` and the BB-basis line (1,121 → 713 lines). PULLBACK and VB logic and messages are unchanged. **The inputs are reordered** (gainer filter, alert window, PULLBACK, VB), so saved values shift: after the paste, Settings → Defaults → Reset settings. The defaults are the operator's settings (gainer filter 10%, VB candle 5m, band 45S). **Server:** the parser rejects the removed stages (400 "Unrecognised alert message"); the gate loses READY-once, GO-Momentum-only and the breakout path; ⚙ stages are PULLBACK / CROSS / BREAK / BROKEN / HELD (a saved go / ready / forming is dropped); `GET /api/screener/breakouts`, the SSE `breakout` event and the `tv_forming` / `tv_ready` / `tv_go` mutes are gone; `GET /api/screener/alerts` leaves out the old FORMING / READY / GO rows and now carries the VB fields (candle / band timeframes, `cross N`, LEVEL's level and stop, `break N`), which it never did, so a page reload lost CROSS rows' `5m/2m` and "break > $X". **Dashboard:** the ⚡ breakouts list, the breakout alarm and its ⚙ level, the GO / ⚡ Breakouts History filters, GO strength and the RECLAIM text. Rows stay in `tier_events`. Replica: the reclaim and breakout simulators stay for research (v26 logic). Regression: 240 checks. **Paste, Reset settings, recreate both alerts.** |
| 2026-10-29 | v28 | `2aee072` | Operator (AIOK 10-28, a 5m pane for the VB and a 30s pane for the entry): "I'm not using BREAKs for enter (because they can be very extended by the moment entering), but waiting 1st 5min candle closes with VB and pulls back to vwap line and bounces, I'm entering right at that moment". Measured first (§16.9). **RETEST replaces LEVEL / BREAK**: armed when a VB candle closes; a 30s bar within `vbRtNear` 1% above the highest crossed line (or under it), then the first 30s close above it and above its open; `stop` a tick under the pullback low; off on a candle close under the lowest crossed line (v26), after `vbRtWait` 6 candles, a newer VB candle or the day's end. Announced like CROSS (⚙ RETEST, Momentum or +30%, cap on `retest N`), Telegram `tv_retest`, lime RT marker. **"VWAP lines from: 30s bars | Chart bars"** (`vwSrc`; the operator: "make it optional/configurable, so I can switch between tv default vwap and our 30s one"): 30s bars, the default, builds the session line, today's part of the year line and the VB's lines from 30s bars, so every pane shows one line; messages add `vwap 30s|chart`. Defaults: `vbTol` 0 (the operator's), BROKEN / HELD markers hidden (`display.none`). The retest's two switches reuse the VB break's slots; `vwSrc` / `vbRtNear` / `vbRtWait` go last. LEVEL / BREAK now get 400; `/alerts` skips their rows and carries `retest_n` / `vwap_src`. Replica: `simulate_vb_cross(retests=…, vwap=…)` + self-tests (touch / bounce / stop, wait, cancel, the 30s arithmetic). Regression: 259 checks. **Paste, Reset settings, recreate both alerts, tick RETEST in ⚙.** |
| 2026-10-29 | v29 | `642ec88` | Operator: "for longer terms (1h, 4h, 1D), I'd like to use VB only with monthly vwap (plus, yearly), how could I configure alarms only for them?" With Premium's two alert slots one alert could carry one VB timeframe, so **three VB lanes** now ride the same 30s alert (§16.10): each its own candle, band and lines (defaults 1h / 10m, 4h / 30m, 1D / 1h, month + year only); length, StdDev, tolerance, gainers, the retest and the alert timeframe are shared. `vbStep()` takes the lane's settings (one state per call); a chart replays the lane whose candle timeframe it is. On 4h+ lanes a month / year retest **carries over the day's end**. Server: a VB on candles of 60m+ (`TV_SETUP.vb_long_min`) announces off Momentum too (the cap stays); the lane's candle is part of a VB event's duplicate key; a bare `D` parses as `1D`. New inputs last, the plot list unchanged: no Reset. Untested on our data (it can't follow a trade past the day; 1h / 4h day-only numbers in §16.10). Regression: 281 checks. **Paste, recreate both alerts.** |
| 2026-10-29 | v30 | `1c46d01` | Operator (CLPT 10-29: an RT on a 5m candle that closed under the VWAP): "RT should not be fired if its candle's close is under the vwap". **"VB retest fires: Candle close"** (`vbRtWhen`, the default): the RETEST waits for the close of the candle that came back within 1% of the line and fires only if it closes above it — on that candle's closing 30s bar (`time_close == time_close(tf)`; a candle without a closing bar is judged on the next one); the message price is the candle's close. "30s bounce" keeps v28's rule. Measured first (§16.9): 5m / 10m −0.84% / −0.83% a trade vs −0.92% / −0.91% at the bounce, −0.26R / −0.18R vs −0.31R / −0.25R (stops ≥ 0.5%), stopped 57% vs 63%; also requiring a green candle was worse (−1.44% / −1.21%). New input last, message unchanged. Replica: closing-bar detection (`bar_sec`) + a CLPT-like self-test. Regression: 287 checks. **Paste, recreate both alerts.** |
| 2026-10-29 | v30, the fix | `850fcdc` | Fix, shipped as part of v30. Operator (CLPT on a 1h chart, lane 2 = month + year): a session VB and an RT in one 1h candle. A chart picks the lane whose candle timeframe it is, and v29 read `timeframe.period` for that — inside the replay's `request.security_lower_tf` it is the requested 30S, so every lane's chart replayed the main 5m VB (its session crosses and retests, bunched into 1h bars). Now `timeframe.main_period`, the chart's timeframe in any context. The alerts were never affected (each lane runs on its own on the 30s alert). Released as "v31" for two minutes, then renamed: the operator went from v29 straight to this code (their TradingView save 30), and **since v30 the script's number follows TradingView's version counter** (operator, 10-29: "lets call it v30"). v30 = `1c46d01` + `850fcdc`. |
| 2026-10-30 | v31 | `a9c46f3` | Operator (ROMA 4h / 1h, 10-28): markers that didn't fit the drawn month line. Since v28 the VB built its month line from this month's hourly bars + today's 30s bars, while the chart drew — and PULLBACK used — TradingView's anchored VWAP on the chart's bars; ROMA 10-28 ~12:00 ET: the 1h chart drew ~5.94, the 30s / 1m alerts reported ~6.35. **"Month VWAP from: 30s bars | Chart bars"** (`mvSrc`, default 30s bars; the operator: "make it configurable as we did for session vwap"): 30s bars builds the drawn line, PULLBACK's and the VB's from the same sums (`anchorsBefore()` returns the month's with the year's); Chart bars = as before. Also: a RETEST judged on the next bar (its candle's closing 30s bar had no trades) is flagged and drawn one bar back on its own plot ("VB retest, late close (v31)"; restyle it like the RT if you restyled that). New input and plot last: no Reset. Deployed 07:14 ET, inside the trading window (an oversight; webhooks kept arriving). Replica: `mv`, the late flag; regression 298 checks. **Paste, recreate both alerts.** |
| 2026-11-08 | v32 | `8c2079c` | Operator (XTND, DKI on a 6h chart with a 12h and a 3h RSI): a third setup for longer trades, the **RSI cross** (§17): at each 6h close the 12h RSI crosses above its SMA-14 while at or under 30 (now or within its last 6 candles); the 3h RSI in the message, optionally a gate. Built from requests so it works on the 2m chart ("I don't want to switch chart timeframe from 2min to 6h"), sent from the 30s alert, purple RSI marker. New inputs and plots last: no Reset. Server stage `rsi` (announced off Momentum, its own ⚙ switch, `tv_rsi`); sidebar, History, toasts. Untested; no replica. Regression 335 checks. **Paste, recreate both alerts, tick RSI in ⚙.** |
| 2026-11-10 | v33 | `b4babf3` | Operator: the two-RSI experiment failed; one RSI, no "also require" (§17.1). Removed the second RSI's input, request and message field; the RSI group's later inputs shift one place (set them once after the paste; no Reset). Replica `simulate_rsi` + `selftest_rsi`: a 30m RSI checked at the 30m close marks the plain rule's crosses on 30m / 2m / 1m charts (and on five names' real 2m bars, 52 of 52). Regression 340 checks. **Paste, set the RSI group, recreate both alerts.** |
| 2026-11-12 | v34 | `de282ef` | Operator (OMH, a 15m RSI checked at the 1h close): a signal for the pullback after an RSI cross, at "the deepest part". **DIP** (§17.2): armed by an RSI cross, sampled at the RSI's own candles' closes — the dip starts when the RSI closes under its MA, DIP when it then closes higher than the candle before (a lower low and another rise → #2; max 2). Message `DIP … | stop … | dip N | since N`, stop under the dip's low. Three inputs and three plots last: nothing shifts. Server stage `dip` rides the RSI ⚙ switch (`tv_dip` on Telegram); sidebar, History, toasts, the entry sound. Two audit fixes in the RSI section: late samples before on-time ones, and marks only on charts whose bars line up (RSI marks no longer drawn on 1h / 4h charts; DIP marks need bars dividing the RSI's timeframe). Replica `rsi_rule_direct` / `simulate_rsi(full)`; six names' real 5m bars agree (113 DIP). Regression 377 checks. **Paste, recreate both alerts.** |
| 2026-11-13 | v35 | `5a8d40b` | Operator: "notified when ema crosses up the vwap (for example, 9 ema crosses up the session vwap in 3 min chart timeframe)". A fourth setup, the **EMA cross over VWAP** (§18): the EMA 9 of 3m closes above the session VWAP at a 3m close after being at or under it at the close before (month / year lines as switches), from a request like the RSI, sent from the 30s alert; gainers only; the day's first candle can't fire; a late sample across the day's end isn't announced. Message `EMA … | ema 9 x | line … | candle 3 | cross N`. Eight inputs and six plots last: nothing shifts. Server stage `ema`: announced like CROSS (⚙ switch EMA, Momentum or a +30% day high, `em_cap` 3 per line a day, `tv_ema`); sidebar, History, toasts. Replica `ema_rule_direct` / `simulate_ema`: the plain rule's crosses on 3m and 1m charts and on six names' real 1m bars. Regression 414 checks. **Paste, recreate both alerts, tick EMA in ⚙.** |
| 2026-11-13 | v36 | `7de1369` | Operator (PARA, 3m): "is there anyway we can filter/optimize the false ones?". Measured first (`research/ema-vwap`, 3,768 crosses, in / out of sample): about half close back under the VWAP within 5 candles and the plain cross loses; the hour, a short stay under the line and chop before the cross mark the worse ones in both halves; the video's ADX and volume filters don't. **The EMA filter** (§18.1): a cross is **weak** when its candle opened before 07:00 New York, the EMA had been under the line for fewer than 5 candles, or the two crossed more than 2 times in the 20 candles before. Every cross is still sent, with `| under N | flips N`, and `| weak` when weak; a weak one takes no `cross N`, gets a gray `ema` mark, and the server stores it quietly (`why` weak). Four inputs and two plots last: nothing shifts. Dashboard: weak crosses never take a 📐 row; History lists them with "weak". Replica: `_EmaLine` under / ran / flips, `selftest_ema` compares readings and verdicts. Regression 442 checks. **Paste, recreate both alerts.** |
| 2026-11-13 | v37 | `8ffe386` | Operator (PARA with v36's marks): "maybe, pullback or bounce from ema and/or vwap can help?". Measured first (`research/ema-vwap/ema_pullback_study.py`): a bounce comes on about 44% of the crosses; those entries are false 35–37% of the time (the cross: 47–49%) and lose −0.06R to −0.10R (the cross: −0.20R to −0.22R), in both halves, on 5m candles and with other waits; still not positive. **BOUNCE** (§18.2, stage `bounce`): a sent cross arms a 10-candle wait; a candle's low comes down to the EMA or the VWAP (within 1%), then that candle or a later one closes green above the EMA; a close under the VWAP, a newer cross or the day's end stops it. Message `BOUNCE … | stop … | from ema+vwap | bounce N | since N`, stop a tick under the pullback's low; `| weak` and a gray mark after a weak cross. Five inputs and four plots last: nothing shifts. Server: rides the EMA ⚙ switch (`tv_bounce` on Telegram), limited like the cross. Dashboard: lime BOUNCE pill, `bounce · stop`, History "EMA + BOUNCE". Replica `ema_bounce_direct` / `simulate_ema(full)`. Regression 493 checks. **Paste, recreate both alerts.** |
| 2026-11-14 | v38 | `7c7b4b9` | Operator: a buy stop 8% above the latest DIP, for the DIPs they pick; "lets add the +8% level (better configurable) and alert to the script. I want to experiment with it". Measured first (`research/rsi-dip`): the level is reached on 30% of DIPs and the price is lower on average afterwards, so it marks their level, not an edge. **LIFT** (§17.3, stage `lift`): a DIP sets a level `rsLiftPct` % (8) above its close, drawn as a magenta line; LIFT on the first later bar whose high reaches it (or that closes over it); a newer DIP moves it; it goes after 3 sessions. The DIP's message gains `| lift <level>`; `LIFT … | lift … | base … | up 8 | stop … | after 290m | by touch`. Five inputs and two plots last (section 5, after the EMA section); the DIP's `alert()` moved there. Server: its own ⚙ switch after DIP (a list saved before starts it at the DIP's value), `tv_lift`, announced like the DIP. Dashboard: LIFT pill, the DIP row shows `lift $X`. Replica `lift_rule_direct` / `simulate_rsi(full)['lifts']`. Regression 542 checks. **Paste, recreate both alerts.** |
| 2026-11-15 | v39 | `16c9512` | Operator: "entering alone on the DIP is not easy, chart can keep going lower, that's why lets add macd line cross over zero line after the latest DIP, I want to experiment with it. Also, lets refactor some of our experimental features, such as EMA CROSS OVER VWAP, LIFT, VB LANES"; asked what refactor meant: remove them; then "can we keep it [the EMA cross]? I want to improve it later". **MACD** (§17.4, stage `macd`): after a DIP, the MACD line (EMA 12 − EMA 26 of 5m closes, from a request like the RSI) closes above zero after closing at or under it; a newer DIP starts the wait over; it ends after 3 sessions. Message `MACD … | macd 5 12 26 | base … | stop … | dip N | after 200m | candle 10`. Measured before (`research/rsi-dip/dip_macd_cross.py`): no better than the DIP itself. **Removed:** the DIP's LIFT (v38, §17.3) and the three extra VB lanes (v29, §16.10), in git at v38 `7c7b4b9`; `LIFT …` messages now get 400 and `vb_long_min` is gone. **Kept:** the EMA cross over VWAP with its filter and BOUNCE, unchanged. The RSI's defaults became the operator's (a 10m RSI checked at 1h). Inputs left the middle (18 lane inputs) and the end (5 LIFT inputs), and six MACD inputs and two plots went last: 68 inputs, 32 plots, 12 `alert()` calls. Server: ⚙ switch MACD after DIP (starts at the DIP's value), `tv_macd`, announced like the DIP. Dashboard: MACD pill, History filter "RSI + DIP + MACD". Replica `macd_rule_direct` / `simulate_rsi(full)['macds']`. Regression 569 checks. **Paste, Settings → Defaults → Reset settings, recreate both alerts.** |
| 2026-11-15 | v40 | `16d0a28` | Operator: "can we make EMA Cross use BollingerBands upper row instead of EMA? So, add this to settings so I can switch between EMA and BB Upper row? We have a bb upper row already which we use for VWAP+BB Cross (btw, that bb appears only if VWAP+BB Cross enabled)", then "or, could we do both?". **The band as the line that crosses** (§18.3): one input, last, "EMA cross: the line that crosses the VWAP" = EMA / BB upper / Both (default Both). The band is the VB's (its BB timeframe, length, StdDev), rebuilt from the 30s bars by `emBand()` and replayed on bigger charts, so the alert and every chart read one line; drawn wherever its crosses run, with the VB off too. Its crosses follow the EMA's rule, settings and filter on their own state and day's numbers (script section 4b); no BOUNCE after them. Message: the EMA's with `| upper 8.13 (-0.5%) | bb 45S` in the place of `| ema 9 8.03`. v39's six MACD inputs are declared with the EMA section's now (same order), so the new one can come after them: nothing shifts. 69 inputs, 37 plots (five new, last), 14 `alert()` calls. Server: stage `ema`, `emaByBand()`, the gate's key carries `|bb` (an EMA cross and a band cross of one candle are two events), Telegram headline BAND; rows carry `upper` / `bb_tf`. Dashboard: BAND pill, its own thread. Replica `bb_upper_series` / `simulate_ema(src='bb')`. Not measured. Regression 619 checks. **Paste, recreate both alerts.** |
| 2026-11-16 | v41 | `017c079` | Operator: the band setups "are working very well" (RBNE, GP), "But, I turned out bb upper row moves away from price if it drops too fast, and crosses up the near vwap" (CLRO). A fast drop widens the band, and its upper line rises over the VWAP while the price falls away. **The middle-line test** (§18.5): a band cross whose candle closed under the band's middle line is weak (gray `bb`, `| weak`, no day's number, quiet), with `bbMidOn` (last input, on). Every band cross's message carries `| mid <line> (<price vs it>%)` after `bb`. A hidden plot for the middle line, last. Measured first (`research/ema-vwap/band_cross_study.py`, 5,563 crosses): a quarter of the band's crosses are drop-made, and on names already on our screen they were followed by a bounce more often than the rest (+0.2% / +0.8% five candles later against −0.6% / −0.5%) — a different event, not a worse one; the first push from flat isn't in our data. 70 inputs, 38 plots. Server: `bb_mid` / `bb_mid_pct` parsed, stored, shown. Replica `_band_drop`. Regression 638 checks. **Paste, recreate both alerts.** |
| 2026-11-16 | v42 | `1d8941f` | Operator (keeping v41's quiet treatment: "ok, lets keep it"): "can you add one more band? This time, it should be a separate bollinger bands with configurable it's Length (let it be 1/2 by default) … the similar setup as our bands cross, but this time I want to use Basis line. It should be a separate bb so I can change its Length value". **The BASIS cross** (§18.6): the basis (middle line) of a band of its own — `bsOn`, `bsTf` (45S), `bsLen` (10, half the VB band's 20; 1 = the price) — crosses the VWAP by the band cross's rule (script section 4c, through `bbSample`), independent of the EMA / band choice, with its own day's numbers; no BOUNCE, no middle-line test. Message: the EMA's with `| basis 8.03 (+0.7%) | bb 45S | len 10`. Olive line and **BS** marks. Three inputs and five plots, last: 73 inputs, 43 plots, 16 `alert()` calls. Server: stage `ema`, `emaByBasis()`, gate key `|bs`, Telegram headline BASIS, rows carry `basis` / `basis_pct` / `bb_len`. Dashboard: BASIS pill (`3m/45s·10`), its own thread. Replica `simulate_ema(src='bs')`. Not measured. Regression 681 checks. **Paste, recreate both alerts.** |
| 2026-11-18 | v43 | `97546dd` | **The 30s alert's year line was anchored months late since v28** (§19), found on the first run through TradingView's MCP (the operator connected it that day): the saved v42 on LXEO read 4.79 on a 1m chart and 3.64 on a 30s chart, where the year's VWAP is 4.86. On a 30s chart a timeframe's bars first requested after a `request.security_lower_tf()` call load only as deep as 100,000 30s bars would reach (833 hourly bars), and v28 had put its 30s-bar request above the year line's hourly one. In the stored rows the 30s alert's year line matched the 1m alert's on 92% of ticker-days until 10-28 and on 13% since, a median 22% lower; 1,383 rows from the 30s alert named the year line, 713 of them announced. **Fix:** the hourly anchors are the script's first request again (the VB's request shares their bars). No input, plot, message or rule changed; no Reset settings. `verify-tv-setups.ts` pins the order. Stored 30s rows from 10-29 until the new alerts keep the short line. **Paste, recreate both alerts.** |
| 2026-11-22 | v44 | `4e2a969` | Operator: "I think we should remove some of our experimental setups. Let's remove RSI Cross and Basis Cross. Pullback, VWAP + BB Cross, EMA Cross Over VWAP and it's Upper Band cross will be kept". **Removed** (§20): the RSI cross with its DIP (v32–v34) and the MACD cross after a DIP (v39), which hangs off the DIP; and the BASIS cross (v42). Script sections 3, 4c and 5, 19 inputs (73 → 54), 12 plots (43 → 31) and 5 `alert()` calls (16 → 11) are gone; `rsSym` and `rsChartSec`, which the EMA section uses, stay under their names. Server and dashboard: stages `rsi`, `dip`, `macd` and `basis` are gone (their messages get 400, saved switches are dropped, stored rows aren't listed). **Four defaults became the operator's live settings**, because the reset this version needs would otherwise undo them: VB candle 5m → 2m, VB band 45S → 30S, EMA candle 3m → 2m, the EMA cross's line Both → BB upper. Kept unchanged: PULLBACK, the VWAP + BB cross with its RETEST, the EMA cross with its filter and BOUNCE, the band's cross with the middle-line test. Compiled on TradingView through the MCP before the paste and compared with v43 bar by bar (§20.3). **Paste, Settings → Defaults → Reset settings, recreate both alerts.** |
| 2026-11-22 | v45 | `e1667a4` | Operator, after updating to v44, with TradingView's own BB (timeframe 15S, middle line only) on a 1m chart: "add own BollingerBand to Pullback section, with configurable timeframe, only basis row is enough … I'm going to experiment entering when price closes above it after the pullback". **The pullback's basis line** (§13.8): a white line, the SMA of the last 20 closes of 15-second bars (`pbBsOn`, `pbBsTf`, `pbBsLen`: the script's last three inputs, shown in the Pullback group; its last plot). From a lower-timeframe request, read at each chart bar's close, as TradingView's built-in does. A line only: no alert, no message field, nothing on the server or the dashboard but two sentences of help text. Measured the same day with our 20-second snapshots in the line's place (§13.9). Checked on TradingView before the paste: compiles; on a 30s chart all 31 plots v44 had are equal bar by bar, and the new line equals a 15s chart's SMA(20). **Paste and Save; no reset, and the alerts can stay as they are.** |
| 2026-11-24 | v46 | `06f2af2` | Operator: "add own BollingerBands basis row to the BB setups, as we did for Pullback", then, pointing at the "EMA cross over VWAP" settings: "I mean, bb basis for this bb setups of EMA Cross Over VWAP". **The band cross's basis line** (§18.8): the pullback's line again for the EMA cross setup — a teal line, the SMA of the last 20 closes of 15-second bars, with its own switch, timeframe and length (`bbBsOn`, `bbBsTf`, `bbBsLen`: the script's last three inputs, shown in the EMA cross over VWAP group; its last plot). A line only; not the band the cross itself uses, and not v42's removed BASIS cross. Checked on TradingView before the paste (§18.8). **Paste and Save; no reset, and the alerts can stay as they are.** |
| 2026-11-25 | v47 | `eaf4e33` | Operator, with v46's line at 1 minute / 15 closes and a MACD under a 1m chart, on moves of NIVF and APUS: "How can I catch such moves? … candle breaks the bb basis, the bb basis moving up, macd turned green, and price pulls back to bb basis line and bounces"; "The most important part is, bb basis goes down (usually big drop), and after that, it starts moving up"; after the measurement: "I want to experiment with it, let's build it. Make a seprate setup … with its own bb basis settings (macd usually standart)". **A fourth setup, TURN** (§21): on the basis's own candles (1m, SMA 15), after the basis fell at least 10% and turned up, a close above it, a low back at it within 10 candles, then a green close above it with the basis rising and the MACD green. Script section 8, thirteen inputs in their own group (last; 73), two plots (last; 35), one `alert()` (12), no request; message `TURN … | sma 15 … | fall …% | turn N | since N | green 1`. Server stage `turn` (own ⚙ switch, on by default; Momentum names; `tn_cap` 3), dashboard pill, `pinesim.simulate_turn`. Measured first (`research/ema-vwap/basis_bounce_study.py`): the fall is what counts, about 20 a day after a 10% fall, one in five reach +5%, about break-even — an experiment. **Paste, Save, recreate both alerts; no Reset settings.** |
| 2026-11-26 | v48 | `116a91f` | Operator, with a basis line at 1 minute / 15 closes on 1m charts of SVRE, ZNB, APUS and WHLR: "these moves are initial pop, and their first pullback to bb basis row … how to catch such pullbacks?"; then "I'm thinking how to catch them up, while the initial pop is moveing too fast"; to a two-step proposal (a heads-up, then the pullback's bounce as the entry): "yes, lets do that". **A fifth setup in two steps, POP and BACK** (§22): on the basis's own candles (1m, SMA 15), POP is the first candle of a run above the basis by which a high has reached 10% above it (a heads-up, no entry); BACK is the first pullback after it: a low back at the basis, then a green close above it with the basis rising and the MACD green, within 20 candles, with a stop under the pullback's low. Script section 9, twelve inputs in their own group (last; 85), three plots (last; 38), two `alert()` calls (14), no request; messages `POP … | sma 15 … | ran …% | pop N` and `BACK … | stop … | sma 15 … | ran …% | back N | since N | green 1`. Server stages `pop` and `back` (each its own ⚙ switch, on by default; Momentum names; `pp_cap` 3 each), dashboard pills sharing one thread, `pinesim.simulate_pop`. Measured first (`research/ema-vwap/pop_study.py`, `pop_back_study.py`): buying the pop's candle loses; at 10% about 35 POPs and 10 BACKs a day, the BACK about break-even (at 5% over a hundred POPs a day and worse BACKs) — an experiment. **Paste, Save, recreate both alerts; no Reset settings.** |
| 2026-11-26 | v49 | `9b13706` | Operator, with v48 on the chart and two POPs of RAYA (04:27 New York off a flat base with almost no volume: "suitable"; 11:10 at the end of a slow climb: "not"): "the rvol for that moment should be very high … the stocks which are almost without volume, suddenly started popping up. I think we should focus on only such moves". **The POP's volume test** (§22.8): the reading is the largest volume among the POP candle and the two candles before it ÷ the average of the 20 candles before those three; with the switch on a POP under the minimum (10) is weak (gray "pop", `| weak`, no `pop N`; stored, not announced) and so is its BACK ("bk"); both messages carry `| vol 34.5x` after `ran`. Two inputs (last; 87), two plots (last; 40), no new `alert()`, no request. Server: weak `pop` / `back` quiet and never capped, `vol_x` and `weak` on the rows; dashboard: no row, toast or sound for a weak one, the reading in the rows and a History column; `pinesim.simulate_pop` reads volume. Measured first (`pop_back_study.py` tables 3–6): among names already on the Momentum screen the reading does not sort the POPs; our bars have no pop out of a stock that was not yet moving, so the rows will say. **Paste, Save, recreate both alerts; no Reset settings.** |
| 2026-11-28 | v50 | `15ccdcb` | Operator, after the POPs' win rates were measured by the stock's RVol at their request (the highest RVol about 32–34% take-profits first against 20% for the lowest; yellow POPs on RVol 1m ≥ ~12,000% positive in both halves): "yes, add rvol to the POP alert", then "just add it, not a setting". **The stock's RVol in the POP's and the BACK's message** (§22.10): `| rvol1 48210 | rvol5 11975` after `vol`, in percent, computed in the script as `rvol.pine` does (the last minute's / 5 minutes' volume against the average regular-hours day of the chart's last 20 sessions). A reading only: no input (87), no rule, no request; two hidden plots (last; 42). Server fields `tv_rv1` / `tv_rv5`; the dashboard shows them. **Paste, Save, recreate both alerts; no Reset settings.** |
| 2026-12-04 | v57 | — | (v51–v56 are §22.12–§22.16.) Operator, on 1m charts of EVRL and INV: "the stock moves up towards the vwap (any vwap), touches it and falls back to bollinger bands basis and bounces"; after four rounds of lists: "can we add this new setup to our pine script? … just alert not an automation". **A new setup, TAP** (§23): on 1-minute candles read from inside the chart's, a VWAP line that stood over the price for 30 closes, a touch that closes under it, a pause over the Bollinger middle, the first green candle once the fall is 1.5% and a low is within 3% of the middle; sent from the 3-minute alert inside its candle; weak (quiet) under +20% on the day or $20K a minute; stage `tap`, its own ⚙ switch, announced off the Momentum list too; not traded by the helper. **Four setups switched off and out of the dialog** (§23.5: PULLBACK, the VWAP + BB cross, the EMA cross, TURN; 67 inputs → constants). Needs Reset settings once; three POP defaults became the operator's (3 / 0 / 10). |
| 2026-12-04 | v58 | — | Operator, with v57 pasted: "we should also remove or hide settings from Style tab?"; on EVRL: "I didn't see the TAP mark"; on POLA: "here, I think not very correct, maybe". **The switched-off setups' 35 plots are commented out** (§23.6), so the Style tab lists the twelve that run. **Two TAP defaults moved:** the line may have moved 2% in the 30 candles (1%: EVRL's year line was falling 1.7% and got no mark), and the fall must come within 2% of the Bollinger middle (3%: POLA was marked two minutes after the touch, before the fall was over). Measured on the same four days: the first hardly acts, the second is a little better at 2%. Needs Reset settings once more and the alert recreated. |
| 2026-12-06 | v59 | — | Operator, 12-05, on 3-minute charts of TWG: "price rallies through bb upper row then pulls back to its basis (or sometimes to vwap …) then rises up and breaks that upper row level … works well with session's top movers"; 12-06, of SXTP: "their first move by bb upper row is too weak". **A third running setup, BRK (§24)**, shown as BREAKOUT: a close over the Bollinger upper band (20, 2, EMA basis, the chart's 3-minute candles), a pullback to the basis (or the session VWAP between the two, or 5% off the push's high), then a trade over the push's high = the alert, inside the candle. Weak (gray, quiet) when the first push is under 10%, its biggest candle under 5x the 20 before, or the stock under +20% on the day. Stage `brk`, its own ⚙ switch, cap 3 a day, announced on or off the Momentum list; nothing trades it. Measured first (`band_break_study.py`): the break beat a random minute; the push test does not sort the breaks, it cuts 137 a day to about 20. 14 inputs and 3 plots, all last: **no Reset settings**; the alert is recreated. |
| 2026-12-09 | v60 | — | Operator: "I need to receive an alert when bb white label appeares, not only when brk". **LINE** (stage `line`), the BRK's heads-up: the moment a BRK's pullback is in and the push's high becomes the level to break (the chart's white line) the script sends `LINE …` with the BRK's readings (`top`, `push`, `pvol`, `pull` so far, `off`, `gain`), no `bars`, and `lines N`. Weak by the BRK's tests that are settled by then (the push's size and volume, the day's gain); a weak line is drawn **gray** and sent quietly. Own ⚙ switch (on), `TV_SETUP.ln_cap` 3, slug `tv_line`, on or off the Momentum list. One new input, the last (the switch); no new plot; no Reset settings; the alert is recreated. §24.6 |
| 2026-12-15 | v61 | — | Operator, trading the pullback by hand, with a 2-minute chart of GNLN whose white line began two candles before the low at the basis: "the marker should appear around 18:08 and around $1.80". **The LINE gets a mark of its own** (a white "LINE" label under the candle whose low brought the pullback in; gray "line" for a weak one) **and a pullback to the basis alone**: the script's last input, `brVwapOn` (on by default), takes the session VWAP out of the pullback's zone when off. One new input and two new plots, all last: **no Reset settings**; the alert is edited so that it runs v61. No message, server or dashboard change. §24.7. |
| 2026-12-15 | v62 | — | Operator, with v61's marks on GNLN 12-11: "it missed some marks? … around 18:46 and 02:32". The first was a setting (the script's copy of the band at length 20, their chart's at 15). The second was a pullback at 16:32 New York, after the hours BRK and LINE are sent in. **`brLateOn`**, the script's last input (off by default): on, BRK and its LINE are sent until 20:00 New York, not 16:00. One new input, the last; no new plot; **no Reset settings**; the alert is edited so that it runs v62. §24.8. |
| 2026-12-15 | v63 | — | Operator, with the LINE's mark beside a plain (SMA) Bollinger band on the chart, where it looked detached: "even I use EMA for bbs, but it would be nice if we add it". **`brMa`**, the script's last input ("EMA" by default, as before, or "SMA"): the basis of the BRK's band, so the script can judge the band a chart draws. One new input, the last; no new plot; **no Reset settings**; the alert is edited so that it runs v63. §24.9. |
| 2026-12-15 | v64 | — | Operator, with a 3-minute chart of GNLN 12-12 and three spots on it: "price is jumping from bottom bb line to upper line (sometime it slows down a little bit on the basis, then moves to upper line)", then "yes, let's build it" after the measurement. **JUMP** (stage `jump`, script section 12): on the chart's own candles, a low at the lower line of a Bollinger band of its own, then the first close back over its basis within 6 candles; sent at that close. Weak when the band is over 8% wide. Ten new inputs and two new plots, all last: **no Reset settings**; the alert is edited so that it runs v64. §25. |
| 2026-12-16 | v65 | — | Operator, after Option A calibration on 12 days (`NWGL`, `AUUD`, `ATPC`, `GMEX`, `DCX`): "let's build a new tv alert to catch such moves. Because, it's too hard for me too catch them, plus, place an order at ema level, when stock is moveing quickly". **PULL** (stage `pull`, script section 13): on the chart's own candles (1m default), after a close over the 20 EMA Bollinger upper band, the first candle that makes no new high and pulls back within `plNear` (`2.5%`) above the rising 20 EMA — sent **intrabar** (`alert.freq_once_per_bar`) with the exact `ema` level so the dashboard's **1-click `@ $X.XX` Limit @ EMA** button (`entry: "limit"` in `tools/tws-bridge`) can rest a GTD limit buy at the EMA before the touch. Quality gates mark thin (`<$1M` / 5m), sub-`$1`, flat-EMA (`<0.8%`), below-VWAP, low-gain (`<20%`), or falling-knife bars `\| weak` (gray, quiet). Thirteen new inputs and two new plots, all last: **no Reset settings**; edit the alert to run v65. §26. |
| 2026-12-17 | v66 | — | Tightened `PULL`'s front-side filter (section 13): added `plMaxOffHod` (`12.0%` max distance of 20 EMA below session high) and `plMaxPulls` (`2` strong PULLs/ticker/day) strictly last. Measured across 13 days: cuts 72% of noise (`295 → 82`), lifts same-bar net to `+0.81%` (both halves green) and turns 4/4 back-side losers gray. Zero new plots; **no Reset settings**; edit alert to v66. §26.5. |
| 2026-12-17 | v67 | — | Fixed `PULL` intrabar alert burn bug caught on `XPON`: gated `alert(plMsg(), alert.freq_once_per_bar)` with `not plWeak or barstate.isconfirmed` so strong cyan `PULL`s fire intrabar while `\| weak` waits for bar close without burning the bar's alert slot. Zero new inputs/plots; **no Reset settings**; edit alert to v67. §26.6. |
| 2026-12-21 | v68 | — | Operator, on 15m charts of `JUNS`, `OMSW`, `TKLF`, `WFF`: catch the 3rd 15m candle after 2 consecutive 15m candles touch & hold a rising 15m EMA 7, with an early heads-up before candle #2 closes, optional VWAP filter, sub-`$1` allowed (`t2MinPx = 0.0`), and Momentum-only delivery. **2T** (stage `t2`, script section 14): exact causal 15m bucket aggregator directly from chart bars (zero extra `request.*`), fires early heads-up at `t2EarlyMin = 12` (3 min before 15m close on the 1m watchlist alert) with live next-bar Projected EMA 7 (`proj`) and countdown (`rem Nm`), paints `2T` on both 1m and 15m charts, gated Momentum-only on server (`TV_SETUP.t2_cap = 2`, slug `tv_t2`). Also switched off & hid `TAP` (section 10), `BRK/LINE` (section 11) and `JUMP` (section 12) as constants + `// v68 (off):` plots (like v57–v58), leaving `POP + PULL + 2T` (53 inputs, 11 plots), and defaulted `ppTf` to `""` (Chart). **Needs Reset settings once** (inputs left the middle), then edit `"mVWAP-BB 1 min"` alert to v68. §27. |
| 2026-12-21 | v69 | — | Operator, reviewing v68's `2t` marks on `MYND` `15m` (`17:00` after the `16:45` POP breakout candle, and `19:15` after `18:45` broke below EMA 7 and `19:00` reclaimed from underneath): *"should we count such prev candles or not?"*. Tightened `2T`'s candle #1 rule (section 14): candle #1 now counts as touch #1 only when the prior 15m bar (`c0`, same day) already closed `>= fast EMA` (`t2PrevAbove`), `fast EMA > slow EMA` was already established on candle #1, and candle #1 **opened `>= fast EMA`** (`t2O >= t2EmaF1` — dipped from above rather than breaking up from underneath). Measured across 16 days: lifts front-side `2T` (`+20% / −8%`) from `PF 1.76` (`46.1%` WR, `+3.16%` avg) to `PF 1.94` (`49.1%` WR, `+3.72%` avg, `H1 +4.25% / H2 +2.97%`) and `+25% / −8%` to `PF 2.11` (`+4.56%` avg), while keeping `OMSW 17:45`, `WFF 20:00`, `JUNS` and stripping both `MYND` false marks. Zero new inputs, zero new plots, unchanged message format; **no Reset settings** (if already on v68) — edit alert to v69. §27.4. |
| 2026-12-21 | v70 | — | Full 16-day `2T` optimization + `15m EMA 7` vs `15m EMA 20` study (`2,619` stock-days): `15m EMA 7` crushed `15m EMA 20` (`PF 1.96–2.11`, green both halves vs `EMA 20` negative in H2 across both 1-touch and 2-touch). Added two optional `2T` quality inputs strictly last (`55` inputs total, `11` plots unchanged): **`t2FromHour`** (default `7` = `07:00 NY` / `17:00` Tashkent; `04:00–07:00 NY` went `0/6` on `$1M+` and `1/8` on `$250K+`; set `4` to allow early PM) and **`t2SlopeMax`** (default `5.0%` per 15m bar; parabolic `>= 5%` went `2/11`; set `0` for no cap). Failing either marks gray `2t` (`\| weak`, quiet, does not burn `t2MaxDay`). Also switched `2T` card `15m` / `@ 15m` buttons in `TvSetupsSidebar.tsx` to **`Follow ↑ = OFF`** (static `15m Proj EMA 7` beats `Follow ↑ ON` across every offset: `PF 2.69 / +$1,842` vs `1.98 / +$1,478`). **No Reset settings** (if already on v68/v69) — edit alert to v70. §27.5. |
| 2026-12-22 | v71 | — | Caught live on `KITT 23:15` and `MODD 01:30`: hours of flat/falling sideways chop (`15m EMA 7` flat on candle #1) followed by a single vertical `POP` candle #2 triggered green `2T` and immediately reversed. Added optional **`t2C1SlopeMin`** (default `1.0%`, strictly last — `56` inputs total, `11` plots unchanged; `0` = off): requires `15m EMA 7` to have **already risen `>= 1.0%` on candle #1** (`t2PrevSlope`), marking flat-chop breakouts gray `2t` (`\| weak`, quiet, doesn't burn `t2MaxDay`). Measured across 16 days (`t2MinUsd = 0`, `+25% / −8%`, static `Proj +0.5%`): flat candle #1 (`<0.5%`) was `PF 1.13` (`H2 −1.00%`), while `>= 1.0%` lifted `2T` to **`WR 56.7%`, `Avg +5.89%`, `PF 3.07`, `15/16` green days** (`H1 +7.71% / H2 +4.17%`). **No Reset settings** (if already on v68–v70) — edit alert to v71. §27.6. |
| 2026-12-22 | v72 | — | Operator, on `OMSW` 17:45, `JUNS` 19:45–20:00 and `WFF` 19:00 of 12-18, all gray: *"such clean moves should be caught, at least by manual trading, but automation should work as-is, with those rules"*. A 2T that is weak only for the shape of the run (the EMA rising 5%+ a candle, more than 18% below the high, or the price under the VWAP) is drawn **amber** and sent as `\| weak \| hand N \| why …`, stage `t2h`, **2T BY HAND**: its own ⚙ switch, a halfway limit on its card, never read by the automation. One input, last (`t2HandOn`, 57 in all), 11 plots unchanged, **no Reset settings** (§27.10). |

## 13. The PULLBACK setup (script v10, 2026-10-05)

### 13.1 The operator's definition

> Usually, when the chart rapidly moves up (after the session start, when news
> comes out, or when it just starts moving fast), at some point it starts moving
> down, and when it reaches the VWAP it bounces. The first bounce after the first
> big move is the more attractive one.

The line is usually the month VWAP, and the session VWAP works well too ("I
noticed the monthly line works very often"). Asked for the details on
2026-10-05:
- **Alert** when price comes back down to about 5% above the line, "so I can be ready".
- **Exit** when the setup breaks, i.e. price crosses down through the line.
- **Either line**, session or month.

The operator's examples (screenshots):

| Ticker | Chart | Line | What happened (ET) |
|---|---|---|---|
| SAIQ | 10-05, 1m | session | 4.13 → 6.93 at the 04:00 open, back to the line at 04:09 (5.98, −2.8%), sat on it ~8 min, then 16.16 by 04:37 |
| SDEV | 10-02, 2m | session | 5.03 → 7.05 after the open, faded to the line by ~12:10, sat on it (as low as −2%) until 13:20, then 7.15 at 14:30 and 8.37 after hours |
| VEEA | 09-14/15, 5m | month | ran ~1.9 → 4.2 after hours on 09-14, pulled back to the month line (~3.4) in the 09-15 pre-market, then ran to 7.3 |

### 13.2 Design

- **The same script, not a second one.** Premium has two watchlist-alert slots,
  and the 1m and 2m alerts use both. The script carries both setups, so the same
  two alerts deliver both. The setups share the gainer filter, the alert window
  and the message fields; each line has its own state.
- **It's the reclaim setup's mirror image.** The reclaim setup buys a base
  under the month line. The pullback buys a return to a line from above. v4
  stopped the reclaim setup from firing on "a spike falling back to the line"
  (AMOD 09-01); that case is this setup.
- **Three lines since v14.** v14 added the year line after the operator's MI
  example (10-05, 12:40 ET: after a run to 6.6, price pulled back to the year
  line at ~5.2 while the session and month lines sat ~13% lower, then ran to
  10). Switches: `pbSession` / `pbMonth` / `pbYear`, all on.
- **Two lines (v10–v13).** The session line is TradingView's VWAP with anchor Session
  (`ta.vwap(hlc3, timeframe.change("D"))`; it resets at 04:00 ET on an Extended
  chart), plotted purple. The month line is the existing yellow one. When both
  fire the same event on one bar (early in a month they sit close together),
  the message says `line both`.
- **The outcome is a message too.** BROKEN and HELD come from TradingView,
  because we can't compute the month line ourselves (§13.5). That makes the
  month-line version gradable from its own messages.
- **Delivery.**
  - A PULLBACK is treated like the other stages: on our Momentum list → ⭐ and a
    buzzing push; off the list → a silent message and a dimmed row.
  - BROKEN and HELD are quiet since 2026-10-05 (§7.2): stored for grading and
    shown in the sidebar, never announced. Before that they were silent
    messages and short toasts.
  - On the dashboard, a PULLBACK on a Momentum name plays the READY triple tone.
  - Mutes: `ALERTS_DISABLED` `tv_pullback` (or `tv_setup` for all 📐);
    `tv_broken` / `tv_held` only matter if those stages are switched on in ⚙.
  - The 📐 sidebar shows one row per ticker, with its current stage carrying
    the line (S purple / M yellow / S+M) and the touch number.

### 13.3 The rules and inputs (group "Pullback to VWAP (v10)")

Each line keeps its own state, reset every day.

1. **Armed** by a bar high at least *arm* % above the line (gainers only, the
   same filter as the reclaim setup).
2. **PULLBACK** on a *later* bar whose close is within *near* % above the line
   and not more than *break* % under it. A close below that while armed is a
   "through": the touch counts, but no message is sent.
   - **v24 trial, month and year lines only** (`pbLowMY`, on): the bar's *low*
     within *near* % is enough, as long as the close holds at or above the line.
     The operator asked for it after RBNE 10-21 04:10 ET (the low tagged the
     month line's band, ~1.20 over ~1.17, the close stayed 7–8% above, then
     +60%). On the session line this lost 0.3–0.9 points a trade over four
     months (§13.5), so the session line keeps the close rule. Month and year can
     only be graded live: such a PULLBACK's message shows its close more than
     *near* % above the line (`px_pct` / `ypx_pct` > 5).
3. While a pullback is open:
   - **BROKEN** on a close more than *break* % under the line;
   - **HELD** on a high *held* % above the PULLBACK close;
   - after *timeout* bars with neither, it is dropped silently.
4. **Re-arming** needs a new bar high at least *arm* % above the line.

| Input | Default | Where it came from |
|---|---|---|
| Pullback setup on | on | |
| Lines | Both | the operator: "either" |
| Armed: a bar high at least % above the line | 15 | the study: 10% adds noise (touch-1 win 22% vs 26%); 20–50% doesn't improve the P&L |
| PULLBACK: a close back within % above the line | 5 | the operator |
| BROKEN: a close at least % under the line | 0 | the operator's exit ("crosses down"); a looser rule wins more often but loses more (§13.5) |
| HELD: price runs % above the PULLBACK close | 10 | the study's win label; it only closes the setup for grading |
| Script cap: stop a line after N failed pullbacks a day (`pbMax`) | 0 | v16: 0 = no cap in the script; the dashboard applies it (`TV_SETUP.pb_cap` 2 failures, quiet past it unless the ticker is B+ or better on Momentum, §7.2). v15 used 2 here (BROKEN and straight-through count, holds don't); v10–v14 counted every touch, which cut off MI's year line on 10-05 after two pullbacks that both HELD. See §13.5 |
| Chart: pullbacks after N failed ones are drawn gray (`pbCapMark`) | 2 | v16, chart only: the dashboard's cap, so you can see which pullbacks only ping for a B+-or-better Momentum name |
| Stop watching a pullback after N bars | 60 | the study's horizon |

### 13.4 The message

```
PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | fails 0 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1
BROKEN SAIQ 5.98 | sVWAP 6.15 (-2.8%) | mVWAP 4.1 (+45.9%) | line session | touch 2 | day high +336% | tf 1
HELD VEEA 3.75 | sVWAP 3.9 (-3.8%) | mVWAP 3.41 (+10.0%) | line month | touch 1 | day high +98% | tf 2
```

- `sVWAP` / `mVWAP`: each line and the close's distance from it.
- `line`: session, month, or both.
- `touch`: the touches to that line today, this one included.
- `fails` (v16, PULLBACK only): failed pullbacks (BROKEN or straight through) on the line before this one — the lowest of the lines named. The server's cap reads it.
- `peak` (PULLBACK only): the highest bar high above the line since arming, %.

The rest is the same as the reclaim setup's message (§5.6). The server stores
each of these as `svwap`, `spx_pct`, `line`, `touch` and `peak_pct` on the
`tier_events` row (tier `alert`, event `tv_setup`, stage `pullback` / `broken` /
`held`).

### 13.5 What our data says — the session line, 2026-06-12 → 10-05

`apps/api/scripts/research/vwap-pullback/` (README there) runs the script's own
state machine (`pinesim.PullbackLine`) on 1m bars built from our 20s snapshots.
The line is the poller's stored session VWAP, within ~1% of TradingView's on
SAIQ and SDEV on 10-05.

**The month line can't be measured from our data.** We only see a ticker while
it is up 20%+, and the month line includes all the volume we never saw. Against
TradingView's own month VWAP (every 📐 signal carries it), a rebuild from our
rows landed within 3% for half the names (CYCU 0.2%, MYND 1%, PMAX 1%, AIXI 2%,
VEEA 2.5%). The rest were 6–37% off (GNS, NIVF, FRGT, SAIQ −13%, LGHL +37%; RETO
had a reverse split). So the month-line version — the operator's favorite — is
graded live (§13.6).

The session line: 18,335 ticker-days, 1,883 setups (416 straight through the
line). "Win" = +10% before a close under the line.

| | alerts | win | broke | P&L: exit on a 1m close under the line, +10% target | P&L: stop 0.5% under the line, +10% / +20% / no target |
|---|---:|---:|---:|---:|---|
| touch 1 | 842 | 26.4% | 64.8% | −0.94% | −0.24% / −0.22% / −0.37% |
| touch 2 | 346 | 29.8% | 62.1% | −0.21% | +0.38% / +0.29% / +0.31% |
| touch 3+ | 279 | 25.8% | 62.7% | −0.87% | −0.15% / −0.68% / −1.18% |
| any close within 5% above the line | 60,683 | 4.8% | 50.8% | −0.55% | −0.34% / −0.34% / −0.32% |

- **A useful heads-up, not a mechanical edge.** Alerts reach +10% 5–6× as often
  as an ordinary moment near the line, but the average trade is about
  break-even. The operator's read of the tape at the line is what has to add
  the edge.
- **"The first touch is best" doesn't hold here.** Touch 2 did as well or
  better. Touch 3+ was the weakest, hence 2 per line per day.
- **The cap was checked again after shipping** (10-05, after SAIQ's early chop
  used up both of its session-line touches before a winning 05:34 pullback).
  Two alternatives were tried: not counting closes straight through the line,
  and allowing up to 4 alerts per line. Together they add ~3 alerts a day, and
  those averaged −0.45% per trade (stop, +10%; −1.59% with no target). v10's
  rule (2 touches, throughs counted, 14.5 alerts a day) did as well as or
  better than every alternative, so it stays.
- **What the daily cap should count (v15).** The same data, all alerts per rule:

  | cap per line per day | alerts/day | avg, stop +10% | avg, stop no target | avg, close-exit +10% |
  |---|---:|---:|---:|---:|
  | 2 touches (v10–v14) | 14.5 | −0.06% | −0.17% | −0.73% |
  | **2 failures (v15)** | 16.3 | **+0.00%** | **−0.15%** | **−0.68%** |
  | 3 failures | 17.3 | −0.01% | −0.26% | −0.71% |
  | no cap | 17.9 | −0.08% | −0.36% | −0.76% |

  Counting failures is at least as good on every exit rule, for ~2 more alerts
  a day. The replica's `cap_on` and the study's `--cap` / `--cap-on` reproduce it.
- **Exit with a stop just under the line**, not on a 1m close under it. That
  was worth about 0.7 points per trade (touch 1: −0.94% → −0.24%), because a
  breaking bar often closes far under the line.
- **A looser break rule doesn't help.** A close 1–5% under the line raises the
  win rate to 33%, but the losses grow more (touch 1: −0.94% → −1.40%).
- **It has been improving month by month** (touch 1, stop, +10%): June −0.90%,
  July −0.73%, August −0.50%, September +0.64%, October +2.85% (n 24). The
  operator's recent experience matches the recent months.
- **Time of day** (touch 1, stop, +10%): 04:00–07:00 was the worst
  (−1.07%, n 129), 07:00–09:30 flat (+0.02%, or +1.81% with no target),
  12:00–16:00 +0.61%.
- Weaker hints (n 50–200): a pullback taking 10–30 min beat a drop of under
  3 min (−0.07% vs −1.79%), and a light pullback beat a heavy one (−0.08% vs
  −1.12%). Runners and fresh names performed the same.
- **Volume.** 16–21 session-line PULLBACKs per day on names on our screen
  (median 16; 13–17 for touches 1–2). Month-line alerts come on top of that.

### 13.6 Grading (~2026-10-19)

Two weeks of live messages give both lines, with TradingView's own outcome
messages:

```sql
SELECT meta->>'line' AS line, (meta->>'touch')::int AS touch, meta->>'tf' AS tf,
       count(*) FILTER (WHERE meta->>'stage' = 'pullback') AS pullbacks,
       count(*) FILTER (WHERE meta->>'stage' = 'held')     AS held,
       count(*) FILTER (WHERE meta->>'stage' = 'broken')   AS broken
FROM tier_events
WHERE tier = 'alert' AND event = 'tv_setup' AND meta->>'stage' IN ('pullback', 'held', 'broken')
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
```

- The outcome arrives per timeframe. Pair each PULLBACK with the first BROKEN
  or HELD for the same ticker, line and touch.
- **Month line vs session line** is the main question: the operator's
  experience says the month line works more often.
- Split by time of day (pre-market was the weak spot), by touch, by
  on/off Momentum, and by `peak`.
- For on-screen names, check the stop-vs-close exit on live data with our
  snapshots.
- Ask for the operator's IBKR `.tlg`: their discretionary entries at the line
  are what this setup lives on.

**Graded 2026-10-18 on 10 sessions: §9.1.** The month line held 26% vs the
session line's 28%. Touch 3+ was the best touch, 07:00–12:00 ET was the
weakest window, and a stop just under the line beat the close exit by ~0.5
points a trade.

**The v24 trial (month and year lines, the touch on the low), graded with the
rest ~11-01:** split month- and year-line PULLBACKs by whether the close was
inside the 5% band (`px_pct` / `ypx_pct` ≤ 5, the old rule) or only the low
reached it (> 5, the trial's additions). Keep the trial if those additions hold
as well as the rest with a stop under the line; switch `pbLowMY` off (the
default, in a new version) if they don't.

### 13.7 Replay and changes

`pinesim.PullbackLine` and `simulate_pullback()` mirror the script's
`PbLine.step` bar for bar. `python3 pinesim.py` runs `selftest_pullback()`, a
synthetic path through PULLBACK → HELD → PULLBACK → BROKEN → through → the
daily cap. The study imports the same class, so a logic change goes into the
`.pine` file and `PullbackLine` together (§10). Then rerun the self-test, the
study and `verify-tv-setups.ts`.

**The touch on the bar's low (measured 2026-10-21, not adopted).** The
operator asked whether the PULLBACK should check the candle's low instead of
its close. On 06-12 → 10-20 (`study.py --touch low`) it adds about 2 alerts a
day and lifts the first touch's +10% rate from 26.0% to 28.7%. But every touch
averages 0.3–0.9 points worse with a stop under the line (touch 2: +0.48% →
−0.41%): the new alerts are wicks that closed well above the zone, so the stop
is far away. A limit just over the line after the alert, filled about a
quarter of the time, did better in both versions (`research/vwap-pullback/README.md`).

### 13.8 The pullback's basis line (script v45, 2026-11-22)

**The ask.** With TradingView's own Bollinger Bands on a 1m chart of VWAV, its timeframe set to
15 seconds and only the middle line shown: "add own BollingerBand to Pullback section, with
configurable timeframe, only basis row is enough, something like this. I'm going to experiment
entering when price closes above it after the pullback."

**What it is.** A line on the chart and nothing else: the basis (middle line) of a Bollinger
Band, which is the simple average of the last N closes of the band's timeframe. The band's
StdDev doesn't move the basis, so there is no StdDev input. No alert, no marker, no message
field, no row on the dashboard, so the alerts don't have to be recreated for it.

| Input (group "Pullback to VWAP", the script's last three) | Default |
|---|---|
| Pullback basis line (v45) | on |
| Pullback basis: its band's timeframe | 15S |
| Pullback basis: its band's length (the closes it averages) | 20 |

Drawn white, while the Pullback setup and its own switch are on ("Pullback basis (v45)", the
script's last plot). The inputs are declared last in the code, because TradingView keeps saved
values by position, and carry the Pullback group's name, so the settings window shows them at
the end of that group. No Reset settings.

**How it is built** (script section 6). The value is the SMA on the band's own timeframe, read
at each chart bar's close, which is what TradingView's built-in draws when its timeframe is set
under the chart's:

- band timeframe under the chart's (15S on a 1m, 2m or 30s chart): a
  `request.security_lower_tf(…, ta.sma(close, N))`, taking the value at the last 15s bar inside
  the chart bar; a chart bar with no bar inside keeps the line where it was;
- the same timeframe: the chart's own SMA (the same request returns it);
- band timeframe above the chart's (a 1m basis on a 30s chart): a plain `request.security`.

Both requests come after the hourly anchors and need 20 bars, so §19's limit doesn't matter to
them. On the alerts' 30s chart the line costs one more lower-timeframe request and changes
nothing else (the check below).

**Checked on TradingView before the paste** (through the MCP, §19.4; NASDAQ:VWAV, a 30s chart,
1,000 bars to 11-20; its runs are regular session only):

- v45 compiles: no errors, the same six cosmetic warnings, 57 inputs and 32 plots, the three new
  inputs and the new plot last.
- Against v44 (the operator's saved script): all 31 plots v44 has are equal on every bar, the
  year line among them.
- The new line against a separate two-line script on a 15s chart (`ta.sma(close, 20)`): equal on
  all 620 30s bars the two runs share. Each 30s bar shows the 15s chart's value at the last 15s
  bar inside it.

Not checked there: a pre-market bar (the MCP runs regular hours only) and a 1m or 2m chart (the
same request with four or eight bars inside each chart bar).

**Not built.** The entry itself (after a PULLBACK, the first close above this line) is the
operator's experiment on the chart; §13.9 measures it. If it is wanted as an alert it can follow
PULLBACK the way RETEST follows CROSS, and be graded from its rows.

### 13.9 The basis line as an entry rule, measured (2026-11-22)

The operator, the same day, with VWAV charts: measure the PULLBACKs where the basis is going
down when the PULLBACK fires and a candle then closes above it; not those where no candle can
close above it; and not those where the basis is going up at the PULLBACK ("such setups often
drop"), unless one waits for the drop, the return, and a break of the PULLBACK candle. "With
measuring I mean the setup went +10% or not."

`research/vwap-pullback/basis_study.py` (its README has the full table). We have no 15-second
bars, so the basis there is the mean of our own ~20-second price snapshots over the last five
minutes; session line only; 08-14 → 11-21, 1,303 PULLBACKs, split at 10-09 (in sample / out).

| | reach +10% | avg P&L |
|---|---:|---:|
| every PULLBACK, bought at its close | 29.3% / 24.6% | −0.32% / −1.19% |
| basis going down at the PULLBACK (78%) | 30.8% / 27.9% | +0.13% / −0.38% |
| basis going up at the PULLBACK (22%) | 25.8% / 17.6% | −1.87% / −3.46% |
| basis down, no candle closes above the basis (a third) | 1.1% / 1.5% | −4.97% / −5.59% |
| basis down, a candle does (two thirds): bought at the PULLBACK's close | 44.8% / 41.3% | +2.54% / +2.27% |
| …bought at that close above the basis, +10% from there | 28.2% / 27.7% | −1.58% / −1.68% |
| basis up: the drop, then the break of the PULLBACK candle (48 / 42 trades) | 52.1% / 33.3% | +0.06% / −3.65% |

- The operator's two observations hold in both halves: a rising basis at the alert is the
  worse PULLBACK (the line breaks 73–79% of the time against 59–61%), and one that never gets a
  close above the basis fails.
- The close above the basis is a confirmation, not a better price: it comes a median 3.0% / 3.6%
  above the PULLBACK's close, +10% from there is no likelier than from the PULLBACK's close, and
  a break costs more.
- The break of the PULLBACK candle after a basis-up PULLBACK: too few trades, and the halves
  disagree.

Nothing built from it yet. What it supports is a mark on (or a quiet announcement of) a
PULLBACK whose basis is rising, which the script can compute from the line it already draws.

## 14. The BB breakout (script v17, 2026-10-18)

> **Removed in script v27 (2026-10-28)**, with its dashboard list, alarm and
> `GET /api/screener/breakouts`. Its rows (`tier_events` event `tv_breakout`) stay.

### 14.1 The operator's definition

Five charts from the 10-15/10-16 sessions: NWGL, HODO, XLAB, SGRX, XXII. The
chart is 1m, with a Bollinger Band (20, SMA, 2.0) computed on **30s** bars. They
chose 30s because "the 1m upper row crosses the 1m chart too often". The setup:
"breakouts, when candle crosses over the bb upper row and the next candle
crosses prev candle high". They also asked for "some signal when first candle
touches … so I'd be prepared for the BREAKOUT". Their MACD is 30s 4/26/10.

### 14.2 What our data says (research/bb-breakout, 20 sessions, measured before building)

The replica uses Yahoo 1m bars and a 1m BB(10) in place of the 30s band, since
we have no 30s data.
- **The raw rule is about break-even at ~440 trades a day** on +20% names.
- **MACD filters nothing:** it was positive and rising on 99.7% of breakouts.
- **Hot names move more, in both directions:** A+, 10–50% over sVWAP, a big run.
- **The best exit is the first close back under the band.**
- **A gate** (on Momentum, and A+ or 10–50% over sVWAP) gives ~37 trades a day at
  +0.77%. But the median trade loses, and 0.5% slippage each way turns it
  negative.

So the operator chose **store and grade only**: every signal is kept and shown,
and none pings.

### 14.3 The rules (group "BB breakout (v17)")

| Stage | When | Message extras |
|---|---|---|
| TOUCH | A bar inside a 1m candle (the half-minute on 30s bars) whose candle high so far reaches the upper band. The last 1m close must be under its band. Once per minute | `upper` |
| BREAKOUT | The bar that closes the 1m candle closes above the band, and the close before it didn't | `upper`, `trigger` = candle high + 1 tick, `stop` = candle low, `vol` = candle volume ÷ the last 20 candles |
| TRIGGERED | A bar of the next 1m candle trades at or over `trigger`, seen at its 30s close. If the candle passes without it (or has no trades), the breakout ends silently | `upper`, `trigger`, `stop` |
| BREAKOUT, **early** (v20) | The first candle of the day whose day high reaches +10% (`boEarlyGain`, vs the prior regular close), in regular hours, closing above the band, with candle volume ≥ 2× its last 20 (`boEarlyVol`). No +20% filter, no fresh-cross test; at most one a day. Its TRIGGERED skips the +20% filter too | `early +10%`, plus everything a BREAKOUT carries |

- **Candles** are clock minutes built from the chart's bars.
- **The band** is the chart's own: `boLen` 20, `boMult` 2.0.
- **Sends only on the `boTf` timeframe** ("Alerts from", 30S). The 1m alert
  stays silent. Setting it to 1 would send from the 1m alert instead, with
  TOUCH and BREAKOUT arriving together at the 1m close.
- **Where it draws** (v18): the band in fuchsia, with TOUCH dots, BO labels and
  TRIGGERED triangles.
  - On the band's own chart (`boBandTf`, 30S): from its own bars.
  - On a 1m chart: from the 30s bars inside each candle
    (`request.security_lower_tf`), under the same rules. TOUCH is any 30s bar
    before the candle's last that reaches the band. When TOUCH and BREAKOUT
    land on one 1m bar, the chart shows the BREAKOUT.
  - Other timeframes draw nothing.
  - The 30s request is only made when a 1m chart draws or sends. If the 1m
    watchlist alert ever errors or times out, create it with **Draw** unticked;
    it doesn't need the band.
- **Strong or weak** (v19): every signal says how the band moved over the last
  5 candles (`slope`) and how far the close is under the day's high
  (`off high`).
  - Strong = the band not falling (`boStrSlope` 0) and the close within 10% of
    the high (`boStrOff`).
  - Weak signals are drawn gray. The server applies the same test with its own
    knobs (`TV_SETUP.bo_strong_slope` / `bo_strong_off`), so the dashboard can
    be retuned without a new script.
  - A TRIGGERED repeats its BREAKOUT's context.
  - On a 1m chart a TOUCH's context is judged at the minute's close, on the 30s
    alert at the half-minute, so the two can differ for TOUCH only.
- **A minute whose closing 30s bar had no trades** (thin names) is closed on its
  last bar when the next minute starts (v18). It gets no BREAKOUT from the 30s
  alert, while a 1m chart can show one for it.
- **Today's gainers only:** day high ≥ `boMinGain` (+20%), or the after-hours
  move. No 3-session runner look-back. The study's universe was today's +20%
  names.
- Inside the alert window, like the other setups.

### 14.4 The message

```
TOUCH NWGL 0.1302 | upper 0.1305 (-0.2%) | sVWAP 0.1101 (+18.3%) | day high +45% | run30 +31% | tf 30S
BREAKOUT XLAB 2.38 | upper 2.33 (+2.1%) | trigger 2.41 | stop 2.25 | sVWAP 2.01 (+18.4%) | day high +90% | vol 3.2x | run30 +17% | slope +4.1% | off high -1.2% | tf 30S
TRIGGERED XLAB 2.42 | upper 2.35 (+3.0%) | trigger 2.41 | stop 2.25 | sVWAP 2.02 (+19.8%) | day high +92% | run30 +19% | tf 30S
```

- `run30` is the close against the lowest low of the last 30 minutes.
- `slope` and `off high` (v19) are the strong/weak context, on every message
  from v19 on.
- `early +10%` (v20) marks an early BREAKOUT and its TRIGGERED:
  `BREAKOUT WORX 1.5 | upper 1.44 (+4.2%) | trigger 1.53 | stop 1.39 | sVWAP 1.41 (+6.4%) | day high +10% | vol 6.1x | run30 +9% | early +10% | slope +2.0% | off high -1.3% | tf 30S`.
- The parser (`parseTvMessage`) reads `upper`, `trigger`, `stop`, `run30`,
  `slope` and `off high`. `verify-tv-setups.ts` pins both sides.

### 14.5 Our side

- **Gate:** the stages are in `BREAKOUT_STAGES`. Only a re-delivery within 20 s
  is dropped (`TV_SETUP.bo_dup_sec`), because a choppy name can TOUCH twice in
  two minutes. Everything else is stored quietly. They aren't in the ⚙ stage
  menu, because announcing them would be a code change.
- **Storage:** `poller.deliverTvBreakout` writes a `tier_events` row (tier
  `alert`, event `tv_breakout`; the meta is `TvBreakoutEvent`, with our grade,
  change and on-screen at that moment). It also pushes an SSE `breakout` event.
  No Telegram, no toast or sound, no `payload.alerts` entry.
- **Reading:** `GET /api/screener/breakouts[?day=]`, newest first.
  `GET /api/screener/alerts` leaves these rows out, so its 3,000-row cap stays
  for the VWAP setups.
- **Sidebar:** the ⚡ BB BREAKOUTS list at the top of the 📐 sidebar, one row per
  ticker while live:
  - TOUCH 2 min, BREAKOUT 5 min (marked "✗ no trigger" once its trigger
    candle passed), TRIGGERED 15 min — lengthened 10-19 after the operator
    missed a BO on the list;
  - 🔥 = the study's gate (on Momentum and A+, or 10–50% over sVWAP) and, since
    v19, strong; sorted first;
  - weak ones (v19) are dimmed and say why ("weak: band −4.2%, −12% off high");
  - **newest first** (since 10-20; it had sorted 🔥 and strong first, so a new gray
    BO landed mid-list and the operator couldn't find the row behind the alarm).
    A row whose signal is under 20 s old is lit amber, and so is a 📐 VWAP row
    that just rang;
  - hidden tickers are skipped.
- **Dashboard alarm** (2026-10-19, operator: "I should get notified at least in
  the dashboard when BO fires, I usually get late to react when I get the
  triangle"):
  - `BreakoutAlerts` rings at the BREAKOUT (the 1m close), not the TRIGGERED.
    It plays a distinct sound (high double tap and a rise), opens a 60 s toast
    ("⚡ BREAKOUT XLAB — buy > $2.90 · stop $2.74 (−5.5%) · strong · ⭐ on
    Momentum…") and sends a browser notification.
  - Which ones ring is a per-device level in the header ⚙ (`useBreakoutAlarm`):
    off, 🔥 only, strong on Momentum, **all on Momentum** (default since 10-19,
    operator: "I'd like to get grey BOs as well"), or all. A **Test** button
    next to it plays the alarm and says when Alerts is OFF.
  - It follows Alerts ON/OFF and the hidden tickers.
  - Early BOs (v20) ring at every level except Off, with an orange edge. They
    fire before a name is a +20% gainer, and often before it's on Momentum.
  - A BO that reaches the list more than 90 s late (a reconnect) doesn't ring.
  - Telegram stays off: the server still never announces breakouts.
  - Rate on 10-19, 04:00–06:06 ET: 45 BOs, 34 on Momentum, 5 strong on
    Momentum, 2 🔥. Expect several times that after the open.
- **History:** History → 📐 Setups → ⚡ Breakouts shows one row per BREAKOUT,
  with its TOUCH and TRIGGERED and (v19) a strong/weak Context column. The
  header counts strong and weak breakouts and how many of each triggered.

### 14.6 Grading (~2026-11-01)

`grade_live.py` reads `tv_setup` rows. The breakout grading needs an
`export-live.sql` variant for `tv_breakout` and the study's measures:
- the trigger rate;
- +10% before the stop;
- the band exit;
- the 🔥 gate against the rest.

It runs on TradingView's own 30s band and pre-market volume, which also checks
the 1m BB(10) stand-in. Then ask the operator whether to ping the 🔥 ones.

**Grade the early BO (v20) separately.** The study expects +0.29% a trade at
~8 a day, both halves positive but thin.

**Also test at that grading** (from the operator's 10-19 charts, checked on the
20-session study first):
- **"Late" breakouts** after a 20–40% run in 30 min (`run30`). XLAB's 13:28 and
  14:13 strong breakouts both failed. In the study this group did −0.42% a
  trade (negative in both halves), but ≥40% did +2.58%. That's not monotonic,
  so there's no rule yet.
- **Not worth re-testing without new data:**
  - A tight base before the break: tightest bases were the *worst*, −0.07%.
  - Loosening the slope cut to −0.5%: strong drops from +0.41% to +0.35%; the
    −0.5…0% band did −0.16%.
  - Price level as a spread proxy: no separation.


## 15. Companion: the RVol indicator (`apps/web/src/tv/rvol.pine`, v2, 2026-10-19)

The operator asked for "a rvol indicator pine script as well, maybe it would
help some confirmations". It's a display indicator in its own pane, with no
webhook, so it doesn't use a watchlist alert. Copy it from the 📐 sidebar's
⋯ → **Copy RVol script**.

**The same definitions as the Momentum table** (`poller.ts`), so the numbers
read the same:
- **RVol 5m** = volume over the last 5 minutes ÷ (average daily volume ÷ 78) ×
  100%. Drawn as columns.
- **RVol 1m** = the last minute's volume ÷ (average daily volume ÷ 390) × 100%.
  Drawn as a line.
- **RVol Day** = today's volume, pre-market included, ÷ the average daily
  volume, as ×.
- **The average daily volume (v2) comes from the chart's own intraday bars:**
  each past session's regular-hours volume, averaged over the last 20 loaded
  sessions, up to yesterday.
  - Why: v1 used daily bars, and the operator's TradingView live feed is
    partial. On 10-19 the intraday volume was 10–18% of the full market (Cboe
    only, no exchange real-time data). Against the dashboard at the same
    moments, TCRT read RVol 5m 302% vs 3,558%, Day 0.12× vs 1.19×, and AAME
    read Day 28× vs 175×.
  - Daily bars are often the full count, so v1's live-vs-daily ratio read
    6–12× low. XLAB looked right only because its TradingView daily average
    was low too (547K vs Finviz's 3.18M).
  - Taking both sides from the same feed cancels that.
  - The table's **Feed** line shows the last session's chart volume as a share
    of its daily bar: about 100% means a full feed, about 15% a partial one.
  - 20 sessions is what a 1m chart loads; Finviz averages about 63. So on a
    name with recent huge days, it reads somewhat lower.
  - With fewer than 3 sessions loaded, it falls back to the daily bars.
- **On the live bar (v2)**, RVol 1m and 5m are the trailing 60 s / 5 min: the
  part of the oldest bar still inside the window is blended in. In v1, RVol 1m
  fell to about 0 at the start of every minute (TCRT 14% with 55 s left).
- **Colours are the dashboard's.**
  - Green from 1,000%; gold from 10,000% (5m) or 15,000% (1m).
  - Red 1m when it's hot (≥1,000%) while the day change fell 2+ points over
    that minute: sell-side volume.
- **Markers** (inputs), from the 2026-06-12 RVol study:
  - ▲ burst: 1m ≥ 4,000% and 5m ≥ 5,000%, the Heat burst bonus.
  - ● drying up: 1m under half of 5m on a name with 5m ≥ 3,000%. In the study,
    35.8% went on, against 47.8%. It's an exit tell.
  - Both are also offered as optional single-chart `alertcondition`s.
- **The table** (top right) shows the last values plus "Bar vol" (this bar
  against the last 20 bars: the GO-strength and breakout volume check) and the
  average daily volume.
- **Charts:** 1m and seconds charts. RVol 1m needs a chart that divides a
  minute, RVol 5m one that divides 5 minutes. Set the pane's scale to
  Logarithmic, since values run from tens to millions of percent.

**What our data says about volume as confirmation:** it's direction-blind.
- Hot volume made moves bigger both ways in the GO strength check (§9.1) and
  in the breakout study (research/bb-breakout).
- The best-measured uses are the 1m+5m burst pair as "where the action is" and
  the drying-up tell as an exit assist, not volume as an entry filter.

### 15b. Companion: volume delta from seconds (`apps/web/src/tv/volume-delta-seconds.pine`, v2, 2026-12-06)

A second small indicator beside the RVol one, for the operator's eyes only (no alert, no message, nothing on the
server). TradingView's own Cumulative Volume Delta reads a 3-minute candle from the one-minute candles inside it on the
operator's plan; its only finer setting, "Tick-based calculation", belongs to another plan. This one reads the candle
from slices of seconds (`sliceTf`, 5S by default, 1S the finest): each slice counts whole as bought when it closed over
its open and as sold when it closed under it, a slice that closed where it opened by its close against the slice before.
One candle a chart candle in a pane of its own, from zero to the delta, the wicks the running delta's extremes; a red
delta at least 2 times the average size of the ten before it is drawn bright (the watch candle of
`research/ema-vwap/pop_cvd_study.py`). Finer slices cover fewer chart candles back (TradingView reads a limited number
of them). It still does not know which side of the bid and ask a trade hit: that is TradingView's tick-based mode, or
TWS's tick-by-tick data. Compiled on TradingView (valid, no warnings); not replicated in `pinesim`, not measured: the
study's numbers are for the one-minute version.

**v2 (the same day): Bar Replay.** In Replay TradingView builds the chart's candle step by step but hands a script
all the seconds of that candle at once, so v1 drew the finished candle's delta from the candle's first second (the
operator saw a delta of −127K under a candle that had traded 27K). v2's last input, on by default, counts the slices
only until their volume reaches the chart candle's own volume so far; live and finished candles are unchanged.
Compiled on TradingView; the operator pasted it the same evening and confirmed that in Replay the delta now starts from zero.

### 15c. Companion: RVol and the delta in one pane (`apps/web/src/tv/rvol-delta.pine`, v9, 2026-12-10)

The operator, trading by hand on 1-minute candles, with both panes under a chart of JYD (the price fell 25% in three
minutes while the RVol pane stayed green and then gold: RVol does not know the direction, the delta pane did): first
"how does our Rvol indicator work? Can I use them to identify price changes?", then **"could we improve it and combine
those into one?"** `rvol-delta.pine` ("pnldash RVol + delta", short title RVD) is `rvol.pine` v2 and
`volume-delta-seconds.pine` v2 on one scale. The two older ones stay as they are.

**The unit** is the RVol pane's: percent of a normal candle, a normal candle being the stock's average regular-hours day
(the chart's own last 20 sessions) cut to the chart's candle (÷ 390 on a 1-minute chart). 100% = an ordinary minute.

| Mark | What |
|---|---|
| the gray column | the candle's whole volume in that unit, always upward: how unusual this minute is |
| the candle on it | how much of that volume was one-sided, **as a share of the column's own height** (v3): green and upward, inside the column, when more was bought; red and **downward, under zero**, when more was sold. A green candle filling a third of its column = a third of the volume was net buying; a red one reaching as far under zero as half the column stands over it = half was net selling; a sliver = heavy volume both ways. Wicks = the running delta's extremes inside the candle. Faint under 1,000% of whole volume, solid from 1,000%, bright from 10,000%. A white border = VD-S's bright candle (a red delta at least 2 times the average of the ten before), since v2 only on a candle of 1,000% or more |
| the line | the same for the last 5 minutes: the net's share of the 5 minutes' volume, on the 5 minutes' own height. Green over zero, red under it |
| triangle (bottom) | a burst, `rvol.pine`'s (candle and 5-candle pace both hot; RVol 1m ≥ 4,000% and 5m ≥ 5,000% on ≤1m charts, and since v9 the same check on 3m/5m+ charts via `rvA`/`rvB`), green when buyers are ahead over the 5-candle window, red when sellers are, orange with no delta to read |
| circle (top) | drying up, `rvol.pine`'s (since v9 on 3m/5m+ charts too) |
| ~~diamond~~ | removed in v5 (below): v1–v4 marked a hot candle sold or bought by 30% of its own volume against the side that led the 5 minutes before |

**The scale.** Volume runs from tens to millions of percent, so the columns are compressed by default:
`log10(1 + x / 100)`, each step ten times more (1 = 1,000%, 2 = 10,000%, 3 = 100,000%), with dotted lines at 1,000% and
10,000%, named at the right edge. The candle and the line are shares of that height (`delta ÷ volume × the column`), so
under zero the scale's numbers mean nothing by themselves: a red candle is read against its own gray column. The real
numbers are four plots shown in the status line and the data window only (RVol 1m, RVol 5m, the candle's net as a share
of its volume, the 5 minutes' net as a share of theirs) and the table (those, each net in percent of a normal candle,
who is ahead, RVol Day, the average day). "Scale: Percent" draws plain percent (the candle is then the net itself).

**Limits.** The delta is counted from slices of seconds (1S by default here), each whole as bought or sold (since v4 by
its close against the slice before it; VD-S's rule, its close against its own open, is the last input's other choice); it does not know which side of the bid and ask a trade hit. TradingView reads a limited number
of slices, so only the last day or two of candles have a delta (older ones show the dim column alone, pointing up). A
mark on the candle that is still open can change until it closes. The line and the markers need a chart that divides 5
minutes; RVol 1m a chart of a minute or less.

**Measured (the same day, `research/ema-vwap/delta_turn_study.py`): the pane is a picture of the minute, not a
forecast.** RVol alone is direction-blind, a burst is a live move, drying up is an exit tell (§15); a divergence of the
delta was level with the band exit on 25 trades (`pop_cvd_study.py`). The diamonds and the net's side were asked of 66
hours of the helper's 5-second candles around POPs, after NIVF fell 30% eight minutes after a red diamond: after a red
diamond the price fell **less** than after an ordinary hot candle in the same place (10 minutes on: −2.5% against
−4.9%), after a green one **more** (−4.3% against −1.6%); hot candles that were net bought were followed by the largest
falls and net-sold ones by the smallest. In those hours about 7 hot candles in 10 are lower ten minutes later whatever
the tape says: net buying on hot volume is the push, and the push is what fades. So the diamonds' names claim more than
the data gives, and nothing in the pane should be read as "about to fall" or "safe to buy".

**v2 (the same day, with v1 on the operator's chart of JYD).** v1's diamond asked the 5-minute net to have been clearly
the buyers' (20% of the 5-minute volume) and then clearly the sellers'. On JYD the buyers never held 20% of five
minutes' volume, so no diamond came at all, and the sellers reached 20% only three minutes into a 25% fall: a lagging
measure, and a rule that could not fire from "nobody clearly ahead". The candle that began the fall was itself sold by
about half of its volume, against 15% for the pullback candle of the pop that went on up: v2 marks that candle (the rule
in the table). And v1 drew the white border on quiet candles too (three of them before the pop, on a few hundred
shares). On JYD's regular session of 12-08 (400 candles, 10 of them hot) v2 draws one red and one green diamond.

**v3 (the same day, v2 on a chart of NIVF).** v1 and v2 compressed the net by itself and pointed the column down on any
net selling. On a compressed scale a net of 2% of the volume stands half as tall as the column (log10 of 1,900% against
log10 of 79,000%): NIVF's run from 0.40 to 0.75 showed four large red candles under a price that was still rising, on
volume that was in fact balanced. v3 draws the column always up and the candle as a share of it, a sold candle hanging
under zero, so the eye reads the same measure the diamond uses. The status line shows the two shares, and the markers'
zeros are out of it.

**v4 (the same day): a slice is judged against the slice before it.** The operator, of a minute in which NIVF rose 12%
on its heaviest volume and the candle was a sliver: "is it ok that green column is too small against the big grey
column?" It is what the count gives: that minute dipped on volume before it ran (a lower wick on the price candle; the
running delta a sixth of the volume on the sold side), and by TradingView's rule about one busy minute in eight that
rose 5% or more nets under 10% of its volume. Measured on the helper's 5-second candles
(`research/ema-vwap/delta_rule_study.py`): judging each slice by its close against the slice before it, not against its
own open, gives 8% such minutes against 12%, the right side as often or more often in every group of rising and falling
minutes, and a correlation with the minute's move of 0.56 against 0.51. v4's last input chooses the rule ("Its close
against the slice before", the default; "Its close against its own open" is VD-S's and TradingView's). A modest gain,
and `volume-delta-seconds.pine` keeps the old rule.

**v5 (the same day): the diamonds are gone, and larger charts.** The operator, told what the measurement above found:
"ok, remove". The diamonds, their input and their two `alertcondition`s are out (the input left the middle of the list:
**Reset settings once** after the paste). And to "can I use it 5min, 10min, etc charts?": yes. The unit is the chart's
own normal candle (the average day ÷ 78 on a 5-minute chart, ÷ 39 on a 10-minute one), so the column and the candle read
the same way on any intraday chart above the slice. v5 makes the rest follow: the line is the last 5 candles on a chart
over a minute (it was blank on a 10-minute chart), and the status line and the table name the candle's and the 5
candles' RVol there. RVol 1m, RVol 5m and the burst and drying-up markers stay a 1-minute (or seconds) chart's. On a
large chart TradingView's limit on slices reaches fewer candles back (with 1-second slices about 330 candles of 5 minutes
or 165 of 10; 5S slices reach five times as far).

Compiled and run on TradingView through its MCP (NASDAQ:JYD, 1 minute: e.g. a minute at RVol 1m 2,800% of which 99% net
sold: the column at 1.46, the candle down to −1.45); v5 run there on a 5-minute chart (a candle at 700% of a normal
5 minutes, 77% of it net sold: the same five minutes the 1-minute run read as RVol 5m 700%, net −77%). v6 (the same day): the scale's own numbers have a
decimal (with none, its steps 0.5, 1, 1.5, 2 were printed "1, 1, 2, 2"); the status line's numbers stay whole percents
(`precision = 0` on those four plots); no input changed. v7 (the same day, at the operator's "ok"): the 10,000% line is
a plot drawn only where a candle of 3,000% or more stands among the last 60 (the script's last plot, so no older plot
changes its place in the Style tab); always drawn, it kept the scale twice as tall as a quiet stock needs and an
ordinary hour's columns lay in the pane's bottom tenth. The 1,000% line stays everywhere, the same reference on every
stock, so a quiet stock's pane is still low under it: that is the reading, not a fault.

**v8 (the same day): a cross counts for neither side.** The operator, of CODX on a 2-minute chart: "the chart candle
closed red, but it's showing full size green candle?" Read through TradingView's MCP, second by second: no trade from
09:33 to 09:37 New York (a 5-minute volatility halt after a fall from 2.53 to 2.03 in a minute), then one print of
91,696 shares in a single second, 2.18 down to 2.12 inside it (so the chart's candle is red) and over the 2.03 that
traded last before the halt (so v4's rule called all of it bought; the rule before v4 would have called all of it
sold). It was the auction that reopened the stock: nobody hit a bid or lifted an offer. Since v8 a single slice that
carries more than half of a hot candle's volume (1,000% or more) is such a cross (an auction, a reopening, a block): it
adds to the candle's volume and to neither side, the later slices are still judged against its price, and the column
is drawn lighter. On a quiet candle the rule does not apply (there one trade is often the whole candle, and it is drawn
faint anyway). Run on TradingView: that minute now reads a net of 0 on 14,815% of a normal minute. No alert of ours, nothing on the server; its two `alertcondition`s (burst, drying up) are there for a TradingView alert made by hand. The 📐 sidebar's ⋯ menu has **Copy RVol + delta script**.

**v9 (2026-12-10, after reviewing v8 on the operator's 3-minute chart of DTSS):** three bug fixes and 3m+ markers, with no input added or moved (no Reset settings needed):
1. **Live-candle pace blending on >1m charts:** `rvA` and `rvB` now blend `(1 - frac)` of the aged-out candle on 3m/5m+ charts just as `rv1`/`rv5` already did on ≤1m charts, so RVol doesn't plunge at each bar open or flash false drying-up dots.
2. **Burst & drying-up markers on 3m/5m+ charts:** switched `burst` and `dry` from `rv1`/`rv5` (which were `na` on 3m because `300 % 180 != 0`) to `rvA`/`rvB`.
3. **Bar Replay (`soFar`) + `crossAt` look-ahead fix:** the v8 max-slice scan now stops at the `soFar` volume cutoff instead of calling `array.max(sV)` across future slices.
4. **`na`-safe `avg10`:** bars without 1S data pass `na` instead of `0.0` into `ta.sma(..., 10)[1]`, preventing artificial white borders at the start of 1S coverage.
5. **Right-edge labels:** `1,000%` / `10,000%` labels are right-aligned at `bar_index` with a transparent background so they stay visible without extra right chart margin.

## 16. The VWAP + BB cross (script v21, 2026-10-20)

### 16.1 The operator's definition

> "currently, the stock market is colder than before, and it's very hard to
> trade with 1min timeframe … catch when 1 candle crosses over both session
> vwap and 1/2 timeframe bollinger bands upper row, and I want to get an alert
> right at that moment or a little bit earlier … vwap and bb timeframes should
> be configurable … for example, 5min chart timeframe and 2min bb timeframe, or
> 1hour chart timeframe and 30min bb timeframe (or 45min bb)"

Their charts (10-19/20, 5m candles): the built-in **VWAP Session** (white) and
the built-in **BB** on the **2-minute** timeframe (20, SMA, 2; its upper band in
orange), with our script hidden.

| Ticker | When (ET) | What the candle did |
|---|---|---|
| AIXI | 10-19 17:15 (after hours) | from ~2.28, under the band (~2.30) and the VWAP (~2.52), to ~2.55 in one candle |
| AIXI | 10-20 05:05 | out of an hour of flat candles sitting on the VWAP (~2.47) under the band (~2.53), to 2.80; 3.60 the next candle |
| WORX | 10-19 10:05 | out of a flat 1.40 base on the VWAP, under the band (~1.45), to 1.95 |
| NWGL | 10-19 16:20 | from ~0.125, under the band (~0.13) and the VWAP (~0.135), to 0.15 |

They also asked for each setup to have its own switch, for the chart and the
alerts: "enable only new vwap+bb setup and disable our current setups … or
enable vwap+bb and Pullback setups and disable others". Then (v22): "does our
VB setups work with monthly, yearly VWAPs or only with session one?" → "it's ok
to add a support for month and year, because I'm currently enabled VB and
disabled RECLAIM GO".

### 16.2 Design

- **The same script, on the 30s alert.** Premium's two watchlist-alert slots
  are taken (1m + 30s), so a separate script or a 5m alert would need a third.
  Like the breakout (§14), the setup sends only from the 30s alert. No new
  alert, but both must be recreated after the paste.
- **Built from the 30s bars.** `vbStep()` builds three things:
  - the candle, with TradingView's own bar boundaries (`timeframe.change`);
  - its session VWAP, from the candle timeframe's bars (hlc3 × volume, the
    forming candle live): the same number the chart's VWAP shows on that
    timeframe;
  - (v22) the month and year VWAPs. A 30s chart holds about ten days, so a month
    VWAP from its bars would start mid-month late in the month. The days before
    today come from this year's hourly bars (`vbAnchors()`, like the year line
    since v14), and today's candles are added. They can differ from TradingView's
    "VWAP Month" by a hair, since past days count at hourly instead of 5m detail;
  - the band, SMA / StdDev of the BB timeframe's last 19 closes plus the forming
    one: what the built-in BB shows in real time.
  Any timeframe that is a multiple of 30s works: 5m / 2m, 1h / 30m, 1h / 45m,
  15m / 5m, and so on.
- **At the moment, not at the close.** It fires at the first 30s close above
  both lines inside the candle, at most 30 s after the cross, while the candle
  is still open. A wick through the lines inside one 30s bar doesn't count; a
  touch version would be earlier and noisier.
- **The chart shows the alerts.** On the candle timeframe's chart (5m by
  default) the script replays the same 30s bars inside each candle
  (`request.security_lower_tf`, as v18 did for the breakout), so a teal **VB**
  marks exactly the candles that sent a CROSS. The 30s chart marks the 30s bar.
  Other timeframes draw nothing for this setup.
- **Gainers only, by default.** It uses the same filter as the other setups:
  +20% day high today or in the last 3 sessions, or after hours. It's
  recomputed from the 30s bars, because a request can't read the chart's
  running values. `vbGainOn` off = every watchlist name.
- **Counted, capped on our side.** Each message carries the day's cross number,
  and the server decides how many to announce (§16.5). Changing the cap needs
  no new script.
- **One setup per line (v22).** Session, month and year each have their own
  start value, once-per-candle flag and daily count, like PULLBACK's lines. Lines
  that cross on the same 30s bar are one message (`line session+month`) carrying
  the lowest of their counts.
- **A request inside a request (v22).** `vbStep()` asks for the hourly sums
  itself, so the 5m chart's replay (`request.security_lower_tf`) runs a nested
  request. Pine v6 allows that; if TradingView ever refuses it, the fallback is
  to compute the month and year markers on the chart side.

### 16.3 The rules and inputs (group "VWAP + BB cross (v21)")

- **CROSS (v23):** at a 30s close inside the candle, against the line and the
  band **as they stand at that close** (what the chart draws for the candle):
  the candle's open is at or under the higher of them and at most `vbTol` %
  above the lower one, and the close is above both. The body crosses both.
  Price sitting on the VWAP counts (AIXI 05:05 opened ~1% over it). Once per
  candle and line. The day's first candle counts.
- **v21/v22 compared the open with the lines at the close before the candle**
  and skipped a line's first candle. On WHLR 10-21 the operator: "this one
  definitely should be considered as a VB … if 1 candle crosses both vwap and
  bb upper row". The 04:00 ET candle gapped from 0.356 to a 0.43 open, ran to
  0.65 and closed 0.545. Its own VWAP and the band it dragged up (~0.48–0.50)
  sat above its open, so on the chart the body crosses both. v22 saw an open far
  above yesterday's lines (and the day's first candle) and stayed silent. By the
  same reading WHLR's 04:05 candle (0.55 → 0.70, lines ~0.62–0.64) counts too.
- Only inside the alert window (`alertWin`, 04:00–20:00 ET).

| Input | Default | What it does |
|---|---|---|
| `vbOn` | on | the setup's switch (chart and alerts) |
| `vbCandleTf` | 5 | the candle's timeframe: the chart you trade, and its session VWAP |
| `vbBbTf` | 2 | the band's timeframe |
| `vbLen` / `vbMult` | 20 / 2 | the band |
| `vbTol` | 2 | the candle may open up to this % above the lower line (0 = under both) |
| `vbGainOn` | on | gainers only (the filter at the top of the script) |
| `vbTf` | 30S | the alert timeframe it sends from (the candle and band timeframes must be at least this) |
| `vbShow` | on | draw the band (orange) and the VB markers |
| `vbSession` / `vbMonth` / `vbYear` | on / on / on | the lines it runs on (v22), each its own setup |
| `rcOn` | on | the reclaim setup's switch (FORMING / READY / GO), new in v21 |

**How it can differ from the operator's chart.** On a 5m chart, the built-in
2m BB plots, for each 5m candle, the final value of the last 2m bar that
started inside it. A 2m bar starting at 09:34 runs to 09:36, past the 5m close.
Our band is its value at the candle's last 30s close. The VWAP is the same by
construction, on the same feed.

### 16.4 The message

```
CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | mVWAP 2.55 (+2.4%) | yVWAP 3.1 (-15.8%) | upper 2.58 (+1.2%) | open 2.5 | line session+month | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S
```

- `sVWAP` / `mVWAP` / `yVWAP`: the setup's lines at the cross (the candle
  timeframe's session VWAP; the hourly-anchored month and year VWAPs). v21
  messages carry `sVWAP` alone.
- `line` (v22): the line(s) that crossed; none on a v21 message = session.
- `upper`: the BB timeframe's upper band at the cross.
- `open`: the candle's open.
- `candle` / `bb`: the two timeframes.
- `cross`: the day's crosses on this line, this one included (the lowest of the
  lines named).
- `vol`: the candle's volume so far against the average of its last 20 candles
  (part of a candle against whole ones, so it reads low early in a candle).
- `ah`: after hours, as in the other messages.

The parser reads `candle`, `bb`, `open` and `cross` only after a `|`, so a
ticker like BB or OPEN can't pass for a field.

### 16.5 Our side

- **Stage `cross`**, stored as `tier_events` event `tv_setup`. The row adds
  `upper`, `upper_pct`, `candle_tf`, `bb_tf`, `candle_open` and `cross_n`.
- **Gate** (§7.2): a re-delivery inside 20 s drops (`vb_dup_sec`). There's no
  merge, because only the 30s alert sends it. Past `vb_cap` (3) crosses on a
  line in a day it's quiet, with no B+ exemption.
- **Momentum names only** (`vb_momentum_only`, 10-20). The first morning (09:00–
  11:30 ET, session line only) announced 20–25 crosses an hour, only 4–5 of them
  on Momentum names. The operator chose: "ok, go ahead". Off-list crosses are
  quiet: stored, graded and shown dimmed, like off-list GOs.
- **Except fresh runners** (`vb_fresh_gain` 30, 10-21): an off-list CROSS whose
  message says the day high is ≥ +30% still announces. A 04:00 gap-and-go
  crosses within its first 30s bars, before our 20-s screen lists it (RBNE
  04:00:34, WHLR 04:01:14 ET).
- **⚙ → 📐 Stages that alert → CROSS.** It's on in the defaults, but prod's
  saved list (`["go","pullback"]`, from before v21) doesn't name it, so on prod
  it stays off, and hidden from the sidebar like any switched-off stage, until
  it's ticked.
- **Dashboard:**
  - a teal CROSS pill with the line (S / M / Y, v22), the timeframes and the
    day's number (`S 5m/2m #1`), one sidebar thread per line;
  - live for 15 min, then "since ±x%" like a GO;
  - a CROSS filter on History → 📐 Setups;
  - the toast "📐 CROSS AIXI — 5m candle over sVWAP + 2m BB · #1", with the
    bright-pair sound (as for GO) on Momentum names.
- **Telegram:** ⏫ CROSS, "the 5m candle crossed over the month VWAP and the 2m
  BB upper band" (the line it crossed), the count and the open, the crossed
  line's level and the band first, then the other lines, Momentum, context.
  Off-list names arrive silently, as for every 📐 stage. Mute with
  `ALERTS_DISABLED=tv_cross`.

### 16.6 Not measured before building — what to grade

The operator asked for a tool for a colder market, so it shipped as a heads-up
on their own rule, without a study first.
- **Unknowns:** how often it fires (the gainer filter and the cap limit it),
  whether it's an edge, and the defaults (`vbTol` 2%, read off the AIXI and
  WORX charts; the cap of 3).
- **Grade after about two weeks of live rows:** for each CROSS, the best gain
  and the worst drawdown in 30 and 60 minutes, and +10% vs −5% first. Split by:
  - the line (session, month, year), and the cross number (#1 against later);
  - how the candle opened (under both, or on the VWAP);
  - on Momentum or not, the grade;
  - `vol`, and the time of day.
  Then decide the cap, `vbTol` and a Momentum-only rule.
- **Offline:** `simulate_vb_cross` can replay it on Yahoo 1m bars as the base
  (regular-hours VWAP only: Yahoo's pre-market bars carry no volume). Test any
  "fire earlier" or filter idea on the night-before watchlist universe, not on
  days that ended +20%.

### 16.7 Replay and changes

- Replica: `research/vwap-setup/pinesim.py`, `simulate_vb_cross` and
  `selftest_vb`. The self-test checks the stage rules on synthetic days, and
  checks the band and VWAP arithmetic against a BB on the 2m closes and the 5m
  candles' VWAP on random walks.
- Contract: `scripts/verify-tv-setups.ts`, the "VWAP + BB cross (v21)" checks.
- Procedure: §10. The cap, the stage switch and the announce rules are
  server-side; a rule change in the script needs a new version and both alerts
  recreated.

### 16.8 The VB break (script v25, 2026-10-22)

**The ask** (TANH, SHFS on 10m charts): "the latest VB candle's high should become a
resistance line and I want to be notified when price crosses over that resistance
line (or a little bit earlier)", on the VB timeframes, with no lines drawn.

**Measured first** (`research/vwap-bb-cross/README.md`; 06-12 → 10-20, session
line, 1m bars from our snapshots):
- A buy stop over the VB candle's high beat buying the CROSS by 0.6–0.7 points a
  trade (5m −1.00% vs −1.61%, 10m −0.98% vs −1.69%). The +10% rate rose from 16–18%
  to 24–26%. It is still a heads-up, at about −1% a trade on average.
- Buying after a close above the high was about 0.7 points worse than the buy stop.
  The break comes a median 3–4 minutes after the candle closes, so the useful
  "earlier" is the level itself, given as soon as the candle closes.
- Cancelling the level on a close back under the VWAP removed a third of them at
  the same result.

**The rules** (inside `vbStep()`, so the alert and the chart's replay agree):
- **LEVEL:** on the first 30s bar after a VB candle closes. The candle's high is the
  trigger, its low the stop, and the message names the lines it crossed. It
  replaces any earlier level.
- **BREAK:** on the first bar from then whose high reaches one tick over the level,
  i.e. when a buy stop there fills. The alert comes at that 30s close. `break N`
  counts the day's breaks.
- **The level ends** when it breaks, when a newer VB candle replaces it, on a close
  under the lowest line the candle crossed (`vbBrkCancel`, on), or at the day's end.
  Since v26 that close is a **candle's close on the VB timeframe** (the VB candle's own
  included), not a 30s close (below).
- Inputs (last in the list): `vbBreakOn` and `vbBrkCancel`, both on.

**Messages:**
```
LEVEL TANH 12.48 | level 12.59 | stop 11.8 | sVWAP 12.1 (+3.1%) | mVWAP 11.5 (+8.5%) | line month | candle 10 | bb 2 | day high +45% | tf 30S
BREAK TANH 12.6 | level 12.59 | stop 11.8 | … | line month | candle 10 | bb 2 | break 1 | day high +60% | tf 30S
```

**Our side:**
- A LEVEL is stored (`tier_events` `tv_setup`, stage `level`) and never announced.
  The dashboard shows it on the CROSS row as "break > $12.59 · stop $11.80" until
  the level breaks.
- A BREAK follows CROSS's rules: its own ⚙ switch, Momentum names or a day high ≥
  +30%, and `vb_cap` on `break N`. Telegram (🔼, `tv_break`) and the toast give the
  trigger and the stop.
- Prod's ⚙ list from before v25 doesn't name BREAK, so it's off until ticked. One
  option is to switch CROSS off and keep BREAK.

**Labels.** v25 prefixes the VB inputs with "VB:" and the breakout's with "BO:".
Both groups had a "BB timeframe" and an "Alerts from". Only the titles changed,
so saved values keep their places.

**Grade with the rest:** BREAKs against CROSSes on the same days (trigger rate,
the +10% race with the stop at the level's low), and by line.

**v26 (2026-10-23): the cancel waits for the candle's close.** XXII 10-23 on 10m
(Tashkent times): the 13:20 VB candle closed with its high, 0.4099, as the level. At
13:35:35 one 30s bar closed at 0.3374, under the session VWAP, which cancelled it in
v25; the 10m candle itself closed ~0.40, well above the line, so on the chart it was a
wick. The 13:40 candle broke 0.41 and the run went to ~0.78, with no BREAK; the only
one came on the month line at 0.4549. The operator: "it acts like a resistance". On
our data (`vb_break_study.py --rr 2 --hcandles 6`, 06-12 → 10-20, session line):

| Cancel the level when… | 5m | 10m | 15m |
|---|---|---|---|
| any 1m close is under the VWAP (≈ v25's 30s rule) | 2,841 · −0.10R | 2,461 · −0.09R | 2,160 · −0.07R |
| **a candle (the VB candle included) closes under it (v26)** | 3,098 · −0.11R | **2,755 · −0.08R** | 2,490 · −0.06R |
| a later candle closes under it (not the VB candle) | 3,319 · −0.11R | 3,099 · −0.10R | 2,878 · −0.07R |
| never | 4,265 · −0.13R | 3,876 · −0.11R | 3,551 · −0.08R |

The rule doesn't change what a break is worth, only how many there are: v26 keeps
~9–15% more breaks at about the same R (10m and 15m 0.01R better, 5m 0.01R worse), and
matches what the chart shows. The VB candle's own close is included because v25 effectively dropped those
too (the next 30s close was under the line), so a failed cross still gives no LEVEL.

### 16.9 The retest and the VWAP source (script v28, 2026-10-29)

**The ask.** The operator trades two panes, a 5m chart for the VB and a 30s chart for
the entry: "I'm not using BREAKs for enter (because they can be very extended by the
moment entering), but waiting 1st 5min candle closes with VB and pulls back to vwap line
and bounces, I'm entering right at that moment" (AIOK 10-28, 19:05–19:10 and 22:45
Tashkent). So v28 replaces the VB break (§16.8) with that entry.

**Measured first** (`research/vwap-bb-cross/vb_retest_study.py`, README; 06-12 → 10-28,
5m candles, 1m band — the nearest to 45s — tolerance 0, 2R target, 6 candles):

| Entry on the same VB candles | trades | 2R before the stop | stopped | avg | avg R | median stop |
|---|---:|---:|---:|---:|---:|---:|
| buy the CROSS | 6,539 | 15% | 59% | −1.87% | −0.33R | 4.6% |
| buy stop over the VB high (v25 BREAK) | 2,868 | 14% | 40% | −1.26% | −0.14R | 7.2% |
| **RETEST** (within 1%, ≤ 6 candles, stop under the pullback low) | 2,718 | 22% | 63% | −0.92% | −0.30R | 2.2% |

The retest is the cheapest entry per trade because its stop is close; per unit of risk
the break was better. 42% of VB candles get one, a median 3 min after the close; the
touch distance, the stop placement and the wait limit barely change it; 09:30–12:00 is
the best window, and before 09:30 it is stopped 67–70% of the time.

**The rule** (in `vbStep()`, so the 30s alert and the 5m chart's replay agree):
- **Armed** on the first 30s bar after a VB candle closes; it remembers the lines that
  candle crossed. A newer VB candle replaces it.
- **Back at the line:** a bar whose low is at most `vbRtNear` (1%) above the highest
  crossed line — the first one a pullback meets — or under it.
- **The bounce:** from that bar on, the first bar that closes above the line and above
  its own open → **RETEST** at that 30s close. `stop` = a tick under the lowest low since
  the VB candle closed; `retest N` = the ticker's retests that day.
- **Off** when a candle of the VB timeframe closes under the lowest crossed line
  (`vbRtCancel`, the v26 rule; a 30s wick under it doesn't count), after `vbRtWait` (6)
  candles, or at the day's end.
- Inputs: `vbRtOn` and `vbRtCancel` sit in the VB break's old slots; `vbRtNear` and
  `vbRtWait` are last. Marker: a lime "RT" on the candle timeframe's chart.

```
RETEST AIOK 17.28 | stop 17.09 | sVWAP 17.1 (+1.1%) | mVWAP 14.2 (+21.7%) | line session | candle 5 | bb 45S | retest 1 | day high +46% | vwap 30s | tf 30S
```

Our side: announced like CROSS (⚙ RETEST, Momentum names or a day high ≥ +30%, `vb_cap`
on `retest N`, 20 s re-delivery window), Telegram `tv_retest` ("back at the session VWAP
after the 5m VB candle (45s BB) and bounced · stop $17.09 (−1.1%, under the pullback
low)"), the sidebar row "retest · stop $X (−N%)".

**The VWAP source.** "VWAPs in tv chart are differs for 5min and 30s": a VWAP built from
bars counts each bar's volume at the bar's (high + low + close) / 3, so bigger bars drift
further from the true VWAP. From paired alert messages (10-23 → 10-28), against the 30s
chart's line: the 1m chart's sat a median 0.07% away, the 5m-candle line 0.4% (90% within
0.9%), the 10m one 1.6% (90% within 4.9%, up to 13%). The operator asked for a switch:
- **"VWAP lines from: 30s bars"** (`vwSrc`, the default): the session line, today's part
  of the year line and the VB's lines (session, month, year) come from 30s bars — on
  charts over 30s through `request.security_lower_tf(…, "30S", [hlc3 × volume, volume])`.
  The 5m and the 30s panes show the same line, PULLBACK and VB use it, and it is the
  closest to our research's VWAP (20-second snapshots).
- **"Chart bars":** TradingView's built-in, as before v28 (the VB's session line is then
  its candles' own VWAP).
- The month line stays the chart's anchored VWAP either way (most of its volume is from
  earlier days). Charts of 30s or less use their own bars. Every message says
  `vwap 30s|chart`; it is stored as `vwap_src`.

**Grade with the rest:** RETEST against CROSS on the same days (the 2R race with the stop
under the pullback low), by time of day and grade, and split by `vwap_src`.

**v30 (2026-10-29): at the candle's close.** CLPT 10-29 (5m): a 30s bar dipped to the line and bounced, the RT
fired, and the 5m candle then closed under the VWAP. The operator: "RT should not be fired if its
candle's close is under the vwap". Since v30 the default ("VB retest fires: Candle close") waits for
the close of the candle that came back and fires only if it closes above the line (the highest
crossed one); a close under the lowest crossed line still cancels it. On the same data
(`vb_retest_study.py`, `cc_close` / `cc_green`):

| | 5m: trades | avg | R (stops ≥ 0.5%) | stopped | 10m: avg | R |
|---|---:|---:|---:|---:|---:|---:|
| at the first green 30s close above the line (v28) | 2,718 | −0.92% | −0.31R | 63% | −0.91% | −0.25R |
| **at the candle's close, closed above the line (v30)** | 2,297 | **−0.84%** | **−0.26R** | 57% | **−0.83%** | **−0.18R** |
| at the candle's close, a green candle | 1,522 | −1.44% | −0.26R | 53% | −1.21% | −0.18R |

The candle-close entry can have a very tight stop (a candle closing just above its low): ~13% of
them had the stop under 0.5% away, which is why R is shown without those.

### 16.10 VB lanes for longer trades (script v29, 2026-10-29; removed in v39)

> **Removed in script v39 (2026-11-15).** The operator: "lets refactor some of our experimental
> features, such as EMA CROSS OVER VWAP, LIFT, VB LANES", then chose to remove them and to keep
> the EMA cross. The lanes' eighteen inputs, their three `vbStep()` calls and alerts, and the
> server's `TV_SETUP.vb_long_min` exception are gone; the code is in git at v38 (`7c7b4b9`).
> `vbStep()` itself stays, called once for the one VB. The VB's candle timeframe is still an
> input, so a 1h VB can be run by changing it; off Momentum it follows the same rule as a 5m one.
> What follows is the record of the lanes as they were.

**The ask:** "for longer terms (1h, 4h, 1D), I'd like to use VB only with monthly vwap (plus,
yearly), how could I configure alarms only for them?" One alert carries one set of inputs, and
Premium's two slots are taken (30s for the 5m VB, 1m for PULLBACK), so v29 runs more VB
timeframes inside the same 30s alert.

- **Inputs** ("VB lanes (v29)", last in the list): lanes 2–4, each on / off, a candle
  timeframe, a band timeframe and its lines. Defaults: **1h candle / 10m band**, **4h / 30m**,
  **1D / 1h**, each on the **month and year** lines only. BB length and StdDev, `vbTol`, the
  gainer filter, the retest settings and "VB: alerts from" are shared with the main VB; the
  main switch turns them all off.
- **How:** `vbStep(cTf, bTf, onS, onM, onY, laneOk)` is called once per lane, each call with
  its own state, so each lane counts its own `cross N` / `retest N`. Messages are the CROSS /
  RETEST format with the lane's `candle` / `bb`. A chart replays the lane whose candle timeframe
  it is (the main VB first), so a 1h chart shows the 1h lane's markers and band.
- **Overnight:** on lanes of **4h or longer**, a retest of the month / year lines carries over
  the day's end (a 4h candle closing at 20:00 arms it on the next day's first bar; a daily VB
  candle arms it on the next day); `vbRtWait` counts candles (6 = 1.5 days on 4h, 6 days on
  1D). A retest involving the session line still ends with the session.
- **Our side:** a VB on candles of **60m or longer** (`TV_SETUP.vb_long_min`) announces off
  Momentum too, since a longer trade needn't be on today's screen; the cap and the ⚙ switches
  still apply. The lane's candle timeframe is part of a VB event's duplicate key, so two lanes
  crossing on one 30s bar are two events. `D` is read as `1D`.

**What our data can say (not much).** `vb_retest_study.py --candle 60 240 --bb 5 / 10 --tol 0`
(06-12 → 10-28), session line, 5m band:

| | 1h: avg per trade (n) | median stop | 4h: avg per trade (n) | median stop |
|---|---:|---:|---:|---:|
| buy the CROSS | −1.99% (2,765) | 8.7% | −1.91% (2,286) | 12% |
| buy stop over the VB high | +0.08% (776) | 15% | +2.55% (293) | 22% |
| RETEST | −1.16% (962) | 2.9% | −0.81% (311) | 2.7% |

Our bars exist only while a name is on our Momentum screen and end at 20:00, so on 1h / 4h most
trades end at the day's close or when the name leaves the screen (the 4h break's +2.6% has only
6% stopped). Multi-day trades and the month / year lines can only be graded live.

## 17. The RSI cross (script v32, 2026-11-08; removed in v44)

> **Removed in script v44 (2026-11-22)**, with its DIP (§17.2) and the MACD cross after a DIP
> (§17.4), at the operator's request: "we should remove some of our experimental setups. Let's
> remove RSI Cross and Basis Cross" (§20). The operator had already switched the RSI setup off
> on the chart: the last RSI and DIP rows are from 11-13 (519 RSI rows since 11-09, 185 DIP rows),
> and the MACD cross, built on 11-15, never sent one. Script sections 3 and 5, their 16
> inputs, 7 plots and 3 `alert()` calls are gone; the server no longer has stages `rsi`, `dip`
> and `macd` (their messages get 400, saved switches are dropped, stored rows aren't listed) and
> the dashboard has no pills, filters or switches for them. The code is in git at v43
> (`97546dd`); `pinesim.simulate_rsi` and the research in
> `apps/api/scripts/research/rsi-dip/` stay. What follows, through §17.4, is the record of the
> three as they were.

**The ask** (XTND and DKI on a 6h chart with two RSIs, 12h and 3h, each with its yellow
"RSI-based MA"): a third setup "for longer term trades": a 6h chart, the 12h RSI must be
oversold, and the signal is the 12h RSI crossing its smoothing line; the 3h RSI is for the
pullback, maybe. Then: "I don't want to switch chart timeframe from 2min to 6h". Built as asked,
without measuring first (the operator: "you don't need to check it against our data").

- **The rule.** At each **6h candle's close** (`rsCheck`, 10:00, 16:00 and 20:00 ET on an
  extended chart), take the **12h RSI** (`rsTfA`) and its MA as the 12h chart shows them then;
  the open 12h candle counts at its current price. A signal is the RSI **above its MA now and at
  or under it at the previous 6h close**, with the RSI **at or under 30** (`rsOs`) now or within
  its last 6 12h candles (`rsOsN`, about 3 days). DKI crossed at ~31 a few candles after ~22.
  The **3h RSI** (`rsTfB`) rides along in the message. "Also require the second RSI above its
  MA" (`rsNeedB`, off) turns it into a gate. There's no gainer filter, since these are
  beaten-down names, but the alert window applies.
- **How, on any chart.** Two `request.security` calls (extended session, lookahead on, `[1]`)
  return each RSI's state after its last finished candle: close, the two `ta.rma`s, the sum of
  the last 13 RSI values and the lowest RSI of the last N. `rsLive()` adds the current bar's
  close as the open candle, which is the value the RSI's own chart shows, with no repainting.
  The RSI is TradingView's (the default RSI script's rma of gains and losses) and the MA is
  `ta.sma(rsi, 14)`. A 6h candle is judged on the bar that closes it
  (`time_close == time_close(rsCheck)`), or on the next bar if that one had no trades
  (`| late`, drawn one bar back like v31's late RT).
- **The message** is sent from the 30s alert only (`vbTf`), like the VB:
  `RSI XTND 1.07 | rsi 720 29.2 ma 27.0 | rsi 180 41.2 ma 30.7 | low 22.1 | candle 360 | tf 30S`
  (the signal RSI first; `low` is the lowest signal RSI behind the oversold test).
- **The chart** shows a purple **RSI** marker on the bar that closed the 6h candle, on the 2m
  chart or any chart up to 6h. Its inputs and plots are last ("RSI cross (v32)"), so no Reset is
  needed.
- **Our side** (stage `rsi`, `tier_events` fields `rsi_tf` / `rsi` / `rsi_ma` / `rsi2_tf` /
  `rsi2` / `rsi2_ma` / `rsi_low` / `candle_tf` / `late`):
  - It announces off Momentum too: a longer trade, rarely on today's screen.
  - Its own ⚙ switch, **RSI**. The operator's saved list predates it, so tick it.
  - The duplicate key includes the check timeframe; there is no cap. The Telegram slug is
    `tv_rsi`.
  - In the sidebar it stays live for 6 hours. The sidebar's "Show only Momentum tickers" keeps
    RSI rows and their sounds; History has an RSI filter.
- **Not built:** a replica in `pinesim.py`, and any grading. It's untested on our data, and our
  bars end when a name leaves the screen, so a multi-day trade can only be graded live.

### 17.1 One RSI (script v33, 2026-11-10; removed in v44)

The operator: "The experiment with 2 different RSIs failed … remove the second rsi (keep only
one) and remove its checkbox. And check if it works with … the same 30min timeframe for both RSI
and chart timeframe."
- **The change.** v33 removed the second RSI (`rsTfB`, its request and message field) and its
  "also require" switch (`rsNeedB`). The setup is one RSI (`rsTfA`), checked at the close of
  `rsCheck`. The message is `RSI T px | rsi 30 x ma y | low z | candle 30 | tf 30S`. The server
  still reads v32's second `| rsi …` on old rows.
- **Inputs shift.** Removing `rsTfB`, which was not the last input, shifts the saved values of
  length, MA length, oversold and the lookback by one place (TradingView keeps them by
  position). The operator sets those four once after the paste. Everything before the group
  keeps its place, so no Reset is needed.
- **Checked:**
  - `pinesim.simulate_rsi` replicates the section (the state after the last finished candle,
    the live close, the on-time and late samples). `selftest_rsi` compares it with the plain
    rule, `rsi_crosses_direct`: on a candle's close the RSI crosses above its SMA with the RSI
    ≤ 30 then or within N candles. A **30m RSI checked at the 30m close** gives the same 8 marks
    on a 30m, 2m and 1m chart; on the 1m chart with missing minutes, 3 come a bar late on the
    same candle.
  - A 12h RSI at the 6h close gives the same marks on a 2m chart and a 6h chart.
  - On Yahoo 2m bars (extended hours, 09-29 → 11-10), NCPL, USDE, NAUT, SDEV and CLRO gave the
    same 52 marks as the plain 30m rule, 6 of them a bar late.
  - What the replica can't check is Pine's own request semantics. The design relies on
    lookahead on + `[1]` returning the last finished candle on every chart bar, TradingView's
    documented non-repainting idiom.
  - The marks match TradingView's own RSI only on an **extended-hours** chart. The requests use
    `session.extended`.
- Candles start at the 04:00 ET open (`_candle_start`): 30m on :00 / :30, 6h at 04:00 / 10:00 /
  16:00, 12h at 04:00 / 16:00.

### 17.2 The DIP after an RSI cross (script v34, 2026-11-12; removed in v44)

The operator (OMH on 11-11 / 11-12, RSI settings: a **15m RSI checked at the 1h close**): "can we
add a signal when RSI cross signal fires and rsi purple line crosses down the smoothing line (and
find the deepest part of it somehow) … I'm getting the RSI Cross signals from 1h + 15min rsi
timeframe and seeking the RSI drop in 15min chart". Built without grading.

- **The rule.** An RSI cross arms it. From then on the script samples the RSI at every close of
  **its own timeframe's** candles (15m), whatever the check timeframe:
  - **The dip starts** when the RSI closes under its MA, within `rsDipWait` (16) of the RSI's
    candles after the cross. The chart gets a small purple ▼ over that bar.
  - **DIP** is the first candle that closes with the RSI **higher than the candle before** when
    that candle before made the dip's lowest RSI so far: the low was one candle ago. A lower
    low followed by another rise gives the next DIP, up to `rsDipMax` (2) per dip. If the RSI
    gets back over its MA with no DIP sent yet, that close is the DIP.
  - **The dip is over** when the RSI closes back over its MA. One dip per RSI cross; the next
    cross arms the next one.
- **The message**, from the 30s alert only:
  `DIP OMH 8.02 | rsi 15 31.5 ma 32.8 | low 30.4 | stop 7.88 | dip 1 | since 6 | candle 15 | tf 30S`
  - `low` is the dip's lowest RSI, and `stop` a tick under the lowest price since the dip began.
  - `dip` is the signal's number in this dip, and `since` the RSI's candles since the cross.
  - `candle` is the RSI's timeframe. `| late` marks a candle judged on the next bar.
- **How.** The state is a `RsiSetup` object stepped by three methods: `checkCross` at check
  closes, `stepDip` at the RSI candles' closes, `armDip` on a cross. Each timeframe has its own
  sampler: on time on the bar that closes the candle, or late on the next bar from `[1]`.
- **Two fixes from the 11-10 audit ride along.**
  - A bar takes its late samples before its on-time ones. v33's `else if` skipped an unsampled
    candle when one bar ended both.
  - Marks are drawn only where the chart's bars line up. The RSI marks need a chart no bigger
    than the RSI's timeframe whose bars divide the check timeframe (`rsCrossOk`). The DIP marks
    also need bars that divide the RSI's timeframe (`rsDipOk`): with a 15m RSI that is a 15m,
    5m, 3m or 1m chart, not 10m. The 30s alert always qualifies.
- **Our side** (stage `dip`, fields `rsi_tf` / `rsi` / `rsi_ma` / `rsi_low` / `stop` / `dip_n` /
  `since_n` / `candle_tf` / `late`):
  - **Its own ⚙ switch, DIP, since 2026-11-13** (operator: "separate RSI+DIP alert settings").
    It rode the RSI switch before, shown as "RSI + DIP". The saved switches became
    `{ announced, known }`; a plain list saved before the split gives DIP the RSI's value
    (`readStoredStages`), so nothing changed until the operator unticks one. Telegram mute slug
    `tv_dip`.
  - It announces off Momentum like the RSI cross. The duplicate key includes the timeframe;
    there is no cap.
  - Dashboard: a magenta DIP pill, the row leading with `dip · stop $X (−y%)`, live for an hour
    and sharing the RSI's thread on the card. "Show only Momentum tickers" keeps it. It plays
    the entry sound (the bright pair). History's "RSI + DIP" filter covers both.
- **Checked** (`pinesim.selftest_rsi`; `rsi_rule_direct` is the plain rule on the RSI's own
  candles, `simulate_rsi(..., full=True)` the script's sampling):
  - Thin synthetic tape, a 15m RSI at the 1h close: the plain rule gives 24 RSI / 16 dips / 20
    DIP. The script gives the same on 15m, 5m, 3m and 1m charts, where the 1m chart had 7 late
    DIPs and 11 bars sampling two candles. A 10m chart keeps the RSI marks and draws no DIP; a
    1h chart draws nothing.
  - Yahoo 5m bars, 08-20 → 11-12, for OMH, NCPL, SDEV, USDE, CLRO and VIVK: 110 RSI, 96 dips
    and 113 DIP, each name the same as the plain rule.
  - OMH on the operator's night, in Tashkent time: RSI cross at the 00:00 close, the dip starts
    at 01:30 (RSI 30.9 / MA 31.0, 8.01), DIP #1 at 02:00 (31.4 / 31.3, 8.09, stop under 7.90).
    The operator had marked 01:20–02:00 by eye.
  - Not checked: the Pine itself, which can't be compiled here, and whether a DIP is worth
    taking.

### 17.3 The LIFT above a DIP (script v38, 2026-11-14; removed in v39)

> **Removed in script v39 (2026-11-15)**, a day after it was built, in the same request that
> added the MACD cross after a DIP (§17.4). The level, its two plots, its five inputs, the
> `LIFT` message and the DIP's `| lift` field are gone from the script; the server no longer has
> stage `lift` (a `LIFT …` message gets 400, a saved LIFT switch is dropped, stored `lift` rows
> aren't listed) and the dashboard has no LIFT pill. The DIP's `alert()` is back in section 3.
> The code is in git at v38 (`7c7b4b9`); `pinesim.lift_rule_direct` and the `lifts` of
> `simulate_rsi` stay for research. What follows is the record of the LIFT as it was.

**The ask.** The operator likes the DIP, but "most of them just keep going lower after the DIP
candle". In their paper account they rest a buy stop-limit 8% above the latest DIP and cancel it
if the price keeps falling. They don't do it on every DIP: "I usually check their price actions,
RSI, and previous behavior". After the measurement below: "lets add the +8% level (better
configurable) and alert to the script. I want to experiment with it."

**Measured first** (`apps/api/scripts/research/rsi-dip/`, 60 days of Yahoo 5m bars, the 342 tickers
of that week's alerts, 4,591 replayed DIPs). The +8% level is reached on 30% of the DIPs. After
it the price is lower on average an hour later and at the session's end, in both halves of the
data, and about one fill in three ends the session higher. A +8% move from any other close of the
same names does the same. So LIFT marks the operator's level for their own selection; it is not
a signal to take blind.

**The rule** (script section 5, after the EMA section because its inputs must be last):

1. A DIP alert sets a level at the DIP's price × (1 + `rsLiftPct` %). The DIP's price is its
   candle's close, the price in the alert.
2. **LIFT** fires on the first bar after the DIP candle that reaches the level:
   - "Touch" (the default): the bar's high is at or over it, where a buy stop triggers;
   - "Close above": the bar closes at or over it.
3. A newer DIP on the ticker moves the level to its own price ("the latest DIP").
4. The level goes after `rsLiftDays` sessions have begun since the DIP without a LIFT (0 = it
   stays until the next DIP).

One LIFT per DIP. A DIP judged a bar late already belongs to the candle before, so its level takes
over before that bar is checked; a DIP on the bar that closes its candle takes over after it.

**Inputs** (the last five, shown in the "RSI cross" group): `rsLiftOn` (on), `rsLiftPct` (8),
`rsLiftBy` ("Touch" | "Close above"), `rsLiftDays` (3), `rsLiftShow` (on).

**The messages:**

- The DIP gains `| lift 40.53`, the level it sets, when the lift is on.
- `LIFT KRMN 40.55 | lift 40.53 | base 37.53 | up 8 | stop 37.2 | dip 1 | after 290m | by touch | candle 10 | tf 30S`
  - `lift` the level reached, `base` the DIP's price, `up` the setting in %;
  - `stop` and `dip` the DIP's stop and its number in the dip;
  - `after` minutes since the DIP candle closed, `by` touch or close, `candle` the RSI's timeframe.
- The DIP's `alert()` moved to section 5, since its message needs the lift's input.

**The chart.** A magenta line at the level from the DIP until it is reached or goes, and a magenta
**LIFT** label above the bar that reached it. Both need a chart that shows the DIP (`rsDipOk`). With
"Close above" the mark uses the chart's own bars, so on a 10m chart it can sit a bar later than
the 30s alert.

**Our side** (stage `lift`; fields `lift_level`, `lift_base`, `lift_pct`, `after_min`, `lift_by`,
`stop`, `dip_n`, `candle_tf`; a DIP row carries `lift_level` too):

- **Its own ⚙ switch, LIFT**, listed after DIP. A list saved before v38 gives it the DIP's value
  (`SPLIT_FROM` in `readStoredStages`); the operator's had DIP on, so LIFT started on. Telegram
  mute slug `tv_lift`.
- Announced like the DIP: off Momentum too, no cap. One per DIP, so nothing to merge.
- Dashboard: a pink LIFT pill with `+8%` beside it, in the RSI's thread, live for an hour. Its
  row leads with `reached $X (+8%)`; the expanded row adds the DIP's price, the DIP's stop and
  how long it took. A DIP's row now shows `lift $X (+8.0%)`, the price for the buy stop.
- The entry sound, on or off Momentum. "Show only Momentum tickers" keeps it. History's filter
  is "RSI + DIP + LIFT".

**Checked** (`pinesim.selftest_rsi`; `lift_rule_direct` is the plain rule on the fine bars,
`simulate_rsi(..., full=True)['lifts']` the script's sampling): on the thin synthetic tape, 8 of 20
DIPs reach a 4% level, the same on 15m, 5m, 3m and 1m charts. On a calmer tape a level that lives
one session gives 6 LIFTs against 7 without a limit, and the charts agree. Not checked: the Pine
itself on TradingView.

**To grade.** Every LIFT row has the price, the level and its DIP's price, and the operator's own
picks are a subset of them. Compare what followed a LIFT with what followed the DIPs that never
got one, on the live rows, after two or three weeks.

### 17.4 The MACD cross after a DIP (script v39, 2026-11-15; removed in v44)

**The ask.** "entering alone on the DIP is not easy, chart can keep going lower, that's why lets
add macd line cross over zero line after the latest DIP, I want to experiment with it." The
operator's layout: a 5m chart with TradingView's standard MACD under it, and the RSI cross set to a
10m RSI checked at 1h. They read it by hand first: "get the latest DIP … and wait for the MACD line
cross the zero, and most of them could reach 10-15% change".

**Measured first** (`apps/api/scripts/research/rsi-dip/dip_macd_cross.py`, 60 days of Yahoo 5m
bars, 4,591 replayed DIPs). The 5m MACD line crosses above zero after 70% of the DIPs, a median
3.3 hours later and about 1% above the DIP's price. What follows that cross is no better than what
follows the DIP itself: +10% within three sessions on 29% of them in the first half of the data and
40% in the second. In the week of 11-02 it was 51%, which is the stretch a 5m chart shows. So MACD
is the operator's confirmation for the DIPs they pick, built to be tried; it is not a measured
edge.

**The rule** (script section 5, after the EMA section because new inputs go last):

1. A DIP alert starts a wait. A newer DIP on the ticker starts it over ("the latest DIP").
2. The **MACD line** is the EMA `mcFast` (12) minus the EMA `mcSlow` (26) of the closes of `mcTf`
   candles (5m). That is the blue line of TradingView's MACD on that chart. The signal line and
   the histogram are not used.
3. **MACD** fires at the first close of an `mcTf` candle where the line is **above zero after
   being at or under it at the close before**. A line already above zero at the DIP has to come
   back under it first.
4. A MACD candle that closed with or before the DIP's own candle doesn't count.
5. The wait ends after `mcLife` (3) sessions have begun since the DIP's candle without a cross
   (0 = it lasts until the next DIP).

One MACD per DIP.

**How, on any chart.** Like the RSI and the EMA cross, one `request.security` (extended session,
lookahead on, `[1]`) returns the two EMAs after the last finished `mcTf` candle, and the bar's
close makes them live: `mcLine = (αf·close + (1−αf)·prevFast) − (αs·close + (1−αs)·prevSlow)`. The
line is sampled on the bar that closes an `mcTf` candle, or on the next bar if that one had no
trades (`| late`, drawn one bar back). A late sample is announced on a new day's first bar too,
like a late RSI or DIP, with the price the candle closed at. Each bar runs in this order: the late
sample, the sessions' count, a late DIP's wait, the bar's own sample, an on-time DIP's wait. So a
candle that closed with the DIP's candle is judged under the DIP before it.

`mcOk` is where it runs: the chart shows the DIP (`rsDipOk`), its bars are no longer than `mcTf`
and they divide it. With the operator's settings that is a 5m, 1m or 30s chart; a 10m chart shows
the DIP and no MACD mark. The marks are the same on every such chart when `mcTf` divides the RSI's
timeframe (5m and 10m do).

**Inputs** (the last six, shown in the "RSI cross" group): `mcOn` (on), `mcTf` (5), `mcFast` (12),
`mcSlow` (26), `mcLife` (3), `mcShow` (on).

**The message**, from the 30s alert only:

`MACD KRMN 38.12 | macd 5 12 26 | base 37.53 | stop 37.2 | dip 1 | after 200m | candle 10 | tf 30S`

- `macd` its timeframe and the two lengths;
- `base` the DIP's price, `stop` the DIP's stop (a tick under the dip's low), `dip` the DIP's
  number in its dip;
- `after` minutes since the DIP candle closed, `candle` the RSI's timeframe;
- `| late` when the MACD candle's closing bar had no trades.

**The chart.** An aqua **MACD** label under the bar that closed the crossing candle. Two plots,
the script's last.

**Our side** (stage `macd`; fields `macd_tf`, `macd_fast`, `macd_slow`, `dip_px`, `after_min`,
`stop`, `dip_n`, `candle_tf`, `late`):

- **Its own ⚙ switch, MACD**, listed after DIP, in LIFT's place. A list saved before v39 gives it
  the DIP's value (`SPLIT_FROM` in `readStoredStages`), so with the operator's switches (PULLBACK
  and DIP on) it starts on. A saved LIFT is dropped. Telegram mute slug `tv_macd`.
- Announced like the DIP: off Momentum too, no cap. One per DIP, so nothing to merge.
- Telegram: "after the DIP at $37.53, the 5m MACD line crossed above zero (3h 20m after it)", then
  the move from the DIP, the DIP's stop and how far it is, the two lengths, the RSI's timeframe.
- Dashboard: a teal MACD pill in the RSI's thread, live for an hour. Its row leads with the move
  from the DIP's price. The entry sound plays on or off Momentum, and "Show only Momentum tickers"
  keeps it. History's filter is "RSI + DIP + MACD".

**Checked** (`pinesim.selftest_rsi`; `macd_rule_direct` is the plain rule on the fine bars,
`simulate_rsi(..., full=True)['macds']` the script's sampling). On the thin synthetic tape, with a
15m RSI: a 5m MACD gives 7 marks on the 5m and 1m charts, a 3m MACD 8 on the 3m and 1m charts, a
15m MACD 7 on the 15m, 5m, 3m and 1m charts, each the plain rule's candle, DIP and number; 5 of the
1m charts' marks come a bar late. A 15m chart with a 5m MACD gives none, as does the switch off. A
slow line (150 / 400) with a one-session wait gives 2 of 4, the same on the 5m and 1m charts. The
message contract is in `verify-tv-setups.ts`. Not checked: the Pine itself on TradingView, which
can't be compiled here.

**To grade.** Each MACD row has its price, its DIP's price and stop, and the minutes between them.
After two or three weeks of live rows, compare what followed a MACD with what followed the DIPs
that never got one, and with the DIP's own price as the entry.

## 18. The EMA cross over VWAP (script v35, 2026-11-13)

**The ask:** "I want to experiment a new setup - ema crosses over vwap … notified when ema crosses
up the vwap (for example, 9 ema crosses up the session vwap in 3 min chart timeframe)". Built
without grading, as the fourth setup.

- **The rule.** The EMA (`emLen`, 9) of a timeframe's closes (`emTf`, 3m) against a VWAP line, at
  each close of that timeframe's candles: **above the line now, at or under it at the close
  before**. The lines are the script's own: session by default (`emSession`), month and year as
  switches (`emMonth`, `emYear`), each with its own state.
  - A line's first candle after its anchor restarts can't fire. For the session line that is
    the day's first candle: the "cross" there is the line starting over.
  - Gainers only by default (`emGainOn`, the filter at the top), inside the alert window.
  - `cross N` counts the day's crosses sent on the line.
- **How.** Like the RSI: `request.security(…, emTf, ta.ema(close, emLen)[1], lookahead_on)`
  returns the EMA after the last finished candle, and `emLive` adds the bar's close. Each line
  is an `EmaLine` object stepped by `crossUp()`. The sampler takes a candle on the bar that
  closes it, or late on the next bar from `[1]` (`| late`).
  - A late sample across the day's end is **not announced** (state only): the 11-10 audit found
    RETESTs for yesterday's candle arriving the next morning.
  - Order on one bar: the late sample, then the anchors' restarts, then the bar's own close.
- **The message**, from the 30s alert only. Every value is the sampled candle's:
  `EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | mVWAP 7.5 (+7.9%) | ema 9 8.03 | line session | candle 3 | cross 1 | day high +25% | vwap 30s | tf 30S`
- **The chart.** The EMA line (aqua) and an orange **EMA** marker on a chart no bigger than the
  EMA's timeframe whose bars divide it (`emOk`): 3m, 1m or 30s for a 3m EMA. A VWAP line only
  this setup uses gets its own plot. Inputs and plots are last, so nothing shifts.
- **Our side** (stage `ema`, fields `candle_tf` / `cross_n` / `ema_len` / `ema` / `late` and the
  VWAP levels):
  - Announced like CROSS: its own ⚙ switch **EMA** (the operator's saved list predates it, so
    they tick it), Momentum names only unless the day high is ≥ +30%, and quiet past
    `TV_SETUP.em_cap` (3) crosses on a line in a day. Telegram mute slug `tv_ema`.
  - The duplicate key includes the EMA's timeframe; re-deliveries inside 20 s drop.
  - Dashboard: an orange EMA pill with `3m/9` and the day's number, live for 15 minutes, its
    own thread per line, History filter "EMA", the CROSS sound on Momentum names.
- **Checked** (`pinesim.selftest_ema`; `ema_rule_direct` is the plain rule on the EMA's own
  candles, `simulate_ema` the script's sampling):
  - Thin synthetic tape: 60 crosses by the plain rule; the script gives the same 60 on a 3m
    chart and on a 1m chart (10 of them a bar late); nothing on 2m and 5m charts; none on a
    day's first candle.
  - Yahoo 1m bars, 7 days, for OMH, NCPL, SDEV, USDE, VIVK and CLRO: 60 crosses, each name the
    same as the plain rule, about 1.4 per stock per day in regular hours (that data has no
    pre- or post-market volume, so no VWAP there).
  - Not checked: the Pine itself, and whether the cross is worth trading.
- **Its VWAP is ours.** With "VWAP lines from: 30s bars" the session line can sit a little off
  TradingView's built-in VWAP on a 3m chart (§16.9), so a cross on the operator's own EMA + VWAP
  indicators can differ by a candle from ours.

### 18.1 The filter (script v36, 2026-11-13)

**The ask** (PARA on a 3m chart, 11-12 and 11-13): "is there anyway we can filter/optimize the
false ones?", with a video whose optimized settings (ADX 36, a 60-minute window, a 1.5 ATR stop,
a 3R target) made money on 35 trades and lost on 287.

**Measured first** (`apps/api/scripts/research/ema-vwap/`, its README has the table). The v35 rule
replayed on every Momentum row, 08-14 → 11-13: 3,768 crosses on 3m candles, split in sample
(before 10-09) and out of sample. "False" = a candle closes back under the VWAP within 5 candles.

- About half the crosses are false (49% / 47%), and the plain cross loses in both halves: −0.20R /
  −0.22R with a stop under the cross candle's low and a 2R target. No filter makes it profitable.
- Three things mark the worse crosses in both halves, and on 5m candles too:
  - the hour: before 07:00 ET, 64% / 60% false and −0.42R / −0.45R;
  - a short stay under the line: fewer than 5 candles under it before the cross, 56–62% false;
  - chop: the more EMA / VWAP crossings in the 20 candles before, the more false (none 43%, two
    53%, five or more 64%).
- The video's ADX ≥ 36 does nothing here, and the cross candle's volume helps in sample only. A
  high RSI or a 20-candle-high close cut the false rate, not the loss.
- The three together keep 61% of the crosses. Kept: 44% / 41% false, −0.16R / −0.16R. Dropped:
  57% / 57% false, −0.26R / −0.31R.

**The rule.** A cross is **weak** when any of these holds (group "EMA cross over VWAP", the last
four inputs):

- its candle opened before `emFromHour` (7) New York time;
- the EMA had been at or under the line for fewer than `emMinUnder` (5) candles before it;
- the EMA and the line crossed more than `emMaxFlips` (2) times in the 20 candles before.

`emFilterOn` (on) switches it off: then no cross is weak, as v35.

**How.** Each `EmaLine` keeps `under` (closes in a row at or under the line) and, beside it, an
array of its last 20 closes (1 = above). At a cross, `ran` takes `under` and `flips` counts the
changes in the array; both are read before the cross's own close goes in. A line's restart (the
day's first candle for the session line) clears them. The hour is the candle's own, by its open
(`time(emTf)`), so a late sample reads the candle before.

- Every cross is still sent. The message gains `| under N | flips N` after `cross N`, and
  `| weak` after them when weak:
  `EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 0 | under 3 | flips 4 | weak | day high +25% | vwap 30s | tf 30S`
- A weak cross doesn't take a day's number: `cross N` counts the strong ones, and a weak message
  carries the count so far (0 before the first). So chop can't use up `em_cap`.
- With several lines on one bar, the message is weak only when none of its lines is strong, and
  its numbers are the strong lines'.
- The chart: a strong cross keeps the orange **EMA** label; a weak one gets a small gray **ema**
  (two plots, last).

**Our side.** Fields `under_n`, `flips_n`, `weak` (parsed after a `|`, stored in the row's
`meta`). The gate keeps a weak EMA cross quiet whatever else holds; `routes/tv.ts` names the
reason `weak`, and the log line says so. Telegram never gets it.

- 📐 sidebar: a weak cross never becomes a ticker's row. It stays in the day trail of an expanded
  row, dimmed, with "weak".
- Setups history: listed with "weak" beside the pill, and counted in the header
  (`12 EMA (5 weak)`), so they can be graded against the strong ones later.
- Merging copies uses the readings too (`emaEventKey`), since two weak crosses carry one `cross N`.

**Checked.** `pinesim.selftest_ema`: on the thin synthetic tape, 22 of 60 crosses are weak (17
before 07:00, 4 short, 1 chop); the script's sampling gives the plain rule's readings and
verdicts on the 3m and 1m charts and numbers the strong ones 1, 2, … per day; with the filter
off it is v35. Not checked: the Pine itself on TradingView.

**To grade** (after a week or two of rows): strong against weak from `tier_events`
(`meta->>'weak'`), by the study's "false" and by B. If the weak ones aren't worse live, the filter
goes.

### 18.2 The BOUNCE after a cross (script v37, 2026-11-13)

**The ask** (PARA on 3m with v36's marks): "maybe, pullback or bounce from ema and/or vwap can
help?"

**Measured first** (`research/ema-vwap/ema_pullback_study.py`, table in its README): the same 3,768
crosses, and for each the first entry within 10 candles after the cross candle.

- A bounce (a candle's low down to the EMA or the VWAP, then a green close above the EMA) comes
  on about 44% of the crosses.
- Those entries close back under the VWAP within 5 candles 37% / 35% of the time (in / out of
  sample), against 49% / 47% for buying the cross; B is −0.10R / −0.06R against −0.20R / −0.22R.
- It holds on 5m candles, with a 5 or a 20 candle wait, and with tighter touches. The control (the
  next green candle, no touch) does no better than the cross per trade in sample.
- The crosses that never give a bounce are mostly the failures (68–71% false), not runs that got
  away. No version is positive in both halves.

**The rule** (per line, on the EMA's own candles; stage `bounce`):

1. A **sent** cross arms the wait (`arm()`), weak or strong. A newer cross starts it over.
2. At each later candle close (`stepBounce()`), in this order:
   - the candle's low at or under the EMA × (1 + `emBncTolE` %) or the line × (1 + `emBncTolV` %)
     is a **touch**; from the touch on, the lowest low is kept;
   - a close under the line ends the wait;
   - else, after a touch, a close above the candle's open and above the EMA is the **BOUNCE**;
   - else the wait ends after `emBncWait` candles.
3. The day's end ends every wait. A late sample across it isn't announced.

One bounce per cross. A bounce after a weak cross is weak: sent with `| weak`, drawn gray, not
counted in `bounce N`.

**Inputs** (the last five of "EMA cross over VWAP"): `emBncOn` (on), `emBncFrom` ("EMA or VWAP" |
"EMA" | "VWAP"), `emBncWait` (10), `emBncTolE` (0), `emBncTolV` (1).

**How.** The wait's state lives in `EmaLine` (`armed`, `age`, `hitE`, `hitV`, `lowP`, `weakX`, `bn`).
The candle's open and low are built from the chart's bars (`emCO` / `emCL`, and `emCOp` / `emCLp`
for a late sample). On one sample the bounce of an earlier cross is judged and read before the
cross, which re-arms.

**The message:**
`BOUNCE PARA 0.1021 | stop 0.0985 | sVWAP 0.0975 (+4.7%) | ema 9 0.099 | line session | from ema+vwap | candle 3 | bounce 1 | since 3 | day high +25% | vwap 30s | tf 30S`

- `stop` = a tick under the pullback's low; `from` = what the pullback came down to; `since N` =
  candles after the cross candle; `| weak` after `since` when its cross was weak.

**The chart:** a lime **BNC** label; gray **bnc** after a weak cross (four plots, last).

**Our side.** Fields `stop`, `bounce_n`, `since_n`, `bounce_from`, `weak`, and the EMA's
`candle_tf` / `ema_len` / `ema`.

- It rides the EMA's ⚙ switch (`stageSwitch('bounce') === 'ema'`, shown as **EMA + BOUNCE**), like
  the DIP rode the RSI's until 11-13. Telegram mute slug `tv_bounce`.
- Announced like the cross: Momentum names or a day high ≥ +30%, quiet past `em_cap` (3) on its own
  `bounce N`, quiet when weak.
- Dashboard: a lime BOUNCE pill in the EMA's thread, live for 15 minutes, the row leading with
  `bounce · stop $X (−3.5%)`; the CROSS sound; History filter "EMA + BOUNCE".

**Checked.** `pinesim.selftest_ema`: 37 bounces after 60 crosses by the plain rule
(`ema_bounce_direct`); the script's sampling (`simulate_ema(full=True)`) gives the same ones, lows,
counts and weak flags on the 3m chart and on the 1m chart with missing minutes (7 a bar late). Not
checked: the Pine itself on TradingView.

**To grade** with the filter: bounces against crosses from `tier_events`, strong and weak apart.

### 18.3 The band as the line that crosses (script v40, 2026-11-15)

**The ask.** "can we make EMA Cross use BollingerBands upper row instead of EMA? So, add this to
settings so I can switch between EMA and BB Upper row? We have a bb upper row already which we use
for VWAP+BB Cross (btw, that bb appears only if VWAP+BB Cross enabled)". While it was being built:
"or, could we do both?" Built without measuring, as an experiment on a setup the operator wants to
improve.

**The input** (the script's last): "EMA cross: the line that crosses the VWAP" = **EMA**, **BB
upper** or **Both** (`emSrc`; the default is Both). With Both the two lines run side by side, each
with its own state, day's numbers, alerts and marks.

**The band** is the VB's: `vbBbTf` (45S), `vbLen` (20) and `vbMult` (2). `emBand()` builds it the
way `vbStep()` does, from the alert timeframe's bars (`vbTf`, 30s): the BB timeframe's last
`vbLen − 1` finished closes plus the forming one, mean + `vbMult` × their standard deviation. On a
chart bigger than the alert timeframe, `request.security_lower_tf` replays those 30s bars inside
each chart bar and the script takes the band at the last one. So the alert and every chart read
one line. `emBbOk` is where that holds: a chart of the alert timeframe or a multiple of it, with a
band timeframe no smaller.

**The rule** is the EMA cross's, with the band in the EMA's place (script section 4b):

- It is sampled at each close of the EMA's candle timeframe (`emTf`, 3m). A candle whose closing bar
  had no trades is sampled on the next bar (`| late`), never across the day's end.
- A cross is the band above the VWAP line at that close and at or under it at the close before. The
  day's first candle can't fire.
- The same lines (`emSession` / `emMonth` / `emYear`), gainer filter and alert window apply.
- The v36 filter applies with the band's own readings: the candle's hour, the candles the band had
  been at or under the line, and its crossings in the 20 candles before. Those thresholds were
  measured on the EMA, not on the band.
- Each line keeps its own `cross N` for the band, apart from the EMA's.
- **No BOUNCE** follows a band cross. The bounce is a pullback to the EMA and stays with the EMA's
  crosses (it runs when the EMA is a chosen line).

The band usually sits above price, so it crosses the VWAP before price or the EMA does. It is an
earlier heads-up, often with the price still under the line.

**Where it runs.** `bbOk`: the setup on, the band chosen, a chart no bigger than `emTf` whose bars
divide it, and `emBbOk`. With the defaults that is a 3m, 1m or 30s chart. `emOk` (the EMA's
crosses, line and marks) is the same with the EMA chosen.

**The message** is the EMA's with the band in the place of `| ema 9 8.03`:

`EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 45S | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S`

`upper` is the band with the price against it, `bb` its timeframe, as in a CROSS.

**The chart.** The band is drawn (orange, plot "BB upper (EMA cross, v40)") wherever its crosses
run and the VB isn't already drawing it on that chart, so it shows with the VB setup switched off
too. A cross is a maroon **BB** label under the bar; a weak one a small gray **bb**. Five plots, the
script's last. v39's six MACD inputs are now declared with the EMA section's, so that `emSrc` can
come after them and before the code that reads it; their order in the Inputs didn't change.

**Our side.** Stage `ema`, nothing new in the parser: `upper`, `upper_pct` and `bb_tf` were already
read for any message. `emaByBand(sig)` is true for an EMA-stage signal with a band timeframe and no
EMA.

- The same ⚙ switch (EMA + BOUNCE), cap (`em_cap` on its own `cross N`), Momentum rule and weak
  rule as an EMA cross. Telegram slug `tv_ema`.
- The gate's duplicate key carries `|bb`, so an EMA cross and a band cross of the same candle are
  two events.
- Telegram: headline **BAND**, "the 45s BB upper band crossed above the session VWAP (at the 3m
  close)", then the band and the price against it, the count and the filter's readings.
- Dashboard: an orange pill reading **BAND** with the timeframes (`3m/45s`), in its own thread per
  line (`bd:`) beside the EMA's; the row shows the band where an EMA row shows the EMA.
- `tier_events` rows carry `upper`, `upper_pct` and `bb_tf`, which is how to tell them from EMA
  rows when grading (`meta->>'bb_tf' is not null`).

**Checked.** `pinesim.selftest_ema` with `src='bb'` (`bb_upper_series`, `ema_rule_direct`,
`simulate_ema`): with a 1m band 56 crosses and with a 2m band 45, the script's sampling giving the
plain rule's crosses, numbers, readings and verdicts on the 3m chart (replaying the 1m bars) and on
the 1m chart with missing minutes; no bounce; no marks on a chart under the alert timeframe, with a
band timeframe under it, or on a chart that doesn't divide the candle. The message contract is in
`verify-tv-setups.ts`. Not checked: the Pine itself on TradingView, and whether a band cross is
worth anything. In the replica the alert timeframe is 1m; TradingView's 45s band from 30s bars has
no counterpart there.

**To grade** after a few weeks of rows: band crosses against EMA crosses on the same names and
days (false within 5 candles, and the result with a stop under the line), strong and weak apart.

### 18.4 Momentum list only, a ⚙ rule (server, 2026-11-15)

**The ask.** After the MACD measurement: "btw, ema cross must be checked only with momentum list".
The studies already were (their bars are Momentum rows). The live alert had one exception, shared
with the VB: off our Momentum list, a message whose day high was +30% or more still announced
(`vb_fresh_gain`). Asked whether to drop it for the EMA: "yes, please, also, make it configurable
if possible".

**The rule.** An EMA cross, a band cross (§18.3) or a BOUNCE announces only when the ticker is in
the latest cycle's Momentum rows. Off the list it is stored quietly (`why` offlist) whatever its day
high. It is the default (`TV_SETUP.em_momentum_only`).

**The setting.** ⚙ → 📐 Stages that alert → **EMA / BAND / BOUNCE: Momentum list only**, a
checkbox under the stage switches, ticked by default. Unticked, those three follow the VB's rule
again: off the list, a day high of +30% or more announces.

- It is global and server-side like the switches: `GET /api/tv/settings` returns `ema_momo_only`,
  and `PUT /api/tv/settings` takes `announced` and / or `ema_momo_only` (either alone changes only
  that one).
- It is stored in `app_settings` under `tv_alert_rules` as `{ ema_momo_only }`
  (`readStoredRules`); no row means the default. The gate reads it once on boot
  (`TvSetupGate.setEmaMomentumOnly`) and on each save.
- CROSS and RETEST keep their own rule (Momentum names, or a +30% day high). RSI, DIP and MACD
  announce off the list as before.

The script side is unchanged: it can't see our list, so it keeps its own gainer filter (`emGainOn`)
and sends every cross; the server decides what pings.

### 18.5 The band's middle-line test (script v41, 2026-11-16)

**The report.** A day after v40: "Regarding our new Bands setups, they are working very well"
(RBNE and GP, 1m charts: the first candle of the run takes the band over the VWAP). "But, I turned
out bb upper row moves away from price if it drops too fast, and crosses up the near vwap" (CLRO,
two BB marks while the price was falling away from the band and the VWAP).

**Why it happens.** The upper band is the average of the last 20 closes plus two standard
deviations. A fast drop lowers the average a little and raises the deviation a lot, so the upper
line rises. Near the VWAP that reads as a cross.

**The test.** At the cross candle's close, is the close **under the band's middle line** (that
20-close average)? A price that lifts the band closes above the middle; one that falls away closes
under it. With `bbMidOn` (the last input, on) such a cross is weak: drawn as the small gray **bb**,
sent with `| weak`, without a day's number, and stored quietly by the server. Every band cross's
message now carries the middle line after `bb`:

`EMA CLRO 4.88 | sVWAP 5.22 (-6.5%) | upper 5.24 (-6.9%) | bb 45S | mid 5.04 (-3.2%) | line session | candle 3 | cross 0 | under 6 | flips 1 | weak | …`

`mid` is the line and the price against it. `emBand()` returns the middle beside the band, the
lower-timeframe replay carries both, and `bbSample()` takes the sampled close and middle. The
middle line has its own plot, "BB middle (EMA cross, v41)", hidden until switched on in Style. One
input and one plot, both last: nothing shifts.

**Measured first** (`apps/api/scripts/research/ema-vwap/band_cross_study.py`; README has the
table). 08-14 → 11-14, the upper band of 20 one-minute closes, 5,563 band crosses on 3m candles,
split at 10-09:

| in / out of sample | crosses | a close under the cross candle's low within 5 | 5 candles later | stop under the candle's low, 2R |
|---|---:|---:|---:|---:|
| all band crosses | 3,102 / 2,461 | 41% / 36% | −0.41% / −0.13% | −0.20R / −0.17R |
| close at or above the middle (74% / 73%) | 2,286 / 1,803 | 45% / 40% | −0.64% / −0.49% | −0.28R / −0.24R |
| **close under the middle** (26% / 27%) | 816 / 658 | 30% / 26% | +0.22% / +0.84% | +0.21R / +0.26R |

- The test separates two different events cleanly: about a quarter of the band's crosses are made
  by a drop. 1m and 5m candles give the same picture.
- **They are not the worse ones on this data.** After a drop-made cross the price bounced more
  often than not, and the crosses made by a push lost on average, in both halves. On names already
  on our screen a fast dip tends to snap back and a pop tends to fade.
- **What the data can't see:** a name's bars start when it reaches our screen, and the band needs
  20 of them. The first push of a move from flat — RBNE's and GP's first candle, the kind the
  operator calls working very well — happens before that. The "push" rows above are pops inside a
  run that was already on the screen.
- So v41 marks the drop-made cross as a different event and keeps it quiet by default, which is what
  the operator asked for; it does not show that it is a bad trade. The rows carry `bb_mid_pct`, so
  the two kinds can be graded live.

**Our side.** `bb_mid` and `bb_mid_pct` are parsed from `| mid` and stored on band rows
(`emaFields`). Telegram says "price −3.2% under the band's middle (the band widened on a drop)" or
"price +10.1% over the band's middle". The dashboard's expanded row and history show the same; a
weak band cross never takes a sidebar row, as before.

**Checked.** `pinesim.selftest_ema`: with the middle-line test the crosses are the same and the
script's verdicts and numbers match the plain rule's on the 3m and 1m charts, with the v36 filter
on and off, for a 1m and a 2m band (`bb_upper_series` returns the middle too; `_band_drop`).
`verify-tv-setups.ts` covers the message. Not checked: the Pine itself on TradingView.

**To grade** from `tier_events` after a few weeks: band rows with `bb_mid_pct` under zero against
the rest, on what followed.

### 18.6 The BASIS cross: the basis of a separate band (script v42, 2026-11-16; removed in v44)

> **Removed in script v44 (2026-11-22)**, six days after it was built, at the operator's request
> (§20). It ran with its ⚙ switch off: about 1,000 rows a day on 11-19 and 11-20, none
> announced. Script section 4c, its 3 inputs, 5 plots and 2 `alert()` calls are gone; the server
> no longer has stage `basis` (an `EMA …` message carrying `| basis …` gets 400, a saved BASIS
> switch is dropped, stored basis rows aren't listed, including those stored as `ema` on
> 11-15 / 11-16) and the dashboard has no BASIS pill. The band's cross (§18.3, §18.5) is
> unchanged. The code is in git at v43 (`97546dd`); `pinesim.simulate_ema(src='bs')` stays.
> What follows is the record of the BASIS cross as it was.

**The ask.** Right after v41 (and after agreeing to keep the drop-made band crosses quiet rather
than ignore them): "can you add one more band? This time, it should be a separate bollinger bands
with configurable it's Length (let it be 1/2 by default), what I want is, the similar setup as our
bands cross, but this time I want to use Basis line. It should be a separate bb so I can change its
Length value". Built without measuring.

**The line.** A Bollinger Band's basis is its middle line: the average of its last Length closes.
This one belongs to a band of its own, so its settings don't touch the VB's band:

- `bsOn` (on), `bsTf` (the band's timeframe, 45S), `bsLen` (the length, **10**). The three inputs
  are the script's last.
- "1/2" was read as half the VB band's length of 20. With a length of 1 the basis is the close
  itself, and the cross is the candle's close crossing the VWAP.
- `bsBasis()` builds it like `emBand()`: the timeframe's last `bsLen − 1` finished closes plus the
  forming one, from the alert timeframe's bars, replayed on a bigger chart by its own
  `request.security_lower_tf`. `bsBbOk` / `bsOk` mirror the band's.

**The rule** (script section 4c) is the band cross's, through the same `bbSample()`: sampled at each
close of the EMA's candle timeframe (a late close on the next bar, never across the day's end), the
basis above the VWAP line now and at or under it at the close before, the day's first candle
excluded, the same lines, gainer filter and v36 filter (on the basis's own readings), its own
`cross N`. It is independent of "EMA cross: the line that crosses the VWAP": the EMA, the band and
the basis can all run at once. There is no BOUNCE and no middle-line test: the basis is a middle
line, and a drop lowers it.

**The message** is the EMA's with the basis in the place of `| ema 9 8.03`:

`EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | basis 8.03 (+0.7%) | bb 45S | len 10 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S`

`basis` is the line with the price against it, `bb` its band's timeframe, `len` its length. The
script's `emMsgBy(…, kind, mid)` builds all three kinds (`kind` = "ema" / "bb" / "bs"); `emMsg()` is
kept as the EMA's and the band's caller. (`| basis` was a RECLAIM field until v27; those stages are
no longer read, so the name is free.)

**The chart.** The basis is drawn in olive wherever its crosses run (3m, 1m and 30s charts with the
defaults). A cross is an olive **BS** label, a weak one a small gray **bs**. Five plots, last.
73 inputs, 43 plots, 16 `alert()` calls.

**Our side.** Still stage `ema`. `emaByBasis(sig)`: an EMA-stage signal with a basis and no EMA;
`emaByBand` now also requires no basis. New fields `basis`, `basis_pct`, `bb_len` (and `bb_tf`),
stored on basis rows.

- The same ⚙ switch (EMA + BOUNCE), cap, weak rule and Momentum-list rule (§18.4).
- The gate's key carries `|bs`: an EMA cross, a band cross and a basis cross of one candle are three
  events.
- Telegram: headline **BASIS**, "the 45s basis (10) crossed above the session VWAP (at the 3m
  close)", then the basis with the price against it, the count and the filter's readings.
- Dashboard: an orange pill reading **BASIS** with `3m/45s·10`, its own thread per line (`bs:`).

**Checked.** `pinesim.selftest_ema` with `src='bs'`: a 1m band of 10, 2 and 1 and a 2m band of 10,
the script's sampling giving the plain rule's crosses, numbers and verdicts on the 3m and 1m
charts; a length of 1 gives exactly the close's own crosses of the VWAP; no bounce. The message
contract is in `verify-tv-setups.ts`. Not checked: the Pine itself on TradingView, and whether a
basis cross is worth anything.

**To grade** later: basis rows (`meta->>'basis' is not null`) against band and EMA rows on the same
names.

### 18.7 BAND and BASIS as stages, each with its switch; the reloaded rows (server, 2026-11-16)

> Since v44 (2026-11-22) only BAND is left of the two: stage `basis`, its switch, slug and pill
> were removed with the BASIS cross (§18.6, §20). What this section says about BAND and about
> `storedSetupFields()` still holds.

**The report.** With the 📐 sidebar full of BAND pills, some `1m/30s` and some `1m/1m`: "can we
separate what band are these?" And with the ⚙ menu, where one "EMA + BOUNCE" switch covered
everything: "and, these ones also?"

**What the sidebar was showing.** The `1m/1m` rows were basis crosses (the operator's basis band is
on 1m candles). They read BAND because `GET /api/screener/alerts`, which gives a loaded page the
day's rows, copied the VB's fields from a stored row and none of the others. A reloaded row
therefore had a band timeframe and no basis, which is how a band cross looked. The same gap had
been there since v32: after a reload an EMA row lost its length (`1m/?`), a weak cross its `weak`
flag, and an RSI / DIP / MACD row its readings. Rows that arrived live over SSE were complete.

**Fixed.** `storedSetupFields(meta)` copies every stage-specific field a row stores (the lists
beside it mirror `vbFields` / `rsiFields` / `emaFields`), each only when the row has it, and the
endpoint spreads it into the setup info.

**Stages.** The band's cross and the basis's are stages now, `band` and `basis`:

- The script is unchanged and still heads all three messages "EMA". `parseTvMessage` sets the stage
  with `emaLineStage()`: a basis and no EMA → `basis`; a band timeframe and no EMA → `band`; else
  `ema`. A JSON body may name `band` / `basis` itself.
- Rows stored as `ema` on 11-15 / 11-16 are read the same way (`storedStage()`), so the dashboard
  sees them as BAND / BASIS. In SQL, tell a band row by `stage = 'band'` or by
  `stage = 'ema' and bb_tf is not null and ema is null and basis is null`, and a basis row by
  `stage = 'basis'` or `basis is not null`.
- **⚙ switches:** BAND (BB upper) and BASIS, after EMA + BOUNCE in the menu. A list saved before
  gives each the EMA's value (`SPLIT_FROM`), so with the operator's EMA switch on both start on.
  The BOUNCE still rides the EMA's. Telegram slugs `tv_band`, `tv_basis`.
- The gate, the cap (`em_cap` on each line's own `cross N`), the weak rule and the Momentum-list
  rule (§18.4, now labelled "EMA / BAND / BASIS / BOUNCE: Momentum list only") are unchanged:
  `EMA_STAGES` holds the four, `LINE_CROSS_STAGES` the three crosses.
- Dashboard: a maroon **BAND** pill and an olive **BASIS** pill (the chart marks' colours), each
  its own thread per line; History has BAND and BASIS filters and counts.

### 18.8 The band cross's basis line (script v46, 2026-11-24)

**The ask.** "Now, please, add own BollingerBands basis row to the BB setups, as we did for
Pullback." I started it as one line shared by the VWAP + BB cross and the band cross, in the
VWAP + BB cross group; the operator stopped that with the "EMA cross over VWAP" settings open
(the line set to "BB upper"): "I mean, bb basis for this bb setups of EMA Cross Over VWAP."

**What it is.** The pullback's basis line (§13.8) again, for the EMA cross setup: the basis
(middle line) of a Bollinger Band of its own timeframe and length, which is the SMA of that
timeframe's closes, read at each chart bar's close. A line only: no alert, no marker, no message
field, nothing on the server. The alerts need not be recreated for it.

| Input (group "EMA cross over VWAP", the script's last three) | Default |
|---|---|
| Band cross basis line (v46) | on |
| Band cross basis: its band's timeframe | 15S |
| Band cross basis: its band's length (the closes it averages) | 20 |

Drawn teal while the EMA cross setup and its own switch are on ("Band cross basis (v46)", the
script's last plot), whichever line the setup runs (EMA, BB upper or both). Script section 7:
the code of section 6 under `bbBs…` names, with two more requests at the end (ten in all).

**Not to be confused with** the band the cross itself uses. That one is the VWAP + BB cross's
band (its BB timeframe, length and StdDev), and its middle line is what the v41 test reads
(§18.5, the hidden plot "BB middle"). The new line is a separate band, so its timeframe and
length can be anything; and it is unrelated to v42's BASIS cross (§18.6, removed in v44), which
was a setup that alerted when such a line crossed the VWAP. With the pullback line's timeframe
and length the two lines are the same line drawn twice.

**Checked on TradingView before the paste** (through the MCP; NASDAQ:CIGL, a 30s chart, 1,000
bars of 11-20 and 11-23, on the exchange feed the operator bought on 11-23): v46 compiles with
no errors and the same six cosmetic warnings, 60 inputs and 33 plots, the new ones last; all 32
plots the saved v45 has are equal on the 997 bars the two runs share (3 VB crosses, 2 retests,
2 band crosses, 3 PULLBACKs among them); and the new line equals the pullback's line on all
1,000 bars, as it must with the same timeframe and length.

**Not measured** for the band cross. §13.9 measured the same idea for PULLBACKs (the basis's
direction at the alert separates them; entering at the close above the basis does not beat the
alert's price). The band cross can be measured the same way with
`research/ema-vwap/band_cross_study.py`'s crosses.

## 19. The 30s alert's year line, found through TradingView's MCP (script v43, 2026-11-18)

### 19.1 The finding

On 2026-11-18 the operator connected TradingView's MCP server (§19.4), and the first thing run
through it was the saved v42 on LXEO. On a 1m chart it reproduced a live band cross from the 30s
alert (11:44 ET) on the same candle and with the same lines:

| | the 30s alert's message | v42 run on a 1m chart |
|---|---|---|
| session VWAP | 2.91 | 2.9113 |
| band's upper line | 2.93 | 2.9277 |
| band's middle line | 2.87 | 2.8745 |
| month VWAP | 3.37 | 3.3667 |
| **year VWAP** | **3.64** | **4.7946** |

The year's VWAP from Finviz daily bars is 4.86, so the 1m chart was right and the 30s alert was
not. The same v42 run on a 30s chart gave 3.638: the script itself, on a 30s chart.

**In the stored rows** (`tier_events`, the year line the 1m alert sent against the one the 30s alert
sent, same ticker and day, each day's median):

| days | pairs | within 2% of each other | median 30s ÷ 1m |
|---|---|---|---|
| 10-05 → 10-28 (v14–v26) | 1,324 | 1,224 (92%) | 1.000 every day |
| 10-29 → 11-18 (v28–v42) | 882 | 116 (13%) | 0.62 – 0.95 by day, about 0.78 |

A tenth of the pairs are under 0.3: names that reverse-split or collapsed this year, where the
months before matter most (SMX 11-09: 272.52 from the 1m alert, 9.60 from the 30s one). Since
10-29 the 30s alert stored 1,383 rows whose setup named the year line (`line` holds `year`: 694
CROSS, 265 RETEST, 179 PULLBACK, the rest BROKEN / HELD / BAND / EMA / BASIS), 713 of them
announced, and every 30s message's `yVWAP … (…%)` was computed from it. The month and session lines
were not affected.

### 19.2 The cause

v14 builds the year line from this year's hourly bars with one `request.security(…, "60", …)`
"that reaches back to January". On a 30s chart that stops being true when the request comes after
a `request.security_lower_tf()` call. Four test scripts of about 20 lines, each run on LXEO's 30s
chart through the MCP, counting the bars each request sees:

| test script | hourly bars (first one) | daily bars | year VWAP, hourly / daily |
|---|---|---|---|
| A. an hourly and a daily request, nothing else | 1,837 (2026-01-02) | 763 | 4.794 / 4.864 |
| B. a lower-timeframe request first, then the same two | 833 (2026-06-30) | 34 | 3.638 / 3.241 |
| C. the same two first, then the lower-timeframe request | 1,837 (2026-01-02) | 763 | 4.794 / 4.864 |
| D. hourly before; hourly inside the lower-timeframe request's expression; hourly, daily and 10m after | 1,837; 1,837; 1,837 | 34 | (10m: 5,001 bars) |

So, on a 30s chart:

- A timeframe's bars **first asked for after a lower-timeframe request** load only as deep as
  100,000 30s bars would reach: 833 × 1h = 34 × 1 day = 5,001 × 10m = 3,000,000 seconds. (100,000
  is Premium's limit on lower-timeframe bars.) For hourly bars that is two to five months,
  depending on how many hours a day the name trades.
- A timeframe's bars are loaded **once**, by the first request for them (same ticker and
  timeframe); every later request shares them, including one nested inside a lower-timeframe
  request's expression (test D).

v28 (2026-10-29) added the request for the 30s bars that the VWAP lines are built from, and put
it above the year line's. From then the hourly bars were first asked for after a lower-timeframe
request. v26 and v27 had lower-timeframe requests too, but below the year line's, which is why the
break is at v28. On a 1m chart the full v42 reads the full line (4.7946 against test A's 4.794),
so the 1m alert and the operator's 2m / 5m charts were right throughout.

### 19.3 The fix (v43)

`anchorsBefore()` and its hourly request moved above the 30s-bar request, so the year's and the
month's sums are the script's **first request**; the VB's own hourly request (`vbAnchors()`,
inside `vbStep()`, also run inside the chart's replay) asks for the same ticker and timeframe and
shares the fully loaded bars. Nothing else changed: no input, plot, message or rule, so no Reset
settings; paste, save, recreate both alerts.

The script's other plain requests still come after a lower-timeframe one and are loaded to the
same depth, which is enough for them: the RSI's timeframe (10m: 5,000 bars), the EMA's (2m / 3m)
and the MACD's (5m: 10,000 bars). A new request that needs a long history (anything daily, or
months of hourly bars) must go above the first `request.security_lower_tf()`, or share a timeframe
already requested there.

`verify-tv-setups.ts` pins it: the hourly anchors are the first request; the VB's request names
the same ticker and timeframe; every other plain request after the first lower-timeframe one is
the RSI's, the EMA's, the MACD's or the hourly bars.

**Checked on TradingView before the paste** (the first version that could be): v43's comment-free
copy, sent through the MCP and run on LXEO's 30s chart, compiled with no errors and the same six
cosmetic warnings as v42, has 73 inputs and 43 plots, and reads a year line of **4.7945** where
v42 read 3.638 on the same chart (month 3.3665, session 2.9152, as before). The copy was typed
out by a subagent from the file, not sent byte for byte, so this checks the script's text as
closely as a careful transcription does.

**Not fixed:** the rows stored from 10-29 until v43's alerts started (11-18 about 12:14 ET). In them `yvwap`,
`ypx_pct` and any `line` naming `year` from the 30s alert (`tf = '30S'`) describe the short line.
Grade year-line setups from the 1m alert's rows, or from rows after v43.

**After the operator's paste (11-18; the new alerts' rows start between 12:13:25 and 12:14:33 ET):**
TradingView's saved script is version 43.0, and the 30s alert's year line moved to the full line on
the names where the two differ:

| ticker | 30s alert before | 30s alert after | the 1m alert / a full-history test script |
|---|---|---|---|
| TGHL | 1.2258 | 1.3052 (12:14:33) | 1.3126 / 1.3049 |
| FFAI | 1.2199 (1.2007 at 12:12:37) | 6.7015 (12:16:11) | 6.8964 / — |
| FLNA | 0.9503 | 1.3733 (12:15:00) | — |

So the short line is in the 30s alert's rows (`tf = '30S'`) from 2026-10-29 to 2026-11-18 12:13 ET.
**Still to do** with a full day of rows: the first query in §19.1's table again; the daily median of
30s ÷ 1m should be back at 1.000.

### 19.4 TradingView's MCP, and how we use it

TradingView's own MCP server (`https://mcp.tradingview.com/mcp`, OAuth with the TradingView
account, paid plans; Pine tools since 2026-11-16; docs at `https://www.tradingview.com/mcp/docs`).
The operator added it to Claude Code for this project on 2026-11-18
(`claude mcp add --transport http mcp-tradingview https://mcp.tradingview.com/mcp`, then `/mcp` →
Authenticate; a session started before the `add` doesn't list it). The saved script is
`USER;68db6697efdb4cdc87b8110d643ce8fe` ("mVWAP x BB basis setup"); its version there is the
number our script versions follow (42.0 = v42).

What it is for here:

- **A compile check before a paste.** Until now no script version could be compiled before the
  operator pasted it (v42's first paste failed on a reserved word). `validate_pine_script` and
  `run_pine_indicator` take the code as a tool argument, so the whole script is sent each time:
  send the comment-free copy from `research/vwap-setup/pine_strip.py` (120 KB → 71 KB, compiles
  to the same thing; its line map turns a message's line back into the script's).
- **Running the script and reading its plots**: `run_pine_indicator` with the saved script's id
  (nothing to send) or with code, on any symbol; inputs by id (`in_17` VB candle, `in_18` VB band,
  `in_46` EMA candle, …; `get_pine_script_info` lists the 73 inputs and 43 plots, which is also a
  check on their order). It accepts `30S` although its description lists 1m and up.
- **Small test scripts**, as in §19.2: the cheapest way to learn how TradingView behaves.
- `get_alerts_log` / `list_alerts` for what TradingView fired, when a delivery gap is suspected.

What to know:

- It runs under the operator's plan and data, **regular session only**: its session VWAP starts
  at 09:30, so compare a run with a live message after the open, on a name with little pre-market
  volume, or compare lines that don't depend on the session (band, month, year).
- A run of the full script returns the 73 inputs and 43 plots every time (about 10,000 tokens);
  ask for few bars (`return_bars`), and prefer a small test script for a narrow question.
- **Every call counts against a daily limit** (Premium: 50; since 2026-11-17). A `compile_timeout`
  must not be retried (repeats block Pine calls for an hour).
- It can save a script (`update_pine_script`), which advances the version counter; we don't,
  unless the operator asks: they paste from the repo, as before. It cannot create webhook alerts,
  so the two watchlist alerts are still recreated by hand.
- Its terms: personal use, no bulk downloads, no automated trading, no model training on its
  data. Interactive use only; nothing in `apps/api` calls it.

The compiler's only warnings on v42 are cosmetic: six `inline` inputs with titles (the "month
VWAP" / "year VWAP" tick boxes of PULLBACK, the VB and the EMA cross) "might not align" in the
settings window.

## 20. Three experiments removed (script v44, 2026-11-22)

### 20.1 What went and what stays

The operator: "I think we should remove some of our experimental setups. Let's remove RSI Cross
and Basis Cross. Pullback, VWAP + BB Cross, EMA Cross Over VWAP and it's Upper Band cross will be
kept." The RSI group in the script's settings holds the RSI cross, its DIP and the MACD cross
after a DIP; the last two can't fire without the first, so all three went.

| Removed | Built | What it sent while it ran |
|---|---|---|
| RSI cross (§17, §17.1) | v32, 11-08 | 519 rows, 377 announced, 11-09 → 11-13; switched off on the chart after |
| DIP after an RSI cross (§17.2) | v34, 11-12 | 185 rows, all announced, 11-12 → 11-13 |
| MACD cross after a DIP (§17.4) | v39, 11-15 | none: the RSI was off by then |
| BASIS cross (§18.6) | v42, 11-16 | 2,398 rows, 11-16 → 11-20; 54 announced, all on 11-16; about 1,000 a day with its switch off |

**Kept, unchanged:** PULLBACK (§13), the VWAP + BB cross with its RETEST (§16), the EMA cross
with its filter and BOUNCE (§18, §18.1, §18.2), and the band as the line that crosses, with the
middle-line test (§18.3, §18.5).

### 20.2 The change

**Script.** Sections 3 (RSI + DIP), 4c (BASIS) and 5 (MACD) are gone, with 19 inputs (73 → 54),
12 plots (43 → 31) and 5 `alert()` calls (16 → 11); `emMsgBy()` lost its `"bs"` branch. Two
names from the RSI section stay under those names because the EMA section uses them: `rsSym`
(the ticker with extended hours, for the EMA's request) and `rsChartSec` (the chart's bar in
seconds). Each removed spot has a one-line marker comment. The hourly anchors are still the
first request (§19); the plain requests after the first lower-timeframe one are now the VB's
hourly bars and the EMA's candles. 2,103 lines → 1,585.

**Four defaults became the operator's live settings.** v44 takes inputs out of the middle (the
RSI's, the DIP's, the MACD's) and the end (the BASIS's), so the saved values shift and the
indicator needs Reset settings once; a reset puts every input on its default. From the alerts'
own rows on 11-19 and 11-20 (every VB and band row `candle 2`, `bb 30S`; no `ema` row since
11-16):

| Input | Before | v44 |
|---|---|---|
| VB: candle timeframe | 5m | 2m |
| VB: BB timeframe (the band) | 45S | 30S |
| EMA: candle timeframe | 3m | 2m |
| EMA cross: the line that crosses the VWAP | Both | BB upper |

With "BB upper" the EMA's own crosses, its BOUNCE and its aqua line don't run until that input is
set to EMA or Both. Everything else the operator changed away from a default is not visible in
the rows and has to be set again by hand after the reset.

**Server.** `TvStage` is pullback, broken, held, cross, retest, ema, bounce, band. A message for
a removed stage (`RSI …`, `DIP …`, `MACD …`, an `EMA …` message carrying `| basis …`, or a JSON
body naming one) is not parsed, so the webhook answers 400 "Unrecognised alert message", as it
does for `LIFT …`; nothing is stored or announced, and a basis message is not read as an EMA or
a BAND cross (`emaLineStage()` returns null for it). A saved switch for a removed stage is
ignored (the operator's saved list read back as PULLBACK and BAND, as before), and
`PUT /api/tv/settings` rejects a removed name. `GET /api/screener/alerts` no longer lists the
removed stages' rows, including the 29 basis rows stored as `ema` on 11-16 (`storedStage()`
still names them, so they are skipped and not shown as EMA crosses). Telegram slugs `tv_rsi`,
`tv_dip`, `tv_macd`, `tv_basis` are gone.

**Dashboard.** No RSI / DIP / MACD / BASIS pills, threads, history filters, sounds or ⚙
switches; the ⚙ rule reads "EMA / BAND / BOUNCE: Momentum list only". "Show only Momentum
tickers" now hides every off-list setup (the RSI family was exempt). The how-to text states the
new defaults and v44's reset.

**Not removed:** the rows in `tier_events`; `pinesim.simulate_rsi` and
`simulate_ema(src='bs')` with their self-tests; the research in
`apps/api/scripts/research/rsi-dip/`. The script's code is in git at v43 (`97546dd`).

### 20.3 Checked before the paste

- **The code that is left is v43's.** Comments aside, v44 is v43 minus 394 code lines plus six
  lines that changed or moved: the four defaults, and the declarations of `rsSym` and
  `rsChartSec` (now beside their first use in the EMA section).
- **It compiles on TradingView** (the comment-free copy through the MCP, §19.4): no errors, the
  same six cosmetic warnings, 54 inputs and 31 plots with the titles in order.
- **It draws what v43 drew.** v43 (the saved script, with the four inputs set to v44's defaults)
  and v44 were run on NASDAQ:CIGL's 30s chart, 1,000 bars from 11-09 to 11-20, and compared plot
  by plot, matched by title: all 31 kept plots are equal on every bar — the three VWAP lines, the
  VB's band, the band cross's band and middle line, 6 PULLBACKs and 1 past the cap, 4 BROKEN,
  3 HELD, 3 VB crosses, 1 RETEST and 1 band cross. With "BB upper" as the line, the EMA's own
  crosses and BOUNCE drew nothing in either run, so that path rests on the first point.
  The method is two `run_pine_indicator` calls with `format: columns`, whose results the client
  saves to files, compared by `research/vwap-setup/pine_compare_runs.py`.

### 20.4 For the operator

1. Paste v44 over the script and Save (TradingView's version 44).
2. On the chart: the indicator's Settings → Defaults → **Reset settings**. The four inputs in
   §20.2's table land on the values the alerts were running; set again anything else that was
   changed by hand.
3. Delete and recreate both alerts (1 minute and 30 seconds).

Until then the v43 alerts keep sending BASIS messages, about 1,000 a day, and each gets 400.

## 21. TURN: the bounce off a basis that turned up (script v47, 2026-11-25)

### 21.1 The operator's definition

With v46's basis line set to 1 minute / 15 closes and a MACD 12 26 9 under a 1m chart, on three
moves of NIVF (14:55, 16:00 and 16:55 their time) and one of APUS:

> How can I catch such moves? If you closely look at them, you notice that for all of them, candle
> breaks the bb basis, the bb basis moving up, macd turned green, and price pulls back to bb basis
> line and bounces and this bounce is a signal.

> The most important part is, bb basis goes down (usually big drop), and after that, it starts
> moving up, price crosses it, and bounces (also, macd turns green).

After the measurement (§21.2): "I want to experiment with it, let's build it. Make a seprate setup
EMA Cross, with its own bb basis settings (macd usually standart)" — a setup of its own, apart
from the EMA cross, with its own basis settings and a standard MACD.

### 21.2 Measured before building

`research/ema-vwap/basis_bounce_study.py` (README, last section): 71 trading days of our 1m bars
on Momentum names, 23,475 bounces by the rule below without any fall condition, split at 10-09.

| the basis's fall before it turned | a day | reach +5% | reach +10% | 2R with a stop under the pullback's low |
|---|---:|---:|---:|---:|
| under 2% | 48 / 69 | 4.9% / 3.2% | 1.6% / 0.8% | −0.19R / −0.16R |
| 2% – 5% | 63 / 67 | 8.3% / 7.5% | 3.3% / 2.3% | −0.13R / −0.19R |
| 5% – 10% | 38 / 32 | 11.5% / 11.1% | 4.3% / 3.4% | −0.02R / −0.12R |
| 10% and over | 24 / 21 | 18.7% / 20.5% | 8.7% / 8.7% | −0.01R / +0.03R |

("Reach" = a bar high that far above the entry before a close back under the basis.) The fall is
the condition that counts, in both halves; the MACD and the rising basis change nothing
measurable; waiting for the bounce beats buying the break a little. Even after a 10% fall it is
about break-even. Built as the operator's experiment, with the fall as its main input.

### 21.3 The rule and its inputs (group "TURN: the bounce off a basis that turned up (v47)")

It reads the candles of the basis's own timeframe, so it runs on a chart of that timeframe: its
markers show there, and its alert comes from the alert on that timeframe (1m by default). No
request.

1. **Break:** a close above the basis after a close at or under it.
2. **Touch:** on a later candle, within N, the low comes down to the basis (at or under it, or
   within the tolerance above it).
3. **Bounce:** that candle or a later one, still within N, closes green and above the basis,
   with the basis rising (above its value a candle before) and, if the switch is on, the MACD
   above its signal line. A close under the basis first ends the wait. One bounce per break.
4. **TURN:** a bounce after the basis fell. The basis's lowest value in the 31 candles to the
   bounce must be no older than "within the last N candles" and at least the fall % under its
   highest value in the 46 candles up to that low. A bounce without that fall uses up its break
   and sends nothing.

| Input | Default |
|---|---|
| TURN setup on (v47) | on |
| the basis's timeframe (its candles are the ones judged) | 1 minute |
| the basis's length (the closes it averages) | 15 |
| the basis fell at least this % before its low (0 = no fall needed) | 10 |
| …and that low is within the last N candles | 15 |
| a low within this % above the basis counts as the pullback reaching it | 1 |
| the bounce comes within N candles after the close above the basis | 10 |
| the MACD must be green at the bounce | on |
| the MACD's fast / slow / signal length | 12 / 26 / 9 |
| gainers only (the gainer filter at the top) | on |
| draw its basis line and the markers | on |

Thirteen inputs, the script's last (73 in all), so nothing shifts and no Reset settings. On the
chart: the basis in fuchsia ("TURN basis (v47)") and a fuchsia **TN** label under the bounce
candle ("TURN (v47)"), the script's last two plots (35). With the band cross's basis line (§18.8)
on the same timeframe and length, that teal line and this one are the same line.

### 21.4 The message

    TURN NIVF 0.0213 | stop 0.0206 | sVWAP 0.0211 (+0.9%) | mVWAP 0.023 (-7.4%) | sma 15 0.0207 (+2.9%) | fall 12.3% | candle 1 | turn 1 | since 3 | green 1 | day high +25% | vwap 30s | tf 1

`stop` = a tick under the pullback's lowest low (which starts at the break candle's close);
`sma N` = the basis and the price against it; `fall` = how far the basis fell before its low;
`candle` = the basis's timeframe; `turn N` = the day's TURNs on this ticker; `since N` = candles
after the break; `green` = the MACD above its signal at the bounce (1 / 0; it can be 0 only with
the MACD switch off). Sent with `alert.freq_once_per_bar_close` from the chart whose timeframe is
the basis's, so `tf 1`.

### 21.5 Our side

Stage `turn`, label **TURN**, after BAND in the stage order. Fields `sma_len`, `sma`, `sma_pct`,
`fall_pct`, `turn_n`, `macd_green`, with the existing `stop`, `since_n` and `candle_tf`. Stored
always; announced when its ⚙ switch is on (on by default; a saved list that doesn't know it gives
it the default), the ticker is on the Momentum list (the ⚙ rule now reads "EMA / BAND / BOUNCE /
TURN: Momentum list only"; unticked, a day high of +30% or more also counts) and it is not past
`TV_SETUP.tn_cap` (3 a day per ticker, on the script's `turn N`). Telegram slug `tv_turn`.
Dashboard: a fuchsia TURN pill with the timeframe and length (`1m·15`), the stop and the fall;
its own thread per ticker; a History filter. Replica: `pinesim.simulate_turn` with
`turn_rule_direct` and `selftest_turn`.

### 21.6 Checked before the paste

- **It compiles on TradingView** (the comment-free copy through the MCP): no errors, the same
  six cosmetic warnings, 73 inputs and 35 plots, TURN's last.
- **Nothing else moved.** Against the operator's saved v46 on NASDAQ:NRSN's 1m chart, every plot
  v46 has is equal on the 996 closed bars the two runs share.
- **Its markers are the rule's.** The same run (fall set to 3%, gainers off) drew 7 TURNs in its
  1,000 bars. `pinesim.simulate_turn`, run on the same symbol's 1m bars from `get_ohlcv`, gives
  the same 7 on the same candles, and its basis equals the script's on all 995 closed bars.
- **The replica against the rule:** `selftest_turn` runs the state machine and the rule stated
  from its definitions on 40 generated tapes × 15 settings, 4,117 TURNs, field for field.
- Not settled by the 7 markers: what `ta.lowestbars` returns when the basis has two equal lows
  (the replica takes the most recent). It can only matter on a price grid coarse enough for
  exact ties.

### 21.7 To grade

After two or three weeks of rows: TURNs by `fall_pct` (does the live split match §21.2's?), by
`macd_green` if the switch gets turned off, by time of day, and against the stop in `stop`. The
rows are from the exchange feed the operator bought on 11-23 (Nasdaq names), where §21.2's bars
are ours.

## 22. POP and BACK: a pop off the basis and its first pullback (script v48, 2026-11-26)

### 22.1 The operator's definition

With a basis line at 1 minute / 15 closes on 1m charts of SVRE, ZNB, APUS and WHLR:

> these moves are initial pop, and their first pullback to bb basis row … how to catch such
> pullbacks?

and, after that was measured:

> but, now, I'm thinking how to catch them up, while the initial pop is moveing too fast

Buying the pop's own candle was measured and loses (§22.2), so the proposal was a setup in two
steps, like CROSS and RETEST: a **POP** alert as a heads-up (open the chart, be ready, no entry)
and the first pullback's bounce, **BACK**, as the entry. The operator: "yes, lets do that".

### 22.2 Measured before building

Three studies on 71 trading days of our 1m bars on Momentum names, split at 10-09
(`research/ema-vwap/`, README's last three sections):

- **The first pullback after a pop** (`basis_bounce_study.py --wait 20`): the further the price
  ran above the basis before coming back, the more often the bounce goes on: +5% for 22.5% after
  a run of 5–10%, for 29–34% after 10–20%. The failures are bigger too (−0.03R to −0.19R).
- **Chasing the pop** (`pop_study.py`): buying the first candle that closes 2%+ above a flat
  basis loses 1.0–1.4% a trade; over a third of those pops close back under the basis within 5
  candles; a ~20-second trigger fires 60% more often and doesn't help. Only 5% of pops go +5%
  without giving a pullback first.
- **The rule as built** (`pop_back_study.py`), in sample / out of sample:

| the POP's threshold | POPs a day | after 3 a day per ticker | a BACK follows | BACKs a day | reach +5% | reach +10% | 2R with the stop |
|---|---:|---:|---:|---:|---:|---:|---:|
| 5% | 109 / 129 | 66 / 72 | 34% / 32% | 38 / 42 | 20.8% / 23.1% | 10.6% / 10.9% | −0.22R / −0.22R |
| 8% | 50 / 57 | 38 / 40 | 31% / 29% | 15 / 17 | 27.0% / 28.1% | 14.0% / 15.6% | −0.11R / −0.14R |
| **10%** (the default) | 33 / 37 | 28 / 29 | 28% / 27% | 9.5 / 9.8 | 28.7% / 34.9% | 15.5% / 20.4% | −0.08R / −0.05R |

("Reach" = a bar high that far above the BACK's close before a close back under the basis.) The
threshold is 10% because of this table: at 5% the heads-up fires over a hundred times a day and
its BACKs lose a fifth of the risk. At 10% a BACK follows a little over a quarter of the POPs, a
median 7 candles later and 1–2% under the POP candle's close, and it is about break-even. Not an
edge; built as the operator's experiment. The counts are a floor (a name's first 15 candles on
our screen have no basis in that data).

### 22.3 The rule and its inputs (group "POP and BACK: a pop off the basis and its first pullback (v48)")

Like TURN it reads the candles of the basis's own timeframe, so it runs on a chart of that
timeframe: its markers show there and its alerts come from the alert on that timeframe (1m by
default). No request.

1. **Run:** starts at a close above the basis after a close at or under it (or at the day's
   first candle, if it closes above the basis); ends at a close under the basis.
2. **POP:** the first candle of a run by which a high of the run has reached the threshold %
   above the basis (each high against its own candle's basis). One POP per run.
3. **Touch:** on a candle after the POP candle, the low comes down to the basis (at or under it,
   or within the tolerance above it).
4. **BACK:** that candle or a later one closes green and above the basis, with the basis rising
   and, if the switch is on, the MACD above its signal line, within N candles of the POP candle.
   The run's end ends the wait. One BACK per POP.
5. **Stop:** a tick under the lowest low after the candle of the run's highest high, the bounce
   candle's own low included.

The gainer filter and the alert window are read at each alert's own candle: a BACK can be sent
after a POP that was not (the ticker became a gainer in between), and a POP can have no BACK
sent. A POP or a bounce that the filters keep quiet still uses up its run. A TURN (§21) and a
BACK can fire on one candle (a fall, then a pop, then the bounce); they are separate setups and
both are sent.

| Input | Default |
|---|---|
| POP setup on (v48) | on |
| POP: the basis's timeframe (its candles are the ones judged) | 1 minute |
| POP: the basis's length (the closes it averages) | 15 |
| POP: a candle's high at least this % above the basis, in a run of closes above it | 10 |
| BACK: a low within this % above the basis counts as the pullback reaching it | 1 |
| BACK: the bounce comes within N candles after the POP candle (0 = until a close under the basis) | 20 |
| BACK: the MACD must be green at the bounce | on |
| BACK: the MACD's fast / slow / signal length | 12 / 26 / 9 |
| POP and BACK: gainers only (the gainer filter at the top) | on |
| POP and BACK: draw the markers | on |

Twelve inputs, the script's last (85 in all), so nothing shifts and no Reset settings. On the
chart: a yellow **POP** label above the POP candle ("POP (v48)") and an aqua **BK** label under
the bounce candle ("BACK (v48)"); the basis ("POP basis (v48)") is hidden until switched on in
Style, because with TURN's settings it is TURN's fuchsia line. Three plots, the script's last
(38).

### 22.4 The messages

    POP SVRE 1.85 | sVWAP 1.62 (+14.2%) | mVWAP 1.4 (+32.1%) | sma 15 1.66 (+11.4%) | ran 12.6% | candle 1 | pop 1 | day high +38% | vwap 30s | tf 1
    BACK SVRE 1.92 | stop 1.84 | sVWAP 1.7 (+12.9%) | mVWAP 1.41 (+36.2%) | sma 15 1.88 (+2.1%) | ran 18.4% | candle 1 | back 1 | since 6 | green 1 | day high +45% | vwap 30s | tf 1

`sma N` = the basis and the price against it; `ran` = the furthest a high of the run got above
the basis so far (at the POP it is the POP's own size; at the BACK it is the whole run's);
`candle` = the basis's timeframe; `pop N` / `back N` = the day's POPs / BACKs sent on this
ticker; `stop` = §22.3's; `since N` = candles after the POP candle; `green` = the MACD above its
signal at the bounce (1 / 0; 0 only with the MACD switch off). Both are sent with
`alert.freq_once_per_bar_close` from the chart whose timeframe is the basis's, so `tf 1`. A POP
has no stop: it is not an entry.

### 22.5 Our side

Stages `pop` and `back`, labels **POP** and **BACK**, after TURN in the stage order. New fields
`ran_pct`, `pop_n` and `back_n`, with TURN's `sma_len`, `sma`, `sma_pct` and `candle_tf`, and for
a BACK the existing `stop`, `since_n` and `macd_green` (`popFields()`; a POP's row carries no
stop). Stored always; announced when the stage's own ⚙ switch is on (both on by default; a list
saved before v48 gives both the default; BACK's switch does not follow POP's), the ticker is on
the Momentum list (the ⚙ rule now reads "EMA / BAND / BOUNCE / TURN / POP / BACK: Momentum list
only"; unticked, a day high of +30% or more also counts) and it is not past `TV_SETUP.pp_cap` (3
a day per ticker, POPs by `pop N` and BACKs by `back N`, each on its own number). A BACK is
announced on its own conditions, whether or not its POP was. The gate keys both by stage, so a
POP, a BACK and a TURN of one ticker never stand in each other's way (`BASIS_STAGES`). Telegram
slugs `tv_pop` and `tv_back`, icons 💥 and 🎯; the POP's text says it is a heads-up and that the
entry is the BACK. A POP on a Momentum name is an ordinary push, about 28 a day by §22.2's count:
the ⚙ POP switch (or `ALERTS_DISABLED=tv_pop` for the phone alone) turns it off.

Dashboard: a gold POP pill and a purple BACK pill with the timeframe and length (`1m·15`) and
the day's number; a POP's row reads `pop · ran +12.6%`, a BACK's `back · stop $1.84 (−4.2%)`.
The two share one thread per ticker (`pp:`): the BACK takes its POP's place as the ticker's row
and the POP stays in the day trail, as RETEST does with CROSS; a BACK with no POP before it shows
on its own. A POP stays "live" for 20 minutes (the script's wait). History has a filter for
each. Replica: `pinesim.simulate_pop` with `pop_rule_direct` and `selftest_pop`.

### 22.6 Checked before the paste

- **It compiles on TradingView** (the comment-free copy through the MCP, one call): no errors,
  the same six cosmetic warnings, 85 inputs and 38 plots, POP's and BACK's last.
- **Nothing else moved.** Against the operator's saved v47 on NASDAQ:SVRE's 1m chart, every plot
  v47 has is equal on the 996 closed bars the two runs share (the one bar that differs was still
  forming during the first run).
- **Its markers are the rule's.** The same run (threshold set to 5%, gainers off) drew 11 POPs
  and 3 BACKs in its 1,000 bars. `pinesim.simulate_pop`, run on the same symbol's 1m bars from
  `get_ohlcv`, gives the same 11 and 3 on the same candles, and its basis equals the script's on
  all 996 closed bars. One of the POPs is a day's first candle (11-25 09:30, a gap 24.7% above
  the basis), so the day-start rule is among the things that agree.
- **The replica against the rule:** `selftest_pop` runs the state machine and the rule stated
  from its definitions on 30 hand-built cases and on 44 generated tapes × 14 settings, 4,632
  POPs and 894 BACKs, field for field; 43 of 44 one-line changes to either one make it fail, and
  the 44th changes nothing (a reset that is done twice).
- **The server and the dashboard:** `verify-tv-setups.ts` 825 checks (700 before), the web build
  and the API type check pass. Not exercised before the deploy: live delivery (row, SSE,
  Telegram) and how the new pills look in a browser.
- Two things the replica's author found in the rule, both kept and now stated in the script's
  comments: a run ends with the day (the next day's first candle starts a new one if it closes
  above the basis), and the touch is remembered until the bounce, so where the MACD turns green
  a few candles after the low the BACK comes at that later close, above the basis.

### 22.7 To grade

After two or three weeks of rows:

- POPs: how many a day really arrive (§22.2 says about 28 after the cap; the study's counts are a
  floor), and what share get a BACK (28% there).
- BACKs by `ran_pct` (10–20% against 20% and over), by `since_n`, by time of day, and against the
  stop in `stop`.
- **BACKs by `sma_pct`, the close against the basis.** In the study a BACK closing under 2%
  above the basis had a stop a median 1.9% away and came to +0.01R / +0.27R; one closing 5% or
  more above it had a stop 7.5–8% away and came to −0.25R / −0.27R. If the live rows repeat that,
  a ceiling on the BACK's distance from the basis is the input to add.
- Whether the POP heads-up is worth its pushes: if the operator mutes it, the BACK stands alone
  as a second TURN-like entry.

The rows are from the exchange feed bought on 11-23 (Nasdaq names), where §22.2's bars are ours.

### 22.8 The POP's volume test (script v49, 2026-11-26)

The operator, with v48 on the chart:

> the biggest 5-6 POPs happen after the pre-market open, between 14:00-15:00 (+5tz) … or very
> fewer happen around 18:00 … I think the rvol for that moment should be very high, maybe? So,
> the stocks which are almost without volume, suddenly started popping up. I think we should
> focus on only such moves (this are my current findings, more improvements come later).

with two POPs of RAYA on 11-25: 04:27 New York, off a flat base with almost no volume
("suitable"), and 11:10, at the end of a slow climb on steady volume ("not").

**Measured first** (`pop_back_study.py` tables 3–6, README "Which POPs run"): among the POPs
our own bars hold, the volume reading below does not sort them (a high +10% above the POP's
close follows 22–34% whatever the reading; about 30% of them read 10× or more), and by the clock
09:30–10:30 is the best hour, 04:00–05:00 as good on few events, 05:00–07:00 the worst. But
those bars hold only names already on the Momentum screen: a pop out of a stock that was flat on
no volume, RAYA's 04:27 kind, is not in them. So the operator's observation is neither
confirmed nor refuted by our data, and it is built as their filter to try.

**The rule.** `vol` = the largest volume among the POP candle and the two candles before it ÷
the average volume of the 20 candles before those three. Three candles because a pop often
takes two or three to reach the mark: read against the 20 candles before the POP candle alone
(the first version, found wanting by the replica's author before it shipped), its own first
candles water the average down, and 50 times the base on each of three candles reads 8.5×. A slow
climb on steady volume still reads low. With "POP: only a pop with a volume surge is announced"
on, a POP whose `vol` is under the minimum (10 by default) is **weak**: a small gray "pop"
label, sent with `| weak`, stored and not announced, and it takes no `pop N`. The BACK after a
weak POP is weak too ("bk", `| weak`, no `back N`). No volume at all in those 20 candles, and
some now, counts as a surge (with no reading in the message). The minimum is 10 because RAYA's
"not suitable" POP reads 6.2×. The flag is the script's: `vol` prints to one decimal, so a 9.96
reads `vol 10x` and is weak.

Both messages carry the reading after `ran`, whatever the switch says (a BACK carries its POP
candle's):

    POP RAYA 0.58 | sVWAP 0.47 (+23.4%) | sma 15 0.46 (+26.1%) | ran 31.5% | vol 212.4x | candle 1 | pop 1 | day high +29% | vwap 30s | tf 1
    POP RAYA 0.73 | sVWAP 0.71 (+2.8%) | sma 15 0.68 (+7.4%) | ran 10.5% | vol 6.2x | candle 1 | pop 1 | weak | day high +120% | vwap 30s | tf 1

Two inputs, the script's last (87), shown in the POP and BACK group; two plots, the script's
last (40); no new `alert()` and no request. No time-of-day rule: the row's time is stored, and
the hours can be graded with the readings.

**Our side.** `vol_x` and `weak` on `pop` / `back` rows; a weak one is quiet in the gate
(stored, never announced, no 📐 sidebar row), like a weak EMA cross; the Telegram and dashboard
texts show the reading. Replica: `simulate_pop` reads a bar's volume (`v`).

**Checked before the paste.** It compiles on TradingView (through the MCP: 87 inputs, 40 plots,
the same six cosmetic warnings). Against the operator's saved v48 on NASDAQ:SVRE's 1m chart
every plot is equal on all 1,000 bars except the POP marker, as intended: with the minimum set
to 3 for the run (threshold 5%, gainers off), v48's 11 POPs are v49's 8 strong and 3 weak ones,
and the 3 BACKs are unchanged. `pinesim.simulate_pop` on the same bars with their volumes gives
the same 8, 3 and 3 on the same candles. `selftest_pop`: 21 hand-built volume cases and the
generated tapes × 10 settings of the test, the two implementations field for field, 36 of 36
one-line changes caught. `verify-tv-setups.ts` 916 checks (825 before). Not exercised: a pop out
of a stock with no pre-market volume, on TradingView's own candles (the MCP runs regular hours
only), and the dashboard in a browser.

**To grade** (with §22.7): POPs by `vol_x` (under 10×, 10–30×, 30×+, and the hundreds a pop out
of nowhere gives) and by the hour, against what the price did after. TradingView sees every
candle of every watchlist name, so these rows will hold the pops our own bars lack.

### 22.9 A strong POP alerts off the Momentum list (server, 2026-11-27)

The first live morning (11-27, 04:00–05:30 New York, v49 in both alerts): 57 POPs, 45 weak and
12 strong; 9 of the 12 strong ones in the first three minutes after 04:00, as the operator had
observed. **Only 2 of the 12 were announced.** The other 10 were on names that were not on our
Momentum list at that moment, and the "Momentum list only" rule (§18.4, extended to TURN and
then to POP / BACK) kept them quiet. That rule works against this setup: a stock with no volume
that suddenly pops is by definition not on the Momentum screen yet. MNDR's 04:01 POP (ran 43.5%,
volume 27.6×) was one of the ten; the operator traded it only because its card still shows in
the list.

Asked whether a POP that passes the volume test should alert regardless of the list, the
operator: "yes, please".

**The rule** (`TV_SETUP.pp_free_vol` = 10): a `pop` or a `back` that is not weak and whose
`vol_x` is 10 or more is announced whether or not the ticker is on the Momentum list, whatever
the ⚙ rule says. A BACK carries its POP's reading, so the heads-up and its entry are announced
together. Its own ⚙ stage switch, the daily cap and weak = quiet still apply. A POP or BACK with
no reading, or one under the floor, is treated as before. The floor is the server's own number:
it does not move with the script's `ppVolMin`. TURN and the other setups are unchanged.

It alerts at full strength: on the phone it buzzes like an on-list setup (every other off-list
setup is still a silent message, `TV_SETUP.offscreen_silent`), and on the dashboard it has the
bright sound and the full toast. Its card reads "off Momentum" where the ⭐ would be and is not
dimmed; the "Show only Momentum tickers" checkbox no longer hides it or silences it; the ⚙
rule's label states the exception. The dashboard holds the same number (`POP_FREE_VOL` in
`TvStageTag.tsx`, `isFreePop`): change the two together.

Not included: a POP with no reading (the 20 candles before had no volume at all, which the
script counts as a surge). It stays Momentum-only, because the rule needs a number.

**To watch:** how many more alerts this is (12 strong POPs against 2 over those ninety minutes,
most of them in the first minutes after the open) and whether the off-list ones do better or
worse than the on-list ones (`on_screen` on each row).

### 22.10 The stock's RVol in the message (script v50, 2026-11-28)

The operator asked for the POPs' win rates "with the stocks which have high rvol". Measured
(`research/ema-vwap/pop_entry_study.py`, tables 14–15, README): the stock's RVol at the POP, as
the dashboard has it, sorts the POPs where the POP candle's own volume reading (§22.8) did not.
With a buy stop 5% above the alert and +20% / −10%, the take-profit came first for about 20% of
POPs in the lowest quarter by RVol 5m and 32–34% in the highest, in both halves; the POPs that
alert on a stock with an RVol 1m of about 12,000% or more were the one group positive in both
halves (37% / 45% take-profits first, +2.5% / +4.1% a trade before costs, on 67 and 42 trades).
Small groups cut from the same data: a lead, not a rule.

That RVol is the poller's, from Finviz's volume, and exists only for a name on the Momentum
screen. So the operator: "yes, add rvol to the POP alert", then "just add it, not a setting".

**v50** computes it in the script, the way the companion `rvol.pine` does (§15):

    RVol 1m = the last minute's volume  ÷ (the average day's volume ÷ 390) × 100
    RVol 5m = the last 5 minutes' volume ÷ (the average day's volume ÷ 78)  × 100

where the average day is the regular-hours volume of the chart's own last 20 sessions (the
first sessions loaded are left out; under 3 counted sessions there is no reading). Both
messages carry the POP candle's readings after `vol`, rounded to whole percent, a BACK its POP's:

    POP MNDR 0.84 | sVWAP 0.62 (+35.5%) | sma 15 0.59 (+42.4%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | candle 1 | pop 1 | day high +44% | vwap 30s | tf 1

A reading only: no input (87 still), no rule in the script or on the server, no request. Two
plots, the script's last (42), hidden: "RVol 1m, % (v50)" and "RVol 5m, % (v50)". Server fields
`tv_rv1` / `tv_rv5` (the row's `rv1` is the dashboard's own figure, a different number); the
dashboard shows the 1-minute reading in the POP's row and both in the expanded text.

**It is not the dashboard's number.** The script divides by the average of the chart feed's own
regular-hours volume over 20 sessions; the poller divides Finviz's volume by Finviz's 3-month
average. The 12,000% of the measurement is on the poller's scale. Rows on Momentum names carry
both (`tv_rv1` and `rv1`): compare them before any level is taken from the study for the
script's number.

Three more things about the reading: the average covers as many sessions as the alert's history
holds, up to 20 (an alert may load less than a chart); "the last 5 minutes" is the last five
candles, and TradingView prints no candle for a minute without a trade, so on a thin name or in
the pre-market the five reach back further (in a day's first candles, into the evening before);
and the plots show in the Data Window only.

**Checked before the paste.** It compiles on TradingView (87 inputs, 42 plots, the same six
cosmetic warnings). Against the operator's saved v49 on NASDAQ:MNDR's 1m chart all 40 plots v49
has are equal on the 857 bars the two runs share. `pinesim.simulate_pop` on the same bars gives
the same POPs and BACKs, strong and weak, on the same candles, and the same RVol 1m and 5m at
each of the 6 POPs to the percent (for example 11-27 10:21: 73,209% and 24,982%).
`selftest_pop`: 9 hand-built cases with days before them and 10 generated tapes of 5 to 26 days,
the two implementations field for field, 22 of 22 one-line changes caught (43 self-test lines).
`verify-tv-setups.ts` 1,001 checks. Not exercised: the readings in the pre-market (the MCP runs
regular hours only) and how deep the alert's own history is.

### 22.11 The setup feed, and the POP automation that listens to it (server + bridge, 2026-11-28)

The operator asked for the POP trade to be automated: every yellow POP between 14:00 and 15:00
their time (04:00–05:00 New York), the waiting buy 5% above the alert (§ "Buy if ≥" of the
bridge), $400 each, 5 a day, take-profit +20%, stop −10%, and "some background jobs" that sell
when the price passes the take-profit or the stop without filling it. The automation itself lives
in the local TWS bridge (`tools/tws-bridge`, its README section "Automation"; `CLAUDE.md` has the
summary). Orders still never touch this server. What the server gained is the one thing the
bridge needs to work with no browser open: a way to hear the setups. (Later the same day the
hour became the first of a list of ranges in the bridge's `config.json`, each with its own
dollars a buy and budget, and only buys that fill count against a range; the bridge's README has
the rule as it stands.)

**`GET /api/tv/feed[?since=<ISO>]`** (`services/tv-feed.ts`): a Server-Sent-Events stream of
every setup `deliverTvSetup` handles, whatever its mode (announced, quiet or logged), each as

    event: setup
    data: {"id": "<the alert's id>", "ticker", "at", "stage", "price", "mode", "why", "setup": {…}}

`id` is the id the dashboard's alert carries (the bridge's one-order-per-alert rule goes by it, so
a card and the automation mean the same alert), `setup` the alert's own `setup` object (`weak`,
`vol_x`, `tv_rv1`, `ran_pct`, `on_screen`, …), `mode` / `why` the gate's verdict. Since 2026-11-29
the feed's copy of `setup` also carries what the dashboard knows of the stock at that moment:
`rv1` and `rv5` (our own RVol 1m / 5m in percent, the row's `rv1`; not the script's `tv_rv1`,
which is on another scale), `grade`, `chg` and `float_m`, all null for a stock that is not on the
Momentum list. The automation's RVol rule reads `rv1` (`auto.minRvol1` in the bridge; measured in
`research/ema-vwap/signal_hours_study.py`). The dashboard's own alert is unchanged. On connect it sends `hello`, then
replays the kept setups newer than `since` (none given: the last 2 minutes; at most the last 10,
which is all that is kept, in memory), then the live ones, with a comment line every 15 s.
A message the gate drops as a duplicate or a flood never reaches `deliverTvSetup` and so never
reaches the feed. `deploy/nginx.conf` gives the path the dashboard stream's unbuffered settings.

**Its token.** `POST /api/tv/feed-token` (a logged-in user) answers `{ token, expires_at }`: a
JWT on the same secret whose payload is a scope alone (`tv_feed`), no user, good for 30 days.
`authService.verifyFeedToken` takes only that; `verifyToken`, the login check, now refuses any
token that carries a scope, so the feed's token opens the feed and nothing else. The dashboard
asks for one when the operator switches the automation to Watch only or On and hands it to the
bridge on `127.0.0.1`; the bridge sends it as `Authorization: Bearer`. There is no list to
revoke one from (changing `JWT_SECRET` ends them, and every login).

`npx tsx scripts/verify-tv-feed.ts` (39 checks, no database, no network) covers the token's
separation from a login, the buffer, the replay and the stream's exact text.

**What the rule is not.** It was measured before it was built (`pop_entry_study.py`, the
README): over the whole day it is about break-even before costs, and its own hour has too few
cases in our bars to judge. The paper run is its measurement. The rows to grade it with are the
POPs' own (`weak`, `vol_x`, `tv_rv1`, `on_screen`) against the bridge's log (`auto_decision`,
`fill`, `auto_sell`).

### 22.12 The Bollinger filter for the POP: measured, saved, then built (script v51, 2026-11-29; the mark's colour, v52, 11-30)

The operator, on seven 1m charts with the whole Bollinger band drawn (MNDR, UFG, TRUG, NUR, RETO,
NIVF, WETO): "I'm sure BB can provide good enter and exit signal". Measured the same evening
(`research/ema-vwap/pop_band_study.py` tables 18–19, the README there), kept here at their word
"so we can apply whenever we want it", and an hour later: **"I want it to be enabled now, not to
wait"**. So it is built as the three steps at the end of this section say, with the first rule
on in their bridge (`auto.maxBandWidthPct` 9.6) and the second built and left off
(`auto.needCloseOverBand`). It was switched on before the real alerts could confirm it: the
check below still runs, and what it shows decides whether the rule stays.

**The band.** BB(20, 2) on the 1m closes, as the operator's chart draws it ("BB 20 SMA close
2"): middle line = the SMA of the last 20 closes, upper line = middle + 2 population standard
deviations. On an extended-hours chart it carries over the night.

**The two readings, taken at the POP candle's close** (the moment the alert fires):

- **`bb_w`, how wide the band stood before the pop**: (upper − lower) ÷ middle × 100, read
  **three candles before the POP candle** (the pop's own candles would widen it).
- **`bb_over`, where the POP candle closed against the upper line**: (close ÷ upper − 1) × 100
  at the POP candle; above 0 = it closed over the line.

**The rule to apply** (cuts fixed on 2026-11-29 from the replica's thirds; do not refit them on
a handful of new trades):

1. **Skip a POP whose band was wide: `bb_w` over 9.6.** (The strict form keeps only the narrow
   ones, `bb_w` under 6.8.)
2. **Skip a POP whose candle did not close over the upper line: `bb_over` at or under 0.**

**What stands behind it** (the rule as set that evening: buy stop +7%, a quarter at +10%, the
stop to the entry at +10%, the rest trailing 20%; the replica's POPs on Yahoo's 1m candles, 19
days, whose band is the chart's own):

| | trades | end in profit | avg |
|---|---:|---:|---:|
| narrow before the pop (`bb_w` under 6.8) | 14 | 64% | +26.1% |
| middle | 14 | 64% | +1.9% |
| wide (`bb_w` over 9.6) | 15 | 33% | −4.9%, both halves negative |
| the POP candle closes over the upper line | 31 | 55% | +11.5% |
| …at or under it | 10 | 50% | −2.9% |

Fourteen trades a group, on a replica of the script (it sees about one real yellow POP in seven,
`research/ema-vwap/README.md`). The second reading says the same on the longer sample of our own
candles (+3.8% against −0.9%); the first cannot be read there, that band not being the chart's.
**So it is a lead and not a proven rule.** The band as the way *out* of a trade was measured
with it and is not part of this: it makes the result steadier and smaller (README, table 18).

**How it is being checked.** `research/ema-vwap/pop_live_study.py` reads both off the candles
after the fact for every real POP alert (table 2b: narrow / middle / wide, over the line or
not, "the filter" = not wide and over the line; the trade list carries `band` and `over`):

    # outside 07:00–11:00 New York is not needed, the export is small
    ssh root@<droplet> '… psql … -q -f -' < research/ema-vwap/export-pops.sql > data/pops_live.csv
    python pop_live_study.py data/pops_live.csv --candles data/yahoo1m \
        --off 7 --half 10 --lock 10 --portion 0.25 --ranges "04:00-05:00,07:00-09:30,09:30-16:00"

Run it every week or two (Yahoo keeps 1m candles for 30 days; what is fetched stays in
`data/yahoo1m/`). When table 2b says on real alerts what the table above says, apply it.

**As built** (the same day; three places):

1. **The script, v51.** Section 9 (POP and BACK) computes the band on the chart's own 1m candles
   (`ppBbMid = ta.sma(close, 20)`, `ppBbDev = ta.stdev(close, 20)`; `ppBbW` = `4 × ppBbDev[3] ÷
   ppBbMid[3] × 100`, `ppBbO` = close against `ppBbMid + 2 × ppBbDev`), keeps the two at the POP
   candle and puts them in the POP's and the BACK's message after `rvol5`: `| bbw 5.2 | bbo
   3.1`, one decimal, each left out when there is no reading (no band until 20 candles, no width
   until 23). Readings only: no input (so no Reset settings), no request, no plot, no rule in
   the script. Compile-checked through the TradingView MCP; the operator pastes it and recreates
   the 1m alert (the POP comes from that one). `pinesim.pop_band` is the same arithmetic and
   `simulate_pop(band=True)` attaches it (`selftest_pop_band`).
2. **The server.** `parseTvMessage` reads `bbw` / `bbo` into `bb_w` / `bb_over` (a plain number,
   `bbo` signed; JSON bodies by either name), and `popBandFields` puts them in a POP's and a
   BACK's live alert and stored row, beside `popFields` and apart from it: they ride to the
   bridge in the feed's copy of `setup`, no page reads them back, and the server decides nothing
   by them (`verify-tv-setups.ts`, section "the Bollinger band at the POP (v51)").
3. **The bridge.** Two settings beside `auto.minRanPct`, off by default: `auto.maxBandWidthPct`
   (the operator's: 9.6; a POP out of a wider band is skipped, code `wide_band`) and
   `auto.needCloseOverBand` (off in their file; a POP whose `bb_over` is at or under 0 is
   skipped, code `under_band`). **An alert that carries no reading is skipped while a rule is
   on**, with words that say script v51 must be in the 1-minute alert: until the operator has
   pasted v51 and recreated that alert, the automation buys nothing. Both readings are in every
   `auto_decision` line whether or not a rule is on; the panel's rule line names the rules. The
   strict form is one number (`maxBandWidthPct` 6.8).

**To take it out again:** `"maxBandWidthPct": 0` in the bridge's `config.json` (and
`"needCloseOverBand": false`); the readings keep coming and keep being logged.

**The mark's colour (script v52, 2026-11-30).** The operator, with v51 pasted: "maybe, change the
POP mark color based on this filter on TV?". A POP that is not weak and came out of a band wider
than the script's new last input (`ppBandMax`, "POP: a pop out of a Bollinger band (20, 2) wider
than this % is drawn orange, not yellow", default 9.6, 0 = every POP yellow) is drawn **orange**;
the others stay yellow, the weak ones gray. It is the same plot with one of two colours
(`ppWide ? color.orange : color.yellow`), so there is no new plot and the Style tab shows both
colours on "POP (v48)". The flag is set at the POP from the width as the message prints it (one
decimal), the same number and the same comparison as the bridge's rule, so with the two limits
equal an orange POP is one the automation skips for its band and a yellow one is not (it can
still be skipped for another reason: its hours, its size, the list's RVol, a full range). **The
two limits are separate numbers:** the script's input colours the mark, the bridge's
`maxBandWidthPct` decides the buy; change one and the other has to be changed by hand. Colour
only: no message piece, no change to the alert, the server or the bridge; a new last input, so
no Reset settings. `pinesim.pop_wide` is the flag (`simulate_pop(band=True, band_max=…)`).

A shorter road that needs no new script: the bridge asks TWS for the last 30 one-minute candles
of the stock when the alert arrives and works the two readings out itself. It costs a second or
so before the buy goes out and leans on TWS's history being there before the open, which is why
the script is the first choice.

### 22.13 The BACK at the touch (script v53, 2026-12-01)

The operator, after the BACK was measured once more as a pullback entry and lost three times in
four when bought at its candle's close (with POM's chart of 11-27, whose BACK candle dips to the
basis near 4.0 and closes at 4.5): "you should not buy at the candle close, but as a pullback we
need to try to enter at row touch/bounce". Measured the same day on the real POP alerts of 11-27
and 11-30 (`research/ema-vwap/pop_live_study.py` sections 4h and 4i, the research README): after a
yellow POP out of a band no wider than 9.6%, the first candle within 10 candles whose low reaches
the basis, bought there: 21 trades, two in three in profit, about +3% a trade with the stops as
set and +5% under a plain +10% / −10% bracket, against one in four and a loss for the same
pullbacks bought at the BACK's close. Two days, candles from Yahoo, a fill assumed at a line that
moves every minute, so they said "yes" to an alert that fires at the touch: the stored alerts are
how it gets graded.

**The option** is the script's last input (the POP group's sixteenth): "BACK fires at", **The
touch of the basis** (the default) or **The bounce's close** (v48's BACK, unchanged).

**The touch:** the first candle after the POP candle whose low comes down to the basis *as the
candle before left it* (`ppB[1]`, so the level stands still while the candle forms and a touch
cannot un-happen), within the BACK's "% above the basis" (`ppTol`, 1 by default; **0 = the line
itself, which is the form that measured best**) and within the BACK's N candles (`ppWaitN`, 20;
the measurement used 10). It is asked *before* the candle can end the run, of the wait as the
candle before left it, so a candle that touches the line and then closes under the basis still
gives its BACK, and the POP's own candle never counts. No green close, no rising basis and no
MACD is asked: there is no close yet. One BACK per POP; a gray POP's is weak; `back N` counts as
before.

**The alert** goes out inside the candle, once, at the tick that first reaches the level
(`alert.freq_once_per_bar`; the bounce's close keeps `alert.freq_once_per_bar_close`):

    BACK MNDR 0.62 | sVWAP 0.6 (+3.3%) | sma 15 0.62 (+0.3%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.2 | bbo 3.1 | candle 1 | back 1 | since 4 | green 0 | touched 0.62 | day high +44% | vwap 30s | tf 1

The price is the one of that moment; **no `stop`** (the pullback has no low yet; `ppStop` stays
na); `green` is the MACD as it stands then; **`touched` is the level**. The piece is `touched`,
not `touch`: a PULLBACK's `touch N` is a count and the server reads that name. On the chart the
BK mark sits on the candle of the touch.

**The server** (`parseTvMessage`: `touched`; `popBandFields` hands it to a BACK's alert, row and
feed copy; `formatBack` says "sent at the touch"). The parser that was deployed before this reads
a v53 message as a BACK all the same (it ignores the piece it does not know), so the script could
be pasted before the server was updated; rows from before that update have no `touched` and are
told apart by their date. `pinesim.simulate_pop(back_at='touch')` is the same rule
(`selftest_pop_touch`).

**What it changes for the operator:** about three times as many BACK alerts (a touch follows 95%
of POPs, a bounce's close 30–40%), each a few candles earlier and nearer the line. Nothing buys
them: the automation takes POPs only. To grade: the stored BACKs after yellow POPs with `since_n`
of 10 or less and their POP's `bb_w` of 9.6 or less, bought at `touched`, on the helper's TWS
candles, under +10% / −10% and under the stops as set.

### 22.14 The POP candle's body, and the BK the helper buys (script v54 and the bridge, 2026-12-01)

The same evening as v53, the operator asked for the BKs in the automation ("it must be within 10
candles only after the yellow POPs; it must be below its POP alert; exit rule can be the same as
POP"), as a channel beside the POPs ("BK should not replace POPs, it should work in parallel, as a
second profit channel"), first to watch and then, at "lets build it then", to buy, with one more
rule for the BKs alone: "POP should be green candle only".

**The script (v54)** puts the POP candle's body in the POP's and the BACK's message, after `bbo`:
its close against its open, in %, two decimals, signed (a BACK carries its POP's):

    POP MNDR 0.84 | sVWAP 0.62 (+35.5%) | sma 15 0.59 (+42.4%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.2 | bbo 3.1 | body 8.97 | candle 1 | pop 1 | day high +44% | vwap 30s | tf 1

The POP is sent at its candle's close, so the open and the close are final when it is kept
(`ppPopBody := open > 0 ? (close / open - 1) * 100 : na`, beside the band's readings). A reading
only: no input, no plot, no rule in the script, the POP's mark as it was; green is above 0 (a doji
reads `0`, not green). No Reset settings (no input moved); the 1-minute alert is recreated to send
it. **The server** reads it as `body_pct` (`parseTvMessage`, a JSON body's `body_pct` or `body`) and
hands it to the POP's and the BACK's alert, row and feed copy through `popBandFields`.
`pinesim.simulate_pop(body=True)` is the same reading (`selftest_pop_body`). The parser deployed
before reads a v54 message all the same, without the piece.

**The bridge's BK channel** (`tools/tws-bridge` README "The BK channel"): with `auto.backWatch` on,
each BACK that is not a gray POP's is judged by the operator's rule (the POPs' hours and price
floor; within `auto.backMaxCandles` 10 candles of a yellow POP the bridge heard; under that POP's
price; its POP's band no wider than `auto.backMaxBandWidthPct` 9.6; with
`auto.backNeedGreenPop`, the alert's `body` above 0), on counts of its own (one a ticker a day,
the range's number of trades), and written down as `auto_back`. With `auto.backBuy` and the
automation On it is bought at once: a limit at the line the BACK touched + `auto.backLimitPct`
(0.5; over the ask when the ask is under the line), good for `auto.backValidSec` (60 s; IB cancels
it then), never more than `auto.backMaxChasePct` (6) above the BACK's price, with its own exits
from the line (or the ask under it): all the shares at `auto.backTakeProfitPct` (+7), the stop at
`auto.backStopPct` (−5), and the POP's exit watch. It never touches a POP's order, and the POPs'
counts leave its orders out. (Built first with a limit at the ask + 3% and the POP's exit; changed
the same evening after research 4n, at "we need to improve winrate and avarage profit" and "nice.
Let's add them": on the three real days the buy at the line under +7% / −5% for all the shares was
75% in profit and +4.5% a trade against 62% and +2.4% under the POP's exit, and every 1% the buy
paid over the line cost about a third of the result.)

**What was measured, and what was not:** the BK's rule as the operator gave it was measured on
the two real days before (research/ema-vwap README, section 4k: 33 trades, two in three in
profit, about +$236 on $400 a trade bought at the line, +$283 with the band's limit); bought 1%
above the line it was far less (+$66), which is why the BACK's "% above the basis" wants to be 0.
The green POP was measured after (4l, 4m: no clear sign either way on so few trades). The paper
account is the measurement, the fills above all: how often a limit at the line fills, and how far over it.

### 22.15 The 3-minute alert and the BK at its candle's close (script v55 and the bridge, 2026-12-02)

The operator, on a 3-minute chart of JEM (12-01): "for BKs, what if 3m, basis 15, pop 10% and for any
BK, enter only if the candle closes above basis? For top gainers, if I measure this manually, it
works very well". Measured on the helper's own TWS candles (research/ema-vwap README,
`bk_close_study.py`, a replica on 11-27, 11-30, 12-01): on 3-minute candles, every BK (after a gray POP
too: on 3m nearly every POP after a stock's first fails the volume test, and the bands are wide),
bought at the close of the touch candle when it closed above the basis, with the POP's exit, made
26 trades, 85% in profit, +$1,088 on $400 a trade (+$551 without the two best), positive on all
three days; with the BK's own +7% / −5% the same entry was no better than the line, and on 1-minute
candles it lost without its two best. Their subscription allows no third alert, so the 1-minute
alert moves to 3 minutes; `tf_switch_study.py` measured the two channels together: POP (yellow, the
helper's rule) + the new BK on the 3-minute alert +$1,524 (+$887 without the best two) against
+$584 for today's 1-minute POP + BK; the 3m POP alone +$436 against +$368. "lets build this".

**The script (v55)**: "BACK fires at" gets a third choice, the default, "The touch's close above the
basis": v53's touch (the same first candle after the POP whose low comes down to the basis the
candle before left, within the tolerance and the N candles; it uses up the POP either way), sent at
that candle's close (`alert.freq_once_per_bar_close`) and only when the candle closes above its own
basis, the line as it stands at that close. Its message is the touch's with `| at close` after
`touched`, the price that close:

    BACK MNDR 0.66 | sVWAP 0.6 (+3.3%) | sma 15 0.64 (+3.1%) | ran 43.5% | vol 2.6x | bbw 23.4 | bbo 4.1 | body 3.2 | candle 3 | back 1 | since 3 | green 1 | touched 0.62 | at close | weak | day high +44% | vwap 30s | tf 3

No input moved (an option added to the last input), so no Reset settings. On a 3-minute chart the
RVol pieces are not sent (they need candles of a minute or less). `pinesim.simulate_pop(back_at=
'touch_close')` is the same rule (`selftest_pop_touch_close`). Compiled on TradingView's compiler
before the paste. **The server** reads `| at close` as `at_close` and passes it with `touched`
(`popBandFields`); the BACK's announcement says it was sent at the close.

**The bridge** (README "The BK channel", "The 3-minute BK"): four switches, off by default and on
in the operator's file: `auto.backAnyPop` (a gray POP is remembered, also across a restart, and its
BACK judged), `auto.backNeedClose` (only an `at close` BACK; bought from that close + 0.5%, its
touched level must be under the POP's price), `auto.backExit` `"pop"` (the bracket takes the POP's
take-profit for a quarter at +10% and stop −10%, and the exit watch moves the stop to the entry and
trails as for a POP's) and `auto.backPerTicker` 5 (the next BK of a stock once its last one is
over). The BK's band limit is 0 in their file. The gap test to its POP counts the alert's own
candles (`candle_tf`). The POP channel is unchanged: it buys the 3-minute alert's yellow POPs.

**To set on TradingView**: v55 pasted; the alert that was the 1-minute one recreated on a 3-minute
chart with the POP section's "the basis's timeframe" at 3, basis 15, pop 10%, the BACK's "% above
the basis" 0, "BACK fires at" "The touch's close above the basis". TURN reads the chart's own
candles too: at its 1-minute timeframe it sends nothing from a 3-minute alert (set it to 3 to keep
it, as a 3-minute TURN). **What was not measured**: real 3-minute alerts (the replica builds its
candles from TWS's 1-minute ones), and fills at the close + 0.5%; 8 of the 26 trades were still
open when the saved candles ended. The paper account is the measurement.

### 22.16 The POP candle's high, and the POP bought over it (script v56 and the bridge, 2026-12-03)

The operator, after the first 3-minute morning (OMH, BNGO and LOBO bought 7% over their POP's close, inside their POP
candle's long upper wick, and stopped): "initially, POPs were designed to catch sudden, fast moves, And, after changing it
to 3min tf, I think it's almost impossible catch such moves. And, that's why buying above the POP candle high seems like a
good opportunity to catch the stock who has an intention to move higher" (AKAN, EZGO 12-02, OMH 12-01). Measured on the
helper's TWS candles (`research/ema-vwap/pop_break_study.py`, 4 days): on 3-minute candles, the pop at 10% with the 12%
rule, the buy stop 1% over the POP candle's high waiting 15 minutes made 35 trades, 71% in profit, +$1,161 on $400 a trade
(+$541 without the two best), in profit on all four days, against +$768 (+$145) and two days for the buy 7% over the close
for 5 minutes; 0.5% over the high about the same, 2% less; a buy after a candle closed over the high lost; a smaller pop
helps the POP a little and costs the BK more (the setting is one for both), so it stays at 10%. "lets build it".

**The script (v56)** puts the POP candle's high in the POP's and the BACK's message, after `body` (a BACK carries its
POP's): `| high 11.87`, as a price. A reading only: no input, no plot, no rule; the POP is sent at its candle's close, so
the high is final. **The server** reads it as `pop_high` (not the day's `| day high +44%`) and passes it with the other POP
readings (`popBandFields`); `pinesim.simulate_pop(high=True)` (`selftest_pop_high`). Compiled on TradingView.

**The bridge**: `auto.entryFrom` `"high"` prices the POP's waiting buy at `auto.entryOverHighPct` (1) over the alert's
`pop_high` instead of `auto.entryStopPct` over its close, with `auto.entryValidSec` 900 in the operator's file; the limit
(1% over the trigger), the exits (from the trigger), the counts and every other rule as before; an alert without the high
is skipped (`no_high`). The operator pastes v56 and recreates the 3-minute alert; Watch only first.

## 23. TAP: a touch of a VWAP line from below, then the turn up (script v57, 2026-12-04)

The operator, on 1-minute charts of EVRL that morning (bought by hand at 1.45 on the live account, sold higher) and INV
the day before: "the stock moves up towards the vwap (any vwap), touches it and falls back to bollinger bands basis and
bounces and rallies up by the bb upper row. How could we catch them?", then "this setup works well with top gainers".
Four rounds of lists checked on their charts shaped the rule: "they usually go up towards the vwap, touch it (not cross)
and bounce" (QTEX, LGHL), "a lower volume stock" (GDHG), "I think the bounce was a candle sooner" (BYAH), "also seems like
a weaker stock" (VIVK). Then: "can we add this new setup to our pine script? … can we add it just alert not an
automation?", and of the settings: "I can set bb timeframe (only for the new setup) to 1min and chart timeframe 3min".

### 23.1 The rule

On the candles of TAP's own timeframe (1 minute by default, `tpTf`), each VWAP line on its own (session, month, year):

| Step | Condition |
|---|---|
| **The line** | has stood over the price: the last 30 candles of the day (`tpEst`) all closed under it, and it moved no more than 2% in them (`tpFlat`; 1% in v57, §23.6) |
| **The touch** | a candle's high comes within 0.5% under the line (`tpTouch`; no more than 1% over it) and the candle closes under it. Between 04:00 and 16:00 New York |
| **The pause** | the candles after it, 8 at most (`tpPause`). It ends, with no alert, at a close over the line or under the Bollinger middle (the mean of the last 20 closes), at a candle that trades through the line (0.2% over it; the first candle after the touch may), or when the fall from the touch's high passes 20% (`tpDipMax`) |
| **TAP** | the first green candle of the pause, from the second one on, once the fall from the touch's high is at least 1.5% (`tpDipMin`; the touch candle's own low counts) and a low of the pause has come within 2% of the middle (`tpNear`; 3% in v57, §23.6) → the alert |

One TAP a touch; a new touch can come once the pause is over. One alert a chart candle (the first). The gainer filter and
the alert window apply as to the other setups.

**Weak.** Two tests mark a TAP weak (a gray "tap" mark, `| weak`, stored and never announced, no number): the price is
under +20% against the prior regular close (`tpGainMin`), or the stock traded under $20K a minute in the ten candles up to
the touch, or a minute among them had no trade (`tpUsdMin`). They are the "top gainer" and the "lower volume stock" of the
operator's own remarks, and where the measurement put the profit.

### 23.2 What was measured before building

`research/ema-vwap/vwap_reject_study.py` (rule 2 with `--turn 3`; the README has every table). Four days of the helper's
saved 1-minute candles (11-30 → 12-03), counted only after the stock's first POP alert of the day (before it the candle
file exists because the stock popped later: a look ahead).

| Entry and exit ($300 a trade) | Trades | In profit | Net |
|---|---|---|---|
| The TAP, bought at the next candle's open, +10% / −10% | 30 | 60% | +$131 (every day ahead) |
| The same with a −5% stop | | | −$27 |
| …on stocks up 30% or more on the day | 6 | 6 | +$142 |
| …on stocks up 20% or more | 11 | 9 | +$156 |
| …on stocks up less than 30% | 24 | half | −$12 |
| A buy on the break of the line, +20% / −10% | 38 | 39% | +$89 |

Six to eleven trades in four days: a direction and no more. The first rule tried (any bounce off the middle after a touch)
made nothing, and a random minute on the same stocks did as well; a stop under the pullback's low and "riding the band"
both lost. So it is built as an **alert for the operator's eyes**: the helper does not trade it (it ignores every stage
but `pop` and `back`). Rerun the study as candle days accumulate.

### 23.3 How it runs on the 3-minute alert

The operator's subscription allows two watchlist alerts and the one in use is on 3-minute candles. TAP is judged on
1-minute candles all the same: the script asks for the candles of `tpTf` inside each chart candle
(`request.security_lower_tf`, the script's last request) and, on every update, steps through the ones that are finished
(every one on a closed chart candle; on the open one, all but the last). Its state is `var`, which TradingView rolls back
to the last closed chart candle before each update, so stepping through the same candles again counts nothing twice. The
alert is `alert.freq_once_per_bar`: it goes out inside the 3-minute candle, as soon as the 1-minute TAP candle is over
(the first trade of the next minute, or the chart candle's close), up to two minutes sooner than a 3-minute rule could.

The chart must be a whole multiple of `tpTf` (1m, 2m, 3m, 5m … for 1 minute); on a smaller chart TAP does not run. The
mark sits on the chart candle that holds the TAP candle.

**TAP's lines are its own.** Today's part of each is built from TAP's candles (the session line: the day's
Σ (high + low + close) / 3 × volume ÷ Σ volume; the month and the year line: the same sums added to the hourly sums of the
days before, the ones the drawn lines use), read at each candle's close. Every chart timeframe therefore judges the same
touches, and they are the study's lines to the cent. The lines drawn on the chart (from 30s bars, §16.9) sit within about
0.1% of them. The message carries TAP's own values, at the TAP candle's close.

### 23.4 The message, the server, the dashboard

```
TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | mVWAP 1.26 (+15.1%) | yVWAP 1.6 (-9.4%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle 1 | tap 1 | since 3 | day high +52% | tf 3
```

| Piece | Field | Meaning |
|---|---|---|
| the price | `price` | the TAP candle's close |
| `line` | `line` | the line touched; two that fire on one candle are named together (`session+month`), the readings then the nearer one's |
| `mid` | `bb_mid`, `bb_mid_pct` | the Bollinger middle at the TAP candle and the price against it |
| `drop` | `drop_pct` | the fall from the touch's high to the pause's low, % |
| `gain` | `gain_pct` | the price against the prior regular close, % (the strength test reads it) |
| `usd` | `usd_k` | thousand dollars traded a minute in the ten candles up to the touch |
| `candle` | `candle_tf` | TAP's timeframe |
| `tap` | `tap_n` | the day's TAPs sent on the ticker, this one included (a weak one: the count so far) |
| `since` | `since_n` | candles after the touch |
| `weak` | `weak` | a strength test failed |

No `stop` and no `vwap` piece. (`drop` and `gain`, not `dip` and `up`: those were pieces of the MACD's and the LIFT's
messages, removed in v44 and v39, and the checks still guard that they are gone.)

**Server** (`services/tv-setups.ts`): stage `tap`, its own ⚙ switch (on by default, after BACK in the menu), Telegram slug
`tv_tap`. A TAP that is not weak is announced **on or off the Momentum list** (the script's strength tests are its
top-gainer filter; the ⚙ rule "Momentum list only" does not apply), up to `TV_SETUP.tp_cap` (3) a day per ticker; off the
list it still buzzes on the phone. A weak one is stored quietly (`why: weak`). Fields on the row and the live alert:
`tapFields()`. **Dashboard**: a green TAP tag in the 📐 sidebar ("tap · fell 4.1% · up +45% · $35K/min"), a TAP filter in
the setups history, a TAP switch in the ⚙ menu, a toast and the bright sound. **Replica**: `pinesim.simulate_tap()`
against `tap_rule_direct()` (`selftest_tap`), and on the saved candles it finds exactly the study's 135 bounces on 1,139
stock-days.

**Checked on TradingView (12-04, through its MCP, §19.4):** the script compiles (two cosmetic `inline` warnings on the
TAP lines' checkboxes). The run tool computes the regular session only, so a pre-market case cannot be run there; the
replica, cut to 09:30–16:00, predicted a TAP on AUID 12-03 on the 3-minute bars of 13:03 and 13:09 New York, and
TradingView's run marked exactly those two bars (and a weak one on 11-30 15:54, a day the saved candles do not cover), with
no runtime error. The first compile failed on a local named `low` (a built-in's name): keep locals off built-in names.

### 23.5 Four setups switched off and out of the settings (v57)

The operator: "Maybe, we should hide/disable (or comment the code) TURN, EMA CROSS, PULLBACK from settings?", then "vwap+bb
cross actually works almost the same as our new setup, no? I think we can hide it as well". TradingView cannot hide an
input, so the 67 inputs of PULLBACK (§13), the VWAP + BB cross with its RETEST (§16), the EMA cross with the band's cross
and the BOUNCE (§18), the two basis lines (§13.8, §18.8) and TURN (§21) are **constants** now, each on its old line with
its old title in a comment, holding its old default; the six switches (`pbOn`, `vbOn`, `emOn`, `pbBsOn`, `bbBsOn`, `tnOn`)
are false. Their code is kept and runs to nothing: no mark, no alert. The settings dialog has 38 inputs: the gainer
filter, the alert window, the two VWAP sources, the POP's sixteen, TAP's sixteen. To bring a setup back, turn its constants
into inputs again (git: v56) and put them **last**.

The server and the dashboard are unchanged for those stages: a message from an older script is still read, and their ⚙
switches are still listed.

**v57 needs Reset settings once** (inputs left the middle; TradingView keeps saved values by position). Three POP defaults
became the operator's live settings so the reset lands on them: the basis's timeframe **3** (`ppTf`), the BACK's % above
the basis **0** (`ppTol`), the BACK within **10** candles (`ppWaitN`; the live rows' `since` never passed 10). The VWAP
lines, which the switched-off setups drew, are drawn by TAP's switches now (three new plots).

**Operator steps:** paste v57 → Settings → Defaults → Reset settings → check the POP group (3 / 0 / 10) → recreate the
3-minute watchlist alert (condition "Any alert() function call") → the 30-second alert has nothing left to send (it
carried PULLBACK) and can be deleted.

### 23.6 v58, the same day: the Style tab, and two limits moved after the first live hour

The operator, with v57 pasted: "I think we should also remove or hide settings from Style tab?", then, on EVRL's chart of
that morning: "I didn't see the TAP mark", and on POLA's: "here, I think not very correct, maybe".

**The Style tab.** TradingView lists every `plot` / `plotshape` there, drawn or not. The 35 plots of the setups that are
switched off are commented out, each where it stood (`// v58 (off): plot(…)`): the three VWAP lines the PULLBACK and the
VB drew, the PULLBACK's four marks, the VB's band and five marks, the EMA cross's eighteen, the two basis lines, the
TURN's two. Twelve are left: the POP's seven (its basis, the POP's and the BACK's marks, the two gray ones, the RVol 1m
and 5m lines) and TAP's five (its three VWAP lines, its mark, the gray one). A plot's style is kept by position, so the
paste needs Reset settings once more.

**The line may have moved 2% (`tpFlat`, 1% in v57).** EVRL 12-04, the operator's own example: the year line was still
being pulled down by the morning's volume when the price reached it, about 1.7% in the half hour before the touch, so
v57 counted no touch and drew nothing. The operator set 2% on the chart and the mark appeared on the 15:12 candle (their
clock; the 1-minute TAP candle is 05:12 New York at 1.43, three minutes before their own buy at 1.45). On the four
measured days the limit hardly acts: 1% → 30 trades, +$131; 2% → 31, +$95; 3% → 32, +$123; none at all → 33, +$89
(+10% / −10%, $300 a trade).

**The fall must come within 2% of the middle (`tpNear`, 3% in v57).** POLA 12-04: the touch of the month line was
07:14–07:15 New York (high 0.344), and v57 marked 07:16, the first small green candle, at 0.334 and still 2.8% over the
middle; the price fell for five more minutes to 0.3175 and turned at the middle around 07:23. At 2% the mark is 07:19 at
0.325, and EVRL's stays where it was (its low was 1.6% over the middle; at 1.5% it would move to 05:15). Measured with
the 2% line limit, same four days, +10% / −10%:

| A low within … of the middle | Trades | In profit | Net | Days ahead |
|---|---|---|---|---|
| 3% (v57) | 31 | 58% | +$95 | 3 of 4 |
| **2% (v58)** | 28 | 64% | +$195 | 4 of 4 |
| 1.5% | 27 | 63% | +$167 | 4 of 4 |
| 1% | 25 | 60% | +$134 | 4 of 4 |
| 0.5% | 21 | 57% | +$108 | 2 of 4 |

A wider touch (`tpTouch` 1% for 0.5%) was measured too and left alone: half as many cases again and the profit gone
(50 trades, +$5), though the strong stocks' part held. These are two numbers moved on two charts and four days: a
direction, to be graded on the stored TAP rows.

**What was checked.** v58 compiled on TradingView with the plots commented out (the same two cosmetic warnings); the two
default numbers were changed after that compile. The replica on that morning's 1-minute prices (Yahoo's, with the touched
line held at the level read off the operator's chart) puts EVRL's TAP at 05:12 under both versions and POLA's at 07:16
under v57 and 07:19 under v58, which is what the operator's chart showed for v57. TradingView's own tools cannot run a
pre-market case (regular session only).

**Operator steps:** paste v58 → Reset settings → check the POP group (3 / 0 / 10) and TAP's two numbers (2 and 2) →
**recreate the 3-minute alert** (an alert keeps the settings it was created with, so the one made under v57 still runs 1%
and 3%).

## 24. BRK: through the Bollinger upper band, back to its basis, then over the push's high (script v59, 2026-12-06)

The operator, 2026-12-05, with four 3-minute charts of TWG (a white line at the first push's high, the break of it
marked) and three that failed: "first, price rallies through bb upper row then pulls back to its basis (or sometimes to
vwap, if its between upper and basis rows) then rises up and breaks that upper row level, with higher volume than previous
candles … This setup works well with session's top movers." After the measurement: "new breakout alert if possible". And
on 12-06, with a chart of SXTP whose push was one small candle over a flat band: "such setups shouldn't be counted as
breakout, their first move by bb upper row is too weak. Proper moves is twg example, upper row candles also with higher
volume."

It is the script's third running setup (section 11, the last), sent from the same 3-minute alert as POP / BACK and TAP,
stage `brk`, shown on the dashboard and the phone as **BREAKOUT**. An alert for the operator's eyes: the helper does not
trade it.

### 24.1 The rule

On the chart's own candles (`brTf`, 3 minutes: the setup runs on the chart whose timeframe that is), with a Bollinger
band of its own, the operator's chart band: 20 candles, 2 deviations, **the basis an EMA of the closes**.

| Step | What |
|---|---|
| the push | a candle **closes over the upper band**. While new highs come, the push's high rises with each; the candles from that first one to the candle of the high are the push |
| the pullback | a later candle that makes no new high comes down **to the basis** (its low within 1% over it, `brTol`), or to the **session VWAP** when that line lies between the basis and the upper band, or has fallen **5% from the push's high** short of both (`brLoose`; two of the operator's four TWG examples turn before the basis). From here the push's high is the level |
| **BRK** | the price **trades over the level** → the alert, at that moment (one a candle, `alert.freq_once_per_bar`). A breaking candle that closes over the band is the next push |
| off | a candle closes more than 3% under the basis (`brFail`), or 60 candles pass after the pullback began (`brWait`), or the day ends |

Between 04:00 and 16:00 New York, inside the alert window, gainers only (the filter at the top; `brGainOn`).

**Weak** (a gray "brk" mark, `| weak`, stored, never announced, no number), any of:

- the first push is under **10%** (`brPushMin`): the close before its first candle → its high;
- its biggest candle traded under **5 times** the average of the 20 candles before the push (`brPushVol`);
- the stock is under **+20% on the day** (`brGainMin`): the level against the prior regular close ("top movers");
- when set, the pullback lasted fewer than `brBaseMin` candles (0 = off, the default).

The first two are the operator's SXTP point. Each has `0 = no test`.

### 24.2 What was measured before building

`apps/api/scripts/research/ema-vwap/band_break_study.py` (the research README has the tables), five days of the helper's
saved candles (11-30 → 12-04), counted only after a stock's first POP alert of the day, a buy stop at the level, $300 a
trade:

- **The break is worth something:** +20% / −10% → 231 trades, 48% in profit, +$1,277 (+$5.53 a trade), against −$2.81 a
  trade for a random minute in any popped stock and −$0.80 for a random minute in the same stocks after the buy.
- **There are far too many to look at:** 798 breaks in five days, 160 a day.
- **The strong push does not sort them.** A push of 10%+ on 5x+ volume: 124 trades, +$475; the rest: 137 trades, +$730.
  The weakest pushes (under 5%) did about as well as the strongest. So the test is the operator's definition of the
  pattern; what it does is cut the count: 184 breaks (37 a day), and with the stock up 20%+ on the day 107 (21 a day;
  80 trades, +$545).
- **The long pullbacks are the good ones:** 10 candles or more → 81 trades, 51% in profit, +$757, every day ahead;
  with the two tests above → 38 breaks (8 a day), 27 trades, 56%, +$439, every day ahead. That is `brBaseMin`, off by
  default so that the marks match what the operator described; **10 is the number to try**.
- The first five buys of a day are about even (−$14): it is not a setup for the helper's plan as it stands.

(These numbers were corrected on 12-06 in the evening: the study had dated each POP alert on the Tashkent clock, which
let breaks before a stock's first POP of the day into a quarter of the stock-days. The first figures were 247 trades,
+$1,467, 684 breaks, 137 a day; nothing in the reading changed. The research README has the table of both.)

One week, one market. The stored rows (weak ones too) are how it gets graded.

### 24.3 How it runs

No request of its own: the band is `ta.ema(close, 20)` + 2 × `ta.stdev(close, 20)` on the chart's candles, the VWAP is
the script's session line, the volume average the script's `volAvg20`. The state is `var` (the phase, the level, the
push's readings, the pullback's low and start), so on a candle that is still open every update starts from what the
last closed candle left: the break is asked against the level as that candle left it, the alert goes out at the first
trade over it, and nothing is counted twice. While a pullback waits for its break the level is drawn as a white line
(`"BRK: the push's high (v59)"`), the operator's own line on their charts.

The message:

```
BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | mVWAP 1.5 (+28.7%) | yVWAP 2.4 (-19.6%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle 3 | brk 1 | day high +131% | vwap 30s | tf 3
BRK SXTP 3.47 | sVWAP 3.44 (+0.9%) | top 3.46 | push 1.2% | pvol 2.1x | pull 0.9% | bars 4 | off vwap | gain +3.0% | candle 3 | brk 0 | weak | day high +12% | vwap 30s | tf 3
```

| Piece | Field | What |
|---|---|---|
| the price | `price` | the price that broke the level |
| `top` | `brk_top` | the level: the push's high |
| `push` | `push_pct` | the push's size, % |
| `pvol` | `push_vol_x` | its biggest candle against the 20 candles before it |
| `pull` | `pull_pct` | how far the level stands over the pullback's low, % |
| `bars` | `base_n` | candles from the one that began the pullback to the break |
| `off` | `pull_to` | what the pullback came down to: `basis`, `vwap`, or `part` (a 5% fall short of both) |
| `gain` | `gain_pct` | the level against the prior close, % (TAP's field) |
| `candle` | `candle_tf` | BRK's timeframe |
| `brk` | `brk_n` | the day's BRKs sent on the ticker; a weak one is not counted (`brk 0` = none so far) |

No stop. (`top` and `off` because `level`, `break`, `base` and `from` are pieces of removed or other setups that the
checks still guard; the head is `BRK` because `BREAK` was the VB's until v28 and still gets a 400.)

### 24.4 The server and the dashboard

Stage `brk` (`TvStage`, `WEAK_STAGES`, `TV_STAGE_ORDER` after `tap`), label BREAKOUT, icon 🚀, Telegram slug `tv_brk`.
The gate treats it as it treats a TAP: one that is not weak is announced behind its own ⚙ switch (on by default; a list
saved before v59 gives it its default) and `TV_SETUP.br_cap` (3 a day per ticker), **on or off the Momentum list**, and
an off-list one buzzes on the phone. Rows carry `brkFields`; `storedSetupFields` gives a reloaded page the same. The
dashboard: a magenta BREAKOUT tag, a row in the 📐 sidebar ("over 1.90 · push +20% on 12× · 31 candles back · up
+127%"), the ⚙ switch, the history table's filter, a toast and the bright sound. Replicated in `pinesim.simulate_brk`
(`brk_rule_direct`, `selftest_brk`), which finds 1,301 of the study's 1,307 breaks on the saved candles.

### 24.5 Operator steps

Paste v59 → **no Reset settings** (the new inputs and plots are the last ones) → look at the group "BRK: through the
Bollinger upper band, back to its basis, then over the push's high (v59)" → **recreate the 3-minute alert** (the one
made under v58 runs v58 and sends no BRK). To see only long-base breaks announced, set "a pullback shorter than this
many candles" to 10 before creating the alert.

### 24.6 LINE: the heads-up when the white line appears (script v60, 2026-12-09)

The operator, trading by hand again: "I need to receive an alert when bb white label appeares, not only when brk". A
BRK comes at the trade that breaks the level, which is late for someone who wants to be at the chart with an order
ready. **LINE** is the message one step earlier: the moment the pullback is in (§24.1's second row) and the push's high
becomes the level, which is when the chart's white line appears.

| | |
|---|---|
| **When** | on the candle that begins the pullback: it makes no new high and its low is in the pullback's zone (within 1% over the basis, or over the session VWAP between the basis and the band, or 5% under the push's high). Sent **inside the candle** (`alert.freq_once_per_bar`), at the first update on which that is true |
| **Under** | the BRK's conditions: 04:00–16:00 New York, the alert window, the gainer filter, and its own switch (`brLnOn`, the script's last input, on) |
| **Weak** | by the BRK's tests that are settled by then: the first push under 10%, its biggest candle under 5 times the 20 before it, the stock under +20% on the day. The pullback's length is not known yet, so `brBaseMin` plays no part. A weak LINE carries `| weak`, takes no number, and its line is drawn **gray** (the same plot, one of two colours; a white line is a strong one) |
| **Not** | an entry, and no stop. Bought at the line (or 1–2% over it) the lines lost on the helper's six days (`research/ema-vwap/line10_study.py`, `line10_filter_study.py`: 33–40% in profit after the stock's first POP), so this is an alert to look, not a signal to buy |

```
LINE TWG 1.71 | sVWAP 1.7 (+0.6%) | mVWAP 1.5 (+14.0%) | yVWAP 2.4 (-28.8%) | top 1.9 | push 20.3% | pvol 11.5x | pull 11.8% | off basis | gain +127.0% | candle 3 | lines 1 | day high +131% | vwap 30s | tf 3
LINE SXTP 3.41 | sVWAP 3.44 (-0.9%) | top 3.46 | push 1.2% | pvol 2.1x | pull 1.8% | off vwap | gain +3.0% | candle 3 | lines 0 | weak | day high +12% | vwap 30s | tf 3
```

The BRK's pieces and fields (§24.3) with three differences: the price is the last one at that moment, not a break's;
`pull` is the level over the pullback's low **so far** (the candle's own low); there is no `bars`; and the count is
`lines N` (`line_n`: the day's LINEs sent on the ticker, a weak one not counted). The piece is `lines` because
`| line session` names the VWAP line in the older setups' messages. One builder writes both messages (`brMsg(bool ln)`).

Three things to know:

- **A LINE the chart does not keep.** The state is rolled back on every update of an open candle. If a candle's low
  comes into the zone (LINE sent) and the same candle then trades over the push's high, that candle is the push again:
  the level rises to its high, no pullback began, and the finished candle shows no line. The price did go through the
  level the LINE named, and the script sends no BRK for it. `pinesim` works on finished candles and does not hold such
  a LINE either.
- **A LINE and its BRK never share a candle.** The line goes up in the push's branch; the break is asked from the next
  candle on. So the heads-up is at least one candle's open ahead, and on a fast stock it can be only seconds ahead.
- **About twice as many as BRKs.** Not every line is broken (a close 3% under the basis or 60 candles end it). On the
  replica's generated tapes there are 242 LINEs for 121 BRKs; live, the 3-minute alert sent 385 BRKs on 12-08, 36 of
  them strong, so expect on the order of 70 strong LINEs a day from an alert on 3-minute candles with the default
  settings. The cap is 3 a ticker a day.

**The server and the dashboard.** Stage `line` (`TvStage`, `WEAK_STAGES`, `BRK_STAGES` = the two stages that carry
`brkFields`; in `TV_STAGE_ORDER` between `tap` and `brk`), label LINE, icon 📏, Telegram slug `tv_line`. The gate treats
it as it treats a BRK: one that is not weak is announced behind **its own ⚙ switch** (on by default; a list saved before
v60 gives it its default; it does not follow the BRK's switch) and `TV_SETUP.ln_cap` (3 a day per ticker, on `lines
N`), on or off the Momentum list, and an off-list one buzzes on the phone. The stage is in the gate's key, so a LINE
and a BRK of one ticker are never each other's re-delivery. Rows carry `brkFields` (no `base_n` / `brk_n`, with
`line_n`). The dashboard: a white LINE tag, a row in the 📐 sidebar in the BRK's thread ("line 1.90 (+11% away) · push
+20% on 12× · up +127%"; live for 30 minutes, and the BRK takes its place when it comes), the ⚙ switch "LINE (before a
BREAKOUT)", the history table's filter, a toast and the bright sound. Replicated in `pinesim.simulate_brk(lines=[])` /
`brk_rule_direct(lines=[])` (`selftest_brk`: the two ways agree, every BRK has its LINE with the same level and verdict).

**Operator steps.** Paste v60 → **no Reset settings** (one new input, the last; no new plot) → **recreate the alert**
(an alert keeps the script version and the settings it was created with). Two things decide which lines it sends:

1. *The alert's own BRK settings.* The alert running on 12-08 was created with the defaults (3-minute candles, band
   20), so its BRKs and LINEs are the 3-minute chart's, not the lines of a chart set to 10-minute candles and band 10.
   BRK and LINE run only on a chart whose timeframe equals "BRK: its candles' timeframe", so lines of 10-minute candles
   need an alert created on a **10-minute chart** with those settings (the second alert slot; POP / BACK / TAP stay on
   the 3-minute alert, and on the 10-minute one TAP's switch can be turned off so that it is not sent twice).
2. *The strength tests.* A gray line is a weak one and stays quiet. To hear every line, set the three tests (the push's
   size, its volume, the day's gain) to 0 before creating the alert; to hear fewer, raise them.

**The alerts as created (2026-12-09, read through TradingView's MCP).** The operator went to 1-minute candles for trading
by hand and made two alerts under v60 (`pine_version` 60.0, 53 inputs each, webhook set):

| Alert | Interval | What it sends | Settings that differ from the defaults |
|---|---|---|---|
| "mVWAP-BB 1 min" | 1 | POP, BACK, TAP, BRK, LINE on 1-minute candles | the POP's and the BRK's timeframes 1 (first created on **"Chart"**, an empty string; set to 1 an hour later), alert window 0000-2359 |
| "mVWAP-BB 5 min" (the name it was created with) | **10** | BRK and LINE on 10-minute candles, band 10: the operator's chart | `ppOn` and `tpOn` off, BRK timeframe 10 and length 10 (created as 5 minutes / 20, edited in place an hour later), alert window 0000-2359 |

Both run on a watchlist of 970 symbols. An alert can be edited in place (its interval and its inputs changed, the same
alert id): the second read showed the new values, so "recreate" is not the only way to change a setting.

**A timeframe input on "Chart".** TradingView's "Chart" choice is the empty string. The setups run (checked on
TradingView: `timeframe.in_seconds("")` is the chart's, 60 on a 1-minute chart), but the script writes the input's
string into the message, so the piece arrives as `| candle  |` with nothing in it. Since 2026-12-09 `parseTvMessage`
reads an empty `candle` piece as the alert's own `tf` (the candles are the chart's); a message with no `candle` piece
keeps none. Without that the texts read "? candles" and rows carried no timeframe. The script-side fix (write
`timeframe.period` when the input is empty) is for the next script version; it needs no step from the operator.

### 24.7 The LINE's own mark, and the pullback to the basis alone (script v61, 2026-12-15)

The operator trades the pullback itself by hand ("only when bb starts widening and price moves up by bb upper row, and
price pulls back to its basis"; measured in `research/ema-vwap/band_walk_pullback_study.py`: catchable, about even as a
rule, better bought at the basis than after the bounce's candle, and the widening test sorts nothing). Their own words
for it: "I know it's too noisy, and not ideal setup for automation, but I think it's tradable manually". The LINE is
that moment, and two things kept it from being what they look for on a chart:

- **Where it fired.** On GNLN 12-14 (2-minute candles, band 15) the push's high was 2.00 at 18:00 Tashkent; the low
  came to the basis at 18:06–18:08 (1.79), but the line went up at 18:04, when the low (1.82) came within 1% of the
  session VWAP (1.85), which lay between the basis and the upper band: the rule's second way in. With the fall's % at
  its default 5 it would have gone up at 18:02 (1.89, 5% under the high). On CNEY 12-10 every LINE was `off part`.
- **How it is drawn.** A white line at the push's high, from that candle on: the level to break, not the place of the
  pullback. "It didn't look like white I described. In this screenshot, the marker should appear around 18:08 and
  around $1.80".

v61:

- **`brVwapOn`** ("BRK: the pullback may also be to the session VWAP, when that line lies between the basis and the
  upper band", the script's last input, on by default): off, `brRef` is the basis whatever the VWAP does, so a LINE
  (and the BRK after it) reads `off basis` or `off part`, and with the fall's % (`brLoose`) at 0 `off basis` alone.
- **A mark at the LINE's candle**: `plotshape(brShow and brLnFire …)` under the bar, "LINE" on white for one that is
  announced and "line" on gray for a weak one (the script's last two plots). The white line at the push's high stays.
  The mark is drawn where the alert is sent: inside 04:00–16:00 New York, the alert window and the gainer filter.
- Nothing else: the message, its pieces, the server, the dashboard and the helper are as they were. `pinesim`'s
  `BRK_DEFAULTS` has `vwap_alt` (the self-test runs it off, alone and with `loose` 0 and `tol` 0: every pullback is
  then `off basis`).

**The operator's settings for the pullback at the basis** (theirs to make, in the alert and on the chart's copy of the
indicator, which keep separate settings): "…or a fall of this %" 0, the new VWAP switch off, the volume test
("biggest candle … times the average") 0 (it alone made CNEY's lines gray: 3.2× and 3.3× against 5×), and the band's
length to taste (15 on a 2-minute chart is about 30 on the 1-minute alert). The tolerance ("a candle's low within this
% over the basis", 1) decides how early: at 1 GNLN's mark is the 18:06 candle, at 0 the 18:08 one. A LINE is still gray
when its push is under 10% or the stock under +20% on the day, and the server announces at most three a stock a day
(`TV_SETUP.ln_cap`).

**Operator steps.** Paste v61 → **no Reset settings** (one new input, the last; two new plots, the last) → edit the
alert so that it runs v61 with those settings (an alert keeps the script version and the settings it was saved with).

### 24.8 BRK and LINE after the close (script v62, 2026-12-15)

With v61 on the chart the operator sent GNLN 12-11 (2-minute candles): "it works. But, here it missed some marks? Maybe
should I change some settings? … around 18:46 and 02:32". Replayed on the helper's saved candles with their settings
(`pinesim.simulate_brk`: `len` 20, `tol` 1, `loose` 0, `push_vol` 0, `vwap_alt` off):

- **18:46 Tashkent was a setting.** The script's copy of the band was at length 20 while their chart draws a band of
  15: after the pop from 0.48 the EMA 20 stood at 0.94 with the low at 1.06 (13% over it), the EMA 15 at 1.05 (a
  touch). With `len` 15 the replay has a strong LINE on the 18:46 candle. The band the script judges is `brLen`, not
  whatever band indicator is on the chart: they have to be set to the same length by hand.
- **02:32 Tashkent was the hours.** That is 16:32 New York: the low came to the basis (1.21 against 1.22) and the
  white line was drawn (the plot is not tied to the hours), but BRK and LINE are sent only from 04:00 to 16:00 New
  York (`brMins >= 240 and brMins < 960`, the rule TAP has too), so there was no mark and no alert.

v62: **`brLateOn`** ("BRK: also after the regular session, until 20:00 New York", the script's last input, off by
default). On, both conditions read `< 1200` in the place of `< 960`: the replay then has LINEs at 02:32 and 03:02
Tashkent and a BRK at 02:46. Nothing else changes; the server has no hours rule of its own for these stages, so with
the switch on in the alert its LINEs and BRKs are announced until 06:00 Tashkent (the ⚙ stage switches and the phone's
`ALERTS_DISABLED` slugs `tv_line` / `tv_brk` are the ways to quiet them). `pinesim`: `BRK_DEFAULTS['late']`.

**Operator steps.** Paste v62 → **no Reset settings** → on the chart's copy and in the alert: the band's length 15 (30
in the 1-minute alert is about the same band), the new switch on if after-hours marks are wanted → edit the alert so
that it runs v62.

### 24.9 The band's basis: the EMA or the SMA (script v63, 2026-12-15)

The BRK's band has stood on an EMA of the closes since v59 (the operator's TWG charts were drawn that way), and the
LINE's mark shows where the script's basis was touched. Beside a plain Bollinger band (an SMA basis), which is what
TradingView's own indicator draws by default, the mark looks detached: after GNLN's pop of 12-11 the EMA 30 of the
1-minute closes stood near 1.05 at the low of 1.06 and the SMA 30 near 0.95. The operator: "it looks like I was
checking with bb with EMA, not SMA", then "even I use EMA for bbs, but it would be nice if we add it".

v63: **`brMa`** ("BRK: the band's basis: the EMA of the closes, or their SMA (the plain Bollinger band)", the script's
last input, "EMA" by default). Both are worked out on every candle (`brEmaB`, `brSmaB`) and `brBasis` is the one
chosen; the upper line, the pullback, the "off" close and everything after read `brBasis` as before. The deviation is
the same in both (the closes' about their own mean). `pinesim`: `brk_band(…, kind)`, `BRK_DEFAULTS['basis']`.

The band the script judges and the band on the chart are still two things set by hand: length (`brLen`), deviations
(`brMult`) and now the basis.

**Operator steps.** Paste v63 → **no Reset settings** → nothing to change unless an SMA band is wanted; the alert is
edited so that it runs v63 (with its v61 / v62 settings).

## 25. JUMP: a low at the Bollinger lower band, then the first close back over its basis (script v64, 2026-12-15)

The operator, with a 3-minute chart of GNLN 12-12 Tashkent (band 15, 2, an EMA basis) and three spots on it, 00:21–00:30,
02:03–02:15 and 05:33–05:39: "how to catch such pattern …? So, basically, price is jumping from bottom bb line to upper
line (sometime it slows down a little bit on the basis, then moves to upper line)".

### 25.1 The rule

On the chart's own candles (no timeframe input: the `candle` piece is the chart's), with a band of its own (`jpLen` 15,
`jpMult` 2, `jpMa` EMA or SMA):

- **the touch**: a candle's low at or under the band's lower line (within `jpTol` % over it; 0 by default);
- **JUMP**: the first candle, that one or one of the `jpWait` (6) after it, that closes over the basis after a close at
  or under it. Sent at that close (`alert.freq_once_per_bar_close`). Any close that crosses the basis ends the wait,
  whether a JUMP was sent or not; a touch more than `jpWait` candles old is dropped, and a later touch starts it again;
- **weak**: the band is wider than `jpWideMax` % (8; 0 = no test), upper − lower over the basis: a gray "jump" mark,
  `| weak`, no number, stored quietly;
- sent between 04:00 and 16:00 New York (20:00 with `jpLateOn`), behind the alert window and the gainer filter (`jpGainOn`).

Message:

```
JUMP GNLN 1.12 | sVWAP 1.21 (-7.4%) | mVWAP 1.05 (+6.7%) | yVWAP 0.92 (+21.7%) | floor 1.06 | roof 1.149 | wide 7.3% | wait 1 | gain +131.0% | candle 3 | jump 1 | day high +262% | vwap 30s | tf 3
```

`floor` the lowest low since the touch, `roof` the band's upper line at the JUMP (where the jump aims), `wide` the band's
width, `wait` candles from the touch (0 = the same candle), `gain` the price against the prior close, `jump N` the day's
JUMPs on the ticker (a weak one is not counted). Server fields `jump_floor`, `jump_roof`, `band_wide_pct`, `wait_n`,
`jump_n`, with TAP's `gain_pct` and `candle_tf`. No stop.

### 25.2 What was measured before building

`research/ema-vwap/band_swing_study.py` (ten days, 12-02 → 12-15, the helper's saved candles, 3-minute candles, band 15 on
an EMA, bought at the next open, $300): about 93 a day; the close over the upper line follows within 6 candles one time
in five (19%), a close under the lower line first 15%; +20% / −10% +0.44% a trade, +10% / −5% −0.22%, before about 0.7%
of commissions a round trip. Under 8% of width the better half (+1.39%, the jump finishing 23%); 8% or wider −0.72%.
Every other close over the basis (no touch before it) did as well per trade: the touch does not sort them. The operator
asked for it as an alert to trade by hand: "yes, let's build it". It is not an entry rule.

On GNLN 12-12 (Tashkent, 3-minute candles) `pinesim.simulate_jump` finds the three spots: 00:21 (gray: the band was 8.1%
wide), 02:06 and 05:33 (16:06 and 19:33 New York: with `jpLateOn`), and two more, 01:33 and 04:27.

### 25.3 How it runs

Script section 12, the script's last code: ten inputs in the group "JUMP: a low at the Bollinger lower band, then the
first close back over its basis (v64)", both bases worked out on every candle (`jpEmaB`, `jpSmaB`), `var` state for the
touch that is waited on (`jpTouch`, `jpLow`) and the day's count (`jpN`, reset on `newDay`), the message builder `jpMsg()`,
the alert at the candle's close (the script's last `alert()`), and two plots, the script's last: "JUMP" on aqua under
the candle, "jump" in gray for a weak one. No request of its own. Replicated in `pinesim.simulate_jump` (with
`jump_rule_direct` and `selftest_jump`: identical on 13 generated tapes × 11 settings).

### 25.4 The server and the dashboard

Stage `jump`, after BRK everywhere (`TV_STAGE_ORDER`, the ⚙ list). Announced behind its own ⚙ switch (on by default; an
older saved list gives it "on") and `TV_SETUP.jp_cap` (3 a day per ticker, on `jump N`), on or off the Momentum list like a
TAP or a BRK; a weak one stored and never announced. Telegram slug `tv_jump`. On the dashboard: its own tag, a thread of
its own by candle timeframe, a lead line with the roof and the floor.

### 25.5 Operator steps

Paste v64 → **no Reset settings** (ten new inputs and two new plots, all last) → on the chart's copy and in the alert:
the band to match the chart (15 on a 3-minute chart is about 45 on the 1-minute alert), `jpLateOn` on for after-hours
JUMPs, the width limit to taste (00:21 on GNLN was 8.1%) → edit the alert so that it runs v64.

## 26. PULL: Option A front-side pullback to rising 20 EMA (script v65–v67, 2026-12-16)

After calibrating **Option A** ("First Pullback to Rising 20 EMA") on 12 days of 1m candles (`research/ema-vwap/README.md`:
`+12% / −6%` bracket on `>= $1`, `>= $1M` 5m dollar-volume front-side runners delivered `51` trades, `47%` WR, `+2.07%` net/trade
vs `−$512` chasing green bounces), the operator asked for a dedicated TradingView alert + fast limit execution at the EMA:
*"let's build a new tv alert to catch such moves. Because, it's too hard for me too catch them, plus, place an order at ema level,
when stock is moveing quickly"*.

### 26.1 The rule

On the chart's own candles (1-minute by default; no timeframe input — `candle` is the chart's timeframe), using an EMA Bollinger Band
(`plLen = 20`, `plMult = 2.0`):

- **the push (`plPh = 1`)**: a candle closes above the upper band (`plUpper = ta.ema(close, 20) + 2 * ta.stdev(close, 20)`).
  While waiting, any new candle high lifts `plTop`.
- **PULL (intrabar)**: the first later candle that makes **no new high** (`high <= plTop`) and whose low comes within `plNear` (`2.5%`)
  above the 20 EMA (`low <= plBasis * (1 + plNear / 100)`) fires **intrabar** (`alert.freq_once_per_bar`) and resets `plPh := 0`
  (so a fresh push above the upper band is needed before the next PULL). Firing ~2.5% *before* the touch gives the operator
  seconds to click the dashboard's 1-click `@ $X.XX` button and rest a limit buy at the 20 EMA before price tags it.
- **Option A quality gates (`| weak` if any fail)**:
  - **Price floor:** `plBasis >= plMinPx` (`$1.00`)
  - **5m dollar liquidity:** `plUsd5 >= plMinUsd5` (`$1,000K` = `$1M`), computed as `math.max(math.sum(close * volume, 5), nz(math.sum(close * volume, 5)[1])) / 1000` so an early-second intrabar tick on a fresh 1m bar never falsely loses 20% of its 5-minute dollar volume
  - **Rising EMA slope:** `(plBasis / plBasis[5] - 1) * 100 >= plSlopeMin` (`+0.8%` over 5 bars)
  - **Above session VWAP (`plVwapOn`):** `close >= svwap * 0.99` (1% tolerance)
  - **Anti-knife guard:** red candle drop `(open - close) / open * 100 <= plMaxDrop` (`5.0%`) AND `close >= plBasis * 0.985`
  - **Day gain:** `(close / prevDayClose - 1) * 100 >= plGainMin` (`+20%`)
  - **Front-side HOD proximity (v66):** `(dayHigh - plBasis) / dayHigh * 100 <= plMaxOffHod` (`12%`; uses the smooth 20 EMA rather than flickering intrabar `close`, filtering both back-side lower-high bounces and deep crashes off parabolic spikes)
  - **2-pullback daily cap (v66):** `plN < plMaxPulls` (`2` strong PULLs per ticker per day; 3rd+ pullbacks are marked gray/`| weak` directly on the chart, matching the server's `TV_SETUP.pl_cap = 2`)
  - Any failure marks the candle gray (`"pull"`), adds `| weak`, skips `pulls N`, and is stored quietly (never announced).
- **Hours:** 04:00–16:00 New York (`plLateOn = false` by default; `true` extends to 20:00 NY), behind `inWindow` and `plGainOn`.

Message:

```
PULL NWGL 5.05 | sVWAP 3.95 (+27.8%) | mVWAP 3.80 (+32.9%) | yVWAP 4.10 (+23.2%) | ema 20 4.95 (+2.0%) | top 5.40 | slope +2.1% | usd5 3420.0K | gain +82.0% | candle 1 | pulls 1 | day high +88% | vwap 30s | tf 1
```

`ema 20 4.95 (+2.0%)` carries the exact 20 EMA level (`ema_len`, `ema`, `ema_pct`), `top` the push's high (`brk_top`),
`slope` the 5-bar EMA rise (`slope_pct`), `usd5` the 5m dollar liquidity in `$K` (`usd5_k`), `gain` the day gain (`gain_pct`),
and `pulls N` the day's strong PULL count (`pull_n`). No stop in the message (exits come from the TWS bridge bracket).

### 26.2 Server, dashboard, and 1-click `@ EMA` execution

- **Server (`apps/api/src/services/tv-setups.ts`, `poller.ts`, `telegram.ts`):** Stage `pull`, after `jump` in `TV_STAGE_ORDER`
  (on by default; pre-v65 stored lists auto-enable it). Announced on or off the Momentum list when strong (exempt from
  `offscreen_silent`), capped at `TV_SETUP.pl_cap = 2` strong PULLs per ticker per day (`pulls N`). Telegram slug `tv_pull`.
- **Dashboard (`apps/web/src/components/screener/TvSetupsSidebar.tsx`, `TvStageTag.tsx`):** Bright cyan `#13c2c2` `PULL` pill,
  dedicated thread (`pl:<tf>`), 15m live window, lead text `pull · EMA $4.95 (+2.0%) · $3.4M/5m · slope +2.1% · +82%`.
  When the TWS bridge is on and `s.ema` is present, a `PULL` card shows a primary **1-click `@ $4.95`** button right next to
  outlined `Buy` — clicking it sends `entry: "limit"` with `limit_price: s.ema` to `tools/tws-bridge` (which rests a 10-minute
  GTD `BUY LMT` at `EMA + 0.5%` with the `+12% / −6%` bracket attached and a 3% anti-knife crash guard; strictly human-clicked,
  never automated).
- **Simulator & tests:** Replicated in `pinesim.py` (`PULL_DEFAULTS`, `simulate_pull`, `selftest_pull` including early-tick
  `plUsd5` check) and verified in `verify-tv-setups.ts` (all checks green).

### 26.3 Operator steps

Paste v65 into TradingView Pine Editor → **Save (NO Reset settings** — all 13 new inputs and 2 new plots are last) → edit the
`"mVWAP-BB 1 min"` watchlist alert so it runs v65 with `PULL` on (and keep `JUMP` / `TAP` off per Option A) → restart local
`tools/tws-bridge` to pick up `entry: "limit"` (no `config.json` edit required; defaults apply automatically).

### 26.4 Live trading cheat sheet (Option A)

**One-line loop:** *Cyan `PULL` chimes → 5-sec check (clean front-side + no RVD red crash bar + tight spread) → 1-click **`@ $X.XX`** → let it fill at the 20 EMA or miss → hands off `+12% / −6%`.*

1. **Wait for a cyan `PULL` alert (`14:00–02:00` Tashkent / `04:00–16:00` NY).**
   The script has already screened for `>= $1`, `>= $1M` / 5m dollar volume, day gain `>= +20%`, above session VWAP, rising 20 EMA (`>= +0.8%`), and no falling-knife bar. Glance at the **1m chart** for **5 seconds** and check 3 things:
   - **Front-side move:** still trending up cleanly (within ~90 min of its first pop, not dead/chopping sideways for hours).
   - **Orderly pullback (`RVD` check):** normal pullback candles — **skip** giant solid-red crash bars (`−40%+` red delta / white border) slamming straight through the 20 EMA.
   - **Spread:** bid/ask spread is reasonable (`<= 1–2%`), not a thin wide spread.
2. **Entry — click the primary `@ $X.XX` button (not `Buy`).**
   - Rests a **10-minute GTD limit buy** at **`EMA 20 + 0.5%`** for **`$300`** with the **`+12% / −6%`** bracket attached.
   - **No chasing:** if price bounces without filling you, let it go — never hit `Buy` or Quick Order `+2% to +5%` above the 20 EMA.
   - **Anti-knife guard:** if price already crashed `> 3%` below EMA, the bridge blocks it (`below_level`) — treat it as a saved trade and move on.
   - **Expired unfilled:** move on (no revenge click).
3. **Once filled — hands off.**
   - **Do not sell early** at `+3%` or `+7%` — let **`+12%`** hit.
   - **Do not panic-sell** at `−3%` — let **`−6%`** do its job.
   - **Only 1 exception to click `Sell` manually:** if the card shows **`NO WORKING STOP`** (IBKR 404 held-exit bug) and price turns against you.
4. **Hard daily rules:**
   - **Max 1–2 attempts per ticker** (`PULL` caps at 2/ticker/day — do not re-enter after 2 stops).
   - **Max 4 filled trades/day** (bridge hard-caps at `6` orders/day).
   - **2 full stops (`−6%`) in a day = done for the day** — close the dashboard and stop clicking.
   - **No after-hours trades** (`14:00–02:00` Tashkent / `04:00–16:00` NY only).

### 26.5 Front-side HOD proximity & 2-pull cap (script v66, 2026-12-17)

On Day 1 live testing (`2026-12-16`), `LIDR`'s 1st cyan `PULL` at `17:55` Tashkent (`ema` 9.5% off HOD) hit TP `+12%` (`+$35.10`), and its 2nd at `18:10` (`7.4%` off HOD) ran `+17%` — but `19:46` (`#3`, `20.9%` below HOD `$1.45` after 45 min below EMA) and `20:31` (`#4`, `21.2%` below HOD) still drew cyan `PULL` labels on the chart and triggered a losing back-side entry (`#358`).

**Measured before building** across all **13 saved trading days** (`2026-11-30` → `2026-12-16`, `tools/tws-bridge/logs/candles/`, `$300`, `+12% / −6%`, `−0.6%` RT fee, conservative `SL0`):

| Gate on strong v65 `PULL` (`13 days`) | Alerts | Same-bar fills | Same-bar WR / Avg / `$300` (H1 / H2) | Next-bar fills | Next-bar WR / Avg / `$300` |
|---|---:|---:|---|---:|---|
| Baseline (all strong v65 `PULL`) | 295 (~23/d) | 230 | 37.0% · −0.03% · −$20 (`−0.21%` / `+0.32%`) | 220 | 33.2% · −0.67% · −$443 |
| Rejected: `pull_n >= 3` (3rd+ pullbacks) | 132 | 105 | 35.2% · −0.38% · −$120 (`−0.12%` / `−0.93%`) | 102 | 32.4% · −0.85% · −$259 |
| Rejected: `close > 12%` below HOD | 125 | 105 | 34.3% · −0.53% · −$168 (`−0.60%` / `−0.39%`) | 102 | 31.4% · −1.01% · −$310 |
| **v66: `EMA <= 12%` off HOD + `cap = 2`** | **82 (~6.3/d)** | **60** | **41.7% · +0.81% · +$145 (`+0.51%` / `+1.32%`)** | **56** | **37.5% · +0.10% · +$16** |

- On `2026-12-16` (`HCAI` + `LIDR`), v66 keeps both winning `#1` setups (`HCAI 16:06 +11.4%`, `LIDR 17:55 +11.4%`) and `LIDR #2` (`18:10`, ran `+17%`), while turning **4 out of 4** back-side losers (`HCAI 19:04`, `HCAI 20:48`, `LIDR 19:46 #358`, `LIDR 20:31` — all `19–23%` below HOD and `#3`/`#4`) gray/weak automatically.
- **Implementation:** Two new inputs placed strictly last (`plMaxOffHod = 12.0`, `plMaxPulls = 2`, both `0` = off); zero new plots; message format unchanged (no API/web deploy required); mirrored in `pinesim.py` and pinned in `verify-tv-setups.ts`.
- **Operator steps:** Paste `apps/web/src/tv/mvwap-bb-setup.pine` **v66** into TradingView Pine Editor → **Save (NO Reset settings** — only 2 new inputs at the end) → edit `"mVWAP-BB 1 min"` watchlist alert so it runs v66.

### 26.6 Intrabar strong / bar-close weak alert split (script v67, 2026-12-17)

On `2026-12-17` (`XPON`, `14:32` Tashkent / `04:32` NY), every non-candle gate passed (`ema 1.2787`, `usd5 1339.3K`, `slope +5.7%`, `sVWAP +3.0%`, `gain +28.2%`, `offHOD 11.2%`, `pulls 0`), yet the webhook at `14:32:59` arrived tagged `| weak` while the closed `14:32` candle painted **cyan `PULL`** on the chart. Because v65–v66 called `alert(plMsg(), alert.freq_once_per_bar)` even when `plWeak` was `true`, a momentary `> 5%` intrabar drop at `14:32:59` (`open ~$1.39 → $1.3200`) fired `| weak` and burned TradingView's single alert slot for that bar — so when the candle closed ~0.5¢ higher (`< 5%` drop) and flipped to cyan, TradingView could not fire a second alert.

- **Fix (v67):** Gate the single `alert(plMsg(), alert.freq_once_per_bar)` call with `if plFire and (not plWeak or barstate.isconfirmed)`:
  - **Strong (`not plWeak`):** fires immediately **intrabar** — preserving the full `+0.81%` same-bar limit-fill advantage over `+0.10%` next-bar fills (§26.5).
  - **Weak (`plWeak`):** waits until **bar close** (`barstate.isconfirmed`) and only triggers if `alert.freq_once_per_bar` did not already fire strong earlier in the bar. An early weak dip can no longer burn the bar if the candle recovers to cyan, and bars that flip to a new `high > plTop` before close stop emitting spurious weak alerts.
- **No schema/settings impact:** Zero new inputs, zero new plots, unchanged message format (`no Reset settings`, no API/web/bridge deploy needed). Paste v67 into TradingView Pine Editor → **Save** → edit `"mVWAP-BB 1 min"` alert to run v67.

## 27. 2T: 15m 2-consecutive EMA 7 touch → 3rd candle Projected EMA (script v68, 2026-12-21)

> **⚠ The results in 27.1 and 27.4–27.6 do not hold up (measured again 2026-12-22, §27.9).** They were tuned and scored on
> the same 16 days, on a sample chosen by alerts. On the whole Momentum list the live settings win 31%, +1.5% a trade,
> PF 1.25 over 42 days, and about break-even on the 26 days nobody tuned on. The rule and its settings below are current;
> the profit figures are not.

The operator, 2026-12-21, walking through 15-minute charts of `JUNS`, `OMSW`, `TKLF` and `WFF`: when a runner makes **2 consecutive 15m candles** that dip down to a rising 15m EMA 7 and close above it, the **3rd 15m candle** often pulls back briefly into the next-bar Projected 15m EMA 7 and launches.

### 27.1 Empirical study (16 days `11-30` → `12-21`, 2,916 stock-days, strictly zero-lookahead 1m fills, `−0.6%` RT fee)

| Variant (`15m EMA 7 > EMA 20`, rising, 1m sim, conservative SL-first ties) | Trades | WR | Avg net | PF | H1 / H2 avg |
|---|---:|---:|---:|---:|---|
| 1-touch only (`+20% / −8%`, `>=$1`) | 105 | 30.5% | −0.16% | 0.97 | negative |
| **2-touch (`+20% / −8%`, `>=$1`, `Proj EMA 7 + 1%`)** | **135** | **36.3%** | **+1.45%** | **1.34** | **+1.08% / +1.92%** |
| **2-touch Front-side (`slope >= 2%`, `offHOD <= 18%`, `+20% / −8%`)** | **63** | **39.7%** | **+2.24%** | **1.53** | **green / green** |
| **2-touch Front-side (`+25% / −8%`)** | **63** | **44.4%** | **+2.67%** | **1.73** | **44.4% WR both halves** |
| Early blind entry 2–3m before candle #2 close | — | — | negative | 0.84–0.89 | late breakdowns fail |

- **Entry price:** `Proj EMA 7 + 1%` beats raw `EMA 7[1] + 0%` by `> 2×` (`+$1,335` / `PF 1.47` vs `+$477` / `PF 1.19`).
- **Timing rule:** entering blindly 2–3 min before candle #2 closes loses (`PF 0.84–0.89`), whereas waiting for candle #2 to close `>= 15m EMA 7` gives `PF 1.37–1.59`. Therefore `2T` fires ~3 min early (`t2EarlyMin = 12` → `rem 3m`) strictly as a **heads-up** so you can open the 15m chart and place a resting Quick EMA limit (`15m / EMA 7 / +1% / Project +1 bar / Follow ↑ / GTD Auto 60m`) right at candle #2's close if it holds `>= 15m EMA 7`.
- **VWAP filter:** identical on front-side setups (`PF 1.59` on/off), filters losing fakes on looser ones (`PF 1.37` vs `1.11`) → optional Pine toggle `t2VwapOn` (default `true`).

### 27.2 Script implementation (v68, section 14)

- **Zero extra `request.security*` calls:** builds exact causal 15m buckets (`t2Bucket = int(time / (t2TfSec * 1000))`) and SMA-seeded fast/slow EMAs (`7` / `20`) directly from chart bars (works on both the `1m` watchlist alert and `15m` visual charts; resets consecutive touch state on `newDay`).
- **16 inputs (strictly last):** `t2On = true`, `t2TfMin = 15`, `t2FastLen = 7`, `t2SlowLen = 20`, `t2TouchPct = 2.5`, `t2EarlyMin = 12`, `t2MinPx = 0.0` (sub-$1 allowed like `OMSW` & `WFF`), `t2MinUsd = 1000.0` ($1M across the 2 touch candles / 30m), `t2SlopeMin = 2.0`, `t2MaxOffHod = 18.0`, `t2VwapOn = true` (optional), `t2GainMin = 15.0`, `t2MaxDay = 2`, `t2LateOn = false`, `t2GainOn = true`, `t2Show = true`.
- **Next-bar Projected EMA (`proj`):** matches `tools/tws-bridge` `computeProjectedEma()` (`max(emaAtClose, EMA_live + min(max(0, EMA_live - EMA[1]), 6%))`).
- **Strong intrabar / weak at bar close:** `if t2Fire and (not t2Weak or barstate.isconfirmed)` fires strong `#73d13d` `2T` heads-ups immediately at minute `12+` (`rem 3m`), while `| weak` waits until the final sub-bar closes (`rem 0m`) without burning the bucket's alert slot.
- **Hidden legacy setups (v68 cleanup):** `TAP` (section 10), `BRK/LINE` (section 11), and `JUMP` (section 12) are switched off & hidden as constants + `// v68 (off):` plots (like v57–v58), leaving **POP + BACK**, **PULL**, and **2T** (`53` inputs, `11` plots in Style tab) and defaulting `ppTf` to `""` (Chart).

Message:

```
2T JUNS 2.75 | sVWAP 2.65 (+3.8%) | mVWAP 2.10 (+31.0%) | yVWAP 2.40 (+14.6%) | ema 7 2.60 (+5.8%) | proj 2.74 | slope +4.2% | usd30 4820.0K | gain +185.0% | rem 3m | candle 15 | t2 1 | day high +240% | vwap 30s | tf 1
```

### 27.3 Server, dashboard, and operator steps

- **Server (`apps/api/src/services/tv-setups.ts`, `poller.ts`, `telegram.ts`):** Stage `t2`, right after `pull` in `TV_STAGE_ORDER` (auto-enabled on pre-v68 stored lists), **Momentum-only** (off-Momentum `2T`s are stored quiet, never pinged), capped at `TV_SETUP.t2_cap = 2`/day, Telegram slug `tv_t2`. Traded automatically by `tools/tws-bridge` via the dedicated `auto.t2` channel (§27.7).
- **Dashboard (`apps/web`):** Bright lime `#73d13d` `2T` pill (`15m #1`), 20-minute live window, lead line `Proj EMA 7 $2.74 · closes in 3m · $4.8M/30m · slope +4.2% · up +185%`, Momentum-only under `Show only Momentum tickers ★`, toast/sound/history filter wired. On live `2T` cards (when the local TWS bridge is connected with `ema_limit` + `ema_project`), generic `Buy` / `≥` buttons are replaced by two dedicated `15m` buttons: **`15m`** (outlined lime, read-only — selects the ticker, locks Quick Order to `15m / EMA 7 / Project +1 bar / static limit (Follow off) / Auto GTD (60m)` while preserving your `+% / TP% / SL%`, and auto-runs `Preview` for exact live TWS prices) and **`@ 15m`** (solid teal — syncs Quick Order to `15m` static limit and places the live TWS `15m Proj EMA 7` resting limit directly; hidden once an order is already active for that ticker). Quick Order's `TF` selector also highlights `15m` in bold lime (`#73d13d`) vs teal (`#5cdbd3`) for other timeframes.
- **Operator steps (once deployed):**
  1. Copy `mvwap-bb-setup.pine` **v71** (`📐 Setups → ⋯ → Copy Pine script`) → paste into TradingView Pine Editor → **Save** (**Reset settings ONCE** only if upgrading from pre-v68; **NO Reset settings** if already on v68–v70).
  2. Edit your existing **`"mVWAP-BB 1 min"`** watchlist alert so it runs the latest saved version (still only 1 alert slot).
  3. Recommended live `2T` input adjustments on TradingView: `t2MinUsd = 150` (`$150K` / 30m), `t2MaxOffHod = 18`, `t2VwapOn = true`, `t2FromHour = 7`, `t2SlopeMax = 5.0`, `t2C1SlopeMin = 1.0`.
  4. When a `2T` heads-up chimes on a `⭐` Momentum name: open its **15m chart**, wait the ~3 min for candle #2 to close `>= 15m EMA 7`, then click **`15m`** (Preview) / **`@ 15m`** to rest a **STATIC** limit (`Follow ↑ = OFF`, `+0.5%`, `TP +25%`, `SL −8%`, `60m` GTD) — or let `tools/tws-bridge` `auto.t2` shadow/run it (§27.7).

### 27.4 Clean-trend candle #1 filter (script v69, 2026-12-21)

When testing v68 live on `MYND` (`15m`, `2026-12-21`), two gray `2t` marks painted on non-trend candle #1 bars: `17:00` (where candle #1 was the `16:45` initial POP breakout candle starting underneath EMA 7) and `19:15` (where `18:45` had closed below EMA 7 and candle #1 `19:00` opened below EMA 7 and reclaimed from underneath).

**Measured across all 16 saved days** (`2,916` stock-days, v68 front-side filters: `usd30 >= $1M`, `slope >= 2%`, `offHOD <= 18%`, VWAP on, all prices, `Proj EMA 7 + 1%`, 60m GTD, `−0.6%` RT fee):

| Candle #1 rule (`16 days`, front-side v68) | Trades | WR (`+20/-8`) | Avg (`+20/-8`) | PF (`+20/-8`) | H1 / H2 (`+20/-8`) | PF / Avg (`+25/-8`) |
|---|---:|---:|---:|---:|---|---|
| v68 baseline (any candle #1 touching & closing `>= EMA 7`) | 76 | 46.1% | +3.16% | 1.76 | +3.74% / +2.27% | 1.92 / +3.94% |
| Excluded: breakout/POP starts & reclaims from below EMA 7 | — | ~27% | −1.3% | ~0.78 | negative in H1 & H2 | — |
| **v69: `c0 >= EMA 7` (same day) + `EMA 7 > EMA 20` on `c1` + `c1.open >= EMA 7`** | **53** | **49.1%** | **+3.72%** | **1.94** | **+4.25% / +2.97%** | **2.11 / +4.56%** |

- **Implementation (v69):** Adds `var bool t2PrevAbove = false` (reset on `newDay`) and requires `bool t2CleanC1 = t2PrevAbove and not na(t2EmaF1) and not na(t2EmaS1) and t2EmaF1 > t2EmaS1 and t2O >= t2EmaF1` before candle #1 sets `t2PrevTouch := true`. Preserves genuine trend setups (`OMSW 17:45`, `WFF 20:00`, `JUNS`) while removing both false `MYND` marks (`17:00` and `19:15`) completely.
- **No schema/settings impact:** Zero new inputs, zero new plots, unchanged message format (`53` inputs, `11` Style plots). If already on v68, paste v69 → **Save (NO Reset settings)** → edit `"mVWAP-BB 1 min"` alert to v69.

### 27.5 16-day optimization, `15m EMA 7` vs `EMA 20`, and optional quality inputs (script v70, 2026-12-21)

Full zero-lookahead ablation & `15m EMA` comparison across `2,619` stock-days (`2026-11-30 → 2026-12-21`, `−0.6%` RT fee, `$500`/trade):

- **`15m EMA 7` vs `15m EMA 20`:** `15m EMA 7` 2-touch (`n = 70, WR 48.6%, PF 1.96, +$1,305`, `H1 +3.71% / H2 +3.76%` at `+20/-8`; `PF 2.11, +$1,561` at `+25/-8`) decisively beat `15m EMA 20` even with fair slower slope (`>= 0.5%`) and wider `offHOD <= 25%` (`EMA 20` 2-touch: `n = 18, PF 1.48`, `H2 −4.17%`; `EMA 20` 1-touch: `n = 31, PF 0.91, −$72`). `EMA 9` and `EMA 12` also went negative in `H2`.
- **Static limit (`Follow ↑ = OFF`) beats `Follow ↑ = ON` at every offset (`+0.0%..+2.0%`):** at `Proj +0.5%` (`+25/-8`, `07:00–16:00 NY`), **Follow OFF** delivered `n = 61, WR 52.5%, Avg +6.04%, PF 2.69, +$1,842` (`H1 +7.07% / H2 +4.65%`) vs Follow ON `n = 70, WR 44.3%, Avg +4.22%, PF 1.98, +$1,478` (the ~9 chased candle #4–#5 fills averaged `−6.4%`). `2T` card `15m` / `@ 15m` buttons now lock **`followEma: false`**.
- **Liquidity floor (`t2MinUsd`), stop-loss sweep, and `1m EMA 7/20` entry trigger test (16 days, `v70` `07:00–16:00 NY`, `Proj EMA 7 + 0.5%`, `60m` GTD, static `Follow OFF`, `−0.6%` RT fee, `$500`/trade):**
  - **30m dollar liquidity:** `$50K–$150K` ultra-thin names were flat/losing (`PF 1.18`, `H2 −0.35%`); **`>= $150K`** was the clear sweet spot (`n = 119–120, WR 52.9–53.3%, Avg +5.43%, PF 2.66, +$3,261, H1 +5.52% / H2 +5.32%, 12/16` green days). Raising all the way to `$1M` cut volume in half (`n = 61, PF 2.69, +$1,842`). Operator set `t2MinUsd = 150` live on TradingView and `auto.t2.minUsd30K = 150` in the bridge.
  - **Stop-loss width (`>= $150K`, `+25%` TP):**
    - **`−8%` SL (chosen default):** `n = 120, WR 53.3%, Avg +5.43%, PF 2.66, +$3,261` (`H1 +5.52% / H2 +5.32%`, `12/16` green days)
    - **`−6%` SL (tight-stop alt):** `n = 120, WR 47.5%, Avg +4.82%, PF 2.56, +$2,890` (`H1 +4.53% / H2 +5.18%`, `12/16` green days)
    - `−5%` SL: `WR 40.8%, PF 2.18, +$2,211` (too tight for 15m pullback noise)
    - `−4%` SL: `WR 36.7%, PF 2.24, +$2,093`
  - **Tested & rejected — `1m EMA 7/20` entry trigger at candle #3 open:** switching to the 1m chart at candle #3 open and entering immediately if `1m EMA 7 > EMA 20` and rising (`Case 1`) or waiting for `1m EMA 7` to cross back above `1m EMA 20` (`Case 2`) lost money on `Case 1` at `−4%`/`−5%` stops and trailed static `15m Proj EMA 7 + 0.5%` across every stop width (`−4%..−8%`) because buying green `1m` momentum at candle #3's open chases above the 15m wick low, while a resting limit at `15m Proj EMA 7 + 0.5%` buys the dip itself.
  - **Price buckets:** sub-`$1` runners (`OMSW`/`WFF`) delivered `PF 3.10` and `$1–$3` delivered `PF 2.91` — confirming `t2MinPx = 0` (`auto.t2.minPrice = 0`).

### 27.6 Candle #1 rising-EMA requirement (`t2C1SlopeMin`, script v71, 2026-12-22)

Live trading on `2026-12-21/22` surfaced two identical false `2T`s (`KITT 23:15` and `MODD 01:30`): after 2+ hours of flat sideways drift (`15m EMA 7` flat on candle #1, `slp1 < 0.5%`), a single vertical `POP` spike on candle #2 dragged `EMA 7` up `>2%` in one bar, painted green `2T`, and immediately dumped on candle #3.

| Candle #1 `15m EMA 7` slope (`16 days`, `v70`, `t2MinUsd = 0`, `+25% / −8%`, `Proj +0.5%`) | Fills | WR | Avg net | PF | `$500` P&L | H1 / H2 avg | Green days |
|---|---:|---:|---:|---:|---:|---|---:|
| Flat `slp1 < 0.5%` (`KITT` / `MODD` style) | 34 | 44.1% | +0.48% | 1.13 | +$82 | +1.65% / **−1.00%** | 6/14 |
| Slow `slp1 0.5% – 1.5%` | 89 | 44.9% | +3.49% | 2.00 | +$1,554 | +2.59% / +4.50% | 12/15 |
| **Already rising `slp1 >= 1.0%` (v71 default)** | **134** | **56.7%** | **+5.89%** | **3.07** | **+$3,944** | **+7.71% / +4.17%** | **15/16** |
| Strong trend `slp1 >= 1.5%` | 90 | 61.1% | +7.20% | 3.78 | +$3,239 | +8.82% / +5.78% | 12/15 |

- **Implementation (v71):** Tracks `var float t2PrevSlope = na` (`(t2EmaF1 / t2EmaFPrev - 1) * 100` on candle #1 close, reset on `newDay`) and adds optional input **`t2C1SlopeMin = 1.0`** strictly last (`56` active inputs, `11` plots unchanged; `0` = disabled). Failing marks gray `2t` (`| weak`, quiet, does not burn `t2MaxDay`). **No Reset settings** (if already on v68–v70) — edit `"mVWAP-BB 1 min"` alert to v71.

### 27.7 `15m 2T` Automation in `tools/tws-bridge` (`WatchOnly`, 2026-12-22)

Wired `2T` as an independent automation channel (`auto.t2`) in `tools/tws-bridge` alongside Option A `PULL` (`auto.pullEnabled`), running in **`WatchOnly`** (`mode: "watch"`, `paperOnly: true`, `auto.paperOnly: true`):

- **End-to-end automated flow (`src/auto.ts`, `src/bridge.ts`, `src/order.ts`):**
  1. **Arrival pre-checks (`onT2Arrive`):** Ignores weak `2T` (`weak === true`, counted in `today.weak_t2s`) and off-Momentum `2T` (`on_screen === false` / `why === "offlist"`, counted in `today.offlist_t2s`). Fails fast on `wrong_candle`, `no_price`, `outside_hours` (`07:00–16:00 NY`), `stale_alert` (`> 240 s`), `low_price`, `low_liquidity` (`< $150K / 30m`), `flat_ema` (`< 2.0%`), `parabolic_ema` (`>= 5.0%`), `stop_limit`, `duplicate_alert`, or `window_closing` (candle #2 closes at/after `16:00 NY`).
  2. **Wait for candle #2 close (`waitForClose: true`):** Early `rem 3m` heads-ups are queued in `t2.pending` (`auto_t2_waiting` log line, visible live in the dashboard's TWS panel as `Waiting c2 close: TICKER (HH:MM:SS Proj $X.XX)`) until `:00 / :15 / :30 / :45 + 3 s` (`closeSettleMs: 3000`). Duplicate heads-ups for the same ticker + 15m bucket skip as `duplicate_candle`.
  3. **Live TWS `15m` confirmation (`autoT2Reading` → `computeT2Reading`):** At candle #2's close, fetches TWS `15m` ETH traded candles (Mon–Fri `04:00–20:00` NY, `v > 0 || n > 0`; retries once after `2 s` if candle #2 hasn't settled yet). Rejects if:
     - candle #2 closed below `15m EMA 7` (`c2Close < emaFast * 0.999` → **`c2_broke_ema`**);
     - `15m EMA 7 <= 15m EMA 20` (**`c2_trend_lost`**);
     - closed candle #2 EMA slope `< 2.0%` (**`flat_ema`**) or `>= 5.0%` (**`parabolic_ema`**);
     - candle #1 EMA slope `< 1.0%` (**`flat_c1_ema`**, v71 gate);
     - TWS returned no `15m` bars in `On` mode (**`no_c2_candles`**, fail-closed; in `WatchOnly`, falls back to alert `proj_ema` tagged `[unconfirmed: no TWS 15m bars]`).
  4. **Fresh candle-#3 Projected `15m EMA 7` + microstructure guards:** Computes fresh next-bar Projected `15m EMA 7` (`computeProjectedEma`), plans a **STATIC** `BUY LMT` (`Follow = OFF`) at **`Proj EMA 7 + 0.5%`** with **`60m` GTD** (`3600 s`, capped at `16:00 NY`), **`+25%` TP / `−8%` SL** (`stopLimitOffsetPct: 3%`, `outsideRth: true`), sized to **`$500`** (`limits.maxShares: 50000` handles sub-$1 stocks cleanly). Checks live TWS bid-ask spread (`<= 2.0%` → `wide_spread`), anti-knife ask (`<= 3.0%` below limit → `below_level`), and live 1s RVD red-crash-bar (`red <= −40%` → `red_delta_crash`).
  5. **Independent channel limits + shared safety rails:** Own daily budget (**`$500` × `6` = `$3,000`** → cancels remaining waiting `2T` buys when 6 fill without touching `PULL`), `maxWaiting: 3`, `maxPerTicker: 2`, `maxOrdersPerDay: 18`, independent **`3`-stop kill-switch** (`maxStopsPerDay: 3` cancels waiting `2T` buys + clears pending candle-#2 timers without touching `PULL`), shared `ticker_open` across clicks / `PULL` / `2T`, shared `auto.paperOnly: true` lock, `ExitWatch` TP + Stop rescue in `On` mode, and passive `1m` + `5s` candle saving (`logs/candles/` + `logs/candles-5s/`) for every `2T` decision.

### 27.8 Complete `2T` Input Reference & Live Cheat Sheet

**All 20 Pine inputs in `mvwap-bb-setup.pine` (v72, section 14 — strictly last, `57` total inputs, `11` plots):**

| Input | Pine Default | Operator Live TV | Bridge `auto.t2` | Purpose |
|---|---:|---:|---:|---|
| `t2On` | `true` | `true` | `enabled: true` | Master switch for `2T` |
| `t2TfMin` | `15` | `15` | `candleMinutes: 15` | Higher-TF candle length (minutes) |
| `t2FastLen` | `7` | `7` | `emaLen: 7` | Fast EMA (`15m EMA 7`) |
| `t2SlowLen` | `20` | `20` | `slowEmaLen: 20` | Slow EMA (`EMA 7 > EMA 20`) |
| `t2TouchPct` | `2.5` | `2.5` | — (in Pine) | Candle low within `2.5%` above `EMA 7` |
| `t2EarlyMin` | `12` | `12` | `waitForClose: true` | Heads-up at minute 12 (`rem 3m` before close) |
| `t2MinPx` | `0.0` | `0.0` | `minPrice: 0` | Price floor (`0` allows sub-$1 like `OMSW`/`WFF`) |
| `t2MinUsd` | `1000.0` | **`150`** | **`minUsd30K: 150`** | 2-candle (30m) dollar volume floor (`$K`) |
| `t2SlopeMin` | `2.0` | `2.0` | `minSlopePct: 2.0` | Min candle #2 `EMA 7` rise per 15m bar (`%`) |
| `t2MaxOffHod` | `18.0` | `18.0` | — (in Pine) | Max `EMA 7` distance below session HOD (`%`) |
| `t2VwapOn` | `true` | `true` | — (in Pine) | Optional price `>= session VWAP` (2% slack) |
| `t2GainMin` | `15.0` | `15.0` | — (in Pine) | Min day gain vs prior close (`%`) |
| `t2MaxDay` | `2` | `2` | `maxPerTicker: 2` | Max strong `2T` alerts / trades per ticker/day |
| `t2LateOn` | `false` | `false` | window ends `16:00` | Exclude AH `16:00–20:00 NY` |
| `t2GainOn` | `true` | `true` | — (in Pine) | Require top gainer filter |
| `t2Show` | `true` | `true` | — | Draw `2T` / `2t` chart labels |
| `t2FromHour` *(v70)* | `7` | `7` | window starts `07:00` | Earliest NY hour (`07:00 NY` / `17:00` Tashkent) |
| `t2SlopeMax` *(v70)* | `5.0` | `5.0` | `maxSlopePct: 5.0` | Max candle #2 slope (cuts parabolic `>= 5%`) |
| `t2C1SlopeMin` *(v71)* | `1.0` | `1.0` | `minC1SlopePct: 1.0` | Min candle #1 `EMA 7` rise (cuts `KITT`/`MODD` chop) |
| `t2HandOn` *(v72)* | `true` | `true` | never traded | Amber `2T` for the operator's eyes: weak only for a steep EMA, the distance below the high or the VWAP (§27.10) |

**Live manual `2T` cheat sheet (1-line loop):**
*Bright lime `2T` chimes on a `⭐` Momentum stock (`17:00–02:00` Tashkent / `07:00–16:00` NY) → open its **15m chart** and wait ~3 min until `:00 / :15 / :30 / :45` → confirm candle #2 closed **`>= 15m EMA 7`** (and no giant red RVD crash bar) → click **`15m`** (Preview) then **`@ 15m`** to rest a **STATIC** limit (`Follow ↑ = OFF`, `15m Proj EMA 7 + 0.5%`, `60m` GTD, `+25% / −8%`) → let it fill on candle #3–#6 dip or miss; manage winners with partial sells (`50%`/`25%`) + `SL→BE`/`SL→EMA` or leave untouched for `+25% / −8%`.*

### 27.9 Measured on the whole Momentum list (2026-12-22): what to expect, and what could improve it

The operator: "Check how 2T setup implemented, and check if we can improve its profitability (with our current automation
settings) or not?" Study: `apps/api/scripts/research/ema-vwap/t2_full_list_study.py`; the full tables are in that folder's
README, last section.

The live settings (v71, `auto.t2` as in §27.8, the account's own caps, held to +25% / −8%) on every Momentum-list stock:

| Days | Trades | Win | Avg | PF | $500 a trade |
|---|---:|---:|---:|---:|---:|
| 10-22 → 11-27, never tuned on | 105 | 28% | +0.4% | 1.06 | +$203 |
| 11-30 → 12-21, the tuning days | 65 | 37% | +3.3% | 1.63 | +$1,087 |
| **All 42** | **170** | **31%** | **+1.5%** | **1.25** | **+$1,290** |

The 90% interval of the average is −0.3% to +3.4%. The earlier figures were higher because the filters were chosen and
scored on the same 16 days, because a candle file exists only for a stock that had an alert (714 of 1,260 stock-days), and
because 72 of 164 trades were closed at the price their file ended on, which the automation never does.

- **Worth following: a wider target.** +60% in the place of +25% made +2.7% a trade (+$2,253), or +3.9% (+$3,068) on our
  own list prices, and every target from +30% to +60% is ahead of +25%. Not proven: it wins one trade in five, holds about
  two days, lost more in the bad stretch, and most of its intervals include zero. Watch only can grade it without any
  change: the target hardly touches which trades are taken.
- **Perhaps: no buys from 14:00 New York** (midnight Tashkent): +2.0% a trade, but on 17 removed trades, and other late
  trend entries did well.
- **The script's filters are fine as they are.** Without any one of them the account ends level or worse. New filters do
  not carry over from one period to the other (correlation −0.12 over 38 of them): do not tune on these days again.
- The two touches add about 1 to 2 points a trade over the same trend entry without them, in both periods.
- Not measured: the helper's 2% spread limit, which may refuse many of these trades, and the red-delta check.
- The automation has no day-end exit: 44 of the 170 trades were held past the day, one for 32 days.

Two changes in `tools/tws-bridge` the same day: a heads-up of the last minute (`rem 1m`) that reaches the helper after the
quarter-hour is judged on its own candle #2 (it waited for the next candle, 15 minutes late), and a gray 2T of a stock on
the Momentum list has its 1-minute candles saved as it comes, so the filters can be graded on what they refuse.

### 27.10 2T by hand: the amber one (script v72, stage `t2h`, 2026-12-22)

The operator sent three 15m charts of 12-18 whose clean runs carried a gray `2t`: `OMSW` 17:45, `JUNS` 19:45 and 20:00, `WFF`
19:00 (Tashkent). "I think such clean moves should be caught, at least by manual trading, but automation should work as-is,
with those rules, no?"

What kept them from being green, read on TWS's candles:

| Candle | EMA 7 rise (2–5%) | EMA 7 below the high (≤ 18%) | Price against the VWAP (≥ −2%) | v72 |
|---|---:|---:|---:|---|
| `OMSW` 17:45 | **+9.4%** | **26%** | +10% | amber |
| `WFF` 19:00 | **+6.3%** | **26%** | +10% | amber |
| `JUNS` 20:00 | +3.3% | **35%** | **about −2.5%** (the operator's chart) | amber |
| `JUNS` 19:45 | **+1.9%** | **37%** | **about −9%** | gray (the EMA rose under 2%) |

The 18% rule measures the EMA, not the price: on a fast run the EMA lags far under a high the price itself is near.

**The rule.** A 2T that is weak **only** for the shape of the run — `t2SlopeMax`, `t2MaxOffHod`, `t2VwapOn` — with everything
else in order (hour, candle #1's rise, price, dollars, `t2SlopeMin`, gain). The day's two green ones being used up does not
hold it back: that cap is the automation's. The green test (`t2IsWeak`) is as it was. It is
drawn as an amber `2T`, takes no green number, and is sent at candle #2's close:

```
2T OMSW 0.8112 | sVWAP 0.7349 (+10.4%) | ema 7 0.6446 (+25.8%) | proj 0.6863 | slope +9.4% | usd30 28531.0K | gain +58.4% | rem 0m | candle 15 | t2 0 | weak | hand 1 | why steep+high | day high +70% | vwap 30s | tf 1
```

- **`| weak` stays in front of `| hand N`:** a server that does not know `hand` reads a gray 2T and keeps it quiet, so the
  script and the server can be updated in either order.
- **Server:** `parseTvMessage` makes it a stage of its own, `t2h` (`hand_n`, `hand_why`, and `half_px`, `halfwayPrice()`: the
  middle of the price and the projected EMA). Announced on Momentum names only, behind its own ⚙ switch (on by default), up
  to `TV_SETUP.t2h_cap` = 3 a day per ticker; phone slug `tv_t2h`.
- **Dashboard:** an amber `2T ✋` row with why it is not green and the halfway price; live for 15 minutes; one button, `½ $…`,
  which rests the click's bracket at the halfway price (+ `entryLimitOffsetPct`, 10 minutes) for the alert's first 10 minutes.
- **The automation never reads it.** The helper acts on the stages `pull` and `t2` alone; a `t2h` ends in its log
  (`auto_alert`, stage `t2h`) and has its 1-minute candles kept, so the operator's picks can be compared with the rest.

**What to expect** (`t2_full_list_study.py --part byhand`, the whole list, 42 days, every signal, no caps):

| | A day | +20% first, within 3 h | −8% first |
|---|---:|---:|---:|
| green 2T | 8.6 | 17% | 52% |
| by hand | 9.6 | 26% | 68% |

| By hand, bought with | +25 / −8 | +60 / −8 | +15 / −10 (the click's bracket on 12-22) |
|---|---:|---:|---:|
| the plan's EMA limit | +0.1% / −0.1% | +0.1% / +0.1% | +0.2% / +0.7% |
| at once | −0.7% / −0.5% | +0.4% / +1.4% | −1.1% / −0.3% |
| **a limit halfway to the EMA** | **+1.0% / +1.6%** | **+1.5% / +3.0%** | **0.0% / −0.2%** |

(Yahoo's candles / our list prices.) They run more often and fail more often: about one in four is the kind on the three
charts, so it is an alert to look, not an entry. The halfway limit is the best of the entries, and it is no edge: on the 26
unseen days it made −1.2% / +0.8% with +25 / −8. It works as well placed two to five minutes after the close. With the
click's own +15 / −10 it is about even. The first one after the pop is not better than the later ones.

On the three charts the EMA limit never filled, buying at once was stopped on `OMSW` and `WFF` (both fell 9–11% first), and
the halfway limit caught both of them and `JUNS` 19:45.

**Operator steps:** `📐 Setups → ⋯ → Copy Pine script` → paste into the Pine Editor → **Save** (no Reset settings) → edit the
`"mVWAP-BB 1 min"` alert so it runs the new version. ⚙ → 📐 Stages that alert → **2T ✋ by hand** switches it off.
