export interface User {
  id: string;
  username: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiResponse<T> {
  data: T;
}

export interface ApiError {
  error: string;
  details?: unknown;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

// ─── screener ──────────────────────────────────────────────────────────────
export type RowStatus = 'NEW' | 'ACC' | 'UP' | 'NEWS' | null;
export type NewsSource = 'finviz' | 'yahoo' | 'benzinga' | 'sec' | 'halt';
export type CatalystDirection = 'bullish' | 'bearish' | 'mixed' | 'neutral';
export type CatalystUrgency = 'ignore' | 'watch' | 'strong' | 'major';
export type Classifier = 'rules' | 'openai_nano' | 'openai_mini' | 'openai';

export interface CatalystInfo {
  score: number;
  // Crowd/pump potential (0..100), orthogonal to `score` (catalyst quality).
  // Optional — old payloads / deterministic paths may omit it.
  hype?: number | null;
  urgency: CatalystUrgency;
  direction: CatalystDirection;
  type: string;
  reason: string;
  risk_flags: string[];
  classifier: Classifier;
}

// Effective-shelf / dilution status from a 12-month SEC submissions lookback.
//   'shelf'     — a registration statement on file, not yet known-effective
//   'effective' — the loaded gun: an effective shelf, no recent takedown
//   'active'    — a 424B* prospectus within 90d: shares are being sold now
export type ShelfLevel = 'shelf' | 'effective' | 'active';

export interface ShelfInfo {
  level: ShelfLevel;
  latest_form: string;
  latest_filed_at: string;
  days_since: number;
  forms: string[];
}

export interface ScreenerFilterSnapshot {
  filter: string;
  float_max_m: number;
  top_n: number;
  accel_threshold: number;
  interval_sec: number;
}

export interface EnrichedRow {
  ticker: string;
  change_pct: number | null;
  float_m: number | null;
  float_is_proxy: boolean;
  price: number | null;
  volume: number | null;
  avg_volume: number | null;
  rel_volume: number | null;
  vol_5min: number | null;
  rel_vol_5min: number | null;
  // 1-min relative volume — the fast "is the burst live right now" companion
  // to rel_vol_5min (same % construction on a 60s window). Cold-start
  // extrapolated from ~20s of samples; null on a ticker's first cycle and
  // after an on-screen gap.
  rel_vol_1min: number | null;
  // Change% now minus change% ~1 min ago — gives the direction-blind 1-min
  // RVol its sign in the UI (hot burst + this ≤ −2 = sell-side pressure).
  chg_delta_1min: number | null;
  mcap_m: number | null;
  country: string | null;
  company: string | null;
  sector: string | null;
  industry: string | null;
  short_float_pct: number | null;
  short_ratio: number | null;
  insider_own_pct: number | null;
  insider_trans_pct: number | null;
  inst_own_pct: number | null;
  inst_trans_pct: number | null;
  shares_out_m: number | null;
  status: RowStatus;
  prev_change_pct: number | null;
  accel_delta: number | null;
  // ISO timestamp the ticker first appeared in any screen today (ET-day scoped).
  first_seen_at: string;
  // Composite "activity now" score (0..100) — drives the optional Heat sort.
  heat: number;
  // Momentum letter grade A+ … D, re-graded every cycle (server:
  // momentum-grade.ts). Optional for rolling-deploy compatibility.
  grade?: 'A+' | 'A' | 'A-' | 'B+' | 'B' | 'B-' | 'C' | 'D' | null;
  grade_score?: number | null;
  // Fade cap: an A-tier name ≥8% below its 10-minute high shows B+ until it
  // recovers; grade_faded marks it, off_high_pct says how far off it is.
  grade_faded?: boolean;
  off_high_pct?: number | null;
  // True the cycle price reclaims VWAP (below → at/above) — drives a ↑VWAP badge.
  vwap_reclaim: boolean;
  // Anchored VWAP since first detection today (restart-safe — rebuilt from
  // persisted cycles on boot). Persists across PM → regular → AH so a
  // pre-market spike's volume keeps weighting the indicator. ≈ a chart's
  // session VWAP only when the name has been screening since the session
  // start; a name first sighted mid-move gets an anchored-at-detection VWAP.
  // Null on cycle 1 (no delta yet) and whenever price/volume is missing.
  // Resets at midnight ET.
  vwap: number | null;
  above_vwap: boolean | null;
  is_fresh_news: boolean;
  has_today_news: boolean;
  news_title: string | null;
  news_source: NewsSource | null;
  news_url: string | null;
  finviz_url: string;
  catalyst: CatalystInfo | null;
  shelf: ShelfInfo | null;
}

export interface RunnerScoreBreakdown {
  float: number;
  volume: number;
  catalyst: number;
  maturity: number;
  premarket: number;
  shelf: number;
}

// An enriched row from the Ignition screener — Momentum row fields + runner-score.
export interface IgnitionRow extends EnrichedRow {
  runner_score: number;
  score_breakdown: RunnerScoreBreakdown;
  // True for the first ~2 minutes a ticker is in the Ignition set — drives the
  // sidebar's pinned "New" section.
  is_new: boolean;
}

// v2 ("early volatile breakout", 2026-06-13): volatility = ATR% of price,
// room = distance below the 52w high, trigger = fresh range-high cross +
// base + close strength, extension = stretched-above-20-SMA penalty (≤ 0).
export interface SwingScoreBreakdown {
  volatility: number;
  room: number;
  trigger: number;
  volume: number;
  trend: number;
  catalyst: number;
  extension: number;    // ≤ 0 — penalty
  shelf: number;        // ≤ 0 — penalty
}

export interface SwingSetupFlags {
  in_base: boolean;         // prior-15-close range ≤ 15%
  broke_out: boolean;       // DAY-1 fresh cross of the prior 15-bar high — the alert trigger
  broke_out_5d: boolean;    // day-2 of that cross
  close_in_top_q: boolean;
}

export interface SwingDailyContext {
  sma_20: number | null;
  sma_50: number | null;
  sma_200: number | null;
  high_52w: number | null;
  atr_14: number | null;
  avg_volume_20: number | null;
  dist_52w_high_pct: number | null;  // (price - high_52w) / high_52w * 100
}

// A Momentum-style enriched row plus its Swing-screener score and the daily-
// bar context snapshot the score was computed from. See docs/swing-screener-spec.md.
export interface SwingRow extends EnrichedRow {
  swing_score: number;
  score_breakdown: SwingScoreBreakdown;
  setup_flags: SwingSetupFlags;
  daily_context: SwingDailyContext;
}

// One row of the History-by-day endpoint — per-(ticker, session) aggregation
// of one ET trading day's worth of either the Ignition or Momentum screen.
// `peak_score` is populated for Ignition rows; `status` is populated for
// Momentum rows. Catalyst fields are the day's most-impactful classification
// for the ticker (left-joined, null when none).
export interface HistoryByDayRow {
  ticker: string;
  session: TradingSession;
  ticks: number;
  first_at: string;
  last_at: string;
  peak_score: number | null;
  status: RowStatus;
  min_chg: number | null;
  max_chg: number | null;
  min_price: number | null;
  max_price: number | null;
  catalyst_score: number | null;
  catalyst_direction: string | null;
  catalyst_urgency: string | null;
  catalyst_type: string | null;
  news_title: string | null;
  news_source: string | null;
}

export type HistoryByDayScreen = 'ignition' | 'momentum';

// ─── outcomes / backtest view ────────────────────────────────────────────────
export type OutcomesGroupBy =
  | 'catalyst_direction'
  | 'catalyst_urgency'
  | 'shelf_level'
  | 'score_bucket'
  | 'extension_bucket'
  | 'screen';
export type OutcomesHorizon = 1 | 3 | 5;
export type OutcomesScreen = 'all' | 'momentum' | 'ignition' | 'swing';

export interface OutcomeSummaryBucket {
  bucket: string;
  n: number;
  avg_chg: number | null;       // avg chg over the selected horizon (%)
  avg_peak: number | null;      // avg peak_5d (best case, %)
  avg_drawdown: number | null;  // avg drawdown_5d (worst case, %)
  win_rate: number | null;      // % of rows with chg > 0
}

// Auto-detected pump-and-dump offender (from screener_outcomes). A ticker that
// spiked then closed deeply red in-window at least once. Global, not per-user.
export interface BurnedTicker {
  ticker: string;
  events: number;          // # of pump-and-dump events on record
  last_event: string;      // YYYY-MM-DD of the most recent event
  max_peak: number | null;
  worst_chg: number | null;
  avg_drawdown: number | null;
}

export interface OutcomeSummaryResponse {
  group_by: OutcomesGroupBy;
  horizon: OutcomesHorizon;
  screen: OutcomesScreen;
  coverage: { total: number; ready: number };
  buckets: OutcomeSummaryBucket[];
}

// Continuation candidate — a ticker in the middle of a *multi-day* move.
// Seeded from either screen (Momentum ∪ Ignition) on any day in the window,
// then forward-tracked via daily_bars so a quiet day-2 grind that re-triggers
// no screen still counts. days_in_run = distinct active days (screen OR a real
// daily-bar move) from the trigger onward; multi-day confirmed (≥ 2) and gated
// on liveness. See services/continuation.ts.
export interface ContinuationRow {
  ticker: string;
  days_in_run: number;          // distinct active days (screen OR bar) from trigger
  screen_days: number;          // of those, how many actually hit a screen
  first_seen: string;           // YYYY-MM-DD — trigger (first screen day)
  last_seen: string;            // YYYY-MM-DD — last screen day
  from_base_pct: number | null; // cumulative move from base close to latest close
  off_peak_pct: number | null;  // latest close vs run peak close (≤ 0); liveness
  last_close: number | null;
  last_day_change_pct: number | null;
  today_peak: number | null;    // peak Ignition score today; null if absent / Momentum-only
  peak_window_score: number | null; // peak Ignition score in window; null for Momentum-only
  min_price: number;
  max_price: number;
  // Most recent news landing within the last ~3 days, joined with its
  // catalyst classification. catalyst_* fields stay null when the article
  // hasn't been classified yet — the CatalystBadge then renders ✨.
  news_title: string | null;
  news_url: string | null;
  news_source: string | null;
  news_published_at: string | null;
  catalyst_score: number | null;
  catalyst_direction: string | null;
  catalyst_urgency: string | null;
  catalyst_type: string | null;
  catalyst_reason: string | null;
}

export interface NewsHeadline {
  ticker: string;
  source: NewsSource;
  title: string;
  url: string;
  published_at: string | null;
}

// ET trading session a cycle was polled in. During 'afterhours' the row
// change_pct/price/volume reflect after-hours figures, not the regular close.
export type TradingSession = 'premarket' | 'regular' | 'afterhours' | 'closed';

// A live tick-feed catch — flagged before (or as) the move develops. The
// ladder: 'accum' = 🤫 quiet accumulation (volume arriving, price still <10%,
// teal), 'watch' = 👀 price-led early flag (amber, confirmation pending),
// 'confirmed' = volume-confirmed (blue), 'faded' = expired/gave back (grey,
// lingers briefly). Shown in the 🛰️ section of the Ignition sidebar. See
// poller.ts onTickEvent / scanAccumulation.
export type TickCatchStatus = 'accum' | 'watch' | 'confirmed' | 'faded';

export interface TickCatch {
  ticker: string;
  price: number;
  change_pct: number;
  rel_vol: number;
  mom_pct: number;
  status: TickCatchStatus;
  caught_at: string;
  confirmed_at: string | null;
  watch_change_pct: number | null;
}

// Opportunity alert (server: opportunity-alerts.ts) — the same set the phone
// receives. One per ticker per cycle; `kinds` says what fired. 📐 tv_setup
// (2026-10-03) is the operator's VWAP setup reported by a TradingView
// watchlist alert through POST /api/tv/webhook — it arrives between cycles.
export type OpportunityKind = 'grade_aplus' | 'fast_move' | 'news' | 'tv_setup';
// The two 📐 setups the script carries since v27 (2026-10-28; RECLAIM and the BB
// breakout were removed). PULLBACK / BROKEN / HELD belong to the PULLBACK setup
// (script v10, 2026-10-05): price back near the session, month or year VWAP after
// a run, then its outcome. CROSS is the VWAP + BB cross (script v21, 2026-10-20): a
// candle of the chosen timeframe crossed over a VWAP line and another timeframe's
// BB upper band. RETEST (script v28, the operator's entry): after the VB candle
// closes, price comes back to the line it crossed and a 30s candle closes green
// above it. It replaced v25–v27's LEVEL / BREAK (the VB candle's high as a trigger).
// EMA (script v35): the EMA of a timeframe's closes (3m, length 9) crossed above a VWAP line,
// judged at that timeframe's candle close. BOUNCE (script v37): after an EMA cross, a pullback to
// the EMA or the VWAP and a green close above the EMA — the pullback entry. It rides the EMA's ⚙ switch.
// BAND (script v40): the EMA cross's rule with the BB upper band as the line over the VWAP. A stage
// of its own since 2026-11-16, with a ⚙ switch (the server reads a row stored as `ema` on
// 11-15 / 11-16 as `band` by its fields).
// TURN (script v47): a setup of its own, from the 1m alert. On the candles of a basis line (the
// average of the last 15 closes of 1m candles), after the basis fell and turned up: a close above
// it, a low back at it, then a green close above it — the bounce. Its own ⚙ switch.
// POP and BACK (script v48): a setup of two steps, from the 1m alert, on the candles of its own
// basis line (the average of the last 15 closes of 1m candles). A run starts at a close above the
// basis and ends at a close under it. POP, a heads-up with no entry: the first candle of a run by
// which a high has reached 10% above the basis. BACK, the entry: after the POP candle a low comes
// back to the basis, then a green close above it. Each has its own ⚙ switch.
// v49, the POP's volume test: the reading is the biggest volume among the POP candle and the two
// candles before it ÷ the average volume of the 20 candles before those three. A POP under the
// script's minimum (10) is weak, and so is its BACK — stored, not announced, kept out of the 📐
// sidebar list like a weak EMA cross. Every POP and BACK row carries the reading (vol_x).
// v57 (2026-12-04), TAP: on 1-minute candles the price climbs to a VWAP line that has stood over
// it, touches it without closing over it, falls back toward the Bollinger middle and turns up (the
// alert). An alert for the eyes: nothing trades it. A stock that is not up enough on the day or
// trades too little is weak: stored, not announced, kept out of the 📐 sidebar list. Its own ⚙ switch.
// v59 (2026-12-06), BRK (shown as BREAKOUT): on 3-minute candles the price pushes through the Bollinger
// upper band, pulls back to the band's basis (or the session VWAP between the two), then trades over the
// push's high (the alert). An alert for the eyes too. A break whose first push was small or on thin
// volume, or on a stock not up enough on the day, is weak like a weak TAP. Its own ⚙ switch.
// v60 (2026-12-09), LINE: the BRK's heads-up, sent the moment its pullback is in and the push's high
// becomes the level to break (the chart's white line). It carries the BRK's fields (no base_n / brk_n)
// and its own count, is weak by the BRK's tests, and has its own ⚙ switch.
// v64 (2026-12-15), JUMP: on 3-minute candles a candle's low comes down to the Bollinger lower band, and that
// candle or one of the next few is the first to close back over the band's basis (the alert, at that close);
// the upper band is where the jump aims. An alert for the eyes. One out of a band wider than the script's limit
// is weak like a weak TAP. Its own ⚙ switch.
// PULL (script v65): Option A pullback toward rising 20 EMA above session VWAP (intrabar when within near-band,
// so the operator can click a resting limit buy at the 20 EMA before the touch). Weak when any Option A gate fails.
// 2T (script v68): 15m 2-consecutive EMA 7 touch -> 3rd-candle Projected EMA heads-up (Momentum-only, fires
// early ~3 min before candle #2 closes so the operator can verify the close and rest a limit at Proj EMA 7).
// 2T by hand (`t2h`, script v72, amber on the chart): a 2T whose only fault is the shape of the run — the EMA too steep,
// too far below the day's high, or the price under the VWAP. For the operator's eyes: the automation never reads it.
// Sent at candle #2's close, Momentum-only, its own ⚙ switch.
export type TvStage = 'pullback' | 'broken' | 'held' | 'cross' | 'retest' | 'ema' | 'bounce' | 'band' | 'turn' | 'pop' | 'back' | 'tap' | 'brk' | 'line' | 'jump' | 'pull' | 't2' | 't2h' | 'sqz';
export const TV_STAGES: readonly TvStage[] = ['pullback', 'broken', 'held', 'cross', 'retest', 'ema', 'bounce', 'band', 'turn', 'pop', 'back', 'tap', 'brk', 'line', 'jump', 'pull', 't2', 't2h', 'sqz'];
// The ⚙ switch a stage answers to (server: tv-setups.ts stageSwitch).
export function stageSwitch(stage: TvStage): TvStage {
  return stage === 'bounce' ? 'ema' : stage;
}
// Old days in History still hold rows of removed stages (v1–v26 RECLAIM and the BB
// breakout, v25–v27 LEVEL / BREAK, v38 LIFT, and the RSI cross, DIP, MACD and BASIS);
// they're skipped.
export function isTvStage(s: unknown): s is TvStage {
  return typeof s === 'string' && (TV_STAGES as readonly string[]).includes(s);
}
// Session / month / year (v14). Lines firing the same stage on one bar are named
// together in script order ("session+month"); the legacy 'both' (v10–v13) meant
// session + month.
export type TvLineName = 'session' | 'month' | 'year';
export type TvLine = TvLineName | 'both' | 'session+month' | 'session+year' | 'month+year' | 'session+month+year';
export interface TvSetupInfo {
  stage: TvStage;
  mvwap: number | null;
  px_pct: number | null;      // price vs month-anchored VWAP, %
  day_gain: number | null;    // day high vs prior close, %
  ah_gain?: number | null;    // after hours: high since today's close, % (script v3+)
  tf: string | null;          // TradingView interval of the alert
  vol_x?: number | null;      // script v9+: signal-bar volume ÷ previous-20-bar average (v49, a POP or a BACK: the POP's own reading, see below)
  run_pct?: number | null;    // script v9+: run-up over the previous 10 bars, %
  // PULLBACK setup (script v10)
  svwap?: number | null;      // session VWAP
  spx_pct?: number | null;    // price vs the session VWAP, %
  line?: TvLine | null;       // the line the pullback came back to (both = the two fired on one bar)
  touch?: number | null;      // pullbacks to that line today, this one included (1 = the first)
  peak_pct?: number | null;   // PULLBACK: how far above the line it ran first, %
  yvwap?: number | null;      // the year VWAP (v14)
  ypx_pct?: number | null;    // price vs the year VWAP, %
  fails?: number | null;      // script v16, PULLBACK: failed pullbacks on the line before it
  capped?: boolean;           // v16: past the cap — pings only for a B+-or-better Momentum ticker (v21 CROSS: past the day's cap, never pings)
  // VWAP + BB cross (script v21); svwap / spx_pct are the candle timeframe's session VWAP
  upper?: number | null;      // the BB timeframe's upper band at the cross
  upper_pct?: number | null;  // price vs that band, %
  candle_tf?: string | null;  // "5", "60", …
  bb_tf?: string | null;      // "2", "30", …
  // v41, a band cross (an EMA-stage row with bb_tf and no ema): the band's middle line and the
  // price against it — under it, the band widened on a drop (the script's weak kind)
  bb_mid?: number | null;
  bb_mid_pct?: number | null;
  candle_open?: number | null;
  cross_n?: number | null;    // the day's crosses on the ticker, this one included
  // VB retest (script v28)
  stop?: number | null;       // RETEST: the stop, under the pullback's low
  retest_n?: number | null;   // RETEST: the day's retests on the ticker and line, this one included
  // v28: which VWAP the script used — '30s' = our 30s-bar line (the same on every chart),
  // 'chart' = TradingView's chart-bar VWAP; null on older messages
  vwap_src?: '30s' | 'chart' | null;
  // EMA cross (script v35): candle_tf = the EMA's timeframe, cross_n = the day's crosses on the line
  ema_len?: number | null;    // the EMA's length (9)
  ema?: number | null;        // its value at the candle's close
  late?: boolean;             // judged a bar late (the candle's closing bar had no trades)
  // v36, the script's filter on an EMA cross
  under_n?: number | null;    // candles in a row the EMA had been at or under the line before the cross
  flips_n?: number | null;    // EMA / line crossings in the 20 candles before
  weak?: boolean;             // the filter calls it weak: stored, never announced, kept out of the live list (v49: also a POP under the volume minimum, and its BACK)
  // EMA bounce (script v37): stop = under the pullback's low, since_n = candles after the cross, weak = its cross was
  bounce_n?: number | null;   // the day's bounces on the line
  since_n?: number | null;
  bounce_from?: 'ema' | 'vwap' | 'ema+vwap' | null;   // what the pullback came down to
  // TURN (script v47): candle_tf = the basis's timeframe, stop = a tick under the pullback's low,
  // since_n = candles after the close above the basis
  sma_len?: number | null;    // the basis's length (15: the closes it averages)
  sma?: number | null;        // the basis at the bounce
  sma_pct?: number | null;    // price vs the basis, %
  fall_pct?: number | null;   // how far the basis fell before it turned, %
  turn_n?: number | null;     // the day's TURNs on the ticker, this one included
  macd_green?: boolean | null;   // the MACD was above its signal line at the bounce
  // POP and BACK (script v48): candle_tf = the basis's timeframe; sma_len / sma / sma_pct = the
  // basis, as on a TURN. A BACK also has stop (a tick under the pullback's lowest low), since_n
  // (candles after the POP candle) and macd_green. A POP has no stop. Since v49 both carry vol_x
  // (the biggest volume among the POP candle and the two candles before it ÷ the average of the
  // 20 candles before those three; absent when those 20 had no volume at all or the chart has
  // fewer than 23 candles) and weak (the POP was under the volume minimum; its BACK is weak with it).
  ran_pct?: number | null;    // how far the run's highs got above the basis so far, %
  pop_n?: number | null;      // POP: the day's POPs on the ticker, this one included (a weak one isn't counted: it carries the number as it stood)
  back_n?: number | null;     // BACK: the day's BACKs on the ticker, this one included (a weak one isn't counted)
  // v50, the stock's relative volume, as the TradingView script computes it, sent with every POP
  // and BACK (a BACK carries its POP's readings): the last minute's volume (tv_rv1) and the last
  // 5 minutes' (tv_rv5) against the stock's average day, in percent (48210 = 48,210%; the units
  // of the RVol script). Absent on rows from before v50 and on a POP the script had no reading
  // for. A reading only: nothing is hidden, dimmed or sorted by it. Not the dashboard's own RVol:
  // the alert's rel_vol_1min (stored in tier_events as `rv1`) is the Momentum row's RVol 1m from
  // our Finviz snapshots, which only names on the Momentum screen have — a different number.
  tv_rv1?: number | null;     // RVol 1m (TradingView), %
  tv_rv5?: number | null;     // RVol 5m (TradingView), %
  // v51: the Bollinger band (20, 2) at the POP candle, sent with every POP and BACK of a live
  // alert (not kept for a reloaded row): how wide it stood three candles before, in % of its
  // middle, and where the POP candle closed against its upper line, in %. The TWS helper reads them.
  bb_w?: number | null;
  bb_over?: number | null;
  // TAP (script v57): `line` = the VWAP line(s) touched, candle_tf = its candles' timeframe,
  // bb_mid / bb_mid_pct = the Bollinger middle at the TAP candle and the price against it, since_n
  // = candles after the touch, weak = one of the script's strength tests failed.
  drop_pct?: number | null;    // the fall from the touch's high to the pause's low, %
  gain_pct?: number | null;     // the price against the prior close, %
  usd_k?: number | null;      // thousand dollars traded a minute in the ten candles up to the touch
  tap_n?: number | null;      // the day's TAPs on the ticker, this one included (a weak one isn't counted)
  // BRK (script v59): candle_tf = its candles' timeframe, gain_pct = the level against the prior close,
  // weak = one of the script's tests failed.
  brk_top?: number | null;     // the level broken: the first push's high
  push_pct?: number | null;    // the push's size: the close before its first candle → its high, %
  push_vol_x?: number | null;  // its biggest candle against the average of the 20 candles before it
  pull_pct?: number | null;    // how far the level stands over the pullback's low, %
  base_n?: number | null;      // candles from the start of the pullback to the break
  pull_to?: 'basis' | 'vwap' | 'part' | null;   // what the pullback came down to (part = a fall short of both)
  brk_n?: number | null;       // the day's BRKs on the ticker, this one included (a weak one isn't counted)
  // LINE (script v60): brk_top = the level to break, pull_pct = the level over the pullback's low so far
  line_n?: number | null;      // the day's LINEs on the ticker, this one included (a weak one isn't counted)
  // JUMP (script v64): candle_tf = its candles' timeframe, gain_pct = the price against the prior close,
  // weak = the band was wider than the script's limit.
  jump_floor?: number | null;     // the lowest low since the candle that touched the Bollinger lower band
  jump_roof?: number | null;      // the band's upper line at the JUMP, where the jump aims
  band_wide_pct?: number | null;  // the band's width: upper − lower over the basis, %
  wait_n?: number | null;         // candles from the touch to the JUMP (0 = the same candle)
  jump_n?: number | null;         // the day's JUMPs on the ticker, this one included (a weak one isn't counted)
  // PULL (script v65): Option A pullback toward rising 20 EMA above session VWAP; ema_len / ema = the EMA,
  // brk_top = recent swing high, gain_pct = day gain vs prior close, weak = any Option A gate failed.
  ema_pct?: number | null;        // price vs the EMA, %
  slope_pct?: number | null;      // 5-bar EMA slope, %
  usd5_k?: number | null;         // 5-bar dollar volume, $K (1000 = $1M)
  pull_n?: number | null;         // the day's PULLs on the ticker, this one included (a weak one isn't counted)
  // 2T (script v68): 15m 2-consecutive EMA 7 touch -> 3rd-candle Projected EMA heads-up (Momentum-only).
  proj_ema?: number | null;       // projected next-bar EMA
  usd30_k?: number | null;        // 2-candle (30m) dollar volume, $K (1000 = $1M)
  rem_min?: number | null;        // minutes left until candle #2 closes (0 on close)
  t2_n?: number | null;           // the day's 2Ts on the ticker, this one included (a weak one isn't counted)
  // 2T by hand (script v72, stage `t2h`): the 2T's fields and these three.
  hand_n?: number | null;         // the day's by-hand 2Ts on the ticker, this one included
  hand_why?: string | null;       // what kept it from being green: steep, high, vwap, joined by "+"
  half_px?: number | null;        // halfway between the price and the projected EMA: the card's limit
  // SQZ (bb-ema-distance.pine v2.3, stage `sqz`): Fresh Squeeze Expansion on 5m (or chart tf).
  dist_pct?: number | null;       // Upper BB vs reference EMA distance at the cross, %
  sig_pct?: number | null;        // Signal line value at the cross, %
  sqz_low_pct?: number | null;    // lowest prior 5-bar distance before the cross, %
  sqz_n?: number | null;          // the day's confirmed SQZ signals on the ticker, this one included
  on_screen: boolean;
  notified: boolean;          // false = same stage already announced from another timeframe
}
export interface OpportunityAlert {
  id: string;
  ticker: string;
  kinds: OpportunityKind[];
  at: string;
  price: number | null;
  change_pct: number | null;
  grade: string | null;
  prev_grade: string | null;
  new_on_screen: boolean;
  move_pct: number | null;
  rel_vol_1min: number | null;
  float_m: number | null;
  news: {
    source: string; title: string; url: string; published_at: string | null;
    score: number; direction: string; type: string;
  } | null;
  setup?: TvSetupInfo | null;  // tv_setup only
}

// ↑ VWAP reclaim — a LIVE TICKS sub-list (2026-08-21): a session mover that
// closed a 1m candle back over session VWAP (reclaimed), then held/extended on
// a later close (confirmed), or closed back under (lost — lingers grey).
export type VwapReclaimStatus = 'reclaimed' | 'confirmed' | 'lost';
export interface VwapReclaimItem {
  ticker: string;
  status: VwapReclaimStatus;
  price: number;
  vwap: number;
  pct_vs_vwap: number;
  reclaim_price: number;
  reclaim_at: string;
  confirmed_at: string | null;
  confirmed_via: 'hold' | 'extend' | null;
  lost_at: string | null;
  anchor: 'session' | 'partial';
  below_bars: number;
  vol_ratio: number | null;
  episode: number;
  peak_pct: number;
  change_pct: number | null;
  source: 'screen' | 'ladder';
}

// A news-radar hit — a fresh catalyst on a known runner (momentum/ignition
// history) that is NOT on any screen yet. Moves typically start minutes after
// the wire; 'moving' = the tick feed or a screen has since picked the name up.
export interface NewsRadarItem {
  ticker: string;
  source: NewsSource;
  title: string;
  url: string;
  published_at: string | null;
  first_seen_at: string;
  impact: number;
  hype: number;
  direction: CatalystDirection;
  urgency: CatalystUrgency;
  catalyst_type: string;
  classifier: Classifier;
  status: 'news' | 'moving';
  escalated_at: string | null;
  escalated_via: 'tick' | 'screen' | null;
}

// 📈 EMA-cross layer — a 10/65 bullish cross nominated a known runner
// ('observing'); volume expansion vs sibling candles with price holding
// flips it to 'confirmed'. Two timeframes share the section: 5m (intraday;
// unconfirmed entries vanish fast) and 4h (the operator's swing-timing
// tool — rows linger ~6h, the nomination itself is the signal).
export interface EmaCrossItem {
  ticker: string;
  tf: '5m' | '15m' | '1h' | '4h' | '1d';
  // Nomination channel: the EMA10×EMA65 crossover, or the price-reclaims-
  // both-EMAs channel (↗, parallel A/B trial since 2026-07-24).
  signal: 'cross' | 'reclaim';
  // 'moving' = an in-flight reclaim already up ≥3% from its reclaim price.
  // Descriptive, NOT a forecast of the confirm (nothing in-flight predicts
  // it — see the poller-side note).
  status: 'observing' | 'moving' | 'confirmed';
  price: number;
  cross_price: number;
  vol_ratio: number;
  // Live % move since the reclaim bar while observing (null once confirmed).
  pct_since_reclaim?: number | null;
  // Live day change vs the prior close (null when the prior close is unknown).
  change_pct?: number | null;
  // 5m attention tier (confirmed 5m reclaims only): 'A+' = an HTF reclaim
  // co-confirmed within ±2 min AND ratio ≥20×; 'A' = co-confirm alone;
  // 'B' = 5m-only. Attention ranking, not expectancy — see
  // docs/ema-list-optimization-2026-08-01.md.
  priority?: 'A+' | 'A' | 'B';
  co_tfs?: string[];
  cross_at: string;
  confirmed_at: string | null;
  // Our feed sees a sliver of this name's tape (sibling-median notional at
  // the cross < ~$5k) — the EMAs may legitimately diverge from TV's. ⚠️.
  thin_tape: boolean;
  // Today's freshest article + classification, enriched async server-side
  // (null until the lookup lands / when the name has no news today).
  news_title: string | null;
  news_url: string | null;
  news_published_at: string | null;
  catalyst: CatalystInfo | null;
}

// ⤴ MACD MOMO — one row per top gainer of the session with its live MACD
// 3/10/8 (all-SMA, 5m) geometry. The second-leg tab: the operator misses a
// leader's first move (day job) and enters when the line turns up toward
// its signal after the pullback reset.
export interface MacdMomoItem {
  ticker: string;
  // Which MACD lane: 2m/15m/1h/4h = 3/15/8, 5m = 3/10/8; ascending lanes.
  variant: '5m' | '2m' | '15m' | '1h' | '4h';
  // curling = SETUP live (line rising toward the signal, most of the gap
  // closed — the entry moment) · crossed = line above the signal · turning =
  // rising below, not announce-worthy yet · cooling = falling below ·
  // warming = MACD not yet computable (<18 closed 5m bars).
  state: 'curling' | 'crossing' | 'crossed' | 'turning' | 'cooling' | 'warming';
  // FULL-DAY change vs the prior close in every session (same anchor as the
  // EMA tab — differs from Momentum/Ignition in after-hours).
  chg_pct: number | null;
  price: number;
  gap_pct: number | null;       // (signal − line) / price × 100; ≤0 once above
  // Below-zero reset marker. For crossed rows: stamped at the cross EVENT
  // (origin — the line rises through zero as the leg runs); other states
  // read the live line. Sorted first within its state.
  below_zero: boolean | null;
  // Price vs the 21EMA on this grid, live — informational only (the
  // pre-study graded above-trend setups WORSE; not a safety signal).
  above_trend: boolean | null;
  rising_bars: number | null;
  // Minutes since the last REAL bar on our feed. Small = the state rides
  // real tape; large = thin tape here — the state is projected from the
  // live price across the quiet stretch (chipped at ≥10).
  bar_age_min: number | null;
  setup_at: string | null;      // today's latest ⤴ setup (bar-close anchored)
  cross_at: string | null;      // today's latest ✚ cross-up
  qualified_at: string;
  news_title: string | null;
  news_url: string | null;
  catalyst: CatalystInfo | null;
}

export type MomoSetupContext = 'warming' | 'cooling' | 'turning' | 'curling' | 'crossing' | 'crossed';

export interface MomoSetupItem {
  ticker: string;
  state: 'warming' | 'resetting' | 'basing' | 'curling' | 'ready' | 'triggered' | 'failed';
  state_at: string | null;
  setup_number: number;
  setup_at: string | null;
  trigger_at: string | null;
  chg_pct: number | null;
  price: number;
  pullback_depth_pct: number | null;
  base_bars: number;
  volume_dryup_ratio: number | null;
  volume_reexpansion_ratio: number | null;
  entry: number | null;
  trigger: number | null;
  stop: number | null;
  stop_distance_pct: number | null;
  below_zero: boolean | null;
  above_ema21: boolean | null;
  context_2m: MomoSetupContext;
  context_5m: MomoSetupContext;
  context_15m: MomoSetupContext;
  feed_age_min: number | null;
  failure_reason: string | null;
  qualified_at: string;
  news_title: string | null;
  news_url: string | null;
  catalyst: CatalystInfo | null;
}

export interface CyclePayload {
  // 📐 setup tickers that aren't on the Momentum screen → live quote (~1 min old)
  tv_quotes?: Record<string, { price: number | null; change_pct: number | null }>;
  cycle_id: string;
  polled_at: string | null;
  session: TradingSession;
  config: ScreenerFilterSnapshot;
  // Optional for rolling-deploy compatibility with an older API. The web
  // defaults to the lean surface when this field is absent.
  components?: ComponentFlags;
  rows: EnrichedRow[];
  ignition: IgnitionRow[];
  swing: SwingRow[];
  continuation: ContinuationRow[];
  banners: { new_with_catalyst: string[]; fresh_news: string[] };
  fresh_news: NewsHeadline[];
  tick_catches: TickCatch[];
  // Optional for rolling-deploy compatibility with an older API.
  vwap_reclaims?: VwapReclaimItem[];
  // Opportunity alerts from the last hour, newest first. Optional for
  // rolling-deploy compatibility with an older API.
  alerts?: OpportunityAlert[];
  news_radar: NewsRadarItem[];
  ema_crosses: EmaCrossItem[];
  macd_momo: MacdMomoItem[];
  momo_setups: MomoSetupItem[];
}

// ─── Edge playbook ────────────────────────────────────────────────────────
export type EdgePhase = 'warming' | 'watching' | 'armed' | 'entry' | 'bailout';
export type EdgeSetup =
  | 'ema_bounce'
  | 'vwap_bounce'
  | 'ema_reclaim'
  | 'vwap_reclaim'
  | 'vwap_ema_reclaim';

export interface EdgeEventSummary {
  id: string;
  user_id: string;
  ticker: string;
  event: 'armed' | 'entry' | 'bailout';
  setup: EdgeSetup | null;
  price: number;
  level: number | null;
  bailout: number | null;
  at: string;
}

export interface EdgeSnapshot {
  user_id: string;
  ticker: string;
  ema_fast: number;
  ema_slow: number;
  proximity_pct: number;
  stop_buffer_pct: number;
  alert_armed: boolean;
  alert_entry: boolean;
  alert_bailout: boolean;
  telegram_enabled: boolean;
  active: boolean;
  state: EdgePhase;
  setup: EdgeSetup | null;
  state_at: string | null;
  price: number | null;
  ema_fast_value: number | null;
  ema_slow_value: number | null;
  vwap: number | null;
  macd: number | null;
  macd_signal: number | null;
  macd_histogram: number | null;
  macd_rising: boolean;
  histogram_rising: boolean;
  macd_cross_up: boolean;
  support_label: string | null;
  support_value: number | null;
  bailout_level: number | null;
  bars_seen: number;
  warmup_remaining: number;
  last_bar_at: string | null;
  last_event: EdgeEventSummary | null;
}

export interface EdgeEvent extends EdgeEventSummary {
  snapshot: EdgeSnapshot;
}

export interface EdgePresetInput {
  ema_fast: number;
  ema_slow: number;
  proximity_pct: number;
  stop_buffer_pct: number;
  alert_armed: boolean;
  alert_entry: boolean;
  alert_bailout: boolean;
  telegram_enabled: boolean;
  active: boolean;
}

export interface EdgeResponse {
  rows: EdgeSnapshot[];
  events: EdgeEvent[];
  server_time: string;
}

export interface ComponentFlags {
  ignition: boolean;
  momo: boolean;
  setups: boolean;
  ema: boolean;
  swing: boolean;
  outcomes: boolean;
  continuation: boolean;
  // Optional for rolling-deploy compatibility: an API built before the edge
  // slug existed omits it, and a missing flag must read as parked.
  edge?: boolean;
  vwap?: boolean;
  // Live Ticks (Databento feed + 🤫/👀/🛰️ ladder); parked by default since
  // 2026-10-01. Missing (older API) is treated as parked too.
  ticks?: boolean;
}

export const LEAN_COMPONENT_FLAGS: ComponentFlags = {
  ignition: false,
  momo: false,
  setups: false,
  ema: false,
  swing: false,
  outcomes: false,
  continuation: false,
  edge: false,
  vwap: false,
  ticks: false,
};

export interface HistoryRow {
  id: string;
  ticker: string;
  change_pct: number | null;
  float_m: number | null;
  float_is_proxy: boolean;
  price: number | null;
  volume: number | null;
  avg_volume: number | null;
  rel_volume: number | null;
  vol_5min: number | null;
  rel_vol_5min: number | null;
  rel_vol_1min: number | null;
  mcap_m: number | null;
  country: string | null;
  company: string | null;
  sector: string | null;
  industry: string | null;
  short_float_pct: number | null;
  short_ratio: number | null;
  insider_own_pct: number | null;
  insider_trans_pct: number | null;
  inst_own_pct: number | null;
  inst_trans_pct: number | null;
  shares_out_m: number | null;
  status: RowStatus;
  prev_change_pct: number | null;
  accel_delta: number | null;
  polled_at: string;
  cycle_id: string;
}

// ─── news ──────────────────────────────────────────────────────────────────
export interface NewsClassification {
  impact_score: number;
  hype_score?: number | null;
  urgency: CatalystUrgency;
  direction: CatalystDirection;
  catalyst_type: string;
  materiality: 'high' | 'medium' | 'low' | 'unknown';
  confidence: number;
  reason: string | null;
  risk_flags: string[];
  classifier: Classifier;
}

export interface NewsArticle {
  id: string;
  source: NewsSource;
  url: string;
  title: string;
  published_at: string | null;
  fetched_at: string;
  // Every ticker tagged to the article, alphabetical. Same article appears
  // once in the feed regardless of how many tickers it covers.
  tickers: string[];
  classification: NewsClassification | null;
}

export interface ClassifyArticleResponse extends NewsClassification {
  cached: boolean;
}

// ─── trades / journal ───────────────────────────────────────────────────────
// One ET trading day's realized P&L (round-trips attributed to their exit date).
export interface DayAggregate {
  et_date: string;
  gross_pnl: number;
  net_pnl: number;
  commission: number;
  trade_count: number;
  win_count: number;
  loss_count: number;
}

export interface TradesSummary {
  net_pnl: number;
  gross_pnl: number;
  commission: number;
  trade_count: number;
  win_count: number;
  loss_count: number;
  win_rate: number | null;
}

export interface CalendarResponse {
  from: string | null;
  to: string | null;
  days: DayAggregate[];
  summary: TradesSummary;
}

// A flat-to-flat round trip in one symbol (the calendar-cell drill-down rows).
export interface MatchedTrade {
  symbol: string;
  side: 'long' | 'short';
  quantity: number;
  entry_at: string;
  exit_at: string;
  et_date: string;
  avg_entry: number | null;
  avg_exit: number | null;
  gross_pnl: number;
  commission: number;
  net_pnl: number;
  fills: number;
  is_open: boolean;
}

export interface DayDetail {
  date: string;
  trades: MatchedTrade[];
  summary: TradesSummary;
}

export interface ImportResult {
  import_id: string;
  account: string | null;
  account_name: string | null;
  period_start: string | null;
  period_end: string | null;
  executions_seen: number;
  executions_imported: number;
  duplicates: number;
  skipped: number;
}

export interface BrokerImport {
  id: string;
  broker: string;
  filename: string | null;
  account: string | null;
  period_start: string | null;
  period_end: string | null;
  executions_seen: number;
  executions_imported: number;
  created_at: string;
}

// ─── prefs ─────────────────────────────────────────────────────────────────
export interface ChartPref {
  user_id: string;
  slot: number;
  ticker: string | null;
  interval: string;
  follow_selection: boolean;
}
