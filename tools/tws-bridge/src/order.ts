import { OrderAction, OrderType, TimeInForce } from "@stoqey/ib";
import type { Order } from "@stoqey/ib";
import type { OrderConfig } from "./config.js";
import { BridgeError } from "./errors.js";

/** Guards the comparisons against binary floating point (1.15 / 0.01 is 114.99999999999999). */
const EPS = 1e-9;

/** How many times `stopPct` an alert's own stop may sit under the limit and still be used. */
export const ALERT_STOP_MAX_MULTIPLE = 3;

/** US stocks trade in cents from $1 up and in hundredths of a cent below $1. */
function roundToTick(price: number, mode: "nearest" | "down" | "up"): number {
  const scale = price >= 1 - EPS ? 100 : 10000;
  // The small nudge keeps a price that is on a tick on it (1.15 * 100 is 114.99999999999999).
  if (mode === "up") return Math.ceil(price * scale - 1e-6) / scale;
  const ticks = price * scale + 1e-6;
  return (mode === "down" ? Math.floor(ticks) : Math.round(ticks)) / scale;
}

export function roundNearest(price: number): number {
  return roundToTick(price, "nearest");
}

export function roundDown(price: number): number {
  return roundToTick(price, "down");
}

export function roundUp(price: number): number {
  return roundToTick(price, "up");
}

/**
 * How a buy enters: "now" is a limit buy at the alert (or the ask) plus `limitOffsetPct`; "stop"
 * is a stop-limit buy that waits above the alert's price and fills only if the price gets there;
 * "limit" is a resting GTD limit buy at a named chart level (`limit_price`, e.g. the 20 EMA) or
 * a live TWS EMA (`ema_len` + `ema_tf`) plus `entryLimitOffsetPct`, waiting for price to dip to the level.
 */
export type Entry = "now" | "stop" | "limit";

