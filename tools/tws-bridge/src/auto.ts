import { isDone, usesUpAlert } from "./book.js";
import type { OrderRecord } from "./book.js";
import { MIN_ENTRY_WAIT_MS } from "./bridge.js";
import type { AutoBlocker, AutoPullBuy, AutoQuote, AutoT2Buy, AutoT2Reading, SettledCash } from "./bridge.js";
import { minutesOfDay, windowTrades } from "./config.js";
import type { AutoConfig, AutoT2Config, AutoWindow, Config } from "./config.js";
import { pullCandleDelta } from "./delta.js";
import { badRequest, BridgeError, errorMessage } from "./errors.js";
import type { FeedSetup, FeedStatus } from "./feed.js";
import type { Journal, JournalFields } from "./journal.js";
import type { Candle } from "./link.js";
import { formatPrice, formatUsd } from "./order.js";
import type { OrderPlan } from "./order.js";
import type { AutoMode, BridgeState } from "./state.js";
import { nyDate, nyInstant, systemClock } from "./time.js";
import type { Clock } from "./time.js";

/** How many recent decisions `GET /auto` keeps for the dashboard. The log keeps them all. */
const MAX_DECISIONS = 80;
/** How long a live TWS quote read waits for bid/ask before moving on (ms). */
const SPREAD_WAIT_MS = 1500;
/** Retry wait (ms) when TWS 15m candles haven't finalized candle #2 right at the close boundary. */
const T2_CLOSE_RETRY_MS = 2000;
/** Seconds of 1-second bars requested from TWS for the live RVD red-crash-bar filter. */
const RVD_LOOKBACK_SEC = 120;
/** Cap on the feed token length accepted by `POST /auto/feed`. */
const MAX_FEED_TOKEN = 256;

export type AutoAction = "placed" | "would_place" | "skipped" | "failed";
export type AutoStage = "pull" | "t2";

/** Why `GET /auto` says the automation is not buying right now; null = ready and waiting. */
export type AutoBlocked =
  | "off"
  | "watch"
  | "disabled"
  | "halted"
  | "tws_down"
  | "tws_offline"
  | "not_paper"
  | "no_feed"
  | "stop_limit"
  | "outside_hours"
  | "day_full"
  | "no_cash"
  | "no_slot";

/** The order an automation alert produced (or would produce in WatchOnly mode). */
export interface AutoPlanSummary {
  qty: number;
  limit: number;
  ema: number;
  proj_ema?: number | null;
  trigger: number | null;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  good_until: string;
}

/** One automated alert (PULL or 2T) the automation decided on, newest first in `GET /auto`. */
export interface AutoDecision {
  at: string;
  alert_id: string;
  alert_at: string;
  ticker: string;
  stage: AutoStage;
  price: number | null;
  ema: number | null;
  proj_ema?: number | null;
  c2_close?: number | null;
  slope_pct?: number | null;
  c1_slope_pct?: number | null;
  mode: AutoMode;
  action: AutoAction;
  reason: string;
  text: string;
  order_id: number | null;
  plan: AutoPlanSummary | null;
  spread_pct: number | null;
  delta_pct: number | null;
}

/** A 2T heads-up currently waiting for its 15m candle #2 to close before confirming & placing. */
export interface AutoT2Pending {
  ticker: string;
  alert_id: string;
  alert_at: string;
  ready_at: string;
  price: number | null;
  ema: number | null;
  proj_ema: number | null;
}

/** Status of the 15m 2T channel inside `GET /auto`. */
export interface AutoT2Status {
  enabled: boolean;
  blocked: AutoBlocked | null;
  blocked_text: string | null;
  window: {
    start: string;
    end: string;
    tz: "America/New_York";
    start_at: string;
    end_at: string;
    open: boolean;
  };
  windows: AutoWindowStatus[];
  rule: {
    stage: "t2";
    strong_only: true;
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
  };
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

/** Bid-ask spread as a percent of their midpoint, rounded to 0.01%; null when either side is missing/invalid. */
export function spreadPctOf(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || !(bid > 0) || !(ask >= bid)) return null;
  const mid = (bid + ask) / 2;
  return Math.round(((ask - bid) / mid) * 10000) / 100;
}

/** One range of the day as `GET /auto` reports it. */
export interface AutoWindowStatus {
  start: string;
  end: string;
  start_at: string;
  end_at: string;
  open: boolean;
  amount_usd: number;
  budget_usd: number;
  max_trades: number;
  placed: number;
  trades: number;
  waiting: number;
}

export interface AutoStatus {
  mode: AutoMode;
  pull_enabled: boolean;
  blocked: AutoBlocked | null;
  blocked_text: string | null;
  window: {
    start: string;
    end: string;
    tz: "America/New_York";
    start_at: string;
    end_at: string;
    open: boolean;
  };
  windows: AutoWindowStatus[];
  rule: {
    stage: "pull";
    strong_only: true;
    amount_usd: number;
    budget_usd: number;
    slots: number;
    max_trades: number;
    max_waiting: number;
    max_orders: number;
    max_per_ticker: number;
    max_stops_per_day: number;
    entry_limit_offset_pct: number;
    entry_valid_sec: number;
    entry_limit_max_below_pct: number;
    /** Kept as 0 for backward compatibility with older dashboard bundles. */
    entry_stop_pct: number;
    entry_limit_pct: number;
    take_profit_pct: number;
    stop_pct: number;
    stop_limit_offset_pct: number;
    max_alert_age_sec: number;
    candle_minutes: number;
    min_price: number;
    min_usd5_k: number;
    min_slope_pct: number;
    max_spread_pct: number;
    max_red_delta_pct: number;
    paper_only: boolean;
    exit_watch: { tp_grace_ms: number; stop_grace_ms: number; resell_ms: number };
  };
  feed: FeedStatus & { paired: boolean };
  today: {
    date: string;
    strong_pulls: number;
    weak_pulls: number;
    /** Kept in step with `strong_pulls` / `weak_pulls` for backward compatibility with older dashboard bundles. */
    strong_pops: number;
    weak_pops: number;
    stops: number;
    max_stops: number;
    placed: number;
    trades: number;
    waiting: number;
    held: number;
    slots_free: number;
  };
  decisions: AutoDecision[];
  money: {
    cash_usd: number;
    spent_usd: number;
    held_usd: number;
    free_usd: number | null;
    check_cash: boolean;
    settled_cash: (SettledCash & { at: string }) | null;
  };
  t2: AutoT2Status;
  back: null;
}

/** What the automation needs of the bridge. */
export interface AutoBridge {
  orders(): OrderRecord[];
  allOrders(): OrderRecord[];
  openOrdersFor(ticker: string): OrderRecord[];
  addOrderListener(listener: (record: OrderRecord) => void): () => void;
  autoBlocker(): AutoBlocker | null;
  autoPullPlan(buy: AutoPullBuy): { plan: OrderPlan; goodUntilMs: number };
  autoPullOrder(buy: AutoPullBuy): Promise<OrderRecord>;
  autoT2Plan(buy: AutoT2Buy): { plan: OrderPlan; goodUntilMs: number };
  autoT2Order(buy: AutoT2Buy): Promise<OrderRecord>;
  autoT2Reading(
    ticker: string,
    nowMs: number,
    opts: { emaLen: number; slowEmaLen: number; candleMinutes: number },
  ): Promise<AutoT2Reading | null>;
  autoQuote(ticker: string, waitMs: number): Promise<AutoQuote>;
  autoSecondCandles(ticker: string, endMs: number, seconds: number): Promise<Candle[]>;
  settledCash(): Promise<SettledCash>;
  cancelAutoWaiting(why: string, only?: (record: OrderRecord) => boolean): number[];
}

/** The alert stream, as the automation uses it. */
export interface FeedLike {
  start(server: string, token: string): void;
  stop(): void;
  status(): FeedStatus;
}

export interface AutoOptions {
  config: Config;
  bridge: AutoBridge;
  journal: Journal;
  state: BridgeState;
  saveState: (state: BridgeState) => void;
  feed: (onSetup: (setup: FeedSetup) => void) => FeedLike;
  clock?: Clock;
  say?: (message: string) => void;
  /** How long a live quote check waits for TWS bid/ask (default 1500 ms). */
  spreadWaitMs?: number;
  /** Retry delay (ms) if TWS 15m candles haven't published candle #2 yet right after close (default 2000 ms). */
  t2RetryDelayMs?: number;
  /** Notified after each automated decision (PULL or 2T) is logged (for passive candle savers). */
  onDecided?: (decision: AutoDecision) => void;
  /**
   * Notified of each gray (weak) 2T of a stock on the Momentum list, and of each one left to the operator's eyes
   * (`t2h`): never traded, but its candles are what shows whether the script's filters were right to refuse it (2026-12-22).
   */
  onGrayT2?: (ticker: string, alertAt: string) => void;
}

interface Range {
  window: AutoWindow;
  startMs: number;
  endMs: number;
  open: boolean;
  maxTrades: number;
  placed: number;
  trades: number;
  waiting: number;
}

interface Day {
  ranges: Range[];
  open: Range | null;
  placed: number;
  trades: number;
  waiting: number;
  held: number;
  stops: number;
}

interface ImaginedBuy {
  ticker: string;
  atMs: number;
  untilMs: number;
}

interface PendingT2Entry {
  key: string;
  ticker: string;
  alertId: string;
  setup: FeedSetup;
  bucketCloseMs: number;
  readyAtMs: number;
  price: number | null;
  ema: number | null;
  projEma: number | null;
  timer: NodeJS.Timeout;
}

function isT2Order(record: OrderRecord): boolean {
  return record.source === "auto" && record.asked.stage === "t2";
}

