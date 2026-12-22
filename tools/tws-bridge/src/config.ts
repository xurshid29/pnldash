import { randomBytes } from "node:crypto";
import fs from "node:fs";

export interface TwsConfig {
  host: string;
  /** 7497 = TWS paper, 7496 = TWS live. */
  port: number;
  clientId: number;
}

export interface OrderConfig {
  qty: number;
  /** Where the buy limit starts from: the alert's price, or TWS's ask at the click. */
  priceFrom: "alert" | "ask";
  limitOffsetPct: number;
  /**
   * A quick order (a click with no alert behind it) buys at the live ask plus this many percent,
   * and so does a chase of one: its own setting, because it is the click on a stock that is moving
   * now, where the ask of a moment ago plus `limitOffsetPct` is already under the market. It is a
   * cap, not a price: the buy fills at the ask when the ask is still there. Optional in
   * config.json: left out, it is `limitOffsetPct`.
   */
  quickLimitOffsetPct: number;
  maxChasePct: number;
  takeProfitPct: number;
  stopPct: number;
  stopLimitOffsetPct: number;
  useAlertStop: boolean;
  outsideRth: boolean;
  /**
   * Most `/chase` clicks on one buy, and most re-prices of one `/sell`. 0 switches `/chase` off.
   * Optional in config.json (see {@link OPTIONAL_ORDER_DEFAULTS}).
   */
  maxChases: number;
  /** A `/sell` limit sits this many percent under the bid. Optional in config.json. */
  sellOffsetPct: number;
  /**
   * Dollars per buy: above 0, a click that names no quantity buys as many whole shares as this
   * pays for at the buy's limit, and `qty` is not used. 0 = off. Optional in config.json.
   */
  amountUsd: number;
  /**
   * With `priceFrom: "ask"`, what a buy does when TWS gives no live ask at the click: "alert"
   * prices it from the alert instead, "none" refuses. Optional in config.json.
   */
  askFallback: "alert" | "none";
  /**
   * A stop entry (`entry: "stop"`) is a buy that waits above the alert: it triggers this many
   * percent above the alert's price. 0 = no stop entries. Optional in config.json.
   */
  entryStopPct: number;
  /** A stop entry's limit sits this many percent above its trigger. Optional in config.json. */
  entryStopLimitPct: number;
  /** How many seconds a stop entry waits before IB cancels it (GTD). Optional in config.json. */
  entryValidSec: number;
  /**
   * A level-limit entry (`entry: "limit"`, e.g. PULL at the 20 EMA) rests this many percent above
   * the requested `limit_price` so a quick touch fills. Optional in config.json.
   */
  entryLimitOffsetPct: number;
  /** How many seconds a level-limit entry waits before IB cancels it (GTD). Optional in config.json. */
  entryLimitValidSec: number;
  /**
   * Crash guard for `entry: "limit"`: refuse (`below_level`) if TWS's live ask at the click is
   * already more than this many percent below the planned buy limit (level broken / falling knife).
   * 0 = off. Optional in config.json.
   */
  entryLimitMaxBelowPct: number;
  /**
   * Stop guard for clicked orders: when true, the exit watch monitors clicked orders holding
   * shares with a working stop, and ONLY if IBKR's stop fails to fill after price hits or drops
   * under the stop (still <= stop after grace), cancels the stuck stop and sells at the bid until
   * flat. Never touches take-profit and never moves stops. Optional in config.json (default false).
   */
  watchStop: boolean;
  /**
   * Optional internal sizing field used by `planOrder` (always full position `1` for clicks and
   * Option A PULL automation).
   */
  takeProfitPortion?: number;
}

/**
 * Settings added after the first config.json files were written. A file without them still
 * loads: each takes the value here. Every other setting must be in the file.
 */
export const OPTIONAL_ORDER_DEFAULTS = {
  maxChases: 5,
  sellOffsetPct: 2.0,
  amountUsd: 0,
  askFallback: "alert",
  entryStopPct: 3.0,
  entryStopLimitPct: 1.0,
  entryValidSec: 300,
  entryLimitOffsetPct: 0.5,
  entryLimitValidSec: 600,
  entryLimitMaxBelowPct: 3.0,
  watchStop: false,
} as const;

export interface LimitsConfig {
  maxShares: number;
  maxNotionalUsd: number;
  maxOrdersPerDay: number;
  duplicateWindowSec: number;
}

/**
 * One range of the day the automation buys in, with its own money (`start`, `end`, `amountUsd`,
 * `budgetUsd`). Ranges do not overlap, and each counts its own filled trades.
 */
export interface AutoWindow {
  /**
   * New York time, "HH:MM": an alert from `start` up to (not including) `end`. No buy waits past
   * `end`; exits keep working after it.
   */
  start: string;
  end: string;
  /** Dollars per buy in this range. */
  amountUsd: number;
  /**
   * Dollars of buys that may fill in this range in one day: `budgetUsd / amountUsd` trades
   * (see {@link windowTrades}). Once that many have filled, the range is done for the day and
   * waiting auto buys in it are cancelled.
   */
  budgetUsd: number;
}

/**
 * 15m 2T automation (`src/auto.ts`): listens for strong Momentum-only `2T` heads-ups (2 consecutive
 * 15m touches of rising EMA 7), waits for candle #2's 15m close, verifies via live TWS 15m candles
 * that candle #2 closed >= EMA 7 (with EMA 7 > EMA 20 and clean rising slope), and rests a STATIC
 * GTD limit buy slightly above candle #3's Projected 15m EMA 7 (`Follow = OFF`, +25% / -8%, 60m GTD).
 * Every key is optional in config.json and defaults from {@link AUTO_T2_DEFAULTS}.
 */
