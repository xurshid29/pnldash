// Client for the TWS bridge (tools/tws-bridge, 2026-11-26): a small program on the operator's own
// computer, next to TWS. The page calls it at http://127.0.0.1:8765 to place the operator's
// bracket order (/order), to follow it (/orders), to cancel it (/cancel), to move a buy that has
// not filled up to the ask (/chase) and to get out of what an order bought (/sell). Every one of
// them is a click: nothing here, and nothing in the bridge, re-prices by itself. Nothing goes
// through the pnldash API, and the token is sent to the bridge alone: as a header, never in a
// URL, never logged, and only to a loopback address (bridgeOrigin).
//
// The bridge also has /focus (make TWS's linked windows show a ticker). The page used it for a
// per-row "TWS" button and a row click that TWS followed; both were removed on 2026-11-27 at the
// operator's request, and this client's focus() with them.
//
// 2026-11-28, the automation: the bridge itself buys every strong POP in one hour of the day
// with a waiting buy and sells by itself (its /auto). The page only reads it, switches its mode
// (off / watch only / on) and links it to the server's alert stream (/auto/feed: the server's
// address and a short-lived token the server gives the signed-in user). That token goes from
// the server's answer straight into the one /auto/feed call: never stored, logged or shown.

export const BRIDGE_DEFAULT_URL = 'http://127.0.0.1:8765';

// The bridge refuses an alert older than this (its ALERT_MAX_AGE_MS).
export const BRIDGE_ALERT_MAX_AGE_MS = 10 * 60_000;

export interface BridgeConn {
  url: string;
  token: string;
}

export interface BridgeOrderSettings {
  qty: number;
  priceFrom: 'alert' | 'ask';
  limitOffsetPct: number;
  maxChasePct: number;
  takeProfitPct: number;
  stopPct: number;
  stopLimitOffsetPct: number;
  useAlertStop: boolean;
  outsideRth: boolean;
  // Since the bridge's chase / sell / dollar-sizing version (2026-11-27); an older bridge sends
  // none of them, and the page then shows no Chase and sizes in shares.
  maxChases?: number;                 // most chases of one buy, and most later moves of one sell; 0 = no Chase
  sellOffsetPct?: number;             // a sell's limit = the live bid − this %
  amountUsd?: number;                 // dollars per buy; 0 = sized in shares (`qty`)
  askFallback?: 'alert' | 'none';     // with priceFrom "ask": what a buy does when TWS gives no live ask
  // Since the bridge's stop-entry version (2026-11-27); an older bridge sends none of them, and the
  // page then shows no second button.
  entryStopPct?: number;              // a stop entry's trigger = the alert's price + this %; 0 = stop entries off
  entryStopLimitPct?: number;         // its limit = the trigger + this %: the most it pays once triggered
  entryValidSec?: number;             // IB cancels it after this many seconds if nothing has filled
  // Since the bridge's level-limit version (2026-12-16, PULL @ 20 EMA); an older bridge sends none,
  // and the page then hides the Limit @ EMA button until the helper is restarted.
  entryLimitOffsetPct?: number;       // resting limit = limit_price + this % (default 0.5%)
  entryLimitValidSec?: number;        // IB cancels it after this many seconds if unfilled (default 600 s)
  entryLimitMaxBelowPct?: number;     // anti-knife guard: refuse if live ask is > this % below limit (default 3%)
  // Since the bridge's quick-order fixes (2026-12-11); an older bridge sends none, and the quick order then uses limitOffsetPct.
  quickLimitOffsetPct?: number;       // a quick order's limit = the live ask + this %
  // Stop guard for clicked orders (2026-12-16): rescues stuck IBKR stops at bid without touching TP.
  watchStop?: boolean;
}

// How a buy enters (2026-11-27, the operator after the first live morning: "if price's intention
// is going up, we will catch it, if not, we just don't buy it"):
//   now   — the limit buy at the alert's price (or the ask) + limitOffsetPct, as before;
//   stop  — a stop-limit buy that waits above the alert's price (+ entryStopPct) and fills only if
//           the price gets there; IB cancels it by itself after entryValidSec;
//   limit — a resting GTD limit buy at a named chart level (`limit_price`, e.g. PULL's 20 EMA) +
//           entryLimitOffsetPct; IB cancels it after entryLimitValidSec.
export type BridgeEntry = 'now' | 'stop' | 'limit';
export const BRIDGE_EMA_TIMEFRAMES = ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '1d'] as const;
export type BridgeEmaTimeframe = (typeof BRIDGE_EMA_TIMEFRAMES)[number];

export function bridgeTfLabel(tf: string): string {
  return tf === '1d' ? 'D' : tf;
}

export const BRIDGE_EMA_GTD_OPTIONS = [10, 15, 30, 45, 60, 120, 240, 480, 1440, 4320] as const;

const BRIDGE_EMA_TF_DEFAULT_MIN: Record<BridgeEmaTimeframe, number> = {
  '1m': 10,
  '2m': 15,
  '3m': 20,
  '5m': 30,
  '10m': 45,
  '15m': 60,
  '30m': 120,
  '1h': 240,
  '2h': 360,
  '4h': 480,
  '1d': 1440,
};

export type BridgeEodExit = '' | '15:55' | '19:50';

export interface BridgeBouncePreset {
  bouncePct: number;
  maxDipPct: number;
  maxPullbackPct: number;
  confirmSec: number;
  eodExit: BridgeEodExit;
}

/** Timeframe-scaled bounce guard defaults applied when switching the EMA timeframe selector. */
export const BRIDGE_TF_BOUNCE_PRESETS: Record<BridgeEmaTimeframe, BridgeBouncePreset> = {
  '1m':  { bouncePct: 1.5, maxDipPct: 3, maxPullbackPct: 15, confirmSec: 10, eodExit: '15:55' },
  '2m':  { bouncePct: 1.5, maxDipPct: 3, maxPullbackPct: 15, confirmSec: 10, eodExit: '15:55' },
  '3m':  { bouncePct: 1.5, maxDipPct: 3, maxPullbackPct: 15, confirmSec: 10, eodExit: '15:55' },
  '5m':  { bouncePct: 1.5, maxDipPct: 3, maxPullbackPct: 15, confirmSec: 10, eodExit: '15:55' },
  '10m': { bouncePct: 1.5, maxDipPct: 4, maxPullbackPct: 18, confirmSec: 15, eodExit: '15:55' },
  '15m': { bouncePct: 1.5, maxDipPct: 4, maxPullbackPct: 18, confirmSec: 15, eodExit: '15:55' },
  '30m': { bouncePct: 2,   maxDipPct: 5, maxPullbackPct: 20, confirmSec: 30, eodExit: '' },
  '1h':  { bouncePct: 2,   maxDipPct: 5, maxPullbackPct: 20, confirmSec: 30, eodExit: '' },
  '2h':  { bouncePct: 2.5, maxDipPct: 5, maxPullbackPct: 20, confirmSec: 45, eodExit: '' },
  '4h':  { bouncePct: 2.5, maxDipPct: 5, maxPullbackPct: 20, confirmSec: 45, eodExit: '' },
  '1d':  { bouncePct: 3,   maxDipPct: 6, maxPullbackPct: 22, confirmSec: 60, eodExit: '' },
};

export interface BridgeEmaParams {
  /** Optional dollar size override (null/undefined = bridge default order.amountUsd). */
  amountUsd?: number | null;
  emaLen: number;
  emaTf: BridgeEmaTimeframe;
  offsetPct: number;
  takeProfitPct: number;
  stopPct: number;
  followEma: boolean;
  projectEma: boolean;
  /** When true, holds entry in local tws-bridge (POST /arm): touch -> bounce confirmation + knife abort. */
  confirmBounce?: boolean;
  /** Rebound (%) off post-touch dip low required to confirm bounce (default 2%). */
  bouncePct?: number;
  /** Max drop (%) below target before aborting as a falling knife (default 5%). */
  maxDipPct?: number;
  /** Max pullback (%) from arm/peak high to target before blocking/aborting as a crash (default 20%, 0 = off). */
  maxPullbackPct?: number;
  /** Seconds price must hold >= trigger before firing buy (default 15s, 0 = instant). */
  confirmSec?: number;
  /** Require confirmed bounce to reclaim back >= target level (default true). */
  reclaimTarget?: boolean;
  /** Optional end-of-day auto-flatten time in NY HH:MM ('15:55' | '19:50' | ''). */
  eodExit?: BridgeEodExit;
  /** Explicit GTD expiry in minutes (e.g. 10..10080), or null/undefined for auto-scaled by timeframe. */
  validMin?: number | null;
}

export interface BridgeQuickBuyParams {
  /** Optional dollar size override (null/undefined = bridge default order.amountUsd). */
  amountUsd?: number | null;
  /** Limit offset (%) above live ask for instant buy (0..5). */
  limitOffsetPct: number;
  /** Take-profit (%) above entry (0..100; 0 = none). */
  takeProfitPct: number;
  /** Stop-loss (%) below entry (0..50; 0 = none). */
  stopPct: number;
  /** Max live bid-ask spread (%) allowed on instant buy (0..20; 0 = off). */
  maxSpreadPct: number;
  /** Optional custom resting limit price ($). When set, places a resting limit (or arms bounce) at this exact price instead of instant buy at ask. */
  customPrice?: number | null;
  /** Explicit GTD expiry in minutes (1..10080) for custom price limit/arm; null/undefined = bridge default. */
  validMin?: number | null;
  /** When true with customPrice, arms bounce confirmation locally instead of resting limit in TWS. */
  confirmBounce?: boolean;
  bouncePct?: number;
  maxDipPct?: number;
  maxPullbackPct?: number;
  confirmSec?: number;
  reclaimTarget?: boolean;
  eodExit?: BridgeEodExit;
}

export type BridgeArmedState =
  | 'waiting'
  | 'touched'
  | 'triggering'
  | 'triggered'
  | 'aborted'
  | 'disarmed'
  | 'expired'
  | 'failed';

export interface BridgeArmedBounce {
  arm_id: string;
  ticker: string;
  conid: number;
  armed_at: string;
  good_until: string;
  stage: string | null;
  alert_id: string | null;
  alert_price: number;
  alert_at: string | null;
  quick: boolean;
  target: number;
  floor: number;
  max_chase: number;
  bounce_pct: number;
  max_dip_pct: number;
  reclaim_target?: boolean;
  max_pullback_pct?: number;
  confirm_sec?: number;
  peak_price?: number | null;
  confirming_since?: string | null;
  take_profit_pct: number;
  stop_pct: number;
  qty: number | null;
  amount_usd: number | null;
  state: BridgeArmedState;
  dip_low: number | null;
  trigger_price: number | null;
  last: number | null;
  bid: number | null;
  ask: number | null;
  last_tick_at?: string | null;
  quote_error?: string | null;
  ema_len?: number | null;
  ema_tf?: string | null;
  project_ema?: boolean | null;
  eod_exit?: string | null;
  eod_exit_at?: string | null;
  follow?: {
    ema_len: number;
    ema_tf: string;
    offset_pct: number;
    project_ema: boolean;
    ema: number;
    moves: number;
    last_checked_at: string | null;
  } | null;
  note: string | null;
  reason: string | null;
  order_id: number | null;
  ended_at: string | null;
}

export function bridgeArmedActive(a: Pick<BridgeArmedBounce, 'state'>): boolean {
  return a.state === 'waiting' || a.state === 'touched' || a.state === 'triggering';
}

export interface BridgeEmaFollow {
  active: boolean;
  ema_len: number;
  ema_tf: BridgeEmaTimeframe;
  offset_pct: number;
  take_profit_pct: number;
  stop_pct: number;
  project_ema?: boolean;
  ema: number;
  moves: number;
  last_checked_at: string | null;
  stopped_reason: string | null;
}

// How an order's quantity was arrived at: so many dollars' worth, or a number of shares.
export interface BridgeSizing {
  mode: 'usd' | 'shares';
  amount_usd?: number;
}

