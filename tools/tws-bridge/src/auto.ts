import { isDone, usesUpAlert } from "./book.js";
import type { OrderRecord } from "./book.js";
import { MIN_ENTRY_WAIT_MS } from "./bridge.js";
import type { AutoBlocker, AutoPullBuy, AutoQuote, SettledCash } from "./bridge.js";
import { minutesOfDay, windowTrades } from "./config.js";
import type { AutoConfig, AutoWindow, Config } from "./config.js";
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
/** Seconds of 1-second bars requested from TWS for the live RVD red-crash-bar filter. */
const RVD_LOOKBACK_SEC = 120;
/** Cap on the feed token length accepted by `POST /auto/feed`. */
const MAX_FEED_TOKEN = 256;

export type AutoAction = "placed" | "would_place" | "skipped" | "failed";

/** Why `GET /auto` says the automation is not buying right now; null = ready and waiting for a cyan PULL. */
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

/** The order an Option A PULL alert produced (or would produce in WatchOnly mode). */
export interface AutoPlanSummary {
  qty: number;
  limit: number;
  ema: number;
  trigger: number | null;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  good_until: string;
}

/** One cyan PULL alert the automation decided on, newest first in `GET /auto`. */
export interface AutoDecision {
  at: string;
  alert_id: string;
  alert_at: string;
  ticker: string;
  stage: "pull";
  price: number | null;
  ema: number | null;
  mode: AutoMode;
  action: AutoAction;
  reason: string;
  text: string;
  order_id: number | null;
  plan: AutoPlanSummary | null;
  spread_pct: number | null;
  delta_pct: number | null;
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
  /** Notified after each cyan PULL decision is logged (for passive candle savers). */
  onDecided?: (decision: AutoDecision) => void;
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

/** Parses TradingView's `candle_tf` string ("1", "3", "30S") into minutes; missing defaults to 1. */
function candleMinutesOf(tf: unknown): number | null {
  if (tf === undefined || tf === null || tf === "") return 1;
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

function toPlanSummary(plan: OrderPlan, ema: number, goodUntilMs: number): AutoPlanSummary {
  return {
    qty: plan.qty,
    limit: plan.limit,
    ema,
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
  // Ignore historical POP/BK decisions from before the Option A PULL switch.
  if (event["stage"] !== "pull") return null;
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
    stage: "pull",
    price: finite(event["price"]),
    ema: finite(event["ema"]),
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
 * Option A PULL automation: listens for cyan `PULL` alerts on the server's setup feed and places
 * (or logs in WatchOnly mode) a resting GTD limit buy slightly above the 20 EMA with a fixed
 * +12% / -6% bracket, protected by live TWS spread, anti-knife, 1-second RVD red-crash-bar,
 * per-ticker cap, and daily 2-stop kill-switch rails.
 */
export class AutoTrader {
  private readonly config: Config;
  private readonly auto: AutoConfig;
  private readonly bridge: AutoBridge;
  private readonly journal: Journal;
  private readonly state: BridgeState;
  private readonly saveState: (state: BridgeState) => void;
  private readonly feed: FeedLike;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly spreadWaitMs: number;
  private readonly onDecided: (decision: AutoDecision) => void;
  private readonly unlisten: () => void;

  private day: string;
  private seen = new Set<string>();
  private decisions: AutoDecision[] = [];
  private strongPulls = 0;
  private weakPulls = 0;
  /** In WatchOnly: simulated waiting buys and per-ticker would_place counts. */
  private imagined: ImaginedBuy[] = [];
  private wouldPlaced = 0;
  private watchTickerCounts = new Map<string, number>();
  /** Positions carried from an earlier day at their highest cost seen today (`auto.cashUsd`). */
  private carried = new Map<number, number>();
  private lastCash: (SettledCash & { at: string }) | null = null;
  /** Alerts are decided strictly one at a time. */
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: AutoOptions) {
    this.config = options.config;
    this.auto = options.config.auto;
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.state = options.state;
    this.saveState = options.saveState;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.spreadWaitMs = options.spreadWaitMs ?? SPREAD_WAIT_MS;
    this.onDecided = options.onDecided ?? (() => undefined);
    this.day = nyDate(this.clock());
    this.restore();
    this.unlisten = this.bridge.addOrderListener((record) => this.onOrderChanged(record));
    this.feed = options.feed((setup) => this.onSetup(setup));
    this.applyFeed();
  }

  close(): void {
    this.closed = true;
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

  // ------------------------------------------------------------- over HTTP

  status(): AutoStatus {
    const now = this.clock();
    this.rollDay(now);
    const { auto } = this;
    const day = this.dayAt(now);
    const feed = this.feed.status();
    const blocked = this.blockedNow(day, feed);
    const shown =
      day.open ??
      [...day.ranges].sort((a, b) => a.startMs - b.startMs).find((range) => range.startMs > now) ??
      day.ranges.reduce((last, range) => (range.startMs > last.startMs ? range : last));
    const stoppedOut = auto.maxStopsPerDay > 0 && day.stops >= auto.maxStopsPerDay;
    const free =
      day.open === null || stoppedOut || day.open.trades >= day.open.maxTrades
        ? 0
        : Math.max(0, auto.maxWaiting - day.waiting);
    const money = this.moneyAt();
    return {
      mode: this.mode,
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
      windows: day.ranges.map((range) => ({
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
      })),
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
      this.journal.write("auto_mode", { mode, was });
      this.say(
        mode === "on"
          ? "automation ON: Option A PULL places orders by itself"
          : mode === "watch"
            ? "automation on WATCH ONLY: Option A PULL logs what it would do and places nothing"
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
    // Option A automation trades PULL alerts exclusively; ignore POP, BACK, TAP, BRK, LINE, JUMP, etc.
    if (setup.stage !== "pull") return;
    const now = this.clock();
    this.rollDay(now);
    const id = String(setup.id);
    if (this.seen.has(id)) return;
    this.seen.add(id);

    const ticker = setup.ticker.toUpperCase();
    const ema = finite(setup.setup["ema"]);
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
    this.queue = this.queue
      .then(() => this.decide(setup, id))
      .catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the automation", message: errorMessage(err) });
        console.error("tws-bridge: error in the automation:", err);
      });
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
    const imaginedOpen = this.mode === "watch" && this.imagined.some((b) => b.ticker === ticker && b.untilMs > now);
    if (openOnTicker.length > 0 || imaginedOpen) {
      record("skipped", "ticker_open", `${ticker} already has an open order or position`);
      return;
    }

    // 9. Per-ticker daily cap (max 2 trades per ticker/day)
    const realTickerTrades = this.bridge
      .orders()
      .filter((o) => o.source === "auto" && o.ticker === ticker && o.filled_qty > 0).length;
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

  private rangesOn(instantMs: number): Array<{ window: AutoWindow; startMs: number; endMs: number }> {
    const day = nyDate(instantMs);
    return this.auto.windows.map((window) => ({
      window,
      startMs: nyInstant(day, minutesOfDay(window.start) ?? 0),
      endMs: nyInstant(day, minutesOfDay(window.end) ?? 0),
    }));
  }

  private dayAt(now: number): Day {
    const ranges: Range[] = this.rangesOn(now).map((range) => ({
      ...range,
      open: now >= range.startMs && now < range.endMs,
      maxTrades: windowTrades(range.window),
      placed: 0,
      trades: 0,
      waiting: 0,
    }));
    const of = (ms: number): Range | undefined => ranges.find((range) => ms >= range.startMs && ms < range.endMs);
    const today = this.bridge.orders().filter((o) => o.source === "auto");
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
    if (this.mode === "watch") {
      this.imagined = this.imagined.filter((buy) => buy.untilMs > now);
      for (const buy of this.imagined) {
        waiting += 1;
        const range = of(buy.atMs);
        if (range !== undefined) range.waiting += 1;
      }
      placed += this.wouldPlaced;
    }
    const held = this.bridge.allOrders().filter((o) => o.source === "auto" && o.held_qty > 0).length;
    return { ranges, open: ranges.find((range) => range.open) ?? null, placed, trades, waiting, held, stops };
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
    const smallest = Math.min(...this.auto.windows.map((window) => window.amountUsd));
    if (money.free === null || money.free + 0.005 >= smallest) return;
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

  private onStopLimitHit(): void {
    if (this.auto.maxStopsPerDay <= 0) return;
    this.rollDay(this.clock());
    const stops = this.bridge.orders().filter(isStoppedAutoOrder).length;
    if (stops < this.auto.maxStopsPerDay) return;
    const waiting = this.bridge
      .orders()
      .filter((record) => record.source === "auto" && record.filled_qty === 0 && !isDone(record.status) && record.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const cancelled = this.bridge.cancelAutoWaiting(
      `daily stop kill-switch reached (${stops} of ${this.auto.maxStopsPerDay} stops)`,
    );
    this.journal.write("auto_stop_limit", {
      stops,
      max_stops: this.auto.maxStopsPerDay,
      cancelled,
    });
  }

  private hoursWords(): string {
    return this.auto.windows.map((window) => `${window.start}–${window.end}`).join(", ");
  }

  private onOrderChanged(record: OrderRecord): void {
    if (this.closed || record.source !== "auto" || !(record.filled_qty > 0)) return;
    this.onMoneySpent();
    if (isStoppedAutoOrder(record)) this.onStopLimitHit();

    const placedMs = Date.parse(record.placed_at);
    if (!Number.isFinite(placedMs)) return;
    const range = this.rangesOn(placedMs).find((candidate) => placedMs >= candidate.startMs && placedMs < candidate.endMs);
    if (range === undefined) return;
    const within = (other: OrderRecord): boolean => {
      const ms = Date.parse(other.placed_at);
      return other.source === "auto" && ms >= range.startMs && ms < range.endMs;
    };
    const inRange = this.bridge.allOrders().filter(within);
    const trades = inRange.filter((other) => other.filled_qty > 0).length;
    const maxTrades = windowTrades(range.window);
    if (trades < maxTrades) return;
    const waiting = inRange.filter((other) => other.filled_qty === 0 && !isDone(other.status) && other.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const hours = `${range.window.start}–${range.window.end}`;
    const cancelled = this.bridge.cancelAutoWaiting(`the range ${hours} has its ${plural(maxTrades, "trade")}`, within);
    this.journal.write("auto_range_full", {
      start: range.window.start,
      end: range.window.end,
      trades,
      max_trades: maxTrades,
      cancelled,
    });
  }

  private blockedNow(day: Day, feed: FeedStatus): { code: AutoBlocked; text: string } | null {
    const { auto } = this;
    if (this.mode === "off") return { code: "off", text: "The automation is off." };
    if (this.mode === "watch") {
      return { code: "watch", text: "Watch only: Option A PULL logs what it would do and places nothing." };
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
    if (auto.maxStopsPerDay > 0 && day.stops >= auto.maxStopsPerDay) {
      return {
        code: "stop_limit",
        text: `Daily kill-switch active: ${day.stops} of ${auto.maxStopsPerDay} auto stops hit today. No more buys until tomorrow.`,
      };
    }
    const range = day.open;
    if (range === null) {
      return {
        code: "outside_hours",
        text: `Outside its hours (${this.hoursWords()} New York): it buys nothing now. Open positions are still watched.`,
      };
    }
    if (range.trades >= range.maxTrades) {
      return {
        code: "day_full",
        text: `${range.trades} of ${plural(range.maxTrades, "trade")} filled in this range (${range.window.start}–${range.window.end}): it buys nothing more in it.`,
      };
    }
    if (day.placed >= auto.maxOrdersPerDay) {
      return { code: "day_full", text: `${day.placed} buys placed today (the limit is ${auto.maxOrdersPerDay}): it buys nothing more today.` };
    }
    const money = this.moneyWords(range.window.amountUsd);
    if (money !== null) {
      return { code: "no_cash", text: `${money}. It buys nothing more today.` };
    }
    if (day.waiting >= auto.maxWaiting) {
      return { code: "no_slot", text: `${plural(day.waiting, "buy is", "buys are")} waiting (at most ${auto.maxWaiting} at once): the next goes out when one fills or ends.` };
    }
    return null;
  }

  private rollDay(now: number): void {
    const today = nyDate(now);
    if (today === this.day) return;
    this.day = today;
    this.seen = new Set();
    this.decisions = [];
    this.strongPulls = 0;
    this.weakPulls = 0;
    this.imagined = [];
    this.wouldPlaced = 0;
    this.watchTickerCounts = new Map();
    this.carried = new Map();
  }

  private restore(): void {
    const now = this.clock();
    for (const event of this.journal.readDay(this.day)) {
      if (event["type"] === "auto_alert" && event["stage"] === "pull") {
        const id = text(event["alert_id"]);
        if (id === null || this.seen.has(id)) continue;
        this.seen.add(id);
        if (event["weak"] === true) this.weakPulls += 1;
      } else if (event["type"] === "auto_decision") {
        const decision = decisionFromJournal(event);
        if (decision === null || this.seen.has(decision.alert_id)) continue;
        this.seen.add(decision.alert_id);
        this.strongPulls += 1;
        this.decisions.unshift(decision);
        if (decision.action !== "would_place") continue;
        this.wouldPlaced += 1;
        this.watchTickerCounts.set(decision.ticker, (this.watchTickerCounts.get(decision.ticker) ?? 0) + 1);
        const until = decision.plan?.good_until ?? null;
        const untilMs = until === null ? Number.NaN : Date.parse(until);
        const atMs = Date.parse(decision.at);
        if (Number.isFinite(untilMs) && untilMs > now) {
          this.imagined.push({ ticker: decision.ticker, atMs: Number.isFinite(atMs) ? atMs : now, untilMs });
        }
      }
    }
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
  }
}