function isPullOrder(record: OrderRecord): boolean {
  return record.source === "auto" && record.asked.stage !== "t2";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Parses TradingView's `candle_tf` string ("1", "3", "15", "30S") into minutes; missing uses `defaultMin`. */
function candleMinutesOf(tf: unknown, defaultMin: number | null = 1): number | null {
  if (tf === undefined || tf === null || tf === "") return defaultMin;
  if (typeof tf === "number" && Number.isFinite(tf) && tf > 0) return tf;
  if (typeof tf !== "string") return null;
  const trimmed = tf.trim().toUpperCase();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const sec = /^(\d+)S$/.exec(trimmed);
  if (sec !== null) return Number(sec[1]) / 60;
  return null;
}

/**
 * True when an automation order filled, is now completely flat (`held_qty === 0` and buy done),
 * and closed at a loss (stopped out via bracket stop leg or exit-watch stop rescue).
 */
export function isStoppedAutoOrder(record: OrderRecord): boolean {
  if (record.source !== "auto") return false;
  if (!(record.filled_qty > 0) || record.held_qty > 0 || !isDone(record.status)) return false;

  // Compute weighted exit price across TP leg, Stop leg, and any separate new_order exit.
  // Note: when exit.via === "take_profit", exit IS legs.take_profit, so do not double-count it.
  let soldQty = 0;
  let soldValue = 0;
  const addLeg = (qty: number | undefined, avg: number | null | undefined): void => {
    if (qty !== undefined && qty > 0 && avg !== null && avg !== undefined && Number.isFinite(avg) && avg > 0) {
      soldQty += qty;
      soldValue += qty * avg;
    }
  };
  addLeg(record.legs.take_profit?.filled_qty, record.legs.take_profit?.avg_fill_price);
  addLeg(record.legs.stop?.filled_qty, record.legs.stop?.avg_fill_price);
  if (record.exit !== null && record.exit.via === "new_order") {
    addLeg(record.exit.filled_qty, record.exit.avg_fill_price);
  }
  if (soldQty > 0 && record.avg_fill_price !== null && record.avg_fill_price > 0) {
    return soldValue / soldQty < record.avg_fill_price - 1e-9;
  }
  // Fallback when avg_fill_price was not reported on the stop leg: stop leg filled shares.
  return (record.legs.stop?.filled_qty ?? 0) > 0;
}

function toPlanSummary(plan: OrderPlan, ema: number, goodUntilMs: number, projEma?: number | null): AutoPlanSummary {
  return {
    qty: plan.qty,
    limit: plan.limit,
    ema,
    ...(projEma !== undefined ? { proj_ema: projEma } : {}),
    trigger: null,
    take_profit: plan.takeProfit,
    stop: plan.stop,
    stop_limit: plan.stopLimit,
    good_until: new Date(goodUntilMs).toISOString(),
  };
}

function decisionFromJournal(event: JournalFields): AutoDecision | null {
  const alertId = text(event["alert_id"]);
  const alertAt = text(event["alert_at"]);
  const ticker = text(event["ticker"]);
  const action = event["action"];
  const desc = text(event["text"]) ?? text(event["detail"]);
  if (
    alertId === null ||
    alertAt === null ||
    ticker === null ||
    desc === null ||
    (action !== "placed" && action !== "would_place" && action !== "skipped" && action !== "failed")
  ) {
    return null;
  }
  const rawStage = event["stage"];
  if (rawStage !== "pull" && rawStage !== "t2") return null;
  const stage: AutoStage = rawStage;
  const rawMode = event["mode"];
  const mode: AutoMode = rawMode === "on" || rawMode === "watch" || rawMode === "off" ? rawMode : "watch";
  const rawPlan = isPlainObject(event["plan"]) ? event["plan"] : null;
  const plan: AutoPlanSummary | null =
    rawPlan !== null &&
    finite(rawPlan["qty"]) !== null &&
    finite(rawPlan["limit"]) !== null &&
    text(rawPlan["good_until"]) !== null
      ? {
          qty: rawPlan["qty"] as number,
          limit: rawPlan["limit"] as number,
          ema: finite(rawPlan["ema"]) ?? finite(event["ema"]) ?? (rawPlan["limit"] as number),
          ...(rawPlan["proj_ema"] !== undefined ? { proj_ema: finite(rawPlan["proj_ema"]) } : {}),
          trigger: null,
          take_profit: finite(rawPlan["take_profit"]),
          stop: finite(rawPlan["stop"]),
          stop_limit: finite(rawPlan["stop_limit"]),
          good_until: rawPlan["good_until"] as string,
        }
      : null;
  return {
    at: text(event["ts"]) ?? alertAt,
    alert_id: alertId,
    alert_at: alertAt,
    ticker,
    stage,
    price: finite(event["price"]),
    ema: finite(event["ema"]),
    ...(event["proj_ema"] !== undefined ? { proj_ema: finite(event["proj_ema"]) } : {}),
    ...(event["c2_close"] !== undefined ? { c2_close: finite(event["c2_close"]) } : {}),
    ...(event["slope_pct"] !== undefined ? { slope_pct: finite(event["slope_pct"]) } : {}),
    ...(event["c1_slope_pct"] !== undefined ? { c1_slope_pct: finite(event["c1_slope_pct"]) } : {}),
    mode,
    action,
    reason: typeof event["reason"] === "string" ? event["reason"] : "",
    text: desc,
    order_id: finite(event["order_id"]),
    plan,
    spread_pct: finite(event["spread_pct"]),
    delta_pct: finite(event["delta_pct"]),
  };
}

/**
 * Automated strategy runner supporting two independent channels:
 *   - Option A `PULL`: 1m cyan 20 EMA pullback → resting GTD limit @ 20 EMA + 0.5%, +12% / -6% (10m GTD)
 *   - `2T`: 15m Momentum-only 2-consecutive EMA 7 touch → waits for candle #2 close, verifies
 *     candle #2 held >= 15m EMA 7 (EMA 7 > EMA 20, clean slopes) via live TWS candles, and rests a
 *     STATIC GTD limit @ candle #3 Projected 15m EMA 7 + 0.5%, +25% / -8% (60m GTD, Follow = OFF).
 */
export class AutoTrader {
  private readonly config: Config;
  private readonly auto: AutoConfig;
  private readonly t2: AutoT2Config;
  private readonly bridge: AutoBridge;
  private readonly journal: Journal;
  private readonly state: BridgeState;
  private readonly saveState: (state: BridgeState) => void;
  private readonly feed: FeedLike;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly spreadWaitMs: number;
  private readonly t2RetryDelayMs: number;
  private readonly onDecided: (decision: AutoDecision) => void;
  private readonly onGrayT2: (ticker: string, alertAt: string) => void;
  private readonly unlisten: () => void;

  private day: string;
  private seen = new Set<string>();
  private decisions: AutoDecision[] = [];
  private strongPulls = 0;
  private weakPulls = 0;
  private strongT2s = 0;
  private weakT2s = 0;
  private offlistT2s = 0;
  /** In WatchOnly: simulated waiting buys and per-ticker would_place counts for PULL. */
  private imagined: ImaginedBuy[] = [];
  private wouldPlaced = 0;
  private watchTickerCounts = new Map<string, number>();
  /** In WatchOnly: simulated waiting buys and per-ticker would_place counts for 2T. */
  private imaginedT2: ImaginedBuy[] = [];
  private wouldPlacedT2 = 0;
  private watchT2TickerCounts = new Map<string, number>();
  /** 2T heads-ups currently waiting for candle #2 to close (key = `${ticker}|${bucketCloseMs}`). */
  private pendingT2 = new Map<string, PendingT2Entry>();
  /** Positions carried from an earlier day at their highest cost seen today (`auto.cashUsd`). */
  private carried = new Map<number, number>();
  private lastCash: (SettledCash & { at: string }) | null = null;
  /** Alerts are decided strictly one at a time. */
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: AutoOptions) {
    this.config = options.config;
    this.auto = options.config.auto;
    this.t2 = options.config.auto.t2;
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.state = options.state;
    this.saveState = options.saveState;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.spreadWaitMs = options.spreadWaitMs ?? SPREAD_WAIT_MS;
    this.t2RetryDelayMs = options.t2RetryDelayMs ?? T2_CLOSE_RETRY_MS;
    this.onDecided = options.onDecided ?? (() => undefined);
    this.onGrayT2 = options.onGrayT2 ?? (() => undefined);
    this.day = nyDate(this.clock());
    this.restore();
    this.unlisten = this.bridge.addOrderListener((record) => this.onOrderChanged(record));
    this.feed = options.feed((setup) => this.onSetup(setup));
    this.applyFeed();
  }

  close(): void {
    this.closed = true;
    this.clearPendingT2();
    this.unlisten();
    this.feed.stop();
  }

  get mode(): AutoMode {
    return this.state.auto.mode;
  }

  /** Resolves once every alert handed in so far has been decided. */
  idle(): Promise<void> {
    return this.queue;
  }

  /**
   * Triggers any pending 2T candle-#2 close timers whose `readyAtMs <= clock()` immediately and
   * awaits their decisions. Handy for deterministic fake-clock tests.
   */
  async flushPendingT2(): Promise<void> {
    const now = this.clock();
    const due = [...this.pendingT2.values()].filter((entry) => entry.readyAtMs <= now);
    for (const entry of due) {
      clearTimeout(entry.timer);
      this.pendingT2.delete(entry.key);
      this.enqueue(() => this.decideT2(entry.setup, entry.alertId, entry.bucketCloseMs));
    }
    await this.idle();
  }

  private clearPendingT2(): void {
    for (const entry of this.pendingT2.values()) clearTimeout(entry.timer);
    this.pendingT2.clear();
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((err: unknown) => {
      this.journal.write("internal_error", { where: "the automation", message: errorMessage(err) });
      console.error("tws-bridge: error in the automation:", err);
    });
  }

  private activeChannelsLabel(): string {
    const names: string[] = [];
    if (this.auto.pullEnabled) names.push("Option A PULL");
    if (this.t2.enabled) names.push("15m 2T");
    return names.length > 0 ? names.join(" + ") : "automation";
  }

  // ------------------------------------------------------------- over HTTP

  status(): AutoStatus {
    const now = this.clock();
    this.rollDay(now);
    const { auto, t2 } = this;
    const day = this.dayAt(now);
    const t2Day = this.t2DayAt(now);
    const feed = this.feed.status();
    const pullBlocked = this.blockedChannel(day, feed, {
      enabled: auto.pullEnabled,
      maxStopsPerDay: auto.maxStopsPerDay,
      maxOrdersPerDay: auto.maxOrdersPerDay,
      maxWaiting: auto.maxWaiting,
      windows: auto.windows,
      label: "Option A PULL",
    });
    const t2Blocked = this.blockedChannel(t2Day, feed, {
      enabled: t2.enabled,
      maxStopsPerDay: t2.maxStopsPerDay,
      maxOrdersPerDay: t2.maxOrdersPerDay,
      maxWaiting: t2.maxWaiting,
      windows: t2.windows,
      label: "15m 2T",
    });
    const blocked = auto.pullEnabled ? pullBlocked : t2Blocked;
    const pickShown = (d: Day): Range =>
      d.open ??
      [...d.ranges].sort((a, b) => a.startMs - b.startMs).find((range) => range.startMs > now) ??
      d.ranges.reduce((last, range) => (range.startMs > last.startMs ? range : last));
    const shown = pickShown(day);
    const t2Shown = pickShown(t2Day);
    const stoppedOut = auto.maxStopsPerDay > 0 && day.stops >= auto.maxStopsPerDay;
    const free =
      !auto.pullEnabled || day.open === null || stoppedOut || day.open.trades >= day.open.maxTrades
        ? 0
        : Math.max(0, auto.maxWaiting - day.waiting);
    const t2StoppedOut = t2.maxStopsPerDay > 0 && t2Day.stops >= t2.maxStopsPerDay;
    const t2Free =
      !t2.enabled || t2Day.open === null || t2StoppedOut || t2Day.open.trades >= t2Day.open.maxTrades
        ? 0
        : Math.max(0, t2.maxWaiting - t2Day.waiting);
    const money = this.moneyAt();
    const mapRange = (range: Range): AutoWindowStatus => ({
      start: range.window.start,
      end: range.window.end,
      start_at: new Date(range.startMs).toISOString(),
      end_at: new Date(range.endMs).toISOString(),
      open: range.open,
      amount_usd: range.window.amountUsd,
      budget_usd: range.window.budgetUsd,
      max_trades: range.maxTrades,
      placed: range.placed,
      trades: range.trades,
      waiting: range.waiting,
    });
    const pendingList: AutoT2Pending[] = [...this.pendingT2.values()]
      .sort((a, b) => a.readyAtMs - b.readyAtMs)
      .map((entry) => ({
        ticker: entry.ticker,
        alert_id: entry.alertId,
        alert_at: entry.setup.at,
        ready_at: new Date(entry.readyAtMs).toISOString(),
        price: entry.price,
        ema: entry.ema,
        proj_ema: entry.projEma,
      }));
    return {
      mode: this.mode,
      pull_enabled: auto.pullEnabled,
      blocked: blocked?.code ?? null,
      blocked_text: blocked?.text ?? null,
      window: {
        start: shown.window.start,
        end: shown.window.end,
        tz: "America/New_York",
        start_at: new Date(shown.startMs).toISOString(),
        end_at: new Date(shown.endMs).toISOString(),
        open: shown.open,
      },
      windows: day.ranges.map(mapRange),
      rule: {
        stage: "pull",
        strong_only: true,
        amount_usd: shown.window.amountUsd,
        budget_usd: shown.window.budgetUsd,
        slots: shown.maxTrades,
        max_trades: shown.maxTrades,
        max_waiting: auto.maxWaiting,
        max_orders: auto.maxOrdersPerDay,
        max_per_ticker: auto.maxPerTicker,
        max_stops_per_day: auto.maxStopsPerDay,
        entry_limit_offset_pct: auto.entryLimitOffsetPct,
        entry_valid_sec: auto.entryValidSec,
        entry_limit_max_below_pct: auto.entryLimitMaxBelowPct,
        entry_stop_pct: 0,
        entry_limit_pct: 0,
        take_profit_pct: auto.takeProfitPct,
        stop_pct: auto.stopPct,
        stop_limit_offset_pct: auto.stopLimitOffsetPct,
        max_alert_age_sec: auto.maxAlertAgeSec,
        candle_minutes: auto.candleMinutes,
        min_price: auto.minPrice,
        min_usd5_k: auto.minUsd5K,
        min_slope_pct: auto.minSlopePct,
        max_spread_pct: auto.maxSpreadPct,
        max_red_delta_pct: auto.maxRedDeltaPct,
        paper_only: auto.paperOnly,
        exit_watch: { tp_grace_ms: auto.tpGraceMs, stop_grace_ms: auto.stopGraceMs, resell_ms: auto.resellMs },
      },
      feed: { ...feed, paired: this.state.feed !== null },
      today: {
        date: this.day,
        strong_pulls: this.strongPulls,
        weak_pulls: this.weakPulls,
        strong_pops: this.strongPulls,
        weak_pops: this.weakPulls,
        stops: day.stops,
        max_stops: auto.maxStopsPerDay,
        placed: day.placed,
        trades: day.trades,
        waiting: day.waiting,
        held: day.held,
        slots_free: free,
      },
      decisions: [...this.decisions],
      money: {
        cash_usd: auto.cashUsd,
        spent_usd: money.spent,
        held_usd: money.held,
        free_usd: money.free,
        check_cash: auto.checkCash,
        settled_cash: this.lastCash === null ? null : { ...this.lastCash },
      },
      t2: {
        enabled: t2.enabled,
        blocked: t2Blocked?.code ?? null,
        blocked_text: t2Blocked?.text ?? null,
        window: {
          start: t2Shown.window.start,
          end: t2Shown.window.end,
          tz: "America/New_York",
          start_at: new Date(t2Shown.startMs).toISOString(),
          end_at: new Date(t2Shown.endMs).toISOString(),
          open: t2Shown.open,
        },
        windows: t2Day.ranges.map(mapRange),
        rule: {
          stage: "t2",
          strong_only: true,
          momentum_only: t2.momentumOnly,
          amount_usd: t2Shown.window.amountUsd,
          budget_usd: t2Shown.window.budgetUsd,
          max_trades: t2Shown.maxTrades,
          max_waiting: t2.maxWaiting,
          max_orders: t2.maxOrdersPerDay,
          max_per_ticker: t2.maxPerTicker,
          max_stops_per_day: t2.maxStopsPerDay,
          ema_len: t2.emaLen,
          slow_ema_len: t2.slowEmaLen,
          candle_minutes: t2.candleMinutes,
          wait_for_close: t2.waitForClose,
          confirm_close: t2.confirmClose,
          entry_limit_offset_pct: t2.entryLimitOffsetPct,
          entry_valid_sec: t2.entryValidSec,
          entry_limit_max_below_pct: t2.entryLimitMaxBelowPct,
          take_profit_pct: t2.takeProfitPct,
          stop_pct: t2.stopPct,
          stop_limit_offset_pct: t2.stopLimitOffsetPct,
          max_alert_age_sec: t2.maxAlertAgeSec,
          min_price: t2.minPrice,
          min_usd30_k: t2.minUsd30K,
          min_slope_pct: t2.minSlopePct,
          max_slope_pct: t2.maxSlopePct,
          min_c1_slope_pct: t2.minC1SlopePct,
          max_spread_pct: t2.maxSpreadPct,
          max_red_delta_pct: t2.maxRedDeltaPct,
          paper_only: auto.paperOnly,
        },
        today: {
          date: this.day,
          strong_t2s: this.strongT2s,
          weak_t2s: this.weakT2s,
          offlist_t2s: this.offlistT2s,
          stops: t2Day.stops,
          max_stops: t2.maxStopsPerDay,
          placed: t2Day.placed,
          trades: t2Day.trades,
          waiting: t2Day.waiting,
          held: t2Day.held,
          pending: pendingList.length,
          slots_free: t2Free,
        },
        pending: pendingList,
      },
      back: null,
    };
  }

  /** The switch: `{ mode: "off" | "watch" | "on" }`. Takes effect immediately; saving comes second. */
  setMode(body: unknown): AutoStatus {
    if (!isPlainObject(body)) throw badRequest("the body must be a JSON object");
    for (const key of Object.keys(body)) {
      if (key !== "mode") throw badRequest(`unknown field ${JSON.stringify(key.slice(0, 40))}: only mode is accepted`);
    }
    const mode = body["mode"];
    if (mode !== "off" && mode !== "watch" && mode !== "on") throw badRequest('mode must be "off", "watch" or "on"');
    const was = this.mode;
    if (mode !== was) {
      this.state.auto.mode = mode;
      this.imagined = [];
      this.watchTickerCounts.clear();
      this.imaginedT2 = [];
      this.watchT2TickerCounts.clear();
      if (mode === "off") this.clearPendingT2();
      this.journal.write("auto_mode", { mode, was });
      const label = this.activeChannelsLabel();
      this.say(
        mode === "on"
          ? `automation ON: ${label} places orders by itself`
          : mode === "watch"
            ? `automation on WATCH ONLY: ${label} logs what it would do and places nothing`
            : "automation off",
      );
      this.applyFeed();
      if (was === "on") {
        try {
          this.bridge.cancelAutoWaiting(mode === "off" ? "automation switched off" : "automation switched to watch only");
        } catch (err) {
          this.journal.write("internal_error", { where: "the automation's switch", message: errorMessage(err) });
        }
      }
      this.save(`the automation is now "${mode}" in the running bridge`);
    }
    return this.status();
  }

  /** Pairs the SSE alert stream (`{ server, token }`). Token is never logged. */
  pairFeed(body: unknown): { paired: true; server: string } {
    if (!isPlainObject(body)) throw badRequest("the body must be a JSON object");
    for (const key of Object.keys(body)) {
      if (key !== "server" && key !== "token") {
        throw badRequest(`unknown field ${JSON.stringify(key.slice(0, 40))}: only server and token are accepted`);
      }
    }
    const server = body["server"];
    const token = body["token"];
    if (typeof server !== "string" || !this.config.allowedOrigins.includes(server)) {
      throw badRequest("server must be one of the origins in allowedOrigins");
    }
    if (typeof token !== "string" || token.length < 16 || token.length > MAX_FEED_TOKEN || /\s/.test(token)) {
      throw badRequest("token must be a feed token");
    }
    this.journal.addSecret(token);
    this.state.feed = { server, token };
    this.journal.write("auto_feed", { server });
    this.say(`alert stream set to ${server}`);
    this.applyFeed();
    this.save("the alert stream is paired in the running bridge");
    return { paired: true, server };
  }

  private applyFeed(): void {
    if (this.closed) return;
    if (this.mode === "off" || this.state.feed === null) {
      this.feed.stop();
    } else {
      this.feed.start(this.state.feed.server, this.state.feed.token);
    }
  }

  private save(detail: string): void {
    try {
      this.saveState(this.state);
    } catch (err) {
      throw new BridgeError(500, "not_saved", `${detail}, but saving state.json failed: ${errorMessage(err)}`);
    }
  }

  // ------------------------------------------------------------- alerts

  onSetup(setup: FeedSetup): void {
    if (this.closed || this.mode === "off") return;
    if (setup.stage === "t2h") {
      this.noteHandT2(setup);
      return;
    }
    if (setup.stage !== "pull" && setup.stage !== "t2") return;
    if (setup.stage === "pull" && !this.auto.pullEnabled) return;
    if (setup.stage === "t2" && !this.t2.enabled) return;
    const now = this.clock();
    this.rollDay(now);
    const id = String(setup.id);
    if (this.seen.has(id)) return;
    this.seen.add(id);

    const ticker = setup.ticker.toUpperCase();
    const ema = finite(setup.setup["ema"]);

    if (setup.stage === "pull") {
      if (setup.setup["weak"] === true) {
        this.weakPulls += 1;
        this.journal.write("auto_alert", {
          stage: "pull",
          ticker,
          price: setup.price,
          ema,
          weak: true,
          alert_id: id,
          alert_at: setup.at,
        });
        return;
      }

      this.strongPulls += 1;
      this.enqueue(() => this.decide(setup, id));
      return;
    }

    // stage === "t2"
    const projEma = finite(setup.setup["proj_ema"]);
    const onScreen = setup.setup["on_screen"];
    const offList =
      onScreen === false ||
      setup.why === "offlist" ||
      (onScreen === undefined && setup.mode !== "notify");
    if (setup.setup["weak"] === true) {
      this.weakT2s += 1;
      this.journal.write("auto_alert", {
        stage: "t2",
        ticker,
        price: setup.price,
        ema,
        proj_ema: projEma,
        weak: true,
        off_list: offList,
        alert_id: id,
        alert_at: setup.at,
      });
      if (!offList) this.keepGrayCandles(ticker, setup.at);
      return;
    }
    if (this.t2.momentumOnly) {
      if (offList) {
        this.offlistT2s += 1;
        this.journal.write("auto_alert", {
          stage: "t2",
          ticker,
          price: setup.price,
          ema,
          proj_ema: projEma,
          weak: false,
          off_list: true,
          alert_id: id,
          alert_at: setup.at,
        });
        return;
      }
    }

    this.strongT2s += 1;
    this.enqueue(() => this.onT2Arrive(setup, id));
  }

  /**
   * A 2T the script leaves to the operator's eyes (stage `t2h`, script v72: too steep, too far below the high or under the
   * VWAP). It ends here: nothing is decided, queued or counted for it in any mode. Its line goes in the log and, on the
   * Momentum list, its candles are kept like a gray 2T's, so what the operator picks can be compared with the rest.
   */
  private noteHandT2(setup: FeedSetup): void {
    if (!this.t2.enabled) return;
    this.rollDay(this.clock());
    const id = String(setup.id);
    if (this.seen.has(id)) return;
    this.seen.add(id);
    const ticker = setup.ticker.toUpperCase();
    const offList = setup.setup["on_screen"] === false || setup.why === "offlist";
    const why = setup.setup["hand_why"];
    this.journal.write("auto_alert", {
      stage: "t2h",
      ticker,
      price: setup.price,
      ema: finite(setup.setup["ema"]),
      proj_ema: finite(setup.setup["proj_ema"]),
      half_px: finite(setup.setup["half_px"]),
      hand_why: typeof why === "string" ? why : null,
      weak: true, // to the automation it is a gray one: the candle saver reads this line again after a restart
      off_list: offList,
      alert_id: id,
      alert_at: setup.at,
    });
    if (!offList) this.keepGrayCandles(ticker, setup.at);
  }

  private keepGrayCandles(ticker: string, alertAt: string): void {
    try {
      this.onGrayT2(ticker, alertAt);
    } catch (err) {
      this.journal.write("internal_error", { where: "onGrayT2", message: errorMessage(err) });
    }
  }

  private async decide(setup: FeedSetup, alertId: string): Promise<void> {
    if (this.closed || this.mode === "off") return;
    const now = this.clock();
    this.rollDay(now);
    const { auto } = this;
    const ticker = setup.ticker.toUpperCase();
    const fields = setup.setup;
    const ema = finite(fields["ema"]);
    const usd5K = finite(fields["usd5_k"]);
    const slopePct = finite(fields["slope_pct"]);
    const candleMin = candleMinutesOf(fields["candle_tf"]);
    const day = this.dayAt(now);

    const record = (
      action: AutoAction,
      reason: string,
      desc: string,
      extra: {
        order_id?: number | null;
        plan?: AutoPlanSummary | null;
        spread_pct?: number | null;
        delta_pct?: number | null;
      } = {},
    ): void => {
      const decision: AutoDecision = {
        at: new Date(now).toISOString(),
        alert_id: alertId,
        alert_at: setup.at,
        ticker,
        stage: "pull",
        price: setup.price,
        ema,
        mode: this.mode,
        action,
        reason,
        text: desc,
        order_id: extra.order_id ?? null,
        plan: extra.plan ?? null,
        spread_pct: extra.spread_pct ?? null,
        delta_pct: extra.delta_pct ?? null,
      };
      this.decisions.unshift(decision);
      if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
      this.journal.write("auto_decision", {
        alert_id: decision.alert_id,
        alert_at: decision.alert_at,
        ticker: decision.ticker,
        stage: decision.stage,
        price: decision.price,
        ema: decision.ema,
        mode: decision.mode,
        action: decision.action,
        reason: decision.reason,
        text: decision.text,
        order_id: decision.order_id,
        plan: decision.plan,
        spread_pct: decision.spread_pct,
        delta_pct: decision.delta_pct,
      });
      const prefix = this.mode === "watch" ? "auto [watch]" : "auto";
      this.say(
        `${prefix} ${ticker} PULL${setup.price !== null ? ` ${formatPrice(setup.price)}` : ""}` +
          `${ema !== null ? ` (EMA ${formatPrice(ema)})` : ""}: ${desc}`,
      );
      try {
        this.onDecided(decision);
      } catch (err) {
        this.journal.write("internal_error", { where: "onDecided", message: errorMessage(err) });
      }
    };

    // 1. Candle timeframe check (1m by default)
    if (auto.candleMinutes > 0 && candleMin !== auto.candleMinutes) {
      const got = fields["candle_tf"] === undefined || fields["candle_tf"] === null ? "unknown" : String(fields["candle_tf"]);
      record("skipped", "wrong_candle", `candle timeframe is ${got} (needs ${auto.candleMinutes}m)`);
      return;
    }

    // 2. Valid alert price and 20 EMA price required
    const alertPrice = setup.price;
    if (alertPrice === null || !(alertPrice > 0)) {
      record("skipped", "no_price", "the PULL alert carries no valid price");
      return;
    }
    if (ema === null || !(ema > 0)) {
      record("skipped", "no_ema", "the PULL alert carries no valid 20 EMA price");
      return;
    }

    // 3. Session hours check (04:00–16:00 NY by default) — both clock and alert must fall in the same range
    const alertMs = Date.parse(setup.at);
    if (!Number.isFinite(alertMs)) {
      record("skipped", "bad_alert", "the alert has no valid timestamp");
      return;
    }
    const range = day.open;
    if (range === null || alertMs < range.startMs || alertMs >= range.endMs) {
      record("skipped", "outside_hours", `outside trading hours (${this.hoursWords()} New York)`);
      return;
    }

    // 4. Stale alert check
    const ageMs = now - alertMs;
    if (ageMs > auto.maxAlertAgeSec * 1000) {
      record("skipped", "stale_alert", `alert is ${Math.round(ageMs / 1000)}s old (limit ${auto.maxAlertAgeSec}s)`);
      return;
    }

    // 5. Defense-in-depth Option A quality gates (mirror Pine v66)
    if (auto.minPrice > 0 && ema < auto.minPrice - 1e-9) {
      record("skipped", "low_price", `20 EMA ${formatPrice(ema)} is below minPrice ${formatUsd(auto.minPrice)}`);
      return;
    }
    if (auto.minUsd5K > 0 && (usd5K === null || usd5K < auto.minUsd5K - 1e-9)) {
      record(
        "skipped",
        "low_liquidity",
        usd5K === null
          ? `missing 5m dollar volume (needs >= $${auto.minUsd5K}K)`
          : `5m dollar volume $${Math.round(usd5K)}K is under $${auto.minUsd5K}K`,
      );
      return;
    }
    if (auto.minSlopePct > 0 && (slopePct === null || slopePct < auto.minSlopePct - 1e-9)) {
      record(
        "skipped",
        "flat_ema",
        slopePct === null
          ? `missing 5-bar EMA slope (needs >= +${auto.minSlopePct}%)`
          : `EMA slope ${slopePct.toFixed(1)}% is under +${auto.minSlopePct}%`,
      );
      return;
    }

    // 6. Daily 2-stop kill-switch
    if (auto.maxStopsPerDay > 0 && day.stops >= auto.maxStopsPerDay) {
      record(
        "skipped",
        "stop_limit",
        `${day.stops} of ${auto.maxStopsPerDay} auto stops hit today: trading stopped for the rest of the day`,
      );
      return;
    }

    // 7. Duplicate alert already on book
    const dup = this.bridge.orders().find((o) => o.asked.alert_id === alertId && usesUpAlert(o));
    if (dup !== undefined) {
      record("skipped", "duplicate_alert", `alert already has order ${dup.order_id}`);
      return;
    }

    // 8. Ticker currently open (any auto or click order working or holding shares, or active WatchOnly buy)
    const openOnTicker = this.bridge.openOrdersFor(ticker);
    const imaginedOpen =
      this.mode === "watch" &&
      (this.imagined.some((b) => b.ticker === ticker && b.untilMs > now) ||
        this.imaginedT2.some((b) => b.ticker === ticker && b.untilMs > now));
    if (openOnTicker.length > 0 || imaginedOpen) {
      record("skipped", "ticker_open", `${ticker} already has an open order or position`);
      return;
    }

    // 9. Per-ticker daily cap (max 2 trades per ticker/day on PULL)
    const realTickerTrades = this.bridge
      .orders()
      .filter((o) => isPullOrder(o) && o.ticker === ticker && o.filled_qty > 0).length;
    const watchTickerTrades = this.mode === "watch" ? (this.watchTickerCounts.get(ticker) ?? 0) : 0;
    const tickerTrades = realTickerTrades + watchTickerTrades;
    if (tickerTrades >= auto.maxPerTicker) {
      record("skipped", "ticker_done", `${ticker} already reached ${tickerTrades} of ${auto.maxPerTicker} trades today`);
      return;
    }

    // 10. Range trade budget, daily order cap, cash cap, and waiting slots
    if (range.trades >= range.maxTrades) {
      record(
        "skipped",
        "day_full",
        `${range.trades} of ${plural(range.maxTrades, "trade")} filled in ${range.window.start}–${range.window.end}`,
      );
      return;
    }
    if (day.placed >= auto.maxOrdersPerDay) {
      record("skipped", "day_full", `${day.placed} of ${auto.maxOrdersPerDay} auto orders placed today`);
      return;
    }
    const moneyWhy = this.moneyWords(range.window.amountUsd);
    if (moneyWhy !== null) {
      record("skipped", "no_cash", moneyWhy);
      return;
    }
    if (day.waiting >= auto.maxWaiting) {
      record("skipped", "no_slot", `${plural(day.waiting, "buy is", "buys are")} already waiting (max ${auto.maxWaiting})`);
      return;
    }

    // 11. Plan the resting limit order at 20 EMA + entryLimitOffsetPct
    const buy: AutoPullBuy = {
      ticker,
      alertPrice,
      limitPrice: ema,
      alertAt: setup.at,
      alertId,
      validSec: auto.entryValidSec,
      amountUsd: range.window.amountUsd,
      notAfterMs: range.endMs,
    };
    let planned: { plan: OrderPlan; goodUntilMs: number };
    try {
      planned = this.bridge.autoPullPlan(buy);
    } catch (err) {
      const code = err instanceof BridgeError ? err.code : "bad_prices";
      record("skipped", code, errorMessage(err));
      return;
    }
    if (planned.goodUntilMs - now < MIN_ENTRY_WAIT_MS) {
      record("skipped", "window_closing", `window ${range.window.start}–${range.window.end} ends too soon for a resting buy`);
      return;
    }
    const planSummary = toPlanSummary(planned.plan, ema, planned.goodUntilMs);

    // 12. Live TWS checks: bid-ask spread, anti-knife below_level, and 1-second RVD red crash bar.
    // Run in BOTH WatchOnly and On modes (fail-open if TWS is disconnected or returns no data).
    let spreadPct: number | null = null;
    let deltaPct: number | null = null;
    if (auto.maxSpreadPct > 0 || auto.entryLimitMaxBelowPct > 0) {
      const quote = await this.readLiveQuote(ticker);
      if (quote !== null) {
        spreadPct = spreadPctOf(quote.bid, quote.ask);
        if (spreadPct !== null && auto.maxSpreadPct > 0 && spreadPct > auto.maxSpreadPct + 1e-9) {
          record(
            "skipped",
            "wide_spread",
            `spread ${spreadPct}% (bid ${formatPrice(quote.bid as number)} / ask ${formatPrice(quote.ask as number)}) exceeds ${auto.maxSpreadPct}%`,
            { plan: planSummary, spread_pct: spreadPct },
          );
          return;
        }
        if (quote.ask !== null && quote.ask > 0 && auto.entryLimitMaxBelowPct > 0) {
          const belowPct = ((planned.plan.limit - quote.ask) / planned.plan.limit) * 100;
          if (belowPct > auto.entryLimitMaxBelowPct + 1e-9) {
            record(
              "skipped",
              "below_level",
              `live ask ${formatPrice(quote.ask)} is already ${belowPct.toFixed(1)}% below limit ${formatPrice(planned.plan.limit)} (max ${auto.entryLimitMaxBelowPct}%): falling knife`,
              { plan: planSummary, spread_pct: spreadPct },
            );
            return;
          }
        }
      }
    }

    if (auto.maxRedDeltaPct > 0) {
      const rvd = await this.readLiveDelta(ticker, this.clock());
      if (rvd !== null) {
        deltaPct = rvd.deltaPct;
        if (rvd.red && rvd.deltaPct <= -auto.maxRedDeltaPct + 1e-9) {
          record(
            "skipped",
            "red_delta_crash",
            `1m candle is red with ${rvd.deltaPct}% RVD delta (crash threshold -${auto.maxRedDeltaPct}%)`,
            { plan: planSummary, spread_pct: spreadPct, delta_pct: deltaPct },
          );
          return;
        }
      }
    }

    const planWords =
      `${planSummary.qty} @ ${formatPrice(planSummary.limit)}` +
      `${planSummary.take_profit !== null ? `, TP ${formatPrice(planSummary.take_profit)}` : ""}` +
      `${planSummary.stop !== null ? `, stop ${formatPrice(planSummary.stop)}` : ""}` +
      `${spreadPct !== null ? `, spread ${spreadPct}%` : ""}` +
      `${deltaPct !== null ? `, RVD ${deltaPct >= 0 ? "+" : ""}${deltaPct}%` : ""}`;

    // 13. WatchOnly: log realistic would_place without sending any order
    if (this.mode === "watch") {
      this.wouldPlaced += 1;
      this.imagined.push({ ticker, atMs: now, untilMs: planned.goodUntilMs });
      this.watchTickerCounts.set(ticker, (this.watchTickerCounts.get(ticker) ?? 0) + 1);
      record("would_place", "watch", `would rest limit ${planWords}`, {
        plan: planSummary,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
      return;
    }

    // 14. On mode: check bridge blocker + optional TWS SettledCash, then send resting limit bracket
    const blocker = this.bridge.autoBlocker();
    if (blocker !== null) {
      record("skipped", blocker.code, blocker.text, { plan: planSummary, spread_pct: spreadPct, delta_pct: deltaPct });
      return;
    }
    const cashWhy = await this.cashWords(range.window.amountUsd);
    if (cashWhy !== null) {
      record("skipped", "no_cash", cashWhy, { plan: planSummary, spread_pct: spreadPct, delta_pct: deltaPct });
      return;
    }

    try {
      const placed = await this.bridge.autoPullOrder(buy);
      const sentPlan: AutoPlanSummary = {
        qty: placed.sent.qty,
        limit: placed.sent.limit,
        ema,
        trigger: null,
        take_profit: placed.sent.take_profit,
        stop: placed.sent.stop,
        stop_limit: placed.sent.stop_limit,
        good_until: placed.sent.good_until ?? planSummary.good_until,
      };
      record("placed", "placed", `resting limit order ${placed.order_id}: ${planWords}`, {
        order_id: placed.order_id,
        plan: sentPlan,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
    } catch (err) {
      const code = err instanceof BridgeError ? err.code : "internal";
      const isFailure = !(err instanceof BridgeError) || err.status >= 500;
      record(isFailure ? "failed" : "skipped", code, errorMessage(err), {
        plan: planSummary,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
    }
  }

  // ------------------------------------------------------------- 15m 2T channel

  private recordT2(
    now: number,
    setup: FeedSetup,
    alertId: string,
    action: AutoAction,
    reason: string,
    desc: string,
    extra: {
      ema?: number | null;
      proj_ema?: number | null;
      c2_close?: number | null;
      slope_pct?: number | null;
      c1_slope_pct?: number | null;
      order_id?: number | null;
      plan?: AutoPlanSummary | null;
      spread_pct?: number | null;
      delta_pct?: number | null;
    } = {},
  ): void {
    const ticker = setup.ticker.toUpperCase();
    const ema = extra.ema !== undefined ? extra.ema : finite(setup.setup["ema"]);
    const projEma = extra.proj_ema !== undefined ? extra.proj_ema : finite(setup.setup["proj_ema"]);
    const decision: AutoDecision = {
      at: new Date(now).toISOString(),
      alert_id: alertId,
      alert_at: setup.at,
      ticker,
      stage: "t2",
      price: setup.price,
      ema,
      proj_ema: projEma,
      ...(extra.c2_close !== undefined ? { c2_close: extra.c2_close } : {}),
      ...(extra.slope_pct !== undefined ? { slope_pct: extra.slope_pct } : {}),
      ...(extra.c1_slope_pct !== undefined ? { c1_slope_pct: extra.c1_slope_pct } : {}),
      mode: this.mode,
      action,
      reason,
      text: desc,
      order_id: extra.order_id ?? null,
      plan: extra.plan ?? null,
      spread_pct: extra.spread_pct ?? null,
      delta_pct: extra.delta_pct ?? null,
    };
    this.decisions.unshift(decision);
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
    this.journal.write("auto_decision", {
      alert_id: decision.alert_id,
      alert_at: decision.alert_at,
      ticker: decision.ticker,
      stage: decision.stage,
      price: decision.price,
      ema: decision.ema,
      proj_ema: decision.proj_ema ?? null,
      c2_close: decision.c2_close ?? null,
      slope_pct: decision.slope_pct ?? null,
      c1_slope_pct: decision.c1_slope_pct ?? null,
      mode: decision.mode,
      action: decision.action,
      reason: decision.reason,
      text: decision.text,
      order_id: decision.order_id,
      plan: decision.plan,
      spread_pct: decision.spread_pct,
      delta_pct: decision.delta_pct,
    });
    const prefix = this.mode === "watch" ? "auto [watch]" : "auto";
    this.say(
      `${prefix} ${ticker} 2T${setup.price !== null ? ` ${formatPrice(setup.price)}` : ""}` +
        `${projEma !== null ? ` (Proj EMA ${formatPrice(projEma)})` : ""}: ${desc}`,
    );
    try {
      this.onDecided(decision);
    } catch (err) {
      this.journal.write("internal_error", { where: "onDecided", message: errorMessage(err) });
    }
  }

  /**
   * Arrival handler for a strong Momentum `2T` heads-up. Runs fast pre-checks immediately, then:
   * - if `waitForClose` is on and candle #2 is still open (`rem_min > 0`), schedules `decideT2`
   *   for `candle #2 close + closeSettleMs` (e.g. `:00/:15/:30/:45 + 3s`);
   * - otherwise evaluates candle #2 immediately.
   */
  private async onT2Arrive(setup: FeedSetup, alertId: string): Promise<void> {
    if (this.closed || this.mode === "off" || !this.t2.enabled) return;
    const now = this.clock();
    this.rollDay(now);
    const { t2 } = this;
    const ticker = setup.ticker.toUpperCase();
    const fields = setup.setup;
    const ema = finite(fields["ema"]);
    const projEma = finite(fields["proj_ema"]);
    const usd30K = finite(fields["usd30_k"]);
    const slopePct = finite(fields["slope_pct"]);
    const remMin = finite(fields["rem_min"]);
    const candleMin = candleMinutesOf(fields["candle_tf"], 15);
    const t2Day = this.t2DayAt(now);

    const skip = (reason: string, desc: string): void => this.recordT2(now, setup, alertId, "skipped", reason, desc);

    // 1. Candle timeframe check (15m by default)
    if (t2.candleMinutes > 0 && candleMin !== t2.candleMinutes) {
      const got = fields["candle_tf"] === undefined || fields["candle_tf"] === null ? "unknown" : String(fields["candle_tf"]);
      skip("wrong_candle", `2T candle timeframe is ${got} (needs ${t2.candleMinutes}m)`);
      return;
    }

    // 2. Valid alert price required
    const alertPrice = setup.price;
    if (alertPrice === null || !(alertPrice > 0)) {
      skip("no_price", "the 2T alert carries no valid price");
      return;
    }

    // 3. Session hours check (07:00–16:00 NY by default)
    const alertMs = Date.parse(setup.at);
    if (!Number.isFinite(alertMs)) {
      skip("bad_alert", "the alert has no valid timestamp");
      return;
    }
    const range = t2Day.open;
    if (range === null || alertMs < range.startMs || alertMs >= range.endMs) {
      skip("outside_hours", `outside 2T trading hours (${this.hoursWords(t2.windows)} New York)`);
      return;
    }

    // 4. Arrival staleness check (checked before any deliberate wait for candle #2 close)
    const ageMs = now - alertMs;
    if (ageMs > t2.maxAlertAgeSec * 1000) {
      skip("stale_alert", `alert is ${Math.round(ageMs / 1000)}s old (limit ${t2.maxAlertAgeSec}s)`);
      return;
    }

    // 5. Defense-in-depth alert-level gates (fail fast before waiting 3 min)
    if (t2.minPrice > 0 && alertPrice < t2.minPrice - 1e-9) {
      skip("low_price", `price ${formatPrice(alertPrice)} is below 2T minPrice ${formatUsd(t2.minPrice)}`);
      return;
    }
    if (t2.minUsd30K > 0 && (usd30K === null || usd30K < t2.minUsd30K - 1e-9)) {
      skip(
        "low_liquidity",
        usd30K === null
          ? `missing 30m dollar volume (needs >= $${t2.minUsd30K}K)`
          : `30m dollar volume $${Math.round(usd30K)}K is under $${t2.minUsd30K}K`,
      );
      return;
    }
    if (t2.minSlopePct > 0 && slopePct !== null && slopePct < t2.minSlopePct - 1e-9) {
      skip("flat_ema", `15m EMA slope ${slopePct.toFixed(1)}% is under +${t2.minSlopePct}%`);
      return;
    }
    if (t2.maxSlopePct > 0 && slopePct !== null && slopePct >= t2.maxSlopePct - 1e-9) {
      skip("parabolic_ema", `15m EMA slope ${slopePct.toFixed(1)}% is parabolic (>= +${t2.maxSlopePct}%)`);
      return;
    }

    // 6. Fast-fail if 2T kill-switch already hit or duplicate alert already on book
    if (t2.maxStopsPerDay > 0 && t2Day.stops >= t2.maxStopsPerDay) {
      skip(
        "stop_limit",
        `${t2Day.stops} of ${t2.maxStopsPerDay} 2T stops hit today: 2T trading stopped for the rest of the day`,
      );
      return;
    }
    const dup = this.bridge.orders().find((o) => o.asked.alert_id === alertId && usesUpAlert(o));
    if (dup !== undefined) {
      skip("duplicate_alert", `alert already has order ${dup.order_id}`);
      return;
    }

    // 7. Compute candle #2 close boundary (aligned to UTC/NY 15m clock)
    const candleMs = t2.candleMinutes * 60_000;
    const isEarlyHeadsUp = remMin !== null && remMin > 0;
    // Counted from the alert's own `rem` (minutes left when it fired), not from when it reached the
    // server (`at`): a heads-up of the last minute can arrive after the quarter-hour, and counting from
    // there waited for the NEXT candle and judged that one, 15 minutes late (fixed 2026-12-22).
    const bucketCloseMs = Math.round((alertMs + (isEarlyHeadsUp ? remMin * 60_000 : 0)) / candleMs) * candleMs;
    const readyAtMs = bucketCloseMs + t2.closeSettleMs;

    // If candle #2 closes at/after window end (e.g. 15:57 NY -> 16:00 NY after-hours), skip now.
    if (range.endMs - Math.max(now, readyAtMs) < MIN_ENTRY_WAIT_MS) {
      skip(
        "window_closing",
        `${t2.candleMinutes}m candle #2 closes too close to or after ${range.window.end} New York`,
      );
      return;
    }

    if (t2.waitForClose && isEarlyHeadsUp && now < readyAtMs) {
      const key = `${ticker}|${bucketCloseMs}`;
      if (this.pendingT2.has(key)) {
        skip("duplicate_candle", `${ticker} is already waiting for this ${t2.candleMinutes}m candle #2 close`);
        return;
      }
      const delayMs = Math.max(0, readyAtMs - now);
      const timer = setTimeout(() => {
        const current = this.pendingT2.get(key);
        if (current === undefined || current.alertId !== alertId) return;
        this.pendingT2.delete(key);
        this.enqueue(() => this.decideT2(setup, alertId, bucketCloseMs));
      }, delayMs);
      timer.unref();
      this.pendingT2.set(key, {
        key,
        ticker,
        alertId,
        setup,
        bucketCloseMs,
        readyAtMs,
        price: setup.price,
        ema,
        projEma,
        timer,
      });
      this.journal.write("auto_t2_waiting", {
        ticker,
        alert_id: alertId,
        alert_at: setup.at,
        ready_at: new Date(readyAtMs).toISOString(),
        rem_min: remMin,
        price: setup.price,
        ema,
        proj_ema: projEma,
      });
      const prefix = this.mode === "watch" ? "auto [watch]" : "auto";
      this.say(
        `${prefix} ${ticker} 2T ${formatPrice(alertPrice)}: heads-up (rem ${Math.round(remMin)}m), ` +
          `waiting for ${t2.candleMinutes}m candle #2 close at ${new Date(readyAtMs).toTimeString().slice(0, 8)}`,
      );
      return;
    }

    await this.decideT2(setup, alertId, bucketCloseMs);
  }

  /**
   * Evaluates a `2T` candidate right after candle #2 closes: confirms candle #2 closed >= EMA 7
   * (EMA 7 > EMA 20, clean candle #1 & #2 slopes) from live TWS 15m candles, computes candle #3's
   * fresh Projected EMA 7, checks spread / anti-knife / 1s RVD, and rests a STATIC GTD limit buy.
   */
  private async decideT2(setup: FeedSetup, alertId: string, bucketCloseMs: number): Promise<void> {
    if (this.closed || this.mode === "off" || !this.t2.enabled) return;
    const now = this.clock();
    this.rollDay(now);
    const { t2 } = this;
    const ticker = setup.ticker.toUpperCase();
    const fields = setup.setup;
    const alertEma = finite(fields["ema"]);
    const alertProjEma = finite(fields["proj_ema"]);
    const t2Day = this.t2DayAt(now);

    const record = (
      action: AutoAction,
      reason: string,
      desc: string,
      extra: Parameters<AutoTrader["recordT2"]>[6] = {},
    ): void => this.recordT2(now, setup, alertId, action, reason, desc, extra);

    // 1. Active 2T window check at placement time
    const range = t2Day.open;
    if (range === null || now >= range.endMs) {
      record("skipped", "outside_hours", `outside 2T trading hours (${this.hoursWords(t2.windows)} New York)`);
      return;
    }

    // 2. Don't place late if candle #2 closed too long ago (e.g. long disconnect / queue lag)
    const maxLateMs = Math.max(90_000, t2.closeSettleMs + 60_000);
    if (now - bucketCloseMs > maxLateMs) {
      record("skipped", "stale_alert", `${t2.candleMinutes}m candle #2 closed ${Math.round((now - bucketCloseMs) / 1000)}s ago`);
      return;
    }

    // 3. Daily 2T stop kill-switch
    if (t2.maxStopsPerDay > 0 && t2Day.stops >= t2.maxStopsPerDay) {
      record(
        "skipped",
        "stop_limit",
        `${t2Day.stops} of ${t2.maxStopsPerDay} 2T stops hit today: 2T trading stopped for the rest of the day`,
      );
      return;
    }

    // 4. Duplicate alert already on book
    const dup = this.bridge.orders().find((o) => o.asked.alert_id === alertId && usesUpAlert(o));
    if (dup !== undefined) {
      record("skipped", "duplicate_alert", `alert already has order ${dup.order_id}`);
      return;
    }

    // 5. Ticker currently open across ALL channels (real orders + WatchOnly PULL & 2T)
    const openOnTicker = this.bridge.openOrdersFor(ticker);
    const imaginedOpen =
      this.mode === "watch" &&
      (this.imagined.some((b) => b.ticker === ticker && b.untilMs > now) ||
        this.imaginedT2.some((b) => b.ticker === ticker && b.untilMs > now));
    if (openOnTicker.length > 0 || imaginedOpen) {
      record("skipped", "ticker_open", `${ticker} already has an open order or position`);
      return;
    }

    // 6. Per-ticker daily 2T cap (max 2 trades/ticker/day)
    const realTickerTrades = this.bridge
      .orders()
      .filter((o) => isT2Order(o) && o.ticker === ticker && o.filled_qty > 0).length;
    const watchTickerTrades = this.mode === "watch" ? (this.watchT2TickerCounts.get(ticker) ?? 0) : 0;
    const tickerTrades = realTickerTrades + watchTickerTrades;
    if (tickerTrades >= t2.maxPerTicker) {
      record("skipped", "ticker_done", `${ticker} already reached ${tickerTrades} of ${t2.maxPerTicker} 2T trades today`);
      return;
    }

    // 7. Range trade budget ($500 × 6 = $3,000), daily order cap, shared cash cap, waiting slots
    if (range.trades >= range.maxTrades) {
      record(
        "skipped",
        "day_full",
        `${range.trades} of ${plural(range.maxTrades, "2T trade")} filled in ${range.window.start}–${range.window.end}`,
      );
      return;
    }
    if (t2Day.placed >= t2.maxOrdersPerDay) {
      record("skipped", "day_full", `${t2Day.placed} of ${t2.maxOrdersPerDay} 2T orders placed today`);
      return;
    }
    const moneyWhy = this.moneyWords(range.window.amountUsd);
    if (moneyWhy !== null) {
      record("skipped", "no_cash", moneyWhy);
      return;
    }
    if (t2Day.waiting >= t2.maxWaiting) {
      record("skipped", "no_slot", `${plural(t2Day.waiting, "2T buy is", "2T buys are")} already waiting (max ${t2.maxWaiting})`);
      return;
    }

    // 8. Live TWS 15m candle #2 close confirmation + fresh candle #3 Projected EMA 7
    let c2Ema = alertEma;
    let projEma = alertProjEma ?? alertEma;
    let c2Close: number | null = null;
    let slopePct = finite(fields["slope_pct"]);
    let c1SlopePct: number | null = null;
    let unconfirmedNote = "";

    if (t2.confirmClose) {
      const candleMs = t2.candleMinutes * 60_000;
      const isFreshC2 = (r: AutoT2Reading | null): r is AutoT2Reading =>
        r !== null && r.c2TimeSec * 1000 + candleMs >= bucketCloseMs - 60_000;

      let reading = await this.readT2Candles(ticker, now);
      if (!isFreshC2(reading) && this.t2RetryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.t2RetryDelayMs));
        if (this.closed || this.state.auto.mode === "off") return;
        reading = await this.readT2Candles(ticker, this.clock());
      }

      if (isFreshC2(reading)) {
        c2Ema = reading.emaFast;
        projEma = reading.projEma;
        c2Close = reading.c2Close;
        slopePct = reading.slopePct;
        c1SlopePct = reading.c1SlopePct;
        const meta = { ema: c2Ema, proj_ema: projEma, c2_close: c2Close, slope_pct: slopePct, c1_slope_pct: c1SlopePct };

        // Must hold fast EMA on candle #2's actual close (0.1% feed-rounding slack).
        if (reading.c2Close < reading.emaFast * 0.999) {
          record(
            "skipped",
            "c2_broke_ema",
            `${t2.candleMinutes}m candle #2 closed at ${formatPrice(reading.c2Close)} below EMA ${t2.emaLen} ${formatPrice(reading.emaFast)} — broke before close`,
            meta,
          );
          return;
        }
        // Fast EMA must still sit above slow EMA (EMA 7 > EMA 20).
        if (t2.slowEmaLen > 0 && reading.emaSlow !== null && reading.emaFast <= reading.emaSlow) {
          record(
            "skipped",
            "c2_trend_lost",
            `${t2.candleMinutes}m EMA ${t2.emaLen} (${formatPrice(reading.emaFast)}) is not above EMA ${t2.slowEmaLen} (${formatPrice(reading.emaSlow)}) at close`,
            meta,
          );
          return;
        }
        // Candle #2 EMA slope bounds [minSlopePct, maxSlopePct).
        if (t2.minSlopePct > 0 && reading.slopePct < t2.minSlopePct - 1e-9) {
          record(
            "skipped",
            "flat_ema",
            `closed ${t2.candleMinutes}m EMA slope ${reading.slopePct.toFixed(1)}% is under +${t2.minSlopePct}%`,
            meta,
          );
          return;
        }
        if (t2.maxSlopePct > 0 && reading.slopePct >= t2.maxSlopePct - 1e-9) {
          record(
            "skipped",
            "parabolic_ema",
            `closed ${t2.candleMinutes}m EMA slope ${reading.slopePct.toFixed(1)}% is parabolic (>= +${t2.maxSlopePct}%)`,
            meta,
          );
          return;
        }
        // Candle #1 rising EMA slope (v71 filter: cuts chop-into-POP spikes like KITT/MODD).
        if (t2.minC1SlopePct > 0 && reading.c1SlopePct !== null && reading.c1SlopePct < t2.minC1SlopePct - 1e-9) {
          record(
            "skipped",
            "flat_c1_ema",
            `candle #1 EMA slope ${reading.c1SlopePct.toFixed(1)}% is under +${t2.minC1SlopePct}% (flat chop before spike)`,
            meta,
          );
          return;
        }
      } else if (this.mode === "on") {
        record(
          "skipped",
          "no_c2_candles",
          `could not confirm ${t2.candleMinutes}m candle #2 close from TWS: refusing unverified 2T buy`,
        );
        return;
      } else {
        unconfirmedNote = " [unconfirmed: no TWS 15m bars]";
      }
    }

    if (projEma === null || !(projEma > 0)) {
      record("skipped", "no_ema", "the 2T setup carries no valid Projected EMA price");
      return;
    }
    if (t2.minPrice > 0 && projEma < t2.minPrice - 1e-9) {
      record("skipped", "low_price", `Proj EMA ${formatPrice(projEma)} is below 2T minPrice ${formatUsd(t2.minPrice)}`, {
        ema: c2Ema,
        proj_ema: projEma,
        c2_close: c2Close,
        slope_pct: slopePct,
        c1_slope_pct: c1SlopePct,
      });
      return;
    }

    // 9. Plan the STATIC resting limit order @ candle #3 Projected 15m EMA 7 + 0.5% (60m GTD, Follow OFF)
    const refPrice = c2Close ?? setup.price ?? projEma;
    const buy: AutoT2Buy = {
      ticker,
      alertPrice: refPrice,
      limitPrice: projEma,
      alertAt: setup.at,
      alertId,
      validSec: t2.entryValidSec,
      amountUsd: range.window.amountUsd,
      notAfterMs: range.endMs,
    };
    let planned: { plan: OrderPlan; goodUntilMs: number };
    try {
      planned = this.bridge.autoT2Plan(buy);
    } catch (err) {
      const code = err instanceof BridgeError ? err.code : "bad_prices";
      record("skipped", code, errorMessage(err), {
        ema: c2Ema,
        proj_ema: projEma,
        c2_close: c2Close,
        slope_pct: slopePct,
        c1_slope_pct: c1SlopePct,
      });
      return;
    }
    if (planned.goodUntilMs - now < MIN_ENTRY_WAIT_MS) {
      record("skipped", "window_closing", `2T window ${range.window.start}–${range.window.end} ends too soon for a resting buy`);
      return;
    }
    const planSummary = toPlanSummary(planned.plan, c2Ema ?? projEma, planned.goodUntilMs, projEma);
    const meta = {
      ema: c2Ema,
      proj_ema: projEma,
      c2_close: c2Close,
      slope_pct: slopePct,
      c1_slope_pct: c1SlopePct,
      plan: planSummary,
    };

    // 10. Live TWS microstructure checks: bid-ask spread, anti-knife below_level, 1s RVD crash bar
    let spreadPct: number | null = null;
    let deltaPct: number | null = null;
    if (t2.maxSpreadPct > 0 || t2.entryLimitMaxBelowPct > 0) {
      const quote = await this.readLiveQuote(ticker);
      if (quote !== null) {
        spreadPct = spreadPctOf(quote.bid, quote.ask);
        if (spreadPct !== null && t2.maxSpreadPct > 0 && spreadPct > t2.maxSpreadPct + 1e-9) {
          record(
            "skipped",
            "wide_spread",
            `spread ${spreadPct}% (bid ${formatPrice(quote.bid as number)} / ask ${formatPrice(quote.ask as number)}) exceeds ${t2.maxSpreadPct}%`,
            { ...meta, spread_pct: spreadPct },
          );
          return;
        }
        if (quote.ask !== null && quote.ask > 0 && t2.entryLimitMaxBelowPct > 0) {
          const belowPct = ((planned.plan.limit - quote.ask) / planned.plan.limit) * 100;
          if (belowPct > t2.entryLimitMaxBelowPct + 1e-9) {
            record(
              "skipped",
              "below_level",
              `live ask ${formatPrice(quote.ask)} is already ${belowPct.toFixed(1)}% below limit ${formatPrice(planned.plan.limit)} (max ${t2.entryLimitMaxBelowPct}%): falling knife`,
              { ...meta, spread_pct: spreadPct },
            );
            return;
          }
        }
      }
    }

    if (t2.maxRedDeltaPct > 0) {
      const rvd = await this.readLiveDelta(ticker, this.clock());
      if (rvd !== null) {
        deltaPct = rvd.deltaPct;
        if (rvd.red && rvd.deltaPct <= -t2.maxRedDeltaPct + 1e-9) {
          record(
            "skipped",
            "red_delta_crash",
            `1m candle is red with ${rvd.deltaPct}% RVD delta (crash threshold -${t2.maxRedDeltaPct}%)`,
            { ...meta, spread_pct: spreadPct, delta_pct: deltaPct },
          );
          return;
        }
      }
    }

    const planWords =
      `${planSummary.qty} @ ${formatPrice(planSummary.limit)}` +
      `${planSummary.take_profit !== null ? `, TP ${formatPrice(planSummary.take_profit)}` : ""}` +
      `${planSummary.stop !== null ? `, stop ${formatPrice(planSummary.stop)}` : ""}` +
      `${c2Close !== null ? `, c2 ${formatPrice(c2Close)}` : ""}` +
      `${slopePct !== null ? `, slp +${slopePct.toFixed(1)}%` : ""}` +
      `${c1SlopePct !== null ? `/c1 +${c1SlopePct.toFixed(1)}%` : ""}` +
      `${spreadPct !== null ? `, spread ${spreadPct}%` : ""}` +
      `${deltaPct !== null ? `, RVD ${deltaPct >= 0 ? "+" : ""}${deltaPct}%` : ""}` +
      unconfirmedNote;

    // 11. WatchOnly: log realistic would_place without sending any order
    if (this.mode === "watch") {
      this.wouldPlacedT2 += 1;
      this.imaginedT2.push({ ticker, atMs: now, untilMs: planned.goodUntilMs });
      this.watchT2TickerCounts.set(ticker, (this.watchT2TickerCounts.get(ticker) ?? 0) + 1);
      record("would_place", "watch", `would rest static 2T limit ${planWords}`, {
        ...meta,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
      return;
    }

    // 12. On mode: check bridge blocker + optional TWS SettledCash, then place STATIC limit bracket
    const blocker = this.bridge.autoBlocker();
    if (blocker !== null) {
      record("skipped", blocker.code, blocker.text, { ...meta, spread_pct: spreadPct, delta_pct: deltaPct });
      return;
    }
    const cashWhy = await this.cashWords(range.window.amountUsd);
    if (cashWhy !== null) {
      record("skipped", "no_cash", cashWhy, { ...meta, spread_pct: spreadPct, delta_pct: deltaPct });
      return;
    }

    try {
      const placed = await this.bridge.autoT2Order(buy);
      const sentPlan: AutoPlanSummary = {
        qty: placed.sent.qty,
        limit: placed.sent.limit,
        ema: c2Ema ?? projEma,
        proj_ema: projEma,
        trigger: null,
        take_profit: placed.sent.take_profit,
        stop: placed.sent.stop,
        stop_limit: placed.sent.stop_limit,
        good_until: placed.sent.good_until ?? planSummary.good_until,
      };
      record("placed", "placed", `static 2T limit order ${placed.order_id}: ${planWords}`, {
        ...meta,
        order_id: placed.order_id,
        plan: sentPlan,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
    } catch (err) {
      const code = err instanceof BridgeError ? err.code : "internal";
      const isFailure = !(err instanceof BridgeError) || err.status >= 500;
      record(isFailure ? "failed" : "skipped", code, errorMessage(err), {
        ...meta,
        spread_pct: spreadPct,
        delta_pct: deltaPct,
      });
    }
  }

  private async readT2Candles(ticker: string, nowMs: number): Promise<AutoT2Reading | null> {
    try {
      return await this.bridge.autoT2Reading(ticker, nowMs, {
        emaLen: this.t2.emaLen,
        slowEmaLen: this.t2.slowEmaLen,
        candleMinutes: this.t2.candleMinutes,
      });
    } catch {
      return null;
    }
  }

  private async readLiveQuote(ticker: string): Promise<AutoQuote | null> {
    try {
      return await this.bridge.autoQuote(ticker, this.spreadWaitMs);
    } catch {
      return null;
    }
  }

  private async readLiveDelta(ticker: string, nowMs: number) {
    try {
      const bars = await this.bridge.autoSecondCandles(ticker, nowMs, RVD_LOOKBACK_SEC);
      return pullCandleDelta(bars, nowMs / 1000);
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------- ranges & accounting

  private rangesOn(instantMs: number, windows: readonly AutoWindow[] = this.auto.windows): Array<{ window: AutoWindow; startMs: number; endMs: number }> {
    const day = nyDate(instantMs);
    return windows.map((window) => ({
      window,
      startMs: nyInstant(day, minutesOfDay(window.start) ?? 0),
      endMs: nyInstant(day, minutesOfDay(window.end) ?? 0),
    }));
  }

  private dayForChannel(
    now: number,
    windows: readonly AutoWindow[],
    match: (record: OrderRecord) => boolean,
    imagined: ImaginedBuy[],
    wouldPlaced: number,
  ): { day: Day; activeImagined: ImaginedBuy[] } {
    const ranges: Range[] = this.rangesOn(now, windows).map((range) => ({
      ...range,
      open: now >= range.startMs && now < range.endMs,
      maxTrades: windowTrades(range.window),
      placed: 0,
      trades: 0,
      waiting: 0,
    }));
    const of = (ms: number): Range | undefined => ranges.find((range) => ms >= range.startMs && ms < range.endMs);
    const today = this.bridge.orders().filter(match);
    let trades = 0;
    let waiting = 0;
    let stops = 0;
    for (const record of today) {
      const range = of(Date.parse(record.placed_at));
      const traded = record.filled_qty > 0;
      const waits = !traded && !isDone(record.status);
      if (traded) trades += 1;
      if (waits) waiting += 1;
      if (isStoppedAutoOrder(record)) stops += 1;
      if (range === undefined) continue;
      range.placed += 1;
      if (traded) range.trades += 1;
      if (waits) range.waiting += 1;
    }
    let placed = today.length;
    let activeImagined = imagined;
    if (this.mode === "watch") {
      activeImagined = imagined.filter((buy) => buy.untilMs > now);
      for (const buy of activeImagined) {
        waiting += 1;
        const range = of(buy.atMs);
        if (range !== undefined) range.waiting += 1;
      }
      placed += wouldPlaced;
    }
    const held = this.bridge.allOrders().filter((o) => match(o) && o.held_qty > 0).length;
    return {
      day: { ranges, open: ranges.find((range) => range.open) ?? null, placed, trades, waiting, held, stops },
      activeImagined,
    };
  }

  private dayAt(now: number): Day {
    const { day, activeImagined } = this.dayForChannel(now, this.auto.windows, isPullOrder, this.imagined, this.wouldPlaced);
    this.imagined = activeImagined;
    return day;
  }

  private t2DayAt(now: number): Day {
    const { day, activeImagined } = this.dayForChannel(now, this.t2.windows, isT2Order, this.imaginedT2, this.wouldPlacedT2);
    this.imaginedT2 = activeImagined;
    return day;
  }

  private moneyAt(): { spent: number; held: number; free: number | null } {
    const costOf = (record: OrderRecord, qty: number): number => qty * (record.avg_fill_price ?? record.sent.limit);
    let spent = 0;
    for (const record of this.bridge.orders()) {
      if (record.source === "auto" && record.filled_qty > 0) spent += costOf(record, record.filled_qty);
    }
    for (const record of this.bridge.allOrders()) {
      if (record.source !== "auto" || record.held_qty <= 0) continue;
      const placedMs = Date.parse(record.placed_at);
      if (!Number.isFinite(placedMs) || nyDate(placedMs) === this.day) continue;
      const cost = costOf(record, record.held_qty);
      if (cost > (this.carried.get(record.order_id) ?? 0)) this.carried.set(record.order_id, cost);
    }
    let held = 0;
    for (const cost of this.carried.values()) held += cost;
    spent = Math.round(spent * 100) / 100;
    held = Math.round(held * 100) / 100;
    const free = this.auto.cashUsd > 0 ? Math.round((this.auto.cashUsd - spent - held) * 100) / 100 : null;
    return { spent, held, free };
  }

  private moneyWords(amountUsd: number): string | null {
    const money = this.moneyAt();
    if (money.free === null || money.free + 0.005 >= amountUsd) return null;
    const used = money.spent + money.held;
    const parts =
      money.held > 0 ? ` (today's buys ${formatUsd(money.spent)}, positions from an earlier day ${formatUsd(money.held)})` : "";
    return `${formatUsd(used)} of the day's ${formatUsd(this.auto.cashUsd)} is spent${parts}: a ${formatUsd(amountUsd)} buy does not fit`;
  }

  private async cashWords(amountUsd: number): Promise<string | null> {
    if (!this.auto.checkCash) return null;
    let cash: SettledCash;
    try {
      cash = await this.bridge.settledCash();
    } catch (err) {
      cash = { usd: null, error: errorMessage(err) };
    }
    this.lastCash = { ...cash, at: new Date(this.clock()).toISOString() };
    if (cash.usd === null) return `the account's settled cash is not known (${cash.error ?? "TWS did not say"})`;
    if (cash.usd + 0.005 < amountUsd) return `the account's settled cash is ${formatUsd(cash.usd)}: a ${formatUsd(amountUsd)} buy does not fit`;
    return null;
  }

  private onMoneySpent(): void {
    if (this.auto.cashUsd <= 0) return;
    this.rollDay(this.clock());
    const money = this.moneyAt();
    const amounts = [
      ...(this.auto.pullEnabled ? this.auto.windows.map((w) => w.amountUsd) : []),
      ...(this.t2.enabled ? this.t2.windows.map((w) => w.amountUsd) : []),
    ];
    if (amounts.length === 0) return;
    const smallest = Math.min(...amounts);
    if (money.free === null || money.free + 0.005 >= smallest) return;
    this.clearPendingT2();
    const waiting = this.bridge
      .orders()
      .filter((record) => record.source === "auto" && record.filled_qty === 0 && !isDone(record.status) && record.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const cancelled = this.bridge.cancelAutoWaiting(`the day's money is spent (${formatUsd(money.spent + money.held)} of ${formatUsd(this.auto.cashUsd)})`);
    this.journal.write("auto_cash_full", {
      cash_usd: this.auto.cashUsd,
      spent_usd: money.spent,
      held_usd: money.held,
      cancelled,
    });
  }

  private onStopLimitHit(stage: AutoStage): void {
    const maxStops = stage === "t2" ? this.t2.maxStopsPerDay : this.auto.maxStopsPerDay;
    if (maxStops <= 0) return;
    this.rollDay(this.clock());
    const match = stage === "t2" ? isT2Order : isPullOrder;
    const stops = this.bridge.orders().filter((record) => match(record) && isStoppedAutoOrder(record)).length;
    if (stops < maxStops) return;
    if (stage === "t2") this.clearPendingT2();
    const waiting = this.bridge
      .orders()
      .filter((record) => match(record) && record.filled_qty === 0 && !isDone(record.status) && record.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const label = stage === "t2" ? "2T" : "PULL";
    const cancelled = this.bridge.cancelAutoWaiting(
      `daily ${label} stop kill-switch reached (${stops} of ${maxStops} stops)`,
      match,
    );
    this.journal.write("auto_stop_limit", {
      stage,
      stops,
      max_stops: maxStops,
      cancelled,
    });
  }

  private hoursWords(windows: readonly AutoWindow[] = this.auto.windows): string {
    return windows.map((window) => `${window.start}–${window.end}`).join(", ");
  }

  private onOrderChanged(record: OrderRecord): void {
    if (this.closed || record.source !== "auto" || !(record.filled_qty > 0)) return;
    const stage: AutoStage = isT2Order(record) ? "t2" : "pull";
    const match = stage === "t2" ? isT2Order : isPullOrder;
    const windows = stage === "t2" ? this.t2.windows : this.auto.windows;
    this.onMoneySpent();
    if (isStoppedAutoOrder(record)) this.onStopLimitHit(stage);

    const placedMs = Date.parse(record.placed_at);
    if (!Number.isFinite(placedMs)) return;
    const range = this.rangesOn(placedMs, windows).find((candidate) => placedMs >= candidate.startMs && placedMs < candidate.endMs);
    if (range === undefined) return;
    const within = (other: OrderRecord): boolean => {
      const ms = Date.parse(other.placed_at);
      return match(other) && ms >= range.startMs && ms < range.endMs;
    };
    const inRange = this.bridge.allOrders().filter(within);
    const trades = inRange.filter((other) => other.filled_qty > 0).length;
    const maxTrades = windowTrades(range.window);
    if (trades < maxTrades) return;
    if (stage === "t2") this.clearPendingT2();
    const waiting = inRange.filter((other) => other.filled_qty === 0 && !isDone(other.status) && other.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const hours = `${range.window.start}–${range.window.end}`;
    const cancelled = this.bridge.cancelAutoWaiting(`the range ${hours} has its ${plural(maxTrades, "trade")}`, within);
    this.journal.write("auto_range_full", {
      stage,
      start: range.window.start,
      end: range.window.end,
      trades,
      max_trades: maxTrades,
      cancelled,
    });
  }

  private blockedChannel(
    day: Day,
    feed: FeedStatus,
    cfg: {
      enabled: boolean;
      maxStopsPerDay: number;
      maxOrdersPerDay: number;
      maxWaiting: number;
      windows: readonly AutoWindow[];
      label: string;
    },
  ): { code: AutoBlocked; text: string } | null {
    if (!cfg.enabled) return { code: "off", text: `${cfg.label} is disabled in config.json.` };
    if (this.mode === "off") return { code: "off", text: "The automation is off." };
    if (this.mode === "watch") {
      return { code: "watch", text: `Watch only: ${this.activeChannelsLabel()} logs what it would do and places nothing.` };
    }
    const blocker = this.bridge.autoBlocker();
    if (blocker !== null) {
      const sentence = `${blocker.text.charAt(0).toUpperCase()}${blocker.text.slice(1)}`;
      return { code: blocker.code, text: `${sentence}: the automation places nothing.` };
    }
    if (this.state.feed === null) {
      return { code: "no_feed", text: "No alerts are coming in: the helper has not been told where the server is yet." };
    }
    if (feed.state !== "connected") {
      return { code: "no_feed", text: `No alerts are coming in: ${feed.error ?? "connecting to the server"}.` };
    }
    if (cfg.maxStopsPerDay > 0 && day.stops >= cfg.maxStopsPerDay) {
      return {
        code: "stop_limit",
        text: `Daily kill-switch active: ${day.stops} of ${cfg.maxStopsPerDay} ${cfg.label} stops hit today. No more buys until tomorrow.`,
      };
    }
    const range = day.open;
    if (range === null) {
      return {
        code: "outside_hours",
        text: `Outside its hours (${this.hoursWords(cfg.windows)} New York): it buys nothing now. Open positions are still watched.`,
      };
    }
    if (range.trades >= range.maxTrades) {
      return {
        code: "day_full",
        text: `${range.trades} of ${plural(range.maxTrades, "trade")} filled in this range (${range.window.start}–${range.window.end}): it buys nothing more in it.`,
      };
    }
    if (day.placed >= cfg.maxOrdersPerDay) {
      return { code: "day_full", text: `${day.placed} buys placed today (the limit is ${cfg.maxOrdersPerDay}): it buys nothing more today.` };
    }
    const money = this.moneyWords(range.window.amountUsd);
    if (money !== null) {
      return { code: "no_cash", text: `${money}. It buys nothing more today.` };
    }
    if (day.waiting >= cfg.maxWaiting) {
      return { code: "no_slot", text: `${plural(day.waiting, "buy is", "buys are")} waiting (at most ${cfg.maxWaiting} at once): the next goes out when one fills or ends.` };
    }
    return null;
  }

  private rollDay(now: number): void {
    const today = nyDate(now);
    if (today === this.day) return;
    this.day = today;
    this.clearPendingT2();
    this.seen = new Set();
    this.decisions = [];
    this.strongPulls = 0;
    this.weakPulls = 0;
    this.strongT2s = 0;
    this.weakT2s = 0;
    this.offlistT2s = 0;
    this.imagined = [];
    this.wouldPlaced = 0;
    this.watchTickerCounts = new Map();
    this.imaginedT2 = [];
    this.wouldPlacedT2 = 0;
    this.watchT2TickerCounts = new Map();
    this.carried = new Map();
  }

  private restore(): void {
    const now = this.clock();
    for (const event of this.journal.readDay(this.day)) {
      if (event["type"] === "auto_alert") {
        const stage = event["stage"];
        if (stage !== "pull" && stage !== "t2" && stage !== "t2h") continue;
        const id = text(event["alert_id"]);
        if (id === null || this.seen.has(id)) continue;
        this.seen.add(id);
        if (stage === "pull") {
          if (event["weak"] === true) this.weakPulls += 1;
        } else if (stage === "t2") {
          if (event["weak"] === true) this.weakT2s += 1;
          else if (event["off_list"] === true) this.offlistT2s += 1;
        }
      } else if (event["type"] === "auto_decision") {
        const decision = decisionFromJournal(event);
        if (decision === null || this.seen.has(decision.alert_id)) continue;
        this.seen.add(decision.alert_id);
        if (decision.stage === "t2") this.strongT2s += 1;
        else this.strongPulls += 1;
        this.decisions.unshift(decision);
        if (decision.action !== "would_place") continue;
        const until = decision.plan?.good_until ?? null;
        const untilMs = until === null ? Number.NaN : Date.parse(until);
        const atMs = Date.parse(decision.at);
        if (decision.stage === "t2") {
          this.wouldPlacedT2 += 1;
          this.watchT2TickerCounts.set(decision.ticker, (this.watchT2TickerCounts.get(decision.ticker) ?? 0) + 1);
          if (Number.isFinite(untilMs) && untilMs > now) {
            this.imaginedT2.push({ ticker: decision.ticker, atMs: Number.isFinite(atMs) ? atMs : now, untilMs });
          }
        } else {
          this.wouldPlaced += 1;
          this.watchTickerCounts.set(decision.ticker, (this.watchTickerCounts.get(decision.ticker) ?? 0) + 1);
          if (Number.isFinite(untilMs) && untilMs > now) {
            this.imagined.push({ ticker: decision.ticker, atMs: Number.isFinite(atMs) ? atMs : now, untilMs });
          }
        }
      }
    }
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
  }
}