export interface BridgeLimits {
  maxShares: number;
  maxNotionalUsd: number;
  maxOrdersPerDay: number;
  duplicateWindowSec: number;
}

export interface BridgeStatus {
  version: string;
  // `offline`: TWS is connected to the bridge but has lost IB's servers, so an order would wait
  // in TWS. Optional: an older bridge does not send it.
  tws: {
    connected: boolean;
    port: number;
    paper: boolean;
    accounts: string[];
    offline?: boolean;
    market_data_error?: string | null;
    market_data_code?: number | null;
  };
  enabled: boolean;
  halted: boolean;
  paper_only: boolean;
  order: BridgeOrderSettings;
  limits: BridgeLimits;
  today: { orders: number; filled: number };
  ema_limit?: boolean;
  position_manage?: boolean;
  ema_project?: boolean;
  ema_valid_sec?: boolean;
  bounce_entry?: boolean;
  quick_controls?: boolean;
  sell_limit_price?: boolean;
  armed?: BridgeArmedBounce[];
}

export interface BridgeArmRequest extends BridgeOrderRequest {
  bounce_pct?: number;
  max_dip_pct?: number;
  max_pullback_pct?: number;
  confirm_sec?: number;
  reclaim_target?: boolean;
}

// The body of /preview and /order. The bridge answers 400 to an unknown field, so only these.
export interface BridgeOrderRequest {
  ticker: string;
  // The alert's price. Left out, with `quick: true`, for a quick order (2026-12-07): no alert
  // stands behind it, and the bridge prices it from TWS's live ask at the click.
  alert_price?: number;
  quick?: true;
  alert_stop?: number;
  limit_price?: number;
  qty?: number;
  stage?: string;
  alert_at?: string | number;   // ISO text or epoch milliseconds
  alert_id?: string | number;
  // Sent for a stop entry only; left out, the bridge places a buy now (an older bridge would
  // answer 400 to the field).
  entry?: BridgeEntry;
  // Quick EMA resting limit fields (`quick: true, entry: "limit"`): the bridge computes the live
  // EMA from TWS candles and overrides the offset / TP / SL percentages for this order.
  ema_len?: number;
  ema_tf?: BridgeEmaTimeframe;
  ema_offset_pct?: number;
  take_profit_pct?: number;
  stop_pct?: number;
  follow_ema?: boolean;
  project_ema?: boolean;
  valid_sec?: number;
  amount_usd?: number;
  limit_offset_pct?: number;
  max_spread_pct?: number;
  eod_exit?: string | null;
}

export interface BridgePreview {
  ticker: string;
  entry?: BridgeEntry;
  qty: number;
  sizing?: BridgeSizing;
  limit: number;
  trigger?: number | null;
  good_until?: string | null;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  notional: number;
  price_from?: 'alert' | 'ask';
  note?: string | null;
  checks: Array<{ name: string; detail: string }>;
}

export interface BridgeOrder {
  order_id: number;
  ticker: string;
  // asOrder fills these three in for an older bridge (a buy now).
  entry: BridgeEntry;
  qty: number;
  sizing?: BridgeSizing;
  limit: number;                 // a stop entry's: the most it pays once triggered
  trigger: number | null;        // a stop entry's trigger; null for a buy now
  good_until: string | null;     // ISO: when IB cancels a stop entry that has not filled; null for a buy now
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  // What the limit was worked out from; "alert" under priceFrom "ask" means the fallback was
  // used, and `note` then says why ("no live ask from TWS in 800 ms: priced from the alert").
  price_from?: 'alert' | 'ask';
  note?: string | null;
  status: string;
}

// The answer of /chase: the bracket's prices after the move.
export interface BridgeChase {
  order_id: number;
  limit: number;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  chases: number;
  status: string;
}

// The answer of /sell: the order doing the selling — the bracket's take-profit leg moved down to
// the bid, or a sell order of its own when the exits are gone.
export interface BridgeSell {
  order_id: number;
  qty: number;
  limit: number;
  status: string;
  via: 'take_profit' | 'new_order';
}

export type BridgeStopParams =
  | { breakeven: true }
  | { price: number }
  | { pct: number }
  | { ema_len: number; ema_tf?: BridgeEmaTimeframe; ema_offset_pct?: number };

export type BridgeStopRequest = { order_id: number } & BridgeStopParams;

export interface BridgeStop {
  order_id: number;
  stop: number;
  stop_limit: number;
  status: string;
  ema?: number;
}

export type BridgeTargetParams =
  | { cancel: true }
  | { price: number }
  | { pct: number };

export type BridgeTargetRequest = { order_id: number } & BridgeTargetParams;

export interface BridgeTarget {
  order_id: number;
  take_profit: number | null;
  status: string;
}

export interface BridgeLeg {
  order_id: number;
  status: string;
  filled_qty: number;
  avg_fill_price: number | null;
}

// The last /sell of an order, as /orders shows it. `status`, `filled_qty` and `avg_fill_price`
// are those of the order doing the selling.
export interface BridgeExit {
  via: 'take_profit' | 'new_order';
  order_id: number;
  qty: number;                     // the shares this sell is for
  limit: number;                   // its limit now …
  first_limit: number;             // … and at the first click
  bid: number;                     // the bid read at the last click
  reprices: number;                // how many later clicks moved it down
  sent_at: string;
  status: string;
  filled_qty: number;
  avg_fill_price: number | null;
  exit_pct: number | null;         // the average sell against the buy's average fill, %: negative = sold lower
}

// One bracket as GET /orders lists it; `order_id` is the buy's. The fields marked optional came
// with the bridge's chase / sell version: asOrders fills them in (0, null) for an older bridge.
export interface BridgeOrderRecord {
  order_id: number;
  ticker: string;
  placed_at: string;
  asked: {
    alert_price: number;
    alert_stop: number | null;
    qty: number | null;
    stage: string | null;
    alert_at: string | null;
    alert_id: string | null;
    limit_price?: number;
  };
  sizing?: BridgeSizing;
  entry?: BridgeEntry;             // "now", "stop", or "limit" (resting GTD limit at chart level)
  // The prices are the current ones (a chase, a sell through the take-profit leg and a change
  // made by hand in TWS move them); `first_limit` is what the buy was placed with.
  sent: {
    qty: number;
    limit: number;
    trigger?: number | null;       // a stop entry's trigger (a trigger moved in TWS is followed); null for a buy now
    good_until?: string | null;    // ISO: when IB cancels a stop entry that has not filled; null for a buy now
    take_profit: number | null;
    stop: number | null;
    stop_limit: number | null;
    first_limit?: number;
  };
  chases?: number;                 // how many /chase clicks moved the buy
  status: string;                  // the buy's, in TWS's words (PendingSubmit, Submitted, Filled, Cancelled, …)
  filled_qty: number;
  avg_fill_price: number | null;
  slip_pct: number | null;         // the average fill against the alert's price, %: positive = paid more
  held_qty?: number;               // bought by this order and not sold yet: what /sell would sell
  legs: { take_profit: BridgeLeg | null; stop: BridgeLeg | null };
  exit?: BridgeExit | null;        // the last /sell; null until Sell is clicked
  // An exit leg is still working on an order that holds nothing; the bridge cancels it itself.
  loose_exit?: boolean;
  // The last message from TWS that stopped the order or a leg, or refused a change to one. It
  // can be set on an order that is still working (a refused chase or sell move).
  error: string | null;
  // The last warning or notice about it (at first: why the price came from the alert). A stop
  // entry that IB cancelled at its time with nothing filled: "expired unfilled at HH:MM:SS New York".
  note: string | null;
  // Since the automation (2026-11-28); cleanRecord fills both in for an older bridge ("click", null).
  // Who placed it: a click on a card, or the bridge's automation by itself.
  source?: 'click' | 'auto';
  // The automation's exit watch on one of its own orders: it has seen the take-profit crossed
  // without a fill, or the stop due, and is selling at the bid. Null otherwise.
  watch?: BridgeExitWatch | null;
  // 2026-12-06, the bridge's auto.runOverBand: what its exit watch has done with this order's
  // take-profit while the price runs over the Bollinger band. Null otherwise, and on an older bridge.
  run?: BridgeRun | null;
  // Auto-follow EMA state while a resting quick EMA buy trails upward; null/absent on other orders.
  follow?: BridgeEmaFollow | null;
  // Optional end-of-day auto-flatten schedule (NY HH:MM and UTC ISO deadline); null/absent when off.
  eod_exit?: string | null;
  eod_exit_at?: string | null;
}

// "open": the take-profit order waits at a far price while its first price (`target`) stands over
// the band's upper line. "kept": that price has traded; the stop is held at `stop` and the shares
// are sold when a 3-minute candle closes under the band.
export interface BridgeRun {
  state: 'open' | 'kept';
  target: number;
  stop: number;
}

export interface BridgeExitWatch {
  // band_exit (2026-12-06): a trade kept past its take-profit closed a 3-minute candle under the band
  // cut (2026-12-08): a trade that was never up closed a 3-minute candle under the cut's level
  state: 'tp_crossed' | 'stop_due' | 'eod_exit' | 'band_exit' | 'cut';
  since: string;                   // ISO
  sells: number;                   // sells it has sent for it
  last_error: string | null;       // TWS's or the bridge's last word against one of them
}

// ---------------------------------------------------------------- the automation (2026-11-28)

// watch = a dry run: it decides and logs, and places nothing.
export type AutoMode = 'off' | 'watch' | 'on';

// Why it would place no order right now (null = ready for the next cyan PULL).
export type AutoBlocked =
  | 'off' | 'watch' | 'disabled' | 'halted' | 'tws_down' | 'tws_offline' | 'not_paper'
  | 'no_feed' | 'stop_limit' | 'outside_hours' | 'day_full' | 'no_slot' | 'no_cash';

export type AutoFeedState = 'off' | 'connecting' | 'connected' | 'retrying' | 'unauthorized';

export interface AutoRule {
  stage: 'pull' | 'pop';
  strong_only: boolean;
  amount_usd: number;
  budget_usd: number;
  slots: number;
  max_trades: number;
  max_orders: number;
  max_waiting?: number;
  max_per_ticker?: number;
  max_stops_per_day?: number;
  // Option A PULL resting limit entry settings
  entry_limit_offset_pct?: number;
  entry_limit_max_below_pct?: number;
  entry_valid_sec: number;
  // Backward-compatible numeric fields kept by bridge
  entry_stop_pct: number;
  entry_limit_pct: number;
  take_profit_pct: number;
  stop_pct: number;
  stop_limit_offset_pct: number;
  max_alert_age_sec: number;
  candle_minutes?: number;
  min_price?: number;
  min_usd5_k?: number;
  min_slope_pct?: number;
  max_spread_pct?: number;
  max_red_delta_pct?: number;
  paper_only: boolean;
  exit_watch: { tp_grace_ms: number; stop_grace_ms: number; resell_ms: number };
}

// One range of the day the automation buys in: its times (New York's as set, and today's
// instants), its money, and today's count of its buys.
export interface AutoWindowStatus {
  start: string;
  end: string;
  start_at: string;
  end_at: string;
  open: boolean;
  amount_usd: number;
  budget_usd: number;
  max_trades: number;   // budget ÷ amount: the buys that may fill in it in a day
  placed: number;
  trades: number;       // filled, at least in part
  waiting: number;
}

export interface AutoT2Pending {
  ticker: string;
  alert_id: string;
  alert_at: string;
  ready_at: string;
  price: number | null;
  ema: number | null;
  proj_ema: number | null;
}