/** Supported candle timeframes for live TWS EMA resting-limit quick orders. */
export const EMA_TIMEFRAMES = ["1m", "2m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "4h", "1d"] as const;
export type EmaTimeframe = (typeof EMA_TIMEFRAMES)[number];

/**
 * Standard Exponential Moving Average matching TradingView's `ta.ema(close, length)`:
 * seeds with the simple mean of the first `length` closes, then applies `k = 2 / (length + 1)`.
 * Returns null when fewer than `length` finite positive closes are available.
 */
export function computeEma(closes: readonly number[], length: number): number | null {
  if (!Number.isInteger(length) || length < 1 || closes.length < length) return null;
  let sum = 0;
  for (let i = 0; i < length; i++) {
    const c = closes[i]!;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    sum += c;
  }
  let ema = sum / length;
  const k = 2 / (length + 1);
  for (let i = length; i < closes.length; i++) {
    const c = closes[i]!;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    ema = c * k + ema * (1 - k);
  }
  return Number.isFinite(ema) && ema > 0 ? ema : null;
}

/** Default cap (%) on the 1-bar slope boost for projected EMA, matching `projected-ema.pine`. */
export const EMA_PROJECT_MAX_PCT = 6.0;

export interface ProjectedEmaReading {
  /** Projected EMA (`max(emaAtOpen, EMA[1] + capped upward slope)`, locked at bar open, no double-counting). */
  projected: number;
  /** Previous closed candle's EMA (`EMA[1]`). */
  emaPrev: number;
  /** EMA value at the exact open of the current bar (`EMA[1]*(1-k) + open*k`). */
  emaAtOpen: number;
  /** Locked closed-bar upward slope (`max(0, EMA[1] - EMA[2])`). */
  slope: number;
  /** Applied boost after `maxProjPct` cap (measured on `emaPrev`). */
  boost: number;
}

/**
 * Zero-lookahead Projected EMA (`max(emaAtOpen, EMA[1] + capped upward slope)`), matching
 * `projected-ema.pine`: uses only closed bars (`EMA[1]`, `EMA[2]`) and the developing bar's
 * `open` so the projected landing level stays locked throughout the candle and never runs away
 * downward during a dip — while avoiding double-counting when a bar opens far above `EMA[1]`.
 */
export function computeProjectedEma(
  bars: readonly { t: number; o: number; c: number }[],
  length: number,
  nowSec: number,
  barSec: number,
  maxProjPct = EMA_PROJECT_MAX_PCT,
): ProjectedEmaReading | null {
  if (!Number.isInteger(length) || length < 2 || bars.length === 0 || !(barSec > 0)) return null;
  const last = bars[bars.length - 1]!;
  const isDeveloping = nowSec - last.t < barSec;
  const closed = isDeveloping ? bars.slice(0, -1) : bars;
  if (closed.length < length + 1) return null;

  let sum = 0;
  for (let i = 0; i < length; i++) {
    const c = closed[i]!.c;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    sum += c;
  }
  let ema = sum / length;
  let emaPrev2 = ema;
  const k = 2 / (length + 1);
  for (let i = length; i < closed.length; i++) {
    const c = closed[i]!.c;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    emaPrev2 = ema;
    ema = c * k + ema * (1 - k);
  }
  const emaPrev = ema;
  const openRef = isDeveloping ? last.o : last.c;
  if (!Number.isFinite(openRef) || !(openRef > 0) || !Number.isFinite(emaPrev) || !(emaPrev > 0)) return null;

  const slope = Math.max(0, emaPrev - emaPrev2);
  const emaAtOpen = emaPrev * (1 - k) + openRef * k;
  const boost = Math.min(slope, emaPrev * (maxProjPct / 100));
  const target = Math.max(emaAtOpen, emaPrev + boost);
  const cap = Math.max(emaAtOpen, openRef * 0.999);
  const projected = Math.min(target, cap);
  if (!Number.isFinite(projected) || !(projected > 0)) return null;
  return { projected, emaPrev, emaAtOpen, slope, boost };
}

/** Closed-candle verification and next-bar Projected EMA reading for 15m 2T automation. */
export interface T2Reading {
  /** Candle #2 start timestamp (epoch seconds). */
  c2TimeSec: number;
  /** Candle #2 close price. */
  c2Close: number;
  /** Fast EMA (default EMA 7) on closed candle #2. */
  emaFast: number;
  /** Slow EMA (default EMA 20) on closed candle #2, or null if not enough bars. */
  emaSlow: number | null;
  /** Fast EMA rise (%) from candle #1 to candle #2. */
  slopePct: number;
  /** Fast EMA rise (%) from candle #0 to candle #1 (v71 clean-trend filter), or null if unavailable. */
  c1SlopePct: number | null;
  /** Zero-lookahead Projected fast EMA for candle #3. */
  projEma: number;
  /** Number of usable ETH bars fed into the EMA calculation. */
  bars: number;
}

/**
 * Evaluates closed higher-timeframe bars (typically 15m ETH traded candles) at or just after
 * candle #2's close for 2T automation: verifies candle #2's close against fast/slow EMAs,
 * measures candle #2 and candle #1 EMA slopes, and computes candle #3's zero-lookahead Projected
 * fast EMA (`computeProjectedEma`).
 */
export function computeT2Reading(
  bars: readonly { t: number; o: number; c: number }[],
  emaLen: number,
  slowEmaLen: number,
  nowSec: number,
  barSec: number,
  maxProjPct = EMA_PROJECT_MAX_PCT,
): T2Reading | null {
  if (!Number.isInteger(emaLen) || emaLen < 2 || bars.length === 0 || !(barSec > 0)) return null;
  // A bar is closed once its end timestamp (t + barSec) is at or before nowSec (+1s clock slack).
  const closed = bars.filter((bar) => bar.t + barSec <= nowSec + 1);
  if (closed.length < emaLen + 1) return null;

  let sumFast = 0;
  for (let i = 0; i < emaLen; i++) {
    const c = closed[i]!.c;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    sumFast += c;
  }
  let emaFast = sumFast / emaLen;
  let emaFastC1 = emaFast;
  let emaFastC0: number | null = null;
  const kFast = 2 / (emaLen + 1);
  for (let i = emaLen; i < closed.length; i++) {
    const c = closed[i]!.c;
    if (!Number.isFinite(c) || !(c > 0)) return null;
    emaFastC0 = i >= emaLen + 1 ? emaFastC1 : null;
    emaFastC1 = emaFast;
    emaFast = c * kFast + emaFast * (1 - kFast);
  }
  if (!Number.isFinite(emaFast) || !(emaFast > 0) || !(emaFastC1 > 0)) return null;

  let emaSlow: number | null = null;
  if (Number.isInteger(slowEmaLen) && slowEmaLen >= 2 && closed.length >= slowEmaLen) {
    emaSlow = computeEma(
      closed.map((bar) => bar.c),
      slowEmaLen,
    );
  }

  const proj = computeProjectedEma(bars, emaLen, nowSec, barSec, maxProjPct);
  if (proj === null) return null;

  const c2 = closed[closed.length - 1]!;
  const slopePct = Math.round(((emaFast - emaFastC1) / emaFastC1) * 10_000) / 100;
  const c1SlopePct =
    emaFastC0 !== null && emaFastC0 > 0 ? Math.round(((emaFastC1 - emaFastC0) / emaFastC0) * 10_000) / 100 : null;

  return {
    c2TimeSec: c2.t,
    c2Close: c2.c,
    emaFast,
    emaSlow,
    slopePct,
    c1SlopePct,
    projEma: proj.projected,
    bars: bars.length,
  };
}

/** When a stop entry placed at `nowMs` stops waiting: `validSec` later, on a whole second (IB's time has no fractions). */
export function stopEntryGoodUntil(nowMs: number, validSec: number): number {
  return Math.floor((nowMs + validSec * 1000) / 1000) * 1000;
}

/** An instant in the IB API's UTC form, `YYYYMMDD-HH:MM:SS`: what `goodTillDate` carries. */
export function ibUtcDateTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-` +
    `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`
  );
}

/** The refusal of a stop entry while `entryStopPct` is 0. */
export function stopEntryOff(): BridgeError {
  return new BridgeError(409, "stop_entry_off", "stop entries are switched off: order.entryStopPct is 0 in config.json");
}

export function formatPrice(price: number): string {
  return price >= 1 ? price.toFixed(2) : price.toFixed(4);
}

export function formatPct(pct: number): string {
  return `${Number(pct.toFixed(2))}%`;
}

/** How an order's quantity was arrived at: so many dollars' worth (`amountUsd`), or a number of shares. */
export interface Sizing {
  mode: "usd" | "shares";
  /** The dollars the quantity was worked out from; only with `mode: "usd"`. */
  amount_usd?: number;
}

/** Dollars without needless cents: "$400", "$412.50". */
export function formatUsd(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

export interface PlanInput {
  /**
   * The quantity the click itself named, or null. Without one the order is sized by the config:
   * `amountUsd` dollars' worth when that is above 0, else `qty` shares.
   */
  qty: number | null;
  alertPrice: number;
  /** The stop the alert itself carries, when it has one. */
  alertStop: number | null;
  /** TWS's ask at the click; needed only with `priceFrom: "ask"` (and never for a stop entry). */
  ask: number | null;
  /** "now" when not given. */
  entry?: Entry;
  /** The chart level a resting `entry: "limit"` buy starts from (e.g. the alert's 20 EMA). */
  limitPrice?: number | null;
  /**
   * Where a buy now's exits are measured from: its limit (the default, a click's), or the price
   * the limit was worked out from, the ask or the alert's (the BK channel's: its limit sits a few
   * percent above the ask only so that it fills, and its exits are the POP's from the price it
   * buys at). A stop entry's are measured from its trigger either way.
   */
  exitsFrom?: "limit" | "base";
  /**
   * A price the buy now's base may not be above (the BK channel's: the level its BACK touched, so
   * the buy is at the line, or at the ask when the ask is under it). Null or absent: no cap.
   */
  baseCap?: number | null;
}

export interface OrderPlan {
  entry: Entry;
  qty: number;
  sizing: Sizing;
  /** The buy's limit. For a stop entry, the limit of the stop-limit buy: the most it pays once triggered. */
  limit: number;
  /** A stop entry's trigger (the buy's stop price); null for a buy now. */
  trigger: number | null;
  takeProfit: number | null;
  /**
   * How many shares the take-profit order is for: all of `qty`, or with `takeProfitPortion` under
   * 1 (the automation) that part of it, rounded down and at least one share. Null with no take-profit.
   */
  takeProfitQty: number | null;
  stop: number | null;
  stopLimit: number | null;
  /** qty × limit, in dollars. */
  notional: number;
  priceFrom: "alert" | "ask";
  /** The price the limit (a stop entry: the trigger) was worked out from: the alert's price or the ask. */
  basePrice: number;
  /**
   * How far the limit sits above the alert's price, in percent (negative when below). For a stop
   * entry it is only said: `maxChasePct` does not apply to one.
   */
  chasePct: number;
  stopFrom: "alert" | "pct" | null;
  /** Why the alert's own stop was not used, when one was given and ignored. */
  alertStopIgnored: string | null;
  /** The price the take-profit and the stop were measured from, and its name in the words. */
  exitsFrom: "trigger" | "limit" | "ask" | "alert" | "line";
  /** True when the base was the `baseCap` (the line), the ask or the alert's price being over it. */
  capped: boolean;
}

function refuse(code: string, message: string): BridgeError {
  return new BridgeError(422, code, message);
}

/**
 * Works out every price of the bracket from the config and the alert. Nothing here comes from the
 * web page except the alert's price, the alert's stop, the quantity and how to enter.
 *
 * A buy now is a limit at the alert's price (or the ask) + `limitOffsetPct`, capped by
 * `maxChasePct`. A stop entry is priced from the alert alone: the trigger is the alert's price +
 * `entryStopPct` (nearest tick), its limit the trigger + `entryStopLimitPct` (rounded up, so never
 * under the trigger), and `maxChasePct` does not apply (the two settings are its distance from the
 * alert). The exits are measured from the price the buy is expected to fill at: the limit of a buy
 * now, the trigger of a stop entry. Dollars are turned into shares at the limit either way, the
 * most a share can cost.
 */
export function planOrder(cfg: OrderConfig, input: PlanInput): OrderPlan {
  const { alertPrice, alertStop } = input;
  const entry = input.entry ?? "now";

  let basePrice = alertPrice;
  let priceFrom = cfg.priceFrom;
  let trigger: number | null = null;
  let capped = false;
  let limit: number;
  if (entry === "stop") {
    if (!(cfg.entryStopPct > 0)) throw stopEntryOff();
    priceFrom = "alert";
    trigger = roundNearest(alertPrice * (1 + cfg.entryStopPct / 100));
    if (!(trigger > alertPrice + EPS)) {
      throw refuse(
        "bad_prices",
        `the stop entry's trigger, ${formatPct(cfg.entryStopPct)} above the alert's ${formatPrice(alertPrice)}, ` +
          `rounds to ${formatPrice(trigger)}: not above the alert`,
      );
    }
    limit = roundUp(trigger * (1 + cfg.entryStopLimitPct / 100));
    if (!(limit >= trigger - EPS)) {
      throw refuse("bad_prices", `the stop entry's limit (${formatPrice(limit)}) is under its trigger (${formatPrice(trigger)})`);
    }
  } else if (entry === "limit") {
    const level = input.limitPrice ?? null;
    if (level === null || !(level > 0)) {
      throw refuse("bad_prices", 'a limit entry needs limit_price above 0');
    }
    priceFrom = "alert";
    basePrice = level;
    limit = roundNearest(basePrice * (1 + cfg.entryLimitOffsetPct / 100));
    if (!(limit > 0)) throw refuse("bad_prices", "the buy limit rounds to zero");
  } else {
    if (cfg.priceFrom === "ask") {
      if (input.ask === null || !(input.ask > 0)) throw refuse("no_ask", "no ask price to work from");
      basePrice = input.ask;
    }
    // The BK channel's buy is at the line, or lower when the ask (or the alert's price) is under it.
    const cap = input.baseCap ?? null;
    if (cap !== null && cap > 0 && basePrice > cap + EPS) {
      basePrice = cap;
      capped = true;
    }
    limit = roundNearest(basePrice * (1 + cfg.limitOffsetPct / 100));
    if (!(limit > 0)) throw refuse("bad_prices", "the buy limit rounds to zero");
  }

  const chasePct = (limit / alertPrice - 1) * 100;
  if (entry === "now" && chasePct > cfg.maxChasePct + EPS) {
    throw refuse(
      "chase",
      `price has run ${chasePct.toFixed(1)}% past the alert ` +
        `(limit ${formatPrice(limit)} against the alert's ${formatPrice(alertPrice)}; maxChasePct is ${cfg.maxChasePct})`,
    );
  }

  // The quantity. Dollars are turned into shares at the limit the order will carry, rounded
  // down, so the order can never cost more than the amount.
  let qty: number;
  let sizing: Sizing;
  if (input.qty !== null) {
    qty = input.qty;
    sizing = { mode: "shares" };
  } else if (cfg.amountUsd > 0) {
    qty = Math.floor(cfg.amountUsd / limit + EPS);
    sizing = { mode: "usd", amount_usd: cfg.amountUsd };
    if (qty < 1) {
      throw refuse(
        "too_expensive",
        `one share at ${formatPrice(limit)} costs more than the ${formatUsd(cfg.amountUsd)} of an order (amountUsd)`,
      );
    }
  } else {
    qty = cfg.qty;
    sizing = { mode: "shares" };
  }

  // The price the exits are measured from, and its name in the texts.
  const fromBase = trigger === null && input.exitsFrom === "base";
  const from = trigger ?? (fromBase ? basePrice : limit);
  const exitsFrom: OrderPlan["exitsFrom"] =
    trigger !== null ? "trigger" : fromBase ? (capped ? "line" : priceFrom === "ask" && input.ask !== null ? "ask" : "alert") : "limit";
  const fromWord = exitsFrom === "alert" ? "alert's price" : exitsFrom;

  let takeProfit: number | null = null;
  if (cfg.takeProfitPct > 0) {
    takeProfit = roundNearest(from * (1 + cfg.takeProfitPct / 100));
    // Above the most the buy can pay, also for a stop entry (whose limit is above its trigger).
    if (!(takeProfit > limit)) {
      throw refuse(
        "bad_prices",
        `after rounding, the take-profit (${formatPrice(takeProfit)}) is not above the ` +
          `${trigger === null ? "limit" : "buy's limit"} (${formatPrice(limit)})`,
      );
    }
  }

  let stop: number | null = null;
  let stopFrom: "alert" | "pct" | null = null;
  let alertStopIgnored: string | null = null;
  if (alertStop !== null) {
    if (!cfg.useAlertStop) {
      alertStopIgnored = "useAlertStop is off";
    } else {
      const candidate = roundDown(alertStop);
      const maxAwayPct = ALERT_STOP_MAX_MULTIPLE * cfg.stopPct;
      const awayPct = ((from - candidate) / from) * 100;
      if (!(candidate < from)) {
        alertStopIgnored = `it (${formatPrice(candidate)}) is not below the ${fromWord} (${formatPrice(from)})`;
      } else if (awayPct > maxAwayPct + EPS) {
        alertStopIgnored =
          `it (${formatPrice(candidate)}) is ${formatPct(awayPct)} under the ${fromWord}, ` +
          `more than ${ALERT_STOP_MAX_MULTIPLE} × stopPct (${formatPct(maxAwayPct)})`;
      } else {
        stop = candidate;
        stopFrom = "alert";
      }
    }
  }
  if (stop === null && cfg.stopPct > 0) {
    stop = roundDown(from * (1 - cfg.stopPct / 100));
    stopFrom = "pct";
  }

  let stopLimit: number | null = null;
  if (stop !== null) {
    if (!(stop > 0) || !(stop < from)) {
      throw refuse(
        "bad_prices",
        `after rounding, the stop (${formatPrice(stop)}) is not below the ${fromWord} (${formatPrice(from)})`,
      );
    }
    stopLimit = roundDown(stop * (1 - cfg.stopLimitOffsetPct / 100));
    if (!(stopLimit > 0) || stopLimit > stop) {
      throw refuse("bad_prices", `the stop's own limit (${formatPrice(stopLimit)}) is not usable`);
    }
  }

  // The take-profit sells the whole position, or (the automation's) a part of it: the rest then
  // has only the stop, which its exit watch moves. Rounded down, so the part left is never smaller
  // than the part sold; one share cannot be split, and its take-profit is for that one share.
  const portion = cfg.takeProfitPortion ?? 1;
  const takeProfitQty = takeProfit === null ? null : portion >= 1 ? qty : Math.max(1, Math.floor(qty * portion + EPS));

  return {
    entry,
    qty,
    sizing,
    limit,
    trigger,
    takeProfit,
    takeProfitQty,
    stop,
    stopLimit,
    notional: Math.round(qty * limit * 100) / 100,
    priceFrom,
    basePrice,
    chasePct,
    stopFrom,
    alertStopIgnored,
    exitsFrom,
    capped,
  };
}

