import { BarSizeSetting, SecType } from "@stoqey/ib";
import type { Contract, ContractDetails, Order } from "@stoqey/ib";
import type { ArmedStore } from "./armed-store.js";
import { isDone, isLiveOrder, OrderBook } from "./book.js";
import type { BookLeg, ExitState, LegState, OrderRecord, OrderSource, PriceChange } from "./book.js";
import {
  BOUNCE_DEFAULT_CONFIRM_SEC,
  BOUNCE_DEFAULT_MAX_DIP_PCT,
  BOUNCE_DEFAULT_MAX_PULLBACK_PCT,
  BOUNCE_DEFAULT_PCT,
  BOUNCE_DEFAULT_RECLAIM,
  BounceWatch,
} from "./bounce.js";
import type { ArmedBounceRecord } from "./bounce.js";
import { minutesOfDay } from "./config.js";
import type { AutoConfig, AutoT2Config, Config, LimitsConfig, OrderConfig } from "./config.js";
import { badRequest, BridgeError, errorMessage } from "./errors.js";
import { describeDisplayGroups, parseContractInfo } from "./groups.js";
import type { GroupContent, GroupReading } from "./groups.js";
import type { Journal, JournalFields } from "./journal.js";
import { NotConnectedError, TwsRequestError, TwsTimeoutError } from "./link.js";
import type {
  AccountValue,
  Candle,
  DisplayGroupEvent,
  ExecutionEvent,
  FocusSent,
  OpenOrderEvent,
  OrderMessageEvent,
  OrderStatusEvent,
  PositionRow,
  TwsLink,
} from "./link.js";
import {
  buildBracket,
  buyOrder,
  computeEma,
  computeProjectedEma,
  computeT2Reading,
  EMA_TIMEFRAMES,
  formatPct,
  formatPrice,
  formatUsd,
  ibUtcDateTime,
  planChase,
  planOrder,
  roundDown,
  roundNearest,
  sellLimit,
  inOcaGroup,
  sellOrder,
  stopEntryGoodUntil,
  stopEntryOff,
  stopOrder,
  takeProfitOrder,
} from "./order.js";
import type { EmaTimeframe, Entry, LegName, OrderPlan, Sizing, T2Reading } from "./order.js";
import { isNyEthSession, nyDate, nyInstant, nyTime, systemClock } from "./time.js";
import type { Clock } from "./time.js";

const TICKER_FORMAT = /^[A-Z][A-Z0-9.]{0,6}$/;
const MAX_PRICE = 100000;
/** How many prior New York days' logs to replay at startup so multi-day swing positions survive restarts. */
const RESTORE_LOOKBACK_DAYS = 14;
/** An alert older than this is not acted on. */
export const ALERT_MAX_AGE_MS = 10 * 60 * 1000;
/** The dashboard's server and this Mac do not share a clock: allow this much "from the future". */
const ALERT_CLOCK_SKEW_MS = 60 * 1000;
const CONTRACT_CACHE_MS = 12 * 60 * 60 * 1000;
/** A display group's event names the contract a `/focus` sent within this long: the focus did it. */
const FOCUS_ANSWER_MS = 2000;
/** Two changes the bridge sends to the same TWS order are kept at least this far apart. */
export const CHANGE_SPACING_MS = 300;
/**
 * A refusal from TWS against an order within this long of a change the bridge sent to it, and
 * before TWS has reported the order with the new price, is taken to be about that change.
 */
const CHANGE_ANSWER_MS = 5000;
/** Two prices are the same price when they are this close (TWS reports them as binary fractions). */
const PRICE_EPS = 1e-9;
/**
 * A stop entry that TWS reports cancelled this close to its end (or after it), with nothing filled
 * and no cancel asked by the bridge, is taken to have expired: IB's clock and this Mac's are not
 * one clock.
 */
const EXPIRY_CLOCK_SLACK_MS = 2000;
/** How many times `/sell` looks at an order again when it changed while TWS was being asked. */
const SELL_PASSES = 4;

/** When a ticker has several listings, the one on one of these primary exchanges is taken. */
export const US_PRIMARY_EXCHANGES: ReadonlySet<string> = new Set(["NASDAQ", "NYSE", "AMEX", "ARCA", "BATS"]);

/** TWS's "no security definition has been found for the request". */
const CODE_NO_SECURITY = 200;

/**
 * Messages TWS sends against an order id that report on a cancel, not a failure of the order:
 * cancelled (202), nothing to cancel (135, 10147), not cancellable in this state (161, 10148).
 */
const CANCEL_NOTICE_CODES = new Set([202, 135, 161, 10147, 10148]);

/** Of those, the two that say TWS has no such order at all ("not found"). */
const ORDER_NOT_FOUND_CODES = new Set([135, 10147]);

/**
 * "Order held while securities are located" (404): IB took a sell order of a bracket for a short
 * sale (the buy filled in parts, and for a moment the exit was for more shares than the account
 * held) and holds it until shares to borrow are found. Seen on six paper orders by 2026-12-11; in
 * every one where the price then reached the stop, the stop never sold (DRMA and XTLB that day:
 * sold by hand 17% under the buy; XTLB's two exits were cancelled by IB three minutes on).
 */
const HELD_FOR_LOCATE_CODE = 404;

/** True when TWS's `orderStatus.whyHeld` reports a short-sale locate hold (e.g. `"locate"` or `"locate,trigger"`). */
function isLocateHeld(whyHeld: string | undefined): boolean {
  return typeof whyHeld === "string" && /\blocate\b/i.test(whyHeld);
}
/**
 * A click's quote read takes the last price heard within this long of TWS's first answer: long
 * enough for the live price to follow an old one TWS had kept, short enough for a click.
 */
const QUOTE_FRESH_SETTLE_MS = 350;
/** After that message the exits are re-sent this long later: the buy's last fills and the position get the moment. */
const REPAIR_DELAY_MS = 1500;
/** …and when that cannot be done yet (the buy still works, TWS is silent), it is tried again this often… */
const REPAIR_RETRY_MS = 2000;
/** …this many times in all: a minute. */
const REPAIR_TRIES = 30;
/** How many of those tries, counted from the first that reads it, wait for TWS's position to show all the order holds, before the exits go in for what it shows. */
const REPAIR_POSITION_TRIES = 5;
/** How long TWS has to report the new stop as working before the repair says it does not know of one. */
const REPAIR_CONFIRM_MS = 5000;

/** What the bridge keeps, while it runs, about an order whose exits IB held ("Order held while securities are located"). */
interface HeldExits {
  /** "waiting": the repair is due or at work. "repaired": TWS reported the new stop working. "left": the bridge does no more. */
  state: "waiting" | "repaired" | "left";
  tries: number;
  /** The tries that got as far as reading the account's position. */
  positionTries: number;
  /** Why the last try did not get there. */
  why: string;
  /** The warning that stands on the order; "": none. */
  text: string;
  /** The repair has asked TWS to cancel an exit of the bracket. */
  cancelled: boolean;
  /** The exits the repair placed, by TWS order id… */
  own: Set<number>;
  /** …and what TWS said against one of them. */
  ownTrouble: Map<number, string>;
  /** The bracket's exits they took the place of. */
  retired: Set<number>;
  /** The new exits are out and TWS's word on the stop is waited for: what that wait needs. */
  placed: { qty: number; stopId: number | null; targetId: number | null } | null;
}

/** "OrderId N that needs to be cancelled cannot be cancelled, state: <its state>." */
const CODE_NOT_CANCELLABLE = 10148;

/**
 * "Unable to modify this order as it is still being processed" (2102). Its number is among TWS's
 * warnings, and it is a refusal all the same: the change did not happen.
 */
const CHANGE_REFUSED_NOTICE_CODES = new Set([2102]);

const LEG_WORDS: Record<BookLeg, string> = { parent: "buy", take_profit: "take-profit", stop: "stop", exit: "sell" };

/**
 * The status the bridge itself gives a buy that TWS will never report on: it never went out, or
 * TWS says it has no such order. It is TWS's own word for "not working, was refused".
 */
const STATUS_NOT_WORKING = "Inactive";

export interface ResolvedContract {
  conid: number;
  /** The symbol as TWS spells it (a class share is "BRK B", not "BRK.B"). */
  symbol: string;
  primaryExch: string | null;
}

export interface Check {
  name: string;
  detail: string;
}

export interface StatusData {
  version: string;
  /**
   * `offline`: TWS is connected to the bridge but says it has lost IB's servers; orders are
   * refused (`tws_offline`) until it is back. Always false while `connected` is false.
   */
  tws: {
    connected: boolean;
    port: number;
    paper: boolean;
    accounts: string[];
    offline: boolean;
    /** Non-null when TWS reported broken US market data or a competing IBKR session. */
    market_data_error: string | null;
    market_data_code: number | null;
  };
  enabled: boolean;
  halted: boolean;
  paper_only: boolean;
  /** The configured group: the one `/focus` moves. */
  display_group: number;
  /**
   * What each of TWS's display groups shows right now, by group number: a ticker, the raw
   * `"<conid>@<exchange>"` while its ticker is not known, `"combo"`, or null for nothing (or not
   * heard from yet). Empty while TWS is not connected or has not listed its groups.
   */
  display_groups: Array<{ id: number; shows: string | null }>;
  order: OrderConfig;
  limits: LimitsConfig;
  today: { orders: number; filled: number };
  /** True when this bridge supports quick resting limit orders priced from a live TWS EMA (`ema_len`). */
  ema_limit: true;
  /** True when this bridge supports partial sells (`POST /sell { pct }`), `POST /stop`, and `POST /target`. */
  position_manage: true;
  /** True when this bridge supports Fast Projected EMA (`project_ema: true`) on quick EMA limits. */
  ema_project: true;
  /** True when this bridge scales quick EMA GTD expiry by timeframe and accepts explicit `valid_sec`. */
  ema_valid_sec: true;
  /** True when this bridge supports armed bounce-confirmed entries (`POST /arm`, `POST /disarm`). */
  bounce_entry: true;
  /** True when quick orders accept `amount_usd`, `limit_offset_pct`, `max_spread_pct`, and custom `limit_price`. */
  quick_controls: true;
  /** True when `POST /sell` accepts an optional manual `limit_price` fallback (works even if TWS market data is down). */
  sell_limit_price: true;
  /** Today's armed bounce watches (active and completed), newest first. */
  armed: ArmedBounceRecord[];
}

export interface FocusData {
  ticker: string;
  conid: number;
  group: number;
}

export interface PreviewData {
  ticker: string;
  /** "now" (a limit buy) or "stop" (a stop-limit buy that waits above the alert). */
  entry: Entry;
  qty: number;
  /** How the quantity was arrived at: `amountUsd` dollars' worth, or a number of shares. */
  sizing: Sizing;
  limit: number;
  /** A stop entry's trigger; null for a buy now. */
  trigger: number | null;
  /** When a stop entry would stop waiting (ISO time); null for a buy now. */
  good_until: string | null;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  notional: number;
  /** What the limit was worked out from. "alert" under `priceFrom: "ask"` means the fallback was used. */
  price_from: "alert" | "ask";
  /** Why the price did not come from where the config says, when it did not; else null. */
  note: string | null;
  checks: Check[];
}

export interface OrderData {
  order_id: number;
  ticker: string;
  entry: Entry;
  qty: number;
  sizing: Sizing;
  limit: number;
  trigger: number | null;
  good_until: string | null;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  price_from: "alert" | "ask";
  note: string | null;
  status: string;
}

export interface ChaseData {
  order_id: number;
  limit: number;
  take_profit: number | null;
  stop: number | null;
  stop_limit: number | null;
  chases: number;
  status: string;
}

export interface SellData {
  order_id: number;
  /** The shares the sell is for. */
  qty: number;
  limit: number;
  /** The status of the order doing the selling. */
  status: string;
  via: "take_profit" | "new_order";
}

export interface StopData {
  order_id: number;
  stop: number;
  stop_limit: number;
  status: string;
  /** Live EMA value when moved via `ema_len`. */
  ema?: number;
}

export interface TargetData {
  order_id: number;
  take_profit: number | null;
  status: string;
}

/**
 * A change the bridge sent to an order (or a sell order it placed) that TWS has neither reported
 * back nor refused yet. It is what a refusal is matched against, and it knows what the book goes
 * back to then.
 */
interface SentChange {
  /** "stop": stop placement/move. "target": take-profit placement/move. "resize": shrinking exit legs before a partial sell. "ema_follow": auto-follow EMA trailed a waiting buy up. */
  what: "chase" | "sell" | "stop" | "target" | "resize" | "ema_follow";
  /** The order's quantity before the change, when the change carried another: put back if TWS refuses it. Null = it was not known. */
  backQty?: number | null;
  atMs: number;
  /** How TWS will report the order once it has taken this. */
  expect: { lmtPrice: number; auxPrice: number | null; qty?: number };
  /** A new order rather than a change to one: there is nothing to go back to. */
  fresh: boolean;
  /** The prices the book goes back to when TWS refuses the change. */
  back: PriceChange;
  /** The bracket's `/sell` as it was before the change, when the change touched it. */
  backExit?: ExitState | null;
  /** TWS's words, once it has refused. */
  refused: string | null;
}

/** What `/sell` does next for an order, from where the order stands. */
type SellStep = "reprice" | "finish_buy" | "take_profit" | "cancel_target" | "cancel_stop" | "new_order";

/**
 * What a sell is for. "all": everything the order holds (a click on Sell; the exit watch when the
 * stop is due). "target": only the shares the take-profit order is for, by moving that order (the
 * exit watch when a take-profit for part of the position was passed over): the rest is not sold.
 */
export type SellScope = "all" | "target";

/**
 * An order that holds nothing any more while a sell order of its own still works: the grace
 * period TWS gets to cancel that order itself (`timer`), and whether it is over (`due`).
 */
interface FlatWatch {
  timer: NodeJS.Timeout | null;
  due: boolean;
}

/**
 * An order as it was asked for. A quick order (2026-12-07: a click on the page's quick-order strip,
 * with no alert behind it) carries no price: `prepare` reads TWS's live ask for it and that ask
 * stands where the alert's price would (`OrderRequest`, which is what is sent and kept).
 */
type OrderAsk = Omit<OrderRequest, "alertPrice"> & { alertPrice: number | null };

interface OrderRequest {
  ticker: string;
  alertPrice: number;
  alertStop: number | null;
  qty: number | null;
  stage: string | null;
  alertAtMs: number | null;
  alertAt: string | null;
  alertId: string | null;
  entry: Entry;
  /** The chart level a resting `entry: "limit"` click rests at (e.g. 20 EMA); null for other entries. */
  limitPrice: number | null;
  /** A quick order: no alert behind it, priced from the live ask (or a live TWS EMA when `emaLen` is set). */
  quick: boolean;
  /** Optional EMA length (2..200) for a quick resting limit order computed from live TWS candles. */
  emaLen: number | null;
  /** Candle timeframe for `emaLen` ("1m", "2m", "3m", "5m", "10m", "15m"; defaults to "1m"). */
  emaTf: EmaTimeframe;
  /** Optional % above the computed EMA for the buy limit (0..10; overrides `order.entryLimitOffsetPct`). */
  emaOffsetPct: number | null;
  /** Optional take-profit % override (0..100; 0 = none) for quick orders. */
  takeProfitPct: number | null;
  /** Optional stop-loss % override (0..50; 0 = none) for quick orders. */
  stopPct: number | null;
  /** True when the bridge should periodically trail a waiting quick EMA limit upward as the live EMA rises. */
  followEma: boolean;
  /** True when quick EMA limit uses Fast Projected EMA (`emaAtOpen + capped closed-bar slope`). */
  projectEma: boolean;
  /** Optional explicit GTD expiry override in seconds (60..604800) for quick limit orders; null = auto by timeframe. */
  validSec: number | null;
  /** Optional dollar sizing override for quick orders (capped by `limits.maxNotionalUsd`). */
  amountUsd: number | null;
  /** Optional limit offset (%) above live ask (0..5) for quick instant buys (`entry: "now"`). */
  limitOffsetPct: number | null;
  /** Optional maximum live bid-ask spread (%) allowed on quick instant buys (`entry: "now"`; 0 = off). */
  maxSpreadPct: number | null;
  /** Optional end-of-day auto-flatten time in New York HH:MM (e.g. "15:55" or "19:50"); null = off. */
  eodExit: string | null;
}

/**
 * Whose order it is, with the settings that go with that. A click is priced from `order` in
 * config.json and counted against `limits.maxOrdersPerDay`; a buy of the automation is priced
 * from `auto` and counted against `auto.maxOrdersPerDay`. Everything else (every other rail, the
 * bracket, the log, the book) is the same for both.
 */
interface Profile {
  source: OrderSource;
  /** Optional stage tag ("pull" | "t2") so each automation channel counts its own daily order cap. */
  stage?: string;
  order: OrderConfig;
  maxOrdersPerDay: number;
  /** The automation's own lock: no order on an account that is not a paper one, whatever `paperOnly` says. */
  paperOnly: boolean;
  /**
   * A timed entry of this profile stops waiting no later than this instant, however long
   * `entryValidSec` is: the end of the automation's window. Null for a click.
   */
  notAfterMs: number | null;
}

/** One Option A PULL buy of the automation: a resting GTD limit buy slightly above the alert's 20 EMA. */
export interface AutoPullBuy {
  ticker: string;
  /** The PULL alert's price (close when pullback approached the 20 EMA). */
  alertPrice: number;
  /** The alert's 20 EMA level: buy limit sits `auto.entryLimitOffsetPct` above this. */
  limitPrice: number;
  /** The alert's time and id as the server gave them: the id is what one-order-per-alert goes by. */
  alertAt: string;
  alertId: string;
  /** How many seconds the resting buy limit waits at most (`auto.entryValidSec`). */
  validSec: number;
  /** Dollars for this buy (`window.amountUsd`). */
  amountUsd: number;
  /** End of the active NY window: the buy never waits past it. */
  notAfterMs: number;
}

/** One 15m 2T buy of the automation: a STATIC resting GTD limit buy slightly above candle #3's Projected EMA 7. */
export interface AutoT2Buy {
  ticker: string;
  /** The 2T alert's price (or candle #2 close price). */
  alertPrice: number;
  /** Candle #3's Projected fast EMA (e.g. 15m Proj EMA 7): buy limit sits `auto.t2.entryLimitOffsetPct` above this. */
  limitPrice: number;
  /** The alert's time and id as the server gave them: the id is what one-order-per-alert goes by. */
  alertAt: string;
  alertId: string;
  /** How many seconds the resting buy limit waits at most (`auto.t2.entryValidSec`, default 3600 = 60m). */
  validSec: number;
  /** Dollars for this buy (`window.amountUsd`). */
  amountUsd: number;
  /** End of the active NY window: the buy never waits past it. */
  notAfterMs: number;
}

export type AutoT2Reading = T2Reading;

/** A timed entry that could wait less than this is not sent: it would be gone before it could fill. */
export const MIN_ENTRY_WAIT_MS = 5000;
/** After a connection, how long TWS is given to report its open orders and today's fills before a missed expiry is assumed. */
const SYNC_SETTLE_MS = 5000;

/**
 * A quote read listens at least this long (at most half its whole wait) before taking the latest
 * bid and ask: TWS can answer first with an older cached quote before fresh ticks arrive.
 */
const QUOTE_SETTLE_MS = 1500;

/** A day of one-minute candles is a few hundred rows: TWS answers in a second or two, more when it is busy. */
const CANDLES_TIMEOUT_MS = 30_000;
/** What a candle file holds, in TWS's words: the day of the alert and the trading day before it. */
export const CANDLES_SPAN = "2 D";
/** A few minutes of 1-second candles for the live PULL RVD red-crash-bar filter. */
const SECOND_CANDLES_TIMEOUT_MS = 10_000;
/** How long a quick EMA limit click waits for TWS historical candles before giving up. */
const EMA_CANDLES_TIMEOUT_MS = 10_000;
/** How often an auto-following resting EMA buy checks TWS's live EMA (ms). */
const EMA_FOLLOW_INTERVAL_MS = 30_000;
/** Minimum upward move (%) required before auto-follow modifies the resting bracket in TWS (avoids 1-cent chatter on $10+ stocks). */
const EMA_FOLLOW_MIN_STEP_PCT = 0.3;
/** What the fine candle saver asks for in one request: an hour of 5-second candles (the most TWS gives of them at once). */
export const FINE_CANDLES_SPAN = "3600 S";

const EMA_TF_BAR_SIZE: Record<EmaTimeframe, BarSizeSetting> = {
  "1m": BarSizeSetting.MINUTES_ONE,
  "2m": BarSizeSetting.MINUTES_TWO,
  "3m": BarSizeSetting.MINUTES_THREE,
  "5m": BarSizeSetting.MINUTES_FIVE,
  "10m": BarSizeSetting.MINUTES_TEN,
  "15m": BarSizeSetting.MINUTES_FIFTEEN,
  "30m": BarSizeSetting.MINUTES_THIRTY,
  "1h": BarSizeSetting.HOURS_ONE,
  "2h": BarSizeSetting.HOURS_TWO,
  "4h": BarSizeSetting.HOURS_FOUR,
  "1d": BarSizeSetting.DAYS_ONE,
};

const EMA_TF_SECONDS: Record<EmaTimeframe, number> = {
  "1m": 60,
  "2m": 120,
  "3m": 180,
  "5m": 300,
  "10m": 600,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  // Daily bars are anchored at 04:00 ET (parseHistoricalBarTime) and finish at the 16:00 ET RTH
  // close (12h later): developing during 04:00–15:59 ET, closed from 16:00 ET onward.
  "1d": 43200,
};

/**
 * Default minimum GTD wait window (seconds) for quick EMA limits by timeframe so higher-TF
 * orders don't expire before a candle even finishes (~4 candles on intraday, 1 day on daily).
 */
const EMA_TF_DEFAULT_VALID_SEC: Record<EmaTimeframe, number> = {
  "1m": 600,
  "2m": 900,
  "3m": 1200,
  "5m": 1800,
  "10m": 2700,
  "15m": 3600,
  "30m": 7200,
  "1h": 14400,
  "2h": 21600,
  "4h": 28800,
  "1d": 86400,
};

function emaHistoryDuration(tf: EmaTimeframe, len: number): string {
  switch (tf) {
    case "1m":
      return "2 D";
    case "2m":
      return len > 100 ? "4 D" : "2 D";
    case "3m":
      return len > 100 ? "5 D" : "3 D";
    case "5m":
      return len > 100 ? "10 D" : "5 D";
    case "10m":
      return len > 80 ? "15 D" : "7 D";
    case "15m":
      return len > 80 ? "20 D" : "10 D";
    case "30m":
      // IBKR step-size cap for "30 mins" is 1 M (~672 ETH / ~273 RTH bars — covers up to EMA 200).
      return len > 30 ? "1 M" : "15 D";
    case "1h":
      return len > 80 ? "3 M" : len > 25 ? "2 M" : "1 M";
    case "2h":
      return len > 80 ? "6 M" : len > 25 ? "3 M" : "1 M";
    case "4h":
      return len > 80 ? "1 Y" : len > 25 ? "6 M" : "2 M";
    case "1d":
      return len > 80 ? "2 Y" : "1 Y";
  }
}

export interface AutoBlocker {
  code: "disabled" | "halted" | "tws_down" | "tws_offline" | "not_paper";
  text: string;
}

/** The account's settled cash as TWS reported it, for `auto.checkCash`. */
export interface SettledCash {
  /** In US dollars; null when TWS did not say (no answer in time, no line in US dollars, a value that is not a number). */
  usd: number | null;
  /** Why it is null; null when it is not. */
  error: string | null;
}

/** A stock's live quote as read once for the automation: null for what TWS did not send in time. */
export interface AutoQuote {
  /** The latest bid, ask and last trade TWS sent within the read. */
  bid: number | null;
  ask: number | null;
  last: number | null;
  first_bid: number | null;
  first_ask: number | null;
  /** How long the read took: until both sides had come and the settle time had passed, or the whole wait. */
  waited_ms: number;
  /** TWS's words when it ended the stream, else null. */
  error: string | null;
}

/**
 * The settings an Option A PULL buy of the automation is planned with: `auto` over click defaults,
 * full-position bracket (+takeProfitPct / -stopPct), outsideRth on, resting GTD limit at 20 EMA.
 */
export function autoPullOrderConfig(order: OrderConfig, auto: AutoConfig, validSec: number, amountUsd: number): OrderConfig {
  return {
    ...order,
    amountUsd,
    entryLimitOffsetPct: auto.entryLimitOffsetPct,
    entryLimitValidSec: validSec,
    entryLimitMaxBelowPct: auto.entryLimitMaxBelowPct,
    takeProfitPct: auto.takeProfitPct,
    stopPct: auto.stopPct,
    stopLimitOffsetPct: auto.stopLimitOffsetPct,
    useAlertStop: false,
    takeProfitPortion: 1,
    outsideRth: true,
  };
}

/**
 * The settings a 15m 2T buy of the automation is planned with: `auto.t2` over click defaults,
 * full-position bracket (+25% / -8% default), outsideRth on, STATIC resting GTD limit at 15m Proj EMA 7.
 */
export function autoT2OrderConfig(order: OrderConfig, t2: AutoT2Config, validSec: number, amountUsd: number): OrderConfig {
  return {
    ...order,
    amountUsd,
    entryLimitOffsetPct: t2.entryLimitOffsetPct,
    entryLimitValidSec: validSec,
    entryLimitMaxBelowPct: t2.entryLimitMaxBelowPct,
    takeProfitPct: t2.takeProfitPct,
    stopPct: t2.stopPct,
    stopLimitOffsetPct: t2.stopLimitOffsetPct,
    useAlertStop: false,
    takeProfitPortion: 1,
    outsideRth: true,
  };
}

export interface BridgeOptions {
  config: Config;
  link: TwsLink;
  journal: Journal;
  version: string;
  /** Saves the halt switch to config.json. */
  saveHalted: (halted: boolean) => void;
  clock?: Clock;
  /** One line for the console. */
  say?: (message: string) => void;
  /** How long `/order` waits for TWS's first word on the order before answering. */
  ackWaitMs?: number;
  contractTimeoutMs?: number;
  /** How long a `priceFrom: "ask"` order and a `/chase` wait for the ask, and a `/sell` for the bid. */
  askTimeoutMs?: number;
  /** How long a `/sell` waits for TWS to report the account's position. */
  positionTimeoutMs?: number;
  /** How long a buy of the automation waits for TWS to report the settled cash (`auto.checkCash`). */
  cashTimeoutMs?: number;
  /** How long live 1-second RVD history waits for TWS (default 10 s; tests shorten it). */
  secondCandlesTimeoutMs?: number;
  /** How long a quick EMA limit click waits for TWS candles (default 5 s). */
  emaCandlesTimeoutMs?: number;
  /** How often an auto-following EMA buy checks TWS's live EMA (default 30 s; 0 = off). */
  emaFollowIntervalMs?: number;
  /** How long a `/sell` waits for TWS to confirm a cancel it had to send first. */
  cancelWaitMs?: number;
  /** Once the buy's cancel is confirmed, how long a `/sell` gives TWS to say whether the exits went with it. */
  exitsSettleMs?: number;
  /**
   * How long a sell order of an order that holds nothing any more may stay working before the
   * bridge cancels it: the time TWS is given to cancel it itself, as it does within a bracket.
   */
  exitGraceMs?: number;
  /** How long after TWS's first answer to a quote read a newer price may still take its place (the first is often an old one). */
  quoteSettleMs?: number;
  /** How long after IB holds a bracket's exits the bridge re-sends them, how often it tries again, and how many times. */
  repairDelayMs?: number;
  repairRetryMs?: number;
  repairTries?: number;
  /** …and how long TWS has to report the new stop as working. */
  repairConfirmMs?: number;
  /** After TWS lists its display groups, how long to wait for what they show before saying it. */
  groupReportMs?: number;
  /** How long to wait for the ticker of a contract id a display group shows. */
  groupLookupTimeoutMs?: number;
  /** Armed bounce quote stream retry & silent-stream warning timers (ms; tests shorten these). */
  bounceStreamRetryMs?: number;
  bounceStreamSilentMs?: number;
  /** Milliseconds per `confirm_sec` second on armed bounces (default 1000; tests shorten this). */
  bounceConfirmUnitMs?: number;
  /** Optional local store (`armed.json`) for persisting active armed bounces across restarts. */
  armedStore?: ArmedStore;
}

/**
 * The settled cash in US dollars from TWS's summary lines: the smallest of the login's accounts
 * (an order may go to any of them). Null, with the reason, when an account has no such line in US
 * dollars or its value is not a number.
 */
export function settledCashOf(rows: AccountValue[], accounts: string[]): SettledCash {
  if (accounts.length === 0) return { usd: null, error: "TWS named no account" };
  let usd = Number.POSITIVE_INFINITY;
  for (const account of accounts) {
    const line = rows.find((row) => row.account === account && row.tag === "SettledCash" && row.currency === "USD");
    if (line === undefined) return { usd: null, error: `TWS gave no settled cash in US dollars for ${maskAccount(account)}` };
    const value = Number(line.value);
    if (line.value.trim() === "" || !Number.isFinite(value)) return { usd: null, error: `the settled cash of ${maskAccount(account)} could not be read` };
    usd = Math.min(usd, value);
  }
  return { usd: Math.round(usd * 100) / 100, error: null };
}

export function maskAccount(account: string): string {
  return account.length <= 4 ? "…" : `${account.slice(0, 2)}…${account.slice(-2)}`;
}

/** Paper accounts are the ones whose id starts with "D"; no account known yet is not paper. */
export function isPaper(accounts: string[]): boolean {
  return accounts.length > 0 && accounts.every((account) => account.startsWith("D"));
}

function fields(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("the body must be a JSON object");
  }
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw badRequest(`unknown field ${JSON.stringify(key.slice(0, 40))}: only ${allowed.join(", ")} are accepted`);
    }
  }
  return body as Record<string, unknown>;
}

function given(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** The `{ order_id }` body of `/cancel` and `/chase`. */
function parseOrderId(body: unknown): number {
  const orderId = fields(body, ["order_id"])["order_id"];
  if (typeof orderId !== "number" || !Number.isInteger(orderId) || orderId < 1) {
    throw badRequest("order_id must be the order_id of one of the orders in /orders");
  }
  return orderId;
}

function parseOrderIdValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw badRequest("order_id must be the order_id of one of the orders in /orders");
  }
  return value;
}

/** The `{ order_id, pct?, limit_price? }` body of `/sell`: omitted or 100 = sell everything held; 1..<100 = partial sell. */
function parseSellRequest(body: unknown): { orderId: number; pct: number | null; limitPrice: number | null } {
  const f = fields(body, ["order_id", "pct", "limit_price"]);
  const orderId = parseOrderIdValue(f["order_id"]);
  let pct: number | null = null;
  if (given(f["pct"])) {
    const parsed = parsePctBound(f["pct"], "pct", 1, 100);
    pct = parsed >= 100 - 1e-9 ? null : parsed;
  }
  let limitPrice: number | null = null;
  if (given(f["limit_price"])) {
    const raw = parsePrice(f["limit_price"], "limit_price");
    const rounded = roundDown(raw);
    if (!(rounded > 0)) throw badRequest("limit_price rounds to zero");
    limitPrice = rounded;
  }
  return { orderId, pct, limitPrice };
}

type StopMoveRequest =
  | { orderId: number; mode: "breakeven" }
  | { orderId: number; mode: "price"; price: number }
  | { orderId: number; mode: "pct"; pct: number }
  | { orderId: number; mode: "ema"; emaLen: number; emaTf: EmaTimeframe; emaOffsetPct: number };

const STOP_FIELDS = ["order_id", "breakeven", "price", "pct", "ema_len", "ema_tf", "ema_offset_pct"] as const;
const DEFAULT_STOP_EMA_OFFSET_PCT = 0.5;

function parseStopRequest(body: unknown): StopMoveRequest {
  const f = fields(body, STOP_FIELDS);
  const orderId = parseOrderIdValue(f["order_id"]);
  let breakeven = false;
  if (given(f["breakeven"])) {
    if (typeof f["breakeven"] !== "boolean") throw badRequest("breakeven must be true or false");
    breakeven = f["breakeven"];
  }
  const hasPrice = given(f["price"]);
  const hasPct = given(f["pct"]);
  const hasEma = given(f["ema_len"]);
  const modes = (breakeven ? 1 : 0) + (hasPrice ? 1 : 0) + (hasPct ? 1 : 0) + (hasEma ? 1 : 0);
  if (modes !== 1) {
    throw badRequest("provide exactly one of breakeven: true, price, pct, or ema_len");
  }
  if (!hasEma && (given(f["ema_tf"]) || given(f["ema_offset_pct"]))) {
    throw badRequest("ema_tf and ema_offset_pct are only accepted with ema_len");
  }
  if (breakeven) return { orderId, mode: "breakeven" };
  if (hasPrice) return { orderId, mode: "price", price: parsePrice(f["price"], "price") };
  if (hasPct) return { orderId, mode: "pct", pct: parsePctBound(f["pct"], "pct", -50, 500) };
  const lenVal = f["ema_len"];
  if (typeof lenVal !== "number" || !Number.isInteger(lenVal) || lenVal < 2 || lenVal > 200) {
    throw badRequest("ema_len must be a whole number from 2 to 200");
  }
  let emaTf: EmaTimeframe = "1m";
  if (given(f["ema_tf"])) {
    const tfVal = f["ema_tf"];
    if (typeof tfVal !== "string" || !(EMA_TIMEFRAMES as readonly string[]).includes(tfVal)) {
      throw badRequest(`ema_tf must be one of ${EMA_TIMEFRAMES.join(", ")}`);
    }
    emaTf = tfVal as EmaTimeframe;
  }
  const emaOffsetPct = given(f["ema_offset_pct"])
    ? parsePctBound(f["ema_offset_pct"], "ema_offset_pct", 0, 10)
    : DEFAULT_STOP_EMA_OFFSET_PCT;
  return { orderId, mode: "ema", emaLen: lenVal, emaTf, emaOffsetPct };
}

type TargetMoveRequest =
  | { orderId: number; mode: "cancel" }
  | { orderId: number; mode: "price"; price: number }
  | { orderId: number; mode: "pct"; pct: number };

const TARGET_FIELDS = ["order_id", "cancel", "price", "pct"] as const;

function parseTargetRequest(body: unknown): TargetMoveRequest {
  const f = fields(body, TARGET_FIELDS);
  const orderId = parseOrderIdValue(f["order_id"]);
  let cancel = false;
  if (given(f["cancel"])) {
    if (typeof f["cancel"] !== "boolean") throw badRequest("cancel must be true or false");
    cancel = f["cancel"];
  }
  const hasPrice = given(f["price"]);
  const hasPct = given(f["pct"]);
  const modes = (cancel ? 1 : 0) + (hasPrice ? 1 : 0) + (hasPct ? 1 : 0);
  if (modes !== 1) {
    throw badRequest("provide exactly one of cancel: true, price, or pct");
  }
  if (cancel) return { orderId, mode: "cancel" };
  if (hasPrice) return { orderId, mode: "price", price: parsePrice(f["price"], "price") };
  return { orderId, mode: "pct", pct: parsePctBound(f["pct"], "pct", -50, 1000) };
}

/** The name of the price a plan's exits were measured from, for the words. */
function exitsWord(plan: OrderPlan): string {
  return plan.exitsFrom === "alert" ? "alert's price" : plan.exitsFrom;
}

function differs(a: number, b: number | null): boolean {
  return b === null || Math.abs(a - b) > PRICE_EPS;
}

function positive(value: number | null): number | null {
  return value !== null && value > 0 ? value : null;
}