export interface AutoT2Rule {
  stage: 't2';
  strong_only: boolean;
  momentum_only: boolean;
  amount_usd: number;
  budget_usd: number;
  max_trades: number;
  max_waiting: number;
  max_orders: number;
  max_per_ticker: number;
  max_stops_per_day: number;
  ema_len: number;
  slow_ema_len: number;
  candle_minutes: number;
  wait_for_close: boolean;
  confirm_close: boolean;
  entry_limit_offset_pct: number;
  entry_valid_sec: number;
  entry_limit_max_below_pct: number;
  take_profit_pct: number;
  stop_pct: number;
  stop_limit_offset_pct: number;
  max_alert_age_sec: number;
  min_price: number;
  min_usd30_k: number;
  min_slope_pct: number;
  max_slope_pct: number;
  min_c1_slope_pct: number;
  max_spread_pct: number;
  max_red_delta_pct: number;
  paper_only: boolean;
}

export interface AutoT2Status {
  enabled: boolean;
  blocked: AutoBlocked | null;
  blocked_text: string | null;
  window: { start: string; end: string; tz: 'America/New_York'; start_at: string; end_at: string; open: boolean };
  windows: AutoWindowStatus[];
  rule: AutoT2Rule;
  today: {
    date: string;
    strong_t2s: number;
    weak_t2s: number;
    offlist_t2s: number;
    stops: number;
    max_stops: number;
    placed: number;
    trades: number;
    waiting: number;
    held: number;
    pending: number;
    slots_free: number;
  };
  pending: AutoT2Pending[];
}

export interface AutoStatus {
  mode: AutoMode;
  pull_enabled?: boolean;
  blocked: AutoBlocked | null;
  blocked_text: string | null;     // the same in plain words, from the bridge: shown as is
  // "04:00", "05:00" in New York; start_at / end_at are today's instants (ISO), what the page shows
  window: { start: string; end: string; tz: 'America/New_York'; start_at: string; end_at: string; open: boolean };
  // Every range of the day it buys in, each with its own money and today's counts (2026-11-28;
  // missing on a bridge from before the ranges, where `window` is the only one).
  windows?: AutoWindowStatus[];
  rule: AutoRule;
  feed: {
    paired: boolean;
    server: string | null;
    state: AutoFeedState;
    connected_at: string | null;
    last_event_at: string | null;
    error: string | null;
  };
  today: {
    date: string;
    strong_pulls?: number;
    weak_pulls?: number;
    strong_pops: number;
    weak_pops: number;
    stops?: number;
    max_stops?: number;
    placed: number;
    trades: number;
    waiting: number;
    held: number;
    slots_free: number;
  };
  decisions: AutoDecision[];       // today's, newest first, at most 100
  t2?: AutoT2Status | null;
  back: null;
  money: AutoMoneyStatus | null;
}

export interface AutoMoneyStatus {
  cash_usd: number;                // auto.cashUsd; 0 = no limit
  spent_usd: number;               // today's buys that filled, at cost
  held_usd: number;                // positions from an earlier day, at cost
  free_usd: number | null;         // what is left; null with no limit
  check_cash: boolean;             // the settled cash is read from TWS before each buy
  settled_cash: { usd: number | null; error: string | null; at: string } | null;   // the last reading
}

export type AutoAction = 'placed' | 'would_place' | 'skipped' | 'failed';

export interface AutoDecision {
  at: string;                      // ISO, when the bridge decided
  alert_id: string;
  alert_at: string;
  ticker: string;
  stage?: string;
  price: number | null;
  ema?: number | null;
  proj_ema?: number | null;
  c2_close?: number | null;
  slope_pct?: number | null;
  c1_slope_pct?: number | null;
  vol_x: number | null;
  rvol1: number | null;
  mode: AutoMode;
  action: AutoAction;
  reason: string;                  // a code
  text: string;                    // plain words from the bridge: shown as is
  order_id: number | null;
  plan: { trigger?: number | null; ema?: number; proj_ema?: number | null; limit: number; qty: number; take_profit: number | null; stop: number | null; good_until: string | null } | null;
  spread_pct?: number | null;
  delta_pct?: number | null;
}

// Every failure in one shape. `status` is the HTTP status, 0 when the bridge gave no answer;
// `code` is the bridge's slug, or one of ours:
//   unreachable — no answer at all: the bridge is not running, or the browser blocked the call
//   timeout     — no answer in time (after /order the order may still have gone out)
//   bad_url / no_token / bad_token_text — the settings cannot be used, nothing was sent
//   bad_answer  — an answer that is not the bridge's JSON, or not of the shape the page prints from
export class TwsBridgeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'TwsBridgeError';
    this.code = code;
    this.status = status;
  }
}

export interface BridgeFailure {
  message: string;
  code: string;
  status: number;
}

export function toBridgeFailure(err: unknown): BridgeFailure {
  if (err instanceof TwsBridgeError) return { message: err.message, code: err.code, status: err.status };
  return { message: err instanceof Error ? err.message : 'the call to the TWS bridge failed', code: 'unreachable', status: 0 };
}

// The bridge's address as the page may call it: plain http on this computer, nothing else. A URL
// that points anywhere else is refused here, so the token cannot be sent off this machine by a
// mistyped setting. Path, query and user info are dropped.
export function bridgeOrigin(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' || u.username !== '' || u.password !== '') return null;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '[::1]') return null;
    return u.origin;
  } catch {
    return null;
  }
}

// A header value the browser will send: printable ASCII, no spaces (the bridge's token is 64 hex
// characters).
export function tokenSendable(token: string): boolean {
  return /^[\x21-\x7e]+$/.test(token);
}

export function tokenLooksRight(token: string): boolean {
  return /^[0-9a-f]{64}$/i.test(token);
}

const SHORT_MS = 2500;   // status, preview, orders, cancel, halt
const ORDER_MS = 6000;   // /order: the bridge answers within about a second, more when TWS is slow
const EMA_ORDER_MS = 15000;   // /order with ema_len: includes a TWS historical candle read (up to 2 Y daily) before placing
// /chase reads the ask (0.8 s at most) and waits up to a second for TWS's word on the change.
const CHASE_MS = 6000;
// /sell reads the bid and the account's position, may wait for a cancel to be confirmed first
// (1.5 s) and then for TWS's word: several seconds when everything is slow.
const SELL_MS = 8000;