/** The prices of a bracket as they stand: what a chase starts from and what it changes. */
export interface BracketPrices {
  limit: number;
  takeProfit: number | null;
  stop: number | null;
  stopLimit: number | null;
}

export interface ChaseInput {
  /** TWS's ask at the click. */
  ask: number;
  /** The price of the alert the order was placed for: the chase cap is measured against it. */
  alertPrice: number;
  /** The bracket's prices now. */
  current: BracketPrices;
  /** Where the stop came from when the order was placed. */
  stopFrom: "alert" | "pct" | null;
}

export interface ChasePlan extends BracketPrices {
  /** How far the new limit sits above the alert's price, in percent. */
  chasePct: number;
}

/**
 * The prices of a bracket after a chase: the buy limit moves up to the ask plus `limitOffsetPct`,
 * and the exits move with it so the bracket keeps its distances.
 *
 * - The cap is the one a new order has: no further than `maxChasePct` above the alert's price.
 * - A chase only ever moves the limit up: a new limit at or under the current one is refused.
 * - The take-profit is worked out again from the new limit.
 * - The stop is worked out again from the new limit when it came from `stopPct`. A stop that
 *   came from the alert stays where it is: it marks a price on the chart, not a distance.
 * - A leg whose percentage is 0 in the config now stays where it is.
 */