export function parseTicker(value: unknown): string {
  if (typeof value !== "string") throw badRequest("ticker must be a string");
  const ticker = value.toUpperCase();
  if (!TICKER_FORMAT.test(ticker)) throw badRequest("ticker is not a US stock symbol (a letter, then up to 6 letters, digits or dots)");
  return ticker;
}

function parsePrice(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value >= MAX_PRICE) {
    throw badRequest(`${name} must be a number above 0 and under ${MAX_PRICE}`);
  }
  return value;
}

function parseAlertAt(value: unknown): { ms: number; text: string } {
  let ms = Number.NaN;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Seconds or milliseconds since the epoch.
    ms = value < 1e11 ? value * 1000 : value;
  } else if (typeof value === "string" && value.length <= 40) {
    ms = Date.parse(value);
  }
  if (!Number.isFinite(ms)) throw badRequest("alert_at must be an ISO time or epoch milliseconds");
  return { ms, text: new Date(ms).toISOString() };
}

const ORDER_FIELDS = [
  "ticker",
  "alert_price",
  "alert_stop",
  "limit_price",
  "qty",
  "stage",
  "alert_at",
  "alert_id",
  "entry",
  "quick",
  "ema_len",
  "ema_tf",
  "ema_offset_pct",
  "take_profit_pct",
  "stop_pct",
  "follow_ema",
  "project_ema",
  "valid_sec",
  "amount_usd",
  "limit_offset_pct",
  "max_spread_pct",
  "eod_exit",
] as const;

const ARM_FIELDS = [...ORDER_FIELDS, "bounce_pct", "max_dip_pct", "reclaim_target", "max_pullback_pct", "confirm_sec"] as const;

interface ArmAsk {
  order: OrderAsk;
  bouncePct: number;
  maxDipPct: number;
  reclaimTarget: boolean;
  maxPullbackPct: number;
  confirmSec: number;
}

function parseArmRequest(body: unknown): ArmAsk {
  const f = fields(body, ARM_FIELDS);
  const bouncePct = given(f["bounce_pct"]) ? parsePctBound(f["bounce_pct"], "bounce_pct", 0.5, 10) : BOUNCE_DEFAULT_PCT;
  const maxDipPct = given(f["max_dip_pct"]) ? parsePctBound(f["max_dip_pct"], "max_dip_pct", 1, 15) : BOUNCE_DEFAULT_MAX_DIP_PCT;
  const maxPullbackPct = given(f["max_pullback_pct"])
    ? parsePctBound(f["max_pullback_pct"], "max_pullback_pct", 0, 60)
    : BOUNCE_DEFAULT_MAX_PULLBACK_PCT;
  let confirmSec = BOUNCE_DEFAULT_CONFIRM_SEC;
  if (given(f["confirm_sec"])) {
    const raw = f["confirm_sec"];
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 300) {
      throw badRequest("confirm_sec must be a whole number of seconds from 0 to 300");
    }
    confirmSec = raw;
  }
  let reclaimTarget = BOUNCE_DEFAULT_RECLAIM;
  if (given(f["reclaim_target"])) {
    if (typeof f["reclaim_target"] !== "boolean") throw badRequest("reclaim_target must be true or false");
    reclaimTarget = f["reclaim_target"];
  }
  const orderBody: Record<string, unknown> = {};
  for (const key of ORDER_FIELDS) {
    if (key in f) orderBody[key] = f[key];
  }
  const order = parseOrderRequest(orderBody);
  if (order.entry !== "limit") {
    throw badRequest('armed bounce entry requires entry: "limit" (with ema_len or limit_price)');
  }
  return { order, bouncePct, maxDipPct, reclaimTarget, maxPullbackPct, confirmSec };
}

function parsePctBound(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw badRequest(`${name} must be a number from ${min} to ${max}`);
  }
  return value;
}

/** Validates an optional New York HH:MM EOD auto-flatten time within 09:30–19:58 ET (null/"" = off). */
function parseEodExitValue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw badRequest('eod_exit must be "HH:MM" (e.g. "15:55" or "19:50") or null');
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const mins = minutesOfDay(trimmed);
  if (mins === null || mins < 9 * 60 + 30 || mins > 19 * 60 + 58) {
    throw badRequest('eod_exit must be a New York HH:MM time between 09:30 and 19:58 (e.g. "15:55" or "19:50") or null');
  }
  return trimmed;
}

/** Resolves an NY HH:MM EOD exit string to today's UTC ms deadline, refusing if already passed today. */
function resolveEodExitAtMs(eodExit: string, nowMs: number): number {
  const mins = minutesOfDay(eodExit);
  if (mins === null) throw badRequest(`invalid eod_exit "${eodExit}"`);
  const dueMs = nyInstant(nyDate(nowMs), mins);
  if (nowMs >= dueMs) {
    throw new BridgeError(
      422,
      "eod_passed",
      `EOD exit ${eodExit} ET has already passed today (now ${nyTime(nowMs).slice(0, 5)} ET): switch EOD to 19:50 ET or Off`,
    );
  }
  return dueMs;
}

function parseOrderRequest(body: unknown): OrderAsk {
  const f = fields(body, ORDER_FIELDS);
  const ticker = parseTicker(f["ticker"]);
  // `quick: true` = a quick order: no alert stands behind it and it is priced from the live ask
  // (or from a live TWS EMA when `entry: "limit"` and `ema_len` are given). It has to say so: a
  // body that merely lacks `alert_price` is a bad request, as it always was.
  let quick = false;
  if (given(f["quick"])) {
    if (typeof f["quick"] !== "boolean") throw badRequest("quick must be true or false");
    quick = f["quick"];
  }
  if (quick) {
    for (const key of ["alert_price", "alert_stop", "alert_at", "alert_id"] as const) {
      if (given(f[key])) throw badRequest(`a quick order has no ${key}: it is priced from TWS and belongs to no alert`);
    }
  }
  const alertPrice = quick ? null : parsePrice(f["alert_price"], "alert_price");
  const alertStop = given(f["alert_stop"]) ? parsePrice(f["alert_stop"], "alert_stop") : null;
  const limitPrice = given(f["limit_price"]) ? parsePrice(f["limit_price"], "limit_price") : null;

  let qty: number | null = null;
  if (given(f["qty"])) {
    const value = f["qty"];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw badRequest("qty must be a whole number of shares, 1 or more");
    }
    qty = value;
  }

  let stage: string | null = null;
  if (given(f["stage"])) {
    const value = f["stage"];
    if (typeof value !== "string" || value.length > 40) throw badRequest("stage must be a short string");
    stage = value;
  }

  let alertId: string | null = null;
  if (given(f["alert_id"])) {
    const value = f["alert_id"];
    if (typeof value === "number" && Number.isFinite(value)) alertId = String(value);
    else if (typeof value === "string" && value.length <= 80) alertId = value;
    else throw badRequest("alert_id must be a short string or a number");
  }

  let entry: Entry = "now";
  if (given(f["entry"])) {
    const value = f["entry"];
    if (value !== "now" && value !== "stop" && value !== "limit") throw badRequest('entry must be "now", "stop", or "limit"');
    entry = value;
  }

  let emaLen: number | null = null;
  if (given(f["ema_len"])) {
    const value = f["ema_len"];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 2 || value > 200) {
      throw badRequest("ema_len must be a whole number from 2 to 200");
    }
    emaLen = value;
  }
  let emaTf: EmaTimeframe = "1m";
  if (given(f["ema_tf"])) {
    const value = f["ema_tf"];
    if (typeof value !== "string" || !(EMA_TIMEFRAMES as readonly string[]).includes(value)) {
      throw badRequest(`ema_tf must be one of ${EMA_TIMEFRAMES.join(", ")}`);
    }
    if (emaLen === null) throw badRequest("ema_tf is only accepted with ema_len");
    emaTf = value as EmaTimeframe;
  }
  let emaOffsetPct: number | null = null;
  if (given(f["ema_offset_pct"])) {
    if (emaLen === null) throw badRequest("ema_offset_pct is only accepted with ema_len");
    emaOffsetPct = parsePctBound(f["ema_offset_pct"], "ema_offset_pct", 0, 10);
  }
  let takeProfitPct: number | null = null;
  if (given(f["take_profit_pct"])) {
    if (!quick) throw badRequest("take_profit_pct override is only accepted on quick orders");
    takeProfitPct = parsePctBound(f["take_profit_pct"], "take_profit_pct", 0, 100);
  }
  let stopPct: number | null = null;
  if (given(f["stop_pct"])) {
    if (!quick) throw badRequest("stop_pct override is only accepted on quick orders");
    stopPct = parsePctBound(f["stop_pct"], "stop_pct", 0, 50);
  }
  let followEma = false;
  if (given(f["follow_ema"])) {
    if (typeof f["follow_ema"] !== "boolean") throw badRequest("follow_ema must be true or false");
    if (f["follow_ema"] && emaLen === null) throw badRequest("follow_ema is only accepted with ema_len");
    followEma = f["follow_ema"];
  }
  let projectEma = false;
  if (given(f["project_ema"])) {
    if (typeof f["project_ema"] !== "boolean") throw badRequest("project_ema must be true or false");
    if (f["project_ema"] && emaLen === null) throw badRequest("project_ema is only accepted with ema_len");
    projectEma = f["project_ema"];
  }
  let validSec: number | null = null;
  if (given(f["valid_sec"])) {
    const value = f["valid_sec"];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 60 || value > 604800) {
      throw badRequest("valid_sec must be a whole number of seconds from 60 to 604800");
    }
    if (!quick || entry !== "limit") throw badRequest('valid_sec is only accepted on a quick limit order (quick: true, entry: "limit")');
    validSec = value;
  }
  let amountUsd: number | null = null;
  if (given(f["amount_usd"])) {
    if (!quick) throw badRequest("amount_usd override is only accepted on quick orders");
    if (qty !== null) throw badRequest("cannot set both qty and amount_usd");
    const value = f["amount_usd"];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 100_000) {
      throw badRequest("amount_usd must be a number from 1 to 100000");
    }
    amountUsd = value;
  }
  let limitOffsetPct: number | null = null;
  if (given(f["limit_offset_pct"])) {
    if (!quick || entry !== "now") throw badRequest('limit_offset_pct is only accepted on quick instant buys (quick: true, entry: "now")');
    limitOffsetPct = parsePctBound(f["limit_offset_pct"], "limit_offset_pct", 0, 5);
  }
  let maxSpreadPct: number | null = null;
  if (given(f["max_spread_pct"])) {
    if (!quick || entry !== "now") throw badRequest('max_spread_pct is only accepted on quick instant buys (quick: true, entry: "now")');
    maxSpreadPct = parsePctBound(f["max_spread_pct"], "max_spread_pct", 0, 20);
  }
  const eodExit = given(f["eod_exit"]) ? parseEodExitValue(f["eod_exit"]) : null;

  if (emaLen !== null && (!quick || entry !== "limit")) {
    throw badRequest('ema_len is only accepted on a quick limit order (quick: true, entry: "limit")');
  }
  if (emaLen !== null && limitPrice !== null) {
    throw badRequest("cannot set both ema_len and limit_price");
  }
  if (quick && entry === "limit" && emaLen === null && limitPrice === null) {
    throw badRequest('a quick limit order requires ema_len or limit_price');
  }
  if (entry === "limit" && limitPrice === null && emaLen === null) {
    throw badRequest('entry "limit" requires limit_price or ema_len');
  }
  if (entry !== "limit" && limitPrice !== null) {
    throw badRequest('limit_price is only accepted with entry "limit"');
  }

  const at = given(f["alert_at"]) ? parseAlertAt(f["alert_at"]) : null;
  return {
    ticker,
    alertPrice,
    alertStop,
    limitPrice,
    qty,
    stage,
    alertAtMs: at?.ms ?? null,
    alertAt: at?.text ?? null,
    alertId,
    entry,
    quick,
    emaLen,
    emaTf,
    emaOffsetPct,
    takeProfitPct,
    stopPct,
    followEma,
    projectEma,
    validSec,
    amountUsd,
    limitOffsetPct,
    maxSpreadPct,
    eodExit,
  };
}

/**
 * Picks the stock a ticker means among TWS's answers: a single listing is taken as it is; among
 * several, the one whose primary exchange is a US one; anything else is an error.
 */
export function pickContract(ticker: string, symbol: string, details: ContractDetails[]): ResolvedContract {
  const byConid = new Map<number, ResolvedContract>();
  for (const { contract } of details) {
    const conid = contract.conId;
    if (conid === undefined || !Number.isInteger(conid) || conid <= 0) continue;
    if (contract.secType !== undefined && contract.secType !== SecType.STK) continue;
    if (contract.currency !== undefined && contract.currency !== "USD") continue;
    if (contract.symbol !== undefined && contract.symbol !== symbol) continue;
    if (!byConid.has(conid)) byConid.set(conid, { conid, symbol, primaryExch: contract.primaryExch || null });
  }
  const listings = [...byConid.values()];
  const only = listings[0];
  if (only === undefined) throw new BridgeError(404, "unknown_ticker", `TWS knows no US stock ${ticker}`);
  if (listings.length === 1) return only;

  const us = listings.filter(
    (listing) => listing.primaryExch !== null && US_PRIMARY_EXCHANGES.has(listing.primaryExch.toUpperCase()),
  );
  const chosen = us[0];
  if (us.length === 1 && chosen !== undefined) return chosen;
  const seen = listings.map((listing) => `${listing.conid} on ${listing.primaryExch ?? "?"}`).join(", ");
  throw new BridgeError(
    409,
    "ambiguous_ticker",
    `${ticker} is ambiguous in TWS: ${listings.length} listings (${seen}), ` +
      `${us.length === 0 ? "none" : us.length} of them on a US primary exchange`,
  );
}

/**
 * The name to show for a contract id, from TWS's answer to a lookup by that id: a stock's symbol
 * the way the tape writes it ("BRK.B"), anything else by its local symbol. Null when the answer
 * names nothing.
 */
export function tickerOfConid(conid: number, details: ContractDetails[]): string | null {
  for (const { contract } of details) {
    if (contract.conId !== undefined && contract.conId !== conid) continue;
    const isStock = contract.secType === undefined || contract.secType === SecType.STK;
    const name = (isStock ? contract.symbol : contract.localSymbol || contract.symbol)?.trim();
    if (name) return (isStock ? name.replaceAll(" ", ".") : name).slice(0, 32);
  }
  return null;
}

/**
 * Everything the HTTP API does, with every rail. The HTTP layer in `server.ts` only checks who is
 * calling; whether an order may go out is decided here and nowhere else.
 */
export class Bridge {
  private readonly config: Config;
  private readonly link: TwsLink;
  private readonly journal: Journal;
  private readonly version: string;
  private readonly saveHalted: (halted: boolean) => void;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly ackWaitMs: number;
  private readonly contractTimeoutMs: number;
  private readonly askTimeoutMs: number;
  private readonly positionTimeoutMs: number;
  private readonly cashTimeoutMs: number;
  private readonly secondCandlesTimeoutMs: number;
  private readonly emaCandlesTimeoutMs: number;
  private readonly emaFollowIntervalMs: number;
  /** The read of the settled cash in flight: a second buy meanwhile waits for the same answer. */
  private cashRead: Promise<SettledCash> | null = null;
  private readonly cancelWaitMs: number;
  private readonly exitsSettleMs: number;
  private readonly exitGraceMs: number;
  private readonly quoteSettleMs: number;
  private readonly repairDelayMs: number;
  private readonly repairRetryMs: number;
  private readonly repairTries: number;
  private readonly repairConfirmMs: number;
  private readonly groupReportMs: number;
  private readonly groupLookupTimeoutMs: number;

  private readonly book = new OrderBook();
  private readonly contracts = new Map<string, { contract: ResolvedContract; at: number }>();
  private readonly ackWaiters = new Map<number, () => void>();
  /**
   * Orders already cancelled by the bridge after TWS refused them: once each. A bracket is in
   * here by its buy's id, a refused `/sell` order by its own.
   */
  private readonly cleanedUp = new Set<number>();
  /** Buy orders whose stop the bridge itself cancelled so that a sell could go alone (`stopMayBeLive`). */
  private readonly stopOutForSell = new Set<number>();
  /** Buy orders whose sells have filled for more than they bought, by how much when last said (`noteOversold`). */
  private readonly oversoldSaid = new Map<number, number>();
  private queue: Promise<unknown> = Promise.resolve();
  /** `/chase` and `/sell` run one at a time, in their own line: a sell never waits behind a buy being prepared. */
  private managing: Promise<unknown> = Promise.resolve();

  /** Per TWS order id: when the bridge last sent it or a change to it. */
  private readonly lastSentMs = new Map<number, number>();
  /** Per TWS order id: the change the bridge sent that TWS has neither reported back nor refused. */
  private readonly sentChanges = new Map<number, SentChange>();
  /** Per TWS order id: its whole quantity as last sent or as TWS last reported it. A change never sends more. */
  private readonly orderQty = new Map<number, number>();
  /** Per TWS order id: the quantity TWS last reported for it, as the log has it (a `tws_qty` line at the first report and at every change). */
  private readonly reportedQty = new Map<number, number>();
  /**
   * Buy orders whose bracket exits IB holds ("Order held while securities are located"), and what
   * the bridge is doing about it: "waiting" to re-send them, "repaired" (its own stop and
   * take-profit are in), or "left" (not its to repair, or it could not: the warning stands).
   */
  private readonly heldExits = new Map<number, HeldExits>();
  /** Every order the bridge itself asked TWS to cancel, by TWS order id. */
  private readonly askedCancel = new Set<number>();
  private readonly repairTimers = new Set<NodeJS.Timeout>();
  /** A `/chase` or `/sell` waiting for TWS's first word about the order it changed. */
  private readonly wordWaiters = new Map<number, () => void>();
  /** A `/sell` waiting for an order to reach a state (a cancel confirmed): asked again on every event. */
  private readonly stateWaiters = new Set<() => void>();
  /** Per bracket (its buy's id): it holds nothing and a sell order of its own still works. */
  private readonly flatWatches = new Map<number, FlatWatch>();
  /** Per waiting EMA resting buy (`follow_ema: true`): its periodic upward-trail timer. */
  private readonly emaFollowTimers = new Map<number, NodeJS.Timeout>();
  /** Order ids whose EMA follow tick is currently awaiting TWS candles. */
  private readonly emaFollowInFlight = new Set<number>();
  /** Armed bounce-confirmed entries held locally until touch + rebound. */
  private readonly bounce: BounceWatch;
  private closed = false;
  /** When the current connection to TWS came up; null while there is none. */
  private upSinceMs: number | null = null;

  /**
   * For the automation's exit watch (`src/watch.ts`): told after anything changed on an order (a
   * status, a fill, a price), and when the connection to TWS comes or goes. A listener that
   * throws is logged and goes no further.
   */
  onOrderChanged: ((record: OrderRecord) => void) | null = null;
  onLinkUp: (() => void) | null = null;
  onLinkDown: (() => void) | null = null;
  private readonly orderListeners = new Set<(record: OrderRecord) => void>();

  /** Contract id → ticker, for what the display groups show. A contract id never changes hands. */
  private readonly conidTickers = new Map<number, string>();
  /** Contract ids whose ticker TWS did not give on this connection: not asked again. */
  private readonly conidUnknown = new Set<number>();
  private readonly conidLookups = new Set<number>();
  /** The once-per-connection console report of the display groups: its deadline, and whether it was said. */
  private groupReport: { timer: NodeJS.Timeout | null; said: boolean } | null = null;
  /** The last `/focus` per display group, and a count that tells one focus from the next. */
  private readonly lastFocus = new Map<number, { conid: number; atMs: number; seq: number }>();
  private focusCount = 0;
  /** The last event logged per display group on this connection: an identical repeat is left out. */
  private readonly groupTrail = new Map<number, { raw: string; focusSeq: number }>();
  /** Contract ids the console named only by number, to be named once TWS says what they are. */
  private readonly unnamedOnConsole = new Set<number>();
  /** When the current `syncOrders()` began (orders placed after it are never reconciled against its snapshot). */
  private syncStartedMs: number | null = null;
  /** Open order ids from a completed sync waiting for TWS to report managed accounts before reading positions. */
  private pendingReconcileOpenIds: Set<number> | null = null;

  constructor(options: BridgeOptions) {
    this.config = options.config;
    this.link = options.link;
    this.journal = options.journal;
    this.version = options.version;
    this.saveHalted = options.saveHalted;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.ackWaitMs = options.ackWaitMs ?? 1000;
    this.contractTimeoutMs = options.contractTimeoutMs ?? 3000;
    this.askTimeoutMs = options.askTimeoutMs ?? 800;
    this.positionTimeoutMs = options.positionTimeoutMs ?? 1000;
    this.cashTimeoutMs = options.cashTimeoutMs ?? 2000;
    this.secondCandlesTimeoutMs = options.secondCandlesTimeoutMs ?? SECOND_CANDLES_TIMEOUT_MS;
    this.emaCandlesTimeoutMs = options.emaCandlesTimeoutMs ?? EMA_CANDLES_TIMEOUT_MS;
    this.emaFollowIntervalMs = options.emaFollowIntervalMs ?? EMA_FOLLOW_INTERVAL_MS;
    this.cancelWaitMs = options.cancelWaitMs ?? 1500;
    this.exitsSettleMs = options.exitsSettleMs ?? 250;
    this.exitGraceMs = options.exitGraceMs ?? 1000;
    this.quoteSettleMs = options.quoteSettleMs ?? QUOTE_FRESH_SETTLE_MS;
    this.repairDelayMs = options.repairDelayMs ?? REPAIR_DELAY_MS;
    this.repairRetryMs = options.repairRetryMs ?? REPAIR_RETRY_MS;
    this.repairTries = options.repairTries ?? REPAIR_TRIES;
    this.repairConfirmMs = options.repairConfirmMs ?? REPAIR_CONFIRM_MS;
    this.groupReportMs = options.groupReportMs ?? 3000;
    this.groupLookupTimeoutMs = options.groupLookupTimeoutMs ?? 2000;

    // Today's and recent days' orders from the log (oldest-first): multi-day swing positions,
    // the daily count, and the duplicate window survive a restart, and their order ids are not
    // handed out again even if TWS restarts its numbering.
    for (const date of recentNyDates(this.clock(), RESTORE_LOOKBACK_DAYS)) {
      this.book.restore(this.journal.readDay(date));
    }
    this.rebuildHeld();
    this.link.raiseOrderIdFloor(this.book.highestOrderId() + 1);
    this.bounce = new BounceWatch({
      host: {
        fireBounce: (record, contract, buyLimit) => this.fireBounceOrder(record, contract, buyLimit),
        readFollowTarget: (record) => this.readBounceFollowTarget(record),
      },
      link: this.link,
      journal: this.journal,
      clock: this.clock,
      say: this.say,
      followIntervalMs: this.emaFollowIntervalMs,
      ...(options.bounceStreamRetryMs === undefined ? {} : { streamRetryMs: options.bounceStreamRetryMs }),
      ...(options.bounceStreamSilentMs === undefined ? {} : { streamSilentMs: options.bounceStreamSilentMs }),
      ...(options.bounceConfirmUnitMs === undefined ? {} : { confirmUnitMs: options.bounceConfirmUnitMs }),
      ...(options.armedStore === undefined ? {} : { store: options.armedStore }),
    });
    this.bounce.restore({
      haltedOrDisabled: this.config.halted || !this.config.enabled,
      hasLiveOrderForTicker: (ticker) => this.book.all().some((o) => o.ticker === ticker && isLiveOrder(o)),
      isAlertUsed: (alertId, date) => this.book.alertOrderOn(date, alertId) !== undefined,
    });

    this.link.handlers = {
      onUp: ({ accounts, nextValidId }) => this.onUp(accounts, nextValidId),
      onAccounts: (accounts) => this.onAccounts(accounts),
      onDown: (reason) => this.onDown(reason),
      onServerLinkBack: () => this.onServerLinkBack(),
      onSyncEnd: (openOrderIds) => void this.onSyncEnd(openOrderIds),
      onOrderStatus: (event) => this.onOrderStatus(event),
      onExecution: (event) => this.onExecution(event),
      onOrderMessage: (event) => this.onOrderMessage(event),
      onOpenOrder: (event) => this.onOpenOrder(event),
      onDisplayGroups: () => this.onDisplayGroups(),
      onDisplayGroupShows: (group, contractInfo, detail) => this.onDisplayGroupShows(group, contractInfo, detail),
      onNote: (kind, noteFields) => this.onNote(kind, noteFields),
    };
  }

  /** Ends the bridge's own timers. The connection is the link's to stop. */
  close(): void {
    this.endGroupReport();
    this.closed = true;
    for (const timer of this.repairTimers) clearTimeout(timer);
    this.repairTimers.clear();
    this.endEmaFollows();
    this.bounce.close();
    this.endFlatWatches();
    this.stateChanged();
    for (const done of [...this.wordWaiters.values()]) done();
  }

  status(): StatusData {
    const accounts = this.link.getAccounts();
    const today = nyDate(this.clock());
    const connected = this.link.isReady();
    const dataIssue = connected ? this.link.getMarketDataIssue() : null;
    return {
      version: this.version,
      tws: {
        connected,
        port: this.config.tws.port,
        paper: isPaper(accounts),
        accounts: accounts.map(maskAccount),
        offline: connected && this.link.isServerLinkLost(),
        market_data_error: dataIssue?.message ?? null,
        market_data_code: dataIssue?.code ?? null,
      },
      enabled: this.config.enabled,
      halted: this.config.halted,
      paper_only: this.config.paperOnly,
      display_group: this.config.displayGroup,
      display_groups: this.groupReadings().map(({ id, shows }) => ({ id, shows })),
      order: { ...this.config.order },
      limits: { ...this.config.limits },
      today: { orders: this.book.countOn(today), filled: this.book.filledOn(today) },
      ema_limit: true,
      position_manage: true,
      ema_project: true,
      ema_valid_sec: true,
      bounce_entry: true,
      quick_controls: true,
      sell_limit_price: true,
      armed: this.bounce.listToday(),
    };
  }

  /** Step 1: the TWS windows linked to the display group jump to the ticker. Places nothing. */
  async focus(body: unknown): Promise<FocusData> {
    const ticker = parseTicker(fields(body, ["ticker"])["ticker"]);
    this.requireConnected();
    const contract = await this.resolveContract(ticker);
    const group = this.config.displayGroup;
    // Noted before it is sent: TWS's own report of the change can come back at once, and is
    // matched against this to tell "the focus did it" from "changed in TWS".
    const previous = this.lastFocus.get(group);
    this.focusCount += 1;
    this.lastFocus.set(group, { conid: contract.conid, atMs: this.clock(), seq: this.focusCount });
    let sent: FocusSent;
    try {
      sent = this.link.focus(group, contract.conid);
    } catch (err) {
      if (previous === undefined) this.lastFocus.delete(group);
      else this.lastFocus.set(group, previous);
      throw this.linkError(err, ticker);
    }
    // `sent` is the exact string that went to TWS, `request_id` the subscription it went under:
    // the group's `display_group_shows` lines carry the same id.
    this.journal.write("focus", {
      ticker,
      conid: contract.conid,
      group,
      sent: sent.contractInfo,
      request_id: sent.requestId,
    });
    return { ticker, conid: contract.conid, group };
  }

  /** The order `/order` would send right now, or the error it would give. Sends nothing. */
  async preview(body: unknown): Promise<PreviewData> {
    const { request, plan, checks, priceNote, goodUntilMs } = await this.prepare(parseOrderRequest(body));
    return {
      ticker: request.ticker,
      entry: plan.entry,
      qty: plan.qty,
      sizing: plan.sizing,
      limit: plan.limit,
      trigger: plan.trigger,
      good_until: goodUntilMs === null ? null : new Date(goodUntilMs).toISOString(),
      take_profit: plan.takeProfit,
      stop: plan.stop,
      stop_limit: plan.stopLimit,
      notional: plan.notional,
      price_from: plan.priceFrom,
      note: priceNote,
      checks,
    };
  }

  /** Step 2: places the bracket. One order at a time: a second click waits, then hits the duplicate rail. */
  async order(body: unknown): Promise<OrderData> {
    const asked = parseOrderRequest(body);
    const { record, priceNote } = await this.serial(async () => {
      const { request, plan, contract, priceNote: note } = await this.prepare(asked);
      return { record: this.send(request, plan, contract, note), priceNote: note };
    });
    await this.waitForAck(record);
    if (record.error !== null) {
      throw new BridgeError(502, "tws_refused", `TWS refused order ${record.order_id}: ${record.error}`);
    }
    return {
      order_id: record.order_id,
      ticker: record.ticker,
      entry: record.entry,
      qty: record.sent.qty,
      sizing: record.sizing,
      limit: record.sent.limit,
      trigger: record.sent.trigger,
      good_until: record.sent.good_until,
      take_profit: record.sent.take_profit,
      stop: record.sent.stop,
      stop_limit: record.sent.stop_limit,
      price_from: record.sent.price_from,
      note: priceNote,
      status: record.status,
    };
  }

  /**
   * Arms a bounce-confirmed entry locally (nothing resting in TWS while price falls): waits for
   * live price to touch <= target level, aborts if price flushes below `-max_dip_pct`, and places
   * a marketable buy bracket only on a `+bounce_pct` rebound off the post-touch dip low.
   */
  async arm(body: unknown): Promise<ArmedBounceRecord> {
    const { order: asked, bouncePct, maxDipPct, reclaimTarget, maxPullbackPct, confirmSec } = parseArmRequest(body);
    return this.serial(async () => {
      const { request, plan, contract, priceNote, goodUntilMs, ask } = await this.prepare(asked);
      if (goodUntilMs === null) {
        throw badRequest("armed bounce requires a GTD expiry window");
      }
      if (this.openOrdersFor(request.ticker).length > 0) {
        throw new BridgeError(
          409,
          "ticker_open",
          `${request.ticker} already has a working order or held shares: close or cancel it before arming`,
        );
      }
      const orderCfg = this.config.order;
      const takeProfitPct = request.takeProfitPct ?? orderCfg.takeProfitPct;
      const stopPct = request.stopPct ?? orderCfg.stopPct;
      const amountUsd = request.amountUsd ?? (request.qty === null && orderCfg.amountUsd > 0 ? orderCfg.amountUsd : null);
      const offsetPct = request.emaOffsetPct ?? orderCfg.entryLimitOffsetPct;
      const eodExitAt = request.eodExit !== null ? new Date(resolveEodExitAtMs(request.eodExit, this.clock())).toISOString() : null;
      return this.bounce.arm({
        ticker: request.ticker,
        conid: contract.conid,
        contract: this.ibContract(contract),
        stage: request.stage,
        alertId: request.alertId,
        alertPrice: request.alertPrice,
        alertAt: request.alertAt,
        quick: request.quick,
        target: plan.limit,
        goodUntilMs,
        bouncePct,
        maxDipPct,
        reclaimTarget,
        maxPullbackPct,
        confirmSec,
        takeProfitPct,
        stopPct,
        qty: request.qty,
        amountUsd,
        initialAsk: ask,
        note: priceNote,
        emaLen: request.emaLen,
        emaTf: request.emaLen !== null ? request.emaTf : null,
        projectEma: request.emaLen !== null ? request.projectEma : null,
        eodExit: request.eodExit,
        eodExitAt,
        follow:
          request.followEma && request.emaLen !== null && request.limitPrice !== null
            ? {
                emaLen: request.emaLen,
                emaTf: request.emaTf,
                offsetPct,
                projectEma: request.projectEma,
                ema: request.limitPrice,
              }
            : null,
      });
    });
  }

  private async readBounceFollowTarget(armed: ArmedBounceRecord): Promise<{ ema: number; target: number } | null> {
    if (armed.follow === null || !this.config.enabled || this.config.halted || !this.link.isReady()) return null;
    const contract: ResolvedContract = { conid: armed.conid, symbol: armed.ticker, primaryExch: null };
    const { ema } = await this.readEma(
      armed.ticker,
      contract,
      this.clock(),
      armed.follow.ema_tf,
      armed.follow.ema_len,
      armed.follow.project_ema,
    );
    const target = roundNearest(ema * (1 + armed.follow.offset_pct / 100));
    return target > 0 ? { ema, target } : null;
  }

  /** Cancels an active armed bounce watch locally without touching TWS. */
  disarm(body: unknown): ArmedBounceRecord {
    const armId = fields(body, ["arm_id"])["arm_id"];
    if (typeof armId !== "string" || armId.length === 0 || armId.length > 40) {
      throw badRequest("arm_id must be a non-empty string");
    }
    return this.bounce.disarm(armId);
  }

  /** Places the real TWS bracket once an armed bounce confirms a rebound off its post-touch dip low. */
  private async fireBounceOrder(
    armed: ArmedBounceRecord,
    _contract: Contract,
    buyLimit: number,
  ): Promise<OrderRecord> {
    const record = await this.serial(async () => {
      const now = this.clock();
      const today = nyDate(now);
      const profile = this.clickProfile();
      const { limits } = this.config;
      this.assertTradingOn();
      this.assertOnline();
      this.assertAccount(false);

      if (this.openOrdersFor(armed.ticker).length > 0) {
        throw new BridgeError(409, "ticker_open", `${armed.ticker} already has a working order or held shares`);
      }
      if (armed.alert_id !== null) {
        const taken = this.book.alertOrderOn(today, armed.alert_id);
        if (taken !== undefined) {
          throw new BridgeError(409, "duplicate_alert", `this alert already has order ${taken.order_id}`);
        }
      }
      const placedToday = this.book.countOn(today, "click");
      if (placedToday >= profile.maxOrdersPerDay) {
        throw new BridgeError(
          409,
          "daily_limit",
          `the daily order limit is reached: ${placedToday} of ${profile.maxOrdersPerDay} today`,
        );
      }

      const pricing: OrderConfig = {
        ...profile.order,
        priceFrom: "ask",
        limitOffsetPct: 0,
        maxChasePct: 100, // Chase ceiling (+6% over target) is enforced by BounceWatch before firing.
        takeProfitPct: armed.take_profit_pct,
        stopPct: armed.stop_pct,
        ...(armed.amount_usd !== null ? { amountUsd: armed.amount_usd } : {}),
      };
      const plan = planOrder(pricing, {
        qty: armed.qty,
        alertPrice: armed.alert_price,
        alertStop: null,
        ask: buyLimit,
        entry: "now",
        limitPrice: null,
        exitsFrom: "limit",
        baseCap: null,
      });
      if (plan.qty > limits.maxShares) {
        throw new BridgeError(422, "too_many_shares", `${plan.qty} shares is above maxShares (${limits.maxShares})`);
      }
      if (plan.notional > limits.maxNotionalUsd + 1e-9) {
        throw new BridgeError(
          422,
          "too_large",
          `the order is $${plan.notional.toFixed(2)}, above maxNotionalUsd ($${limits.maxNotionalUsd})`,
        );
      }
      const request: OrderRequest = {
        ticker: armed.ticker,
        alertPrice: armed.alert_price,
        alertStop: null,
        limitPrice: null,
        qty: armed.qty,
        stage: armed.stage,
        alertAtMs: armed.alert_at === null ? null : Date.parse(armed.alert_at),
        alertAt: armed.alert_at,
        alertId: armed.alert_id,
        entry: "now",
        quick: armed.quick,
        emaLen: null,
        emaTf: "1m",
        emaOffsetPct: null,
        takeProfitPct: armed.take_profit_pct,
        stopPct: armed.stop_pct,
        followEma: false,
        projectEma: false,
        validSec: null,
        amountUsd: armed.amount_usd,
        limitOffsetPct: null,
        maxSpreadPct: null,
        eodExit: armed.eod_exit,
      };
      const lowTxt = armed.dip_low !== null ? ` (low ${formatPrice(armed.dip_low)} -> +${armed.bounce_pct}% bounce)` : "";
      const note = `bounce confirmed @ ${formatPrice(armed.target)}${lowTxt}`;
      return this.send(
        request,
        plan,
        { conid: armed.conid, symbol: armed.ticker, primaryExch: null },
        note,
        profile,
        armed.eod_exit_at,
      );
    });
    await this.waitForAck(record);
    if (record.error !== null) {
      throw new BridgeError(502, "tws_refused", `TWS refused order ${record.order_id}: ${record.error}`);
    }
    return record;
  }