async function call<T>(conn: BridgeConn, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
  const origin = bridgeOrigin(conn.url);
  if (origin == null) {
    throw new TwsBridgeError('The bridge URL must be http://127.0.0.1:<port> (a program on this computer)', 'bad_url', 0);
  }
  if (conn.token === '') throw new TwsBridgeError('No token is set for the TWS bridge', 'no_token', 0);
  if (!tokenSendable(conn.token)) {
    throw new TwsBridgeError('The token has characters that cannot be sent (it is 64 characters, 0-9 and a-f)', 'bad_token_text', 0);
  }

  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  let status = 0;
  let text = '';
  try {
    const headers: Record<string, string> = { 'X-Bridge-Token': conn.token };
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const res = await fetch(`${origin}${path}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',   // the bridge never redirects; whatever does would carry the token along
    });
    status = res.status;
    text = await res.text();
  } catch {
    throw timedOut
      ? new TwsBridgeError(`No answer from the TWS bridge within ${timeoutMs / 1000} s`, 'timeout', 0)
      : new TwsBridgeError('TWS bridge not running, or the browser blocked the call to it', 'unreachable', 0);
  } finally {
    clearTimeout(timer);
  }

  let json: unknown = null;
  try { json = text === '' ? null : JSON.parse(text); } catch { json = null; }
  const obj = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : null;
  if (status >= 200 && status < 300 && obj != null && 'data' in obj) return obj.data as T;
  if (obj != null && typeof obj.error === 'string') {
    throw new TwsBridgeError(obj.error, typeof obj.code === 'string' ? obj.code : 'error', status);
  }
  throw new TwsBridgeError(`Port ${new URL(origin).port || '80'} answered ${status}, but not as the TWS bridge does`, 'bad_answer', status);
}

// The answers the page prints from are checked for their shape first: an answer of another shape
// (another program on that port, another version of the bridge) becomes a `bad_answer` failure
// here, and never a crash in the sidebar.
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v: unknown): boolean => v == null || isNum(v);
function notTheBridge(path: string): TwsBridgeError {
  return new TwsBridgeError(`The answer to ${path} is not the TWS bridge's (another program on that port, or another version)`, 'bad_answer', 200);
}

function isArmedBounce(a: unknown): a is BridgeArmedBounce {
  return isObj(a) && typeof a.arm_id === 'string' && typeof a.ticker === 'string'
    && isNum(a.target) && isNum(a.floor) && isNum(a.max_chase) && typeof a.state === 'string';
}

function asArmedBounce(d: unknown, path: string): BridgeArmedBounce {
  if (isArmedBounce(d)) return d;
  throw notTheBridge(path);
}

function asStatus(d: unknown): BridgeStatus {
  if (isObj(d) && isObj(d.tws) && typeof d.tws.connected === 'boolean' && typeof d.tws.paper === 'boolean' && Array.isArray(d.tws.accounts)
    && typeof d.enabled === 'boolean' && typeof d.halted === 'boolean' && typeof d.paper_only === 'boolean'
    && isObj(d.order) && isNum(d.order.qty) && isNum(d.order.limitOffsetPct) && isNum(d.order.stopPct) && isNum(d.order.takeProfitPct)
    && isObj(d.limits) && isNum(d.limits.maxOrdersPerDay) && isNum(d.limits.maxNotionalUsd)
    && isObj(d.today) && isNum(d.today.orders) && isNum(d.today.filled)) {
    const raw = d as unknown as BridgeStatus;
    return {
      ...raw,
      armed: Array.isArray(d.armed) ? d.armed.filter(isArmedBounce) : [],
    };
  }
  throw notTheBridge('/status');
}

// The stop-entry fields are filled in, so the card can read them: an older bridge (or one of the
// wrong kind) is a buy now.
function asOrder(d: unknown): BridgeOrder {
  if (isObj(d) && isNum(d.order_id) && typeof d.ticker === 'string' && isNum(d.qty) && isNum(d.limit)
    && numOrNull(d.take_profit) && numOrNull(d.stop) && typeof d.status === 'string') {
    return {
      ...(d as unknown as BridgeOrder),
      entry: d.entry === 'stop' ? 'stop' : d.entry === 'limit' ? 'limit' : 'now',
      trigger: isNum(d.trigger) ? d.trigger : null,
      good_until: typeof d.good_until === 'string' ? d.good_until : null,
    };
  }
  throw notTheBridge('/order');
}

function isRecord(o: unknown): o is BridgeOrderRecord {
  return isObj(o) && isNum(o.order_id) && typeof o.ticker === 'string' && typeof o.placed_at === 'string' && typeof o.status === 'string'
    && isObj(o.asked) && isObj(o.sent) && isNum(o.sent.qty) && isNum(o.sent.limit) && numOrNull(o.sent.take_profit) && numOrNull(o.sent.stop)
    && isNum(o.filled_qty) && numOrNull(o.avg_fill_price) && numOrNull(o.slip_pct) && (o.error == null || typeof o.error === 'string');
}
function isLeg(l: unknown): l is BridgeLeg {
  return isObj(l) && isNum(l.order_id) && typeof l.status === 'string' && isNum(l.filled_qty) && numOrNull(l.avg_fill_price);
}
function isExit(e: unknown): e is BridgeExit {
  return isObj(e) && (e.via === 'take_profit' || e.via === 'new_order') && isNum(e.order_id) && isNum(e.qty) && isNum(e.limit)
    && typeof e.status === 'string' && isNum(e.filled_qty) && numOrNull(e.avg_fill_price) && numOrNull(e.exit_pct);
}
// A record with everything the card reads in place: what an older bridge does not send (and
// anything of the wrong kind) becomes "none" — no chases, nothing known to be held, no sell.
function cleanRecord(o: BridgeOrderRecord): BridgeOrderRecord {
  const raw = o as unknown as Obj;
  const legs = isObj(raw.legs) ? raw.legs : {};
  const exit = isExit(raw.exit)
    ? { ...raw.exit, bid: isNum(raw.exit.bid) ? raw.exit.bid : raw.exit.limit, first_limit: isNum(raw.exit.first_limit) ? raw.exit.first_limit : raw.exit.limit, reprices: isNum(raw.exit.reprices) ? raw.exit.reprices : 0 }
    : null;
  return {
    ...o,
    entry: raw.entry === 'stop' ? 'stop' : raw.entry === 'limit' ? 'limit' : 'now',
    sent: {
      ...o.sent,
      first_limit: isNum(o.sent.first_limit) ? o.sent.first_limit : o.sent.limit,
      trigger: isNum(o.sent.trigger) ? o.sent.trigger : null,
      good_until: typeof o.sent.good_until === 'string' ? o.sent.good_until : null,
    },
    chases: isNum(raw.chases) ? raw.chases : 0,
    held_qty: isNum(raw.held_qty) ? raw.held_qty : undefined,
    legs: { take_profit: isLeg(legs.take_profit) ? legs.take_profit : null, stop: isLeg(legs.stop) ? legs.stop : null },
    exit,
    loose_exit: raw.loose_exit === true,
    note: typeof raw.note === 'string' ? raw.note : null,
    source: raw.source === 'auto' ? 'auto' : 'click',
    watch: isWatch(raw.watch)
      ? {
        state: raw.watch.state, since: typeof raw.watch.since === 'string' ? raw.watch.since : '',
        sells: isNum(raw.watch.sells) ? raw.watch.sells : 0,
        last_error: typeof raw.watch.last_error === 'string' && raw.watch.last_error !== '' ? raw.watch.last_error : null,
      }
      : null,
    run: isRun(raw.run) ? { state: raw.run.state, target: raw.run.target, stop: raw.run.stop } : null,
    follow: isFollow(raw.follow) ? raw.follow : null,
  };
}
function isFollow(f: unknown): f is BridgeEmaFollow {
  return isObj(f) && typeof f.active === 'boolean' && isNum(f.ema_len) && typeof f.ema_tf === 'string' && isNum(f.ema) && isNum(f.moves);
}
function isWatch(w: unknown): w is Obj & { state: BridgeExitWatch['state'] } {
  return isObj(w) && (w.state === 'tp_crossed' || w.state === 'stop_due' || w.state === 'eod_exit' || w.state === 'band_exit' || w.state === 'cut');
}
function isRun(x: unknown): x is BridgeRun {
  return isObj(x) && (x.state === 'open' || x.state === 'kept') && isNum(x.target) && isNum(x.stop);
}
function asOrders(d: unknown): BridgeOrderRecord[] {
  if (!Array.isArray(d)) throw notTheBridge('/orders');
  return d.filter(isRecord).map(cleanRecord);
}

const AUTO_MODES = new Set<unknown>(['off', 'watch', 'on']);
const AUTO_ACTIONS = new Set<unknown>(['placed', 'would_place', 'skipped', 'failed']);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const numOr = (v: unknown): number | null => (isNum(v) ? v : null);

// A decision the list can print (its time, ticker, action and text); anything else is dropped.
function asDecision(x: unknown): AutoDecision | null {
  if (!isObj(x) || typeof x.at !== 'string' || typeof x.ticker !== 'string' || !AUTO_ACTIONS.has(x.action) || typeof x.text !== 'string') return null;
  return {
    ...(x as unknown as AutoDecision),
    alert_id: typeof x.alert_id === 'string' ? x.alert_id : '',
    alert_at: typeof x.alert_at === 'string' ? x.alert_at : '',
    price: numOr(x.price), vol_x: numOr(x.vol_x), rvol1: numOr(x.rvol1),
    mode: AUTO_MODES.has(x.mode) ? (x.mode as AutoMode) : 'off',
    reason: typeof x.reason === 'string' ? x.reason : '',
    order_id: numOr(x.order_id),
    plan: isObj(x.plan) ? (x.plan as AutoDecision['plan']) : null,
  };
}

// /auto's answer, with every field the panel prints checked: one of another shape (another
// version of the bridge in the making) is a `bad_answer` failure, never a crash in the panel.
function autoShaped(d: Obj): boolean {
  return AUTO_MODES.has(d.mode) && (d.blocked == null || typeof d.blocked === 'string')
    && isObj(d.window) && typeof d.window.start_at === 'string' && typeof d.window.end_at === 'string' && typeof d.window.open === 'boolean'
    && isObj(d.rule) && typeof d.rule.strong_only === 'boolean'
    && [d.rule.amount_usd, d.rule.budget_usd, d.rule.slots, d.rule.max_trades, d.rule.entry_stop_pct, d.rule.entry_valid_sec,
      d.rule.take_profit_pct, d.rule.stop_pct].every((v) => isNum(v))
    && isObj(d.feed) && typeof d.feed.paired === 'boolean' && typeof d.feed.state === 'string'
    && isObj(d.today) && [d.today.strong_pops, d.today.weak_pops, d.today.trades, d.today.waiting, d.today.held].every((v) => isNum(v))
    && Array.isArray(d.decisions);
}
function asT2(raw: unknown): AutoT2Status | null {
  if (!isObj(raw) || typeof raw.enabled !== 'boolean' || !isObj(raw.window) || !isObj(raw.rule) || !isObj(raw.today)) return null;
  if (typeof raw.window.start_at !== 'string' || typeof raw.window.end_at !== 'string' || typeof raw.window.open !== 'boolean') return null;
  if (![raw.rule.amount_usd, raw.rule.budget_usd, raw.rule.max_trades, raw.rule.entry_valid_sec, raw.rule.take_profit_pct, raw.rule.stop_pct].every(isNum)) return null;
  if (![raw.today.strong_t2s, raw.today.trades, raw.today.waiting, raw.today.held].every(isNum)) return null;
  const pending: AutoT2Pending[] = Array.isArray(raw.pending)
    ? raw.pending.filter((p): p is AutoT2Pending => isObj(p) && typeof p.ticker === 'string' && typeof p.ready_at === 'string')
    : [];
  return {
    ...(raw as unknown as AutoT2Status),
    blocked: (strOrNull(raw.blocked) as AutoBlocked | null),
    blocked_text: typeof raw.blocked_text === 'string' && raw.blocked_text !== '' ? raw.blocked_text : null,
    windows: Array.isArray(raw.windows) ? (raw.windows as AutoWindowStatus[]) : [],
    pending,
  };
}

function asAuto(d: unknown): AutoStatus {
  if (!isObj(d) || !autoShaped(d)) throw notTheBridge('/auto');
  const feed = d.feed as Obj;
  return {
    ...(d as unknown as AutoStatus),
    pull_enabled: typeof d.pull_enabled === 'boolean' ? d.pull_enabled : true,
    blocked: (strOrNull(d.blocked) as AutoBlocked | null),
    blocked_text: typeof d.blocked_text === 'string' && d.blocked_text !== '' ? d.blocked_text : null,
    feed: {
      ...(feed as unknown as AutoStatus['feed']),
      server: strOrNull(feed.server), connected_at: strOrNull(feed.connected_at),
      last_event_at: strOrNull(feed.last_event_at), error: typeof feed.error === 'string' && feed.error !== '' ? feed.error : null,
    },
    decisions: (d.decisions as unknown[]).map(asDecision).filter((x): x is AutoDecision => x != null).slice(0, 100),
    t2: asT2(d.t2),
    back: null,
    money: asMoney(d.money),
  };
}

// /auto's `money`, checked; anything else is null and the panel prints no money line.
function asMoney(m: unknown): AutoMoneyStatus | null {
  if (!isObj(m) || !isNum(m.cash_usd) || !isNum(m.spent_usd) || !isNum(m.held_usd) || typeof m.check_cash !== 'boolean') return null;
  const free = isNum(m.free_usd) ? m.free_usd : null;
  const c = m.settled_cash;
  const settled = isObj(c) && typeof c.at === 'string'
    ? { usd: isNum(c.usd) ? c.usd : null, error: typeof c.error === 'string' ? c.error : null, at: c.at }
    : null;
  return { cash_usd: m.cash_usd, spent_usd: m.spent_usd, held_usd: m.held_usd, free_usd: free, check_cash: m.check_cash, settled_cash: settled };
}

function asChase(d: unknown): BridgeChase {
  if (isObj(d) && isNum(d.order_id) && isNum(d.limit) && typeof d.status === 'string') return d as unknown as BridgeChase;
  throw notTheBridge('/chase');
}

function asSell(d: unknown): BridgeSell {
  if (isObj(d) && isNum(d.order_id) && isNum(d.qty) && isNum(d.limit) && typeof d.status === 'string') return d as unknown as BridgeSell;
  throw notTheBridge('/sell');
}

function asStop(d: unknown): BridgeStop {
  if (isObj(d) && isNum(d.order_id) && isNum(d.stop) && isNum(d.stop_limit) && typeof d.status === 'string') return d as unknown as BridgeStop;
  throw notTheBridge('/stop');
}

function asTarget(d: unknown): BridgeTarget {
  if (isObj(d) && isNum(d.order_id) && (d.take_profit == null || isNum(d.take_profit)) && typeof d.status === 'string') return d as unknown as BridgeTarget;
  throw notTheBridge('/target');
}

export const twsBridge = {
  status: async (conn: BridgeConn) => asStatus(await call<unknown>(conn, 'GET', '/status', undefined, SHORT_MS)),
  // The order /order would send right now, or the error it would give. Sends nothing.
  preview: (conn: BridgeConn, req: BridgeOrderRequest) =>
    call<BridgePreview>(conn, 'POST', '/preview', req, req.ema_len != null ? EMA_ORDER_MS : SHORT_MS),
  // Places the bracket: one call = one order. Never retried by this client. An answer that
  // cannot be read (`bad_answer` with a 2xx status) leaves the outcome unknown, like a timeout.
  order: async (conn: BridgeConn, req: BridgeOrderRequest) =>
    asOrder(await call<unknown>(conn, 'POST', '/order', req, req.ema_len != null ? EMA_ORDER_MS : ORDER_MS)),
  arm: async (conn: BridgeConn, req: BridgeArmRequest) =>
    asArmedBounce(await call<unknown>(conn, 'POST', '/arm', req, req.ema_len != null ? EMA_ORDER_MS : ORDER_MS), '/arm'),
  disarm: async (conn: BridgeConn, armId: string) =>
    asArmedBounce(await call<unknown>(conn, 'POST', '/disarm', { arm_id: armId }, SHORT_MS), '/disarm'),
  orders: async (conn: BridgeConn) => asOrders(await call<unknown>(conn, 'GET', '/orders', undefined, SHORT_MS)),
  cancel: (conn: BridgeConn, orderId: number) =>
    call<{ order_id: number; status: string }>(conn, 'POST', '/cancel', { order_id: orderId }, SHORT_MS),
  // Moves a working buy up to the live ask + offset, and its exits with it: one call = one move.
  // The page sends the order's id and nothing else; the bridge reads the ask itself.
  chase: async (conn: BridgeConn, orderId: number) => asChase(await call<unknown>(conn, 'POST', '/chase', { order_id: orderId }, CHASE_MS)),
  // Sells what that order still holds (or `pct`% of it) just under the live bid — or at an
  // explicit manual `limitPrice` when provided (works even if TWS market data is down).
  sell: async (conn: BridgeConn, orderId: number, pct?: number, limitPrice?: number) => {
    const body: Record<string, unknown> = { order_id: orderId };
    if (pct != null && pct < 100) body.pct = pct;
    if (limitPrice != null && limitPrice > 0) body.limit_price = limitPrice;
    return asSell(await call<unknown>(conn, 'POST', '/sell', body, SELL_MS));
  },
  // Moves (or places when no exits are open) the stop-loss of a held order: breakeven, price, %, or live TWS EMA.
  stop: async (conn: BridgeConn, req: BridgeStopRequest) =>
    asStop(await call<unknown>(conn, 'POST', '/stop', req, 'ema_len' in req ? EMA_ORDER_MS : SELL_MS)),
  // Moves or removes (`cancel: true`) the take-profit leg of a held order.
  target: async (conn: BridgeConn, req: BridgeTargetRequest) =>
    asTarget(await call<unknown>(conn, 'POST', '/target', req, SELL_MS)),
  // Sets, updates, or cancels (`null`) the EOD auto-flatten schedule on a working or held order.
  setEod: (conn: BridgeConn, orderId: number, eodExit: string | null) =>
    call<{ order_id: number; eod_exit: string | null; eod_exit_at: string | null }>(conn, 'POST', '/eod', { order_id: orderId, eod_exit: eodExit }, SHORT_MS),
  halt: (conn: BridgeConn, halted: boolean) => call<{ halted: boolean }>(conn, 'POST', '/halt', { halted }, SHORT_MS),
};

// The automation's state: its mode, why it would place nothing now, its rule, the alert stream
// and today's decisions. An older bridge answers 404 `not_found` (bridgeAutoMissing).
export async function bridgeGetAuto(conn: BridgeConn): Promise<AutoStatus> {
  return asAuto(await call<unknown>(conn, 'GET', '/auto', undefined, SHORT_MS));
}

// Switches it: off, watch only (decides and logs, places nothing) or on. Answers the new state.
export async function bridgeSetAutoMode(conn: BridgeConn, mode: AutoMode): Promise<AutoStatus> {
  return asAuto(await call<unknown>(conn, 'POST', '/auto', { mode }, SHORT_MS));
}

// Links the bridge to the server's alert stream: the server's address (the page's own origin)
// and the token the server just gave. The token is in this one call's body and nowhere else;
// the errors thrown here never carry it. The bridge may check it against the server first, so
// it gets longer than the short calls.
const FEED_MS = 6000;
export async function bridgePairFeed(conn: BridgeConn, link: { server: string; token: string }): Promise<{ paired: true; server: string }> {
  const d = await call<unknown>(conn, 'POST', '/auto/feed', { server: link.server, token: link.token }, FEED_MS);
  if (isObj(d) && d.paired === true) return { paired: true, server: typeof d.server === 'string' ? d.server : link.server };
  throw notTheBridge('/auto/feed');
}

// An older bridge, without the automation: it has no /auto.
export function bridgeAutoMissing(f: BridgeFailure): boolean {
  return f.code === 'not_found' || f.status === 404;
}

// ---------------------------------------------------------------- what the page prints

// Statuses after which the buy can no longer fill (the bridge's own list).
const DONE = new Set(['Filled', 'Cancelled', 'ApiCancelled', 'Inactive']);
export function bridgeOrderDone(status: string): boolean {
  return DONE.has(status);
}

// Prices as the bridge writes them: cents from $1 up, hundredths of a cent below.
export function bridgePx(p: number): string {
  return p >= 1 ? p.toFixed(2) : p.toFixed(4);
}

// A price to the nearest US tick ($0.01 from $1 up, $0.0001 below), as the bridge rounds it
// (roundNearest in tools/tws-bridge/src/order.ts, its nudges against binary floating point included).
function nearestTick(raw: number): number {
  const scale = raw >= 1 - 1e-9 ? 100 : 10000;
  return Math.round(raw * scale + 1e-6) / scale;
}

// The buy limit the bridge works out from an alert's price (its roundNearest): the price plus
// limitOffsetPct, to the nearest US tick ($0.01 from $1 up, $0.0001 below).
export function bridgeLimit(alertPrice: number, limitOffsetPct: number): number {
  return nearestTick(alertPrice * (1 + limitOffsetPct / 100));
}

// The trigger of a stop entry, as the bridge works it out (its planOrder): the alert's price plus
// entryStopPct, to the nearest tick — the same sum and the same rounding, so the button shows the
// price the bridge will send. Null when there is no stop entry to offer: entryStopPct is 0, or
// missing (an older bridge), or the trigger rounds onto the alert's price (which the bridge
// refuses, `bad_prices`).
export function bridgeStopTrigger(order: Pick<BridgeOrderSettings, 'entryStopPct'>, alertPrice: number): number | null {
  const pct = order.entryStopPct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return null;
  const trigger = nearestTick(alertPrice * (1 + pct / 100));
  return trigger > alertPrice + 1e-9 ? trigger : null;
}

// The resting limit price for `entry: "limit"` (e.g. PULL @ 20 EMA): limitPrice + entryLimitOffsetPct.
// Null when an older bridge does not advertise `entryLimitOffsetPct` in /status.
export function bridgeLevelLimit(order: Pick<BridgeOrderSettings, 'entryLimitOffsetPct'>, limitPrice: number): number | null {
  const pct = order.entryLimitOffsetPct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || !(limitPrice > 0)) return null;
  const limit = nearestTick(limitPrice * (1 + pct / 100));
  return limit > 0 ? limit : null;
}

// What the second button carries (the stop entry), from /status's order settings:
//   "100 if ≥ 0.3744 (+5%)"    sized in shares
//   "$400 if ≥ 0.3744 (+5%)"   sized in dollars: the shares are worked out by the bridge at the
//                              click, at the order's limit (the trigger + entryStopLimitPct), and
//                              the waiting line then says how many
// Always the trigger: a stop entry is priced from the alert's price, whatever priceFrom says.
// Null when there is no stop entry to offer (bridgeStopTrigger).
// 2026-12-09, the operator going back to trading by hand ("I think we should improve buy/sell buttons": bigger,
// on a row of their own, shorter labels): a button's two texts, what stands on it and the small line under it.
// "Buy $400" over "ask +1%"; "Buy if ≥ 1.40" over "$400 · +5% over the alert".
// The same afternoon ("maybe we remove the label from buttons and place them before the minutes"): `short`, what stands
// on a card's button now that it sits in the card's head row with no line under it: "Buy", "≥ 1.40". Here it is the
// part after the word ("" for the plain buy); the hook puts the word before it.
export interface BridgeButtonText { main: string; detail: string; short: string }
function bridgeSize(order: BridgeOrderSettings): string {
  return order.amountUsd != null && order.amountUsd > 0 ? bridgeUsd(order.amountUsd) : String(order.qty);
}
function effectiveQuickSize(order: BridgeOrderSettings, amountUsd?: number | null): string {
  if (amountUsd != null && amountUsd > 0) return bridgeUsd(amountUsd);
  return bridgeSize(order);
}
export function bridgeBuyText(order: BridgeOrderSettings, alertPrice: number): BridgeButtonText {
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  if (order.priceFrom === 'ask') return { main: bridgeSize(order), detail: `ask +${order.limitOffsetPct}%`, short: '' };
  const limit = bridgeLimit(alertPrice, order.limitOffsetPct);
  return { main: bridgeSize(order), detail: usd != null ? `≈ ${bridgeSharesFor(usd, limit)} @ ${bridgePx(limit)}` : `@ ${bridgePx(limit)}`, short: '' };
}
export function bridgeStopText(order: BridgeOrderSettings, alertPrice: number): BridgeButtonText | null {
  const trigger = bridgeStopTrigger(order, alertPrice);
  if (trigger == null) return null;
  return { main: `if ≥ ${bridgePx(trigger)}`, detail: `${bridgeSize(order)} · +${order.entryStopPct ?? 0}% over the alert`, short: `≥ ${bridgePx(trigger)}` };
}
// v72 (2026-12-22): a by-hand 2T's level is not an EMA but halfway between the price and the projected EMA ("½ 0.7527").
export type BridgeLevel = 'ema' | 'half';
export function bridgeLimitText(order: BridgeOrderSettings, limitPrice: number, level: BridgeLevel = 'ema'): BridgeButtonText | null {
  const limit = bridgeLevelLimit(order, limitPrice);
  if (limit == null) return null;
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  const shares = usd != null ? `≈ ${bridgeSharesFor(usd, limit)} · ` : '';
  const validMin = order.entryLimitValidSec != null ? ` · ${Math.round(order.entryLimitValidSec / 60)}m GTD` : '';
  const word = level === 'half' ? `½ ${bridgePx(limit)}` : `@ ${bridgePx(limit)}`;
  const where = level === 'half' ? 'halfway to the projected EMA' : 'EMA';
  const exits = level === 'half' ? ` · TP +${order.takeProfitPct}% / SL −${order.stopPct}%` : '';
  return {
    main: word,
    detail: `${bridgeSize(order)} · ${shares}${where} +${order.entryLimitOffsetPct ?? 0}%${validMin}${exits}`,
    short: word,
  };
}
export function bridgeQuickText(order: BridgeOrderSettings): BridgeButtonText {
  return { main: bridgeSize(order), detail: `ask +${order.quickLimitOffsetPct ?? order.limitOffsetPct}%`, short: '' };
}
export function bridgeQuickStopText(order: BridgeOrderSettings): BridgeButtonText | null {
  const pct = order.entryStopPct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return null;
  return { main: `if ≥ ask +${pct}%`, detail: bridgeSize(order), short: `≥ ask +${pct}%` };
}
export function bridgeQuickEmaValidMin(order: BridgeOrderSettings, params: BridgeEmaParams, bridgeScalesByTf = true): number | null {
  if (params.validMin != null) return params.validMin;
  const baseMin = order.entryLimitValidSec != null ? Math.round(order.entryLimitValidSec / 60) : 10;
  if (!bridgeScalesByTf) return order.entryLimitValidSec != null ? baseMin : null;
  return Math.max(baseMin, BRIDGE_EMA_TF_DEFAULT_MIN[params.emaTf]);
}

function fmtGtdMin(min: number): string {
  if (min >= 1440 && min % 1440 === 0) return `${min / 1440}d GTD`;
  return min >= 60 && min % 60 === 0 ? `${min / 60}h GTD` : `${min}m GTD`;
}

export function bridgeQuickEmaText(order: BridgeOrderSettings, params: BridgeEmaParams, bridgeScalesByTf = true): BridgeButtonText {
  const offset = params.offsetPct > 0 ? ` +${params.offsetPct}%` : '';
  const tp = params.takeProfitPct > 0 ? `TP +${params.takeProfitPct}%` : 'no TP';
  const sl = params.stopPct > 0 ? `SL −${params.stopPct}%` : 'no SL';
  const min = bridgeQuickEmaValidMin(order, params, bridgeScalesByTf);
  const validMin = min != null ? ` · ${fmtGtdMin(min)}` : '';
  const follow = params.followEma ? ' · follow ↑' : '';
  const eod = params.eodExit ? ` · EOD ${params.eodExit}` : '';
  const bp = params.bouncePct ?? 2;
  const ap = params.maxDipPct ?? 5;
  const mp = params.maxPullbackPct ?? 20;
  const cs = params.confirmSec ?? 15;
  const recl = params.reclaimTarget !== false ? ' & ≥lvl' : '';
  const hold = cs > 0 ? ` · ${cs}s` : '';
  const maxDrop = mp > 0 ? ` · max −${mp}%` : '';
  const bounce = params.confirmBounce ? `touch → +${bp}%${recl}${hold} · abort −${ap}%${maxDrop} · ` : '';
  const kind = params.projectEma ? `Proj EMA${params.emaLen}` : `EMA${params.emaLen}`;
  return {
    main: `${effectiveQuickSize(order, params.amountUsd)} @ ${bridgeTfLabel(params.emaTf)} ${kind}${offset}`,
    detail: `${bounce}${tp} · ${sl}${validMin}${eod}${follow}`,
    short: `@ ${kind}${offset}`,
  };
}

export function bridgeQuickBuyText(order: BridgeOrderSettings, params: BridgeQuickBuyParams): BridgeButtonText {
  const size = effectiveQuickSize(order, params.amountUsd);
  const tp = params.takeProfitPct > 0 ? `TP +${params.takeProfitPct}%` : 'no TP';
  const sl = params.stopPct > 0 ? `SL −${params.stopPct}%` : 'no SL';
  if (params.customPrice != null && params.customPrice > 0) {
    const px = bridgePx(params.customPrice);
    const validMin = params.validMin != null
      ? params.validMin
      : order.entryLimitValidSec != null ? Math.round(order.entryLimitValidSec / 60) : 10;
    const gtd = fmtGtdMin(validMin);
    if (params.confirmBounce) {
      const bp = params.bouncePct ?? 2;
      const ap = params.maxDipPct ?? 5;
      const mp = params.maxPullbackPct ?? 20;
      const cs = params.confirmSec ?? 15;
      const recl = params.reclaimTarget !== false ? ' & ≥lvl' : '';
      const hold = cs > 0 ? ` · ${cs}s` : '';
      const maxDrop = mp > 0 ? ` · max −${mp}%` : '';
      return {
        main: `${size} @ ${px}`,
        detail: `touch ≤ ${px} → +${bp}%${recl}${hold} · abort −${ap}%${maxDrop} · ${tp} · ${sl} · ${gtd}`,
        short: `@ ${px}`,
      };
    }
    return {
      main: `${size} @ ${px}`,
      detail: `resting limit · ${tp} · ${sl} · ${gtd}`,
      short: `@ ${px}`,
    };
  }
  const spr = params.maxSpreadPct > 0 ? ` · spr ≤ ${params.maxSpreadPct}%` : '';
  return {
    main: size,
    detail: `ask +${params.limitOffsetPct}%${spr} · ${tp} · ${sl}`,
    short: '',
  };
}

export function bridgeQuickArmRequest(ticker: string, params: BridgeEmaParams, includeAmountUsd = true): BridgeArmRequest {
  return {
    ...bridgeQuickEmaRequest(ticker, params, includeAmountUsd),
    bounce_pct: params.bouncePct ?? 2,
    max_dip_pct: params.maxDipPct ?? 5,
    max_pullback_pct: params.maxPullbackPct ?? 20,
    confirm_sec: params.confirmSec ?? 15,
    reclaim_target: params.reclaimTarget !== false,
  };
}

export function bridgeArmedText(a: BridgeArmedBounce): string {
  const until = untilClockOf(a.good_until);
  const liveQuote = a.last != null
    ? `now ${bridgePx(a.last)}`
    : a.last_tick_at != null && a.ask != null
      ? `ask ${bridgePx(a.ask)}`
      : null;
  const rawTf = a.ema_tf ?? a.follow?.ema_tf ?? null;
  const emaLen = a.ema_len ?? a.follow?.ema_len ?? null;
  const proj = a.project_ema ?? a.follow?.project_ema ?? false;
  const emaTag = rawTf != null
    ? (emaLen != null ? ` (${bridgeTfLabel(rawTf)} ${proj ? 'Proj ' : ''}EMA${emaLen})` : ` (${bridgeTfLabel(rawTf)})`)
    : '';
  if (a.state === 'waiting') {
    const parts = [`armed @ ${bridgePx(a.target)}${emaTag}`, 'waiting for touch', `abort < ${bridgePx(a.floor)}`];
    if (a.max_pullback_pct != null && a.max_pullback_pct > 0) parts.push(`max drop −${a.max_pullback_pct}%`);
    if (a.confirm_sec != null && a.confirm_sec > 0) parts.push(`hold ${a.confirm_sec}s`);
    if (a.eod_exit) parts.push(`EOD ${a.eod_exit} ET`);
    if (a.follow != null) parts.push(a.follow.moves > 0 ? `follow ↑ (${a.follow.moves}×)` : 'follow ↑');
    if (liveQuote != null) parts.push(liveQuote);
    if (until != null) parts.push(`until ${until}`);
    return parts.join(' · ');
  }
  if (a.state === 'touched') {
    const holdTxt = a.confirm_sec != null && a.confirm_sec > 0
      ? (a.confirming_since != null ? ` · confirming (${a.confirm_sec}s)` : ` · hold ${a.confirm_sec}s`)
      : '';
    const parts = [
      `touched low ${bridgePx(a.dip_low ?? a.target)}${emaTag}`,
      (a.trigger_price != null ? `buys ≥ ${bridgePx(a.trigger_price)} (+${a.bounce_pct}%)` : `waiting +${a.bounce_pct}%`) + holdTxt,
      `abort < ${bridgePx(a.floor)}`,
    ];
    if (liveQuote != null) parts.push(liveQuote);
    if (until != null) parts.push(`until ${until}`);
    return parts.join(' · ');
  }
  if (a.state === 'triggering') return a.reason ?? `bounce confirmed @ ${bridgePx(a.target)} · sending order…`;
  if (a.state === 'triggered') return a.reason ?? `bounce confirmed → order #${a.order_id ?? '?'}`;
  return a.reason ?? `${a.state} @ ${bridgePx(a.target)}${emaTag}`;
}

export function bridgeStopNumbers(order: BridgeOrderSettings, alertPrice: number): string | null {
  const trigger = bridgeStopTrigger(order, alertPrice);
  if (trigger == null) return null;
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  return `${usd != null ? bridgeUsd(usd) : order.qty} if ≥ ${bridgePx(trigger)} (+${order.entryStopPct ?? 0}%)`;
}

// A time on the operator's clock (Asia/Tashkent, like every time on the 📐 sidebar), to the
// second: "15:06:30". A stop entry ends on a whole second.
const OPERATOR_TZ = 'Asia/Tashkent';
function operatorClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', {
    timeZone: OPERATOR_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}