export function planChase(cfg: OrderConfig, input: ChaseInput): ChasePlan {
  const { ask, alertPrice, current } = input;
  if (!(ask > 0)) throw refuse("no_ask", "no ask price to work from");

  const limit = roundNearest(ask * (1 + cfg.limitOffsetPct / 100));
  const from = `the ask ${formatPrice(ask)} + ${formatPct(cfg.limitOffsetPct)}`;
  const chasePct = (limit / alertPrice - 1) * 100;
  if (chasePct > cfg.maxChasePct + EPS) {
    throw refuse("chase", `${from} is ${chasePct.toFixed(1)}% past the alert (the limit is ${formatPct(cfg.maxChasePct)})`);
  }
  if (!(limit > current.limit + EPS)) {
    throw new BridgeError(409, "no_change", `the limit ${formatPrice(current.limit)} is already at or above ${from}`);
  }

  let takeProfit = current.takeProfit;
  if (takeProfit !== null) {
    if (cfg.takeProfitPct > 0) takeProfit = roundNearest(limit * (1 + cfg.takeProfitPct / 100));
    if (!(takeProfit > limit)) {
      throw refuse(
        "bad_prices",
        `the take-profit (${formatPrice(takeProfit)}) would not be above the new limit (${formatPrice(limit)})`,
      );
    }
  }

  let stop = current.stop;
  let stopLimit = current.stopLimit;
  if (stop !== null) {
    if (input.stopFrom === "pct" && cfg.stopPct > 0) {
      stop = roundDown(limit * (1 - cfg.stopPct / 100));
      stopLimit = roundDown(stop * (1 - cfg.stopLimitOffsetPct / 100));
    }
    if (!(stop > 0) || !(stop < limit)) {
      throw refuse("bad_prices", `the stop (${formatPrice(stop)}) would not be below the new limit (${formatPrice(limit)})`);
    }
    if (stopLimit === null || !(stopLimit > 0) || stopLimit > stop) {
      throw refuse("bad_prices", "the stop's own limit is not usable");
    }
  }

  return { limit, takeProfit, stop, stopLimit, chasePct };
}

