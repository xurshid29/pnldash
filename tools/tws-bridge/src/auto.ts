import { isDone } from "./book.js";
import type { OrderRecord } from "./book.js";
import type { AutoBackBuy, AutoBlocker, AutoBuy, AutoQuote, SettledCash } from "./bridge.js";
import { minutesOfDay, windowTrades } from "./config.js";
import type { RecordedPop } from "./delta-entry.js";
import type { AutoConfig, AutoWindow, Config } from "./config.js";
import { badRequest, BridgeError, errorMessage } from "./errors.js";
import type { FeedSetup, FeedStatus } from "./feed.js";
import type { Journal, JournalFields } from "./journal.js";
import { formatPrice, formatUsd } from "./order.js";
import type { OrderPlan } from "./order.js";
import { isFeedServer, isFeedToken } from "./state.js";
import type { AutoMode, BridgeState } from "./state.js";
import { nyDate, nyInstant, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The automation: which alerts the bridge buys by itself.
//
// The operator's rule (2026-11-28): in one hour of the day, every POP alert that passed the
// script's volume test (a "yellow" POP: stage `pop`, not `weak`) gets a waiting buy above the
// alert's price with a take-profit and a stop, a fixed number of dollars each, and no more than a
// set number of them a day. This file decides; it sends nothing itself. A buy it decides on goes
// down the road a click on "Buy if ≥" takes (`Bridge.autoOrder`), so every rail of the bridge
// holds for it too. The selling side is `src/watch.ts`.
//
// Three modes, switched from the dashboard and kept in state.json: "off"; "watch" (it decides and
// writes down what it would do, and places nothing); "on".

/** How long a quote for the log is waited for (`auto.logQuotes`): a live stock answers in well under a second. */
const QUOTE_WAIT_MS = 3000;
/**
 * How long the spread rule (`auto.maxSpreadPct`) waits for a stock's bid and ask: the quote is taken
 * at half of this when both sides have come by then, and the rule lets the POP through when they
 * have not come by its end. Short, because a buy waits for it; the first quote TWS sends gave the
 * same 5% verdict as the settled one in 361 of 366 logged readings.
 */
const SPREAD_WAIT_MS = 1500;
/** The most decisions kept for `GET /auto`. */
const MAX_DECISIONS = 100;
/** One candle of the POP and its BACK when the alert does not say its candle (`candle_tf`): the 1-minute alert's. */
const CANDLE_MS = 60_000;
/** A BK may reach the helper this many candles later than its `since` says and still be its POP's. */
const BACK_SLACK_CANDLES = 2;
/** A feed token shorter than this is not one. */
const MIN_TOKEN_LENGTH = 20;
/** A buy that could wait less than this is not placed: IB takes whole seconds, and it would be gone at once. */
const MIN_VALID_SEC = 10;
/** Refusals of the bridge that are the rule saying no, not something that failed. */
// "chase": a BK whose live ask has run too far above its alert (`auto.backMaxChasePct`), a normal day's skip.
const SKIP_CODES = new Set(["duplicate", "duplicate_alert", "daily_limit", "window_closing", "chase"]);

export type AutoAction = "placed" | "would_place" | "skipped" | "failed";

export interface AutoPlan {
  trigger: number;
  limit: number;
  qty: number;
  take_profit: number | null;
  stop: number | null;
  /** When the buy stops waiting (ISO). */
  good_until: string | null;
}

/** What was decided about one yellow POP. */
export interface AutoDecision {
  /** When the bridge decided (ISO). */
  at: string;
  alert_id: string;
  alert_at: string;
  ticker: string;
  price: number | null;
  /** The POP's own volume reading, and the stock's RVol 1m as the script read it (percent), when the alert carries them. */
  vol_x: number | null;
  rvol1: number | null;
  /** The stock's RVol 5m as the script read it (percent). */
  rvol5: number | null;
  /** How far the run's high was above its basis at the POP, percent (the alert's `ran`). */
  ran_pct: number | null;
  /** Whether the stock was on the server's Momentum list at the alert; null when the alert does not say. */
  on_list: boolean | null;
  /** The list's own RVol 1m of the stock at the alert (percent); null off the list. Another scale than `rvol1`. */
  list_rvol1: number | null;
  /** The Bollinger band at the POP as the script read it (v51): its width three candles before, %, and the POP candle's close against its upper line, %. */
  bb_w: number | null;
  bb_over: number | null;
  /** The mode at the decision. */
  mode: AutoMode;
  action: AutoAction;
  /** A short code: `placed`, `would_place`, why it was skipped, or the bridge's own code for a refusal. */
  reason: string;
  /** The same in plain words. */
  text: string;
  order_id: number | null;
  plan: AutoPlan | null;
  /** The POP candle's close against its open, % (script v54's `body`; a BACK carries its POP's): green above 0. */
  body_pct?: number | null;
  /** The POP candle's high (script v56's `high`; a BACK carries its POP's). */
  pop_high?: number | null;
  /** With the spread rule on (`auto.maxSpreadPct`): the stock's spread when its POP came, % of the middle; null when TWS gave no quote. */
  spread_pct?: number | null;
  /** Set on a decision of the BK channel (`auto.backWatch`); a POP's has none. */
  stage?: "back";
  /** A BK's own: how many candles after its POP it came, the level it touched, and its POP's alert as the helper heard it. */
  since_n?: number | null;
  touched?: number | null;
  /** A BK sent at its touch candle's close above the basis (script v55's `at close`); bought from its own price. */
  at_close?: boolean;
  pop_price?: number | null;
  pop_at?: string | null;
}

export type AutoBlocked =
  | "off"
  | "watch"
  | "disabled"
  | "halted"
  | "tws_down"
  | "tws_offline"
  | "not_paper"
  | "no_feed"
  | "outside_hours"
  | "day_full"
  | "no_slot"
  | "no_cash";

export interface AutoStatus {
  mode: AutoMode;
  /** Why no order would be placed right now; null = the next yellow POP is bought. */
  blocked: AutoBlocked | null;
  blocked_text: string | null;
  /**
   * The range of the day it is in now; outside every range, the next one of today, or the last.
   * The New York times as set, and today's (New York date) instants. (Before there were several
   * ranges this was the only one: a page that knows no `windows` still reads this.)
   */
  window: { start: string; end: string; tz: "America/New_York"; start_at: string; end_at: string; open: boolean };
  /** Every range of the day, in the order of config.json, with its money and where it stands today. */
  windows: AutoWindowStatus[];
  rule: {
    stage: "pop";
    strong_only: true;
    /** The dollars a buy, the budget and the trades of the range `window` names. */
    amount_usd: number;
    budget_usd: number;
    /** The same as `max_trades` (kept for a page from before the ranges). */
    slots: number;
    max_trades: number;
    /** The most buys waiting at once. */
    max_waiting: number;
    max_orders: number;
    entry_stop_pct: number;
    entry_limit_pct: number;
    entry_valid_sec: number;
    /** `auto.entryUnfilledSec`: a buy that has triggered and filled nothing this many seconds later is cancelled; 0 = never. */
    entry_unfilled_sec: number;
    /** Where the buy's trigger is measured from: "close" (`entry_stop_pct` over the alert's price) or "high" (`entry_over_high_pct` over the POP candle's high). */
    entry_from: "close" | "high";
    entry_over_high_pct: number;
    /** With `entry_from` "high": max percent the buy trigger may sit above the alert's price; 0 = no limit. */
    max_trigger_gap_pct: number;
    /** `auto.popCandleMinutes`: the one candle whose POPs and BACKs are traded; 0 = every candle. */
    pop_candle_minutes: number;
    take_profit_pct: number;
    stop_pct: number;
    stop_limit_offset_pct: number;
    /** The part of the position the take-profit sells (0.5 = half, 1 = all). */
    take_profit_portion: number;
    /** The stop goes to the cost once the price has traded this many percent above it; 0 = never. */
    stop_to_entry_at_pct: number;
    /** After the take-profit sold, the stop of the rest follows the high this many percent under it; 0 = no trailing. */
    trail_pct: number;
    /** `auto.trailSteps`: in place of `trail_pct` when there are any. */
    trail_steps: Array<{ from_pct: number; trail_pct: number }>;
    /** `auto.runOverBand`: the take-profit left open while the price runs over the Bollinger band, a kept trade's stop, and the far take-profit. */
    run_over_band: boolean;
    run_stop_pct: number;
    run_ceiling_pct: number;
    /** `auto.runBandMinutes`: the length of the band's candles. */
    run_band_minutes: number;
    /** `auto.earlyCut`: the "never worked" cut ("off", "watch": written down only, "sell"), its close under the cost and the gain that ends it. */
    early_cut: "off" | "watch" | "sell";
    early_cut_under_pct: number;
    early_cut_up_pct: number;
    max_alert_age_sec: number;
    /** An alert under this price is not bought; 0 = no floor. */
    min_price: number;
    /** A POP whose run's high is under this many percent above its basis is not bought; 0 = every POP. */
    min_ran_pct: number;
    /** A POP on a list stock whose list RVol 1m is under this many percent is not bought; 0 = no such rule. */
    min_rvol1: number;
    /** A POP whose band stood wider than this before the pop is not bought; 0 = no such rule. */
    max_band_width_pct: number;
    /** A POP whose candle did not close over the band's upper line is not bought. */
    need_close_over_band: boolean;
    /** A POP whose stock's bid and ask stand further apart than this (% of their middle) is not bought; 0 = no such rule. */
    max_spread_pct: number;
    paper_only: boolean;
    exit_watch: { tp_grace_ms: number; stop_grace_ms: number; resell_ms: number };
  };
  feed: FeedStatus & { paired: boolean };
  today: {
    date: string;
    strong_pops: number;
    weak_pops: number;
    /** Buys the automation placed today, filled or not, over all ranges. */
    placed: number;
    /** Those that filled at least in part. */
    trades: number;
    /** Buys still waiting with nothing filled (in "watch": the ones it would have waiting). */
    waiting: number;
    /** Orders of the automation that still hold shares. */
    held: number;
    /** How many more buys could be waiting right now: 0 outside every range and in a range that has had its trades. */
    slots_free: number;
  };
  /** Today's decisions, newest first: the POPs', and the BK channel's among them (`stage: "back"`). */
  decisions: AutoDecision[];
  /**
   * The day's money (`auto.cashUsd`, `auto.checkCash`), as a cash account counts it: both channels'
   * buys that filled today, at cost, and the positions from an earlier day, at cost; waiting buys
   * count for nothing.
   */
  money: {
    /** `auto.cashUsd`; 0 = no such limit. */
    cash_usd: number;
    spent_usd: number;
    held_usd: number;
    /** `cash_usd` less the two; null with no limit. */
    free_usd: number | null;
    check_cash: boolean;
    /** The last reading of the account's settled cash from TWS (`auto.checkCash`, at a buy); null before one. */
    settled_cash: { usd: number | null; error: string | null; at: string } | null;
  };
  /**
   * The BK channel (`auto.backWatch`): its rule, whether it buys (`auto.backBuy`, with the
   * automation On), how many BKs it would have bought today (Watch only, or On without buying),
   * and its own orders: placed today, filled today, waiting now, and positions held (any day).
   */
  back: {
    watch: boolean;
    buy: boolean;
    max_candles: number;
    max_band_width_pct: number;
    need_green_pop: boolean;
    /** BKs after gray POPs too (`auto.backAnyPop`). */
    any_pop: boolean;
    /** Only BACKs sent at their touch candle's close above the basis (`auto.backNeedClose`, script v55). */
    need_close: boolean;
    /** Its exits: "back" = `take_profit_pct` for all the shares and `stop_pct`; "pop" = the POP's (the rule's). */
    exit: "back" | "pop";
    /** BKs of one stock a day, one after the other (`auto.backPerTicker`). */
    per_ticker: number;
    /** The BKs' own stepped trail (`auto.backTrailSteps`); empty = they trail as the POPs do (`rule.trail_steps`). */
    trail_steps: Array<{ from_pct: number; trail_pct: number }>;
    /** The buy's limit over the line (or over the ask under it), %. */
    limit_pct: number;
    /** Its exits, from the line (or the ask under it): the take-profit for all the shares, the stop. */
    take_profit_pct: number;
    stop_pct: number;
    valid_sec: number;
    max_chase_pct: number;
    would_place: number;
    placed: number;
    trades: number;
    waiting: number;
    held: number;
  };
}

/** One range of the day in `GET /auto`. */
export interface AutoWindowStatus {
  /** New York times as set, and today's instants. */
  start: string;
  end: string;
  start_at: string;
  end_at: string;
  open: boolean;
  amount_usd: number;
  budget_usd: number;
  /** `budget_usd / amount_usd`: the buys that may fill in it in a day. */
  max_trades: number;
  /** Today in this range: buys placed, buys that filled at least in part, buys still waiting. */
  placed: number;
  trades: number;
  waiting: number;
}

/** The alert feed as the automation uses it (`AlertFeed` in src/feed.ts). */
export interface FeedLike {
  start(server: string, token: string): void;
  stop(): void;
  status(): FeedStatus;
}

/** What the automation needs of the bridge. */
export interface AutoHost {
  /** Today's (New York date) orders. */
  orders(): OrderRecord[];
  /** Every order on the book. */
  allOrders(): OrderRecord[];
  openOrdersFor(ticker: string): OrderRecord[];
  autoBlocker(): AutoBlocker | null;
  autoPlan(buy: AutoBuy): { plan: OrderPlan; goodUntilMs: number };
  autoOrder(buy: AutoBuy): Promise<OrderRecord>;
  /** The BK channel's buy, as Watch only shows it (from the alert alone) and as On places it (from the live ask). */
  autoBackPlan(buy: AutoBackBuy): { plan: OrderPlan; goodUntilMs: number };
  autoBackOrder(buy: AutoBackBuy): Promise<{ record: OrderRecord; basePrice: number }>;
  /** A stock's live bid and ask, read once for the log (`auto.logQuotes`); rejects when TWS is down or knows no such stock. */
  autoQuote(ticker: string, waitMs: number): Promise<AutoQuote>;
  /** The account's settled cash, read from TWS now (`auto.checkCash`). */
  settledCash(): Promise<SettledCash>;
  /** Cancels the automation's buys that are still waiting with nothing filled (all, or those `only` picks); returns their order ids. */
  cancelAutoWaiting(why: string, only?: (record: OrderRecord) => boolean): number[];
  /** Told after anything changed on an order: how a range learns that its last trade has filled. */
  addOrderListener(listener: (record: OrderRecord) => void): () => void;
}

export interface AutoOptions {
  config: Config;
  bridge: AutoHost;
  journal: Journal;
  /** The state read from state.json at the start. The automation keeps it from then on and saves every change. */
  state: BridgeState;
  saveState: (state: BridgeState) => void;
  /** Makes the alert feed; `onSetup` is where its alerts go. */
  feed: (onSetup: (setup: FeedSetup) => void) => FeedLike;
  clock?: Clock;
  /** One line for the console. */
  say?: (message: string) => void;
  /** How long a quote for the log is waited for (tests shorten it). */
  quoteWaitMs?: number;
  /** How long the spread rule waits for a quote (tests shorten it). */
  spreadWaitMs?: number;
  /** Told of every yellow POP once it is decided and written down (the candle saver listens). What it throws is dropped. */
  onDecided?: (decision: AutoDecision) => void;
  /**
   * Told of every gray POP (it failed the script's volume test) once it is written down: its stock and
   * its alert's time. The candle saver listens (2026-12-02: on the 3-minute alert most POPs are gray,
   * and their stocks' candles are wanted for the studies too). What it throws is dropped.
   */
  onGrayPop?: (ticker: string, alertAt: string) => void;
  /**
   * Told of every yellow POP of another candle than the automation trades (`auto.popCandleMinutes`)
   * once it is written down: its stock and its alert's time. The two candle savers listen: the data
   * is what such a POP is for. What it throws is dropped.
   */
  onRecordedPop?: (ticker: string, alertAt: string, pop: RecordedPop) => void;
  /**
   * Told of every yellow POP of the candle the automation does trade, as it is taken up and before
   * it is decided: what follows a POP whatever the plan makes of it (the 5-second candles of its
   * hour, the delta entry watch). 2026-12-12: the operator trades on the 1-minute chart and has the
   * plan read the 1-minute alert, and those collectors had been fed only by POPs the plan passed
   * over (`onRecordedPop`). What it throws is dropped.
   */
  onYellowPop?: (ticker: string, alertAt: string, pop: RecordedPop) => void;
}

/** One range of the day as instants, with today's count of the automation's buys placed in it. */
interface Range {
  window: AutoWindow;
  startMs: number;
  endMs: number;
  open: boolean;
  /** `budgetUsd / amountUsd`. */
  maxTrades: number;
  placed: number;
  trades: number;
  waiting: number;
}

/** The day as it stands: its ranges, the one that is open now, and the totals over all of them. */
interface Day {
  ranges: Range[];
  open: Range | null;
  placed: number;
  trades: number;
  waiting: number;
  held: number;
}

/** The gap between a quote's bid and ask in percent of their middle; null when a side is missing or they are crossed. */
export function spreadPctOf(quote: Pick<AutoQuote, "bid" | "ask"> | null): number | null {
  if (quote === null) return null;
  const { bid, ask } = quote;
  return bid !== null && ask !== null && bid > 0 && ask >= bid ? Math.round(((ask - bid) / ((ask + bid) / 2)) * 10000) / 100 : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * An order of the BK channel: placed by the automation for a BACK (`asked.stage` "back"). The
 * POPs' counts, slots, one-trade-a-ticker and range-full cancels leave these out, and the BK
 * channel counts only these.
 */
export function isBackOrder(record: OrderRecord): boolean {
  return record.source === "auto" && record.asked.stage === "back";
}

/** An order of the POP channel: placed by the automation for a POP. */
export function isPopOrder(record: OrderRecord): boolean {
  return record.source === "auto" && record.asked.stage !== "back";
}

/** A BK order that holds its place and its ticker: it has filled something, or it still waits. */
function backCounts(record: OrderRecord): boolean {
  return record.filled_qty > 0 || !isDone(record.status);
}

/**
 * How long one candle of the alert's POP and BACK is: its `candle_tf` ("1", "3", "45S", "1H"), the
 * basis's timeframe in the script's message (`| candle 3`). The 1-minute alert's when it says none.
 */
export function candleMsOf(setup: Record<string, unknown>): number {
  const tf = setup["candle_tf"];
  if (typeof tf !== "string") return CANDLE_MS;
  const m = /^(\d+)\s*([SMH]?)$/i.exec(tf.trim());
  if (m === null) return CANDLE_MS;
  const n = Number(m[1]);
  if (!(n > 0)) return CANDLE_MS;
  const unit = (m[2] ?? "").toUpperCase();
  return n * (unit === "S" ? 1000 : unit === "H" ? 3_600_000 : 60_000);
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Reads the `plan` of a logged decision back; null when it is not a whole one. */
function planFromJournal(value: unknown): AutoPlan | null {
  if (!isPlainObject(value)) return null;
  const trigger = finite(value["trigger"]);
  const limit = finite(value["limit"]);
  const qty = finite(value["qty"]);
  if (trigger === null || limit === null || qty === null) return null;
  return {
    trigger,
    limit,
    qty,
    take_profit: finite(value["take_profit"]),
    stop: finite(value["stop"]),
    good_until: text(value["good_until"]),
  };
}

/** Reads an `auto_decision` log line back; null when it is not a whole one. */
export function decisionFromJournal(event: JournalFields): AutoDecision | null {
  const at = text(event["at"]);
  const alertId = text(event["alert_id"]);
  const alertAt = text(event["alert_at"]);
  const ticker = text(event["ticker"]);
  const mode = event["mode"];
  const action = event["action"];
  const reason = text(event["reason"]);
  const words = text(event["text"]);
  if (at === null || alertId === null || alertAt === null || ticker === null || reason === null || words === null) return null;
  if (mode !== "off" && mode !== "watch" && mode !== "on") return null;
  if (action !== "placed" && action !== "would_place" && action !== "skipped" && action !== "failed") return null;
  return {
    at,
    alert_id: alertId,
    alert_at: alertAt,
    ticker,
    price: finite(event["price"]),
    vol_x: finite(event["vol_x"]),
    rvol1: finite(event["rvol1"]),
    // The four below are missing from a line written before 2026-11-29: null then.
    rvol5: finite(event["rvol5"]),
    ran_pct: finite(event["ran_pct"]),
    on_list: typeof event["on_list"] === "boolean" ? event["on_list"] : null,
    list_rvol1: finite(event["list_rvol1"]),
    // The two below are missing from a line written before the band's readings: null then.
    bb_w: finite(event["bb_w"]),
    bb_over: finite(event["bb_over"]),
    mode,
    action,
    reason,
    text: words,
    order_id: finite(event["order_id"]),
    plan: planFromJournal(event["plan"]),
    // missing from a line written before script v54's `body`: null then
    body_pct: finite(event["body_pct"]),
    // missing from a line written before script v56's `high`: null then
    pop_high: finite(event["pop_high"]),
    // a BK's line (`auto_back`) carries these; a POP's does not
    ...(event["stage"] === "back"
      ? {
          stage: "back" as const,
          since_n: finite(event["since_n"]),
          touched: finite(event["touched"]),
          at_close: event["at_close"] === true,
          pop_price: finite(event["pop_price"]),
          pop_at: text(event["pop_at"]),
        }
      : {}),
  };
}

export class AutoTrader {
  private readonly config: Config;
  private readonly auto: AutoConfig;
  private readonly bridge: AutoHost;
  private readonly journal: Journal;
  private readonly state: BridgeState;
  private readonly saveState: (state: BridgeState) => void;
  private readonly feed: FeedLike;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;

  /** The New York date the day's memory below is for. */
  private day: string;
  /** Alert ids already dealt with today: a replay after a reconnect brings the same alert again. */
  private seen = new Set<string>();
  private decisions: AutoDecision[] = [];
  private strongPops = 0;
  private weakPops = 0;
  /** The BK channel: each stock's latest yellow POP alert today, and the BKs it would have bought. */
  private pops = new Map<string, { price: number; atMs: number; at: string }>();
  private backs: Array<{ ticker: string; atMs: number }> = [];
  /**
   * "Watch only" places nothing, so nothing would ever take a slot or a ticker: each buy it would
   * have placed is remembered here for as long as it would have waited, as if it never filled.
   * That is the most buys the rule could have had out, which is what a watch-only morning is for.
   */
  private imagined: Array<{ ticker: string; atMs: number; untilMs: number }> = [];
  private readonly unlisten: () => void;
  /** How many buys "watch only" would have placed today: they count against the day's limit as placed ones would. */
  private wouldPlaced = 0;
  /**
   * `auto.cashUsd`: each position from an earlier day, by its buy's order id, with what it held at
   * cost when it was first seen today. It counts the whole day, sold or not: a sale's money settles
   * the next business day.
   */
  private carried = new Map<number, number>();
  /** The last reading of the settled cash (`auto.checkCash`), for `GET /auto`. */
  private lastCash: { usd: number | null; error: string | null; at: string } | null = null;
  /** Alerts are decided one at a time, in the order they came. */
  private queue: Promise<void> = Promise.resolve();
  /** The quotes being read for the log: outside the queue, so no decision waits for one. */
  private readonly quotes = new Set<Promise<void>>();
  private readonly quoteWaitMs: number;
  private readonly spreadWaitMs: number;
  /**
   * The spread rule's quotes, by alert id: each is asked for when its alert comes, before the alert's
   * turn in the queue, so the POPs of one candle's close are read side by side and a buy waits for
   * its own quote alone. Never rejects: a quote that could not be read is `{ quote: null }` with why.
   */
  private readonly spreadReads = new Map<string, Promise<{ quote: AutoQuote | null; error: unknown }>>();
  private readonly onDecided: (decision: AutoDecision) => void;
  private readonly onGrayPop: (ticker: string, alertAt: string) => void;
  private readonly onRecordedPop: (ticker: string, alertAt: string, pop: RecordedPop) => void;
  private readonly onYellowPop: (ticker: string, alertAt: string, pop: RecordedPop) => void;
  /** Today's POPs of another candle (`auto.popCandleMinutes`), written down and never decided on. */
  private recordedPops = 0;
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
    this.quoteWaitMs = options.quoteWaitMs ?? QUOTE_WAIT_MS;
    this.spreadWaitMs = options.spreadWaitMs ?? SPREAD_WAIT_MS;
    this.onDecided = options.onDecided ?? (() => undefined);
    this.onGrayPop = options.onGrayPop ?? (() => undefined);
    this.onRecordedPop = options.onRecordedPop ?? (() => undefined);
    this.onYellowPop = options.onYellowPop ?? (() => undefined);
    this.day = nyDate(this.clock());
    this.restore();
    this.unlisten = this.bridge.addOrderListener((record) => this.onOrderChanged(record));
    this.feed = options.feed((setup) => this.onSetup(setup));
    this.applyFeed();
  }

  /** Ends the feed. Orders already in TWS stay in TWS, and the exit watch is its own to stop. */
  close(): void {
    this.closed = true;
    this.unlisten();
    this.feed.stop();
  }

  get mode(): AutoMode {
    return this.state.auto.mode;
  }

  /** Resolves once every alert handed in so far has been decided: for tests and a clean stop. */
  idle(): Promise<void> {
    return this.queue;
  }

  /** Resolves once every quote being read for the log has been written: for tests. */
  async quotesIdle(): Promise<void> {
    while (this.quotes.size > 0) await Promise.all([...this.quotes]);
  }

  // ------------------------------------------------------------- over HTTP

  status(): AutoStatus {
    const now = this.clock();
    this.rollDay(now);
    const { auto } = this;
    const day = this.dayAt(now);
    const feed = this.feed.status();
    const blocked = this.blockedNow(day, feed);
    // The range to name where one is named: the open one; outside every range the next of today, or the last.
    const shown =
      day.open ??
      [...day.ranges].sort((a, b) => a.startMs - b.startMs).find((range) => range.startMs > now) ??
      day.ranges.reduce((last, range) => (range.startMs > last.startMs ? range : last));
    const free = day.open === null || day.open.trades >= day.open.maxTrades ? 0 : Math.max(0, auto.maxWaiting - day.waiting);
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
        stage: "pop",
        strong_only: true,
        amount_usd: shown.window.amountUsd,
        budget_usd: shown.window.budgetUsd,
        slots: shown.maxTrades,
        max_trades: shown.maxTrades,
        max_waiting: auto.maxWaiting,
        max_orders: auto.maxOrdersPerDay,
        entry_stop_pct: auto.entryStopPct,
        entry_limit_pct: auto.entryStopLimitPct,
        entry_valid_sec: auto.entryValidSec,
        entry_unfilled_sec: auto.entryUnfilledSec,
        entry_from: auto.entryFrom,
        entry_over_high_pct: auto.entryOverHighPct,
        max_trigger_gap_pct: auto.maxTriggerGapPct,
        pop_candle_minutes: auto.popCandleMinutes,
        take_profit_pct: auto.takeProfitPct,
        stop_pct: auto.stopPct,
        stop_limit_offset_pct: auto.stopLimitOffsetPct,
        take_profit_portion: auto.takeProfitPortion,
        stop_to_entry_at_pct: auto.stopToEntryAtPct,
        trail_pct: auto.trailPct,
        // the stepped trail, in place of trail_pct when there are steps
        trail_steps: auto.trailSteps.map((step) => ({ from_pct: step.fromPct, trail_pct: step.trailPct })),
        // the take-profit left open while the price runs over the Bollinger band (2026-12-06)
        run_over_band: auto.runOverBand,
        run_stop_pct: auto.runStopPct,
        run_ceiling_pct: auto.runCeilingPct,
        run_band_minutes: auto.runBandMinutes,
        // the "never worked" cut (2026-12-08)
        early_cut: auto.earlyCut,
        early_cut_under_pct: auto.earlyCutUnderPct,
        early_cut_up_pct: auto.earlyCutUpPct,
        max_alert_age_sec: auto.maxAlertAgeSec,
        min_price: auto.minPrice,
        min_ran_pct: auto.minRanPct,
        min_rvol1: auto.minRvol1,
        max_band_width_pct: auto.maxBandWidthPct,
        need_close_over_band: auto.needCloseOverBand,
        max_spread_pct: auto.maxSpreadPct,
        paper_only: auto.paperOnly,
        exit_watch: { tp_grace_ms: auto.tpGraceMs, stop_grace_ms: auto.stopGraceMs, resell_ms: auto.resellMs },
      },
      feed: { ...feed, paired: this.state.feed !== null },
      today: {
        date: this.day,
        strong_pops: this.strongPops,
        weak_pops: this.weakPops,
        placed: day.placed,
        trades: day.trades,
        waiting: day.waiting,
        held: day.held,
        slots_free: free,
      },
      decisions: [...this.decisions],
      money: (() => {
        const money = this.moneyAt();
        return {
          cash_usd: auto.cashUsd,
          spent_usd: money.spent,
          held_usd: money.held,
          free_usd: money.free,
          check_cash: auto.checkCash,
          settled_cash: this.lastCash === null ? null : { ...this.lastCash },
        };
      })(),
      back: {
        watch: auto.backWatch,
        buy: auto.backBuy,
        max_candles: auto.backMaxCandles,
        max_band_width_pct: auto.backMaxBandWidthPct,
        need_green_pop: auto.backNeedGreenPop,
        any_pop: auto.backAnyPop,
        need_close: auto.backNeedClose,
        exit: auto.backExit,
        per_ticker: auto.backPerTicker,
        trail_steps: auto.backTrailSteps.map((step) => ({ from_pct: step.fromPct, trail_pct: step.trailPct })),
        limit_pct: auto.backLimitPct,
        take_profit_pct: auto.backTakeProfitPct,
        stop_pct: auto.backStopPct,
        valid_sec: auto.backValidSec,
        max_chase_pct: auto.backMaxChasePct,
        would_place: this.backs.length,
        ...this.backOrderCounts(),
      },
    };
  }

  /** The switch: `{ mode: "off" | "watch" | "on" }`. It takes effect at once; saving it comes second. */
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
      // What "watch only" imagined to be waiting has no place under another mode.
      this.imagined = [];
      this.journal.write("auto_mode", { mode, was });
      this.say(
        mode === "on"
          ? "automation ON: it places orders by itself"
          : mode === "watch"
            ? "automation on WATCH ONLY: it logs what it would do and places nothing"
            : "automation off",
      );
      this.applyFeed();
      // Leaving "on" stops its buying, and a buy still waiting would be a buy to come: those are
      // cancelled. What it holds stays, with its exits, and the exit watch goes on.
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

  /**
   * Where the alerts come from: `{ server, token }`, sent by the dashboard page (the server's
   * origin, and a read-only token for its alert stream). The server must be one of the origins
   * the bridge already answers to. The token is kept in state.json, never logged.
   */
  pairFeed(body: unknown): { paired: true; server: string } {
    if (!isPlainObject(body)) throw badRequest("the body must be a JSON object");
    for (const key of Object.keys(body)) {
      if (key !== "server" && key !== "token") {
        throw badRequest(`unknown field ${JSON.stringify(key.slice(0, 40))}: only server and token are accepted`);
      }
    }
    const server = body["server"];
    const token = body["token"];
    if (!isFeedServer(server) || !this.config.allowedOrigins.includes(server)) {
      throw badRequest("server must be one of allowedOrigins in config.json (scheme://host[:port])");
    }
    // The server's tokens are a few hundred characters. A short one is no token, and one under 8
    // characters the log could not even keep out of its lines (journal.addSecret).
    if (!isFeedToken(token) || token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
      throw badRequest("token must be the token the server gave for its alert stream");
    }
    // Before anything else can write a line: the log replaces it wherever it turns up.
    this.journal.addSecret(token);
    this.state.feed = { server, token };
    this.journal.write("auto_feed", { server });
    this.applyFeed();
    this.save("the alert stream is set in the running bridge");
    return { paired: true, server };
  }

  private save(whatHolds: string): void {
    try {
      this.saveState(this.state);
    } catch (err) {
      throw new BridgeError(500, "not_saved", `${whatHolds}, but saving it to state.json failed: ${errorMessage(err)}`);
    }
  }

  /** The feed runs while the automation is not off and knows where the alerts are. */
  private applyFeed(): void {
    if (this.closed) return;
    const { feed } = this.state;
    if (this.mode === "off" || feed === null) {
      this.feed.stop();
      return;
    }
    try {
      this.feed.start(feed.server, feed.token);
    } catch (err) {
      // The feed refuses an address or a token it cannot use. Its message never holds the token.
      this.journal.write("auto_feed_error", { server: feed.server, message: errorMessage(err) });
      this.say(`automation: the alert stream could not be started: ${errorMessage(err)}`);
    }
  }

  // ------------------------------------------------------------ the alerts

  /** One alert from the feed. Decided in its turn; nothing here throws. */
  onSetup(setup: FeedSetup): void {
    // The spread rule's quote is asked for at once: it is there, or nearly, when the alert's turn comes.
    if (!this.closed && this.mode !== "off" && this.auto.maxSpreadPct > 0 && setup.stage === "pop" && setup.setup["weak"] !== true && !this.seen.has(setup.id) && !this.otherCandle(setup)) {
      void this.spreadRead(setup);
    }
    this.queue = this.queue
      .then(() => this.handle(setup))
      .catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the automation", message: errorMessage(err) });
        console.error("tws-bridge: error in the automation:", err);
      });
  }

  private async handle(setup: FeedSetup): Promise<void> {
    if (this.closed || this.mode === "off") return;
    if (setup.stage === "back") {
      // a BACK of another candle than the automation trades is not the BK channel's
      if (this.otherCandle(setup)) return;
      await this.handleBack(setup);
      return;
    }
    if (setup.stage !== "pop") return;
    const now = this.clock();
    this.rollDay(now);
    if (this.seen.has(setup.id)) return;
    this.seen.add(setup.id);

    // A POP of another candle than the automation trades (`auto.popCandleMinutes`): written down for
    // the data and left at that. It is not decided on, counted, remembered for a BK or bought.
    if (this.otherCandle(setup)) {
      this.record(setup);
      return;
    }

    // A gray POP (it failed the script's volume test) is counted and left alone; with
    // `auto.backAnyPop` the BK channel remembers it, for the BACK that may follow it.
    if (setup.setup["weak"] === true) {
      this.weakPops += 1;
      this.journal.write("auto_alert", { alert_id: setup.id, ticker: setup.ticker, alert_at: setup.at, weak: true, price: setup.price });
      if (this.auto.backWatch && this.auto.backAnyPop) this.rememberPop(setup.ticker.toUpperCase(), setup.price, setup.at);
      try {
        this.onGrayPop(setup.ticker.toUpperCase(), setup.at);
      } catch (err) {
        console.error("tws-bridge: error in a listener of the automation's gray POPs:", err);
      }
      return;
    }
    this.strongPops += 1;
    // The collectors that follow a yellow POP whatever is decided of it, told before the decision
    // (which can wait for a quote): the delta entry watch reads the POP candle's own seconds.
    try {
      this.onYellowPop(setup.ticker.toUpperCase(), setup.at, this.popRead(setup));
    } catch (err) {
      console.error("tws-bridge: error in a listener of the automation's yellow POPs:", err);
    }

    const mode = this.mode;
    const outcome = await this.decide(setup, now, mode);
    // The quote asked for when the alert came (the spread rule's): the quote log takes it, below.
    const early = this.spreadReads.get(setup.id);
    this.spreadReads.delete(setup.id);
    const decision: AutoDecision = {
      at: new Date(this.clock()).toISOString(),
      alert_id: setup.id,
      alert_at: setup.at,
      ticker: setup.ticker.toUpperCase(),
      price: setup.price,
      vol_x: finite(setup.setup["vol_x"]),
      rvol1: finite(setup.setup["tv_rv1"]),
      rvol5: finite(setup.setup["tv_rv5"]),
      ran_pct: finite(setup.setup["ran_pct"]),
      on_list: typeof setup.setup["on_screen"] === "boolean" ? setup.setup["on_screen"] : null,
      list_rvol1: finite(setup.setup["rv1"]),
      bb_w: finite(setup.setup["bb_w"]),
      bb_over: finite(setup.setup["bb_over"]),
      body_pct: finite(setup.setup["body_pct"]),
      pop_high: finite(setup.setup["pop_high"]),
      mode,
      ...outcome,
    };
    this.decisions.unshift(decision);
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
    this.journal.write("auto_decision", { ...decision });
    this.rememberPop(decision.ticker, decision.price, decision.alert_at);
    if (this.auto.logQuotes) this.logQuote(decision, early);
    try {
      this.onDecided(decision);
    } catch (err) {
      console.error("tws-bridge: error in a listener of the automation's decisions:", err);
    }
    // Outside its hours it says nothing on the console: that is most of the day.
    if (decision.reason !== "outside_hours") {
      const price = decision.price === null ? "" : ` ${formatPrice(decision.price)}`;
      this.say(`auto ${decision.ticker} POP${price}: ${decision.text}`);
    }
  }

  /** An alert of another candle than the one the automation trades (`auto.popCandleMinutes`; never with 0). */
  private otherCandle(setup: FeedSetup): boolean {
    const minutes = this.auto.popCandleMinutes;
    return minutes > 0 && candleMsOf(setup.setup) !== minutes * 60_000;
  }

  /**
   * A POP of another candle, for the data alone (the operator, 2026-12-10: a 1-minute POP alert
   * beside the 3-minute one the automation trades, to measure an entry by the candle's delta on real
   * alerts): one log line with the alert's own readings, and for a yellow one the candle savers are
   * told. Nothing is asked of TWS here and no order can come of it.
   */
  /** A POP's readings as the collectors take them. */
  private popRead(setup: FeedSetup): RecordedPop {
    const tf = setup.setup["candle_tf"];
    return {
      alert_id: setup.id,
      ticker: setup.ticker.toUpperCase(),
      alert_at: setup.at,
      candle_tf: typeof tf === "string" ? tf : null,
      price: setup.price,
      pop_high: finite(setup.setup["pop_high"]),
      ran_pct: finite(setup.setup["ran_pct"]),
      rvol1: finite(setup.setup["tv_rv1"]),
      on_list: typeof setup.setup["on_screen"] === "boolean" ? setup.setup["on_screen"] : null,
      list_rvol1: finite(setup.setup["rv1"]),
    };
  }

  private record(setup: FeedSetup): void {
    const ticker = setup.ticker.toUpperCase();
    const weak = setup.setup["weak"] === true;
    this.recordedPops += 1;
    const pop = this.popRead(setup);
    this.journal.write("auto_recorded", {
      alert_id: pop.alert_id,
      ticker,
      alert_at: pop.alert_at,
      candle_tf: pop.candle_tf,
      weak,
      price: pop.price,
      vol_x: finite(setup.setup["vol_x"]),
      rvol1: pop.rvol1,
      rvol5: finite(setup.setup["tv_rv5"]),
      ran_pct: pop.ran_pct,
      on_list: pop.on_list,
      list_rvol1: pop.list_rvol1,
      bb_w: finite(setup.setup["bb_w"]),
      bb_over: finite(setup.setup["bb_over"]),
      body_pct: finite(setup.setup["body_pct"]),
      pop_high: pop.pop_high,
    });
    if (this.recordedPops === 1) {
      this.say(`automation: POPs of another candle than ${this.auto.popCandleMinutes} min are written down for the data and never bought (first today: ${ticker})`);
    }
    if (weak) return;
    try {
      this.onRecordedPop(ticker, setup.at, pop);
    } catch (err) {
      console.error("tws-bridge: error in a listener of the automation's recorded POPs:", err);
    }
  }

  // ------------------------------------------------------------ the BK channel
  //
  // The operator, 2026-12-01: "I want to add our BKs to our automation, or as a separate automation
  // tool … it must be within 10 candles only after the yellow POPs; it must be below its POP alert;
  // exit rule can be the same as POP", and then: "BK should not replace POPs, it should work in
  // parallel, as a second profit channel. For now, we will watch them, and collect data". So this
  // channel stands beside the POP's and shares nothing with it but the day's ranges, the dollars a
  // buy and the exit's numbers: its own one-a-ticker-a-day, its own count of a range's trades, and
  // no hand on any POP order. It decides and writes down (`auto_back`). Measured first on the real
  // alerts of 11-27 and 11-30 (research/ema-vwap/pop_live_study.py 4i, 4k). Then the same day:
  // "lets build it then", and "one rule, maybe can be applied only to BKs, that POP should be green
  // candle only": with `auto.backBuy` and the automation On it buys at once, good for
  // `auto.backValidSec`; the POP's exit watch tends it like a POP's (it is an order of the
  // automation). Its orders carry `asked.stage: "back"` (`isBackOrder`), which keeps them out of
  // every POP count. Then, after research 4n ("we need to improve winrate and avarage profit"; "nice.
  // Let's add them"): the buy is a limit at the line the BACK touched + `auto.backLimitPct` (at the
  // ask + that when the ask is under the line), and its exits are its own, all the shares at
  // `auto.backTakeProfitPct` and the stop at `auto.backStopPct`, from the line (or the ask under it).

  /**
   * A POP the helper has heard: a yellow one it decided on, whatever it decided, and with
   * `auto.backAnyPop` a gray one too. What a later BK is measured against.
   */
  private rememberPop(ticker: string, price: number | null, alertAt: string): void {
    const atMs = Date.parse(alertAt);
    if (price === null || !(price > 0) || !Number.isFinite(atMs)) return;
    const known = this.pops.get(ticker);
    if (known !== undefined && known.atMs > atMs) return;
    this.pops.set(ticker, { price, atMs, at: alertAt });
  }

  /** One BACK alert, for the BK channel (`auto.backWatch`): bought with `auto.backBuy` and the automation On, else only decided. */
  private async handleBack(setup: FeedSetup): Promise<void> {
    if (!this.auto.backWatch) return;
    const now = this.clock();
    this.rollDay(now);
    if (this.seen.has(setup.id)) return;
    this.seen.add(setup.id);
    // The BACK of a gray POP is left alone, as the gray POP is (`auto.backAnyPop`: it is a BK too).
    if (setup.setup["weak"] === true && !this.auto.backAnyPop) return;

    const ticker = setup.ticker.toUpperCase();
    const pop = this.pops.get(ticker) ?? null;
    const mode = this.mode;
    const outcome = await this.decideBack(setup, now, ticker, pop, mode);
    const decision: AutoDecision = {
      at: new Date(this.clock()).toISOString(),
      alert_id: setup.id,
      alert_at: setup.at,
      ticker,
      price: setup.price,
      // a BACK's message carries its POP's readings
      vol_x: finite(setup.setup["vol_x"]),
      rvol1: finite(setup.setup["tv_rv1"]),
      rvol5: finite(setup.setup["tv_rv5"]),
      ran_pct: finite(setup.setup["ran_pct"]),
      on_list: typeof setup.setup["on_screen"] === "boolean" ? setup.setup["on_screen"] : null,
      list_rvol1: finite(setup.setup["rv1"]),
      bb_w: finite(setup.setup["bb_w"]),
      bb_over: finite(setup.setup["bb_over"]),
      body_pct: finite(setup.setup["body_pct"]),
      mode,
      ...outcome,
      // "BK" in front: the dashboard's list prints the words as they are, beside the POPs'
      text: `BK: ${outcome.text}`,
      stage: "back",
      since_n: finite(setup.setup["since_n"]),
      touched: finite(setup.setup["touched"]),
      at_close: setup.setup["at_close"] === true,
      pop_high: finite(setup.setup["pop_high"]),
      pop_price: pop?.price ?? null,
      pop_at: pop?.at ?? null,
    };
    if (decision.action === "would_place") {
      const alertMs = Date.parse(setup.at);
      this.backs.push({ ticker, atMs: Number.isFinite(alertMs) ? alertMs : now });
    }
    this.decisions.unshift(decision);
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
    this.journal.write("auto_back", { ...decision });
    if (this.auto.logQuotes) this.logQuote(decision);
    try {
      this.onDecided(decision);
    } catch (err) {
      console.error("tws-bridge: error in a listener of the automation's decisions:", err);
    }
    if (decision.reason !== "outside_hours") {
      const price = decision.price === null ? "" : ` ${formatPrice(decision.price)}`;
      this.say(`auto ${decision.ticker} BK${price}: ${outcome.text}`);
    }
  }

  /** The BK's rule, in order; then its buy (On with `auto.backBuy`) or what it would buy. */
  private async decideBack(
    setup: FeedSetup,
    now: number,
    ticker: string,
    pop: { price: number; atMs: number; at: string } | null,
    mode: AutoMode,
  ): Promise<Pick<AutoDecision, "action" | "reason" | "text" | "order_id" | "plan">> {
    const { auto } = this;
    const skip = (reason: string, words: string): Pick<AutoDecision, "action" | "reason" | "text" | "order_id" | "plan"> => ({
      action: "skipped",
      reason,
      text: words,
      order_id: null,
      plan: null,
    });

    // The same hours and the same floor as a POP, by the BK's own time and price.
    const range = this.dayAt(now).open;
    const alertMs = Date.parse(setup.at);
    if (!Number.isFinite(alertMs)) return skip("no_time", "the alert carries no time");
    if (range === null || alertMs < range.startMs || alertMs >= range.endMs) {
      return skip("outside_hours", `outside its hours (${this.hoursWords()} New York)`);
    }
    if (now - alertMs > auto.maxAlertAgeSec * 1000) {
      return skip("late", `it reached the helper ${Math.round((now - alertMs) / 1000)} s after the alert (the limit is ${auto.maxAlertAgeSec} s)`);
    }
    const price = setup.price;
    if (price === null || !(price > 0)) return skip("no_price", "the alert carries no price");
    if (auto.minPrice > 0 && price < auto.minPrice - 1e-9) {
      return skip("under_min_price", `its price ${formatPrice(price)} is under the floor of ${formatPrice(auto.minPrice)}`);
    }

    // Their three rules. Within so many candles of its POP: the alert's own count.
    const since = finite(setup.setup["since_n"]);
    if (since === null) return skip("no_since", "the alert does not say how many candles after its POP it came");
    if (since > auto.backMaxCandles) {
      return skip("far", `it came ${plural(since, "candle")} after its POP (the limit is ${auto.backMaxCandles})`);
    }
    // v55: with `auto.backNeedClose`, only a BACK sent at its touch candle's close above the basis.
    const atClose = setup.setup["at_close"] === true;
    if (auto.backNeedClose && !atClose) {
      return skip("not_at_close", `it was not sent at its candle's close above the basis (script v55's "The touch's close above the basis" must be in the alert)`);
    }
    // After a yellow POP (with `auto.backAnyPop`, any POP): one the helper heard today (a gray POP's
    // BACK gets here only then), before this alert.
    const popWord = auto.backAnyPop ? "POP" : "yellow POP";
    if (pop === null || !(pop.atMs < alertMs)) {
      return skip("no_pop", `the helper heard no ${popWord} of ${ticker} before it today`);
    }
    // …and that POP is the one this BK follows: a POP alert goes out at its candle's close and a
    // BK `since` candles later, so more than `since` + 2 minutes between the two means the helper
    // did not hear this BK's own POP (it was not running, or the feed was away), and the price it
    // remembers is an older POP's.
    // (A candle is the alert's own: 3 minutes for the 3-minute alert.)
    const gapMs = alertMs - pop.atMs;
    if (gapMs > (since + BACK_SLACK_CANDLES) * candleMsOf(setup.setup)) {
      return skip(
        "no_pop",
        `the helper did not hear the POP it follows (the last ${popWord} of ${ticker} it heard came ${Math.round(gapMs / 60_000)} min before, and the alert says ${plural(since, "candle")})`,
      );
    }
    // Under its POP's alert: its price, or for a BK sent at its candle's close the level it touched
    // (the close may be back over the POP's price; the dip was not).
    const touchedAt = finite(setup.setup["touched"]);
    if (atClose && touchedAt !== null) {
      if (!(touchedAt < pop.price - 1e-9)) {
        return skip("above_pop", `the level it touched ${formatPrice(touchedAt)} is not under its POP's ${formatPrice(pop.price)}`);
      }
    } else if (!(price < pop.price - 1e-9)) {
      return skip("above_pop", `its price ${formatPrice(price)} is not under its POP's ${formatPrice(pop.price)}`);
    }
    // The band its POP came out of (the BACK's message carries its POP's reading).
    if (auto.backMaxBandWidthPct > 0) {
      const width = finite(setup.setup["bb_w"]);
      if (width === null) return skip("wide_band", `the alert does not say how wide its POP's band was (the limit is ${auto.backMaxBandWidthPct}%)`);
      if (width > auto.backMaxBandWidthPct + 1e-9) {
        return skip("wide_band", `its POP's band was ${width}% wide (the limit is ${auto.backMaxBandWidthPct}%)`);
      }
    }
    // Its POP's candle closed green (the BACK's message carries its POP's `body`, script v54).
    if (auto.backNeedGreenPop) {
      const body = finite(setup.setup["body_pct"]);
      if (body === null) {
        return skip("not_green", "the alert does not say whether its POP's candle was green (script v54 must be in the 1-minute alert)");
      }
      if (!(body > 0)) return skip("not_green", `its POP's candle was not green (it closed ${body}% against its open)`);
    }

    // Its own one a ticker a day and its own count of the range's trades: a POP's trade of the
    // same stock, or the POPs' count, is no business of this channel. A BK it would have bought
    // (Watch only) counts as bought; a buy of its own counts once it has filled or while it still
    // waits, and one that ended with nothing filled gives its place and its ticker back.
    // With `auto.backPerTicker` over 1 a stock may have more, one after the other: the next only once
    // its last one is over (nothing waiting, nothing held). Watch only cannot know when an imagined
    // one would have ended, so there they count against the number alone.
    const orders = this.bridge.orders().filter((record) => isBackOrder(record) && backCounts(record));
    const mine = orders.filter((record) => record.ticker === ticker);
    const tookN = this.backs.filter((back) => back.ticker === ticker).length + mine.length;
    if (tookN >= auto.backPerTicker) {
      return skip(
        "ticker_done",
        auto.backPerTicker === 1
          ? `the BK channel already took ${ticker} today`
          : `the BK channel already took ${ticker} ${plural(tookN, "time")} today (the limit is ${auto.backPerTicker})`,
      );
    }
    if (mine.some((record) => !isDone(record.status) || record.held_qty > 0)) {
      return skip("ticker_busy", `the BK channel's last trade of ${ticker} is not over yet`);
    }
    const inRange = (ms: number): boolean => ms >= range.startMs && ms < range.endMs;
    const taken =
      this.backs.filter((back) => inRange(back.atMs)).length + orders.filter((record) => inRange(Date.parse(record.placed_at))).length;
    if (taken >= range.maxTrades) {
      return skip("day_full", `${taken} of ${plural(range.maxTrades, "BK")} taken in this range (${range.window.start}–${range.window.end})`);
    }
    // The day's money (`auto.cashUsd`), shared with the POPs. Watch only fills nothing, so spends nothing.
    const noMoney = this.moneyWords(range.window.amountUsd);
    if (noMoney !== null) return skip("no_cash", noMoney);

    // No buy waits past the end of the range.
    const validSec = Math.min(auto.backValidSec, Math.floor((range.endMs - now) / 1000));
    if (validSec < MIN_VALID_SEC) {
      return skip("window_closing", `its range ends in ${Math.max(0, validSec)} s: too late for a buy`);
    }
    // The level the BACK touched (v53); a BACK sent at the bounce's close has none: its price, then.
    // A BACK sent at its touch candle's close (v55) is bought from that close, its price.
    const line = atClose ? price : (touchedAt ?? price);
    const lineName = atClose ? "the close" : "the line";
    const buy: AutoBackBuy = {
      ticker,
      alertPrice: price,
      line,
      alertAt: setup.at,
      alertId: setup.id,
      validSec: auto.backValidSec,
      amountUsd: range.window.amountUsd,
      notAfterMs: range.endMs,
    };
    const after = `; ${plural(since, "candle")} after its POP at ${formatPrice(pop.price)}`;
    // "the line 2.40", or "the ask 2.35, under the line 2.40"
    const fromWords = (base: number, source: string): string =>
      base >= line - 1e-9 ? `${lineName} ${formatPrice(line)}` : `${source} ${formatPrice(base)}, under ${lineName} ${formatPrice(line)}`;

    if (mode !== "on" || !auto.backBuy) {
      try {
        const { plan, goodUntilMs } = this.bridge.autoBackPlan(buy);
        return {
          action: "would_place",
          reason: "would_place",
          text:
            `would buy at up to ${formatPrice(plan.limit)} (${auto.backLimitPct}% over ${fromWords(plan.basePrice, "the alert's price")}): ${plan.qty.toLocaleString("en-US")} shares ` +
            `(${formatUsd(buy.amountUsd)})` +
            (plan.takeProfit === null ? "" : `, take-profit ${formatPrice(plan.takeProfit)}${this.forWords(plan.takeProfitQty, plan.qty)}`) +
            (plan.stop === null ? "" : `, stop ${formatPrice(plan.stop)}`) +
            after,
          order_id: null,
          plan: { ...this.planOf(plan, goodUntilMs), trigger: plan.basePrice },
        };
      } catch (err) {
        return this.refused(err);
      }
    }

    const blocker = this.bridge.autoBlocker();
    if (blocker !== null) return skip(blocker.code, blocker.text);
    const noCash = await this.cashWords(buy.amountUsd);
    if (noCash !== null) return skip("no_cash", noCash);
    try {
      const { record, basePrice } = await this.bridge.autoBackOrder(buy);
      const { sent } = record;
      const from =
        sent.price_from === "ask" ? fromWords(basePrice, "the ask") : `${fromWords(basePrice, "the alert's price")}; no ask from TWS`;
      return {
        action: "placed",
        reason: "placed",
        text:
          `buys at up to ${formatPrice(sent.limit)} (${auto.backLimitPct}% over ${from}): ${sent.qty.toLocaleString("en-US")} shares ` +
          `(${formatUsd(buy.amountUsd)})` +
          (sent.take_profit === null ? "" : `, take-profit ${formatPrice(sent.take_profit)}${this.forWords(sent.take_profit_qty, sent.qty)}`) +
          (sent.stop === null ? "" : `, stop ${formatPrice(sent.stop)}`) +
          `, waits ${this.waitWords(validSec)}` +
          after,
        order_id: record.order_id,
        plan: {
          trigger: basePrice,
          limit: sent.limit,
          qty: sent.qty,
          take_profit: sent.take_profit,
          stop: sent.stop,
          good_until: sent.good_until,
        },
      };
    } catch (err) {
      return this.refused(err);
    }
  }

  /** The BK channel's own orders: placed today, filled today, waiting now, and positions held (any day). */
  private backOrderCounts(): { placed: number; trades: number; waiting: number; held: number } {
    const today = this.bridge.orders().filter(isBackOrder);
    return {
      placed: today.length,
      trades: today.filter((record) => record.filled_qty > 0).length,
      waiting: today.filter((record) => record.filled_qty === 0 && !isDone(record.status)).length,
      held: this.bridge.allOrders().filter((record) => isBackOrder(record) && record.held_qty > 0).length,
    };
  }

  /** The quote the spread rule goes by for this alert: asked for once, whoever asks first. */
  private spreadRead(setup: FeedSetup): Promise<{ quote: AutoQuote | null; error: unknown }> {
    let read = this.spreadReads.get(setup.id);
    if (read === undefined) {
      read = this.bridge.autoQuote(setup.ticker.toUpperCase(), this.spreadWaitMs).then(
        (quote) => ({ quote, error: null }),
        (error: unknown) => ({ quote: null, error }),
      );
      this.spreadReads.set(setup.id, read);
    }
    return read;
  }

  /**
   * The stock's bid and ask a moment after its POP was decided, as an `auto_quote` line: what the
   * spread was when a buy would have gone out. For the log alone (`auto.logQuotes`): it runs beside
   * the queue, so no decision and no order waits for it, nothing is decided by it, and whatever goes
   * wrong in it ends here. With TWS not connected there is nothing to read and no line.
   */
  private logQuote(decision: AutoDecision, early?: Promise<{ quote: AutoQuote | null; error: unknown }>): void {
    const base = { alert_id: decision.alert_id, ticker: decision.ticker, alert_at: decision.alert_at, price: decision.price };
    // The spread rule's own reading when there is one (taken as the alert came), else a reading now.
    const source: Promise<AutoQuote> =
      early === undefined
        ? this.bridge.autoQuote(decision.ticker, this.quoteWaitMs)
        : early.then(({ quote, error }) => {
            if (quote === null) throw error;
            return quote;
          });
    const read = source
      .then((quote) => {
        const { bid, ask } = quote;
        const spread = spreadPctOf(quote);
        this.journal.write("auto_quote", {
          ...base,
          bid,
          ask,
          last: quote.last,
          spread_pct: spread,
          // what TWS sent first (an old quote on a stock read minutes before), when it differs from the latest
          ...(quote.first_bid !== bid || quote.first_ask !== ask ? { first_bid: quote.first_bid, first_ask: quote.first_ask } : {}),
          waited_ms: quote.waited_ms,
          ...(quote.error === null ? {} : { error: quote.error }),
        });
      })
      .catch((err: unknown) => {
        if (err instanceof BridgeError && err.code === "tws_down") return;
        try {
          this.journal.write("auto_quote", { ...base, bid: null, ask: null, last: null, spread_pct: null, error: errorMessage(err) });
        } catch {
          // the log itself failed: there is nowhere left to say so
        }
      })
      .finally(() => void this.quotes.delete(read));
    this.quotes.add(read);
  }

  /**
   * The rule, in order. Everything up to the last steps asks nothing of TWS. `quote` is the spread
   * rule's reading once it has been waited for (null = TWS gave none); left out on the first pass.
   */
  private async decide(
    setup: FeedSetup,
    now: number,
    mode: AutoMode,
    quote?: AutoQuote | null,
  ): Promise<Pick<AutoDecision, "action" | "reason" | "text" | "order_id" | "plan" | "spread_pct">> {
    const { auto } = this;
    const skip = (reason: string, words: string): Pick<AutoDecision, "action" | "reason" | "text" | "order_id" | "plan"> => ({
      action: "skipped",
      reason,
      text: words,
      order_id: null,
      plan: null,
    });

    // Its hours: one range of the day, by the alert's own time and by the clock now.
    const day = this.dayAt(now);
    const range = day.open;
    const alertMs = Date.parse(setup.at);
    if (!Number.isFinite(alertMs)) return skip("no_time", "the alert carries no time");
    if (range === null || alertMs < range.startMs || alertMs >= range.endMs) {
      return skip("outside_hours", `outside its hours (${this.hoursWords()} New York)`);
    }
    const ageSec = Math.round((now - alertMs) / 1000);
    if (now - alertMs > auto.maxAlertAgeSec * 1000) {
      return skip("late", `it reached the helper ${ageSec} s after the alert (the limit is ${auto.maxAlertAgeSec} s)`);
    }
    const price = setup.price;
    if (price === null || !(price > 0)) return skip("no_price", "the alert carries no price");
    // The operator's floor (2026-11-28, "maybe we ignore below $0.5?"): under it the commission is
    // at its 1% cap each way, and a tick is a large part of the price.
    if (auto.minPrice > 0 && price < auto.minPrice - 1e-9) {
      return skip("under_min_price", `its price ${formatPrice(price)} is under the floor of ${formatPrice(auto.minPrice)}`);
    }
    // The operator's two conditions (2026-11-29), measured first (research/ema-vwap/
    // signal_hours_study.py): a pop that barely made the script's 10% and a stock with little
    // relative volume were the trades that lost. The pop's size is in every POP message, so an
    // alert without it is not bought while the rule is on. The RVol is the server's own figure
    // for a stock on its Momentum list; a stock off the list has none, and the rule leaves it be.
    if (auto.minRanPct > 0) {
      const ran = finite(setup.setup["ran_pct"]);
      if (ran === null) return skip("small_pop", `the alert does not say how far the pop went (it needs ${auto.minRanPct}% above its basis)`);
      if (ran < auto.minRanPct - 1e-9) {
        return skip("small_pop", `the pop is ${ran}% above its basis (it needs ${auto.minRanPct}%)`);
      }
    }
    if (auto.minRvol1 > 0) {
      const listRvol = finite(setup.setup["rv1"]);
      if (listRvol !== null && listRvol < auto.minRvol1) {
        return skip("low_rvol", `the stock's RVol 1m is ${Math.round(listRvol).toLocaleString("en-US")}% (it needs ${auto.minRvol1.toLocaleString("en-US")}%)`);
      }
    }
    // The Bollinger filter (the operator, 2026-11-29: "I want it to be enabled now, not to wait";
    // docs/vwap-setup.md §22.12). The script (v51) sends the band's two readings with the POP: how
    // wide it stood three candles before, and where the POP candle closed against its upper line.
    // A pop inside a band already wide lost in the measurement, and so did one that did not close
    // over the line. An alert without a reading (a script older than v51 in the alert) is not
    // bought while a rule is on: the rule is there to be kept, and the words say what is missing.
    if (auto.maxBandWidthPct > 0) {
      const width = finite(setup.setup["bb_w"]);
      if (width === null) {
        return skip("wide_band", `the alert does not say how wide the band was (script v51 must be in the 1-minute alert; the limit is ${auto.maxBandWidthPct}%)`);
      }
      if (width > auto.maxBandWidthPct + 1e-9) {
        return skip("wide_band", `the band was ${width}% wide before the pop (the limit is ${auto.maxBandWidthPct}%)`);
      }
    }
    if (auto.needCloseOverBand) {
      const over = finite(setup.setup["bb_over"]);
      if (over === null) {
        return skip("under_band", "the alert does not say where the POP candle closed against the band (script v51 must be in the 1-minute alert)");
      }
      if (!(over > 0)) return skip("under_band", `the POP candle closed ${over}% against the band's upper line, not over it`);
    }

    // One trade per ticker a day, and never a second order beside one that is working or held.
    // Upper-cased as the bridge writes every ticker on its book, so the two are told to be the same.
    const ticker = setup.ticker.toUpperCase();
    const mine = this.bridge.orders().filter(isPopOrder);
    if (mine.some((record) => record.ticker === ticker && record.filled_qty > 0)) {
      return skip("ticker_done", `${ticker} was already traded today`);
    }
    const imaginedOpen = mode === "watch" && this.imagined.some((buy) => buy.ticker === ticker && buy.untilMs > now);
    // A BK's order of the same stock is the other channel's: it does not stop a POP.
    if (imaginedOpen || this.bridge.openOrdersFor(ticker).some((record) => !isBackOrder(record))) {
      return skip("ticker_open", `an order for ${ticker} is already working or held`);
    }

    // The range's trades, and how many buys may wait at once. Only buys that have filled count
    // against the range (the operator, 2026-11-28: place them, "stop when 5 of them filled (and
    // cancel the rest)"); a buy that is waiting takes one of the waiting places, whatever has
    // filled, and gives it back when it ends unfilled.
    if (range.trades >= range.maxTrades) {
      return skip("day_full", `${range.trades} of ${plural(range.maxTrades, "trade")} filled in this range (${range.window.start}–${range.window.end})`);
    }
    // The day's money (`auto.cashUsd`): POPs and BKs together, by what filled.
    const noMoney = this.moneyWords(range.window.amountUsd);
    if (noMoney !== null) return skip("no_cash", noMoney);
    if (day.placed >= auto.maxOrdersPerDay) {
      return skip("daily_limit", `${day.placed} buys placed today (the limit is ${auto.maxOrdersPerDay})`);
    }
    if (day.waiting >= auto.maxWaiting) {
      return skip("no_slot", `${plural(day.waiting, "buy is", "buys are")} waiting already (at most ${auto.maxWaiting} at once)`);
    }

    // No buy waits past the end of the range.
    const validSec = Math.min(auto.entryValidSec, Math.floor((range.endMs - now) / 1000));
    if (validSec < MIN_VALID_SEC) {
      return skip("window_closing", `its range ends in ${Math.max(0, validSec)} s: too late for a waiting buy`);
    }

    // `auto.entryFrom` "high" (2026-12-03, research/ema-vwap/pop_break_study.py): the buy triggers
    // `entryOverHighPct` over the POP candle's high (script v56's `high`), not `entryStopPct` over its close.
    let entryStopPct: number | undefined;
    let highWords = "";
    if (auto.entryFrom === "high") {
      const high = finite(setup.setup["pop_high"]);
      if (high === null || !(high > 0)) {
        return skip("no_high", "the alert does not say its POP candle's high (script v56 must be in the alert)");
      }
      const level = Math.max(high, price) * (1 + auto.entryOverHighPct / 100);
      entryStopPct = (level / price - 1) * 100;
      if (auto.maxTriggerGapPct > 0 && entryStopPct > auto.maxTriggerGapPct + 1e-9) {
        return skip(
          "wide_trigger_gap",
          `the trigger ${formatPrice(level)} is ${Math.round(entryStopPct * 10) / 10}% above the alert's price ${formatPrice(price)} (the limit is ${auto.maxTriggerGapPct}%)`,
        );
      }
      highWords = ` (${auto.entryOverHighPct}% over its POP candle's high ${formatPrice(high)})`;
    }

    // The spread (`auto.maxSpreadPct`): the one step of the rule that waits, for the quote asked for
    // when the alert came. After the wait the rule is gone through again from its top, with the
    // clock and the counts as they then are: a buy that filled meanwhile counts.
    if (auto.maxSpreadPct > 0) {
      if (quote === undefined) {
        const read = await this.spreadRead(setup);
        if (this.closed || this.mode !== mode) return skip("switched", "the automation was switched while the quote was read");
        // A decision that waited for the quote carries what it read.
        return { ...(await this.decide(setup, this.clock(), mode, read.quote)), spread_pct: spreadPctOf(read.quote) };
      }
      const spread = spreadPctOf(quote);
      if (quote !== null && spread !== null && spread > auto.maxSpreadPct + 1e-9) {
        return skip(
          "wide_spread",
          `the spread is ${spread}% (bid ${formatPrice(quote.bid ?? 0)}, ask ${formatPrice(quote.ask ?? 0)}; the limit is ${auto.maxSpreadPct}%)`,
        );
      }
    }

    const buy: AutoBuy = {
      ticker,
      alertPrice: price,
      alertAt: setup.at,
      alertId: setup.id,
      validSec: auto.entryValidSec,
      ...(entryStopPct === undefined ? {} : { entryStopPct }),
      amountUsd: range.window.amountUsd,
      notAfterMs: range.endMs,
    };

    if (mode === "watch") {
      try {
        const { plan, goodUntilMs } = this.bridge.autoPlan(buy);
        this.imagined.push({ ticker, atMs: now, untilMs: goodUntilMs });
        this.wouldPlaced += 1;
        return {
          action: "would_place",
          reason: "would_place",
          text: `would buy ${this.describe(plan, validSec, buy.amountUsd, highWords)}`,
          order_id: null,
          plan: this.planOf(plan, goodUntilMs),
        };
      } catch (err) {
        return this.refused(err);
      }
    }

    const blocker = this.bridge.autoBlocker();
    if (blocker !== null) return skip(blocker.code, blocker.text);
    const noCash = await this.cashWords(buy.amountUsd);
    if (noCash !== null) return skip("no_cash", noCash);

    try {
      const record = await this.bridge.autoOrder(buy);
      const { sent } = record;
      return {
        action: "placed",
        reason: "placed",
        text:
          `buys if ≥ ${formatPrice(sent.trigger ?? sent.limit)}${highWords}: ${sent.qty.toLocaleString("en-US")} shares ` +
          `(${formatUsd(buy.amountUsd)})` +
          (sent.take_profit === null ? "" : `, take-profit ${formatPrice(sent.take_profit)}${this.forWords(sent.take_profit_qty, sent.qty)}`) +
          (sent.stop === null ? "" : `, stop ${formatPrice(sent.stop)}`) +
          `, waits ${this.waitWords(validSec)}`,
        order_id: record.order_id,
        plan: {
          trigger: sent.trigger ?? sent.limit,
          limit: sent.limit,
          qty: sent.qty,
          take_profit: sent.take_profit,
          stop: sent.stop,
          good_until: sent.good_until,
        },
      };
    } catch (err) {
      return this.refused(err);
    }
  }

  /** A refusal of the bridge (a rail, TWS) or anything else that went wrong, as a decision. */
  private refused(err: unknown): Pick<AutoDecision, "action" | "reason" | "text" | "order_id" | "plan"> {
    const code = err instanceof BridgeError ? err.code : "internal";
    if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the automation:", err);
    return {
      action: SKIP_CODES.has(code) ? "skipped" : "failed",
      reason: code,
      text: errorMessage(err),
      order_id: null,
      plan: null,
    };
  }

  private describe(plan: OrderPlan, validSec: number, amountUsd: number, triggerWords = ""): string {
    return (
      `if ≥ ${formatPrice(plan.trigger ?? plan.limit)}${triggerWords}: ${plan.qty.toLocaleString("en-US")} shares ` +
      `(${formatUsd(amountUsd)})` +
      (plan.takeProfit === null ? "" : `, take-profit ${formatPrice(plan.takeProfit)}${this.forWords(plan.takeProfitQty, plan.qty)}`) +
      (plan.stop === null ? "" : `, stop ${formatPrice(plan.stop)}`) +
      `, waiting ${this.waitWords(validSec)}`
    );
  }

  /** " for 75 of them" when the take-profit is for a part of the shares; nothing when it is for all. */
  private forWords(takeProfitQty: number | null, qty: number): string {
    return takeProfitQty === null || takeProfitQty >= qty ? "" : ` for ${takeProfitQty.toLocaleString("en-US")} of them`;
  }

  private waitWords(validSec: number): string {
    return validSec % 60 === 0 ? `${validSec / 60} min` : `${validSec} s`;
  }

  private planOf(plan: OrderPlan, goodUntilMs: number): AutoPlan {
    return {
      trigger: plan.trigger ?? plan.limit,
      limit: plan.limit,
      qty: plan.qty,
      take_profit: plan.takeProfit,
      stop: plan.stop,
      good_until: new Date(goodUntilMs).toISOString(),
    };
  }

  // ------------------------------------------------------- the day's state

  /** The ranges of the New York day `ms` falls on, as instants, in the order of config.json. */
  private rangesOn(ms: number): Array<{ window: AutoWindow; startMs: number; endMs: number }> {
    const date = nyDate(ms);
    return this.auto.windows.map((window) => ({
      window,
      startMs: nyInstant(date, minutesOfDay(window.start) ?? 0),
      endMs: nyInstant(date, minutesOfDay(window.end) ?? 0),
    }));
  }

  /**
   * Where the day stands, from the bridge's book: the automation's own orders only, each counted
   * in the range of the day it was placed in. A trade is a buy that filled at least in part; a
   * waiting buy is one still working with nothing filled. In "watch only" the buys it would have
   * placed count as waiting until the time they would have stopped waiting.
   */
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
    const today = this.bridge.orders().filter(isPopOrder);
    let trades = 0;
    let waiting = 0;
    for (const record of today) {
      const range = of(Date.parse(record.placed_at));
      const traded = record.filled_qty > 0;
      const waits = !traded && !isDone(record.status);
      if (traded) trades += 1;
      if (waits) waiting += 1;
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
    // A position kept from an earlier day is still a position.
    const held = this.bridge.allOrders().filter((record) => isPopOrder(record) && record.held_qty > 0).length;
    return { ranges, open: ranges.find((range) => range.open) ?? null, placed, trades, waiting, held };
  }

  /**
   * The day's money (`auto.cashUsd`), as a cash account counts it, over both channels' orders: what
   * today's buys that filled cost, and what the positions from an earlier day held when first seen
   * today (they count all day: a sale gives its money back the next business day). A buy still
   * waiting counts for nothing (the operator's rule for the ranges; research/ema-vwap/
   * live_start_study.py). The book holds only today's orders after a restart: a position kept from
   * an earlier day counts while the helper has run since; `auto.checkCash` sees every one.
   */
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

  /** Why a buy of `amountUsd` does not fit in the day's money (`auto.cashUsd`), or null when it does or there is no limit. */
  private moneyWords(amountUsd: number): string | null {
    const money = this.moneyAt();
    if (money.free === null || money.free + 0.005 >= amountUsd) return null;
    const used = money.spent + money.held;
    const parts =
      money.held > 0 ? ` (today's buys ${formatUsd(money.spent)}, positions from an earlier day ${formatUsd(money.held)})` : "";
    return `${formatUsd(used)} of the day's ${formatUsd(this.auto.cashUsd)} is spent${parts}: a ${formatUsd(amountUsd)} buy does not fit`;
  }

  /**
   * `auto.checkCash`: the account's settled cash, read from TWS now, against a buy of `amountUsd`.
   * Why the buy does not fit, or null when it does or the check is off. While TWS does not say, no buy fits.
   */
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

  /**
   * A buy filled. When the day's money (`auto.cashUsd`) no longer fits the smallest buy of a range,
   * the buys still waiting, both channels', are cancelled: nothing more can be paid for today.
   */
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

  /** "04:00–05:00" or "04:00–05:00, 07:30–09:00": the ranges as set. */
  private hoursWords(): string {
    return this.auto.windows.map((window) => `${window.start}–${window.end}`).join(", ");
  }

  /**
   * An order changed. When a range has had its trades, its buys that are still waiting are
   * cancelled: they were placed so that enough of them would fill, and enough have. Several can
   * fill in the same moment, before this cancel reaches TWS: a range can end with more trades
   * than its budget pays for, by `maxWaiting − 1` at most. The operator's choice (2026-11-28).
   */
  private onOrderChanged(record: OrderRecord): void {
    if (this.closed || record.source !== "auto" || !(record.filled_qty > 0)) return;
    this.onMoneySpent();
    // Each channel fills its own range: the POPs' trades cancel the POPs' waiting buys, the BKs' the BKs'.
    const channel = isBackOrder(record) ? isBackOrder : isPopOrder;
    const placedMs = Date.parse(record.placed_at);
    if (!Number.isFinite(placedMs)) return;
    const range = this.rangesOn(placedMs).find((candidate) => placedMs >= candidate.startMs && placedMs < candidate.endMs);
    if (range === undefined) return;
    const within = (other: OrderRecord): boolean => {
      const ms = Date.parse(other.placed_at);
      return channel(other) && ms >= range.startMs && ms < range.endMs;
    };
    const inRange = this.bridge.allOrders().filter(within);
    const trades = inRange.filter((other) => other.filled_qty > 0).length;
    const maxTrades = windowTrades(range.window);
    if (trades < maxTrades) return;
    const waiting = inRange.filter((other) => other.filled_qty === 0 && !isDone(other.status) && other.status !== "PendingCancel");
    if (waiting.length === 0) return;
    const hours = `${range.window.start}–${range.window.end}`;
    const whose = channel === isBackOrder ? "BK" : "trade";
    const cancelled = this.bridge.cancelAutoWaiting(`the range ${hours} has its ${plural(maxTrades, whose)}`, within);
    this.journal.write("auto_range_full", {
      start: range.window.start,
      end: range.window.end,
      trades,
      max_trades: maxTrades,
      cancelled,
      ...(channel === isBackOrder ? { channel: "back" } : {}),
    });
  }

  private blockedNow(day: Day, feed: FeedStatus): { code: AutoBlocked; text: string } | null {
    const { auto } = this;
    if (this.mode === "off") return { code: "off", text: "The automation is off." };
    if (this.mode === "watch") {
      return { code: "watch", text: "Watch only: it logs what it would do and places nothing." };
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

  /** A new New York date: the day's memory starts empty. Orders are the book's to keep. */
  private rollDay(now: number): void {
    const today = nyDate(now);
    if (today === this.day) return;
    this.day = today;
    this.seen = new Set();
    this.decisions = [];
    this.strongPops = 0;
    this.weakPops = 0;
    this.recordedPops = 0;
    this.imagined = [];
    this.wouldPlaced = 0;
    this.carried = new Map();
    this.spreadReads.clear();
    this.pops = new Map();
    this.backs = [];
  }

  /**
   * After a restart: today's alerts and decisions from the log, so an alert the feed replays is
   * not decided twice and `GET /auto` shows the day as it was.
   */
  private restore(): void {
    const now = this.clock();
    for (const event of this.journal.readDay(this.day)) {
      if (event["type"] === "auto_alert") {
        const id = text(event["alert_id"]);
        if (id === null || this.seen.has(id)) continue;
        this.seen.add(id);
        if (event["weak"] === true) {
          this.weakPops += 1;
          // a gray POP is remembered for the BK channel again (its line carries its price since 2026-12-02)
          const ticker = text(event["ticker"]);
          const at = text(event["alert_at"]);
          if (this.auto.backWatch && this.auto.backAnyPop && ticker !== null && at !== null) {
            this.rememberPop(ticker.toUpperCase(), finite(event["price"]), at);
          }
        }
      } else if (event["type"] === "auto_recorded") {
        // a POP of another candle: only that it was heard, so a replay is not written down twice
        const id = text(event["alert_id"]);
        if (id === null || this.seen.has(id)) continue;
        this.seen.add(id);
        this.recordedPops += 1;
      } else if (event["type"] === "auto_decision") {
        const decision = decisionFromJournal(event);
        if (decision === null || this.seen.has(decision.alert_id)) continue;
        this.seen.add(decision.alert_id);
        this.strongPops += 1;
        this.decisions.unshift(decision);
        this.rememberPop(decision.ticker, decision.price, decision.alert_at);
        if (decision.action !== "would_place") continue;
        this.wouldPlaced += 1;
        const until = decision.plan?.good_until ?? null;
        const untilMs = until === null ? Number.NaN : Date.parse(until);
        const atMs = Date.parse(decision.at);
        if (Number.isFinite(untilMs) && untilMs > now) {
          this.imagined.push({ ticker: decision.ticker, atMs: Number.isFinite(atMs) ? atMs : now, untilMs });
        }
      } else if (event["type"] === "auto_back") {
        const decision = decisionFromJournal(event);
        if (decision === null || this.seen.has(decision.alert_id)) continue;
        this.seen.add(decision.alert_id);
        this.decisions.unshift(decision);
        const alertMs = Date.parse(decision.alert_at);
        if (decision.action === "would_place" && Number.isFinite(alertMs)) this.backs.push({ ticker: decision.ticker, atMs: alertMs });
      }
    }
    if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
  }
}
