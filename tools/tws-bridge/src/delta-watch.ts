import fs from "node:fs";
import path from "node:path";
import type { OrderRecord } from "./book.js";
import { DELTA_BAR_SEC, deltaCandles, deltaInside, readDelta } from "./delta.js";
import type { DeltaCandle, DeltaMoment, DeltaSign } from "./delta.js";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { Candle } from "./link.js";
import { nyDate, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The delta watch (`auto.deltaWatch`, 2026-12-07): it watches, and writes down. It sells nothing.
//
// The operator, with the seconds' delta under the chart (the companion indicator VD-S), watching
// their own paper trades live: "delta is working as a cheat-code", "appeared bearish divergence and
// price dropped". On five days of the plan's trades, with the one-minute delta standing in for the
// seconds', a divergence in the take-profit's place was ahead of the plan and level with the band
// exit (research/ema-vwap/pop_cvd_study.py, tables 6 and 6b): 25 trades. Asked what the helper
// should do with TWS's 5-second candles, the operator chose "Watch only": so, for every order of
// the book that holds shares (the automation's and the clicked ones), a few seconds after each
// 3-minute candle's end, the hour of 5-second candles is read from TWS, the delta of each finished
// 3-minute candle since the buy is worked out, and a line is written for it; and when a sign
// appears that the research sold on, a line says what would have been sold, at what price. The
// candles are kept beside the log (`logs/delta/<New York date>/<TICKER>-<order id>.json`), so the
// seconds of the whole trade are there to measure the idea on.
//
// Inside the candle (the same day, after CHGA: bought at a spike's top and stopped 94 seconds
// later, all of it inside one 3-minute candle, the operator: "we should somehow exit the trade
// earlier if red deltas are rising"): each read also says where the buy's own candle stood as the
// buy filled, and the first moment after it at which the forming candle's delta was red and twice
// the usual size (`what: "bright"`, the price then). A trade is read once more ten seconds after
// it has ended, so one that lived inside a single candle still leaves its seconds and that line.
//
// It reads TWS's price history and writes files. It places, changes and cancels nothing, holds no
// market-data line, and nothing of the automation waits for it or is decided by it.

/** What the watch needs of the bridge: its orders, and a stock's 5-second candles of the hour up to an instant. */
export interface DeltaWatchHost {
  allOrders(): OrderRecord[];
  autoFineCandles(ticker: string, endMs: number): Promise<Candle[]>;
}

export interface DeltaWatchOptions {
  bridge: DeltaWatchHost;
  journal: Journal;
  /** Where the candles go: `<dir>/<New York date>/<TICKER>-<order id>.json`. */
  dir: string;
  clock?: Clock;
  /** One line for the console. */
  say?: (message: string) => void;
  /** How often it looks (default a second); 0 = never by itself (a test calls `sweep`). */
  everyMs?: number;
}

/** A rule the research sold on: its sign, and what the trade must have done first. */
export type DeltaRule = "weaker_high" | "high_red" | "green_big_red";
const RULES: ReadonlyArray<{ rule: DeltaRule; sign: DeltaSign; needs: "up10" | "profit"; words: string }> = [
  { rule: "weaker_high", sign: "weaker_high", needs: "up10", words: "the high met again on under half the delta that made it, the trade 10% up before" },
  { rule: "high_red", sign: "high_red", needs: "up10", words: "the high met again on a red delta, the trade 10% up before" },
  { rule: "green_big_red", sign: "green_big_red", needs: "profit", words: "a green candle with a big red delta, the trade in profit" },
];

/** A candle is read this long after its end: TWS needs a moment to have it whole (the band's read comes at 3 s). */
export const DELTA_LAG_MS = 5_000;
/** A read that failed is not asked again before this. */
const RETRY_MS = 30_000;
/** A trade that has ended is read once more this long after: TWS has its last seconds by then. */
export const DELTA_LAST_READ_MS = 10_000;
/**
 * The most reads in any ten minutes. IB allows 60 history requests in ten minutes for everything
 * the helper asks (the band of each kept trade, the candle savers), and the band's reads decide an
 * exit, which these never do: so this watch keeps to a third. Six positions are read at every
 * candle; with more, each is read less often and its lines come a candle or two late.
 */
export const DELTA_READS_PER_10_MIN = 20;
const TEN_MIN_MS = 600_000;
const BAR_MS = DELTA_BAR_SEC * 1000;

interface Held {
  orderId: number;
  ticker: string;
  /** When the buy first filled: the journal's word for it, else when the watch first saw the shares. */
  sinceMs: number;
  /** The 5-second candles read so far, by their start. */
  bars: Map<number, Candle>;
  /** The count of 3-minute candles that had ended (with the lag) at the last read. */
  mark: number;
  /** The start of the last candle a line was written for. */
  judged: number;
  /** The highest high since the buy, over the candles judged. */
  best: number;
  would: Array<{ rule: DeltaRule; at: string; price: number; gain_pct: number }>;
  /** How many candles a line was written for. */
  lines: number;
  notBeforeMs: number;
  /** The buy's price, as last seen on the order. */
  fill: number | null;
  /** When the order was first seen to hold nothing; null while it holds shares. */
  endedMs: number | null;
  /** The first bright red moment after the buy, once found and written down. */
  bright: Record<string, number | string> | null;
  /** Where the buy's candle stood as the buy filled. */
  atFill: Record<string, number> | null;
}

export class DeltaWatch {
  private readonly bridge: DeltaWatchHost;
  private readonly journal: Journal;
  private readonly dir: string;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly everyMs: number;
  private readonly held = new Map<number, Held>();
  /** When each of the last reads was asked for. */
  private asks: number[] = [];
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(options: DeltaWatchOptions) {
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.dir = options.dir;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.everyMs = options.everyMs ?? 1000;
  }

  /** Starts looking on its timer. The timer never keeps the process alive. */
  start(): void {
    if (this.timer !== null || this.everyMs <= 0) return;
    this.timer = setInterval(() => void this.sweep(), this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** The orders being watched: for tests and the status line. */
  watching(): Array<{ order_id: number; ticker: string }> {
    return [...this.held.values()].map((h) => ({ order_id: h.orderId, ticker: h.ticker }));
  }

  /** One look. A second call while one runs waits for that one and does no more. Never throws. */
  sweep(): Promise<void> {
    if (this.running !== null) return this.running;
    this.running = this.work()
      .catch((err: unknown) => {
        console.error("tws-bridge: error in the delta watch:", err);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async work(): Promise<void> {
    const now = this.clock();
    const holding = new Map<number, OrderRecord>();
    for (const record of this.bridge.allOrders()) if (record.held_qty > 0) holding.set(record.order_id, record);

    // An order that holds nothing any more: one last read a few seconds on (a trade can begin and
    // end inside one candle), its last word, and it is let go.
    for (const [orderId, h] of this.held) {
      if (holding.has(orderId)) {
        h.endedMs = null;
        continue;
      }
      if (h.endedMs === null) h.endedMs = now;
      if (now - h.endedMs < DELTA_LAST_READ_MS) continue;
      this.held.delete(orderId);
      try {
        for (const bar of await this.bridge.autoFineCandles(h.ticker, now)) h.bars.set(bar.t, bar);
        this.asks.push(now);
        this.judge(h, h.fill, Math.floor((now - DELTA_LAG_MS) / BAR_MS));
        this.inside(h);
        this.keep(h);
      } catch (err) {
        if (!(err instanceof BridgeError && err.code === "tws_down")) this.journal.write("auto_delta_failed", { order_id: h.orderId, ticker: h.ticker, error: errorMessage(err) });
      }
      this.journal.write("auto_delta", { what: "ended", order_id: orderId, ticker: h.ticker, candles: h.lines, would: h.would, at_fill: h.atFill, bright: h.bright });
    }

    const mark = Math.floor((now - DELTA_LAG_MS) / BAR_MS);
    for (const record of holding.values()) {
      if (this.held.has(record.order_id)) continue;
      const h: Held = { orderId: record.order_id, ticker: record.ticker, sinceMs: this.filledAt(record, now), bars: new Map(), mark: -1, judged: -1, best: 0, would: [], lines: 0, notBeforeMs: 0, fill: record.avg_fill_price, endedMs: null, bright: null, atFill: null };
      this.held.set(record.order_id, h);
      this.journal.write("auto_delta", { what: "watching", order_id: h.orderId, ticker: h.ticker, since: new Date(h.sinceMs).toISOString() });
    }
    // The one read longest ago goes first, so that a full budget is shared out in turn.
    const due = [...this.held.values()].filter((h) => h.mark < mark && now >= h.notBeforeMs).sort((a, b) => a.mark - b.mark);
    for (const h of due) {
      const record = holding.get(h.orderId);
      if (record === undefined) continue;
      this.asks = this.asks.filter((at) => now - at < TEN_MIN_MS);
      if (this.asks.length >= DELTA_READS_PER_10_MIN) break;
      this.asks.push(now);
      let read: Candle[];
      try {
        read = await this.bridge.autoFineCandles(h.ticker, now);
      } catch (err) {
        // TWS is not there: nothing was asked; the next look asks again.
        if (err instanceof BridgeError && err.code === "tws_down") continue;
        h.notBeforeMs = this.clock() + RETRY_MS;
        this.journal.write("auto_delta_failed", { order_id: h.orderId, ticker: h.ticker, error: errorMessage(err) });
        continue;
      }
      h.mark = mark;
      h.fill = record.avg_fill_price;
      for (const bar of read) h.bars.set(bar.t, bar);
      this.judge(h, h.fill, mark);
      this.inside(h);
      this.keep(h);
    }
  }

  /**
   * The delta inside the candles since the buy: how the buy's own candle stood as the buy filled,
   * and the first bright red moment after it, each written down once.
   */
  private inside(h: Held): void {
    const fill = h.fill;
    if (fill === null || !(fill > 0) || h.bright !== null) return;
    const bars = [...h.bars.values()].sort((a, b) => a.t - b.t);
    const { before, bright } = deltaInside(bars, h.sinceMs / 1000);
    const size = (m: DeltaMoment): Record<string, number> => ({ running: Math.round(m.running), usual: Math.round(m.usual) });
    if (h.atFill === null && before !== null) h.atFill = size(before);
    if (bright === null) return;
    h.bright = {
      at: new Date(bright.t * 1000).toISOString(),
      secs: Math.round(bright.t - h.sinceMs / 1000),
      price: bright.price,
      gain_pct: round2((bright.price / fill - 1) * 100),
      ...size(bright),
    };
    this.journal.write("auto_delta", { what: "bright", order_id: h.orderId, ticker: h.ticker, fill, at_fill: h.atFill, ...h.bright });
  }

  /** A line for each 3-minute candle that has ended since the last look, from the buy's own candle on. */
  private judge(h: Held, fill: number | null, mark: number): void {
    if (fill === null || !(fill > 0)) return;
    const bars = [...h.bars.values()].sort((a, b) => a.t - b.t);
    // Only whole candles: the one still forming (and one whose end has not had its lag) waits.
    const candles = deltaCandles(bars).filter((c) => c.t / DELTA_BAR_SEC < mark);
    const sinceT = Math.floor(h.sinceMs / 1000 / DELTA_BAR_SEC) * DELTA_BAR_SEC;
    const from = candles.findIndex((c) => c.t >= sinceT);
    if (from < 0) return;
    // The read reaches an hour back: a buy older than that has lost its first candles here.
    const partial = (candles[from] as DeltaCandle).t > sinceT;
    for (let i = from; i < candles.length; i++) {
      const candle = candles[i] as DeltaCandle;
      if (candle.t <= h.judged) {
        h.best = Math.max(h.best, candle.h);
        continue;
      }
      const reading = readDelta(candles, from, i);
      // What the trade had done before this candle's close decides whether a sign counts.
      const up10 = Math.max(h.best, candle.h) >= fill * 1.1;
      const inProfit = candle.c > fill;
      h.best = Math.max(h.best, candle.h);
      h.judged = candle.t;
      h.lines += 1;
      const at = new Date(candle.t * 1000).toISOString();
      const gain = round2((candle.c / fill - 1) * 100);
      this.journal.write("auto_delta", {
        what: "candle",
        order_id: h.orderId,
        ticker: h.ticker,
        candle: at,
        open: candle.o,
        high: candle.h,
        low: candle.l,
        close: candle.c,
        volume: candle.v,
        delta: Math.round(candle.delta),
        times: reading.times === null ? null : round2(reading.times),
        green: reading.green,
        big: reading.big,
        signs: reading.signs,
        fill,
        gain_pct: gain,
        best_pct: round2((h.best / fill - 1) * 100),
        in_profit: inProfit,
        up10,
        ...(partial ? { partial: true } : {}),
      });
      for (const r of RULES) {
        if (!reading.signs.includes(r.sign) || h.would.some((w) => w.rule === r.rule)) continue;
        if (r.needs === "up10" ? !up10 : !inProfit) continue;
        h.would.push({ rule: r.rule, at, price: candle.c, gain_pct: gain });
        this.journal.write("auto_delta", { what: "would_sell", order_id: h.orderId, ticker: h.ticker, rule: r.rule, candle: at, price: candle.c, fill, gain_pct: gain });
        this.say(`auto ${h.ticker} delta (watching only): would sell at ${candle.c} (${gain >= 0 ? "+" : ""}${gain}% from the buy): ${r.words}`);
      }
    }
  }

  /** The trade's 5-second candles, rewritten whole at each read. A failure costs the file, not the watch. */
  private keep(h: Held): void {
    try {
      const file = path.join(this.dir, nyDate(h.sinceMs), `${h.ticker.replaceAll(/[^A-Z0-9.]/g, "_")}-${h.orderId}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const bars = [...h.bars.values()].sort((a, b) => a.t - b.t);
      const body = {
        ticker: h.ticker,
        order_id: h.orderId,
        since: new Date(h.sinceMs).toISOString(),
        fill: h.fill,
        saved_at: new Date(this.clock()).toISOString(),
        source: "TWS, 5 secs, trades, every session",
        columns: "t o h l c v n",
        candles: bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.n]),
      };
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(body));
      fs.renameSync(temp, file);
    } catch (err) {
      console.error("tws-bridge: the delta watch could not write its candles:", err);
    }
  }

  /** When the buy first filled, by the day's log (a restart finds a trade already held); else now. */
  private filledAt(record: OrderRecord, now: number): number {
    for (const day of new Set([nyDate(now), nyDate(now - 24 * 3_600_000)])) {
      let lines: ReturnType<Journal["readDay"]> = [];
      try {
        lines = this.journal.readDay(day);
      } catch {
        // a day with no log
      }
      for (const line of lines) {
        if (line["type"] !== "fill" || line["order_id"] !== record.order_id || line["leg"] !== "parent") continue;
        const t = typeof line["t"] === "string" ? Date.parse(line["t"]) : Number.NaN;
        if (Number.isFinite(t) && t <= now) return t;
      }
    }
    return now;
  }
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