/**
 * The limit of a `/sell`: the bid less `sellOffsetPct`, rounded down to the tick. It is a
 * marketable limit: it should fill at the bid, and the limit is the worst price accepted.
 */
export function sellLimit(cfg: OrderConfig, bid: number): number {
  if (!(bid > 0)) throw refuse("no_bid", "no bid price to work from");
  const limit = roundDown(bid * (1 - cfg.sellOffsetPct / 100));
  if (!(limit > 0)) throw refuse("bad_prices", `the sell limit under the bid ${formatPrice(bid)} rounds to zero`);
  return limit;
}

export type LegName = "parent" | "take_profit" | "stop";

export interface BracketLeg {
  leg: LegName;
  orderId: number;
  order: Order;
}

// The three orders of a bracket, and the plain sell. Each is built in one place, so a change
// sent to an order later is that same order again with only its price (and `transmit`) different.
// The library sends a missing `transmit` as an empty field, so every order sets it.

/**
 * A buy now: a limit for the day, or (the BK channel's) good till `goodTillDate`, when IB cancels
 * it itself if it has not filled.
 */
export function buyOrder(qty: number, limit: number, outsideRth: boolean, transmit: boolean, goodTillDate: string | null = null): Order {
  return {
    action: OrderAction.BUY,
    orderType: OrderType.LMT,
    totalQuantity: qty,
    lmtPrice: limit,
    ...(goodTillDate === null ? { tif: TimeInForce.DAY } : { tif: TimeInForce.GTD, goodTillDate }),
    outsideRth,
    parentId: 0,
    transmit,
  };
}