  /** Today's (New York date) orders, newest first. Used for daily counts and automation limits. */
  orders(): OrderRecord[] {
    this.sweepMissedExpiries();
    return this.book.ordersOn(nyDate(this.clock()));
  }

  /** Today's orders plus any still-live order carried from an earlier day, newest first (`GET /orders`). */
  visibleOrders(): OrderRecord[] {
    this.sweepMissedExpiries();
    return this.book.ordersForDisplay(nyDate(this.clock()));
  }

  /**
   * IB cancels a stop entry at its time. When that happens while the bridge is not connected,
   * TWS never says so: it reports no status for an order that ended in the meantime, and the
   * buy would read as waiting for the rest of the day (its alert taken, its ticker blocked, one
   * of the automation's places used). So a stop entry with nothing filled whose time passed
   * before this connection began, once TWS has had a few seconds to report its open orders and
   * today's fills, is taken for what it must be: expired. Nothing is sent. It is looked at
   * whenever the orders are read (the dashboard's poll, a decision of the automation).
   */
  private sweepMissedExpiries(): void {
    const upSince = this.upSinceMs;
    if (upSince === null || !this.link.isReady()) return;
    const now = this.clock();
    if (now - upSince < SYNC_SETTLE_MS) return;
    for (const record of this.book.all()) {
      // A stop entry, or a buy now with an end of its own (the BK channel's): IB ends either at its time.
      if (record.sent.good_until === null || record.filled_qty > 0) continue;
      if (isDone(record.status) || record.status === "PendingCancel") continue;
      const untilMs = Date.parse(record.sent.good_until);
      if (!Number.isFinite(untilMs) || untilMs >= upSince) continue;
      this.journal.write("entry_expiry_assumed", {
        order_id: record.order_id,
        ticker: record.ticker,
        good_until: record.sent.good_until,
        connected_at: new Date(upSince).toISOString(),
      });
      // The exits first: they went with the buy, and must not read as working beside an ended one.
      for (const legId of [record.sent.order_ids.take_profit, record.sent.order_ids.stop]) {
        if (legId !== null) this.onOrderStatus({ orderId: legId, status: "Cancelled", filled: 0, remaining: 0, avgFillPrice: 0 });
      }
      this.onOrderStatus({ orderId: record.order_id, status: "Cancelled", filled: 0, remaining: 0, avgFillPrice: 0 });
    }
  }

  // ------------------------------------------------------ the automation
  //
  // What `src/auto.ts` (which alerts to buy) and `src/watch.ts` (when to sell) ask of the bridge.
  // A buy of the automation goes down the same road as a click on "Buy if ≥": every rail, the
  // same bracket, the same log and book. Only its settings (`auto` in config.json), its own
  // count of the day's orders and its own paper-only lock differ. Its sell is a click's sell.

  /** Every order on the book, whatever day it was placed. */
  allOrders(): OrderRecord[] {
    this.sweepMissedExpiries();
    return this.book.all();
  }

  /** The orders on the book for a ticker that are still working or still hold shares, clicked or not. */
  openOrdersFor(ticker: string): OrderRecord[] {
    this.sweepMissedExpiries();
    return this.book.openFor(ticker);
  }

  /** The contract an order was sent with: what a quote stream for it asks TWS about. */
  contractFor(record: OrderRecord): Contract {
    return this.contractOf(record);
  }

  /**
   * A stock's live bid and ask, read once for the automation's log (`auto.logQuotes`). A plain
   * quote stream is opened for it and closed as soon as both sides have come, or after `waitMs`:
   * never a snapshot that costs money, and no order comes of it. Resolves with null for a side
   * that did not come in time (no real-time data for the stock, a dead market), and with `error`
   * when TWS ended the stream. Rejects when TWS is not connected or does not know the stock.
   */
  async autoQuote(ticker: string, waitMs: number): Promise<AutoQuote> {
    if (!this.link.isReady()) throw new BridgeError(503, "tws_down", `TWS is not connected: no quote for ${ticker}`);
    const contract = this.ibContract(await this.resolveContract(ticker.toUpperCase()));
    const started = Date.now();
    const settleMs = Math.min(QUOTE_SETTLE_MS, Math.floor(waitMs / 2));
    return new Promise<AutoQuote>((resolve) => {
      const quote: AutoQuote = { bid: null, ask: null, last: null, first_bid: null, first_ask: null, waited_ms: 0, error: null };
      let streamId: number | null = null;
      let done = false;
      const both = (): boolean => quote.bid !== null && quote.ask !== null;
      const finish = (error: string | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(settle);
        if (streamId !== null) this.link.unwatchQuotes(streamId);
        quote.waited_ms = Date.now() - started;
        quote.error = error;
        resolve(quote);
      };
      const timer = setTimeout(() => finish(null), waitMs);
      // Both sides by the end of the settle time: the latest of them is the quote.
      const settle = setTimeout(() => {
        if (both()) finish(null);
      }, settleMs);
      try {
        const id = this.link.watchQuotes(contract, {
          onPrice: (field, price) => {
            quote[field] = price;
            if (field === "bid" && quote.first_bid === null) quote.first_bid = price;
            if (field === "ask" && quote.first_ask === null) quote.first_ask = price;
            if (both() && Date.now() - started >= settleMs) finish(null);
          },
          onError: (code, message) => finish(`${message} (code ${code})`),
        });
        // An answer that came at once has finished before the id was known: end that stream here.
        if (done) this.link.unwatchQuotes(id);
        else streamId = id;
      } catch (err) {
        finish(errorMessage(err));
      }
    });
  }

  /**
   * A stock's one-minute candles (trades, every session) of the two trading days up to `endMs`,
   * oldest first, for the candle saver (`auto.saveCandles`): the day itself and the one before it,
   * so that a band or an average of the chart can be worked out for the day's first minutes too.
   * A read of TWS's price history: no order,
   * no market-data line. Rejects when TWS is not connected, does not know the stock, has no
   * such data or does not answer in time.
   */
  async autoCandles(ticker: string, endMs: number): Promise<Candle[]> {
    if (!this.link.isReady()) throw new BridgeError(503, "tws_down", `TWS is not connected: no candles for ${ticker}`);
    const symbol = ticker.toUpperCase();
    const contract = this.ibContract(await this.resolveContract(symbol));
    try {
      const bars = await this.link.candles(contract, endMs, CANDLES_SPAN, CANDLES_TIMEOUT_MS);
      return bars.filter((bar) => bar.t * 1000 < endMs);
    } catch (err) {
      if (err instanceof TwsRequestError) throw new BridgeError(502, "tws_error", `TWS gave no candles for ${symbol}: ${err.message} (code ${err.code})`);
      throw this.linkError(err, symbol);
    }
  }

  /**
   * The account's settled cash, read from TWS now (`auto.checkCash`): its "SettledCash", which for a
   * cash account is what a buy may use (cash recognised at settlement, less the purchases made, at
   * the time of trade, less commissions). With several accounts in the login, the smallest. One read
   * at a time: a buy that asks meanwhile gets the same answer. Every read is a `tws_cash` log line
   * (the amount, never the account's number). A read only.
   */
  settledCash(): Promise<SettledCash> {
    if (this.cashRead !== null) return this.cashRead;
    const read = this.readSettledCash().finally(() => {
      this.cashRead = null;
    });
    this.cashRead = read;
    return read;
  }

  private async readSettledCash(): Promise<SettledCash> {
    let rows: AccountValue[];
    let found: SettledCash;
    try {
      rows = await this.link.accountValues(["SettledCash"], this.cashTimeoutMs);
      found = settledCashOf(rows, this.link.getAccounts());
    } catch (err) {
      found = {
        usd: null,
        error: err instanceof TwsTimeoutError ? `TWS did not report it within ${this.cashTimeoutMs} ms` : `TWS could not be asked (${errorMessage(err)})`,
      };
    }
    this.journal.write("tws_cash", { usd: found.usd, error: found.error });
    return found;
  }

  /**
   * A stock's 5-second candles (trades, every session) of the hour up to `endMs`, oldest first, for
   * the fine candle saver (`auto.saveFineCandles`). A read of TWS's price history, as `autoCandles`.
   */
  async autoFineCandles(ticker: string, endMs: number): Promise<Candle[]> {
    if (!this.link.isReady()) throw new BridgeError(503, "tws_down", `TWS is not connected: no candles for ${ticker}`);
    const symbol = ticker.toUpperCase();
    const contract = this.ibContract(await this.resolveContract(symbol));
    try {
      const bars = await this.link.candles(contract, endMs, FINE_CANDLES_SPAN, CANDLES_TIMEOUT_MS, BarSizeSetting.SECONDS_FIVE);
      return bars.filter((bar) => bar.t * 1000 < endMs);
    } catch (err) {
      if (err instanceof TwsRequestError) throw new BridgeError(502, "tws_error", `TWS gave no 5-second candles for ${symbol}: ${err.message} (code ${err.code})`);
      throw this.linkError(err, symbol);
    }
  }

  /**
   * A stock's 1-second candles (trades, every session) of the `seconds` up to `endMs`, oldest first,
   * for the live PULL red-crash-bar RVD filter (`auto.maxRedDeltaPct`). No order, no market-data line.
   */
  async autoSecondCandles(ticker: string, endMs: number, seconds: number): Promise<Candle[]> {
    if (!this.link.isReady()) throw new BridgeError(503, "tws_down", `TWS is not connected: no candles for ${ticker}`);
    const symbol = ticker.toUpperCase();
    const contract = this.ibContract(await this.resolveContract(symbol));
    try {
      const bars = await this.link.candles(contract, endMs, `${Math.max(1, Math.round(seconds))} S`, this.secondCandlesTimeoutMs, BarSizeSetting.SECONDS_ONE);
      return bars.filter((bar) => bar.t * 1000 < endMs);
    } catch (err) {
      if (err instanceof TwsRequestError) throw new BridgeError(502, "tws_error", `TWS gave no 1-second candles for ${symbol}: ${err.message} (code ${err.code})`);
      throw this.linkError(err, symbol);
    }
  }

  /** Why the automation could place nothing right now, or null: the switches, the connection, the account. */
  autoBlocker(): AutoBlocker | null {
    if (!this.config.enabled) return { code: "disabled", text: 'orders are switched off ("enabled" is false in config.json)' };
    if (this.config.halted) return { code: "halted", text: "orders are halted" };
    if (!this.link.isReady()) return { code: "tws_down", text: "TWS is not connected" };
    if (this.link.isServerLinkLost()) return { code: "tws_offline", text: "TWS has lost its connection to IB's servers" };
    if ((this.config.paperOnly || this.config.auto.paperOnly) && !isPaper(this.link.getAccounts())) {
      return { code: "not_paper", text: "the account in TWS is not a paper account" };
    }
    return null;
  }

  /**
   * Fetches higher-timeframe ETH traded candles (typically 15m) from TWS to confirm candle #2
   * closed >= EMA 7 (with EMA 7 > EMA 20 and clean slopes) and compute candle #3's fresh Projected
   * EMA 7 for 2T automation. Returns null when TWS is offline or lacks enough bars.
   */
  async autoT2Reading(
    ticker: string,
    nowMs: number,
    opts: { emaLen: number; slowEmaLen: number; candleMinutes: number },
  ): Promise<AutoT2Reading | null> {
    if (!this.link.isReady()) return null;
    const symbol = ticker.toUpperCase();
    const tf: EmaTimeframe =
      opts.candleMinutes === 1
        ? "1m"
        : opts.candleMinutes === 2
          ? "2m"
          : opts.candleMinutes === 3
            ? "3m"
            : opts.candleMinutes === 5
              ? "5m"
              : opts.candleMinutes === 10
                ? "10m"
                : opts.candleMinutes === 30
                  ? "30m"
                  : opts.candleMinutes === 60
                    ? "1h"
                    : "15m";
    const barSize = EMA_TF_BAR_SIZE[tf];
    const barSec = opts.candleMinutes * 60;
    const duration = emaHistoryDuration(tf, Math.max(opts.emaLen, opts.slowEmaLen));
    const contract = this.ibContract(await this.resolveContract(symbol));
    let bars: Candle[];
    try {
      bars = await this.link.candles(contract, nowMs, duration, this.emaCandlesTimeoutMs, barSize);
    } catch {
      return null;
    }
    const inWindow = bars.filter((bar) => bar.t * 1000 <= nowMs);
    const minBars = Math.max(opts.emaLen + 2, opts.slowEmaLen);
    const eth = inWindow.filter((bar) => isNyEthSession(bar.t * 1000));
    const ethTraded = eth.filter((bar) => bar.v > 0 || bar.n > 0);
    const usable = ethTraded.length >= minBars ? ethTraded : eth;
    return computeT2Reading(usable, opts.emaLen, opts.slowEmaLen, Math.floor(nowMs / 1000), barSec);
  }

  /**
   * The resting limit bracket Option A PULL automation would send, from settings + alert alone:
   * what "watch only" logs. Applies `limits.maxShares` and `limits.maxNotionalUsd`.
   */
  autoPullPlan(buy: AutoPullBuy): { plan: OrderPlan; goodUntilMs: number } {
    const request = this.autoPullRequest(buy);
    const profile = this.autoPullProfile(buy);
    const plan = planOrder(profile.order, {
      qty: null,
      alertPrice: request.alertPrice,
      alertStop: null,
      ask: null,
      entry: "limit",
      limitPrice: request.limitPrice,
    });
    this.assertSize(plan, profile.order);
    return { plan, goodUntilMs: this.goodUntil(this.clock(), profile, "limit") };
  }

  /**
   * The static resting limit bracket 15m 2T automation would send, from settings + candle #3's
   * Projected EMA 7. Applies `limits.maxShares` and `limits.maxNotionalUsd`.
   */
  autoT2Plan(buy: AutoT2Buy): { plan: OrderPlan; goodUntilMs: number } {
    const request = this.autoT2Request(buy);
    const profile = this.autoT2Profile(buy);
    const plan = planOrder(profile.order, {
      qty: null,
      alertPrice: request.alertPrice,
      alertStop: null,
      ask: null,
      entry: "limit",
      limitPrice: request.limitPrice,
    });
    this.assertSize(plan, profile.order);
    return { plan, goodUntilMs: this.goodUntil(this.clock(), profile, "limit") };
  }

  /** The two limits on an order's size, for a plan made without `prepare`. */
  private assertSize(plan: OrderPlan, order: OrderConfig): void {
    const { limits } = this.config;
    const amount = `${formatUsd(order.amountUsd)} at ${formatPrice(plan.limit)}`;
    if (plan.qty > limits.maxShares) {
      throw new BridgeError(422, "too_many_shares", `${amount} is ${plan.qty.toLocaleString("en-US")} shares, above maxShares (${limits.maxShares})`);
    }
    if (plan.notional > limits.maxNotionalUsd + 1e-9) {
      throw new BridgeError(
        422,
        "too_large",
        `the order is $${plan.notional.toFixed(2)} (${plan.qty} × ${formatPrice(plan.limit)}, sized from ` +
          `${formatUsd(order.amountUsd)}), above maxNotionalUsd ($${limits.maxNotionalUsd})`,
      );
    }
  }

  /** Places an Option A PULL buy: resting GTD limit slightly above the 20 EMA with full +TP / -Stop bracket. */
  async autoPullOrder(buy: AutoPullBuy): Promise<OrderRecord> {
    const request = this.autoPullRequest(buy);
    const profile = this.autoPullProfile(buy);
    const record = await this.serial(async () => {
      const { plan, contract, priceNote } = await this.prepare(request, profile);
      return this.send(request, plan, contract, priceNote, profile);
    });
    await this.waitForAck(record);
    if (record.error !== null) {
      throw new BridgeError(502, "tws_refused", `TWS refused order ${record.order_id}: ${record.error}`);
    }
    return record;
  }

  /** Places a 15m 2T buy: STATIC resting GTD limit slightly above candle #3's Projected EMA 7 (`Follow = OFF`). */
  async autoT2Order(buy: AutoT2Buy): Promise<OrderRecord> {
    const request = this.autoT2Request(buy);
    const profile = this.autoT2Profile(buy);
    const record = await this.serial(async () => {
      const { plan, contract, priceNote } = await this.prepare(request, profile);
      return this.send(request, plan, contract, priceNote, profile);
    });
    await this.waitForAck(record);
    if (record.error !== null) {
      throw new BridgeError(502, "tws_refused", `TWS refused order ${record.order_id}: ${record.error}`);
    }
    return record;
  }

  /**
   * The exit watch's sell of an order the automation placed (or a clicked order under Stop Guard).
   */
  async autoSell(orderId: number, bid: number | null, scope: SellScope = "all"): Promise<SellData> {
    return this.runSell(orderId, { bid: bid !== null && Number.isFinite(bid) && bid > 0 ? bid : null, scope });
  }

  /**
   * Cancels every buy of the automation that is still waiting with nothing filled.
   */
  cancelAutoWaiting(why: string, only?: (record: OrderRecord) => boolean): number[] {
    const asked: number[] = [];
    if (!this.link.isReady()) return asked;
    for (const record of this.book.all()) {
      if (record.source !== "auto" || record.filled_qty > 0) continue;
      if (isDone(record.status) || record.status === "PendingCancel") continue;
      if (only !== undefined && !only(record)) continue;
      try {
        this.cancelBuy(record, false, why);
        asked.push(record.order_id);
      } catch {
        // TWS went away just now: nothing went out for this one.
      }
    }
    if (asked.length > 0) {
      this.say(`${why}: ${asked.length} waiting ${asked.length === 1 ? "buy" : "buys"} of the automation cancelled`);
    }
    return asked;
  }

  private autoPullRequest(buy: AutoPullBuy): OrderRequest {
    if (!Number.isInteger(buy.validSec) || buy.validSec < 10 || buy.validSec > 3600) {
      throw badRequest("the buy must wait a whole number of seconds, from 10 to 3600");
    }
    if (!Number.isFinite(buy.notAfterMs)) throw badRequest("the buy needs the time it may not wait past");
    if (buy.alertId.length === 0 || buy.alertId.length > 80) throw badRequest("the alert's id must be 1 to 80 characters");
    const at = parseAlertAt(buy.alertAt);
    return {
      ticker: parseTicker(buy.ticker),
      alertPrice: parsePrice(buy.alertPrice, "the alert's price"),
      alertStop: null,
      qty: null,
      stage: "pull",
      alertAtMs: at.ms,
      alertAt: at.text,
      alertId: buy.alertId,
      entry: "limit",
      limitPrice: parsePrice(buy.limitPrice, "the alert's EMA"),
      quick: false,
      emaLen: null,
      emaTf: "1m",
      emaOffsetPct: null,
      takeProfitPct: null,
      stopPct: null,
      followEma: false,
      projectEma: false,
      validSec: null,
      amountUsd: null,
      limitOffsetPct: null,
      maxSpreadPct: null,
      eodExit: null,
    };
  }

  private clickProfile(): Profile {
    return {
      source: "click",
      order: this.config.order,
      maxOrdersPerDay: this.config.limits.maxOrdersPerDay,
      paperOnly: false,
      notAfterMs: null,
    };
  }

  private autoPullProfile(buy: AutoPullBuy): Profile {
    const { auto, order } = this.config;
    return {
      source: "auto",
      stage: "pull",
      order: autoPullOrderConfig(order, auto, buy.validSec, buy.amountUsd),
      maxOrdersPerDay: auto.maxOrdersPerDay,
      paperOnly: auto.paperOnly,
      notAfterMs: buy.notAfterMs,
    };
  }

  private autoT2Request(buy: AutoT2Buy): OrderRequest {
    if (!Number.isInteger(buy.validSec) || buy.validSec < 10 || buy.validSec > 28800) {
      throw badRequest("the 2T buy must wait a whole number of seconds, from 10 to 28800");
    }
    if (!Number.isFinite(buy.notAfterMs)) throw badRequest("the 2T buy needs the time it may not wait past");
    if (buy.alertId.length === 0 || buy.alertId.length > 80) throw badRequest("the alert's id must be 1 to 80 characters");
    const at = parseAlertAt(buy.alertAt);
    return {
      ticker: parseTicker(buy.ticker),
      alertPrice: parsePrice(buy.alertPrice, "the alert's price"),
      alertStop: null,
      qty: null,
      stage: "t2",
      alertAtMs: at.ms,
      alertAt: at.text,
      alertId: buy.alertId,
      entry: "limit",
      limitPrice: parsePrice(buy.limitPrice, "the 2T Projected EMA"),
      quick: false,
      emaLen: null,
      emaTf: "15m",
      emaOffsetPct: null,
      takeProfitPct: null,
      stopPct: null,
      followEma: false,
      projectEma: false,
      validSec: null,
      amountUsd: null,
      limitOffsetPct: null,
      maxSpreadPct: null,
      eodExit: null,
    };
  }

  private autoT2Profile(buy: AutoT2Buy): Profile {
    const { auto, order } = this.config;
    return {
      source: "auto",
      stage: "t2",
      order: autoT2OrderConfig(order, auto.t2, buy.validSec, buy.amountUsd),
      maxOrdersPerDay: auto.t2.maxOrdersPerDay,
      paperOnly: auto.paperOnly,
      notAfterMs: buy.notAfterMs,
    };
  }

  /** Resolved GTD wait window (seconds) for a limit entry: explicit `valid_sec`, else TF-scaled minimum for quick EMA limits, else `entryLimitValidSec`. */
  private limitValidSec(
    orderCfg: OrderConfig,
    request?: Pick<OrderRequest, "emaLen" | "emaTf" | "validSec">,
  ): number {
    if (request?.validSec != null) return request.validSec;
    if (request?.emaLen != null) {
      return Math.max(orderCfg.entryLimitValidSec, EMA_TF_DEFAULT_VALID_SEC[request.emaTf]);
    }
    return orderCfg.entryLimitValidSec;
  }

  /** When a timed entry sent at `now` stops waiting: its valid window later, and never past the profile's own end. */
  private goodUntil(
    now: number,
    profile: Profile,
    entry: Entry = "stop",
    validSecOverride?: number,
  ): number {
    const validSec = validSecOverride ?? (entry === "limit" ? profile.order.entryLimitValidSec : profile.order.entryValidSec);
    const until = stopEntryGoodUntil(now, validSec);
    return profile.notAfterMs === null ? until : Math.min(until, Math.floor(profile.notAfterMs / 1000) * 1000);
  }

  /** A stop entry whose time is all but up is not sent. Only the automation's can be: a click's always has its `entryValidSec`. */
  private assertTimeToWait(now: number, goodUntilMs: number): void {
    if (goodUntilMs - now >= MIN_ENTRY_WAIT_MS) return;
    throw new BridgeError(
      409,
      "window_closing",
      `the automation's hour ends in ${Math.max(0, Math.round((goodUntilMs - now) / 1000))} s: too late for a waiting buy`,
    );
  }

  /** Cancels a buy that has not filled; TWS cancels its exits with it. */
  cancel(body: unknown): { order_id: number; status: string } {
    const orderId = parseOrderId(body);
    const record = this.book.get(orderId);
    if (record === undefined) {
      throw new BridgeError(404, "unknown_order", `order ${orderId} is not a buy order this bridge placed`);
    }
    if (record.status === "Filled") {
      throw new BridgeError(
        409,
        "already_filled",
        `order ${orderId} has filled: nothing is left to cancel, and its take-profit and stop stay working in TWS`,
      );
    }
    if (isDone(record.status)) {
      throw new BridgeError(409, "already_done", `order ${orderId} is already ${record.status}`);
    }
    this.requireConnected();
    this.stopEmaFollow(orderId, null);
    this.cancelBuy(record, false);
    return { order_id: orderId, status: record.status };
  }

  /**
   * Moves a working buy up to the market, on a click: the limit goes to TWS's ask plus
   * `limitOffsetPct`, capped like a new order against the alert's price, and the exits move with
   * it. The quantity stays what it is. One change, sent once: nothing here repeats itself.
   */
  async chase(body: unknown): Promise<ChaseData> {
    const orderId = parseOrderId(body);
    const { record, change } = await this.managed(async () => {
      const order = this.todaysOrder(orderId);
      this.assertChaseable(order);
      const contract = this.contractOf(order);
      const ask = await this.readQuote("ask", order.ticker, contract);
      // The ask took a moment. The buy may have filled or been cancelled in it, the halt may
      // have been pressed, TWS may have gone: everything is asked again, and from here to the
      // last message there is no other wait.
      this.assertChaseable(order);
      return { record: order, change: this.sendChase(order, contract, ask) };
    });
    await this.waitForWord(record.sent.order_ids.parent, change);
    // TWS refuses a change to a buy that filled while the change was on its way: that is the
    // buy done, not a failure. The answer then carries what TWS has, as every answer does.
    const filled = record.status === "Filled" || record.filled_qty >= record.sent.qty;
    if (change.refused !== null && !filled) {
      throw new BridgeError(
        502,
        "tws_refused",
        `TWS refused the new limit for order ${orderId}: ${change.refused}. ` +
          `The buy is ${record.status} at ${formatPrice(record.sent.limit)}; /orders shows where its exits are`,
      );
    }
    return {
      order_id: orderId,
      limit: record.sent.limit,
      take_profit: record.sent.take_profit,
      stop: record.sent.stop,
      stop_limit: record.sent.stop_limit,
      chases: record.chases,
      status: record.status,
    };
  }

  /**
   * Gets out of what an order bought, on a click: a sell limit at TWS's bid less `sellOffsetPct`.
   *
   * It never adds a second way out next to one that is working. While the bracket's take-profit
   * leg is alive, that leg is moved down to the sell limit; when the exits are gone, one plain
   * sell order is placed; a click while a sell is working moves that sell down. It sells no more
   * than the order still holds, and no more than the account's position as TWS reports it at the
   * click: it cannot open a short.
   */
  async sell(body: unknown): Promise<SellData> {
    const { orderId, pct, limitPrice } = parseSellRequest(body);
    if (pct === null) return this.runSell(orderId, null, limitPrice);
    return this.runPartialSell(orderId, pct, limitPrice);
  }

  /**
   * Moves (or places, when no exits are open) the stop-loss of a held order: to breakeven,
   * an exact price, a % relative to entry, or slightly under a live TWS EMA. Always checks live
   * TWS bid so the new stop never sits at or above the bid. Click Stop Guard follows the new price.
   */
  async moveStop(body: unknown): Promise<StopData> {
    const req = parseStopRequest(body);
    const { record, legOrderId, change, emaValue } = await this.managed(() => this.moveStopNow(req));
    await this.waitForWord(legOrderId, change);
    if (change.refused !== null) {
      throw new BridgeError(
        502,
        "tws_refused",
        `TWS refused the stop update for order ${req.orderId}: ${change.refused}`,
      );
    }
    const leg = record.legs.stop;
    if (record.sent.stop === null || record.sent.stop_limit === null) {
      throw new BridgeError(500, "internal", `order ${req.orderId} has no stop after update`);
    }
    return {
      order_id: req.orderId,
      stop: record.sent.stop,
      stop_limit: record.sent.stop_limit,
      status: leg?.status ?? "PendingSubmit",
      ...(emaValue === null ? {} : { ema: emaValue }),
    };
  }

  /**
   * Moves or removes (`cancel: true`) the take-profit of a held order. Moving checks TWS live ask
   * so the target never sits at or below the ask. Removing cancels only the TP leg, keeping the stop.
   */
  async moveTarget(body: unknown): Promise<TargetData> {
    const req = parseTargetRequest(body);
    if (req.mode === "cancel") {
      return this.managed(() => this.cancelTargetNow(req.orderId));
    }
    const { record, legOrderId, change } = await this.managed(() => this.moveTargetNow(req));
    await this.waitForWord(legOrderId, change);
    if (change.refused !== null) {
      throw new BridgeError(
        502,
        "tws_refused",
        `TWS refused the take-profit update for order ${req.orderId}: ${change.refused}`,
      );
    }
    const leg = record.legs.take_profit;
    return {
      order_id: req.orderId,
      take_profit: record.sent.take_profit,
      status: leg?.status ?? "PendingSubmit",
    };
  }

  /** Sets, updates, or cancels (`eod_exit: null`) the EOD auto-flatten schedule on a working or held order. */
  setEodExit(body: unknown): { order_id: number; eod_exit: string | null; eod_exit_at: string | null } {
    const f = fields(body, ["order_id", "eod_exit"]);
    const orderId = parseOrderIdValue(f["order_id"]);
    const eodExit = given(f["eod_exit"]) ? parseEodExitValue(f["eod_exit"]) : null;
    const record = this.manageableOrder(orderId);
    if (record.held_qty <= 0 && isDone(record.status)) {
      throw new BridgeError(409, "already_done", `order ${orderId} is already closed`);
    }
    const eodExitAt = eodExit !== null ? new Date(resolveEodExitAtMs(eodExit, this.clock())).toISOString() : null;
    this.book.setEodExit(orderId, eodExit, eodExitAt);
    this.journal.write("eod_exit_set", {
      order_id: orderId,
      ticker: record.ticker,
      eod_exit: eodExit,
      eod_exit_at: eodExitAt,
    });
    this.say(
      eodExit === null
        ? `order ${orderId} ${record.ticker}: EOD auto-flatten cancelled`
        : `order ${orderId} ${record.ticker}: EOD auto-flatten set to ${eodExit} ET`,
    );
    this.stateChanged();
    this.changed(record);
    return { order_id: orderId, eod_exit: eodExit, eod_exit_at: eodExitAt };
  }

  /** One sell, a click's (`auto` null) or the exit watch's. */
  private async runSell(
    orderId: number,
    auto: { bid: number | null; scope: SellScope } | null,
    manualLimit: number | null = null,
  ): Promise<SellData> {
    const { record, exit, change, filledBefore } = await this.managed(() => this.sellNow(orderId, auto, manualLimit));
    await this.waitForWord(exit.order_id, change);
    if (change.refused !== null) {
      throw new BridgeError(
        502,
        "tws_refused",
        `TWS refused the sell of order ${orderId}: ${change.refused}. /orders shows what is still held; click Sell again`,
      );
    }
    const now = record.exit !== null && record.exit.order_id === exit.order_id ? record.exit : exit;
    if (now.status !== "Filled" && isDone(now.status) && now.filled_qty <= filledBefore) {
      throw new BridgeError(
        502,
        "tws_refused",
        `the sell of order ${orderId} did not go through: its order is ${now.status} in TWS. Click Sell again`,
      );
    }
    return { order_id: orderId, qty: now.qty, limit: now.limit, status: now.status, via: now.via };
  }

  /** The off switch. It takes effect at once; saving it to config.json comes second. */
  halt(body: unknown): { halted: boolean } {
    const halted = fields(body, ["halted"])["halted"];
    if (typeof halted !== "boolean") throw badRequest("halted must be true or false");
    this.config.halted = halted;
    this.journal.write("halt", { halted });
    this.say(halted ? "orders HALTED" : "orders on again (halt switched off)");
    // A halt stops buying, and a buy of the automation that is still waiting would be a buy to
    // come: those are cancelled. Clicked orders stay as they are (theirs is the Cancel button),
    // and so does everything that holds shares.
    if (halted) {
      this.cancelAutoWaiting("halt");
      this.stopAllEmaFollows("orders halted");
      this.bounce.disarmAll("orders halted");
    }
    try {
      this.saveHalted(halted);
    } catch (err) {
      throw new BridgeError(
        500,
        "not_saved",
        `halted is now ${halted} in the running bridge, but saving it to config.json failed: ${errorMessage(err)}`,
      );
    }
    return { halted };
  }

  // ---------------------------------------------------------------- the rails

  private assertTradingOn(): void {
    if (!this.config.enabled) {
      throw new BridgeError(409, "disabled", 'orders are switched off: "enabled" is false in config.json');
    }
    if (this.config.halted) {
      throw new BridgeError(409, "halted", "orders are halted: switch the halt off to place orders again");
    }
  }

  private requireConnected(): void {
    if (!this.link.isReady()) {
      throw new BridgeError(
        503,
        "tws_down",
        `TWS is not connected (API port ${this.config.tws.port}): is TWS running, logged in, and its API switched on?`,
      );
    }
  }

  /** TWS is connected, and has its own connection to IB's servers. */
  private assertOnline(): void {
    this.requireConnected();
    if (this.link.isServerLinkLost()) {
      throw new BridgeError(
        503,
        "tws_offline",
        "TWS has lost its connection to IB's servers: an order sent now would wait in TWS and go out later",
      );
    }
  }

  /**
   * The `paperOnly` rail, and with `autoLock` the automation's own (`auto.paperOnly`), which holds
   * also once `paperOnly` has been switched off for clicks. Returns whether the account is a paper one.
   */
  private assertAccount(autoLock = false): boolean {
    const accounts = this.link.getAccounts();
    const paper = isPaper(accounts);
    if (autoLock && !paper) {
      throw new BridgeError(
        409,
        "not_paper",
        "the automation places orders on a paper account only, and the account TWS is logged in to is not one " +
          '(or TWS has not reported it yet). That lock is "auto.paperOnly" in config.json: by hand only.',
      );
    }
    if (this.config.paperOnly && !paper) {
      throw new BridgeError(
        409,
        "paper_only",
        (accounts.length === 0
          ? "paperOnly is on and TWS has not reported its account yet: no orders. "
          : "paperOnly is on and the account TWS is logged in to is not a paper account: no orders. ") +
          'To trade a live account, set "paperOnly": false in config.json by hand and restart the bridge; ' +
          "it cannot be changed over HTTP.",
      );
    }
    return paper;
  }