export interface AutoT2Config {
  /** Whether the 2T channel trades when automation mode is "watch" or "on". */
  enabled: boolean;
  /** NY trading windows and budgets. Default: 07:00–16:00 NY, $500/trade, $3,000 budget (6 trades/day). */
  windows: AutoWindow[];
  /** Most resting 2T buys waiting unfilled at once. */
  maxWaiting: number;
  /** Most 2T buys placed in one NY day (filled or not), across all 2T ranges. */
  maxOrdersPerDay: number;
  /** Most 2T trades on one ticker per NY day. */
  maxPerTicker: number;
  /** Daily 2T stop kill-switch: once this many 2T trades stop out today, stop 2T for the day. 0 = off. */
  maxStopsPerDay: number;
  /** Fast EMA length on the higher-timeframe chart (default 7 = 15m EMA 7). */
  emaLen: number;
  /** Slow EMA length requiring fast EMA > slow EMA at candle #2 close (default 20 = 15m EMA 20; 0 = off). */
  slowEmaLen: number;
  /** Higher-timeframe candle size in minutes (default 15 = 15m). */
  candleMinutes: number;
  /** When true, early heads-ups (`rem_min > 0`) wait until candle #2 closes before deciding. */
  waitForClose: boolean;
  /** Milliseconds after the 15m boundary to wait before reading TWS's closed candle #2 (default 3000 ms). */
  closeSettleMs: number;
  /**
   * When true, verify candle #2 closed >= EMA 7 (and slopes/trend) via live TWS candles and price
   * from fresh candle-#3 Projected EMA 7. In "on" mode, missing TWS candles skip (`no_c2_candles`).
   */
  confirmClose: boolean;
  /** Resting buy limit sits this many % above candle #3's Projected EMA 7 (static, Follow = OFF). */
  entryLimitOffsetPct: number;
  /** How many seconds the static resting buy limit waits before IB cancels it (default 3600 = 60 min). */
  entryValidSec: number;
  /** Anti-knife guard: skip (`below_level`) if TWS live ask is > this % below planned buy limit. 0 = off. */
  entryLimitMaxBelowPct: number;
  /** Bracket exits measured from the buy limit. */
  takeProfitPct: number;
  stopPct: number;
  stopLimitOffsetPct: number;
  /** Skip alerts older than this many seconds on arrival (default 240 s). */
  maxAlertAgeSec: number;
  /** Minimum price floor ($). 0 = allow sub-$1 runners like OMSW/WFF. */
  minPrice: number;
  /** Minimum 2-candle (30m) dollar volume ($K; 150 = $150K). 0 = off. */
  minUsd30K: number;
  /** Minimum candle #2 fast EMA rise per 15m bar (%). 0 = off. */
  minSlopePct: number;
  /** Maximum candle #2 fast EMA rise per 15m bar (%): parabolic >= this is skipped. 0 = off. */
  maxSlopePct: number;
  /** Minimum candle #1 fast EMA rise per 15m bar (%) (v71 clean-trend filter). 0 = off. */
  minC1SlopePct: number;
  /** Skip (`wide_spread`) if TWS live bid-ask spread exceeds this % of mid. 0 = off. */
  maxSpreadPct: number;
  /** Live TWS 1-second RVD crash-bar filter (skip if active 1m candle is red with delta <= -X%). 0 = off. */
  maxRedDeltaPct: number;
  /** Only trade Momentum-list tickers (`on_screen === true`). */
  momentumOnly: boolean;
}

export const AUTO_T2_DEFAULTS: AutoT2Config = {
  enabled: true,
  windows: [{ start: "07:00", end: "16:00", amountUsd: 500, budgetUsd: 3000 }],
  maxWaiting: 3,
  maxOrdersPerDay: 18,
  maxPerTicker: 2,
  maxStopsPerDay: 3,
  emaLen: 7,
  slowEmaLen: 20,
  candleMinutes: 15,
  waitForClose: true,
  closeSettleMs: 3000,
  confirmClose: true,
  entryLimitOffsetPct: 0.5,
  entryValidSec: 3600,
  entryLimitMaxBelowPct: 3.0,
  takeProfitPct: 25.0,
  stopPct: 8.0,
  stopLimitOffsetPct: 3.0,
  maxAlertAgeSec: 240,
  minPrice: 0,
  minUsd30K: 150,
  minSlopePct: 2.0,
  maxSlopePct: 5.0,
  minC1SlopePct: 1.0,
  maxSpreadPct: 2.0,
  maxRedDeltaPct: 40,
  momentumOnly: true,
};

/**
 * Automation settings (`src/auto.ts`): runs Option A `PULL` (1m 20 EMA pullback) and/or `2T`
 * (15m 2-touch Projected EMA 7) channels. The whole `auto` section is optional in config.json, and
 * so is every key in it: missing keys take their value from {@link AUTO_DEFAULTS}. Mode ("off" /
 * "watch" / "on") is kept in state.json.
 */