/**
 * A stop entry's buy: a stop-limit that triggers at `trigger` and then buys at no more than
 * `limit`. It is good till `goodTillDate` (IB's UTC form, `YYYYMMDD-HH:MM:SS`): IB cancels it
 * itself then, so nothing in the bridge times it.
 */
export function stopBuyOrder(
  qty: number,
  trigger: number,
  limit: number,
  outsideRth: boolean,
  goodTillDate: string,
  transmit: boolean,
): Order {
  return {
    action: OrderAction.BUY,
    orderType: OrderType.STP_LMT,
    totalQuantity: qty,
    auxPrice: trigger,
    lmtPrice: limit,
    tif: TimeInForce.GTD,
    goodTillDate,
    outsideRth,
    parentId: 0,
    transmit,
  };
}

export function takeProfitOrder(qty: number, price: number, outsideRth: boolean, parentId: number, transmit: boolean): Order {
  return {
    action: OrderAction.SELL,
    orderType: OrderType.LMT,
    totalQuantity: qty,
    lmtPrice: price,
    tif: TimeInForce.GTC,
    outsideRth,
    parentId,
    transmit,
  };
}

export function stopOrder(
  qty: number,
  stop: number,
  stopLimit: number,
  outsideRth: boolean,
  parentId: number,
  transmit: boolean,
): Order {
  return {
    action: OrderAction.SELL,
    orderType: OrderType.STP_LMT,
    totalQuantity: qty,
    auxPrice: stop,
    lmtPrice: stopLimit,
    tif: TimeInForce.GTC,
    outsideRth,
    parentId,
    transmit,
  };
}