function operatorDayKey(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: OPERATOR_TZ });
}
// "until 15:06:30" for same-day GTD, or "until 30 Dec 15:06" for multi-day (1d / 3d) GTD.
function untilClockOf(iso: string | null | undefined): string | null {
  const ms = iso != null ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  if (operatorDayKey(ms) === operatorDayKey(Date.now())) return operatorClock(ms);
  return new Date(ms).toLocaleString('en-GB', {
    timeZone: OPERATOR_TZ, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}
// "until 15:06:30" and the like, from an ISO time; null when there is none to read.
function clockOf(iso: string | null | undefined): string | null {
  const ms = iso != null ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? operatorClock(ms) : null;
}

// An ISO time from the bridge on the operator's clock: "15:06:30", or "15:06" with
// `seconds` false (the automation's hour). Null when there is none to read.
export function bridgeClock(iso: string | null | undefined, seconds = true): string | null {
  if (seconds) return clockOf(iso);
  const ms = iso != null ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: OPERATOR_TZ, hour: '2-digit', minute: '2-digit', hour12: false })
    : null;
}

// Dollars as the bridge writes them, without needless cents: "$400", "$412.50".
export function bridgeUsd(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

// The shares a dollar-sized buy gets at a limit: as many whole shares as the amount pays for,
// rounded down, so the order never costs more (the bridge's planOrder, its 1e-9 guard included).
export function bridgeSharesFor(amountUsd: number, limit: number): number {
  return Math.floor(amountUsd / limit + 1e-9);
}

// What the Buy button carries, from /status's order settings:
//   "100 @ 0.5858"          sized in shares, the limit from the alert's price
//   "$400 ≈ 929 @ 0.4302"   sized in dollars (order.amountUsd above 0): the shares are the amount ÷
//                           the rounded limit, rounded down — the bridge's rule
//   "100 @ ask +1%" / "$400 @ ask +1%"   with the bridge's priceFrom on "ask": the limit, and with
//                           it the share count, is only known at the click
// After the click the card prints the bridge's own numbers.
export function bridgeBuyNumbers(order: BridgeOrderSettings, alertPrice: number): string {
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  if (order.priceFrom === 'ask') return `${usd != null ? bridgeUsd(usd) : order.qty} @ ask +${order.limitOffsetPct}%`;
  const limit = bridgeLimit(alertPrice, order.limitOffsetPct);
  if (usd != null) return `${bridgeUsd(usd)} ≈ ${bridgeSharesFor(usd, limit)} @ ${bridgePx(limit)}`;
  return `${order.qty} @ ${bridgePx(limit)}`;
}

// The quick-order strip (2026-12-07): the bracket of a click for the ticker selected on the page,
// with no alert behind it. No price is known before the click: the bridge reads TWS's live ask
// then, so the buttons carry the rule, not a price: "$400 @ ask +1%" and "$400 if ≥ ask +5%" (null
// when the bridge offers no stop entry).
export function bridgeQuickNumbers(order: BridgeOrderSettings): string {
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  return `${usd != null ? bridgeUsd(usd) : order.qty} @ ask +${order.limitOffsetPct}%`;
}
export function bridgeQuickStopNumbers(order: BridgeOrderSettings): string | null {
  const pct = order.entryStopPct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return null;
  const usd = order.amountUsd != null && order.amountUsd > 0 ? order.amountUsd : null;
  return `${usd != null ? bridgeUsd(usd) : order.qty} if ≥ ask +${pct}%`;
}
// Its /order body: the ticker and the word that it is a quick order; nothing of an alert.
export function bridgeQuickRequest(ticker: string, entry: BridgeEntry): BridgeOrderRequest {
  const req: BridgeOrderRequest = { ticker: ticker.toUpperCase(), quick: true, stage: 'manual' };
  if (entry === 'stop') req.entry = 'stop';
  return req;
}

// Quick EMA resting limit order: asks the bridge to compute the live TWS EMA and place a GTD limit bracket.
export function bridgeQuickEmaRequest(ticker: string, params: BridgeEmaParams, includeAmountUsd = true): BridgeOrderRequest {
  return {
    ticker: ticker.toUpperCase(),
    quick: true,
    entry: 'limit',
    stage: 'manual_ema',
    ema_len: params.emaLen,
    ema_tf: params.emaTf,
    ema_offset_pct: params.offsetPct,
    take_profit_pct: params.takeProfitPct,
    stop_pct: params.stopPct,
    ...(includeAmountUsd && params.amountUsd != null ? { amount_usd: params.amountUsd } : {}),
    ...(params.followEma ? { follow_ema: true } : {}),
    ...(params.projectEma ? { project_ema: true } : {}),
    ...(params.validMin != null ? { valid_sec: Math.round(params.validMin * 60) } : {}),
    ...(params.eodExit ? { eod_exit: params.eodExit } : {}),
  };
}

// Upgraded quick buy: instant ask +% (with custom $, TP%, SL%, ask offset, max spread guard) or
// custom exact resting limit @ $ (with custom $, TP%, SL%, GTD).
export function bridgeQuickBuyRequest(ticker: string, params: BridgeQuickBuyParams): BridgeOrderRequest {
  if (params.customPrice != null && params.customPrice > 0) {
    return {
      ticker: ticker.toUpperCase(),
      quick: true,
      entry: 'limit',
      stage: 'manual_limit',
      limit_price: params.customPrice,
      take_profit_pct: params.takeProfitPct,
      stop_pct: params.stopPct,
      ...(params.amountUsd != null ? { amount_usd: params.amountUsd } : {}),
      ...(params.validMin != null ? { valid_sec: Math.round(params.validMin * 60) } : {}),
      ...(params.eodExit ? { eod_exit: params.eodExit } : {}),
    };
  }
  return {
    ticker: ticker.toUpperCase(),
    quick: true,
    stage: 'manual',
    limit_offset_pct: params.limitOffsetPct,
    take_profit_pct: params.takeProfitPct,
    stop_pct: params.stopPct,
    ...(params.amountUsd != null ? { amount_usd: params.amountUsd } : {}),
    ...(params.maxSpreadPct > 0 ? { max_spread_pct: params.maxSpreadPct } : {}),
  };
}

export function bridgeQuickBuyArmRequest(ticker: string, params: BridgeQuickBuyParams): BridgeArmRequest {
  return {
    ...bridgeQuickBuyRequest(ticker, params),
    bounce_pct: params.bouncePct ?? 2,
    max_dip_pct: params.maxDipPct ?? 5,
    max_pullback_pct: params.maxPullbackPct ?? 20,
    confirm_sec: params.confirmSec ?? 15,
    reclaim_target: params.reclaimTarget !== false,
  };
}

// The body of /order for one alert row, or null when the row has no usable price. `alert_price`
// and `alert_stop` must be JSON numbers.
export function bridgeOrderRequest(row: {
  ticker: string; price: unknown; stop?: unknown; stage?: string | null; at?: number | null; id?: string | null;
}): BridgeOrderRequest | null {
  const price = typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0 ? row.price : null;
  if (price == null) return null;
  const req: BridgeOrderRequest = { ticker: row.ticker.toUpperCase(), alert_price: price };
  if (typeof row.stop === 'number' && Number.isFinite(row.stop) && row.stop > 0) req.alert_stop = row.stop;
  if (row.stage) req.stage = row.stage.slice(0, 40);
  if (row.at != null && Number.isFinite(row.at)) req.alert_at = new Date(row.at).toISOString();
  if (row.id && row.id.length <= 80) req.alert_id = row.id;
  return req;
}

function signedPct(p: number): string {
  return `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(1)}%`;
}

// "929 @ 0.4410 (moved 2×, first 0.4302) · take-profit 0.4851 · stop 0.4190" — the bracket as TWS
// has it, with how often a chase moved the buy and where it started.
function bracketText(
  o: { qty: number; limit: number; take_profit: number | null; stop: number | null },
  moved?: { chases: number; first: number },
): string {
  const was = moved != null && moved.chases > 0 ? ` (moved ${moved.chases}×, first ${bridgePx(moved.first)})` : '';
  const parts = [`${o.qty} @ ${bridgePx(o.limit)}${was}`];
  if (o.take_profit != null) parts.push(`take-profit ${bridgePx(o.take_profit)}`);
  if (o.stop != null) parts.push(`stop ${bridgePx(o.stop)}`);
  return parts.join(' · ');
}

// A stop entry that waits for its trigger: "waiting: buy 1069 if the price reaches 0.3744 (limit
// 0.3782) · until 15:06:30 · take-profit 0.4118 · stop 0.3557" — the time IB cancels it if it has
// not filled, on the operator's clock.
function waitingText(o: {
  qty: number; limit: number; trigger: number; good_until?: string | null; take_profit: number | null; stop: number | null;
}): string {
  const parts = [`waiting: buy ${o.qty} if the price reaches ${bridgePx(o.trigger)} (limit ${bridgePx(o.limit)})`];
  const until = untilClockOf(o.good_until);
  if (until != null) parts.push(`until ${until}`);
  if (o.take_profit != null) parts.push(`take-profit ${bridgePx(o.take_profit)}`);
  if (o.stop != null) parts.push(`stop ${bridgePx(o.stop)}`);
  return parts.join(' · ');
}

function waitingLimitText(o: {
  qty: number; limit: number; good_until?: string | null; take_profit: number | null; stop: number | null;
}): string {
  const parts = [`waiting: limit buy ${o.qty} @ ${bridgePx(o.limit)}`];
  const until = untilClockOf(o.good_until);
  if (until != null) parts.push(`until ${until}`);
  if (o.take_profit != null) parts.push(`take-profit ${bridgePx(o.take_profit)}`);
  if (o.stop != null) parts.push(`stop ${bridgePx(o.stop)}`);
  return parts.join(' · ');
}

// The answer of /order, before /orders has reported on it.
export function bridgeSentText(o: BridgeOrder): string {
  if (o.entry === 'stop' && o.trigger != null) return waitingText({ ...o, trigger: o.trigger });
  if (o.entry === 'limit') return waitingLimitText(o);
  return `sent: ${bracketText(o)}`;
}

// A timed entry (stop or resting limit) that IB cancelled at its time with nothing filled.
function bridgeOrderExpired(o: BridgeOrderRecord): boolean {
  return (o.entry === 'stop' || o.entry === 'limit') && bridgeOrderDone(o.status) && o.filled_qty === 0 && /^expired unfilled\b/.test(o.note ?? '');
}

// A buy that can still be cancelled: not done, and not already being cancelled.
export function bridgeOrderCancellable(o: { status: string }): boolean {
  return !bridgeOrderDone(o.status) && o.status !== 'PendingCancel';
}

// One order as a card shows it: its line, and what can be asked of it now.
export interface BridgeOrderView {
  // The line (see bridgeOrderView for every form it takes).
  text: string;
  // working (still to fill, or selling) · filled (holds shares) · done (nothing held, nothing working)
  tone: 'working' | 'filled' | 'done';
  // TWS's last word against the order: what stopped it or a leg, or refused a change to one. It
  // can stand on an order that is still working (a refused chase or sell move), so it is shown
  // beside the line and takes no button away.
  error: string | null;
  // The bridge's or TWS's last notice, while the buy is working or a sell is (at first: why the
  // price came from the alert when the ask was asked for). Not on an order that just holds its
  // shares: by then it is old news, and the line is long enough.
  note: string | null;
  // An exit leg is still working on a position that is closed; the bridge is cancelling it.
  loose: boolean;
  // Cancel the buy ("Cancel"), or what has not filled of it ("Cancel the rest"); null = nothing to cancel.
  cancel: 'Cancel' | 'Cancel the rest' | null;
  // A working buy with something left to fill and chases left (order.maxChases; 0 = no Chase).
  // Never a stop entry: the bridge does not chase one (`not_chaseable`).
  chase: boolean;
  // Shares held: "Sell", "Sell 40" (not all of the order: a part fill, or part already sold), and
  // "Sell lower" while a sell is working. `lower` tells the two kinds of click apart.
  sell: { label: string; lower: boolean } | null;
  // The bridge's automation placed it (2026-11-28): the line gets a small "auto" tag. Its
  // buttons are a clicked order's.
  auto: boolean;
  // The automation's exit watch while the order still holds shares: "take-profit crossed, selling
  // at the bid" / "stop due, selling at the bid", and its last error if it has one.
  watch: { text: string; error: string | null } | null;
  // Auto-follow EMA status while a resting buy waits (or if stopped by notional cap).
  follow: string | null;
  // Live position-management state for held orders (partial sell, SL/TP moves). Null when nothing is held.
  manage: {
    heldQty: number;
    entryPrice: number;
    hasTp: boolean;
    hasStop: boolean;
    tpPrice: number | null;
    stopPrice: number | null;
    exitWorking: boolean;
  } | null;
}

// The line of one order:
//   working buy          "sent: 929 @ 0.4410 (moved 2×, first 0.4302) · take-profit 0.4851 · stop 0.4190"
//   stop entry, waiting  "waiting: buy 1069 if the price reaches 0.3744 (limit 0.3782) · until 15:06:30 · take-profit 0.4118 · stop 0.3557"
//   stop entry, expired  "expired unfilled at 15:06:30" (IB cancelled it at its time, nothing filled)
//   stop entry, filled   as any fill, with its trigger: "filled 1069 @ 0.3749 (+5.1% vs the alert, triggered at 0.3744) · holding …"
//   part filled, working "filled 40 of 100 @ 2.52 (+0.8% vs the alert) · 60 still working at 2.53"
//   being cancelled      "cancelling…" / "cancelling the rest… · filled 40 of 100 @ 2.52 (+0.8% vs the alert)"
//   filled, held         "filled 929 @ 0.4301 (+1.0% vs the alert) · holding 929 · take-profit 0.4731 · stop 0.4086"
//                        ("… · holding 929 · no exit order working" when neither exit is left in TWS)
//   filled, closed by an exit of its own
//                        "filled 929 @ 0.4301 (…) · take-profit filled 929 @ 0.4731 (+10.0% vs the buy)" / "… · stop filled …"
//   cancelled            "cancelled" / "cancelled · 40 of 100 filled @ 2.52 (+0.8% vs the alert) · holding 40 · …"
//   other final statuses in TWS's words ("Inactive")
//   Sell clicked         "bought 929 @ 0.4301 · selling 929 @ 0.4020 (bid 0.4102)"
//                        "… · selling 929 @ 0.3950 (bid 0.4031, moved 1×, first 0.4020) · sold 400 @ 0.4050 (−5.8% vs the buy), 529 left"
//   sold                 "bought 929 @ 0.4301 · sold 929 @ 0.4101 (−4.7% vs the buy)"
//   part sold, sell over "bought 929 @ 0.4301 · sold 400 of 929 @ 0.4050 (−5.8% vs the buy) · 529 still held"
//   a sell that sold nothing  "… · the sell did not go through (Cancelled)" after the holding line
// `settings` are /status's order settings (for maxChases); null = not known, so no Chase.
export function bridgeOrderView(o: BridgeOrderRecord, settings: Pick<BridgeOrderSettings, 'maxChases'> | null): BridgeOrderView {
  const qty = o.sent.qty;
  const filled = o.filled_qty;
  const avg = o.avg_fill_price;
  const done = bridgeOrderDone(o.status);
  const cancelling = o.status === 'PendingCancel';
  const held = o.held_qty ?? 0;
  const knowsHeld = o.held_qty != null;
  const exit = o.exit ?? null;
  const exitWorking = exit != null && !bridgeOrderDone(exit.status);
  const chases = o.chases ?? 0;
  const tp = o.legs.take_profit;
  const st = o.legs.stop;
  const alive = (l: BridgeLeg | null) => l != null && !bridgeOrderDone(l.status);
  const vsBuy = (p: number | null) => (p != null && avg != null && avg > 0 ? ` (${signedPct((p / avg - 1) * 100)} vs the buy)` : '');
  // A stop entry (a buy that waited above the alert's price), or a resting limit entry (at a chart level).
  const stopEntry = o.entry === 'stop';
  const limitEntry = o.entry === 'limit';
  const trigger = stopEntry ? o.sent.trigger ?? null : null;

  // "929 @ 0.4301 (+1.0% vs the alert)" / "40 of 100 @ 2.52 (…)"; `short` leaves the alert out. A
  // stop entry that filled says where it triggered: "(+5.1% vs the alert, triggered at 0.3744)".
  const fill = (short: boolean): string | null => {
    if (avg == null || filled <= 0) return null;
    const asides = short ? [] : [
      ...(o.slip_pct != null ? [`${signedPct(o.slip_pct)} vs the alert`] : []),
      ...(trigger != null ? [`triggered at ${bridgePx(trigger)}`] : []),
    ];
    return `${filled === qty ? `${qty}` : `${filled} of ${qty}`} @ ${bridgePx(avg)}${asides.length > 0 ? ` (${asides.join(', ')})` : ''}`;
  };
  // What is held and what stands between it and a loss: the bracket's exits still working in TWS.
  const holding = (): string => {
    const exits: string[] = [];
    if (alive(tp) && o.sent.take_profit != null) exits.push(`take-profit ${bridgePx(o.sent.take_profit)}`);
    if (alive(st) && o.sent.stop != null) exits.push(`stop ${bridgePx(o.sent.stop)}`);
    return `holding ${held} · ${exits.length > 0 ? exits.join(' · ') : 'no exit order working'}`;
  };
  // Nothing held and no Sell clicked: an exit of the bracket's own closed it.
  const closedBy = (): string => {
    const parts: string[] = [];
    if (tp != null && tp.filled_qty > 0) parts.push(`take-profit filled ${tp.filled_qty}${tp.avg_fill_price != null ? ` @ ${bridgePx(tp.avg_fill_price)}` : ''}${vsBuy(tp.avg_fill_price)}`);
    if (st != null && st.filled_qty > 0) parts.push(`stop filled ${st.filled_qty}${st.avg_fill_price != null ? ` @ ${bridgePx(st.avg_fill_price)}` : ''}${vsBuy(st.avg_fill_price)}`);
    return parts.length > 0 ? parts.join(' · ') : 'nothing held';
  };
  const after = (): string => (knowsHeld && filled > 0 ? ` · ${held > 0 ? holding() : closedBy()}` : '');

  let text: string;
  let tone: BridgeOrderView['tone'];
  if (exit != null && (exitWorking || exit.filled_qty > 0)) {
    // Sell was clicked, and that sell is working or has sold something.
    const at = exit.avg_fill_price != null
      ? ` @ ${bridgePx(exit.avg_fill_price)}${exit.exit_pct != null ? ` (${signedPct(exit.exit_pct)} vs the buy)` : ''}`
      : '';
    let selling: string;
    if (exitWorking) {
      const was = exit.reprices > 0 ? `, moved ${exit.reprices}×, first ${bridgePx(exit.first_limit)}` : '';
      const ref = exit.bid > 0 ? `bid ${bridgePx(exit.bid)}` : 'manual';
      selling = `selling ${exit.qty} @ ${bridgePx(exit.limit)} (${ref}${was})`;
      if (exit.filled_qty > 0) selling += ` · sold ${exit.filled_qty}${at}, ${Math.max(0, exit.qty - exit.filled_qty)} left`;
    } else {
      selling = exit.filled_qty >= exit.qty ? `sold ${exit.filled_qty}${at}` : `sold ${exit.filled_qty} of ${exit.qty}${at}`;
      if (held > 0) selling += ` · ${holding()}`;
    }
    text = `bought ${fill(true) ?? `${qty}`} · ${selling}`;
    tone = exitWorking ? 'working' : held > 0 ? 'filled' : 'done';
  } else {
    if (!done && !cancelling) {
      const f = fill(false);
      const moved = { chases, first: o.sent.first_limit ?? o.sent.limit };
      text = f != null
        ? `filled ${f} · ${Math.max(0, qty - filled)} still working at ${bridgePx(o.sent.limit)}${chases > 0 ? ` (moved ${chases}×, first ${bridgePx(moved.first)})` : ''}`
        : trigger != null
          ? waitingText({ ...o.sent, trigger })
          : limitEntry
            ? waitingLimitText(o.sent)
            : `sent: ${bracketText(o.sent, moved)}`;
      tone = 'working';
    } else if (cancelling) {
      const f = fill(false);
      text = f != null ? `cancelling the rest… · filled ${f}` : 'cancelling…';
      tone = 'working';
    } else if (o.status === 'Filled') {
      text = `filled ${fill(false) ?? `${qty}`}${after()}`;
      tone = knowsHeld && held === 0 ? 'done' : 'filled';
    } else if (bridgeOrderExpired(o)) {
      // The bridge's note has the time in New York's; the card's times are the operator's.
      const at = clockOf(o.sent.good_until);
      text = at != null ? `expired unfilled at ${at}` : 'expired unfilled';
      tone = 'done';
    } else {
      const word = o.status === 'Cancelled' || o.status === 'ApiCancelled' ? 'cancelled' : o.status;
      const f = fill(false);
      text = f != null ? `${word} · ${f.replace(' @ ', ' filled @ ')}${after()}` : word;
      tone = held > 0 ? 'filled' : 'done';
    }
    // A sell that ended with nothing sold: the shares are still held, and Sell can be clicked again.
    if (exit != null) text += ` · the sell did not go through (${exit.status})`;
  }

  const maxChases = settings?.maxChases ?? 0;
  // The exit watch says what it is doing only while there is something left to sell.
  const w = o.watch ?? null;
  // While it sells nothing: what it has done with the take-profit of a trade running over the band.
  const run = o.run ?? null;
  const watch = w != null && (!knowsHeld || held > 0)
    ? {
      text: w.state === 'tp_crossed' ? 'take-profit crossed, selling at the bid'
        : w.state === 'eod_exit' ? 'EOD exit reached, flattening at the bid'
          : w.state === 'band_exit' ? 'closed under the band, selling at the bid'
            : w.state === 'cut' ? 'never worked, selling at the bid' : 'stop due, selling at the bid',
      error: w.last_error,
    }
    : run != null && held > 0
      ? {
        text: run.state === 'kept'
          ? `kept past ${bridgePx(run.target)} over the band, stop ${bridgePx(run.stop)}`
          : `take-profit ${bridgePx(run.target)} left open over the band`,
        error: null,
      }
      : null;
  return {
    text,
    tone,
    error: o.error ?? null,
    note: !done || exitWorking ? o.note ?? null : null,
    loose: o.loose_exit === true,
    cancel: bridgeOrderCancellable(o) ? (filled > 0 ? 'Cancel the rest' : 'Cancel') : null,
    chase: !stopEntry && !limitEntry && !done && !cancelling && filled < qty && maxChases > 0 && chases < maxChases,
    sell: held > 0 ? { lower: exitWorking, label: exitWorking ? 'Sell lower' : held === qty ? 'Sell' : `Sell ${held}` } : null,
    auto: o.source === 'auto',
    watch,
    follow: o.follow == null ? null
      : o.follow.active
        ? `following ${bridgeTfLabel(o.follow.ema_tf)} ${o.follow.project_ema ? 'Proj ' : ''}EMA${o.follow.ema_len} (${bridgePx(o.follow.ema)}${o.follow.moves > 0 ? `, moved ${o.follow.moves}×` : ''})`
        : !done && o.follow.stopped_reason != null
          ? `follow stopped: ${o.follow.stopped_reason}`
          : null,
    manage: held > 0
      ? {
        heldQty: held,
        entryPrice: avg ?? o.sent.limit,
        hasTp: alive(tp),
        hasStop: alive(st),
        tpPrice: alive(tp) ? o.sent.take_profit : null,
        stopPrice: alive(st) ? o.sent.stop : null,
        exitWorking,
      }
      : null,
  };
}

// The line alone.
export function bridgeOrderText(o: BridgeOrderRecord): string {
  return bridgeOrderView(o, null).text;
}

// Does the page have a reason to ask /orders often about this order? While the buy is working,
// and while it holds shares with a sell working (a Sell click's, or the automation's exit watch).
export function bridgeOrderBusy(o: BridgeOrderRecord): boolean {
  const held = (o.held_qty ?? 0) > 0;
  return !bridgeOrderDone(o.status) || (held && o.exit != null && !bridgeOrderDone(o.exit.status)) || (held && o.watch != null);
}

// …and a reason to ask now and then: it is busy, it holds shares (its exits in TWS can fill at
// any time), or an exit of it is loose.
export function bridgeOrderLive(o: BridgeOrderRecord): boolean {
  return bridgeOrderBusy(o) || (o.held_qty ?? 0) > 0 || o.loose_exit === true;
}

// Does this order use up its alert? Only while it is still working, or once anything of it has
// filled. An order that has ended with nothing filled frees its alert, whoever ended it: the
// operator cancelled it (from the card or in TWS), TWS refused it, or it never went out
// (2026-11-27, the operator after the first real test: "the Buy button should re-appear after
// cancelling"). "Ended" is a final status (Cancelled, Inactive); `PendingCancel` is not one —
// until the cancel is confirmed the buy can still fill. A cancelled order with a partial fill
// still counts.
//
// The bridge refuses a second order on an alert by the same rule (`usesUpAlert` in
// tools/tws-bridge/src/book.ts): keep the two in step.
export function bridgeOrderCounts(o: Pick<BridgeOrderRecord, 'status' | 'filled_qty'>): boolean {
  return o.filled_qty > 0 || o.status === 'Filled' || !bridgeOrderDone(o.status);
}

export type BridgeTone = 'muted' | 'ok' | 'warn' | 'danger';
// The sidebar's colours for them: gray, the green of "↺ held before", amber, red.
export const BRIDGE_TONE: Record<BridgeTone, string> = { muted: '#8c8c8c', ok: '#95de64', warn: '#faad14', danger: '#ff4d4f' };

export interface BridgeView {
  // What the status line reads.
  text: string;
  tone: BridgeTone;
  // Every switch the page can see says an order would be accepted.
  canOrder: boolean;
  // Orders would go to a LIVE account (TWS reports a non-paper account and paper_only is off).
  live: boolean;
  // A chase would be accepted: what an order needs, but for the day's order count (a chase is
  // the same order again).
  canChase: boolean;
  // A sell (and a cancel) can be asked for: the bridge answers and TWS is connected. A halt does
  // not block getting out, and neither does the alert's age; what else may stand in the way
  // (TWS offline, a live account under paper-only) the bridge says in its own words.
  canSell: boolean;
  // TWS is logged in to a non-paper account, whatever the switches say: the Sell button reads "LIVE".
  liveAccount: boolean;
}

// The status the sidebar prints, from the last /status answer (or the failure in its place).
//   not set up            "TWS bridge: not set up (no token)" / "TWS bridge: the URL must be http://127.0.0.1:<port>"
//   first check           "TWS bridge: checking…"
//   bridge not reachable  "TWS bridge not running (or the browser blocked the call)" / "TWS bridge: no answer in 2.5 s"
//   bridge said no        "TWS bridge: <its error text>" (a wrong token, an origin it does not allow)
//   TWS not connected     "TWS not connected (the bridge is running)"
//   paper account         "TWS: paper · ready"
//   LIVE account          "TWS: LIVE account · ready" / "TWS: LIVE account · no orders (the bridge is paper-only)"
//   halted                "TWS: paper · halted" / "TWS: LIVE account · halted"
//   TWS lost IB's servers "TWS: paper · offline (TWS has lost IB's servers) · no orders" (also "TWS: LIVE account · …")
//   also                  "… · orders off in the bridge's config", "… · daily limit reached (20 of 20)",
//                         "TWS: connected · account not reported yet"
export function describeBridge(
  setup: { url: string; token: string },
  poll: { status: BridgeStatus | null; failure: BridgeFailure | null },
): BridgeView {
  const off = { canOrder: false, live: false, canChase: false, canSell: false, liveAccount: false };
  if (bridgeOrigin(setup.url) == null) return { text: 'TWS bridge: the URL must be http://127.0.0.1:<port>', tone: 'warn', ...off };
  if (setup.token === '') return { text: 'TWS bridge: not set up (no token)', tone: 'muted', ...off };
  const f = poll.failure;
  if (f != null) {
    if (f.code === 'unreachable') return { text: 'TWS bridge not running (or the browser blocked the call)', tone: 'warn', ...off };
    if (f.code === 'timeout') return { text: 'TWS bridge: no answer in 2.5 s', tone: 'warn', ...off };
    return { text: `TWS bridge: ${f.message}`, tone: 'warn', ...off };
  }
  const s = poll.status;
  if (s == null) return { text: 'TWS bridge: checking…', tone: 'muted', ...off };
  if (!s.tws.connected) return { text: 'TWS not connected (the bridge is running)', tone: 'warn', ...off };

  const known = s.tws.accounts.length > 0;
  const paper = s.tws.paper;
  const account = !known ? 'TWS: connected' : paper ? 'TWS: paper' : 'TWS: LIVE account';
  const tone: BridgeTone = paper ? 'ok' : 'danger';
  // From here the bridge answers and TWS is connected: a sell can be asked for in every case.
  const liveAccount = known && !paper;
  const blocked = (why: string, t: BridgeTone = 'warn', canChase = false): BridgeView =>
    ({ text: `${account} · ${why}`, tone: t, canOrder: false, live: false, canChase, canSell: true, liveAccount });
  // TWS has lost IB's servers (a newer bridge says so; an older one sends no `offline`): no
  // orders, whatever else is on.
  if (s.tws.offline === true) return blocked("offline (TWS has lost IB's servers) · no orders");
  if (!known) return blocked('account not reported yet', 'muted');
  if (!paper && s.paper_only) return blocked('no orders (the bridge is paper-only)');
  if (s.halted) return blocked('halted');
  if (!s.enabled) return blocked("orders off in the bridge's config");
  // The day's count stops new orders; a chase is not one.
  if (s.today.orders >= s.limits.maxOrdersPerDay) return blocked(`daily limit reached (${s.today.orders} of ${s.limits.maxOrdersPerDay})`, 'warn', true);
  if (s.tws.market_data_error) {
    const codeTxt = s.tws.market_data_code != null ? ` (${s.tws.market_data_code})` : '';
    return { text: `${account} · NO DATA${codeTxt} — restart TWS`, tone: 'warn', canOrder: true, live: !paper, canChase: true, canSell: true, liveAccount };
  }
  return { text: `${account} · ready`, tone, canOrder: true, live: !paper, canChase: true, canSell: true, liveAccount };
}