  /**
   * Every rail, then the prices. Used by `/preview` and `/order` alike and changes nothing, so a
   * preview answers exactly what an order placed at the same moment would.
   *
   * `priceNote` says why the price did not come from where the config says (no live ask, so it
   * was worked out from the alert), or is null. `goodUntilMs` is when a stop entry sent now would
   * stop waiting; null for a buy now.
   */
  private async prepare(
    asked: OrderAsk,
    profile: Profile = this.clickProfile(),
  ): Promise<{
    /** What was asked, with its price settled: the alert's, or for a quick order the live ask. */
    request: OrderRequest;
    plan: OrderPlan;
    contract: ResolvedContract;
    checks: Check[];
    priceNote: string | null;
    goodUntilMs: number | null;
    ask: number | null;
  }> {
    const request = asked;   // its price is settled further down, once TWS has been asked for the ask
    const { limits } = this.config;
    const orderCfg = profile.order;
    const checks: Check[] = [];
    const now = this.clock();
    const { ticker } = request;
    const stopEntry = request.entry === "stop";
    const limitEntry = request.entry === "limit";
    // A stop entry and a resting level-limit entry wait till their time (IB cancels them then).
    const limitWaitSec = limitEntry ? this.limitValidSec(orderCfg, request) : undefined;
    let goodUntilMs = stopEntry || limitEntry ? this.goodUntil(now, profile, request.entry, limitWaitSec) : null;
    if (request.eodExit !== null) {
      const eodDueMs = resolveEodExitAtMs(request.eodExit, now);
      checks.push({ name: "eod_exit", detail: `auto-flatten 100% at ${request.eodExit} ET` });
      if (goodUntilMs !== null) {
        // Never let a timed buy or armed bounce wait past its own EOD exit cutoff.
        const maxBuyUntil = Math.floor((eodDueMs - 60_000) / 1000) * 1000;
        if (maxBuyUntil - now < MIN_ENTRY_WAIT_MS) {
          throw new BridgeError(
            409,
            "window_closing",
            `less than 1 min left before EOD exit ${request.eodExit} ET: switch EOD to 19:50 ET or Off`,
          );
        }
        goodUntilMs = Math.min(goodUntilMs, maxBuyUntil);
      }
    }

    this.assertTradingOn();
    checks.push({ name: "switches", detail: "orders are enabled and not halted" });
    if (goodUntilMs !== null) this.assertTimeToWait(now, goodUntilMs);

    if (stopEntry) {
      if (!(orderCfg.entryStopPct > 0)) throw stopEntryOff();
      checks.push({
        name: "entry",
        detail:
          `stop entry: a BUY STP LMT ${orderCfg.entryStopPct}% above the alert's price, priced from the alert alone; ` +
          `it waits ${orderCfg.entryValidSec} s, then IB cancels it if nothing has filled`,
      });
    } else if (limitEntry && request.emaLen !== null) {
      const offset = request.emaOffsetPct ?? orderCfg.entryLimitOffsetPct;
      checks.push({
        name: "entry",
        detail:
          `EMA limit entry: a BUY LMT ${formatPct(offset)} above live ${request.emaTf} EMA ${request.emaLen}` +
          `${request.followEma ? " (auto-follow upward)" : ""}; ` +
          `it waits ${limitWaitSec} s, then IB cancels it if nothing has filled`,
      });
    } else if (limitEntry && request.limitPrice !== null) {
      checks.push({
        name: "entry",
        detail:
          `limit entry: a BUY LMT ${orderCfg.entryLimitOffsetPct}% above the level ${formatPrice(request.limitPrice)}; ` +
          `it waits ${limitWaitSec} s, then IB cancels it if nothing has filled`,
      });
    }

    this.assertOnline();
    const paper = this.assertAccount(profile.paperOnly);
    checks.push({ name: "account", detail: paper ? "paper account" : "LIVE account (paperOnly is off)" });

    // One order per alert, whichever tab or reload the click comes from. The ids are strings on
    // both sides (a numeric alert_id was turned into one when the request was read).
    const today = nyDate(now);
    if (request.alertId !== null) {
      const taken = this.book.alertOrderOn(today, request.alertId);
      if (taken !== undefined) {
        throw new BridgeError(
          409,
          "duplicate_alert",
          `this alert already has an order (order ${taken.order_id}, ${taken.ticker}, ` +
            `${nyTime(Date.parse(taken.placed_at))} New York)`,
        );
      }
      const armedTaken = this.bounce.activeForAlert(request.alertId);
      if (armedTaken !== undefined) {
        throw new BridgeError(
          409,
          "duplicate_alert",
          `this alert already has an armed bounce (${armedTaken.arm_id}, ${armedTaken.ticker})`,
        );
      }
      checks.push({ name: "alert", detail: "no order uses up this alert today" });
    }

    if (request.alertAtMs !== null) {
      const ageMs = now - request.alertAtMs;
      if (ageMs < -ALERT_CLOCK_SKEW_MS) throw badRequest("alert_at is in the future");
      if (ageMs > ALERT_MAX_AGE_MS) {
        throw new BridgeError(
          422,
          "stale_alert",
          `the alert is stale: it is ${Math.floor(ageMs / 60000)} min old (the limit is ${ALERT_MAX_AGE_MS / 60000} min)`,
        );
      }
      checks.push({ name: "alert_age", detail: `${Math.max(0, Math.round(ageMs / 1000))}s old` });
    }

    // The quantity: the click's own, else `amountUsd` dollars' worth, else `order.qty` shares. A
    // number of shares is checked here, before TWS is asked anything; dollars become shares only
    // once the limit is known, and are checked there. The check keeps its place in the list.
    const effectiveAmountUsd = request.amountUsd ?? orderCfg.amountUsd;
    const sizedInUsd = request.qty === null && effectiveAmountUsd > 0;
    const sharesCheckAt = checks.length;
    if (!sizedInUsd) {
      const shares = request.qty ?? orderCfg.qty;
      if (shares > limits.maxShares) {
        throw new BridgeError(422, "too_many_shares", `${shares} shares is above maxShares (${limits.maxShares})`);
      }
      checks.push({ name: "shares", detail: `${shares} of ${limits.maxShares} allowed` });
    }

    // Clicks and each automation channel ("pull" / "t2") are counted apart, each against its own limit:
    // a busy morning of one does not use up another's day.
    const placedToday = this.book.countOn(today, profile.source, profile.stage);
    const whose = profile.source === "auto" ? "the automation's daily order limit" : "the daily order limit";
    if (placedToday >= profile.maxOrdersPerDay) {
      throw new BridgeError(
        409,
        "daily_limit",
        `${whose} is reached: ${placedToday} of ${profile.maxOrdersPerDay} today (New York date ${today})`,
      );
    }
    checks.push({ name: "daily", detail: `order ${placedToday + 1} of ${profile.maxOrdersPerDay} today` });

    // A click after its own cancel is a second try, not a double click; the automation keeps the whole window.
    const lastMs = this.book.lastPlacedMs(ticker, profile.source !== "auto");
    if (lastMs !== undefined && now - lastMs < limits.duplicateWindowSec * 1000) {
      const agoSec = Math.max(0, Math.round((now - lastMs) / 1000));
      throw new BridgeError(
        409,
        "duplicate",
        `duplicate: ${ticker} was ordered ${agoSec}s ago (the window is ${limits.duplicateWindowSec}s)`,
      );
    }
    checks.push({ name: "duplicate", detail: `no order for ${ticker} in the last ${limits.duplicateWindowSec}s` });

    const contract = await this.resolveContract(ticker);
    checks.push({
      name: "contract",
      detail: `conid ${contract.conid}${contract.primaryExch === null ? "" : ` on ${contract.primaryExch}`}`,
    });

    let ask: number | null = null;
    let priceNote: string | null = null;
    let alertPrice = request.alertPrice;
    let limitPrice = request.limitPrice;
    if (limitEntry && request.emaLen !== null) {
      // Quick EMA resting limit: fetch live candles from TWS, compute the exact (or Fast Projected) EMA, and optionally check live ask.
      const { ema, rawEma, bars } = await this.readEma(ticker, contract, now, request.emaTf, request.emaLen, request.projectEma);
      limitPrice = ema;
      const emaLabel = request.projectEma
        ? `${request.emaTf} Proj EMA ${request.emaLen} = ${formatPrice(ema)} (EMA ${formatPrice(rawEma)}, ${bars} bars)`
        : `${request.emaTf} EMA ${request.emaLen} = ${formatPrice(ema)} (${bars} bars)`;
      checks.push({
        name: "ema",
        detail: emaLabel,
      });
      priceNote = emaLabel;
      if (orderCfg.entryLimitMaxBelowPct > 0) {
        try {
          ask = await this.readQuote("ask", ticker, this.ibContract(contract));
        } catch (err) {
          if (!(err instanceof BridgeError) || err.code !== "no_ask") throw err;
          priceNote += "; no live ask from TWS: below-level guard skipped";
        }
      }
      alertPrice = ask ?? ema;
    } else if (limitEntry && request.quick && request.limitPrice !== null) {
      // Custom quick limit at an exact chart price (no offset added unless ema_offset_pct).
      priceNote = `custom price ${formatPrice(request.limitPrice)}`;
      if (orderCfg.entryLimitMaxBelowPct > 0) {
        try {
          ask = await this.readQuote("ask", ticker, this.ibContract(contract));
        } catch (err) {
          if (!(err instanceof BridgeError) || err.code !== "no_ask") throw err;
          priceNote += "; no live ask from TWS: below-level guard skipped";
        }
      }
      alertPrice = ask ?? request.limitPrice;
    } else if (alertPrice === null) {
      // A quick order: no alert stands behind it, so the live ask is the price it starts from, for
      // a buy now and for a stop entry alike (the trigger is then `entryStopPct` over that ask).
      // No ask, no order: there is nothing to fall back to.
      const live = await this.readQuote("ask", ticker, this.ibContract(contract));
      alertPrice = live;
      priceNote = `no alert behind it: priced from the live ask ${formatPrice(live)}`;
      if (!stopEntry) {
        ask = live;
        if (request.maxSpreadPct !== null && request.maxSpreadPct > 0) {
          let bid: number;
          try {
            bid = await this.readQuote("bid", ticker, this.ibContract(contract));
          } catch (err) {
            if (err instanceof BridgeError && err.code === "no_bid") {
              throw new BridgeError(
                422,
                "wide_spread",
                `no live bid for ${ticker} to verify spread <= ${formatPct(request.maxSpreadPct)}: refusing instant buy`,
              );
            }
            throw err;
          }
          const spreadPct = live > 0 ? ((live - bid) / live) * 100 : 100;
          if (spreadPct > request.maxSpreadPct + 1e-9) {
            throw new BridgeError(
              422,
              "wide_spread",
              `live spread on ${ticker} is ${spreadPct.toFixed(1)}% (bid ${formatPrice(bid)} / ask ${formatPrice(live)}), ` +
                `above max ${formatPct(request.maxSpreadPct)}: refusing instant buy`,
            );
          }
          checks.push({
            name: "spread",
            detail: `spread ${spreadPct.toFixed(2)}% (bid ${formatPrice(bid)} / ask ${formatPrice(live)}) <= ${formatPct(request.maxSpreadPct)}`,
          });
        }
      }
    } else if (limitEntry && orderCfg.entryLimitMaxBelowPct > 0) {
      // Anti-knife crash guard: check TWS's live ask so we don't rest a limit far above a broken level.
      // Missing live quote doesn't block placing the resting limit — only an ask clearly below the level does.
      try {
        ask = await this.readQuote("ask", ticker, this.ibContract(contract));
      } catch (err) {
        if (!(err instanceof BridgeError) || err.code !== "no_ask") throw err;
        priceNote = "no live ask from TWS: below-level guard skipped";
      }
    } else if (!stopEntry && !limitEntry && orderCfg.priceFrom === "ask") {
      // A stop entry reads no ask: its prices come from the alert alone.
      try {
        ask = await this.readQuote("ask", ticker, this.ibContract(contract));
      } catch (err) {
        // No live ask (none in time, or TWS refused the snapshot): with `askFallback: "alert"`
        // the buy is priced from the alert instead, and says so. Anything else stops the order.
        if (!(err instanceof BridgeError) || err.code !== "no_ask" || orderCfg.askFallback !== "alert") throw err;
        priceNote =
          err.status === 504
            ? `no live ask from TWS in ${this.askTimeoutMs} ms: priced from the alert`
            : `${err.message}: priced from the alert`;
      }
    }

    // A quick buy now: the live ask plus its own offset, and no "past the alert" to measure: the ask is where it starts.
    const basePricing =
      asked.quick && !stopEntry && !limitEntry && ask !== null
        ? this.quickPricing()
        : ask === null
          ? { ...orderCfg, priceFrom: "alert" as const }
          : orderCfg;
    const customQuickLevel = limitEntry && request.quick && request.emaLen === null && request.limitPrice !== null;
    const pricing: OrderConfig = {
      ...basePricing,
      ...(request.amountUsd !== null ? { amountUsd: request.amountUsd } : {}),
      ...(request.limitOffsetPct !== null ? { limitOffsetPct: request.limitOffsetPct } : {}),
      ...(customQuickLevel ? { entryLimitOffsetPct: 0 } : {}),
      ...(request.emaOffsetPct !== null ? { entryLimitOffsetPct: request.emaOffsetPct } : {}),
      ...(request.takeProfitPct !== null ? { takeProfitPct: request.takeProfitPct } : {}),
      ...(request.stopPct !== null ? { stopPct: request.stopPct } : {}),
    };
    const plan = planOrder(pricing, {
      qty: request.qty,
      alertPrice,
      alertStop: request.alertStop,
      ask,
      entry: request.entry,
      limitPrice,
      exitsFrom: "limit",
      baseCap: null,
    });
    if (limitEntry && orderCfg.entryLimitMaxBelowPct > 0) {
      if (ask !== null) {
        const belowPct = ((plan.limit - ask) / plan.limit) * 100;
        if (belowPct > orderCfg.entryLimitMaxBelowPct + 1e-9) {
          throw new BridgeError(
            422,
            "below_level",
            `live ask ${formatPrice(ask)} is already ${belowPct.toFixed(1)}% below the limit ${formatPrice(plan.limit)} ` +
              `(max ${formatPct(orderCfg.entryLimitMaxBelowPct)}): level broken — refusing to catch a falling knife`,
          );
        }
        checks.push({
          name: "level_guard",
          detail:
            belowPct > 0
              ? `ask ${formatPrice(ask)} is ${belowPct.toFixed(1)}% below limit ${formatPrice(plan.limit)} (max ${formatPct(orderCfg.entryLimitMaxBelowPct)})`
              : `ask ${formatPrice(ask)} is ${Math.abs(belowPct).toFixed(1)}% above limit ${formatPrice(plan.limit)}`,
        });
      } else {
        checks.push({ name: "level_guard", detail: "no live ask from TWS: below-level guard skipped" });
      }
    }
    if (sizedInUsd) {
      const amount = `${formatUsd(effectiveAmountUsd)} at ${formatPrice(plan.limit)}`;
      if (plan.qty > limits.maxShares) {
        throw new BridgeError(
          422,
          "too_many_shares",
          `${amount} is ${plan.qty.toLocaleString("en-US")} shares, above maxShares (${limits.maxShares})`,
        );
      }
      checks.splice(sharesCheckAt, 0, {
        name: "shares",
        detail: `${plan.qty} of ${limits.maxShares} allowed (${amount})`,
      });
    }
    if (plan.trigger !== null && goodUntilMs !== null) {
      checks.push({
        name: "trigger",
        detail:
          `${formatPrice(plan.trigger)} = the ${asked.alertPrice === null ? "live ask" : "alert's price"} ${formatPrice(plan.basePrice)} + ${orderCfg.entryStopPct}%; ` +
          `the buy waits for it until ${nyTime(goodUntilMs)} New York (${orderCfg.entryValidSec} s)`,
      });
      checks.push({
        name: "limit",
        detail:
          `${formatPrice(plan.limit)} = the trigger + ${orderCfg.entryStopLimitPct}%, rounded up; ` +
          `${plan.chasePct.toFixed(1)}% past the alert. maxChasePct does not apply to a stop entry: ` +
          "its distance from the alert is entryStopPct + entryStopLimitPct",
      });
    } else if (plan.entry === "limit" && goodUntilMs !== null) {
      checks.push({
        name: "limit",
        detail:
          `${formatPrice(plan.limit)} = the level ${formatPrice(plan.basePrice)} + ${pricing.entryLimitOffsetPct}%` +
          `; ${plan.chasePct.toFixed(1)}% vs alert ${formatPrice(alertPrice)}` +
          (priceNote === null ? "" : ` (${priceNote})`) +
          `; it waits until ${nyTime(goodUntilMs)} New York (${limitWaitSec} s), then IB cancels it if nothing has filled`,
      });
    } else {
      checks.push({
        name: "limit",
        detail:
          `${formatPrice(plan.limit)} = the ${plan.capped ? "line" : plan.priceFrom === "ask" ? "ask" : "alert's price"} ` +
          `${formatPrice(plan.basePrice)} + ${pricing.limitOffsetPct}%` +
          (Number.isFinite(pricing.maxChasePct) ? `; ${plan.chasePct.toFixed(1)}% past the alert (max ${pricing.maxChasePct}%)` : "") +
          (priceNote === null ? "" : ` (${priceNote})`) +
          (goodUntilMs === null ? "" : `; it waits until ${nyTime(goodUntilMs)} New York (${orderCfg.entryValidSec} s), then IB cancels it if nothing has filled`),
      });
    }
    checks.push({
      name: "take_profit",
      detail:
        plan.takeProfit === null
          ? "none (takeProfitPct is 0)"
          : `${formatPrice(plan.takeProfit)}, ${pricing.takeProfitPct}% above the ${exitsWord(plan)}`,
    });
    checks.push({ name: "stop", detail: this.describeStop(plan, pricing) });

    if (plan.notional > limits.maxNotionalUsd + 1e-9) {
      throw new BridgeError(
        422,
        "too_large",
        `the order is $${plan.notional.toFixed(2)} (${plan.qty} × ${formatPrice(plan.limit)}` +
          `${sizedInUsd ? `, sized from ${formatUsd(effectiveAmountUsd)}` : ""}), ` +
          `above maxNotionalUsd ($${limits.maxNotionalUsd})`,
      );
    }
    checks.push({ name: "notional", detail: `$${plan.notional.toFixed(2)} of $${limits.maxNotionalUsd} allowed` });

    return { request: { ...request, alertPrice, limitPrice }, plan, contract, checks, priceNote, goodUntilMs, ask };
  }

  /** Fetches live TWS candles (extended hours included) and computes the current (or Fast Projected) EMA. */
  private async readEma(
    ticker: string,
    contract: ResolvedContract,
    nowMs: number,
    tf: EmaTimeframe,
    len: number,
    project = false,
  ): Promise<{ ema: number; rawEma: number; bars: number; lastClose: number }> {
    const duration = emaHistoryDuration(tf, len);
    const barSize = EMA_TF_BAR_SIZE[tf];
    let bars: Candle[];
    try {
      bars = await this.link.candles(this.ibContract(contract), nowMs, duration, this.emaCandlesTimeoutMs, barSize);
    } catch (err) {
      if (err instanceof TwsRequestError) {
        throw new BridgeError(502, "no_ema", `TWS gave no ${tf} candles for ${ticker}: ${err.message} (code ${err.code})`);
      }
      throw this.linkError(err, ticker);
    }
    const inWindow = bars.filter((bar) => bar.t * 1000 <= nowMs);
    const minBars = project ? len + 2 : len;
    // Match TradingView's ETH chart for intraday timeframes: keep only Mon–Fri 04:00–20:00 New York
    // bars (excludes IBKR overnight ATS bars 20:00–04:00 ET that can pull premarket EMAs way off TV)
    // and drop zero-trade carry-forward filler bars (`v === 0 && n === 0`). Daily (`1d`) bars have
    // no intraday session split so every returned trading day is kept directly.
    const sessionBars = tf === "1d" ? inWindow : inWindow.filter((bar) => isNyEthSession(bar.t * 1000));
    const traded = sessionBars.filter((bar) => bar.v > 0 || bar.n > 0);
    const usable = traded.length >= minBars ? traded : sessionBars;
    const rawEma = computeEma(
      usable.map((bar) => bar.c),
      len,
    );
    const lastClose = usable.length > 0 ? usable[usable.length - 1]!.c : 0;
    const tfKind = tf === "1d" ? "daily" : `${tf} ETH`;
    if (rawEma === null) {
      throw new BridgeError(
        422,
        "no_ema",
        `TWS returned ${usable.length} ${tfKind} candle${usable.length === 1 ? "" : "s"} for ${ticker}: need at least ${len} to compute EMA ${len}`,
      );
    }
    if (!project) return { ema: rawEma, rawEma, bars: usable.length, lastClose };
    const proj = computeProjectedEma(usable, len, Math.floor(nowMs / 1000), EMA_TF_SECONDS[tf]);
    if (proj === null) {
      throw new BridgeError(
        422,
        "no_ema",
        `TWS returned ${usable.length} ${tfKind} candle${usable.length === 1 ? "" : "s"} for ${ticker}: need at least ${len + 2} to compute Projected EMA ${len}`,
      );
    }
    return { ema: proj.projected, rawEma, bars: usable.length, lastClose };
  }

  /** The click settings as a quick order is priced by them: its own offset over the ask, and no cap against an alert's price. */
  private quickPricing(): OrderConfig {
    const order = this.config.order;
    return { ...order, priceFrom: "ask", limitOffsetPct: order.quickLimitOffsetPct, maxChasePct: Number.POSITIVE_INFINITY };
  }

  /**
   * One snapshot of TWS's live ask or bid for a contract. No price in time, or TWS refusing the
   * snapshot, is `no_ask` / `no_bid`: the caller decides whether that stops it.
   */
  private async readQuote(side: "ask" | "bid", ticker: string, contract: Contract): Promise<number> {
    const code = side === "ask" ? "no_ask" : "no_bid";
    let read: { price: number; first: number; ticks: number } | null;
    const started = Date.now();
    try {
      // Not TWS's first answer, which is the price it kept from the last time: the last one heard in the settle time.
      read = await this.link.freshQuote(contract, side, this.askTimeoutMs, this.quoteSettleMs);
    } catch (err) {
      if (err instanceof TwsRequestError) {
        throw new BridgeError(502, code, `TWS gave no ${side} for ${ticker}: ${err.message} (code ${err.code})`);
      }
      throw this.linkError(err, ticker);
    }
    if (read === null) {
      const issue = this.link.getMarketDataIssue();
      if (issue !== null) {
        const hint = side === "bid" ? "Reconnect/restart TWS or enter a manual @ $ sell limit" : "Reconnect/restart TWS";
        throw new BridgeError(
          504,
          code,
          `no ${side} for ${ticker} from TWS within ${this.askTimeoutMs} ms — TWS market data down (code ${issue.code}: ${issue.message}). ${hint}`,
        );
      }
      throw new BridgeError(504, code, `no ${side} for ${ticker} from TWS within ${this.askTimeoutMs} ms`);
    }
    // How far TWS's first answer stood from the one used, and how long the read took: what the settle time is tuned by.
    this.journal.write("quote_read", { ticker, side, price: read.price, first: read.first, ticks: read.ticks, ms: Date.now() - started });
    return read.price;
  }

  private describeStop(plan: OrderPlan, orderCfg: OrderConfig): string {
    const ignored = plan.alertStopIgnored === null ? "" : `; the alert's stop was not used: ${plan.alertStopIgnored}`;
    if (plan.stop === null || plan.stopLimit === null) return `none (stopPct is 0)${ignored}`;
    const prices = `${formatPrice(plan.stop)}, limit ${formatPrice(plan.stopLimit)}`;
    if (plan.stopFrom === "alert") return `${prices}: the alert's stop`;
    return `${prices}: ${orderCfg.stopPct}% under the ${exitsWord(plan)}${ignored}`;
  }

  // ------------------------------------------------------------- sending

  /**
   * Sends the bracket. There is no `await` in here: between the last checks and the last leg
   * nothing else runs, so the connection, the switches and the order ids cannot change under it.
   */
  private send(
    request: OrderRequest,
    plan: OrderPlan,
    contract: ResolvedContract,
    priceNote: string | null,
    profile: Profile = this.clickProfile(),
    eodExitAtOverride: string | null = null,
  ): OrderRecord {
    this.assertTradingOn();
    this.requireConnected();
    const orderCfg = profile.order;
    const now = this.clock();
    // A stop entry waits until this moment; IB cancels it then, and the bridge does nothing about it.
    // Worked out now, at the send: the checks before it took a moment (a contract lookup, a turn
    // in the line), and the automation's buy must not outlive its hour by that moment.
    const limitWaitSec = plan.entry === "limit" ? this.limitValidSec(orderCfg, request) : undefined;
    let goodUntilMs = plan.entry === "stop" || plan.entry === "limit" ? this.goodUntil(now, profile, plan.entry, limitWaitSec) : null;
    const resolvedEodAt =
      request.eodExit !== null
        ? (eodExitAtOverride ?? new Date(resolveEodExitAtMs(request.eodExit, now)).toISOString())
        : null;
    if (resolvedEodAt !== null && goodUntilMs !== null) {
      const maxBuyUntil = Math.floor((Date.parse(resolvedEodAt) - 60_000) / 1000) * 1000;
      if (maxBuyUntil - now < MIN_ENTRY_WAIT_MS) {
        throw new BridgeError(
          409,
          "window_closing",
          `less than 1 min left before EOD exit ${request.eodExit} ET: switch EOD to 19:50 ET or Off`,
        );
      }
      goodUntilMs = Math.min(goodUntilMs, maxBuyUntil);
    }
    if (goodUntilMs !== null) this.assertTimeToWait(now, goodUntilMs);
    let firstId: number;
    try {
      firstId = this.link.allocateOrderIds(3);
    } catch (err) {
      throw this.linkError(err, request.ticker);
    }
    const goodTillDate = goodUntilMs === null ? null : ibUtcDateTime(goodUntilMs);
    const legs = buildBracket(plan, firstId, orderCfg.outsideRth, goodTillDate);
    const takeProfitId = plan.takeProfit === null ? null : firstId + 1;
    const stopId = plan.stop === null ? null : firstId + 2;

    const record: OrderRecord = {
      order_id: firstId,
      ticker: request.ticker,
      conid: contract.conid,
      placed_at: new Date(now).toISOString(),
      source: profile.source,
      asked: {
        alert_price: request.alertPrice,
        alert_stop: request.alertStop,
        qty: request.qty,
        stage: request.stage,
        alert_at: request.alertAt,
        alert_id: request.alertId,
        quick: request.quick,
        ...(request.limitPrice !== null ? { limit_price: request.limitPrice } : {}),
      },
      sizing: plan.sizing,
      entry: plan.entry,
      sent: {
        qty: plan.qty,
        limit: plan.limit,
        trigger: plan.trigger,
        good_until: goodUntilMs === null ? null : new Date(goodUntilMs).toISOString(),
        take_profit: plan.takeProfit,
        take_profit_qty: plan.takeProfitQty,
        stop: plan.stop,
        stop_limit: plan.stopLimit,
        stop_own: false,
        take_profit_own: false,
        exit_oca: null,
        first_limit: plan.limit,
        first_take_profit: plan.takeProfit,
        first_stop: plan.stop,
        first_stop_limit: plan.stopLimit,
        price_from: plan.priceFrom,
        stop_from: plan.stopFrom,
        outside_rth: orderCfg.outsideRth,
        order_ids: { parent: firstId, take_profit: takeProfitId, stop: stopId },
      },
      chases: 0,
      status: "PendingSubmit",
      filled_qty: 0,
      avg_fill_price: null,
      slip_pct: null,
      held_qty: 0,
      legs: {
        take_profit:
          takeProfitId === null
            ? null
            : { order_id: takeProfitId, status: "PendingSubmit", filled_qty: 0, avg_fill_price: null },
        stop: stopId === null ? null : { order_id: stopId, status: "PendingSubmit", filled_qty: 0, avg_fill_price: null },
      },
      exit: null,
      loose_exit: false,
      watch: null,
      run: null,
      ...(request.eodExit !== null && resolvedEodAt !== null
        ? { eod_exit: request.eodExit, eod_exit_at: resolvedEodAt }
        : {}),
      ...(request.followEma && request.emaLen !== null && request.limitPrice !== null
        ? {
            follow: {
              active: true,
              ema_len: request.emaLen,
              ema_tf: request.emaTf,
              offset_pct: request.emaOffsetPct ?? orderCfg.entryLimitOffsetPct,
              take_profit_pct: request.takeProfitPct ?? orderCfg.takeProfitPct,
              stop_pct: request.stopPct ?? orderCfg.stopPct,
              ...(request.projectEma ? { project_ema: true } : {}),
              ema: request.limitPrice,
              moves: 0,
              last_checked_at: new Date(now).toISOString(),
              stopped_reason: null,
            },
          }
        : {}),
      error: null,
      // Set when the price did not come from where the config says (no live ask: from the alert).
      note: priceNote,
    };

    // The log line comes first: an order that cannot be written down is not sent. A stop entry's
    // line also has the time exactly as it goes to TWS.
    try {
      this.journal.writeOrThrow("order_placed", { ...record, ...(goodTillDate === null ? {} : { good_till_date: goodTillDate }) });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `the order was NOT sent: the log cannot be written (${errorMessage(err)})`);
    }
    this.book.add(record, now);

    let sent = 0;
    try {
      const ibContract = this.ibContract(contract);
      for (const leg of legs) {
        this.link.placeOrder(leg.orderId, ibContract, leg.order);
        sent += 1;
        this.lastSentMs.set(leg.orderId, now);
        // Each order's own quantity: the take-profit's can be a part of the position's.
        this.orderQty.set(leg.orderId, leg.order.totalQuantity ?? plan.qty);
      }
    } catch (err) {
      // Earlier legs carry transmit=false, so TWS holds them unsent; take them back out. The
      // cancel goes out also when no leg is known to have arrived: it costs nothing if none did.
      record.error = `sending failed after ${sent} of ${legs.length} legs: ${errorMessage(err)}`;
      this.journal.write("order_error", { order_id: firstId, ticker: record.ticker, message: record.error });
      this.cleanUp(record);
      // The leg that transmits the bracket is the last one. If it was never tried, nothing can
      // fill and TWS will not report on this buy: it is over now. If the failure was on that
      // last leg itself, TWS's answer to the cancel settles it instead.
      if (sent < legs.length - 1) this.markNotWorking(firstId);
      throw new BridgeError(502, "send_failed", `order ${firstId} for ${record.ticker} was not placed: ${record.error}`);
    }