/** IB's one-cancels-all type "reduce on fill, without block": what one order of the group sells is taken off the others, as a bracket's own exits behave. */
export const OCA_REDUCE = 3;

/**
 * The same order as one of a group that shares the shares it sells: the bridge's own take-profit
 * and stop, placed in the place of a bracket's exits that IB held. TWS links a bracket's exits
 * itself; two orders of the bridge's own are linked by naming the group.
 */
export function inOcaGroup(order: Order, group: string): Order {
  return { ...order, ocaGroup: group, ocaType: OCA_REDUCE };
}

/** The order a `/sell` places when the bracket's exits are gone: a plain sell limit for the day. */
export function sellOrder(qty: number, limit: number, outsideRth: boolean): Order {
  return {
    action: OrderAction.SELL,
    orderType: OrderType.LMT,
    totalQuantity: qty,
    lmtPrice: limit,
    tif: TimeInForce.DAY,
    outsideRth,
    parentId: 0,
    transmit: true,
  };
}

/**
 * The orders of one bracket, in the order they must be sent. Three consecutive ids are always
 * set aside (parent, take-profit, stop), also when a leg is switched off.
 *
 * `transmit` is false on every leg but the last: TWS holds the earlier ones and sends the whole
 * bracket when the last arrives, so a bracket never goes out without its exits.
 *
 * The buy of a stop entry is a stop-limit good till `goodTillDate`; a buy now is good till it when
 * one is given (the BK channel's), else for the day. The exits are the same either way.
 */