export interface AutoConfig {
  /** Whether the Option A PULL channel trades when automation mode is "watch" or "on". */
  pullEnabled: boolean;
  /** NY trading windows and budgets for Option A PULL. Default: 04:00–16:00 NY, $500/trade, $2,000 budget (4 trades/day). */
  windows: AutoWindow[];
  /** Most resting auto buys waiting unfilled at once. */
  maxWaiting: number;
  /** Most auto buys placed in one NY day (filled or not), across all ranges. */
  maxOrdersPerDay: number;
  /** Most auto trades (working or filled) on one ticker per NY day. */
  maxPerTicker: number;
  /**
   * Daily kill-switch: once this many closed auto trades today end at a loss (stopped out), cancel
   * all waiting auto buys and block further alerts for the rest of the NY day. 0 = off.
   */
  maxStopsPerDay: number;
  /**
   * Simulated cash-account daily spend limit in USD: filled buys today + positions carried from an
   * earlier day at cost. 0 = off.
   */
  cashUsd: number;
  /** Read TWS SettledCash before placing a buy when mode is "on". Default false. */
  checkCash: boolean;
  /** Resting buy limit sits this many % above the PULL alert's 20 EMA. */
  entryLimitOffsetPct: number;
  /** How many seconds the resting buy limit waits before IB cancels it (GTD), never past window end. */
  entryValidSec: number;
  /**
   * Anti-knife crash guard: skip (`below_level`) if TWS's live ask is already more than this %
   * below the planned buy limit. 0 = off.
   */
  entryLimitMaxBelowPct: number;
  /** Bracket exits measured from the buy limit. */
  takeProfitPct: number;
  stopPct: number;
  stopLimitOffsetPct: number;
  /** Skip alerts older than this many seconds when they reach the bridge. */
  maxAlertAgeSec: number;
  /** Only trade PULL alerts from this candle timeframe in minutes (e.g. 1 for 1m). 0 = any candle. */
  candleMinutes: number;
  /** Defense-in-depth minimum EMA price ($). 0 = off. */
  minPrice: number;
  /** Defense-in-depth minimum 5-bar dollar volume ($K; 1000 = $1M). 0 = off. */
  minUsd5K: number;
  /** Defense-in-depth minimum 5-bar EMA slope (%). 0 = off. */
  minSlopePct: number;
  /** Skip (`wide_spread`) if TWS live bid-ask spread exceeds this % of mid. 0 = off. */
  maxSpreadPct: number;
  /**
   * Live TWS 1-second RVD filter: skip (`red_delta_crash`) if the active 1-minute candle is red
   * (`close < open`) and its net volume delta is at or below `-maxRedDeltaPct`% of candle volume.
   * 0 = off.
   */
  maxRedDeltaPct: number;
  /** Save TWS 1-minute candles (`logs/candles/`) for stocks with automated alerts. */
  saveCandles: boolean;
  /** Save TWS 5-second candles (`logs/candles-5s/`) around automated alerts for grading. */
  saveFineCandles: boolean;
  /** Hard lock: automation places orders on paper accounts (`D…`) only. By hand in config.json only. */
  paperOnly: boolean;
  /** Exit watch: take-profit price traded without filling — sell at bid after this grace (ms). */
  tpGraceMs: number;
  /** Exit watch: stop is due without filling — sell at bid after this grace (ms). */
  stopGraceMs: number;
  /** Exit watch: move rescue sell down to current bid this often (ms). */
  resellMs: number;
  /** 15m 2T automation channel settings. */
  t2: AutoT2Config;
}

export const AUTO_DEFAULTS: AutoConfig = {
  pullEnabled: true,
  windows: [{ start: "04:00", end: "16:00", amountUsd: 500, budgetUsd: 2000 }],
  maxWaiting: 2,
  maxOrdersPerDay: 12,
  maxPerTicker: 2,
  maxStopsPerDay: 2,
  cashUsd: 0,
  checkCash: false,
  entryLimitOffsetPct: 0.5,
  entryValidSec: 600,
  entryLimitMaxBelowPct: 3.0,
  takeProfitPct: 12.0,
  stopPct: 6.0,
  stopLimitOffsetPct: 3.0,
  maxAlertAgeSec: 60,
  candleMinutes: 1,
  minPrice: 1.0,
  minUsd5K: 1000,
  minSlopePct: 0.8,
  maxSpreadPct: 2.0,
  maxRedDeltaPct: 40,
  saveCandles: true,
  saveFineCandles: true,
  paperOnly: true,
  tpGraceMs: 1500,
  stopGraceMs: 1000,
  resellMs: 2000,
  t2: { ...AUTO_T2_DEFAULTS, windows: AUTO_T2_DEFAULTS.windows.map((window) => ({ ...window })) },
};

/** How many buys may fill in a range in one day: what its budget pays for. */
export function windowTrades(window: AutoWindow): number {
  return Math.floor(window.budgetUsd / window.amountUsd + 1e-9);
}

/** The most ranges a day may have. */
export const MAX_AUTO_WINDOWS = 8;