    const buying =
      plan.trigger === null || goodUntilMs === null
        ? `${plan.entry === "limit" ? "limit buy" : "buy"} ${plan.qty} @ ${formatPrice(plan.limit)}${goodUntilMs === null ? "" : `, until ${nyTime(goodUntilMs)} New York`}`
        : `stop buy ${plan.qty}, trigger ${formatPrice(plan.trigger)}, limit ${formatPrice(plan.limit)}, ` +
          `until ${nyTime(goodUntilMs)} New York`;
    this.say(
      `${profile.source === "auto" ? "auto " : ""}order ${firstId} ${record.ticker}: ${buying}` +
        (plan.sizing.amount_usd === undefined ? "" : ` (${formatUsd(plan.sizing.amount_usd)})`) +
        (plan.takeProfit === null ? "" : `, take-profit ${formatPrice(plan.takeProfit)}`) +
        (plan.stop === null || plan.stopLimit === null
          ? ""
          : `, stop ${formatPrice(plan.stop)} / ${formatPrice(plan.stopLimit)}`) +
        (priceNote === null ? "" : ` (${priceNote})`),
    );
    if (record.follow?.active) this.startEmaFollow(record);
    return record;
  }

  // ----------------------------------------------------- auto-follow EMA (upward only)

  private startEmaFollow(record: OrderRecord): void {
    if (this.closed || !(this.emaFollowIntervalMs > 0)) return;
    const id = record.order_id;
    this.clearEmaFollowTimer(id);
    const timer = setInterval(() => {
      void this.tickEmaFollow(id);
    }, this.emaFollowIntervalMs);
    timer.unref();
    this.emaFollowTimers.set(id, timer);
  }

  private clearEmaFollowTimer(orderId: number): void {
    const timer = this.emaFollowTimers.get(orderId);
    if (timer !== undefined) {
      clearInterval(timer);
      this.emaFollowTimers.delete(orderId);
    }
  }

  private endEmaFollows(): void {
    for (const timer of this.emaFollowTimers.values()) clearInterval(timer);
    this.emaFollowTimers.clear();
  }

  private stopEmaFollow(orderId: number, reason: string | null): void {
    this.clearEmaFollowTimer(orderId);
    const record = this.book.get(orderId);
    if (record?.follow === undefined || record.follow === null || !record.follow.active) return;
    record.follow.active = false;
    if (reason !== null) record.follow.stopped_reason = reason;
    this.journal.write("ema_follow_stop", {
      order_id: orderId,
      ticker: record.ticker,
      moves: record.follow.moves,
      ...(reason === null ? {} : { reason }),
    });
    this.stateChanged();
  }

  private stopAllEmaFollows(reason: string): void {
    for (const orderId of [...this.emaFollowTimers.keys()]) {
      this.stopEmaFollow(orderId, reason);
    }
  }

  private async tickEmaFollow(orderId: number): Promise<void> {
    if (this.closed || this.emaFollowInFlight.has(orderId)) return;
    const initial = this.book.get(orderId);
    if (initial?.follow === undefined || initial.follow === null || !initial.follow.active) {
      this.clearEmaFollowTimer(orderId);
      return;
    }
    if (isDone(initial.status) || initial.status === "PendingCancel" || initial.filled_qty > 0) {
      this.stopEmaFollow(orderId, null);
      return;
    }
    if (!this.config.enabled || this.config.halted) {
      this.stopEmaFollow(orderId, "orders halted");
      return;
    }
    const nowBefore = this.clock();
    if (initial.sent.good_until !== null) {
      const untilMs = Date.parse(initial.sent.good_until);
      if (Number.isFinite(untilMs) && nowBefore >= untilMs - EXPIRY_CLOCK_SLACK_MS) {
        this.stopEmaFollow(orderId, null);
        return;
      }
    }
    if (!this.link.isReady() || this.link.isServerLinkLost()) return;
    const lastSent = this.lastSentMs.get(initial.sent.order_ids.parent);
    if (lastSent !== undefined && nowBefore - lastSent < CHANGE_SPACING_MS) return;

    this.emaFollowInFlight.add(orderId);
    try {
      await this.managed(async () => {
        const record = this.book.get(orderId);
        const follow = record?.follow;
        if (record === undefined || follow === undefined || follow === null || !follow.active) {
          this.clearEmaFollowTimer(orderId);
          return;
        }
        if (isDone(record.status) || record.status === "PendingCancel" || record.filled_qty > 0) {
          this.stopEmaFollow(orderId, null);
          return;
        }
        if (!this.config.enabled || this.config.halted) {
          this.stopEmaFollow(orderId, "orders halted");
          return;
        }
        if (!this.link.isReady() || this.link.isServerLinkLost()) return;

        let reading: { ema: number; rawEma: number; bars: number; lastClose: number };
        try {
          reading = await this.readEma(
            record.ticker,
            { conid: record.conid, symbol: record.ticker, primaryExch: null },
            this.clock(),
            follow.ema_tf,
            follow.ema_len,
            follow.project_ema === true,
          );
        } catch (err) {
          this.journal.write("ema_follow_skip", {
            order_id: orderId,
            ticker: record.ticker,
            reason: "no_ema",
            message: errorMessage(err),
          });
          return;
        }

        // Re-check every guard after awaiting TWS history: the buy may have filled, cancelled or halted.
        if (this.closed || !follow.active) return;
        if (isDone(record.status) || record.status === "PendingCancel" || record.filled_qty > 0) {
          this.stopEmaFollow(orderId, null);
          return;
        }
        if (!this.config.enabled || this.config.halted) {
          this.stopEmaFollow(orderId, "orders halted");
          return;
        }
        if (!this.link.isReady() || this.link.isServerLinkLost()) return;

        const now = this.clock();
        if (record.sent.good_until !== null) {
          const untilMs = Date.parse(record.sent.good_until);
          if (Number.isFinite(untilMs) && now >= untilMs - EXPIRY_CLOCK_SLACK_MS) {
            this.stopEmaFollow(orderId, null);
            return;
          }
        }

        follow.ema = reading.ema;
        follow.last_checked_at = new Date(now).toISOString();

        const newLimit = roundNearest(reading.ema * (1 + follow.offset_pct / 100));
        // Strictly upward ratchet with a minimum step (0.3%): never chase an EMA downward,
        // and skip tiny 1-cent wobbles on higher-priced stocks.
        const stepPct = ((newLimit - record.sent.limit) / record.sent.limit) * 100;
        if (!(newLimit > record.sent.limit + PRICE_EPS) || stepPct < EMA_FOLLOW_MIN_STEP_PCT - 1e-9) {
          this.stateChanged();
          return;
        }

        // Anti-knife guard using the latest candle close (zero extra TWS requests).
        const maxBelow = this.config.order.entryLimitMaxBelowPct;
        if (maxBelow > 0 && reading.lastClose > 0) {
          const belowPct = ((newLimit - reading.lastClose) / newLimit) * 100;
          if (belowPct > maxBelow + 1e-9) {
            this.journal.write("ema_follow_skip", {
              order_id: orderId,
              ticker: record.ticker,
              reason: "below_level",
              ema: reading.ema,
              limit: newLimit,
              last_close: reading.lastClose,
            });
            this.stateChanged();
            return;
          }
        }

        const { sent } = record;
        const ids = sent.order_ids;
        const qty = this.quantityFor(ids.parent, sent.qty);
        const notional = qty * newLimit;
        const maxNotional = this.config.limits.maxNotionalUsd;
        if (notional > maxNotional + 1e-9) {
          this.stopEmaFollow(orderId, `above maxNotionalUsd ($${maxNotional})`);
          return;
        }

        const before = { limit: sent.limit, take_profit: sent.take_profit, stop: sent.stop, stop_limit: sent.stop_limit };
        const newTakeProfit =
          sent.take_profit !== null && follow.take_profit_pct > 0
            ? roundNearest(newLimit * (1 + follow.take_profit_pct / 100))
            : sent.take_profit;
        if (newTakeProfit !== null && !(newTakeProfit > newLimit)) return;

        let newStop = sent.stop;
        let newStopLimit = sent.stop_limit;
        if (newStop !== null && sent.stop_from === "pct" && follow.stop_pct > 0) {
          newStop = roundDown(newLimit * (1 - follow.stop_pct / 100));
          newStopLimit = roundDown(newStop * (1 - this.config.order.stopLimitOffsetPct / 100));
        }
        if (newStop !== null && (!(newStop > 0) || !(newStop < newLimit))) return;
        if (newStop !== null && (newStopLimit === null || !(newStopLimit > 0) || newStopLimit > newStop)) return;

        interface Step {
          leg: LegName;
          orderId: number;
          order: Order;
          prices: PriceChange;
          back: PriceChange;
          expect: SentChange["expect"];
        }
        const outsideRth = sent.outside_rth;
        const steps: Step[] = [
          {
            leg: "parent",
            orderId: ids.parent,
            order: buyOrder(
              qty,
              newLimit,
              outsideRth,
              true,
              sent.good_until === null ? null : ibUtcDateTime(Date.parse(sent.good_until)),
            ),
            prices: { limit: newLimit },
            back: { limit: before.limit },
            expect: { lmtPrice: newLimit, auxPrice: null },
          },
        ];
        const takeProfit = record.legs.take_profit;
        if (
          ids.take_profit !== null &&
          takeProfit !== null &&
          !isDone(takeProfit.status) &&
          newTakeProfit !== null &&
          before.take_profit !== null &&
          differs(newTakeProfit, before.take_profit)
        ) {
          steps.push({
            leg: "take_profit",
            orderId: ids.take_profit,
            order: takeProfitOrder(
              this.quantityFor(ids.take_profit, sent.take_profit_qty ?? sent.qty),
              newTakeProfit,
              outsideRth,
              ids.parent,
              true,
            ),
            prices: { take_profit: newTakeProfit },
            back: { take_profit: before.take_profit },
            expect: { lmtPrice: newTakeProfit, auxPrice: null },
          });
        }
        const stop = record.legs.stop;
        if (
          ids.stop !== null &&
          stop !== null &&
          !isDone(stop.status) &&
          newStop !== null &&
          newStopLimit !== null &&
          before.stop !== null &&
          before.stop_limit !== null &&
          (differs(newStop, before.stop) || differs(newStopLimit, before.stop_limit))
        ) {
          steps.push({
            leg: "stop",
            orderId: ids.stop,
            order: stopOrder(this.quantityFor(ids.stop, sent.qty), newStop, newStopLimit, outsideRth, ids.parent, true),
            prices: { stop: newStop, stop_limit: newStopLimit },
            back: { stop: before.stop, stop_limit: before.stop_limit },
            expect: { lmtPrice: newStopLimit, auxPrice: newStop },
          });
        }

        const moves = follow.moves + 1;
        const intended: PriceChange = {};
        for (const step of steps) Object.assign(intended, step.prices);
        try {
          this.journal.writeOrThrow("ema_follow_move", {
            order_id: orderId,
            ticker: record.ticker,
            ema: reading.ema,
            ema_len: follow.ema_len,
            ema_tf: follow.ema_tf,
            moves,
            legs: steps.map((s) => s.leg),
            from: before,
            prices: intended,
          });
        } catch (err) {
          this.journal.write("internal_error", { where: "ema follow log", order_id: orderId, message: errorMessage(err) });
          return;
        }

        const contract = this.contractOf(record);
        const moved: Step[] = [];
        for (const step of steps) {
          try {
            this.link.modifyOrder(step.orderId, contract, step.order);
          } catch (err) {
            this.journal.write("ema_follow_skip", {
              order_id: orderId,
              ticker: record.ticker,
              reason: "send_failed",
              message: errorMessage(err),
              moved: moved.map((s) => s.leg),
            });
            return;
          }
          this.book.setPrices(orderId, step.prices);
          this.lastSentMs.set(step.orderId, now);
          this.sentChanges.set(step.orderId, {
            what: "ema_follow",
            atMs: now,
            expect: step.expect,
            fresh: false,
            back: step.back,
            refused: null,
          });
          moved.push(step);
        }
        follow.moves = moves;
        this.say(
          `follow ${orderId} ${record.ticker}: ${follow.ema_tf} ${follow.project_ema ? "Proj " : ""}EMA ${follow.ema_len} → ${formatPrice(reading.ema)}, ` +
            `limit ${formatPrice(before.limit)} → ${formatPrice(newLimit)}` +
            (newTakeProfit === null ? "" : `, TP ${formatPrice(newTakeProfit)}`) +
            (newStop === null ? "" : `, stop ${formatPrice(newStop)}`),
        );
        this.stateChanged();
      });
    } finally {
      this.emaFollowInFlight.delete(orderId);
    }
  }

  // ----------------------------------------------------- chase and sell
  //
  // Both act on an order already in TWS, on a click, and each sends what it sends once. A change
  // to an order is TWS's own way of changing one: the whole order again under its id, with the
  // new price. What the book says after it is what was sent; when TWS refuses a change the book
  // goes back, and when TWS reports an order itself the book follows TWS.

  /** `/chase` and `/sell` one at a time: two clicks never work on the same order at once. */
  private managed<T>(task: () => Promise<T>): Promise<T> {
    const run = this.managing.then(task, task);
    this.managing = run.catch(() => undefined);
    return run;
  }

  private todaysOrder(orderId: number): OrderRecord {
    const record = this.book.getOn(nyDate(this.clock()), orderId);
    if (record === undefined) {
      throw new BridgeError(404, "unknown_order", `order ${orderId} is not a buy order this bridge placed today`);
    }
    return record;
  }

  /** Any buy placed today, or any still-live position/order carried from an earlier day. */
  private manageableOrder(orderId: number): OrderRecord {
    const today = nyDate(this.clock());
    const record = this.book.getOn(today, orderId);
    if (record !== undefined) return record;
    const carried = this.book.get(orderId);
    if (carried !== undefined && isLiveOrder(carried)) return carried;
    throw new BridgeError(
      404,
      "unknown_order",
      `order ${orderId} is not a buy order this bridge placed today or an open position from an earlier day`,
    );
  }

  /** The contract of an order on the book, as it was sent with the order. */
  private contractOf(record: OrderRecord): Contract {
    // TWS writes a class share with a space where the tape uses a dot.
    const contract: Contract = { symbol: record.ticker.replaceAll(".", " "), secType: SecType.STK, exchange: "SMART", currency: "USD" };
    if (record.conid > 0) contract.conId = record.conid;
    return contract;
  }

  /**
   * The quantity to send with a change to an order: the book's, and never more than TWS last
   * said the order has (it may have been made smaller by hand in TWS).
   */
  private quantityFor(orderId: number, bookQty: number): number {
    return Math.min(bookQty, this.orderQty.get(orderId) ?? bookQty);
  }

  /** Two changes to one TWS order too close together: the second would reach TWS while it still works on the first. */
  private assertSpacing(record: OrderRecord, orderIds: Array<number | null>): void {
    const now = this.clock();
    for (const orderId of orderIds) {
      const last = orderId === null ? undefined : this.lastSentMs.get(orderId);
      if (last === undefined) continue;
      const ago = now - last;
      if (ago >= 0 && ago < CHANGE_SPACING_MS) {
        throw new BridgeError(
          409,
          "too_soon",
          `order ${record.order_id} was changed ${Math.round(ago)} ms ago: changes to one order are kept ${CHANGE_SPACING_MS} ms apart`,
        );
      }
    }
  }

  /** Every rail of a chase that needs no word from TWS. Asked before the ask is read and again after. */
  private assertChaseable(record: OrderRecord): void {
    const max = this.config.order.maxChases;
    const id = record.order_id;
    // A stop entry's buy is a stop-limit: a chase would send a limit buy in its place. One that is
    // over (filled or ended) is refused below as any buy is.
    const buyOver = record.status === "Filled" || record.sent.qty - record.filled_qty <= 0 || isDone(record.status);
    if (record.entry === "stop" && !buyOver) {
      const trigger = record.sent.trigger === null ? "its trigger" : formatPrice(record.sent.trigger);
      throw new BridgeError(
        409,
        "not_chaseable",
        record.filled_qty > 0
          ? `order ${id} is a stop entry (trigger ${trigger}) and has part-filled: it cannot be chased`
          : `this buy waits for ${trigger}: cancel it and buy now instead`,
      );
    }
    if (record.entry === "limit" && !buyOver) {
      const level = formatPrice(record.sent.limit);
      throw new BridgeError(
        409,
        "not_chaseable",
        record.filled_qty > 0
          ? `order ${id} is a resting limit entry (${level}) and has part-filled: it cannot be chased`
          : `this resting limit waits at ${level}: cancel it and buy now instead`,
      );
    }
    if (max === 0) {
      throw new BridgeError(409, "chase_limit", "chasing is switched off: order.maxChases is 0 in config.json");
    }
    this.assertTradingOn();
    this.assertOnline();
    this.assertAccount();

    if (record.status === "Filled" || record.sent.qty - record.filled_qty <= 0) {
      throw new BridgeError(409, "already_filled", `order ${id} has filled: there is nothing left to chase`);
    }
    if (isDone(record.status)) {
      throw new BridgeError(409, "already_done", `order ${id} is already ${record.status}`);
    }
    if (record.status === "PendingCancel" || this.cleanedUp.has(id)) {
      throw new BridgeError(409, "already_done", `order ${id} is being cancelled`);
    }
    if (record.chases >= max) {
      throw new BridgeError(
        409,
        "chase_limit",
        `order ${id} has been chased ${record.chases} ${record.chases === 1 ? "time" : "times"} (order.maxChases is ${max})`,
      );
    }
    const ids = record.sent.order_ids;
    this.assertSpacing(record, [ids.parent, ids.take_profit, ids.stop]);
  }

  /**
   * Sends a chase: up to three changes, the buy first, then the take-profit, then the stop. There
   * is no `await` in here.
   *
   * The buy goes first because its price is what the click is for, and because of what a failure
   * part-way leaves behind: the buy at its new limit with an exit still at its old, lower price.
   * That is a bracket with a wider stop or a nearer target than intended, never a stop above the
   * buy. If a message cannot be sent, the ones before it stay sent, the ones after it are not
   * tried, and the book holds exactly that. A change TWS refuses later is put back on the book
   * when TWS says so (`onOrderMessage`). Nothing is sent a second time and nothing is moved back
   * on its own.
   */
  private sendChase(record: OrderRecord, contract: Contract, ask: number): SentChange {
    // A quick order has no alert its buy could run past: its chase goes to the live ask plus its
    // own offset, however far that is from where it started (the operator, 2026-12-11, with 25
    // chases of a running stock refused: "I need to buy it if I'm trying to do so"). What holds it
    // is the dollars an order may be for.
    const cfg = record.asked.quick ? this.quickPricing() : this.config.order;
    const { sent } = record;
    const ids = sent.order_ids;
    const id = record.order_id;
    const before = { limit: sent.limit, take_profit: sent.take_profit, stop: sent.stop, stop_limit: sent.stop_limit };
    const plan = planChase(cfg, {
      ask,
      alertPrice: record.asked.alert_price,
      current: { limit: sent.limit, takeProfit: sent.take_profit, stop: sent.stop, stopLimit: sent.stop_limit },
      stopFrom: sent.stop_from,
    });
    // A quick order's chase has no cap against an alert, so the dollars are its limit: the buy
    // keeps its shares, and at a price that has run they cost more. Refused before anything is sent.
    if (record.asked.quick) {
      const chaseQty = this.quantityFor(ids.parent, sent.qty);
      const notional = chaseQty * plan.limit;
      const maxNotional = this.config.limits.maxNotionalUsd;
      if (notional > maxNotional + 1e-9) {
        throw new BridgeError(
          422,
          "too_large",
          `the chase would make the buy $${notional.toFixed(2)} (${chaseQty} × ${formatPrice(plan.limit)}), ` +
            `above maxNotionalUsd ($${maxNotional}). Cancel it and buy again`,
        );
      }
    }

    // The messages, in the order they go out. An exit that has ended in TWS is left alone.
    interface Step {
      leg: LegName;
      orderId: number;
      order: Order;
      prices: PriceChange;
      back: PriceChange;
      expect: SentChange["expect"];
    }
    const outsideRth = sent.outside_rth;
    const steps: Step[] = [
      {
        leg: "parent",
        orderId: ids.parent,
        // A buy with an end of its own (the BK channel's) keeps it: a change is the whole order again.
        order: buyOrder(
          this.quantityFor(ids.parent, sent.qty),
          plan.limit,
          outsideRth,
          true,
          sent.good_until === null ? null : ibUtcDateTime(Date.parse(sent.good_until)),
        ),
        prices: { limit: plan.limit },
        back: { limit: before.limit },
        expect: { lmtPrice: plan.limit, auxPrice: null },
      },
    ];
    const takeProfit = record.legs.take_profit;
    if (
      ids.take_profit !== null &&
      takeProfit !== null &&
      !isDone(takeProfit.status) &&
      plan.takeProfit !== null &&
      before.take_profit !== null &&
      differs(plan.takeProfit, before.take_profit)
    ) {
      steps.push({
        leg: "take_profit",
        orderId: ids.take_profit,
        order: takeProfitOrder(this.quantityFor(ids.take_profit, sent.take_profit_qty ?? sent.qty), plan.takeProfit, outsideRth, ids.parent, true),
        prices: { take_profit: plan.takeProfit },
        back: { take_profit: before.take_profit },
        expect: { lmtPrice: plan.takeProfit, auxPrice: null },
      });
    }
    const stop = record.legs.stop;
    if (
      ids.stop !== null &&
      stop !== null &&
      !isDone(stop.status) &&
      plan.stop !== null &&
      plan.stopLimit !== null &&
      before.stop !== null &&
      before.stop_limit !== null &&
      (differs(plan.stop, before.stop) || differs(plan.stopLimit, before.stop_limit))
    ) {
      steps.push({
        leg: "stop",
        orderId: ids.stop,
        order: stopOrder(this.quantityFor(ids.stop, sent.qty), plan.stop, plan.stopLimit, outsideRth, ids.parent, true),
        prices: { stop: plan.stop, stop_limit: plan.stopLimit },
        back: { stop: before.stop, stop_limit: before.stop_limit },
        expect: { lmtPrice: plan.stopLimit, auxPrice: plan.stop },
      });
    }

    // The log line comes first, as for an order: a change that cannot be written down is not sent.
    const chases = record.chases + 1;
    const intended: PriceChange = {};
    for (const step of steps) Object.assign(intended, step.prices);
    try {
      this.journal.writeOrThrow("chase", {
        order_id: id,
        ticker: record.ticker,
        ask,
        alert_price: record.asked.alert_price,
        chase_pct: Math.round(plan.chasePct * 100) / 100,
        chases,
        legs: steps.map((step) => step.leg),
        from: before,
        prices: intended,
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `order ${id} was NOT changed: the log cannot be written (${errorMessage(err)})`);
    }
    record.chases = chases;

    const now = this.clock();
    const moved: Step[] = [];
    let buyChange: SentChange | null = null;
    for (const step of steps) {
      try {
        this.link.modifyOrder(step.orderId, contract, step.order);
      } catch (err) {
        // Nothing went out at all: the click did not happen for TWS, and is not counted.
        if (moved.length === 0) record.chases = chases - 1;
        const left = steps.slice(moved.length).map((s) => `the ${LEG_WORDS[s.leg]} stays at ${this.describeLeg(record, s.leg)}`);
        const message =
          (moved.length === 0
            ? `order ${id} for ${record.ticker} was not changed`
            : `order ${id} for ${record.ticker}: ${moved.map((s) => `the ${LEG_WORDS[s.leg]} moved to ${this.describeLeg(record, s.leg)}`).join(", ")}, then sending failed`) +
          ` (${errorMessage(err)}): ${left.join(", ")}`;
        if (moved.length > 0) record.error = `chase: ${message}`;
        this.journal.write("chase_failed", {
          order_id: id,
          ticker: record.ticker,
          message,
          chases: record.chases,
          prices: this.pricesOf(record),
          ...(moved.length > 0 ? { error: record.error } : {}),
        });
        throw new BridgeError(502, "send_failed", message);
      }
      this.book.setPrices(id, step.prices);
      this.lastSentMs.set(step.orderId, now);
      this.orderQty.set(step.orderId, step.order.totalQuantity ?? sent.qty);
      const change: SentChange = { what: "chase", atMs: now, expect: step.expect, fresh: false, back: step.back, refused: null };
      this.sentChanges.set(step.orderId, change);
      if (step.leg === "parent") buyChange = change;
      moved.push(step);
    }

    this.say(
      `chase ${id} ${record.ticker}: buy limit ${formatPrice(before.limit)} → ${formatPrice(plan.limit)} ` +
        `(ask ${formatPrice(ask)}, ${plan.chasePct.toFixed(1)}% past the alert, chase ${chases} of ${cfg.maxChases})`,
    );
    // The buy is always the first step, and the loop either sent it or threw.
    if (buyChange === null) throw new BridgeError(500, "internal", "the chase sent nothing");
    return buyChange;
  }

  /** The current prices of a bracket, for a log line that carries the state it left behind. */
  private pricesOf(record: OrderRecord): PriceChange {
    const { sent } = record;
    const prices: PriceChange = { limit: sent.limit };
    if (sent.take_profit !== null) prices.take_profit = sent.take_profit;
    if (sent.stop !== null) prices.stop = sent.stop;
    if (sent.stop_limit !== null) prices.stop_limit = sent.stop_limit;
    return prices;
  }

  private describeLeg(record: OrderRecord, leg: LegName): string {
    const { sent } = record;
    if (leg === "parent") return formatPrice(sent.limit);
    if (leg === "take_profit") return sent.take_profit === null ? "none" : formatPrice(sent.take_profit);
    return sent.stop === null || sent.stop_limit === null ? "none" : `${formatPrice(sent.stop)} / ${formatPrice(sent.stop_limit)}`;
  }

  /** Waits (at most `ackWaitMs`) for TWS's first word about an order the bridge just changed or placed. */
  private waitForWord(orderId: number, change: SentChange): Promise<void> {
    if (this.ackWaitMs <= 0 || change.refused !== null || !this.awaitsAnswer(orderId)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        if (this.wordWaiters.get(orderId) === done) this.wordWaiters.delete(orderId);
        resolve();
      };
      const timer = setTimeout(done, this.ackWaitMs);
      this.wordWaiters.set(orderId, done);
    });
  }

  /**
   * TWS said something about this order. Whoever waits for its answer to a change has it when
   * the change is no longer open (TWS reported the order with it, or refused it), or when the
   * order has ended. A status that only repeats itself in between is not an answer.
   */
  private heard(orderId: number): void {
    const waiting = this.wordWaiters.get(orderId);
    if (waiting !== undefined && !this.awaitsAnswer(orderId)) waiting();
  }

  /** Is a change the bridge sent to this order still open, on an order that is still alive? */
  private awaitsAnswer(orderId: number): boolean {
    const ref = this.book.findLeg(orderId);
    return this.sentChanges.has(orderId) && ref !== undefined && !isDone(ref.state.status);
  }

  /**
   * Waits until `condition` holds, for at most `timeoutMs`: it is asked again each time TWS
   * reports on an order. Resolves with whether it holds. Ends early when TWS goes away.
   */
  private waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    if (condition()) return Promise.resolve(true);
    if (timeoutMs <= 0 || this.closed || !this.link.isReady()) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.stateWaiters.delete(check);
        resolve(condition());
      };
      const check = (): void => {
        if (condition() || this.closed || !this.link.isReady()) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.stateWaiters.add(check);
    });
  }

  private stateChanged(): void {
    for (const check of [...this.stateWaiters]) check();
  }

  /** Sends the cancel of a buy and marks it as asked for; TWS's own word on it comes later. */
  private cancelBuy(record: OrderRecord, forSell: boolean, why: string | null = null): void {
    const orderId = record.order_id;
    try {
      this.cancelAtTws(orderId);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    this.book.markCancelAsked(orderId);
    this.journal.write("cancel", {
      order_id: orderId,
      ticker: record.ticker,
      ...(forSell ? { for: "sell" } : {}),
      // A cancel nobody clicked (the automation's waiting buys, at a halt or its switch): why.
      ...(why === null ? {} : { why }),
    });
    this.onOrderStatus({
      orderId,
      status: "PendingCancel",
      filled: record.filled_qty,
      remaining: 0,
      avgFillPrice: record.avg_fill_price ?? 0,
    });
  }

  /** The rails of a sell. A halt and `enabled: false` are not among them: getting out stays possible. */
  private assertSellable(record: OrderRecord): void {
    this.assertOnline();
    this.assertAccount();
    const id = record.order_id;
    if (record.filled_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${id} has bought nothing: there is nothing to sell`);
    }
    if (record.held_qty <= 0) {
      throw new BridgeError(
        409,
        "nothing_to_sell",
        `nothing of order ${id} is still held: the ${record.filled_qty} shares it bought have been sold`,
      );
    }
  }

  /**
   * What a sell does next, from where the order stands. Asked again after every wait.
   *
   * A sell of everything goes through the take-profit order only when that order is for at least
   * what is held. The automation's take-profit is for a part of the position: moving it would
   * sell that part and leave the rest waiting behind it, with a stop still working for all of it.
   * So such a take-profit is taken out first ("cancel_target"), then the stop, and one sell order
   * for everything held goes in.
   */
  private sellStep(record: OrderRecord, scope: SellScope = "all"): SellStep {
    const { take_profit: takeProfit, stop } = record.legs;
    const takeProfitId = record.sent.order_ids.take_profit;
    const targetWorking = takeProfit !== null && takeProfitId !== null && !isDone(takeProfit.status);
    // What the take-profit order can still sell: its own size, less what it has sold.
    const targetLeft = targetWorking
      ? this.quantityFor(takeProfitId, record.sent.take_profit_qty ?? record.sent.qty) - takeProfit.filled_qty
      : 0;
    // A take-profit that is being cancelled can carry no sell: TWS refuses a change to it ("Cannot
    // modify a filled order"). It is going with the stop the bridge took out for this very sell
    // (the bracket's two exits are one group; 2026-12-07, LVWR: TWS confirmed the stop a hundredth
    // of a second before the take-profit, the sell was sent through the take-profit, refused, and
    // went out two seconds later), or somebody cancelled it by hand. Either way the sell waits for
    // it to be gone and goes out as an order of its own.
    const targetLeaving = targetWorking && takeProfit.status === "PendingCancel";
    const carries = targetWorking && !targetLeaving && targetLeft >= record.held_qty;
    const selling = record.exit !== null && !isDone(record.exit.status);
    // The buy can still add shares: its unfilled part is cancelled first. A buy that has filled in
    // full can add none, whatever its status reads: TWS sends no status for an order that ended
    // while the bridge was not connected, only its fills, so such a buy still reads as working.
    const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;

    if (scope === "target") {
      // Only the take-profit order is moved, and only it: nothing else of the order is touched.
      if (selling && record.exit?.via === "take_profit") return "reprice";
      if (!buyOver) return "finish_buy";
      if (targetWorking && !targetLeaving && targetLeft > 0) return "take_profit";
      throw new BridgeError(409, "nothing_to_sell", `the take-profit of order ${record.order_id} has nothing left to sell`);
    }

    if (selling) {
      // A sell is already working: a click moves it, and never adds an order next to it. Unless it
      // is the take-profit order and that order is for less than is held: it cannot carry the sell.
      return record.exit?.via === "take_profit" && !carries ? "cancel_target" : "reprice";
    }
    if (!buyOver) return "finish_buy";
    if (targetWorking) return carries ? "take_profit" : "cancel_target";
    // No take-profit to move, and a stop still working: it must be out before a new sell goes in,
    // or the two could both sell.
    if (stop !== null && !isDone(stop.status)) return "cancel_stop";
    return "new_order";
  }

  /**
   * One `/sell`, from the click to the one message that sells (and, before it, a cancel when the
   * order's state needs one). After every wait the order is looked at afresh: a fill, a cancel
   * or TWS going away in the meantime changes what is right to do, or ends it.
   */
  private async sellNow(
    orderId: number,
    auto: { bid: number | null; scope: SellScope } | null = null,
    manualLimit: number | null = null,
  ): Promise<{ record: OrderRecord; exit: ExitState; change: SentChange; filledBefore: number }> {
    const scope: SellScope = auto?.scope ?? "all";
    // A click sells an order of today or an open position carried from an earlier day. The exit
    // watch follows an order for as long as it holds shares, so its sell goes by the book alone;
    // it sells automation orders, and — when `order.watchStop` is enabled — stop rescues
    // (`scope === "all"`) on clicked orders.
    const record = auto === null ? this.manageableOrder(orderId) : this.book.get(orderId);
    if (record === undefined) {
      throw new BridgeError(404, "unknown_order", `order ${orderId} is not a buy order on this bridge's book`);
    }
    const clickWatchAllowed =
      scope === "all" &&
      record.source === "click" &&
      (this.config.order.watchStop || typeof record.eod_exit_at === "string");
    if (auto !== null && record.source !== "auto" && !clickWatchAllowed) {
      throw new BridgeError(409, "not_auto", `order ${orderId} was not placed by the automation: its exit watch does not sell it`);
    }
    for (let pass = 0; pass < SELL_PASSES; pass += 1) {
      this.assertSellable(record);
      const step = this.sellStep(record, scope);
      if (step === "finish_buy") {
        await this.finishBuy(record);
        continue;
      }
      if (step === "cancel_target") {
        await this.cancelExit(record, "take_profit");
        continue;
      }
      if (step === "cancel_stop") {
        await this.cancelExit(record, "stop");
        continue;
      }
      this.assertSellMayMove(record, step, auto !== null);
      const contract = this.contractOf(record);
      const { bid, position } =
        manualLimit !== null
          ? { bid: 0, position: await this.readPosition(record) }
          : await this.readBidAndPosition(record, contract, auto?.bid ?? null);
      // The bid and the position took a moment: a fill or a cancel may have come in it.
      this.assertSellable(record);
      if (this.sellStep(record, scope) !== step) continue;
      // One sell order at a time. A stop that may be working as a sell order now is taken out, and
      // confirmed out, before the other order is moved under the market; then the order is looked
      // at afresh (the stop may have sold more, or everything, in the meantime).
      const priceForStop = manualLimit !== null ? manualLimit : bid;
      if (this.stopMayBeLive(record, priceForStop, scope, auto !== null, manualLimit !== null)) {
        // With nothing to sell the sell is refused here, and the stop stays where it is.
        this.sellTarget(record, position);
        this.stopOutForSell.add(record.order_id);
        await this.cancelExit(record, "stop");
        continue;
      }
      return this.sendSell(record, step, contract, bid, position, auto !== null, manualLimit);
    }
    throw new BridgeError(
      409,
      "busy",
      `order ${orderId} kept changing while it was being sold: nothing more was sent. Look at /orders and click Sell again`,
    );
  }

  /**
   * The buy is still working with part of it filled: its unfilled part is cancelled, and the
   * sell waits for TWS to confirm. TWS may take the bracket's exits with the buy, or keep them
   * for the shares that filled; it is given a moment to say which, and the next look at the
   * order goes by what it said. If it says so only later, the change to the take-profit is
   * refused by TWS, nothing is sold, and the next click finds the exits gone.
   */
  private async finishBuy(record: OrderRecord): Promise<void> {
    if (record.status !== "PendingCancel") this.cancelBuy(record, true);
    const confirmed = await this.waitUntil(() => isDone(record.status), this.cancelWaitMs);
    if (!confirmed) {
      throw new BridgeError(
        504,
        "cancel_pending",
        `nothing was sold yet: the unfilled part of buy ${record.order_id} is being cancelled, and TWS has not ` +
          `confirmed it within ${this.cancelWaitMs} ms. Click Sell again`,
      );
    }
    if (record.status === "Filled") return;
    await this.waitUntil(() => this.liveExits(record) === 0, this.exitsSettleMs);
  }

  /**
   * The bracket's stop may be a live sell order now, beside which no second sell may go out:
   *
   * - it has sold part: it triggered for certain, and the rest of it is working;
   * - for a sell of everything, TWS reports it "Submitted": a stop that waits is "PreSubmitted"
   *   (held by IB until a trade at its price), and it turns "Submitted" when it has triggered;
   * - for the exit watch's sell of everything, the bid stands at or under its price: that sell
   *   goes out unattended exactly because the price is at the stop, and a trade there triggers
   *   the stop in TWS the next moment;
   * - for the same sell, its own limit (the bid less the offset) stands at or under the stop's
   *   price (2026-12-06, a kept trade's band exit with the bid 1% over its raised stop): the sell's
   *   own fills, walking down the bids, can print at the stop and trigger it.
   *
   * TWS takes one leg's fills off the other only after they have happened. On 2026-12-04 a stop
   * that had sold 300 of 502 VRAX and the take-profit moved down for the other 202 both filled in
   * the same second: 540 sold for 502 bought, and the paper account was left 38 short.
   * A stop that still waits untriggered is no such order, and stays where it is: a click's Sell
   * above it, and the chase of a passed-over take-profit (`scope` "target"), leave it standing.
   */
  private stopMayBeLive(
    record: OrderRecord,
    bid: number,
    scope: SellScope,
    byWatch: boolean,
    isManualLimit = false,
  ): boolean {
    const leg = record.legs.stop;
    if (leg === null || isDone(leg.status)) return false;
    if (leg.filled_qty > 0) return true;
    if (scope !== "all") return false;
    if (leg.status === "Submitted") return true;
    const stop = record.sent.stop;
    if (stop === null) return false;
    if (isManualLimit) return bid <= stop + PRICE_EPS;
    if (!byWatch) return false;
    if (bid <= stop + PRICE_EPS) return true;
    // Where the sell itself will sit: under the bid by the offset. (A bid that gives no usable limit is refused by the sell.)
    const limit = roundDown(bid * (1 - this.config.order.sellOffsetPct / 100));
    return limit > 0 && limit <= stop + PRICE_EPS;
  }

  /**
   * The bridge took this order's stop out so that a sell could go alone (`sellNow`). Nobody
   * cancelled it by hand, and the order has no stop any more: the exit watch's sell goes on
   * until nothing is held.
   */
  stopOutForASell(record: OrderRecord): boolean {
    return this.stopOutForSell.has(record.order_id);
  }

  /**
   * The order's sells have filled for more than it bought: the account is short by that much
   * (or another order's shares were sold). It is said and logged, once for each amount; nothing
   * is bought back by the bridge.
   */
  private noteOversold(record: OrderRecord): void {
    const over = this.book.oversoldBy(record.order_id);
    if (over <= 0 || this.oversoldSaid.get(record.order_id) === over) return;
    this.oversoldSaid.set(record.order_id, over);
    this.journal.write("oversold", { order_id: record.order_id, ticker: record.ticker, bought: record.filled_qty, sold: record.filled_qty + over, short: over });
    console.error(
      `tws-bridge: OVERSOLD ${record.ticker}: order ${record.order_id} bought ${record.filled_qty} and its sells filled ${record.filled_qty + over}: ` +
        `${over} too many. Look at the account's position in TWS: it may be short ${over} ${record.ticker}`,
    );
  }

  private liveExits(record: OrderRecord): number {
    const { take_profit: takeProfit, stop } = record.legs;
    return (takeProfit !== null && !isDone(takeProfit.status) ? 1 : 0) + (stop !== null && !isDone(stop.status) ? 1 : 0);
  }

  /**
   * An exit of the bracket is cancelled, and confirmed cancelled, before a sell order goes in:
   * the stop when no take-profit is left to move, and a take-profit that is for less than is held.
   */
  private async cancelExit(record: OrderRecord, which: "take_profit" | "stop"): Promise<void> {
    const leg = record.legs[which];
    if (leg === null) return;
    if (leg.status !== "PendingCancel") {
      try {
        this.cancelAtTws(leg.order_id);
      } catch (err) {
        throw this.linkError(err, record.ticker);
      }
      this.journal.write("cancel", {
        order_id: record.order_id,
        ticker: record.ticker,
        leg: which,
        leg_order_id: leg.order_id,
        for: "sell",
      });
      this.onOrderStatus({
        orderId: leg.order_id,
        status: "PendingCancel",
        filled: leg.filled_qty,
        remaining: 0,
        avgFillPrice: leg.avg_fill_price ?? 0,
      });
    }
    const confirmed = await this.waitUntil(() => isDone(leg.status), this.cancelWaitMs);
    if (!confirmed) {
      throw new BridgeError(
        504,
        "cancel_pending",
        `nothing was sold yet: the ${LEG_WORDS[which]} of order ${record.order_id} has to be cancelled before a sell order goes in, ` +
          `and TWS has not confirmed it within ${this.cancelWaitMs} ms. Click Sell again`,
      );
    }
  }

  /**
   * The counters of a sell that moves an order TWS already has. `uncapped` is the exit watch's
   * sell: it may move as often as it takes, and only the spacing between two changes holds.
   */
  private assertSellMayMove(record: OrderRecord, step: SellStep, uncapped = false): void {
    if (step === "reprice" && record.exit !== null) {
      const max = this.config.order.maxChases;
      if (!uncapped && record.exit.reprices >= max) {
        throw new BridgeError(
          409,
          "chase_limit",
          `the sell of order ${record.order_id} has been moved ${record.exit.reprices} ` +
            `${record.exit.reprices === 1 ? "time" : "times"} (order.maxChases is ${max})`,
        );
      }
      this.assertSpacing(record, [record.exit.order_id]);
    } else if (step === "take_profit") {
      this.assertSpacing(record, [record.sent.order_ids.take_profit]);
    }
  }

  /** `knownBid`: the bid the exit watch's quote stream has just shown; without one it is read from TWS now. */
  private async readBidAndPosition(
    record: OrderRecord,
    contract: Contract,
    knownBid: number | null = null,
  ): Promise<{ bid: number; position: number }> {
    // Both are asked at once; the position's answer is waited for also when the bid fails first.
    const positionRead = this.readPosition(record);
    positionRead.catch(() => undefined);
    const bid = knownBid ?? (await this.readQuote("bid", record.ticker, contract));
    const position = await positionRead;
    return { bid, position };
  }

  /**
   * The account's position in the order's contract, read from TWS now. With several accounts in
   * the login it is the smallest of theirs: the bridge cannot tell which one an order would sell
   * from. If TWS does not answer in time, or a line cannot be read, there is no position to go
   * by and the sell is refused.
   */
  private async readPosition(record: OrderRecord): Promise<number> {
    let rows: PositionRow[];
    try {
      rows = await this.link.positions(this.positionTimeoutMs);
    } catch (err) {
      if (err instanceof TwsTimeoutError) {
        throw new BridgeError(
          504,
          "no_position",
          `nothing was sold: TWS did not report the account's position in ${record.ticker} within ${this.positionTimeoutMs} ms`,
        );
      }
      throw this.linkError(err, record.ticker);
    }
    const byAccount = new Map<string, number>();
    for (const account of this.link.getAccounts()) byAccount.set(account, 0);
    for (const row of rows) {
      if (row.conid === record.conid) byAccount.set(row.account, row.position);
    }
    let position = byAccount.size === 0 ? 0 : Number.POSITIVE_INFINITY;
    for (const held of byAccount.values()) position = Math.min(position, held);
    if (!Number.isFinite(position)) {
      throw new BridgeError(502, "no_position", `nothing was sold: TWS's report of the position in ${record.ticker} could not be read`);
    }
    return Math.floor(position);
  }

  /**
   * For how many shares a sell of this order may be: the smaller of what the order still holds by
   * the book and what the account holds (less what another order's unfinished sell has already
   * spoken for). Nothing to sell is refused here.
   */
  private sellTarget(record: OrderRecord, position: number): number {
    const id = record.order_id;
    const claimed = this.book.claimedBySells(record.conid, id);
    const target = Math.min(record.held_qty, position - claimed);
    if (target <= 0) {
      throw new BridgeError(
        409,
        "nothing_to_sell",
        `nothing was sold: by the bridge's book order ${id} still holds ${record.held_qty} ${record.ticker}, ` +
          `but the account's position in TWS is ${position}` +
          (claimed > 0 ? `, and ${claimed} of it is being sold for another order` : "") +
          ". The bridge does not sell what the account does not hold",
      );
    }
    return target;
  }

  /**
   * Sends the one message of a sell. There is no `await` in here: the quantity is worked out from
   * the book and the position as they are now, and goes out at once.
   *
   * The quantity is the smaller of what the order still holds by the book and what the account
   * holds (less what another order's unfinished sell has already spoken for). A change to an
   * order never carries more than the order has.
   */
  private sendSell(
    record: OrderRecord,
    step: SellStep,
    contract: Contract,
    bid: number,
    position: number,
    byWatch = false,
    manualLimit: number | null = null,
  ): { record: OrderRecord; exit: ExitState; change: SentChange; filledBefore: number } {
    const cfg = this.config.order;
    const id = record.order_id;
    const { ticker } = record;
    const limit = manualLimit !== null ? manualLimit : sellLimit(cfg, bid);
    const from =
      manualLimit !== null ? `manual limit ${formatPrice(limit)}` : `the bid ${formatPrice(bid)} − ${formatPct(cfg.sellOffsetPct)}`;

    const target = this.sellTarget(record, position);

    const now = this.clock();
    const previousExit = record.exit;
    const logged = { order_id: id, ticker, bid, position, held: record.held_qty };
    const notLogged = (err: unknown): BridgeError =>
      new BridgeError(500, "log_failed", `nothing was sold: the log cannot be written (${errorMessage(err)})`);

    if (step === "new_order") {
      let exitId: number;
      try {
        exitId = this.link.allocateOrderIds(1);
      } catch (err) {
        throw this.linkError(err, ticker);
      }
      const exit: ExitState = {
        via: "new_order",
        order_id: exitId,
        qty: target,
        limit,
        first_limit: limit,
        bid,
        reprices: 0,
        sent_at: new Date(now).toISOString(),
        status: "PendingSubmit",
        filled_qty: 0,
        avg_fill_price: null,
        exit_pct: null,
      };
      try {
        this.journal.writeOrThrow("sell", { ...logged, via: exit.via, qty: target, limit, reprice: false, exit: { ...exit } });
      } catch (err) {
        throw notLogged(err);
      }
      this.book.setExit(id, exit);
      const change: SentChange = { what: "sell", atMs: now, expect: { lmtPrice: limit, auxPrice: null }, fresh: true, back: {}, refused: null };
      try {
        this.link.placeOrder(exitId, contract, sellOrder(target, limit, cfg.outsideRth));
      } catch (err) {
        // It never went out: TWS will not report on it, so it gets its final status here.
        const message = `the sell order ${exitId} for ${ticker} was not placed: ${errorMessage(err)}`;
        record.error = message;
        this.journal.write("sell_failed", { order_id: id, ticker, leg_order_id: exitId, message, error: message });
        this.markNotWorking(exitId);
        throw new BridgeError(502, "send_failed", `nothing was sold: ${message}`);
      }
      this.lastSentMs.set(exitId, now);
      this.orderQty.set(exitId, target);
      this.sentChanges.set(exitId, change);
      this.say(`sell ${id} ${ticker}: new order ${exitId}, ${target} @ ${formatPrice(limit)} (${from})`);
      return { record, exit, change, filledBefore: 0 };
    }

    // The other two move an order TWS already has: the bracket's take-profit leg, or the sell a
    // click before this one started.
    const viaTakeProfit = step === "take_profit" || previousExit?.via === "take_profit";
    const selling = step === "reprice" && previousExit !== null ? this.book.findLeg(previousExit.order_id) : undefined;
    const leg = viaTakeProfit ? record.legs.take_profit : (selling?.state ?? null);
    const legId = viaTakeProfit ? record.sent.order_ids.take_profit : (previousExit?.order_id ?? null);
    if (leg === null || legId === null) {
      throw new BridgeError(409, "busy", `order ${id} changed while it was being sold: nothing was sent. Click Sell again`);
    }
    const current = step === "reprice" && previousExit !== null ? previousExit.limit : record.sent.take_profit;
    // A sell only ever moves down. An order already at or under the new limit is marketable as it stands.
    if (current !== null && !(limit < current - PRICE_EPS)) {
      throw new BridgeError(
        409,
        "no_change",
        `the ${step === "reprice" ? "sell limit" : "take-profit"} ${formatPrice(current)} is already at or below ${from}`,
      );
    }
    // The take-profit order's own size: the whole position, or for the automation the part it is for.
    const bookTotal = viaTakeProfit ? (record.sent.take_profit_qty ?? record.sent.qty) : (previousExit?.qty ?? target);
    const total = Math.min(this.quantityFor(legId, bookTotal), leg.filled_qty + target);
    if (total <= leg.filled_qty) {
      throw new BridgeError(409, "nothing_to_sell", `nothing was sold: the ${LEG_WORDS[viaTakeProfit ? "take_profit" : "exit"]} order of ${id} has nothing left to sell`);
    }

    const exit: ExitState =
      step === "reprice" && previousExit !== null
        ? {
            ...previousExit,
            limit,
            bid,
            // `reprices` counts the clicks that moved the sell, against `order.maxChases`. A move
            // by the exit watch is not one: it must not use up the clicks left to the operator.
            reprices: previousExit.reprices + (byWatch ? 0 : 1),
            qty: viaTakeProfit ? previousExit.qty : total,
          }
        : {
            via: "take_profit",
            order_id: legId,
            qty: total - leg.filled_qty,
            limit,
            first_limit: limit,
            bid,
            reprices: 0,
            sent_at: new Date(now).toISOString(),
            status: leg.status,
            filled_qty: leg.filled_qty,
            avg_fill_price: leg.avg_fill_price,
            exit_pct: null,
          };
    const prices: PriceChange = viaTakeProfit ? { take_profit: limit } : {};
    const back: PriceChange = viaTakeProfit && record.sent.take_profit !== null ? { take_profit: record.sent.take_profit } : {};
    try {
      this.journal.writeOrThrow("sell", {
        ...logged,
        via: exit.via,
        qty: total - leg.filled_qty,
        limit,
        reprice: step === "reprice",
        leg_order_id: legId,
        prices,
        exit: { ...exit },
      });
    } catch (err) {
      throw notLogged(err);
    }
    // The bracket's take-profit keeps the buy as its parent; one of the bridge's own (re-sent after
    // IB held the bracket's) has none, and stays in its group with the stop beside it.
    const ownTarget = viaTakeProfit && record.sent.take_profit_own;
    const targetOrder = takeProfitOrder(total, limit, record.sent.outside_rth, ownTarget ? 0 : record.sent.order_ids.parent, true);
    const order = viaTakeProfit
      ? ownTarget && record.sent.exit_oca !== null
        ? inOcaGroup(targetOrder, record.sent.exit_oca)
        : targetOrder
      : sellOrder(total, limit, cfg.outsideRth);
    try {
      this.link.modifyOrder(legId, contract, order);
    } catch (err) {
      // Nothing went out: the order is where it was, and the book says so.
      const message = `the ${LEG_WORDS[viaTakeProfit ? "take_profit" : "exit"]} order ${legId} of ${ticker} was not moved: ${errorMessage(err)}`;
      this.journal.write("sell_failed", { order_id: id, ticker, leg_order_id: legId, message, prices: back, exit: previousExit });
      throw new BridgeError(502, "send_failed", `nothing was sold: ${message}`);
    }
    const filledBefore = leg.filled_qty;
    this.book.setPrices(id, prices);
    this.book.setExit(id, exit);
    this.lastSentMs.set(legId, now);
    this.orderQty.set(legId, total);
    const change: SentChange = {
      what: "sell",
      atMs: now,
      expect: { lmtPrice: limit, auxPrice: null },
      fresh: false,
      back,
      backExit: previousExit,
      refused: null,
    };
    this.sentChanges.set(legId, change);
    this.say(
      `sell ${id} ${ticker}: ${viaTakeProfit ? "take-profit" : "sell order"} ${legId} moved to ${formatPrice(limit)} ` +
        `for ${total - leg.filled_qty} (${from})`,
    );
    return { record, exit, change, filledBefore };
  }

  // ----------------------------------------------------- partial sell, stop & target controls

  private async runPartialSell(orderId: number, pct: number, manualLimit: number | null = null): Promise<SellData> {
    const { record, exit, change, filledBefore } = await this.managed(() => this.sellPartialNow(orderId, pct, manualLimit));
    await this.waitForWord(exit.order_id, change);
    if (change.refused !== null) {
      throw new BridgeError(
        502,
        "tws_refused",
        `TWS refused the partial sell of order ${orderId}: ${change.refused}. /orders shows what is still held`,
      );
    }
    const now = record.exit !== null && record.exit.order_id === exit.order_id ? record.exit : exit;
    if (now.status !== "Filled" && isDone(now.status) && now.filled_qty <= filledBefore) {
      throw new BridgeError(
        502,
        "tws_refused",
        `the partial sell of order ${orderId} did not go through: its order is ${now.status} in TWS`,
      );
    }
    return { order_id: orderId, qty: now.qty, limit: now.limit, status: now.status, via: now.via };
  }

  /**
   * Sells `pct`% (`1..<100`) of what a held order owns at TWS's live bid less `sellOffsetPct`.
   *
   * Safety against overselling / opening a short: before placing the standalone sell order, any
   * working take-profit and stop legs larger than the leftover share count are shrunk in place
   * (TP first, then Stop) and confirmed by TWS. If TWS refuses or does not confirm shrinking
   * either leg, nothing is sold and the position keeps its original protection.
   */
  private async sellPartialNow(
    orderId: number,
    pct: number,
    manualLimit: number | null = null,
  ): Promise<{ record: OrderRecord; exit: ExitState; change: SentChange; filledBefore: number }> {
    const record = this.manageableOrder(orderId);
    this.assertSellable(record);
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(
        409,
        "busy",
        `a sell order is already working for order ${orderId}: use Sell lower or wait for it to fill`,
      );
    }
    const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;
    if (!buyOver) {
      await this.finishBuy(record);
      this.assertSellable(record);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${orderId}`);
    }
    const tpInit = record.legs.take_profit;
    const stopInit = record.legs.stop;
    if (tpInit?.status === "PendingCancel" || stopInit?.status === "PendingCancel") {
      throw new BridgeError(409, "busy", `an exit leg of order ${orderId} is being cancelled: try again in a moment`);
    }
    if (stopInit !== null && !isDone(stopInit.status) && (stopInit.filled_qty > 0 || stopInit.status === "Submitted")) {
      throw new BridgeError(
        409,
        "stop_live",
        `the stop of order ${orderId} may already be triggered: use full Sell instead`,
      );
    }

    const contract = this.contractOf(record);
    const { bid, position } =
      manualLimit !== null
        ? { bid: 0, position: await this.readPosition(record) }
        : await this.readBidAndPosition(record, contract);
    this.assertSellable(record);
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${orderId}`);
    }
    const stopCheckPrice = manualLimit !== null ? manualLimit : bid;
    const stopLegNow = record.legs.stop;
    if (
      stopLegNow !== null &&
      !isDone(stopLegNow.status) &&
      (stopLegNow.filled_qty > 0 ||
        stopLegNow.status === "Submitted" ||
        (record.sent.stop !== null && stopCheckPrice <= record.sent.stop + PRICE_EPS))
    ) {
      const refWord = manualLimit !== null ? `the manual limit (${formatPrice(manualLimit)})` : `the bid (${formatPrice(bid)})`;
      throw new BridgeError(
        409,
        "stop_live",
        `${refWord} is at or under the stop (${record.sent.stop === null ? "?" : formatPrice(record.sent.stop)}): use full Sell instead`,
      );
    }

    const target = this.sellTarget(record, position);
    if (target < 2) {
      throw new BridgeError(
        422,
        "too_small",
        `order ${orderId} holds only ${target} share: use full Sell instead`,
      );
    }
    let sellQty = Math.floor((target * pct) / 100 + 1e-9);
    if (sellQty < 1) {
      throw new BridgeError(
        422,
        "too_small",
        `${formatPct(pct)} of ${target} shares is less than 1 share`,
      );
    }
    if (sellQty >= target) sellQty = target - 1;
    const remQty = target - sellQty;

    // Shrink take-profit FIRST, then stop: if either step fails before the partial sell goes out,
    // the full stop still protects 100% of shares.
    await this.resizeExitForPartial(record, "take_profit", contract, remQty);
    await this.resizeExitForPartial(record, "stop", contract, remQty);

    // Re-check after awaiting resize confirmations: a leg may have filled meanwhile.
    this.assertSellable(record);
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${orderId}`);
    }
    const freshTarget = this.sellTarget(record, position);
    const finalSellQty = Math.min(sellQty, freshTarget);
    if (finalSellQty < 1) {
      throw new BridgeError(409, "nothing_to_sell", `nothing left to sell on order ${orderId}`);
    }

    const cfg = this.config.order;
    const limit = manualLimit !== null ? manualLimit : sellLimit(cfg, bid);
    const from =
      manualLimit !== null ? `manual limit ${formatPrice(limit)}` : `the bid ${formatPrice(bid)} − ${formatPct(cfg.sellOffsetPct)}`;
    let exitId: number;
    try {
      exitId = this.link.allocateOrderIds(1);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    const now = this.clock();
    const exit: ExitState = {
      via: "new_order",
      order_id: exitId,
      qty: finalSellQty,
      limit,
      first_limit: limit,
      bid,
      reprices: 0,
      sent_at: new Date(now).toISOString(),
      status: "PendingSubmit",
      filled_qty: 0,
      avg_fill_price: null,
      exit_pct: null,
    };
    try {
      this.journal.writeOrThrow("sell", {
        order_id: orderId,
        ticker: record.ticker,
        bid,
        position,
        held: record.held_qty,
        via: exit.via,
        qty: finalSellQty,
        limit,
        reprice: false,
        partial: true,
        pct,
        remaining_qty: remQty,
        exit: { ...exit },
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `nothing was sold: the log cannot be written (${errorMessage(err)})`);
    }
    this.book.setExit(orderId, exit);
    const change: SentChange = {
      what: "sell",
      atMs: now,
      expect: { lmtPrice: limit, auxPrice: null },
      fresh: true,
      back: {},
      refused: null,
    };
    try {
      this.link.placeOrder(exitId, contract, sellOrder(finalSellQty, limit, cfg.outsideRth));
    } catch (err) {
      const message = `the partial sell order ${exitId} for ${record.ticker} was not placed: ${errorMessage(err)}`;
      record.error = message;
      this.journal.write("sell_failed", { order_id: orderId, ticker: record.ticker, leg_order_id: exitId, message, error: message });
      this.markNotWorking(exitId);
      throw new BridgeError(502, "send_failed", `nothing was sold: ${message}`);
    }
    this.lastSentMs.set(exitId, now);
    this.orderQty.set(exitId, finalSellQty);
    this.sentChanges.set(exitId, change);
    this.say(`partial sell ${orderId} ${record.ticker} (${formatPct(pct)}): order ${exitId}, ${finalSellQty} @ ${formatPrice(limit)} (${from}; ${remQty} left)`);
    return { record, exit, change, filledBefore: 0 };
  }

  /**
   * Shrinks one working exit leg (`take_profit` or `stop`) down to `filled + remQty` before a
   * partial sell goes out, so total open sell orders can never exceed what the position holds.
   */
  private async resizeExitForPartial(
    record: OrderRecord,
    which: "take_profit" | "stop",
    contract: Contract,
    remQty: number,
  ): Promise<void> {
    const id = record.order_id;
    const { sent } = record;
    const leg = record.legs[which];
    const legId = sent.order_ids[which];
    if (leg === null || legId === null || isDone(leg.status)) return;
    if (leg.status === "PendingCancel") {
      throw new BridgeError(409, "busy", `the ${LEG_WORDS[which]} of order ${id} is being cancelled: try again in a moment`);
    }
    const bookTotal = which === "take_profit" ? (sent.take_profit_qty ?? sent.qty) : sent.qty;
    const currentTotal = this.quantityFor(legId, bookTotal);
    const newTotal = leg.filled_qty + remQty;
    if (newTotal >= currentTotal) return;

    this.assertSpacing(record, [legId]);

    let order: Order;
    let expect: SentChange["expect"];
    let prices: PriceChange = {};
    let back: PriceChange = {};
    if (which === "take_profit") {
      if (sent.take_profit === null) return;
      const base = takeProfitOrder(newTotal, sent.take_profit, sent.outside_rth, sent.take_profit_own ? 0 : sent.order_ids.parent, true);
      order = sent.take_profit_own && sent.exit_oca !== null ? inOcaGroup(base, sent.exit_oca) : base;
      expect = { lmtPrice: sent.take_profit, auxPrice: null, qty: newTotal };
      prices = { take_profit_qty: newTotal };
      back = { take_profit_qty: sent.take_profit_qty ?? sent.qty };
    } else {
      if (sent.stop === null || sent.stop_limit === null) return;
      const base = stopOrder(newTotal, sent.stop, sent.stop_limit, sent.outside_rth, sent.stop_own ? 0 : sent.order_ids.parent, true);
      order = sent.stop_own && sent.exit_oca !== null ? inOcaGroup(base, sent.exit_oca) : base;
      expect = { lmtPrice: sent.stop_limit, auxPrice: sent.stop, qty: newTotal };
    }

    try {
      this.journal.writeOrThrow("exits_resized", {
        order_id: id,
        ticker: record.ticker,
        leg: which,
        leg_order_id: legId,
        from_qty: currentTotal,
        to_qty: newTotal,
        prices,
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `nothing was sold: the log cannot be written (${errorMessage(err)})`);
    }

    const now = this.clock();
    try {
      this.link.modifyOrder(legId, contract, order);
    } catch (err) {
      throw new BridgeError(
        502,
        "send_failed",
        `nothing was sold: could not resize ${LEG_WORDS[which]} ${legId} to ${newTotal} (${errorMessage(err)})`,
      );
    }
    if (Object.keys(prices).length > 0) this.book.setPrices(id, prices);
    this.lastSentMs.set(legId, now);
    this.orderQty.set(legId, newTotal);
    const change: SentChange = {
      what: "resize",
      backQty: currentTotal,
      atMs: now,
      expect,
      fresh: false,
      back,
      refused: null,
    };
    this.sentChanges.set(legId, change);
    await this.waitForWord(legId, change);
    if (change.refused !== null) {
      throw new BridgeError(
        502,
        "tws_refused",
        `nothing was sold: TWS refused resizing ${LEG_WORDS[which]} to ${newTotal}: ${change.refused}`,
      );
    }
    if (this.ackWaitMs > 0 && this.sentChanges.has(legId) && !isDone(leg.status)) {
      const reported = this.reportedQty.get(legId);
      if (reported === undefined || reported > newTotal) {
        throw new BridgeError(
          504,
          "resize_pending",
          `nothing was sold: TWS did not confirm shrinking ${LEG_WORDS[which]} to ${newTotal} within ${this.ackWaitMs} ms. Check TWS and try again`,
        );
      }
    }
  }

  private async moveStopNow(
    req: StopMoveRequest,
  ): Promise<{ record: OrderRecord; legOrderId: number; change: SentChange; emaValue: number | null }> {
    const id = req.orderId;
    const record = this.manageableOrder(id);
    this.assertOnline();
    this.assertAccount();
    if (record.held_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${id} holds no shares: there is no position to protect`);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${id}`);
    }

    const stopLeg = record.legs.stop;
    const stopId = record.sent.order_ids.stop;
    const stopWorking = stopLeg !== null && stopId !== null && !isDone(stopLeg.status);
    const tpLeg = record.legs.take_profit;
    const tpWorking = tpLeg !== null && record.sent.order_ids.take_profit !== null && !isDone(tpLeg.status);

    if (stopWorking) {
      if (stopLeg.status === "PendingCancel") {
        throw new BridgeError(409, "busy", `the stop of order ${id} is being cancelled`);
      }
      if (stopLeg.filled_qty > 0 || stopLeg.status === "Submitted") {
        throw new BridgeError(409, "stop_live", `the stop of order ${id} may already be triggered`);
      }
      this.assertSpacing(record, [stopId]);
    } else {
      const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;
      if (!buyOver) {
        throw new BridgeError(409, "buy_working", `buy ${id} is still working: cancel the rest before placing a new stop`);
      }
      if (tpWorking) {
        throw new BridgeError(
          409,
          "no_working_stop",
          `order ${id} has no working stop while take-profit is still open: remove TP first so exits cannot conflict`,
        );
      }
    }

    const contract = this.contractOf(record);
    let emaValue: number | null = null;
    let rawStop: number;
    let reason: string;
    const entryPrice = record.avg_fill_price ?? record.sent.limit;
    if (req.mode === "breakeven") {
      rawStop = entryPrice;
      reason = `breakeven (${formatPrice(entryPrice)})`;
    } else if (req.mode === "price") {
      rawStop = req.price;
      reason = `price ${formatPrice(req.price)}`;
    } else if (req.mode === "pct") {
      rawStop = entryPrice * (1 + req.pct / 100);
      reason = `${req.pct >= 0 ? "+" : ""}${formatPct(req.pct)} vs entry ${formatPrice(entryPrice)}`;
    } else {
      const reading = await this.readEma(
        record.ticker,
        { conid: record.conid, symbol: record.ticker, primaryExch: null },
        this.clock(),
        req.emaTf,
        req.emaLen,
      );
      emaValue = reading.ema;
      rawStop = reading.ema * (1 - req.emaOffsetPct / 100);
      reason = `${req.emaTf} EMA${req.emaLen} ${formatPrice(reading.ema)}` + (req.emaOffsetPct > 0 ? ` − ${formatPct(req.emaOffsetPct)}` : "");
    }

    const newStop = roundDown(rawStop);
    if (!(newStop > 0)) {
      throw new BridgeError(422, "bad_prices", `stop price (${reason}) rounds to zero`);
    }
    const newStopLimit = roundDown(newStop * (1 - this.config.order.stopLimitOffsetPct / 100));
    if (!(newStopLimit > 0) || newStopLimit > newStop) {
      throw new BridgeError(422, "bad_prices", `the stop's own limit under ${formatPrice(newStop)} is not usable`);
    }

    let bid: number;
    let position: number | null = null;
    if (stopWorking) {
      bid = await this.readQuote("bid", record.ticker, contract);
    } else {
      const both = await this.readBidAndPosition(record, contract);
      bid = both.bid;
      position = both.position;
    }

    // Re-check state after awaiting quotes / candles.
    this.assertOnline();
    this.assertAccount();
    if (record.held_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${id} no longer holds shares`);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${id}`);
    }
    if (!(newStop < bid - PRICE_EPS)) {
      throw new BridgeError(
        422,
        "stop_above_bid",
        `stop ${formatPrice(newStop)} (${reason}) must be below the live bid ${formatPrice(bid)}`,
      );
    }

    const now = this.clock();
    const { sent } = record;
    if (stopWorking && stopId !== null) {
      if (isDone(stopLeg.status) || stopLeg.status === "PendingCancel" || stopLeg.filled_qty > 0 || stopLeg.status === "Submitted") {
        throw new BridgeError(409, "busy", `the stop of order ${id} changed while reading the quote: try again`);
      }
      if (sent.stop !== null && !differs(newStop, sent.stop) && !differs(newStopLimit, sent.stop_limit)) {
        throw new BridgeError(409, "no_change", `the stop is already at ${formatPrice(newStop)}`);
      }
      const qty = Math.min(this.quantityFor(stopId, sent.qty), stopLeg.filled_qty + record.held_qty);
      if (qty <= stopLeg.filled_qty) {
        throw new BridgeError(409, "nothing_to_sell", `the stop of order ${id} has nothing left to protect`);
      }
      const before = { stop: sent.stop, stop_limit: sent.stop_limit };
      const prices: PriceChange = { stop: newStop, stop_limit: newStopLimit };
      const back: PriceChange = {};
      if (before.stop !== null) back.stop = before.stop;
      if (before.stop_limit !== null) back.stop_limit = before.stop_limit;
      try {
        this.journal.writeOrThrow("stop_moved", {
          order_id: id,
          ticker: record.ticker,
          leg_order_id: stopId,
          qty,
          bid,
          reason,
          ...(emaValue === null ? {} : { ema: emaValue }),
          from: before,
          prices,
        });
      } catch (err) {
        throw new BridgeError(500, "log_failed", `stop was NOT moved: the log cannot be written (${errorMessage(err)})`);
      }
      const base = stopOrder(qty, newStop, newStopLimit, sent.outside_rth, sent.stop_own ? 0 : sent.order_ids.parent, true);
      const order = sent.stop_own && sent.exit_oca !== null ? inOcaGroup(base, sent.exit_oca) : base;
      try {
        this.link.modifyOrder(stopId, contract, order);
      } catch (err) {
        const message = `stop ${stopId} of ${record.ticker} was not moved: ${errorMessage(err)}`;
        this.journal.write("stop_move_failed", { order_id: id, ticker: record.ticker, leg_order_id: stopId, message, prices: back });
        throw new BridgeError(502, "send_failed", message);
      }
      this.book.setPrices(id, prices);
      this.lastSentMs.set(stopId, now);
      this.orderQty.set(stopId, qty);
      const change: SentChange = {
        what: "stop",
        atMs: now,
        expect: { lmtPrice: newStopLimit, auxPrice: newStop },
        fresh: false,
        back,
        refused: null,
      };
      this.sentChanges.set(stopId, change);
      this.say(`stop ${id} ${record.ticker}: ${before.stop === null ? "none" : formatPrice(before.stop)} → ${formatPrice(newStop)} / ${formatPrice(newStopLimit)} (${reason})`);
      this.changed(record);
      return { record, legOrderId: stopId, change, emaValue };
    }

    // No working stop and no working TP: place a fresh standalone stop for held shares.
    const tpNow = record.legs.take_profit;
    if (tpNow !== null && !isDone(tpNow.status)) {
      throw new BridgeError(409, "no_working_stop", `order ${id} has a working take-profit: remove TP first`);
    }
    const targetQty = this.sellTarget(record, position ?? 0);
    let newStopId: number;
    try {
      newStopId = this.link.allocateOrderIds(1);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    const prices: PriceChange = { stop: newStop, stop_limit: newStopLimit };
    try {
      this.journal.writeOrThrow("stop_placed", {
        order_id: id,
        ticker: record.ticker,
        leg_order_id: newStopId,
        qty: targetQty,
        bid,
        reason,
        ...(emaValue === null ? {} : { ema: emaValue }),
        prices,
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `stop was NOT placed: the log cannot be written (${errorMessage(err)})`);
    }
    this.book.replaceStop(id, newStopId, newStop, newStopLimit, true);
    const change: SentChange = {
      what: "stop",
      atMs: now,
      expect: { lmtPrice: newStopLimit, auxPrice: newStop },
      fresh: true,
      back: {},
      refused: null,
    };
    try {
      this.link.placeOrder(newStopId, contract, stopOrder(targetQty, newStop, newStopLimit, sent.outside_rth, 0, true));
    } catch (err) {
      const message = `stop ${newStopId} for ${record.ticker} was not placed: ${errorMessage(err)}`;
      record.error = message;
      this.journal.write("stop_move_failed", { order_id: id, ticker: record.ticker, leg_order_id: newStopId, message, error: message });
      this.markNotWorking(newStopId);
      throw new BridgeError(502, "send_failed", message);
    }
    this.lastSentMs.set(newStopId, now);
    this.orderQty.set(newStopId, targetQty);
    this.sentChanges.set(newStopId, change);
    this.say(`stop ${id} ${record.ticker}: placed ${newStopId} for ${targetQty} @ ${formatPrice(newStop)} / ${formatPrice(newStopLimit)} (${reason})`);
    this.changed(record);
    return { record, legOrderId: newStopId, change, emaValue };
  }

  private async cancelTargetNow(orderId: number): Promise<TargetData> {
    const record = this.manageableOrder(orderId);
    this.assertOnline();
    this.assertAccount();
    if (record.held_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${orderId} holds no shares`);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${orderId}`);
    }
    const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;
    if (!buyOver) {
      throw new BridgeError(409, "buy_working", `buy ${orderId} is still working: cancel the rest before removing take-profit`);
    }
    const tpLeg = record.legs.take_profit;
    const tpId = record.sent.order_ids.take_profit;
    if (tpLeg === null || tpId === null || isDone(tpLeg.status)) {
      throw new BridgeError(409, "no_working_target", `order ${orderId} has no working take-profit to remove`);
    }
    if (tpLeg.status === "PendingCancel") {
      throw new BridgeError(409, "busy", `the take-profit of order ${orderId} is already being cancelled`);
    }
    this.sentChanges.delete(tpId);
    try {
      this.cancelAtTws(tpId);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    this.journal.write("cancel", {
      order_id: orderId,
      ticker: record.ticker,
      leg: "take_profit",
      leg_order_id: tpId,
      for: "remove_target",
    });
    this.onOrderStatus({
      orderId: tpId,
      status: "PendingCancel",
      filled: tpLeg.filled_qty,
      remaining: 0,
      avgFillPrice: tpLeg.avg_fill_price ?? 0,
    });
    const confirmed = await this.waitUntil(() => isDone(tpLeg.status), this.cancelWaitMs);
    if (!confirmed) {
      throw new BridgeError(
        504,
        "cancel_pending",
        `take-profit cancel was sent for order ${orderId}, but TWS did not confirm within ${this.cancelWaitMs} ms`,
      );
    }
    this.say(`target ${orderId} ${record.ticker}: take-profit ${tpId} removed (stop kept)`);
    return { order_id: orderId, take_profit: null, status: tpLeg.status };
  }

  private async moveTargetNow(
    req: Extract<TargetMoveRequest, { mode: "price" | "pct" }>,
  ): Promise<{ record: OrderRecord; legOrderId: number; change: SentChange }> {
    const id = req.orderId;
    const record = this.manageableOrder(id);
    this.assertOnline();
    this.assertAccount();
    if (record.held_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${id} holds no shares`);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${id}`);
    }

    const tpLeg = record.legs.take_profit;
    const tpId = record.sent.order_ids.take_profit;
    const tpWorking = tpLeg !== null && tpId !== null && !isDone(tpLeg.status);
    const stopLeg = record.legs.stop;
    const stopWorking = stopLeg !== null && record.sent.order_ids.stop !== null && !isDone(stopLeg.status);

    if (tpWorking) {
      if (tpLeg.status === "PendingCancel") {
        throw new BridgeError(409, "busy", `the take-profit of order ${id} is being cancelled`);
      }
      this.assertSpacing(record, [tpId]);
    } else {
      const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;
      if (!buyOver) {
        throw new BridgeError(409, "buy_working", `buy ${id} is still working: cancel the rest before placing a new take-profit`);
      }
      if (stopWorking) {
        throw new BridgeError(
          409,
          "no_working_target",
          `order ${id} has no working take-profit while a stop is open (to avoid unlinked exits, manage TP in TWS or trail the stop)`,
        );
      }
    }

    const entryPrice = record.avg_fill_price ?? record.sent.limit;
    const rawTarget = req.mode === "price" ? req.price : entryPrice * (1 + req.pct / 100);
    const reason = req.mode === "price" ? `price ${formatPrice(req.price)}` : `${req.pct >= 0 ? "+" : ""}${formatPct(req.pct)} vs entry ${formatPrice(entryPrice)}`;
    const newTarget = roundNearest(rawTarget);
    if (!(newTarget > 0)) {
      throw new BridgeError(422, "bad_prices", `take-profit (${reason}) rounds to zero`);
    }

    const contract = this.contractOf(record);
    let ask: number;
    let position: number | null = null;
    if (tpWorking) {
      ask = await this.readQuote("ask", record.ticker, contract);
    } else {
      const posRead = this.readPosition(record);
      posRead.catch(() => undefined);
      ask = await this.readQuote("ask", record.ticker, contract);
      position = await posRead;
    }

    this.assertOnline();
    this.assertAccount();
    if (record.held_qty <= 0) {
      throw new BridgeError(409, "nothing_to_sell", `order ${id} no longer holds shares`);
    }
    if (record.exit !== null && !isDone(record.exit.status)) {
      throw new BridgeError(409, "busy", `a sell order is already working for order ${id}`);
    }
    if (!(newTarget > ask + PRICE_EPS)) {
      throw new BridgeError(
        422,
        "target_below_ask",
        `take-profit ${formatPrice(newTarget)} (${reason}) must be above the live ask ${formatPrice(ask)} (use Sell to exit now)`,
      );
    }

    const now = this.clock();
    const { sent } = record;
    if (tpWorking && tpId !== null) {
      if (isDone(tpLeg.status) || tpLeg.status === "PendingCancel") {
        throw new BridgeError(409, "busy", `the take-profit of order ${id} changed while reading the quote: try again`);
      }
      if (sent.take_profit !== null && !differs(newTarget, sent.take_profit)) {
        throw new BridgeError(409, "no_change", `the take-profit is already at ${formatPrice(newTarget)}`);
      }
      const qty = Math.min(this.quantityFor(tpId, sent.take_profit_qty ?? sent.qty), tpLeg.filled_qty + record.held_qty);
      if (qty <= tpLeg.filled_qty) {
        throw new BridgeError(409, "nothing_to_sell", `the take-profit of order ${id} has nothing left to sell`);
      }
      const beforeTp = sent.take_profit;
      const prices: PriceChange = { take_profit: newTarget };
      const back: PriceChange = beforeTp !== null ? { take_profit: beforeTp } : {};
      try {
        this.journal.writeOrThrow("target_moved", {
          order_id: id,
          ticker: record.ticker,
          leg_order_id: tpId,
          qty,
          ask,
          reason,
          from: { take_profit: beforeTp },
          prices,
        });
      } catch (err) {
        throw new BridgeError(500, "log_failed", `take-profit was NOT moved: the log cannot be written (${errorMessage(err)})`);
      }
      const base = takeProfitOrder(qty, newTarget, sent.outside_rth, sent.take_profit_own ? 0 : sent.order_ids.parent, true);
      const order = sent.take_profit_own && sent.exit_oca !== null ? inOcaGroup(base, sent.exit_oca) : base;
      try {
        this.link.modifyOrder(tpId, contract, order);
      } catch (err) {
        const message = `take-profit ${tpId} of ${record.ticker} was not moved: ${errorMessage(err)}`;
        this.journal.write("target_move_failed", { order_id: id, ticker: record.ticker, leg_order_id: tpId, message, prices: back });
        throw new BridgeError(502, "send_failed", message);
      }
      this.book.setPrices(id, prices);
      this.lastSentMs.set(tpId, now);
      this.orderQty.set(tpId, qty);
      const change: SentChange = {
        what: "target",
        atMs: now,
        expect: { lmtPrice: newTarget, auxPrice: null },
        fresh: false,
        back,
        refused: null,
      };
      this.sentChanges.set(tpId, change);
      this.say(`target ${id} ${record.ticker}: ${beforeTp === null ? "none" : formatPrice(beforeTp)} → ${formatPrice(newTarget)} (${reason})`);
      this.changed(record);
      return { record, legOrderId: tpId, change };
    }

    // No working TP and no working stop: place a fresh standalone take-profit for held shares.
    const stopNow = record.legs.stop;
    if (stopNow !== null && !isDone(stopNow.status)) {
      throw new BridgeError(409, "no_working_target", `order ${id} has a working stop: cannot add an unlinked take-profit`);
    }
    const targetQty = this.sellTarget(record, position ?? 0);
    let newTpId: number;
    try {
      newTpId = this.link.allocateOrderIds(1);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    const prices: PriceChange = { take_profit: newTarget };
    try {
      this.journal.writeOrThrow("target_placed", {
        order_id: id,
        ticker: record.ticker,
        leg_order_id: newTpId,
        qty: targetQty,
        ask,
        reason,
        prices,
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `take-profit was NOT placed: the log cannot be written (${errorMessage(err)})`);
    }
    record.sent.take_profit = newTarget;
    this.book.replaceTakeProfit(id, newTpId, targetQty, true);
    const change: SentChange = {
      what: "target",
      atMs: now,
      expect: { lmtPrice: newTarget, auxPrice: null },
      fresh: true,
      back: {},
      refused: null,
    };
    try {
      this.link.placeOrder(newTpId, contract, takeProfitOrder(targetQty, newTarget, sent.outside_rth, 0, true));
    } catch (err) {
      const message = `take-profit ${newTpId} for ${record.ticker} was not placed: ${errorMessage(err)}`;
      record.error = message;
      this.journal.write("target_move_failed", { order_id: id, ticker: record.ticker, leg_order_id: newTpId, message, error: message });
      this.markNotWorking(newTpId);
      throw new BridgeError(502, "send_failed", message);
    }
    this.lastSentMs.set(newTpId, now);
    this.orderQty.set(newTpId, targetQty);
    this.sentChanges.set(newTpId, change);
    this.say(`target ${id} ${record.ticker}: placed ${newTpId} for ${targetQty} @ ${formatPrice(newTarget)} (${reason})`);
    this.changed(record);
    return { record, legOrderId: newTpId, change };
  }

  private waitForAck(record: OrderRecord): Promise<void> {
    if (this.ackWaitMs <= 0 || record.status !== "PendingSubmit" || record.error !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.ackWaiters.delete(record.order_id);
        resolve();
      };
      const timer = setTimeout(done, this.ackWaitMs);
      this.ackWaiters.set(record.order_id, done);
    });
  }

  /** Cancels a bracket that has a refused leg and no fill, once: an entry without its exits is not what was clicked. */
  private cleanUp(record: OrderRecord): void {
    if (this.cleanedUp.has(record.order_id)) return;
    if (record.filled_qty > 0 || isDone(record.status)) return;
    this.cleanedUp.add(record.order_id);
    try {
      this.cancelAtTws(record.order_id);
      this.book.markCancelAsked(record.order_id);
      this.journal.write("order_cleanup", { order_id: record.order_id, ticker: record.ticker });
    } catch {
      // Not connected: nothing can be cancelled now; the error stays on the record.
    }
  }

  /**
   * Gives a buy that TWS will never report on its final status ("Inactive"): one that never went
   * out, or one TWS says it does not have. Without it such a buy would read as pending for the
   * rest of the day and keep its alert used up, though nothing of it can ever fill. The same for
   * a `/sell` order: one left reading as working would keep the next sell from placing another.
   */
  private markNotWorking(orderId: number): void {
    const ref = this.book.findLeg(orderId);
    if (ref === undefined || isDone(ref.state.status)) return;
    // A buy that has filled anything keeps the status TWS gave it. A sell-side order TWS says it
    // does not have is not working, whatever it sold before.
    const partFilledBuy = ref.leg === "parent" && ref.state.filled_qty > 0;
    // "Cancel asked for" is not a status TWS gave: it is the bridge's own, until TWS answers. TWS
    // answering that it has no such order is that answer: the rest of the buy is gone, what it
    // bought stays bought.
    if (partFilledBuy && ref.state.status !== "PendingCancel") return;
    this.onOrderStatus({
      orderId,
      status: partFilledBuy ? "Cancelled" : STATUS_NOT_WORKING,
      filled: ref.state.filled_qty,
      remaining: 0,
      avgFillPrice: partFilledBuy ? (ref.state.avg_fill_price ?? 0) : 0,
    });
  }

  /**
   * Cancels a `/sell` order TWS has refused, once. A refusal does not always come with a final
   * status, and the next sell must not place an order next to one that might still be working:
   * the answer to this cancel (cancelled, or "no such order") is TWS's own last word on it.
   */
  private cleanUpSell(record: OrderRecord, orderId: number): void {
    if (this.cleanedUp.has(orderId)) return;
    const ref = this.book.findLeg(orderId);
    if (ref === undefined || isDone(ref.state.status)) return;
    this.cleanedUp.add(orderId);
    try {
      this.cancelAtTws(orderId);
      this.journal.write("sell_cleanup", { order_id: record.order_id, ticker: record.ticker, leg_order_id: orderId });
    } catch {
      // Not connected: nothing can be cancelled now; the error stays on the record.
    }
  }

  /**
   * Cancels a stop of the exit watch's own that TWS answered with an error, once, and marks it as
   * asked for: until TWS has answered, it counts as an order that may still be working.
   */
  private cleanUpStop(record: OrderRecord, orderId: number): void {
    if (this.cleanedUp.has(orderId)) return;
    const ref = this.book.findLeg(orderId);
    if (ref === undefined || isDone(ref.state.status)) return;
    this.cleanedUp.add(orderId);
    try {
      this.cancelAtTws(orderId);
    } catch {
      // Not connected: nothing can be cancelled now. It is not known to be gone, so it is not
      // given a final status either: the book goes by what TWS reports when it is back.
      return;
    }
    this.journal.write("stop_cleanup", { order_id: record.order_id, ticker: record.ticker, leg_order_id: orderId });
    this.onOrderStatus({
      orderId,
      status: "PendingCancel",
      filled: ref.state.filled_qty,
      remaining: 0,
      avgFillPrice: ref.state.avg_fill_price ?? 0,
    });
  }

  // ------------------------------------------------- exits IB holds
  //
  // 2026-12-11, the operator back on the paper login after two live trades: of four clicked trades
  // two lost 17% with a stop at 10%. Both brackets had been answered by IB with "Order held while
  // securities are located" on the take-profit a moment after the buy filled in two parts: IB had
  // taken the exit for a short sale. DRMA's stop then never fired as the price fell through it;
  // XTLB's stop and take-profit were cancelled by IB three minutes after the buy, and the shares
  // were held with no exit at all. The same message stands on four earlier paper orders, and in
  // every case where the price reached the stop, the stop did not sell. Asked whether the helper
  // should only warn or also repair: "Warn and repair please".
  //
  // So, when IB sends that message for an exit of a bracket: a warning that cannot be missed (the
  // order's error, the console), and for an order the operator clicked, once its buy is over, the
  // two exits are cancelled, TWS's word on both is waited for, and a stop and a take-profit of the
  // bridge's own go in for the shares the account holds, at the bracket's prices, linked as one
  // group so that what one sells comes off the other. Once an order: exits that IB holds again
  // are not sent a third time. An order of the automation is left to its exit watch, which sells
  // at the bid when a stop is due and has not sold, for as long as TWS keeps that stop. Nothing
  // here buys, and nothing is sold: two orders are cancelled and two placed, never for more than
  // the order holds or the account holds beside the stock's other orders.
  //
  // What the order says is what is known (an independent review, the same day, found the first
  // version saying "sent anew" or promising it where no stop stood): "sent anew" only once TWS has
  // reported the new stop working; from the repair's first cancel on, every way out that places
  // nothing ends in NO WORKING STOP; a stop of such an order that ends without the bridge having
  // asked for it raises the same; and a restart resumes nothing and says so.

  /** Asks TWS to cancel an order, and remembers that it was the bridge that asked. */
  private cancelAtTws(orderId: number): void {
    this.link.cancelOrder(orderId);
    this.askedCancel.add(orderId);
  }

  /**
   * After a start: the orders that came back from the log with exits of the bridge's own, or with
   * the warning, are known again as orders IB held exits of, so that what happens to their stop
   * from here on is still said (the repair itself is not resumed).
   */
  private rebuildHeld(): void {
    for (const record of this.book.all()) {
      const error = record.error ?? "";
      const warned = error.startsWith("NO WORKING STOP") || error.startsWith("IB held the exits");
      const { sent } = record;
      const own = record.source === "click" && (sent.stop_own || sent.take_profit_own);
      if (!warned && !own) continue;
      const entry = this.holdEntry(record.order_id, warned ? "left" : "repaired", warned ? error : "");
      if (own && sent.stop_own && sent.order_ids.stop !== null) entry.own.add(sent.order_ids.stop);
      if (own && sent.take_profit_own && sent.order_ids.take_profit !== null) entry.own.add(sent.order_ids.take_profit);
    }
  }

  /** What the bridge keeps, while it runs, about an order whose exits IB held. */
  private holdEntry(orderId: number, state: HeldExits["state"], text: string): HeldExits {
    const entry: HeldExits = { state, tries: 0, positionTries: 0, why: "", text, cancelled: false, own: new Set(), ownTrouble: new Map(), retired: new Set(), placed: null };
    this.heldExits.set(orderId, entry);
    return entry;
  }

  /** IB holds an exit of this bracket: the warning, and for a clicked order the repair is set going. */
  private exitsHeld(record: OrderRecord, leg: "take_profit" | "stop", legOrderId: number): void {
    const id = record.order_id;
    const { ticker, sent } = record;
    const known = this.heldExits.get(id);
    const clicked = record.source === "click";
    // Exits the bridge sent anew itself, held again (also when that was before a restart): they
    // are not sent a third time, whatever the repair was doing when the message came.
    if (known?.own.has(legOrderId) === true || (clicked && (sent.stop_own || sent.take_profit_own))) {
      const entry = known ?? this.holdEntry(id, "left", "");
      entry.ownTrouble.set(legOrderId, "held again");
      entry.state = "left";
      const text = `NO WORKING STOP: IB holds the exits of order ${id} ${ticker} again, after they were sent anew. Sell it by hand`;
      if (entry.text !== text) {
        entry.text = text;
        this.journal.write("exits_held", { order_id: id, ticker, leg, again: true, warning: text });
        this.say(text);
      }
      record.error = text;
      return;
    }
    if (known !== undefined) {
      // One more message about the same bracket: the warning stands on the order, not TWS's line.
      if (known.text !== "") record.error = known.text;
      return;
    }
    const head = `NO WORKING STOP: IB holds the exits of order ${id} ${ticker} ("Order held while securities are located")`;
    const text = clicked
      ? `${head}. They are sent anew once the buy is complete`
      : `${head}. The exit watch sells it at the bid when its stop is due, for as long as TWS keeps that stop`;
    // A restart resumes nothing: what the log gives back then must not promise a repair.
    const afterRestart = clicked ? `${head}. They were not sent anew before the helper was restarted: check its stop in TWS, or sell it by hand` : text;
    record.error = text;
    this.journal.write("exits_held", { order_id: id, ticker, leg, source: record.source, repair: clicked, warning: text, after_restart: afterRestart });
    this.say(text);
    this.holdEntry(id, clicked ? "waiting" : "left", text);
    if (clicked) this.repairSoon(id, this.repairDelayMs);
  }

  /** The order has no stop that is known to work, and the bridge does no more about it: the warning that says so, on the order, in the log and on the console. */
  private warnHeld(record: OrderRecord, known: HeldExits, text: string, message: string, extra: JournalFields = {}): "done" {
    known.state = "left";
    known.text = text;
    record.error = text;
    this.journal.write("exits_repair_failed", { order_id: record.order_id, ticker: record.ticker, message, warning: text, ...extra });
    this.say(text);
    this.stateChanged();
    return "done";
  }

  /** The order holds nothing any more: the warning about its stop is over. */
  private settleHeld(record: OrderRecord, known: HeldExits): "done" {
    known.state = "left";
    const note = "IB held its exits; it holds nothing now";
    if (record.error !== null && record.error === known.text) {
      record.error = null;
      record.note = note;
    }
    this.journal.write("exits_settled", { order_id: record.order_id, ticker: record.ticker, note: record.note, error: record.error });
    this.stateChanged();
    known.text = "";
    return "done";
  }

  private repairSoon(orderId: number, afterMs: number): void {
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.repairTimers.delete(timer);
      const known = this.heldExits.get(orderId);
      if (known === undefined || known.state !== "waiting" || this.closed) return;
      known.tries += 1;
      this.managed(() => this.repairExits(orderId))
        .catch((err: unknown): "retry" => {
          // TWS did not confirm a cancel, did not report the position, or is not there: tried again.
          known.why = errorMessage(err);
          return "retry";
        })
        .then((outcome) => {
          // The new exits are out: TWS's word on the stop is waited for here, where no Sell, Chase or exit watch waits behind it.
          if (outcome === "placed") return this.confirmOwnExits(orderId);
          if (outcome !== "retry" || known.state !== "waiting" || this.closed) return;
          if (known.tries < this.repairTries) {
            this.repairSoon(orderId, this.repairRetryMs);
            return;
          }
          const record = this.book.get(orderId);
          if (record === undefined) {
            known.state = "left";
            return;
          }
          // A cancel TWS never answered leaves that exit reading "cancel asked for", and the bridge's own Sell waits for it.
          const legs = (["take_profit", "stop"] as const).map((which) => record.legs[which]);
          const unanswered = legs.some((leg) => leg?.status === "PendingCancel");
          const gone = known.cancelled && !unanswered && legs.some((leg) => leg !== null && isDone(leg.status));
          const what = gone ? "were cancelled and could not be sent anew" : "could not be sent anew";
          const text =
            `NO WORKING STOP: the exits of order ${orderId} ${record.ticker} ${what} (${known.why}). ` +
            (unanswered ? "Sell it in TWS: the helper's Sell waits for a cancel TWS has not confirmed" : "Sell it by hand");
          this.warnHeld(record, known, text, known.why, { tries: known.tries });
        })
        .catch((err: unknown) => {
          this.journal.write("internal_error", { where: "the repair of held exits", message: errorMessage(err) });
        });
    }, afterMs);
    this.repairTimers.add(timer);
  }

  /**
   * One try at putting a working stop and take-profit on an order whose bracket exits IB holds.
   * "retry": not yet (the buy can still fill, the position is not all there). "done": the exits
   * are in, or the bridge does no more and the order says what is true of it. Throws what stopped
   * it (a cancel not confirmed, no position): tried again.
   *
   * Until it has asked TWS to cancel an exit, leaving changes nothing and the bracket is as IB
   * holds it. From that first cancel on there is no quiet way out: it ends with a stop TWS has
   * reported working, with an order that holds nothing, or with the warning that it has no stop.
   */
  private async repairExits(orderId: number): Promise<"retry" | "done" | "placed"> {
    const known = this.heldExits.get(orderId);
    const record = this.book.get(orderId);
    if (known === undefined || record === undefined || this.closed || known.state !== "waiting") return "done";
    const { ticker, sent } = record;
    if (record.source !== "click") {
      known.state = "left";
      return "done";
    }
    this.assertOnline();
    // While the buy can still add shares the exits are not sized: its last fill, or its end, is waited for.
    const buyOver = isDone(record.status) || record.filled_qty >= sent.qty;
    if (!buyOver) {
      known.why = "the buy is still working";
      return "retry";
    }
    if (record.held_qty <= 0) return this.settleHeld(record, known);
    // Sell was clicked on it (asked on every try: a click can come between two): the order is the
    // operator's from there. A sell that IB then cancels is not placed again by the bridge, and
    // the price a Sell moved the take-profit to is not a take-profit to send anew.
    const sellClicked = (): "done" | null => {
      if (record.exit === null) return null;
      const why = "Sell was clicked on it";
      // By what the stop is now, not by what was asked of it: a cancel TWS never answered took nothing out.
      const stopGone = record.legs.stop === null || isDone(record.legs.stop.status);
      return stopGone
        ? this.warnHeld(record, known, `NO WORKING STOP: the stop of order ${orderId} ${ticker} is cancelled and none was placed, because ${why}. If it has not sold, sell it by hand`, why)
        : this.warnHeld(record, known, `IB held the exits of order ${orderId} ${ticker}; they were not sent anew: ${why}. If it has not sold, check its stop in TWS`, why);
    };
    const clicked = sellClicked();
    if (clicked !== null) return clicked;
    if (!known.cancelled) {
      // An exit sells after all: the bridge cancels nothing under that.
      const legSold = (record.legs.take_profit?.filled_qty ?? 0) > 0 || (record.legs.stop?.filled_qty ?? 0) > 0;
      if (legSold) {
        const why = "one of them has begun to sell";
        return this.warnHeld(record, known, `IB held the exits of order ${orderId} ${ticker}; they were not sent anew: ${why}. Check its stop in TWS`, why);
      }
    }
    this.assertAccount();

    // The bracket's two exits out, each confirmed by TWS, before anything goes in their place.
    for (const which of ["take_profit", "stop"] as const) await this.cancelHeldExit(record, known, which);
    if (record.held_qty <= 0) return this.settleHeld(record, known);
    // TWS answered a cancel with "it has filled": shares were sold that the fills have not shown yet.
    for (const which of ["take_profit", "stop"] as const) {
      if (record.legs[which]?.status !== "Filled") continue;
      const why = `its ${LEG_WORDS[which]} filled as it was being cancelled`;
      return this.warnHeld(record, known, `IB held the exits of order ${orderId} ${ticker}; ${why}, so nothing was sent anew. Check the position in TWS`, why);
    }
    const afterCancels = sellClicked();
    if (afterCancels !== null) return afterCancels;

    // For how many shares: what the order still holds by the book (what a held exit sold as it was
    // cancelled is off it), and never more than the account holds less what the other orders of
    // the stock hold. TWS's position can be a moment behind the fills.
    const position = await this.readPosition(record);
    if (record.held_qty <= 0) return this.settleHeld(record, known);
    const afterPosition = sellClicked();
    if (afterPosition !== null) return afterPosition;
    const others = this.book.heldByOthers(record.conid, orderId);
    const qty = Math.min(record.held_qty, position - others);
    known.positionTries += 1;
    if (qty < record.held_qty && known.positionTries <= REPAIR_POSITION_TRIES) {
      known.why = `TWS shows ${position} ${ticker} in the account, the order holds ${record.held_qty}`;
      return "retry";
    }
    if (!(qty > 0)) {
      const why = `the book has it holding ${record.held_qty}, the account in TWS holds ${position}${others > 0 ? `, other orders of ${ticker} hold ${others}` : ""}`;
      return this.warnHeld(record, known, `NO WORKING STOP: the exits of order ${orderId} ${ticker} were cancelled and none placed: ${why}. Check it in TWS`, why, {
        held: record.held_qty,
        position,
        others,
      });
    }
    return this.placeOwnExits(record, known, qty, position);
  }

  /** Cancels one exit of a bracket IB holds, and waits for TWS's word on it. An exit already over is left. */
  private async cancelHeldExit(record: OrderRecord, known: HeldExits, which: "take_profit" | "stop"): Promise<void> {
    const leg = record.legs[which];
    if (leg === null || isDone(leg.status)) return;
    // Asked again when an earlier try's cancel was never answered: TWS's "no such order" settles it.
    const again = leg.status === "PendingCancel";
    known.cancelled = true;
    // A change the bridge sent this exit a moment ago (a chase) is over with it: TWS's notice of the cancel is not that change refused.
    this.sentChanges.delete(leg.order_id);
    try {
      this.cancelAtTws(leg.order_id);
    } catch (err) {
      throw this.linkError(err, record.ticker);
    }
    this.journal.write("cancel", { order_id: record.order_id, ticker: record.ticker, leg: which, leg_order_id: leg.order_id, for: "repair", ...(again ? { again: true } : {}) });
    if (!again) this.onOrderStatus({ orderId: leg.order_id, status: "PendingCancel", filled: leg.filled_qty, remaining: 0, avgFillPrice: leg.avg_fill_price ?? 0 });
    const confirmed = await this.waitUntil(() => isDone(leg.status), this.cancelWaitMs);
    if (!confirmed) {
      throw new BridgeError(504, "cancel_pending", `TWS has not confirmed the cancel of the held ${LEG_WORDS[which]} of order ${record.order_id} within ${this.cancelWaitMs} ms`);
    }
  }

  /**
   * Sends the stop and the take-profit of the bridge's own for `qty` shares: there is no `await`
   * in here. What became of them is `confirmOwnExits`' to say: "sent anew" is said only of a stop
   * TWS has reported working; silence, a refusal, or IB holding it again end in the warning.
   */
  private async placeOwnExits(record: OrderRecord, known: HeldExits, qty: number, position: number): Promise<"done" | "placed"> {
    const { ticker, sent } = record;
    const orderId = record.order_id;
    const { stop, stop_limit: stopLimit, take_profit: target } = sent;
    const wantsStop = stop !== null && stopLimit !== null;
    const wantsTarget = target !== null;
    if (!wantsStop && !wantsTarget) {
      return this.warnHeld(record, known, `NO WORKING STOP: the exits of order ${orderId} ${ticker} were cancelled and the order has no prices to place them at. Sell it by hand`, "no exit prices");
    }
    const contract = this.contractOf(record);
    let firstId: number;
    try {
      firstId = this.link.allocateOrderIds((wantsStop ? 1 : 0) + (wantsTarget ? 1 : 0));
    } catch (err) {
      throw this.linkError(err, ticker);
    }
    const stopId = wantsStop ? firstId : null;
    const targetId = wantsTarget ? firstId + (wantsStop ? 1 : 0) : null;
    const oca = stopId !== null && targetId !== null ? `pnldash-${orderId}-${firstId}` : null;
    // What the exits they replace had come to: cancelled by the repair, or gone before its turn (by IB, or by hand).
    const were = { take_profit: record.legs.take_profit?.status ?? null, stop: record.legs.stop?.status ?? null };
    try {
      this.journal.writeOrThrow("exits_repaired", {
        order_id: orderId,
        ticker,
        qty,
        held: record.held_qty,
        position,
        oca,
        were,
        stop: stopId === null ? null : { leg_order_id: stopId, replaces: sent.order_ids.stop, stop, stop_limit: stopLimit },
        take_profit: targetId === null ? null : { leg_order_id: targetId, replaces: sent.order_ids.take_profit, price: target },
        // This line is written before anything is sent: read back with no outcome after it, nothing is known of the new stop.
        after_restart: `NO WORKING STOP KNOWN: the exits of order ${orderId} ${ticker} were being sent anew when the helper stopped. Check its stop in TWS, or sell it by hand`,
      });
    } catch (err) {
      throw new BridgeError(500, "log_failed", `the exits were NOT sent anew: the log cannot be written (${errorMessage(err)})`);
    }
    for (const old of [sent.order_ids.stop, sent.order_ids.take_profit]) if (old !== null) known.retired.add(old);
    if (stopId !== null && stop !== null && stopLimit !== null) {
      this.book.replaceStop(orderId, stopId, stop, stopLimit, true);
      known.own.add(stopId);
    }
    if (targetId !== null) {
      this.book.replaceTakeProfit(orderId, targetId, qty, true);
      known.own.add(targetId);
    }
    this.book.setExitOca(orderId, oca);
    const now = this.clock();
    // The stop first: it is the one that must be there.
    if (stopId !== null && stop !== null && stopLimit !== null) {
      const order = stopOrder(qty, stop, stopLimit, sent.outside_rth, 0, true);
      try {
        this.link.placeOrder(stopId, contract, oca === null ? order : inOcaGroup(order, oca));
        this.lastSentMs.set(stopId, now);
        this.orderQty.set(stopId, qty);
        this.sentChanges.set(stopId, { what: "stop", atMs: now, expect: { lmtPrice: stopLimit, auxPrice: stop }, fresh: true, back: {}, refused: null });
      } catch (err) {
        this.markNotWorking(stopId);
        known.ownTrouble.set(stopId, `it was not placed: ${errorMessage(err)}`);
      }
    }
    if (targetId !== null && target !== null) {
      const order = takeProfitOrder(qty, target, sent.outside_rth, 0, true);
      try {
        this.link.placeOrder(targetId, contract, oca === null ? order : inOcaGroup(order, oca));
        this.lastSentMs.set(targetId, now);
        this.orderQty.set(targetId, qty);
      } catch (err) {
        this.markNotWorking(targetId);
        known.ownTrouble.set(targetId, `it was not placed: ${errorMessage(err)}`);
      }
    }

    known.placed = { qty, stopId, targetId };
    return "placed";
  }

  /**
   * TWS's word on the stop the repair placed: working, ended, refused, or held again (which ended
   * the repair where it stood). Outside the queue of managed work: a Sell click in this time is
   * served at once, and is the end of the repair.
   */
  private async confirmOwnExits(orderId: number): Promise<void> {
    const known = this.heldExits.get(orderId);
    const record = this.book.get(orderId);
    if (known === undefined || record === undefined || known.placed === null) return;
    const { qty, stopId, targetId } = known.placed;
    const { ticker, sent } = record;
    const stopLeg = stopId === null ? null : record.legs.stop;
    const works = (): boolean => stopLeg !== null && (stopLeg.status === "Submitted" || stopLeg.status === "PreSubmitted");
    if (stopId !== null && stopLeg !== null && !known.ownTrouble.has(stopId)) {
      await this.waitUntil(
        () =>
          known.state !== "waiting" ||
          record.held_qty <= 0 ||
          record.exit !== null ||
          works() ||
          isDone(stopLeg.status) ||
          stopLeg.status === "PendingCancel" ||
          known.ownTrouble.has(stopId),
        this.repairConfirmMs,
      );
    }
    if (known.state !== "waiting") return;
    // The new take-profit sold it all in that time: there is nothing left to have a stop for.
    if (record.held_qty <= 0) {
      this.settleHeld(record, known);
      return;
    }
    if (record.exit !== null) {
      // Sell was clicked while TWS's word was waited for: the order is the operator's from there.
      known.state = "left";
      if (record.error === known.text) record.error = null;
      known.text = "";
      record.note = `IB held the bracket's exits: sent anew for ${qty}; Sell was clicked before TWS reported the stop`;
      this.journal.write("exits_working", { order_id: orderId, ticker, qty, note: record.note, error: record.error });
      this.stateChanged();
      return;
    }
    if (stopId !== null && stopLeg !== null) {
      const trouble = known.ownTrouble.get(stopId) ?? null;
      if (trouble !== null || !works()) {
        const ended = isDone(stopLeg.status) || stopLeg.status === "PendingCancel";
        const why = trouble !== null ? `the new stop: ${trouble}` : ended ? `TWS reports the new stop ${stopLeg.status}` : `TWS has not confirmed the new stop within ${this.repairConfirmMs} ms`;
        const text =
          `NO WORKING STOP: the exits of order ${orderId} ${ticker} were cancelled and could not be sent anew (${why}). ` +
          (trouble === null && !ended ? "Check its stop in TWS, or sell it by hand" : "Sell it by hand");
        this.warnHeld(record, known, text, why);
        return;
      }
    }
    known.state = "repaired";
    known.text = "";
    const { stop, take_profit: target } = sent;
    const targetTrouble = targetId === null ? null : (known.ownTrouble.get(targetId) ?? null);
    const words =
      `IB held the bracket's exits: sent anew for ${qty}` +
      (stopId !== null && stop !== null ? `, stop ${formatPrice(stop)}` : "") +
      (targetId !== null && target !== null && targetTrouble === null ? `, take-profit ${formatPrice(target)}` : "") +
      (targetTrouble !== null ? "; no take-profit" : "");
    const error = targetTrouble === null ? null : `the take-profit sent anew for order ${orderId} ${ticker} was not taken by TWS (${targetTrouble}): it has its stop and no take-profit`;
    record.error = error;
    record.note = words;
    this.journal.write("exits_working", { order_id: orderId, ticker, qty, note: words, error });
    this.say(`order ${orderId} ${ticker}: ${words}`);
    if (error !== null) this.say(error);
    this.stateChanged();
  }

  /** TWS answered one of the exits the bridge sent anew with an error that is not IB holding it. */
  private ownExitRefused(record: OrderRecord, leg: BookLeg, legOrderId: number, message: string): void {
    const known = this.heldExits.get(record.order_id);
    if (known === undefined || !known.own.has(legOrderId)) return;
    known.ownTrouble.set(legOrderId, message);
    // It is asked to cancel by its id, once: TWS's answer (cancelled, or "no such order") is its last word on it.
    this.cleanUpStop(record, legOrderId);
    // While the repair waits for TWS's word it reads this itself. After it had called the stop working:
    if (known.state === "repaired" && leg === "stop") {
      this.warnHeld(record, known, `NO WORKING STOP: TWS refused the stop sent anew for order ${record.order_id} ${record.ticker} (${message}). Sell it by hand`, message);
    }
  }

  /**
   * The stop of an order IB held exits of has ended without selling, and the bridge had not asked
   * for it (IB cancels held exits itself: XTLB's went three minutes after the buy): the shares are
   * held with no stop, and the exit watch reads a stop cancelled with nothing sold as taken off by hand.
   */
  private heldStopGone(record: OrderRecord, state: LegState, was: string | undefined): void {
    const known = this.heldExits.get(record.order_id);
    // While the repair is at work its own outcome says what is true of the order.
    if (known === undefined || known.state === "waiting") return;
    if (!isDone(state.status) || state.status === "Filled" || state.filled_qty > 0) return;
    // Old news, or a cancel the bridge asked for itself (a sell takes the stop out first).
    if (was === undefined || isDone(was) || this.askedCancel.has(state.order_id)) return;
    if (record.held_qty <= 0 || (record.exit !== null && !isDone(record.exit.status))) return;
    // The automation's take-profit for a part has sold: TWS takes the bracket's stop with that fill, and the exit watch puts its own in.
    if (record.source === "auto" && (record.legs.take_profit?.filled_qty ?? 0) > 0) return;
    const text = `NO WORKING STOP: the stop of order ${record.order_id} ${record.ticker} is gone (TWS reports it ${state.status}) with ${record.held_qty} shares held. Sell it by hand`;
    this.warnHeld(record, known, text, `the stop ended ${state.status}`);
  }

  /**
   * A held exit sold shares after TWS had called it cancelled and the new exits were in: those are
   * now for more than the order holds, and a sell for more than is held opens a short. They are
   * cancelled, and the order says it has no stop.
   */
  private retiredExitFilled(record: OrderRecord, legOrderId: number): void {
    const known = this.heldExits.get(record.order_id);
    if (known === undefined || !known.retired.has(legOrderId) || known.own.size === 0 || record.held_qty <= 0) return;
    for (const id of known.own) this.cleanUpStop(record, id);
    const why = "a held exit sold more shares after it was cancelled";
    this.warnHeld(
      record,
      known,
      `NO WORKING STOP: ${why}, so the exits sent anew for order ${record.order_id} ${record.ticker} were for more than the ${record.held_qty} it holds and were cancelled. Sell it by hand`,
      why,
    );
  }

  /** An order IB held exits of holds nothing any more: its warning comes off. */
  private heldFlat(record: OrderRecord): void {
    const known = this.heldExits.get(record.order_id);
    if (known === undefined || known.state === "waiting" || known.text === "") return;
    if (record.held_qty > 0 || record.filled_qty <= 0) return;
    this.settleHeld(record, known);
  }

  // ------------------------------------------------- exits left behind
  //
  // An order that holds nothing any more must have no sell order of its own left working: such
  // an order (a stop, most likely) would sell shares that are not there, and open a short. TWS
  // cancels the other exit of a bracket itself when one fills. This is the net under that: if a
  // sell order of a flat order is still working after a grace period, the bridge cancels it,
  // once, by its id. It never sends anything but that cancel, and never for an order that still
  // holds shares or whose buy can still fill.

  /**
   * The sell orders of this bracket that work on nothing: none unless the buy is over (it can
   * add no more shares: TWS has said it ended, or it has filled in full), it bought something,
   * and all of that has been sold.
   */
  private looseExits(record: OrderRecord): Array<{ leg: BookLeg; orderId: number }> {
    const buyOver = isDone(record.status) || record.filled_qty >= record.sent.qty;
    if (!(record.filled_qty > 0) || record.held_qty > 0 || !buyOver) return [];
    return this.book
      .sellOrders(record.order_id)
      .filter(({ leg, state }) => {
        if (isDone(state.status)) return false;
        // An order that has sold its whole quantity is over, also before TWS has said "Filled"
        // (after a restart TWS reports the fills of an order it has finished, not its status).
        const whole =
          leg === "exit"
            ? record.exit?.order_id === state.order_id
              ? record.exit.qty
              : Number.POSITIVE_INFINITY
            : leg === "take_profit"
              ? (record.sent.take_profit_qty ?? record.sent.qty)
              : record.sent.qty;
        return state.filled_qty < (this.orderQty.get(state.order_id) ?? whole);
      })
      .map(({ leg, state }) => ({ leg, orderId: state.order_id }));
  }

  /**
   * Looks at an order after anything changed on it. The first time it is seen flat with a sell
   * order still working, the grace period starts; when none is working any more, the watch ends.
   * `loose_exit` on the record is true from the end of the grace period until then.
   */
  private watchFlat(record: OrderRecord): void {
    const id = record.order_id;
    const watch = this.flatWatches.get(id);
    if (this.looseExits(record).length === 0) {
      if (watch !== undefined) {
        if (watch.timer !== null) clearTimeout(watch.timer);
        this.flatWatches.delete(id);
      }
      record.loose_exit = false;
      return;
    }
    if (watch !== undefined) {
      // The grace period is over and something works (again): a sell order that came back to
      // life after it, say. What has not been asked to cancel yet is asked now.
      if (watch.due) this.cancelLooseExits(record);
      return;
    }
    if (this.closed || !this.link.isReady()) return;
    const started: FlatWatch = { timer: null, due: false };
    started.timer = setTimeout(() => {
      started.timer = null;
      if (this.flatWatches.get(id) !== started) return;
      started.due = true;
      try {
        this.cancelLooseExits(record);
      } catch (err) {
        // A timer has nobody to answer to: said and logged, never thrown.
        this.journal.write("internal_error", { where: "exit clean-up", message: errorMessage(err) });
        console.error("tws-bridge: error in the exit clean-up:", err);
      }
    }, this.exitGraceMs);
    this.flatWatches.set(id, started);
  }

  /**
   * The grace period is over: every sell order of the flat order that is still working, and has
   * not been asked to cancel before, is cancelled. One cancel per order id, ever; nothing else is
   * sent. TWS's answer (cancelled, or "no such order") ends it.
   */
  private cancelLooseExits(record: OrderRecord): void {
    const id = record.order_id;
    for (const { leg, orderId } of this.looseExits(record)) {
      const ref = this.book.findLeg(orderId);
      // A cancel already asked for (by this, or by a `/sell` that had to cancel the stop first) is not asked twice.
      if (ref === undefined || ref.state.status === "PendingCancel" || this.cleanedUp.has(orderId)) continue;
      try {
        this.cancelAtTws(orderId);
      } catch {
        // Not connected: nothing went out. The order is looked at again when TWS is back.
        continue;
      }
      this.cleanedUp.add(orderId);
      const why =
        `order ${id} holds nothing any more (${record.filled_qty} bought, all sold) and its ${LEG_WORDS[leg]} order ${orderId} ` +
        `was still working ${this.exitGraceMs} ms later`;
      const note = `${why}: the bridge cancelled it`;
      record.note = note;
      this.journal.write("exit_cleanup", { order_id: id, ticker: record.ticker, leg, leg_order_id: orderId, why, note });
      this.say(`order ${id} ${record.ticker}: ${LEG_WORDS[leg]} order ${orderId} left working on nothing: cancelled`);
      this.onOrderStatus({
        orderId,
        status: "PendingCancel",
        filled: ref.state.filled_qty,
        remaining: 0,
        avgFillPrice: ref.state.avg_fill_price ?? 0,
      });
    }
    record.loose_exit = this.looseExits(record).length > 0;
  }

  /** Every order on the book is looked at afresh: at a connection, once TWS has had the grace period to report. */
  private watchAllFlat(): void {
    this.endFlatWatches();
    for (const record of this.book.all()) this.watchFlat(record);
  }

  private endFlatWatches(): void {
    for (const watch of this.flatWatches.values()) {
      if (watch.timer !== null) clearTimeout(watch.timer);
    }
    this.flatWatches.clear();
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ------------------------------------------------------------ contracts

  private ibContract(contract: ResolvedContract): Contract {
    return {
      conId: contract.conid,
      symbol: contract.symbol,
      secType: SecType.STK,
      exchange: "SMART",
      currency: "USD",
    };
  }

  private async resolveContract(ticker: string): Promise<ResolvedContract> {
    const now = this.clock();
    const cached = this.contracts.get(ticker);
    if (cached !== undefined && now - cached.at >= 0 && now - cached.at < CONTRACT_CACHE_MS) return cached.contract;

    // TWS writes a class share with a space where the tape uses a dot.
    const symbol = ticker.replaceAll(".", " ");
    let details: ContractDetails[];
    try {
      details = await this.link.contractDetails(
        { symbol, secType: SecType.STK, exchange: "SMART", currency: "USD" },
        this.contractTimeoutMs,
      );
    } catch (err) {
      if (err instanceof TwsRequestError) {
        if (err.code === CODE_NO_SECURITY) {
          throw new BridgeError(404, "unknown_ticker", `TWS knows no US stock ${ticker}`);
        }
        throw new BridgeError(502, "tws_error", `TWS could not look up ${ticker}: ${err.message} (code ${err.code})`);
      }
      throw this.linkError(err, ticker);
    }
    const contract = pickContract(ticker, symbol, details);
    this.contracts.set(ticker, { contract, at: now });
    this.conidTickers.set(contract.conid, ticker);
    return contract;
  }

  private linkError(err: unknown, ticker: string): BridgeError {
    if (err instanceof BridgeError) return err;
    if (err instanceof NotConnectedError) {
      return new BridgeError(503, "tws_down", `TWS is not connected: nothing was sent for ${ticker}`);
    }
    if (err instanceof TwsTimeoutError) return new BridgeError(504, "tws_timeout", err.message);
    return new BridgeError(502, "tws_error", `TWS call failed for ${ticker}: ${errorMessage(err)}`);
  }

  // ---------------------------------------------------- events from TWS

  private onUp(accounts: string[], nextValidId: number): void {
    this.upSinceMs = this.clock();
    this.journal.write("tws_up", { accounts: accounts.map(maskAccount), paper: isPaper(accounts), next_order_id: nextValidId });
    this.say(`TWS connected on port ${this.config.tws.port}${this.describeAccounts(accounts)}`);
    // Catch up on orders placed earlier today: reads only, nothing is ever sent again.
    this.syncOrdersIfAny();
    // An order that holds nothing with a sell order of its own still working, by the book as it
    // was rebuilt from the log or left by the last connection: TWS gets the grace period to say
    // otherwise (its open orders and today's fills are on their way), then that order is cancelled.
    this.watchAllFlat();
    this.bounce.onLinkUp();
    this.tell("the connection listener", () => this.onLinkUp?.());
  }

  /** TWS got its IBKR server connection back (1101 / 1102, e.g. after laptop sleep or Wi-Fi drop). */
  private onServerLinkBack(): void {
    this.syncOrdersIfAny();
  }

  private syncOrdersIfAny(): void {
    if (this.book.ordersForDisplay(nyDate(this.clock())).length > 0) {
      this.syncStartedMs = this.clock();
      this.pendingReconcileOpenIds = null;
      try {
        this.link.syncOrders();
      } catch {
        this.syncStartedMs = null;
        // Dropped again already.
      }
    }
  }

  /**
   * After a sync's `openOrderEnd` and `execDetailsEnd`: any holding order whose buy is done and
   * none of whose legs are open in TWS is checked against live TWS positions. If every account
   * reports 0 shares for that contract, the order is reconciled closed so it clears from the UI
   * (e.g. a take-profit that filled while the laptop slept and TWS omitted from `reqExecutions`).
   */
  private async onSyncEnd(openOrderIds: Set<number>): Promise<void> {
    if (this.closed || !this.link.isReady() || this.link.isServerLinkLost()) return;
    const syncMs = this.syncStartedMs;
    const candidates = this.reconcileCandidates(openOrderIds, syncMs);
    if (candidates.length === 0) return;

    const accounts = this.link.getAccounts();
    if (accounts.length === 0) {
      this.pendingReconcileOpenIds = openOrderIds;
      return;
    }

    let rows: PositionRow[];
    try {
      rows = await this.link.positions(this.positionTimeoutMs);
    } catch {
      // Timed out or dropped: leave the book alone rather than guessing.
      return;
    }
    if (this.closed || !this.link.isReady() || this.link.isServerLinkLost()) return;
    const freshAccounts = this.link.getAccounts();
    if (freshAccounts.length === 0) return;

    for (const record of candidates) {
      // Re-check after the await: a late fill or new order may have arrived meanwhile.
      if (record.held_qty <= 0) continue;
      if (this.maxPositionForConid(rows, freshAccounts, record.conid) !== 0) continue;
      const heldWas = record.held_qty;
      const reconciled = this.book.reconcileClosed(record.order_id, "closed in TWS (no open exits, position 0)");
      if (reconciled === null) continue;
      this.journal.write("order_reconciled", {
        order_id: reconciled.order_id,
        ticker: reconciled.ticker,
        held_was: heldWas,
        note: reconciled.note,
      });
      this.say(`reconciled ${reconciled.ticker} order ${reconciled.order_id}: closed in TWS (position 0)`);
      this.stateChanged();
      this.changed(reconciled);
    }
  }

  private reconcileCandidates(openOrderIds: Set<number>, syncMs: number | null): OrderRecord[] {
    return this.book.all().filter((record) => {
      if (record.held_qty <= 0) return false;
      if (!(isDone(record.status) || record.filled_qty >= record.sent.qty)) return false;
      if (syncMs !== null && Date.parse(record.placed_at) > syncMs) return false;
      const ids = [record.order_id, ...this.book.sellOrders(record.order_id).map((s) => s.state.order_id)];
      return !ids.some((id) => openOrderIds.has(id));
    });
  }

  /**
   * The largest share count any account holds for `conid`, or null if any row for `conid` is
   * unreadable (NaN). Conservative for reconciliation: an order is only marked flat when every
   * account reports 0 (or <= 0) shares.
   */
  private maxPositionForConid(rows: PositionRow[], accounts: string[], conid: number): number | null {
    const byAccount = new Map<string, number>();
    for (const account of accounts) byAccount.set(account, 0);
    for (const row of rows) {
      if (row.conid !== conid) continue;
      if (!Number.isFinite(row.position)) return null;
      byAccount.set(row.account, row.position);
    }
    let maxHeld = 0;
    for (const held of byAccount.values()) {
      if (held > maxHeld) maxHeld = held;
    }
    return maxHeld;
  }

  /** Calls a listener of the automation's; what it throws is logged and goes no further. */
  private tell(where: string, call: () => void): void {
    try {
      call();
    } catch (err) {
      this.journal.write("internal_error", { where, message: errorMessage(err) });
      console.error(`tws-bridge: error in ${where}:`, err);
    }
  }

  private changed(record: OrderRecord): void {
    if (this.onOrderChanged !== null) this.tell("the order listener", () => this.onOrderChanged?.(record));
    for (const listener of [...this.orderListeners]) this.tell("an order listener", () => listener(record));
  }

  /**
   * One more listener for "an order changed", beside the exit watch's `onOrderChanged`: the
   * automation's own, which counts a range's trades and cancels its waiting buys when it has had
   * them. Returns the way to take it off again.
   */
  addOrderListener(listener: (record: OrderRecord) => void): () => void {
    this.orderListeners.add(listener);
    return () => {
      this.orderListeners.delete(listener);
    };
  }

  private onAccounts(accounts: string[]): void {
    if (!this.link.isReady()) return;
    this.journal.write("tws_accounts", { accounts: accounts.map(maskAccount), paper: isPaper(accounts) });
    this.say(`TWS account${this.describeAccounts(accounts)}`);
    if (accounts.length > 0 && this.pendingReconcileOpenIds !== null) {
      const openIds = this.pendingReconcileOpenIds;
      this.pendingReconcileOpenIds = null;
      void this.onSyncEnd(openIds);
    }
  }

  private describeAccounts(accounts: string[]): string {
    if (accounts.length === 0) return "";
    const kind = isPaper(accounts) ? "paper" : "LIVE";
    return `: ${accounts.map(maskAccount).join(", ")} (${kind})`;
  }

  private onDown(reason: string): void {
    this.upSinceMs = null;
    this.endGroupReport();
    this.conidLookups.clear();
    this.conidUnknown.clear();
    this.lastFocus.clear();
    this.groupTrail.clear();
    this.unnamedOnConsole.clear();
    this.syncStartedMs = null;
    this.pendingReconcileOpenIds = null;
    // What TWS made of a change sent just before the drop is not known. Nothing waits for its
    // answer any more; TWS's own report of the orders after the reconnect sets the book right.
    this.sentChanges.clear();
    for (const done of [...this.wordWaiters.values()]) done();
    this.stateChanged();
    // Nothing can be cancelled while TWS is away: the orders are looked at again when it is back.
    this.endFlatWatches();
    this.bounce.onLinkDown();
    this.journal.write("tws_down", { reason });
    this.say(`TWS not connected: ${reason} (retrying)`);
    this.tell("the connection listener", () => this.onLinkDown?.());
  }

  private onNote(kind: string, noteFields: Record<string, unknown>): void {
    this.journal.write(kind, noteFields);
    if (kind === "display_group_error") {
      this.say(`TWS refused display group ${String(noteFields["group"])}: ${String(noteFields["message"])}`);
    }
  }

  // ------------------------------------------------------ display groups
  //
  // Which numbered group shows which ticker, so `displayGroup` can be set without guessing. The
  // link subscribes to every group TWS lists; here the contract ids become tickers and the
  // console is told once per connection. All of it is reading: nothing here can change a window,
  // and its messages wait their turn in the link's background queue, behind any click.

  /** What each display group shows now, with contract ids turned into tickers where known. */
  private groupReadings(): GroupReading[] {
    return this.link.getDisplayGroupContents().map(({ id, contractInfo }) => {
      if (contractInfo === null) return { id, shows: null, answered: false };
      const content = parseContractInfo(contractInfo);
      if (content.kind === "none") return { id, shows: null, answered: true };
      if (content.kind === "combo") return { id, shows: "combo", answered: true };
      if (content.kind === "other") return { id, shows: content.text, answered: true };
      return { id, shows: this.conidTickers.get(content.conid) ?? contractInfo, answered: true };
    });
  }

  /** TWS has listed its groups: the report is due when they have all answered, or after the wait. */
  private onDisplayGroups(): void {
    if (this.groupReport !== null) return;
    const report: { timer: NodeJS.Timeout | null; said: boolean } = { timer: null, said: false };
    this.groupReport = report;
    report.timer = setTimeout(() => {
      report.timer = null;
      if (this.groupReport === report) this.sayDisplayGroups();
    }, this.groupReportMs);
    this.maybeSayDisplayGroups();
  }

  private onDisplayGroupShows(group: number, contractInfo: string, detail: DisplayGroupEvent): void {
    const content = parseContractInfo(contractInfo);
    this.noteGroupEvent(group, contractInfo, content, detail);
    if (content.kind === "contract") this.lookUpConid(content.conid, content.exchange);
    this.maybeSayDisplayGroups();
  }

  /**
   * Writes what a group now shows to the log, every time TWS says so, and for the configured
   * group to the console as well: the trail to hold a `/focus` against. Nothing is thinned out;
   * only an event that repeats the one before it word for word, with no `/focus` in between, is
   * left out.
   *
   * `cause` is "focus" when the event names the contract a `/focus` sent to that group within the
   * last 2 s, "initial" for the first thing a group says on a connection, and "tws" otherwise
   * (the operator, or TWS itself, changed it).
   */
  private noteGroupEvent(group: number, contractInfo: string, content: GroupContent, detail: DisplayGroupEvent): void {
    const focus = this.lastFocus.get(group);
    const focusSeq = focus?.seq ?? 0;
    const before = this.groupTrail.get(group);
    if (before !== undefined && before.raw === detail.raw && before.focusSeq === focusSeq) return;
    this.groupTrail.set(group, { raw: detail.raw, focusSeq });

    const ticker = content.kind === "contract" ? (this.conidTickers.get(content.conid) ?? null) : null;
    const sinceFocus = focus === undefined ? Number.NaN : this.clock() - focus.atMs;
    const followsFocus =
      focus !== undefined &&
      content.kind === "contract" &&
      content.conid === focus.conid &&
      sinceFocus >= 0 &&
      sinceFocus <= FOCUS_ANSWER_MS;
    const cause = followsFocus ? "focus" : before === undefined ? "initial" : "tws";
    this.journal.write("display_group_shows", {
      group,
      contract_info: detail.raw.slice(0, 256),
      ticker,
      request_id: detail.requestId,
      cause,
    });

    // The console: the configured group only, and not its first reading (the report covers that).
    if (group !== this.config.displayGroup || cause === "initial") return;
    let what: string;
    if (content.kind === "none") what = "nothing";
    else if (content.kind === "combo") what = "a combo";
    else if (ticker !== null) what = `${ticker} (${contractInfo})`;
    else what = contractInfo;
    if (content.kind === "contract" && ticker === null) this.unnamedOnConsole.add(content.conid);
    this.say(`group ${group} now shows ${what} ${cause === "focus" ? "← focus" : "← changed in TWS"}`);
  }

  /** A contract id now has its ticker: logged, and said if the console showed the bare number. */
  private onConidNamed(conid: number, ticker: string): void {
    this.journal.write("display_group_ticker", { conid, ticker });
    if (!this.unnamedOnConsole.delete(conid)) return;
    const group = this.config.displayGroup;
    const shown = this.link.getDisplayGroupContents().find((content) => content.id === group)?.contractInfo;
    const content = shown === null || shown === undefined ? null : parseContractInfo(shown);
    if (content?.kind === "contract" && content.conid === conid) this.say(`group ${group}: ${shown} is ${ticker}`);
  }

  /**
   * Asks TWS, in the background and once, which ticker a contract id is. The exchange the group
   * named goes with it: the pair is how TWS itself identifies what the window shows.
   */
  private lookUpConid(conid: number, exchange: string): void {
    if (this.conidTickers.has(conid) || this.conidUnknown.has(conid) || this.conidLookups.has(conid)) return;
    this.conidLookups.add(conid);
    const queued = this.link.inBackground(() => {
      // By the time its turn comes the operator may have moved on: then nobody needs the answer.
      const shown = this.link.getDisplayGroupContents().some(({ contractInfo }) => {
        const content = contractInfo === null ? null : parseContractInfo(contractInfo);
        return content?.kind === "contract" && content.conid === conid;
      });
      if (!shown) {
        this.conidLookups.delete(conid);
        return;
      }
      let lookup: Promise<ContractDetails[]>;
      try {
        lookup = this.link.contractDetails(
          exchange === "" ? { conId: conid } : { conId: conid, exchange },
          this.groupLookupTimeoutMs,
        );
      } catch {
        this.conidLookups.delete(conid);
        return;
      }
      lookup.then(
        (details) => {
          this.conidLookups.delete(conid);
          const ticker = tickerOfConid(conid, details);
          if (ticker === null) {
            this.conidUnknown.add(conid);
          } else {
            this.conidTickers.set(conid, ticker);
            this.onConidNamed(conid, ticker);
          }
          this.maybeSayDisplayGroups();
        },
        (err: unknown) => {
          // TWS refused or was slow: the group keeps reading as "<conid>@<exchange>". A dropped
          // connection is no answer at all: the next connection may ask again.
          this.conidLookups.delete(conid);
          if (!(err instanceof NotConnectedError)) this.conidUnknown.add(conid);
          this.maybeSayDisplayGroups();
        },
      );
    });
    if (!queued) this.conidLookups.delete(conid);
  }

  /** Says the report as soon as every listed group has answered and no ticker is still on its way. */
  private maybeSayDisplayGroups(): void {
    if (this.groupReport === null || this.groupReport.said) return;
    const listed = this.link.getDisplayGroups();
    if (listed === null) return;
    for (const { id, contractInfo } of this.link.getDisplayGroupContents()) {
      if (!listed.includes(id)) continue;
      if (contractInfo === null) return;
      const content = parseContractInfo(contractInfo);
      if (content.kind !== "contract") continue;
      if (!this.conidTickers.has(content.conid) && !this.conidUnknown.has(content.conid)) return;
    }
    this.sayDisplayGroups();
  }

  private sayDisplayGroups(): void {
    const report = this.groupReport;
    if (report === null || report.said || !this.link.isReady()) return;
    report.said = true;
    if (report.timer !== null) {
      clearTimeout(report.timer);
      report.timer = null;
    }
    const listed = this.link.getDisplayGroups() ?? [];
    const readings = this.groupReadings().filter((group) => listed.includes(group.id));
    for (const line of describeDisplayGroups(this.config.displayGroup, readings)) this.say(line);
    this.journal.write("display_groups_shown", { display_group: this.config.displayGroup, groups: readings });
  }

  private endGroupReport(): void {
    if (this.groupReport === null) return;
    if (this.groupReport.timer !== null) clearTimeout(this.groupReport.timer);
    this.groupReport = null;
  }

  private onOrderStatus(event: OrderStatusEvent): void {
    const existing = this.book.findLeg(event.orderId);
    const was = existing?.state.status;
    const ref = this.book.applyStatus(event);
    if (ref !== null) {
      const { record, leg, state } = ref;
      this.journal.write("order_status", {
        order_id: record.order_id,
        ticker: record.ticker,
        leg,
        leg_order_id: event.orderId,
        status: state.status,
        filled: state.filled_qty,
        avg_fill_price: state.avg_fill_price,
        ...(event.whyHeld !== undefined ? { why_held: event.whyHeld } : {}),
        ...(leg === "parent" ? { alert_price: record.asked.alert_price, slip_pct: record.slip_pct } : {}),
      });
      if (leg === "parent") {
        if (isDone(state.status) || state.status === "PendingCancel" || state.filled_qty > 0) {
          this.stopEmaFollow(record.order_id, null);
        }
        this.noteExpiry(record);
        this.ackWaiters.get(record.order_id)?.();
      }
      if (leg === "stop") this.heldStopGone(record, state, was);
      this.heldFlat(record);
      this.watchFlat(record);
    }
    // IBKR sometimes holds a bracket's SELL exit for short-sale locate (`whyHeld = "locate"`)
    // silently on `orderStatus` without emitting error 404 — often as a second `PreSubmitted`
    // event (`child` -> `locate`) where `applyStatus` returned null. Check `existing` too so
    // silent locate holds trigger the same warning and automatic exit repair as error 404.
    const legRef = ref ?? existing;
    let locateTriggered = false;
    if (
      legRef !== undefined &&
      !isDone(event.status) &&
      event.status !== "PendingCancel" &&
      isLocateHeld(event.whyHeld) &&
      (legRef.leg === "take_profit" || legRef.leg === "stop")
    ) {
      const { record, leg } = legRef;
      const known = this.heldExits.get(record.order_id);
      if (known === undefined || (known.own.has(event.orderId) && !known.ownTrouble.has(event.orderId))) {
        this.journal.write("order_held", {
          order_id: record.order_id,
          ticker: record.ticker,
          leg,
          leg_order_id: event.orderId,
          code: HELD_FOR_LOCATE_CODE,
          message: `orderStatus whyHeld=${event.whyHeld} (status ${event.status})`,
          why_held: event.whyHeld,
        });
      }
      this.exitsHeld(record, leg, event.orderId);
      locateTriggered = true;
    }
    // TWS's word on the order, also when it only repeats itself: whoever waits on this order looks again.
    this.heard(event.orderId);
    this.stateChanged();
    const changedRecord = ref?.record ?? (locateTriggered ? legRef?.record : undefined);
    if (changedRecord !== undefined) this.changed(changedRecord);
  }

  /**
   * A stop entry that has ended Cancelled with nothing filled, at (or after) its time, and that
   * the bridge was not asked to cancel, has expired: IB cancelled it as it was told to. The order
   * gets a note that says so, once, and the log a line that brings the note back at a start.
   * Nothing is sent: the alert is free again by the usual rule (ended, nothing filled).
   */
  private noteExpiry(record: OrderRecord): void {
    const id = record.order_id;
    if (record.sent.good_until === null) return;
    if (record.status !== "Cancelled" || record.filled_qty > 0) return;
    if (this.book.isExpired(id) || this.book.cancelAsked(id)) return;
    const untilMs = Date.parse(record.sent.good_until);
    if (!Number.isFinite(untilMs) || this.clock() < untilMs - EXPIRY_CLOCK_SLACK_MS) return;
    const note = `expired unfilled at ${nyTime(untilMs)} New York`;
    this.book.markExpired(id);
    record.note = note;
    this.journal.write("entry_expired", { order_id: id, ticker: record.ticker, good_until: record.sent.good_until, note });
    this.say(`order ${id} ${record.ticker}: the ${record.entry === "stop" ? "stop entry" : record.entry === "limit" ? "limit entry" : "buy"} ${note}`);
  }

  /**
   * TWS's own report of one of our orders: its price and quantity as TWS has them now. It comes
   * after the bridge places or changes an order, after a change made by hand in TWS, and for
   * every open order when the bridge connects.
   *
   * The book follows it: whatever the bridge sent last, what TWS says an order is, it is. So a
   * buy dragged to another price in TWS is chased from that price, and a change TWS did not take
   * does not stay on the book. A report that shows the change the bridge sent is also what ends
   * the wait for a refusal of it.
   */
  private onOpenOrder(event: OpenOrderEvent): void {
    const ref = this.book.findLeg(event.orderId);
    if (ref === undefined) return;
    const { record, leg } = ref;
    // Our buy is a buy and every other order of a bracket a sell: anything else is not that order.
    if (event.action !== null && event.action !== (leg === "parent" ? "BUY" : "SELL")) return;

    const qty = positive(event.totalQuantity);
    const { sent } = record;
    if (qty !== null) {
      // What the bridge took the order's size to be, before TWS's word replaces it.
      const believed = this.orderQty.get(event.orderId) ?? null;
      this.orderQty.set(event.orderId, qty);
      // TWS's own size of each order, in the log once and at every change (2026-12-04: TWS's order list
      // showed a take-profit sent for a quarter of the shares at the buy's whole size, and nothing
      // had written down what TWS itself reported).
      if (this.reportedQty.get(event.orderId) !== qty) {
        this.reportedQty.set(event.orderId, qty);
        this.journal.write("tws_qty", { order_id: record.order_id, ticker: record.ticker, leg, leg_order_id: event.orderId, qty, was: believed });
      }
    }
    const limit = positive(event.lmtPrice);
    const aux = positive(event.auxPrice);
    const prices: PriceChange = {};
    if (leg === "parent") {
      if (limit !== null && differs(limit, sent.limit)) prices.limit = limit;
      // A stop entry's trigger is the buy's stop price.
      if (aux !== null && sent.trigger !== null && differs(aux, sent.trigger)) prices.trigger = aux;
      if (qty !== null && Number.isInteger(qty) && qty !== sent.qty) prices.qty = qty;
    } else if (leg === "take_profit") {
      if (limit !== null && sent.take_profit !== null && differs(limit, sent.take_profit)) prices.take_profit = limit;
      if (qty !== null && Number.isInteger(qty) && sent.take_profit !== null && qty !== sent.take_profit_qty) prices.take_profit_qty = qty;
    } else if (leg === "stop") {
      if (aux !== null && sent.stop !== null && differs(aux, sent.stop)) prices.stop = aux;
      if (limit !== null && sent.stop_limit !== null && differs(limit, sent.stop_limit)) prices.stop_limit = limit;
    }
    // The order a `/sell` works through (the take-profit leg, or its own) carries the sell's limit.
    const selling = record.exit;
    const exit =
      selling !== null && selling.order_id === event.orderId && limit !== null && differs(limit, selling.limit)
        ? { ...selling, limit }
        : undefined;

    const change = this.sentChanges.get(event.orderId);
    if (change !== undefined) {
      const taken =
        limit !== null &&
        !differs(limit, change.expect.lmtPrice) &&
        (change.expect.auxPrice === null || (aux !== null && !differs(aux, change.expect.auxPrice))) &&
        (change.expect.qty === undefined || (qty !== null && qty === change.expect.qty));
      if (taken) {
        this.sentChanges.delete(event.orderId);
      } else {
        // TWS's word on the order while the change is still unanswered (a report from before it
        // took the change, or a price it set itself): if it then refuses the change, this, not
        // what the book had before, is what the order is.
        if (leg === "parent" && limit !== null) change.back = { ...change.back, limit };
        if (leg === "take_profit" && limit !== null) change.back = { ...change.back, take_profit: limit };
        if (leg === "stop" && aux !== null) change.back = { ...change.back, stop: aux };
        if (leg === "stop" && limit !== null) change.back = { ...change.back, stop_limit: limit };
        if (change.backExit !== undefined && change.backExit !== null && limit !== null) {
          change.backExit = { ...change.backExit, limit };
        }
      }
    }

    if (Object.keys(prices).length > 0 || exit !== undefined) {
      this.book.setPrices(record.order_id, prices);
      if (exit !== undefined) this.book.setExit(record.order_id, exit);
      this.journal.write("order_open", {
        order_id: record.order_id,
        ticker: record.ticker,
        leg,
        leg_order_id: event.orderId,
        prices,
        ...(exit !== undefined ? { exit: { ...exit } } : {}),
      });
    }
    this.heard(event.orderId);
    this.stateChanged();
    this.changed(record);
  }

  private onExecution(event: ExecutionEvent): void {
    const ref = this.book.applyExecution(event);
    if (ref === null) return;
    this.stateChanged();
    const { record, leg, state } = ref;
    if (leg === "parent" && state.filled_qty > 0) this.stopEmaFollow(record.order_id, null);
    this.watchFlat(record);
    this.journal.write("fill", {
      order_id: record.order_id,
      ticker: record.ticker,
      leg,
      leg_order_id: event.orderId,
      exec_id: event.execId,
      shares: event.shares,
      price: event.price,
      cum_qty: state.filled_qty,
      avg_price: state.avg_fill_price,
      exec_time: event.time,
      ...(leg === "parent" ? { alert_price: record.asked.alert_price, slip_pct: record.slip_pct } : {}),
    });
    this.say(
      `fill ${record.ticker} (${leg}): ${event.shares} @ ${formatPrice(event.price)}` +
        (leg === "parent" && record.slip_pct !== null ? `, slip ${record.slip_pct}% against the alert` : ""),
    );
    if (leg !== "parent") {
      this.noteOversold(record);
      if (leg === "exit") this.retiredExitFilled(record, event.orderId);
      this.heldFlat(record);
    }
    this.changed(record);
  }

  private onOrderMessage(event: OrderMessageEvent): void {
    const ref = this.book.findLeg(event.orderId);
    if (ref === undefined) {
      this.journal.write("tws_message", { id: event.orderId, code: event.code, message: event.message });
      return;
    }
    const { record, leg, state } = ref;
    const message = `${LEG_WORDS[leg]}: ${event.message} (code ${event.code})`;
    const entry = { order_id: record.order_id, ticker: record.ticker, leg, leg_order_id: event.orderId, code: event.code, message };
    const change = this.sentChanges.get(event.orderId);
    // TWS says it has no such order. About a buy or a `/sell` order that settles it; about an
    // exit of a bracket it does when it answers a cancel the bridge itself asked for, or a move
    // of the stop by the exit watch: a stop TWS took away while the bridge was not connected is
    // never reported as ended, and "no such order" to the move is how the bridge learns it is gone.
    const notFound =
      ORDER_NOT_FOUND_CODES.has(event.code) &&
      (leg === "parent" || leg === "exit" || state.status === "PendingCancel");

    // Is this TWS's answer to a change the bridge sent to this order a moment ago? Then it is
    // the change that was refused, not the order: the order stands as it stood, and so must the
    // book. A message about a cancel the bridge asked for is about that cancel.
    // IB holding an exit is about the order, not about a change (a chase, a move for a sell) the
    // bridge sent it a moment before: that change stands in TWS, so the book is not put back.
    const held = event.code === HELD_FOR_LOCATE_CODE && (leg === "take_profit" || leg === "stop");
    // The same message about an order that is over (an exit the repair took out, say): nothing to act on.
    if (event.code === HELD_FOR_LOCATE_CODE && leg === "exit" && isDone(state.status)) {
      this.journal.write("order_held", entry);
      return;
    }
    // That change is not waited on any more either: a later word about the order is not its answer.
    if (held && change !== undefined && !change.fresh) this.sentChanges.delete(event.orderId);
    if (change !== undefined && !(held && !change.fresh)) {
      const cancelAsked = state.status === "PendingCancel";
      const inTime = this.clock() - change.atMs <= CHANGE_ANSWER_MS;
      const saysNo = !event.nonFatal || CHANGE_REFUSED_NOTICE_CODES.has(event.code);
      if (cancelAsked || !inTime) {
        this.sentChanges.delete(event.orderId);
      } else if (saysNo) {
        this.sentChanges.delete(event.orderId);
        change.refused = message;
        if (!change.fresh) {
          this.changeRefused(record, leg, event, change, message);
          if (notFound) this.markNotWorking(event.orderId);
          this.heard(event.orderId);
          this.stateChanged();
          return;
        }
        // A new sell order TWS refused: handled below like any refused order.
      }
    }

    if (event.nonFatal || CANCEL_NOTICE_CODES.has(event.code)) {
      // A notice about the buy of a stop entry that expired ("Order Canceled", say) does not take
      // the place of the note that says it expired.
      if (!(leg === "parent" && this.book.isExpired(record.order_id))) record.note = message;
      this.journal.write("order_note", entry);
      // TWS has no such order (the answer to a cancel of one it refused outright, or that never
      // reached it): no status will ever come for it, so it gets its final one here.
      if (notFound) this.markNotWorking(event.orderId);
      else this.cancelFoundItOver(event, leg, state.status);
      // A notice about a cancel is TWS's word on the order; a warning is not.
      if (!event.nonFatal) this.heard(event.orderId);
      this.stateChanged();
      return;
    }
    if (held && (leg === "take_profit" || leg === "stop")) {
      // IB holds an exit of the bracket: by what has been seen, its stop does not work from here
      // on. The warning is the order's error, and its own log lines are what a restart reads: TWS's
      // line is kept in the log under a name a restart does not take for the order's error.
      this.journal.write("order_held", entry);
      this.exitsHeld(record, leg, event.orderId);
    } else {
      record.error = message;
      this.journal.write("order_error", entry);
      this.say(`order ${record.order_id} ${record.ticker} refused by TWS: ${message}`);
      this.ownExitRefused(record, leg, event.orderId, message);
    }
    if (leg === "exit") this.cleanUpSell(record, event.orderId);
    else if (!held && change?.fresh === true && (leg === "stop" || leg === "take_profit")) {
      this.cleanUpStop(record, event.orderId);
    } else this.cleanUp(record);
    this.ackWaiters.get(record.order_id)?.();
    this.heard(event.orderId);
    this.stateChanged();
  }

  /**
   * TWS's answer to a cancel the bridge asked for: "cannot be cancelled, state: Cancelled" (or
   * Filled). The order was over already, and TWS has just said in which way: that is its status.
   * (A status of its own does not follow for an order that ended while the bridge was not
   * connected.) Any other state named leaves the order as it is. It holds for a buy as for a
   * sell-side order: a buy left reading "cancel asked for" would keep every later sell waiting
   * for a confirmation that never comes.
   */
  private cancelFoundItOver(event: OrderMessageEvent, _leg: BookLeg, status: string): void {
    if (status !== "PendingCancel" || event.code !== CODE_NOT_CANCELLABLE) return;
    const state = /\bstate:\s*([A-Za-z]+)/.exec(event.message)?.[1];
    if (state === undefined || !isDone(state)) return;
    const ref = this.book.findLeg(event.orderId);
    if (ref === undefined) return;
    this.onOrderStatus({
      orderId: event.orderId,
      status: state,
      filled: ref.state.filled_qty,
      remaining: 0,
      avgFillPrice: ref.state.avg_fill_price ?? 0,
    });
  }

  /**
   * TWS refused a change to an order: the book goes back to what the order was before it (its
   * price, and the `/sell` the change belonged to), and the record says what happened. Nothing is
   * cancelled and nothing is sent: the order itself is as it was.
   */
  private changeRefused(record: OrderRecord, leg: BookLeg, event: OrderMessageEvent, change: SentChange, message: string): void {
    const id = record.order_id;
    this.book.setPrices(id, change.back);
    if (change.backExit !== undefined) this.book.setExit(id, change.backExit);
    // A change that carried a new size: the order is the size it was (or, if that was not known,
    // not known again until TWS reports it).
    if (change.backQty !== undefined) {
      if (change.backQty === null) this.orderQty.delete(event.orderId);
      else this.orderQty.set(event.orderId, change.backQty);
    }
    // A chase that reached TWS after the buy had filled is refused for that reason alone: worth
    // a note on the order, not an error on a buy that did what it was for.
    const filledFirst = leg === "parent" && (record.status === "Filled" || record.filled_qty >= record.sent.qty);
    const text = filledFirst
      ? `${change.what === "ema_follow" ? "EMA follow update" : "the chase"} came after the buy had filled: ${message}`
      : `${change.what} refused by TWS: ${message}`;
    if (filledFirst) record.note = text;
    else record.error = text;
    this.journal.write("change_refused", {
      order_id: id,
      ticker: record.ticker,
      leg,
      leg_order_id: event.orderId,
      code: event.code,
      message,
      ...(filledFirst ? { note: text } : { error: text }),
      prices: change.back,
      ...(change.backExit !== undefined ? { exit: change.backExit === null ? null : { ...change.backExit } } : {}),
    });
    this.say(`order ${id} ${record.ticker}: ${text}`);
  }
}

/** NY calendar dates (`YYYY-MM-DD`) from `lookbackDays` ago through today, oldest first (DST-safe). */
function recentNyDates(nowMs: number, lookbackDays: number): string[] {
  const [y, m, d] = nyDate(nowMs).split("-").map(Number);
  const todayUtc = Date.UTC(y!, m! - 1, d!);
  const dates: string[] = [];
  for (let offset = lookbackDays; offset >= 0; offset -= 1) {
    dates.push(new Date(todayUtc - offset * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}