export function buildBracket(
  plan: OrderPlan,
  firstOrderId: number,
  outsideRth: boolean,
  goodTillDate: string | null = null,
): BracketLeg[] {
  const hasTakeProfit = plan.takeProfit !== null;
  const hasStop = plan.stop !== null && plan.stopLimit !== null;
  const transmitBuy = !hasTakeProfit && !hasStop;

  let buy: Order;
  if (plan.entry === "stop") {
    if (plan.trigger === null || goodTillDate === null) throw new Error("a stop entry needs its trigger and the time it is good till");
    buy = stopBuyOrder(plan.qty, plan.trigger, plan.limit, outsideRth, goodTillDate, transmitBuy);
  } else {
    if (plan.entry === "limit" && goodTillDate === null) throw new Error("a limit entry needs the time it is good till");
    buy = buyOrder(plan.qty, plan.limit, outsideRth, transmitBuy, goodTillDate);
  }
  const legs: BracketLeg[] = [{ leg: "parent", orderId: firstOrderId, order: buy }];

  if (plan.takeProfit !== null) {
    legs.push({
      leg: "take_profit",
      orderId: firstOrderId + 1,
      order: takeProfitOrder(plan.takeProfitQty ?? plan.qty, plan.takeProfit, outsideRth, firstOrderId, !hasStop),
    });
  }

  if (plan.stop !== null && plan.stopLimit !== null) {
    legs.push({
      leg: "stop",
      orderId: firstOrderId + 2,
      order: stopOrder(plan.qty, plan.stop, plan.stopLimit, outsideRth, firstOrderId, true),
    });
  }

  return legs;
}