/** "HH:MM" as minutes after midnight, or null when it is not a time of day. */
export function minutesOfDay(text: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

export interface Config {
  tws: TwsConfig;
  http: { port: number };
  token: string;
  allowedOrigins: string[];
  displayGroup: number;
  paperOnly: boolean;
  enabled: boolean;
  halted: boolean;
  order: OrderConfig;
  limits: LimitsConfig;
  auto: AutoConfig;
}

/** The socket ports TWS and IB Gateway listen on by default; the HTTP side must stay off them. */
export const IB_API_PORTS: readonly number[] = [7496, 7497, 4001, 4002];

const TOKEN_FORMAT = /^[0-9a-f]{64}$/;

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`config.json is not usable:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

export function generateToken(): string {
  return randomBytes(32).toString("hex");
}

export function defaultConfig(token: string): Config {
  return {
    tws: { host: "127.0.0.1", port: 7497, clientId: 77 },
    http: { port: 8765 },
    token,
    allowedOrigins: ["https://pnldash.uz", "http://localhost:5173"],
    displayGroup: 1,
    paperOnly: true,
    enabled: true,
    halted: false,
    order: {
      qty: 100,
      priceFrom: "alert",
      limitOffsetPct: 1.0,
      quickLimitOffsetPct: 1.0,
      maxChasePct: 3.0,
      takeProfitPct: 10.0,
      stopPct: 5.0,
      stopLimitOffsetPct: 1.0,
      useAlertStop: true,
      outsideRth: true,
      maxChases: OPTIONAL_ORDER_DEFAULTS.maxChases,
      sellOffsetPct: OPTIONAL_ORDER_DEFAULTS.sellOffsetPct,
      amountUsd: OPTIONAL_ORDER_DEFAULTS.amountUsd,
      askFallback: OPTIONAL_ORDER_DEFAULTS.askFallback,
      entryStopPct: OPTIONAL_ORDER_DEFAULTS.entryStopPct,
      entryStopLimitPct: OPTIONAL_ORDER_DEFAULTS.entryStopLimitPct,
      entryValidSec: OPTIONAL_ORDER_DEFAULTS.entryValidSec,
      entryLimitOffsetPct: OPTIONAL_ORDER_DEFAULTS.entryLimitOffsetPct,
      entryLimitValidSec: OPTIONAL_ORDER_DEFAULTS.entryLimitValidSec,
      entryLimitMaxBelowPct: OPTIONAL_ORDER_DEFAULTS.entryLimitMaxBelowPct,
      watchStop: OPTIONAL_ORDER_DEFAULTS.watchStop,
    },
    limits: { maxShares: 500, maxNotionalUsd: 1000, maxOrdersPerDay: 20, duplicateWindowSec: 10 },
    auto: {
      ...AUTO_DEFAULTS,
      windows: AUTO_DEFAULTS.windows.map((window) => ({ ...window })),
      t2: { ...AUTO_T2_DEFAULTS, windows: AUTO_T2_DEFAULTS.windows.map((window) => ({ ...window })) },
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface NumberRule {
  integer?: boolean;
  min?: number;
  /** The value must be strictly above this. */
  above?: number;
  max?: number;
  /** The value must be strictly below this. */
  below?: number;
}

/** Collects every problem instead of stopping at the first, so one start shows the whole list. */
class Checker {
  readonly problems: string[] = [];

  section(value: unknown, path: string, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
    if (!isPlainObject(value)) {
      this.problems.push(`${path || "the file"} must be an object`);
      return {};
    }
    const prefix = path ? `${path}.` : "";
    for (const key of Object.keys(value)) {
      if (!keys.includes(key) && !optional.includes(key)) this.problems.push(`${prefix}${key} is not a known setting`);
    }
    for (const key of keys) {
      if (!(key in value)) this.problems.push(`${prefix}${key} is missing`);
    }
    return value;
  }

  number(section: Record<string, unknown>, path: string, key: string, rule: NumberRule, whenMissing = Number.NaN): number {
    if (!(key in section)) return whenMissing;
    const value = section[key];
    const name = path ? `${path}.${key}` : key;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      this.problems.push(`${name} must be a number`);
      return Number.NaN;
    }
    if (rule.integer && !Number.isInteger(value)) this.problems.push(`${name} must be a whole number`);
    if (rule.min !== undefined && value < rule.min) this.problems.push(`${name} must be at least ${rule.min}`);
    if (rule.above !== undefined && value <= rule.above) this.problems.push(`${name} must be above ${rule.above}`);
    if (rule.max !== undefined && value > rule.max) this.problems.push(`${name} must be at most ${rule.max}`);
    if (rule.below !== undefined && value >= rule.below) this.problems.push(`${name} must be below ${rule.below}`);
    return value;
  }

  boolean(section: Record<string, unknown>, path: string, key: string): boolean {
    if (!(key in section)) return false;
    const value = section[key];
    if (typeof value !== "boolean") {
      this.problems.push(`${path ? `${path}.${key}` : key} must be true or false`);
      return false;
    }
    return value;
  }
}

function checkOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin === value ? value : null;
  } catch {
    return null;
  }
}

/** Checks a parsed config.json. Throws a {@link ConfigError} that lists every problem found. */
export function validateConfig(raw: unknown): Config {
  const c = new Checker();
  const root = c.section(
    raw,
    "",
    ["tws", "http", "token", "allowedOrigins", "displayGroup", "paperOnly", "enabled", "halted", "order", "limits"],
    ["auto"],
  );

  const tws = "tws" in root ? c.section(root["tws"], "tws", ["host", "port", "clientId"]) : {};
  const host = tws["host"];
  if ("host" in tws && (typeof host !== "string" || host.trim() === "" || /\s/.test(host))) {
    c.problems.push("tws.host must be a host name or address");
  }
  const twsPort = c.number(tws, "tws", "port", { integer: true, min: 1, max: 65535 });
  const clientId = c.number(tws, "tws", "clientId", { integer: true, min: 1, max: 2147483647 });

  const http = "http" in root ? c.section(root["http"], "http", ["port"]) : {};
  const httpPort = c.number(http, "http", "port", { integer: true, min: 1024, max: 65535 });
  if (Number.isInteger(httpPort) && Number.isInteger(twsPort)) {
    if (httpPort === twsPort) {
      c.problems.push(`http.port (${httpPort}) clashes with tws.port: the bridge cannot listen on the port TWS uses`);
    } else if (IB_API_PORTS.includes(httpPort)) {
      c.problems.push(`http.port (${httpPort}) is one of the TWS / IB Gateway API ports (${IB_API_PORTS.join(", ")})`);
    }
  }

  const token = root["token"];
  if ("token" in root && (typeof token !== "string" || !TOKEN_FORMAT.test(token))) {
    c.problems.push(
      "token is missing or not 64 hex characters: delete config.json to get a new one on the next start, " +
        "or put the output of `openssl rand -hex 32` there",
    );
  }

  const allowedOrigins: string[] = [];
  if ("allowedOrigins" in root) {
    const list = root["allowedOrigins"];
    if (!Array.isArray(list)) {
      c.problems.push("allowedOrigins must be a list");
    } else {
      for (const item of list) {
        const origin = checkOrigin(item);
        if (origin === null) {
          c.problems.push(
            `allowedOrigins: ${JSON.stringify(item)} is not an origin (scheme://host[:port], no path, no "*")`,
          );
        } else {
          allowedOrigins.push(origin);
        }
      }
    }
  }

  const displayGroup = c.number(root, "", "displayGroup", { integer: true, min: 1, max: 99 });
  const paperOnly = c.boolean(root, "", "paperOnly");
  const enabled = c.boolean(root, "", "enabled");
  const halted = c.boolean(root, "", "halted");

  const order =
    "order" in root
      ? c.section(
          root["order"],
          "order",
          [
            "qty",
            "priceFrom",
            "limitOffsetPct",
            "maxChasePct",
            "takeProfitPct",
            "stopPct",
            "stopLimitOffsetPct",
            "useAlertStop",
            "outsideRth",
          ],
          [...Object.keys(OPTIONAL_ORDER_DEFAULTS), "quickLimitOffsetPct"],
        )
      : {};
  const qty = c.number(order, "order", "qty", { integer: true, min: 1 });
  const priceFrom = order["priceFrom"];
  if ("priceFrom" in order && priceFrom !== "alert" && priceFrom !== "ask") {
    c.problems.push('order.priceFrom must be "alert" or "ask"');
  }
  const limitOffsetPct = c.number(order, "order", "limitOffsetPct", { min: 0 });
  const quickLimitOffsetPct =
    "quickLimitOffsetPct" in order ? c.number(order, "order", "quickLimitOffsetPct", { min: 0, max: 20 }) : limitOffsetPct;
  const maxChasePct = c.number(order, "order", "maxChasePct", { min: 0 });
  const takeProfitPct = c.number(order, "order", "takeProfitPct", { min: 0 });
  const stopPct = c.number(order, "order", "stopPct", { min: 0, below: 100 });
  const stopLimitOffsetPct = c.number(order, "order", "stopLimitOffsetPct", { min: 0, below: 100 });
  const useAlertStop = c.boolean(order, "order", "useAlertStop");
  const outsideRth = c.boolean(order, "order", "outsideRth");
  const maxChases = c.number(order, "order", "maxChases", { integer: true, min: 0, max: 20 }, OPTIONAL_ORDER_DEFAULTS.maxChases);
  const sellOffsetPct = c.number(order, "order", "sellOffsetPct", { min: 0.1, max: 20 }, OPTIONAL_ORDER_DEFAULTS.sellOffsetPct);
  const amountUsd = c.number(order, "order", "amountUsd", { min: 0 }, OPTIONAL_ORDER_DEFAULTS.amountUsd);
  const askFallback = "askFallback" in order ? order["askFallback"] : OPTIONAL_ORDER_DEFAULTS.askFallback;
  if (askFallback !== "alert" && askFallback !== "none") {
    c.problems.push('order.askFallback must be "alert" or "none"');
  }
  const entryStopPct = c.number(order, "order", "entryStopPct", { min: 0, max: 50 }, OPTIONAL_ORDER_DEFAULTS.entryStopPct);
  const entryStopLimitPct = c.number(
    order,
    "order",
    "entryStopLimitPct",
    { min: 0.1, max: 20 },
    OPTIONAL_ORDER_DEFAULTS.entryStopLimitPct,
  );
  const entryValidSec = c.number(
    order,
    "order",
    "entryValidSec",
    { integer: true, min: 10, max: 3600 },
    OPTIONAL_ORDER_DEFAULTS.entryValidSec,
  );
  const entryLimitOffsetPct = c.number(
    order,
    "order",
    "entryLimitOffsetPct",
    { min: 0, max: 5 },
    OPTIONAL_ORDER_DEFAULTS.entryLimitOffsetPct,
  );
  const entryLimitValidSec = c.number(
    order,
    "order",
    "entryLimitValidSec",
    { integer: true, min: 10, max: 28800 },
    OPTIONAL_ORDER_DEFAULTS.entryLimitValidSec,
  );
  const entryLimitMaxBelowPct = c.number(
    order,
    "order",
    "entryLimitMaxBelowPct",
    { min: 0, max: 50 },
    OPTIONAL_ORDER_DEFAULTS.entryLimitMaxBelowPct,
  );
  const watchStop = "watchStop" in order ? c.boolean(order, "order", "watchStop") : OPTIONAL_ORDER_DEFAULTS.watchStop;
  if (priceFrom === "alert" && limitOffsetPct > maxChasePct) {
    c.problems.push(
      `order.limitOffsetPct (${limitOffsetPct}) is above order.maxChasePct (${maxChasePct}): ` +
        'with priceFrom "alert" every order would be refused as chasing',
    );
  }

  const limits =
    "limits" in root
      ? c.section(root["limits"], "limits", ["maxShares", "maxNotionalUsd", "maxOrdersPerDay", "duplicateWindowSec"])
      : {};
  const maxShares = c.number(limits, "limits", "maxShares", { integer: true, min: 1 });
  const maxNotionalUsd = c.number(limits, "limits", "maxNotionalUsd", { above: 0 });
  const maxOrdersPerDay = c.number(limits, "limits", "maxOrdersPerDay", { integer: true, min: 0 });
  const duplicateWindowSec = c.number(limits, "limits", "duplicateWindowSec", { min: 0 });
  if (qty > maxShares) {
    c.problems.push(`order.qty (${qty}) is above limits.maxShares (${maxShares}): the default order would be refused`);
  }
  if (amountUsd > maxNotionalUsd) {
    c.problems.push(
      `order.amountUsd (${amountUsd}) is above limits.maxNotionalUsd (${maxNotionalUsd}): ` +
        "an order may not cost more than that",
    );
  }

  // Automation (Option A PULL + 15m 2T). Every key is optional; unknown keys are rejected as typos.
  const autoKeys = Object.keys(AUTO_DEFAULTS);
  const auto = "auto" in root ? c.section(root["auto"], "auto", [], autoKeys) : {};
  const D = AUTO_DEFAULTS;
  const validateWindows = (section: Record<string, unknown>, path: string, defaults: readonly AutoWindow[]): AutoWindow[] => {
    if (!("windows" in section)) return defaults.map((window) => ({ ...window }));
    const list = section["windows"];
    const result: AutoWindow[] = [];
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_AUTO_WINDOWS) {
      c.problems.push(`${path} must be a list of 1 to ${MAX_AUTO_WINDOWS} ranges, each { "start", "end", "amountUsd", "budgetUsd" }`);
      return result;
    }
    list.forEach((item, index) => {
      const where = `${path}[${index}]`;
      const range = c.section(item, where, ["start", "end", "amountUsd", "budgetUsd"]);
      const time = (key: "start" | "end"): string => {
        const value = range[key];
        if (key in range && (typeof value !== "string" || minutesOfDay(value) === null)) {
          c.problems.push(`${where}.${key} must be a New York time of day as "HH:MM"`);
        }
        return typeof value === "string" ? value : "";
      };
      const start = time("start");
      const end = time("end");
      const from = minutesOfDay(start);
      const to = minutesOfDay(end);
      if (from !== null && to !== null && from >= to) {
        c.problems.push(`${where}.start (${start}) must be before its end (${end}), both on the same New York day`);
      }
      const rangeAmountUsd = c.number(range, where, "amountUsd", { above: 0 });
      const budgetUsd = c.number(range, where, "budgetUsd", { above: 0 });
      if (budgetUsd < rangeAmountUsd) {
        c.problems.push(`${where}.budgetUsd (${budgetUsd}) is under its amountUsd (${rangeAmountUsd}): it pays for no buy at all`);
      }
      result.push({ start, end, amountUsd: rangeAmountUsd, budgetUsd });
    });
    const byStart = result
      .map((window, index) => ({ index, from: minutesOfDay(window.start), to: minutesOfDay(window.end) }))
      .filter((w): w is { index: number; from: number; to: number } => w.from !== null && w.to !== null)
      .sort((a, b) => a.from - b.from);
    for (let i = 1; i < byStart.length; i += 1) {
      const before = byStart[i - 1];
      const after = byStart[i];
      if (before !== undefined && after !== undefined && after.from < before.to) {
        c.problems.push(`${path}[${before.index}] and ${path}[${after.index}] overlap: an alert must belong to one range`);
      }
    }
    return result;
  };

  const autoPullEnabled = "pullEnabled" in auto ? c.boolean(auto, "auto", "pullEnabled") : D.pullEnabled;
  const autoWindows = validateWindows(auto, "auto.windows", D.windows);
  const autoMaxWaiting = c.number(auto, "auto", "maxWaiting", { integer: true, min: 1, max: 50 }, D.maxWaiting);
  const autoMaxOrders = c.number(auto, "auto", "maxOrdersPerDay", { integer: true, min: 1, max: 500 }, D.maxOrdersPerDay);
  const autoMaxPerTicker = c.number(auto, "auto", "maxPerTicker", { integer: true, min: 1, max: 20 }, D.maxPerTicker);
  const autoMaxStopsPerDay = c.number(auto, "auto", "maxStopsPerDay", { integer: true, min: 0, max: 50 }, D.maxStopsPerDay);
  const autoCashUsd = c.number(auto, "auto", "cashUsd", { min: 0, max: 10_000_000 }, D.cashUsd);
  const autoCheckCash = "checkCash" in auto ? c.boolean(auto, "auto", "checkCash") : D.checkCash;
  const autoEntryLimitOffsetPct = c.number(auto, "auto", "entryLimitOffsetPct", { min: 0, max: 5 }, D.entryLimitOffsetPct);
  const autoEntryValidSec = c.number(auto, "auto", "entryValidSec", { integer: true, min: 10, max: 3600 }, D.entryValidSec);
  const autoEntryLimitMaxBelowPct = c.number(auto, "auto", "entryLimitMaxBelowPct", { min: 0, max: 50 }, D.entryLimitMaxBelowPct);
  const autoTakeProfitPct = c.number(auto, "auto", "takeProfitPct", { above: 0 }, D.takeProfitPct);
  const autoStopPct = c.number(auto, "auto", "stopPct", { above: 0, below: 100 }, D.stopPct);
  const autoStopLimitOffsetPct = c.number(auto, "auto", "stopLimitOffsetPct", { min: 0, below: 100 }, D.stopLimitOffsetPct);
  const autoMaxAlertAgeSec = c.number(auto, "auto", "maxAlertAgeSec", { integer: true, min: 5, max: 600 }, D.maxAlertAgeSec);
  const autoCandleMinutes = c.number(auto, "auto", "candleMinutes", { integer: true, min: 0, max: 240 }, D.candleMinutes);
  const autoMinPrice = c.number(auto, "auto", "minPrice", { min: 0, max: 10000 }, D.minPrice);
  const autoMinUsd5K = c.number(auto, "auto", "minUsd5K", { min: 0, max: 1_000_000 }, D.minUsd5K);
  const autoMinSlopePct = c.number(auto, "auto", "minSlopePct", { min: 0, max: 100 }, D.minSlopePct);
  const autoMaxSpreadPct = c.number(auto, "auto", "maxSpreadPct", { min: 0, max: 100 }, D.maxSpreadPct);
  const autoMaxRedDeltaPct = c.number(auto, "auto", "maxRedDeltaPct", { min: 0, max: 100 }, D.maxRedDeltaPct);
  const autoSaveCandles = "saveCandles" in auto ? c.boolean(auto, "auto", "saveCandles") : D.saveCandles;
  const autoSaveFineCandles = "saveFineCandles" in auto ? c.boolean(auto, "auto", "saveFineCandles") : D.saveFineCandles;
  const autoPaperOnly = "paperOnly" in auto ? c.boolean(auto, "auto", "paperOnly") : D.paperOnly;
  const tpGraceMs = c.number(auto, "auto", "tpGraceMs", { integer: true, min: 0, max: 60000 }, D.tpGraceMs);
  const stopGraceMs = c.number(auto, "auto", "stopGraceMs", { integer: true, min: 0, max: 60000 }, D.stopGraceMs);
  const resellMs = c.number(auto, "auto", "resellMs", { integer: true, min: 1000, max: 60000 }, D.resellMs);

  // 15m 2T channel (`auto.t2`): optional section; every key inside is optional.
  const T2D = AUTO_T2_DEFAULTS;
  const t2Keys = Object.keys(T2D);
  const t2Raw = "t2" in auto ? c.section(auto["t2"], "auto.t2", [], t2Keys) : {};
  const t2Enabled = "enabled" in t2Raw ? c.boolean(t2Raw, "auto.t2", "enabled") : T2D.enabled;
  const t2Windows = validateWindows(t2Raw, "auto.t2.windows", T2D.windows);
  const t2MaxWaiting = c.number(t2Raw, "auto.t2", "maxWaiting", { integer: true, min: 1, max: 50 }, T2D.maxWaiting);
  const t2MaxOrders = c.number(t2Raw, "auto.t2", "maxOrdersPerDay", { integer: true, min: 1, max: 500 }, T2D.maxOrdersPerDay);
  const t2MaxPerTicker = c.number(t2Raw, "auto.t2", "maxPerTicker", { integer: true, min: 1, max: 20 }, T2D.maxPerTicker);
  const t2MaxStopsPerDay = c.number(t2Raw, "auto.t2", "maxStopsPerDay", { integer: true, min: 0, max: 50 }, T2D.maxStopsPerDay);
  const t2EmaLen = c.number(t2Raw, "auto.t2", "emaLen", { integer: true, min: 2, max: 200 }, T2D.emaLen);
  const t2SlowEmaLen = c.number(t2Raw, "auto.t2", "slowEmaLen", { integer: true, min: 0, max: 200 }, T2D.slowEmaLen);
  const t2CandleMinutes = c.number(t2Raw, "auto.t2", "candleMinutes", { integer: true, min: 1, max: 240 }, T2D.candleMinutes);
  const t2WaitForClose = "waitForClose" in t2Raw ? c.boolean(t2Raw, "auto.t2", "waitForClose") : T2D.waitForClose;
  const t2CloseSettleMs = c.number(t2Raw, "auto.t2", "closeSettleMs", { integer: true, min: 0, max: 60000 }, T2D.closeSettleMs);
  const t2ConfirmClose = "confirmClose" in t2Raw ? c.boolean(t2Raw, "auto.t2", "confirmClose") : T2D.confirmClose;
  const t2EntryLimitOffsetPct = c.number(t2Raw, "auto.t2", "entryLimitOffsetPct", { min: 0, max: 5 }, T2D.entryLimitOffsetPct);
  const t2EntryValidSec = c.number(t2Raw, "auto.t2", "entryValidSec", { integer: true, min: 10, max: 28800 }, T2D.entryValidSec);
  const t2EntryLimitMaxBelowPct = c.number(t2Raw, "auto.t2", "entryLimitMaxBelowPct", { min: 0, max: 50 }, T2D.entryLimitMaxBelowPct);
  const t2TakeProfitPct = c.number(t2Raw, "auto.t2", "takeProfitPct", { above: 0 }, T2D.takeProfitPct);
  const t2StopPct = c.number(t2Raw, "auto.t2", "stopPct", { above: 0, below: 100 }, T2D.stopPct);
  const t2StopLimitOffsetPct = c.number(t2Raw, "auto.t2", "stopLimitOffsetPct", { min: 0, below: 100 }, T2D.stopLimitOffsetPct);
  const t2MaxAlertAgeSec = c.number(t2Raw, "auto.t2", "maxAlertAgeSec", { integer: true, min: 5, max: 900 }, T2D.maxAlertAgeSec);
  const t2MinPrice = c.number(t2Raw, "auto.t2", "minPrice", { min: 0, max: 10000 }, T2D.minPrice);
  const t2MinUsd30K = c.number(t2Raw, "auto.t2", "minUsd30K", { min: 0, max: 10_000_000 }, T2D.minUsd30K);
  const t2MinSlopePct = c.number(t2Raw, "auto.t2", "minSlopePct", { min: 0, max: 100 }, T2D.minSlopePct);
  const t2MaxSlopePct = c.number(t2Raw, "auto.t2", "maxSlopePct", { min: 0, max: 100 }, T2D.maxSlopePct);
  const t2MinC1SlopePct = c.number(t2Raw, "auto.t2", "minC1SlopePct", { min: 0, max: 100 }, T2D.minC1SlopePct);
  const t2MaxSpreadPct = c.number(t2Raw, "auto.t2", "maxSpreadPct", { min: 0, max: 100 }, T2D.maxSpreadPct);
  const t2MaxRedDeltaPct = c.number(t2Raw, "auto.t2", "maxRedDeltaPct", { min: 0, max: 100 }, T2D.maxRedDeltaPct);
  const t2MomentumOnly = "momentumOnly" in t2Raw ? c.boolean(t2Raw, "auto.t2", "momentumOnly") : T2D.momentumOnly;
  if (t2MaxSlopePct > 0 && t2MinSlopePct > 0 && t2MaxSlopePct <= t2MinSlopePct) {
    c.problems.push(`auto.t2.maxSlopePct (${t2MaxSlopePct}) must be above auto.t2.minSlopePct (${t2MinSlopePct})`);
  }

  const largestBuy = Math.max(
    0,
    ...(autoPullEnabled ? autoWindows.map((window) => window.amountUsd) : []),
    ...(t2Enabled ? t2Windows.map((window) => window.amountUsd) : []),
  );
  if (autoCashUsd > 0 && autoCashUsd < largestBuy) {
    c.problems.push(`auto.cashUsd (${autoCashUsd}) is under a range's amountUsd (${largestBuy}): no buy of that range would fit; 0 turns it off`);
  }

  if (c.problems.length > 0) throw new ConfigError(c.problems);

  return {
    auto: {
      pullEnabled: autoPullEnabled,
      windows: autoWindows,
      maxWaiting: autoMaxWaiting,
      maxOrdersPerDay: autoMaxOrders,
      maxPerTicker: autoMaxPerTicker,
      maxStopsPerDay: autoMaxStopsPerDay,
      cashUsd: autoCashUsd,
      checkCash: autoCheckCash,
      entryLimitOffsetPct: autoEntryLimitOffsetPct,
      entryValidSec: autoEntryValidSec,
      entryLimitMaxBelowPct: autoEntryLimitMaxBelowPct,
      takeProfitPct: autoTakeProfitPct,
      stopPct: autoStopPct,
      stopLimitOffsetPct: autoStopLimitOffsetPct,
      maxAlertAgeSec: autoMaxAlertAgeSec,
      candleMinutes: autoCandleMinutes,
      minPrice: autoMinPrice,
      minUsd5K: autoMinUsd5K,
      minSlopePct: autoMinSlopePct,
      maxSpreadPct: autoMaxSpreadPct,
      maxRedDeltaPct: autoMaxRedDeltaPct,
      saveCandles: autoSaveCandles,
      saveFineCandles: autoSaveFineCandles,
      paperOnly: autoPaperOnly,
      tpGraceMs,
      stopGraceMs,
      resellMs,
      t2: {
        enabled: t2Enabled,
        windows: t2Windows,
        maxWaiting: t2MaxWaiting,
        maxOrdersPerDay: t2MaxOrders,
        maxPerTicker: t2MaxPerTicker,
        maxStopsPerDay: t2MaxStopsPerDay,
        emaLen: t2EmaLen,
        slowEmaLen: t2SlowEmaLen,
        candleMinutes: t2CandleMinutes,
        waitForClose: t2WaitForClose,
        closeSettleMs: t2CloseSettleMs,
        confirmClose: t2ConfirmClose,
        entryLimitOffsetPct: t2EntryLimitOffsetPct,
        entryValidSec: t2EntryValidSec,
        entryLimitMaxBelowPct: t2EntryLimitMaxBelowPct,
        takeProfitPct: t2TakeProfitPct,
        stopPct: t2StopPct,
        stopLimitOffsetPct: t2StopLimitOffsetPct,
        maxAlertAgeSec: t2MaxAlertAgeSec,
        minPrice: t2MinPrice,
        minUsd30K: t2MinUsd30K,
        minSlopePct: t2MinSlopePct,
        maxSlopePct: t2MaxSlopePct,
        minC1SlopePct: t2MinC1SlopePct,
        maxSpreadPct: t2MaxSpreadPct,
        maxRedDeltaPct: t2MaxRedDeltaPct,
        momentumOnly: t2MomentumOnly,
      },
    },
    tws: { host: host as string, port: twsPort, clientId },
    http: { port: httpPort },
    token: token as string,
    allowedOrigins,
    displayGroup,
    paperOnly,
    enabled,
    halted,
    order: {
      qty,
      priceFrom: priceFrom as "alert" | "ask",
      limitOffsetPct,
      quickLimitOffsetPct,
      maxChasePct,
      takeProfitPct,
      stopPct,
      stopLimitOffsetPct,
      useAlertStop,
      outsideRth,
      maxChases,
      sellOffsetPct,
      amountUsd,
      askFallback: askFallback as "alert" | "none",
      entryStopPct,
      entryStopLimitPct,
      entryValidSec,
      entryLimitOffsetPct,
      entryLimitValidSec,
      entryLimitMaxBelowPct,
      watchStop,
    },
    limits: { maxShares, maxNotionalUsd, maxOrdersPerDay, duplicateWindowSec },
  };
}

/** Writes through a temp file so a crash never leaves half a config; the file is owner-only. */
function writeJsonFile(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Reads and checks config.json. A missing file is created from the defaults with a fresh random
 * token; a file that exists is never rewritten here, only refused when it is wrong.
 */
export function loadOrCreateConfig(file: string): { config: Config; created: boolean } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    const config = defaultConfig(generateToken());
    writeJsonFile(file, config);
    return { config, created: true };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError([`it is not valid JSON (${err instanceof Error ? err.message : String(err)})`]);
  }
  return { config: validateConfig(raw), created: false };
}

/**
 * Saves the halt switch. Only `halted` is changed in the file as it is on disk, so settings the
 * owner edited by hand since the start are kept (they take effect at the next start).
 */
export function persistHalted(file: string, halted: boolean): void {
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!isPlainObject(raw)) throw new Error("config.json does not hold a JSON object");
  raw["halted"] = halted;
  writeJsonFile(file, raw);
}
