import fs from "node:fs";
import path from "node:path";
import type { AutoConfig } from "./config.js";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { Candle, QuoteField } from "./link.js";
import { formatPrice } from "./order.js";
import { nyDate, nyInstant, nyTime, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The delta entry watch (`auto.deltaEntryWatch`, 2026-12-11): it watches, and writes down. It buys nothing.
//
// The operator trades the 1-minute chart by hand with the seconds' delta under it (rvol-delta.pine)
// and put a rule to the automation's POP: "when yellow POP closes we check it's green delta and if
// it's greater than 20% we try to enter as we do now, otherwise we wait for the green candle to get
// a green +20% delta but above the pop price and enter there with the current rules", the second
// candle one that "must break out the alert candle (above the wick)". Measured on a replica of five
// days with the pane's own numbers (research/ema-vwap/pop_delta_entry_study.py): bought at the
// breakout candle's close it was a little ahead of the plan (+$530 against +$438 on 14 and 15
// trades: two stops avoided, one trade added, one lost), which is too few to switch the automation
// on. Asked "why not to use this new rule with 1min from now on", and shown that the helper cannot
// see the delta and that fourteen trades of a replica decide nothing: "Let's do it", as a second
// channel that watches first, beside the plan, which goes on untouched.
//
// So, for every yellow POP of the 1-minute alert (the automation itself trades another candle,
// `auto.popCandleMinutes`, and only writes these down):
//   - the POP candle's seconds are read from TWS (1-second candles of trades, every session) and
//     its net is worked out the pane's way: each second that traded counts whole as bought or sold
//     by its close against the second before it, and the net is taken as a share of the volume;
//   - at `auto.deltaEntryCutPct` (20) or more: "would buy" as the plan does, over the POP candle's
//     high, with the plan's own rules for the trigger's distance and the spread;
//   - under it: the stock is followed for `auto.deltaEntryWaitMin` (15) minutes on a quote stream,
//     and each minute that ends over the POP candle's high has its seconds read: the first that is
//     green, has a net at the cut or more and closed over that high is "would buy at its close".
// Every step is an `auto_delta_entry` log line, and the seconds read are kept beside the log
// (`logs/delta-entry/<New York date>/<TICKER>-<hhmmss>.json`), so the numbers can be set against the
// chart's and the trades replayed.
//
// It reads TWS's price history and a quote stream, and writes files. It places, changes and cancels
// nothing in any mode, has no hand on an order or on the automation's counts, and nothing of the
// automation waits for it or is decided by it; whatever fails in it ends in its own log line.

/** A yellow POP of another candle than the automation trades, as the automation wrote it down (`auto_recorded`). */
export interface RecordedPop {
  alert_id: string;
  ticker: string;
  alert_at: string;
  candle_tf: string | null;
  price: number | null;
  pop_high: number | null;
  ran_pct: number | null;
  /** The script's RVol of the POP candle, %: what "hot" is read from, as the pane reads it. */
  rvol1: number | null;
  on_list: boolean | null;
  list_rvol1: number | null;
}

export interface EntryQuoteListener {
  onPrice(field: QuoteField, price: number): void;
  onError?(code: number, message: string): void;
}

/** What the watch needs of the bridge: a stock's 1-second candles, a quote read, and a quote stream. Reads, all three. */
export interface DeltaEntryHost {
  /** The 1-second candles (trades, every session) of the `seconds` up to `endMs`, oldest first. */
  autoSecondCandles(ticker: string, endMs: number, seconds: number): Promise<Candle[]>;
  /** The live bid and ask, read once (the plan's spread rule). */
  autoQuote(ticker: string, waitMs: number): Promise<{ bid: number | null; ask: number | null }>;
  /** A live stream of bid, ask and last trade; resolves with what ends it. */
  autoWatchQuotes(ticker: string, listener: EntryQuoteListener): Promise<() => void>;
  /**
   * What names TWS's connection as it stands (when it came up), null while there is none. A quote
   * stream dies with its connection and nobody is told: a follow whose session is no longer this
   * one has lost its stream.
   */
  linkSession(): number | null;
}

export interface DeltaEntryOptions {
  auto: AutoConfig;
  bridge: DeltaEntryHost;
  journal: Journal;
  /** Where the seconds read go: `<dir>/<New York date>/<TICKER>-<hhmmss>.json`. */
  dir: string;
  clock?: Clock;
  /** One line for the console. */
  say?: (message: string) => void;
  /** How often it looks at the stocks it follows (default a second); 0 = never by itself (a test calls `sweep`). */
  everyMs?: number;
  /** How long the spread's quote is waited for (tests shorten it). */
  spreadWaitMs?: number;
  /** Waits this many milliseconds (default: a timer; a test moves its clock). */
  pause?: (ms: number) => Promise<void>;
}

const MINUTE = 60_000;
/** The candle judged: the 1-minute alert's. The reads and the following are built for one minute and no other. */
export const ENTRY_CANDLE_MIN = 1;
/** The seconds asked for at each read: the candle, and two minutes before it for the second its first one is set against. */
export const ENTRY_READ_SEC = 180;
/** A minute is looked at this long after its end: TWS needs a moment to have its last second whole. */
export const ENTRY_LAG_MS = 2_000;
/**
 * A POP candle's seconds are read no sooner than this after its end. On 2026-12-11 XTLB's alert came
 * 1.2 s after its candle and TWS did not have the candle's last seconds yet: the read closed 3% off
 * the alert's price and the POP went unjudged (`other_candle`).
 */
export const ENTRY_POP_READ_AFTER_MS = 3_000;
/** A POP heard later than this after its candle's end is not judged: the rule starts at the close. */
export const ENTRY_LATE_MS = 30_000;
/** The most stocks followed at once (each holds one market-data line for the wait). */
export const ENTRY_MAX_FOLLOW = 5;
/**
 * The most reads of seconds in any ten minutes. IB allows 60 history requests in ten minutes for
 * everything the helper asks (the exit watch's reads decide an exit, the delta watch and the two
 * candle savers ask too) and these decide nothing, so this watch keeps to a quarter.
 */
export const ENTRY_READS_PER_10_MIN = 15;
/** …of which this many are kept for POPs: the candles of the stocks followed may use the rest. */
export const ENTRY_POP_RESERVE = 5;
/** The same seconds asked for again within this long are one request: IB takes a repeat that soon for a pacing violation. */
const SAME_READ_MS = 15_000;
/** A candle of this many percent of a normal one is "hot": the pane leaves a slice with over half of its volume out. */
const HOT_RVOL = 1000;
/** The hours judged, in minutes of New York's day: 04:00 to 16:00, the day the measurement covered. */
const DAY_START_MIN = 240;
const DAY_END_MIN = 960;
/** TWS's candle is the alert's when it closed within this many percent of the alert's price. */
export const ENTRY_SAME_CLOSE_PCT = 1;
/** "At its close": a limit this far over the breakout candle's close. */
export const ENTRY_CLOSE_LIMIT_PCT = 1;
const SPREAD_WAIT_MS = 1500;
const TEN_MIN_MS = 600_000;

/** One candle's seconds, read the pane's way. */
export interface SliceRead {
  /** The net as a share of the volume, %, one decimal; null with no trade in the candle. */
  share: number | null;
  /** The same with the biggest second left out, where that second holds over half of the volume; else null. */
  share_without_big: number | null;
  /** Whether `share` leaves that second out (a hot candle: the pane's rule for an auction or a block). */
  cross: boolean;
  /** The read held nothing before the candle's first traded second: that second was set against its own open. */
  no_before: boolean;
  volume: number;
  slices: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * The net of the candle [`fromSec`, `toSec`) out of 1-second candles, as rvol-delta.pine counts it
 * (v4's rule, v8's cross): each second that traded counts whole as bought or sold by its close
 * against the traded second before it (by its own open when they are equal, by the side before
 * when that says nothing either); on a hot candle a single second with over half of the volume
 * counts for neither side. Seconds before `fromSec` only give the first one its "second before";
 * a second without a trade is no slice, but TWS writes it flat at the last trade's price, so the
 * first traded second after such ones is set against that price, as the pane sets it against the
 * last trade however long ago.
 */
export function sliceDelta(bars: readonly Candle[], fromSec: number, toSec: number, hot: boolean): SliceRead {
  const rows = bars.filter((bar) => bar.t < toSec).sort((a, b) => a.t - b.t);
  const inside = rows.filter((bar) => bar.v > 0 && bar.t >= fromSec);
  const volume = inside.reduce((sum, bar) => sum + bar.v, 0);
  const first = inside[0];
  const last = inside[inside.length - 1];
  if (first === undefined || last === undefined || !(volume > 0)) {
    return { share: null, share_without_big: null, cross: false, no_before: false, volume: 0, slices: 0, open: null, high: null, low: null, close: null };
  }
  let big = first;
  for (const bar of inside) if (bar.v > big.v) big = bar;
  const hasBig = big.v > 0.5 * volume;
  let noBefore = false;
  const net = (leaveOut: boolean): number => {
    let prevC: number | null = null;
    let prevS = 0;
    let delta = 0;
    for (const bar of rows) {
      if (!(bar.v > 0)) {
        // An empty second: where nothing traded before it in the read, it still says what the last trade's price was.
        if (prevC === null && bar.c > 0) prevC = bar.c;
        continue;
      }
      if (bar === first && prevC === null) noBefore = true;
      const vsPrev = prevC !== null && bar.c > prevC ? 1 : prevC !== null && bar.c < prevC ? -1 : 0;
      const vsOpen = bar.c > bar.o ? 1 : bar.c < bar.o ? -1 : 0;
      let side = vsPrev !== 0 ? vsPrev : vsOpen;
      if (side === 0) side = prevS;
      prevC = bar.c;
      if (leaveOut && bar === big) continue;
      if (bar.t >= fromSec) delta += side * bar.v;
      prevS = side;
    }
    return delta;
  };
  const cross = hot && hasBig;
  return {
    share: round1((net(cross) / volume) * 100),
    share_without_big: hasBig ? round1((net(true) / volume) * 100) : null,
    cross,
    no_before: noBefore,
    volume,
    slices: inside.length,
    open: first.o,
    high: Math.max(...inside.map((bar) => bar.h)),
    low: Math.min(...inside.map((bar) => bar.l)),
    close: last.c,
  };
}

/** One stock followed after a POP whose own candle was under the cut. */
interface Follow {
  pop: RecordedPop;
  ticker: string;
  /** The POP candle's end. */
  endMs: number;
  /** What the candle waited for must close over: the POP candle's high (the alert's price when that is higher). */
  level: number;
  /** The end of the last minute waited for. */
  untilMs: number;
  /** The end of the next minute to look at. */
  nextEnd: number;
  /** A normal minute of the stock in TWS's volume, from the POP candle's own volume and the alert's RVol; null when unknown. */
  norm: number | null;
  /**
   * Each minute's last trades as the stream gave them, by the minute's start: the first price heard
   * in it, the last (its close), how many came, and the last price heard before it (null: none).
   */
  minutes: Map<number, { first: number; close: number; ticks: number; before: number | null }>;
  /** The last trade's price as last heard. */
  last: number | null;
  /** The connection the stream was opened on. */
  session: number | null;
  /** How many candles that stood over the level could not have their seconds read. */
  unread: number;
  bid: number | null;
  ask: number | null;
  stop: (() => void) | null;
  /** How many candles had their seconds read. */
  read: number;
  file: string;
  kept: { ticker: string; alert_id: string; alert_at: string; candle_end: string; reads: Array<Record<string, unknown>> };
  ended: boolean;
}

export class DeltaEntryWatch {
  private readonly auto: AutoConfig;
  private readonly bridge: DeltaEntryHost;
  private readonly journal: Journal;
  private readonly dir: string;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly everyMs: number;
  private readonly spreadWaitMs: number;
  private readonly pause: (ms: number) => Promise<void>;
  private readonly follows = new Map<string, Follow>();
  /** The stocks with a "would buy at its close" today: one a stock a day, as the plan has one trade. */
  private done = new Set<string>();
  /** The alerts judged today: a replay of the feed is not judged twice. */
  private seen = new Set<string>();
  private day = "";
  /** When each of the last reads of seconds was asked for. */
  private asks: number[] = [];
  /** The reads of the last seconds, by stock and end: asked for again that soon, the same answer serves. */
  private readonly recent = new Map<string, { at: number; read: Promise<{ bars: Candle[] } | { error: string; reason: string }> }>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: DeltaEntryOptions) {
    this.auto = options.auto;
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.dir = options.dir;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.everyMs = options.everyMs ?? 1000;
    this.spreadWaitMs = options.spreadWaitMs ?? SPREAD_WAIT_MS;
    this.pause = options.pause ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.restore();
  }

  /** Starts looking at the stocks it follows on its timer. The timer never keeps the process alive. */
  start(): void {
    if (this.timer !== null || this.everyMs <= 0 || this.closed) return;
    this.timer = setInterval(() => void this.sweep(), this.everyMs);
    this.timer.unref();
  }

  /** Ends the timer and every quote stream. Nothing is judged after it. */
  close(): void {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    for (const follow of this.follows.values()) {
      follow.ended = true;
      this.endStream(follow);
    }
    this.follows.clear();
  }

  /** The stocks followed now: for tests and the console. */
  following(): string[] {
    return [...this.follows.keys()];
  }

  /** A yellow POP the automation wrote down and does not trade. Judged in its turn; never throws. */
  note(pop: RecordedPop): void {
    if (this.closed) return;
    this.queue = this.queue
      .then(() => this.judge(pop))
      .catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the delta entry watch", message: errorMessage(err) });
        console.error("tws-bridge: error in the delta entry watch:", err);
      });
  }

  /** Resolves once every POP handed over so far has been judged. */
  idle(): Promise<void> {
    return this.queue;
  }

  /**
   * One look at the stocks followed: each minute that has ended, in order, and the wait's end. A
   * second call while one runs waits for that one and does no more. Never throws.
   */
  sweep(): Promise<void> {
    if (this.running !== null) return this.running;
    this.running = this.work()
      .catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the delta entry watch", message: errorMessage(err) });
        console.error("tws-bridge: error in the delta entry watch:", err);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  // ------------------------------------------------------------ a POP

  private async judge(pop: RecordedPop): Promise<void> {
    if (this.closed) return;
    const minutes = ENTRY_CANDLE_MIN;
    const tf = pop.candle_tf === null ? 1 : Number(pop.candle_tf.trim());
    if (tf !== minutes) return; // another candle again: not this watch's
    const now = this.clock();
    this.rollDay(now);
    if (this.seen.has(pop.alert_id)) return;
    this.seen.add(pop.alert_id);

    const ticker = pop.ticker.toUpperCase();
    const alertMs = Date.parse(pop.alert_at);
    const candleMs = minutes * MINUTE;
    const endMs = Math.floor(alertMs / candleMs) * candleMs;
    const base = {
      alert_id: pop.alert_id,
      ticker,
      alert_at: pop.alert_at,
      candle_end: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null,
      price: pop.price,
      pop_high: pop.pop_high,
      ran_pct: pop.ran_pct,
      rvol1: pop.rvol1,
    };
    const skip = (reason: string, text: string, more: Record<string, unknown> = {}): void => {
      this.journal.write("auto_delta_entry", { ...base, action: "skipped", reason, text, ...more });
    };
    if (!Number.isFinite(alertMs)) return skip("no_time", "the alert carries no time");
    const { price, pop_high: high } = pop;
    if (price === null || !(price > 0)) return skip("no_price", "the alert carries no price");
    if (high === null || !(high > 0)) return skip("no_high", "the alert does not say its POP candle's high");
    const minuteOfDay = nyMinute(endMs - 1);
    if (minuteOfDay < DAY_START_MIN || minuteOfDay >= DAY_END_MIN) return skip("outside_hours", "outside 04:00 to 16:00 New York");
    if (now - endMs > ENTRY_LATE_MS) return skip("late", `heard ${Math.round((now - endMs) / 1000)} s after its candle's end`, { late_ms: now - endMs });
    if (this.auto.minPrice > 0 && price < this.auto.minPrice) return skip("under_min_price", `the price ${formatPrice(price)} is under ${formatPrice(this.auto.minPrice)}`);
    if (this.auto.minRanPct > 0 && (pop.ran_pct === null || pop.ran_pct < this.auto.minRanPct)) {
      return skip("small_pop", `the pop is ${pop.ran_pct ?? "?"}% above its basis (the least is ${this.auto.minRanPct}%)`);
    }
    if (this.auto.minRvol1 > 0 && pop.on_list === true && pop.list_rvol1 !== null && pop.list_rvol1 < this.auto.minRvol1) {
      return skip("low_rvol", `on the list with RVol 1m ${pop.list_rvol1}% (the least is ${this.auto.minRvol1}%)`);
    }
    if (this.done.has(ticker)) return skip("ticker_done", `${ticker} already had its buy at a close today`);

    // The POP candle's own seconds, once TWS has the last of them.
    // Never longer than that wait itself: an alert stamped in the future (a clock that is off) must not hold the queue.
    const early = Math.min(endMs + ENTRY_POP_READ_AFTER_MS - now, ENTRY_POP_READ_AFTER_MS);
    if (early > 0) await this.pause(early);
    if (this.closed) return;
    const read = await this.seconds(ticker, endMs, "pop");
    if ("error" in read) {
      this.journal.write("auto_delta_entry", { ...base, action: "error", reason: read.reason, text: read.error });
      return;
    }
    const hot = pop.rvol1 !== null && pop.rvol1 >= HOT_RVOL;
    const own = sliceDelta(read.bars, endMs / 1000 - minutes * 60, endMs / 1000, hot);
    const kept = { ticker, alert_id: pop.alert_id, alert_at: pop.alert_at, candle_end: new Date(endMs).toISOString(), reads: [this.keptRead("pop", endMs, read.bars)] };
    const file = this.fileOf(ticker, endMs);
    this.save(file, kept);
    const readings = { share: own.share, share_without_big: own.share_without_big, cross: own.cross, no_before: own.no_before, slices: own.slices, volume: own.volume, lag_ms: now - endMs };
    if (own.share === null || own.close === null) return skip("no_seconds", "TWS has no trade in the POP candle's seconds", readings);
    // The alert's time is when the server heard it: one heard a minute late would have the next minute read as its
    // candle. The alert's price is its candle's close, so a candle that closed elsewhere is not the alert's.
    if (Math.abs(own.close / price - 1) * 100 > ENTRY_SAME_CLOSE_PCT) {
      return skip("other_candle", `TWS's candle closed ${formatPrice(own.close)}, the alert's at ${formatPrice(price)}: not the same candle (an alert heard late?)`, { ...readings, close: own.close });
    }

    const cut = this.auto.deltaEntryCutPct;
    const level = Math.max(high, price);
    if (own.share >= cut) {
      // "We try to enter as we do now": the plan's buy over the POP candle's high, by the plan's own rules.
      const trigger = level * (1 + this.auto.entryOverHighPct / 100);
      const gap = (trigger / price - 1) * 100;
      const more = { ...readings, how: "at_once", trigger: Math.round(trigger * 10000) / 10000, trigger_gap_pct: round1(gap) };
      if (this.auto.maxTriggerGapPct > 0 && gap > this.auto.maxTriggerGapPct + 1e-9) {
        return skip("wide_trigger_gap", `net ${signed(own.share)}%; the trigger ${formatPrice(trigger)} is ${round1(gap)}% above the alert's price (the limit is ${this.auto.maxTriggerGapPct}%)`, more);
      }
      let spread: number | null = null;
      if (this.auto.maxSpreadPct > 0) {
        try {
          const quote = await this.bridge.autoQuote(ticker, this.spreadWaitMs);
          spread = spreadOf(quote.bid, quote.ask);
        } catch {
          spread = null; // no quote: the plan lets such a POP through
        }
        if (spread !== null && spread > this.auto.maxSpreadPct + 1e-9) {
          return skip("wide_spread", `net ${signed(own.share)}%; bid and ask are ${spread}% apart (the limit is ${this.auto.maxSpreadPct}%)`, { ...more, spread_pct: spread });
        }
      }
      const text = `net ${signed(own.share)}%: would buy as now, if ≥ ${formatPrice(trigger)} (${this.auto.entryOverHighPct}% over its POP candle's high ${formatPrice(level)})`;
      this.journal.write("auto_delta_entry", { ...base, action: "would_buy", reason: "at_once", text, ...more, spread_pct: spread });
      this.say(`delta entry ${ticker} POP ${formatPrice(price)}: ${text}`);
      return;
    }

    // Under the cut: the stock is followed for the candle that breaks out with buyers.
    if (this.follows.has(ticker)) return skip("ticker_followed", `net ${signed(own.share)}%; ${ticker} is being followed after an earlier POP`, readings);
    if (this.follows.size >= ENTRY_MAX_FOLLOW) {
      return skip("too_many", `net ${signed(own.share)}%; ${ENTRY_MAX_FOLLOW} stocks are followed already`, readings);
    }
    const wait = this.auto.deltaEntryWaitMin;
    const follow: Follow = {
      pop,
      ticker,
      endMs,
      level,
      // …and not past 16:00 New York, where the hours judged end
      untilMs: Math.min(endMs + wait * MINUTE, nyInstant(nyDate(endMs - 1), DAY_END_MIN)),
      nextEnd: endMs + MINUTE,
      norm: pop.rvol1 !== null && pop.rvol1 > 0 && own.volume > 0 ? own.volume / (pop.rvol1 / 100) : null,
      minutes: new Map(),
      last: null,
      session: null,
      unread: 0,
      bid: null,
      ask: null,
      stop: null,
      read: 0,
      file,
      kept,
      ended: false,
    };
    this.follows.set(ticker, follow);
    try {
      const stop = await this.bridge.autoWatchQuotes(ticker, {
        onPrice: (field, value) => this.heard(follow, field, value),
        onError: (code, message) => this.finish(follow, "error", "no_stream", `the quote stream ended: ${message} (code ${code})`),
      });
      // The stream may have failed, or the watch closed, before its id was known.
      if (follow.ended || this.closed) {
        stop();
        this.follows.delete(ticker);
        return;
      }
      follow.stop = stop;
      follow.session = this.bridge.linkSession();
    } catch (err) {
      this.follows.delete(ticker);
      follow.ended = true;
      this.journal.write("auto_delta_entry", { ...base, action: "error", reason: "no_stream", text: `no quote stream for ${ticker}: ${errorMessage(err)}`, ...readings });
      return;
    }
    const minutesFollowed = Math.max(0, Math.round((follow.untilMs - endMs) / MINUTE));
    const text = `net ${signed(own.share)}%, under ${cut}%: followed for ${minutesFollowed} min for a green candle at ${cut}% or more that closes over ${formatPrice(level)}`;
    this.journal.write("auto_delta_entry", { ...base, action: "following", reason: "under_cut", text, ...readings, level, until: new Date(follow.untilMs).toISOString() });
    this.say(`delta entry ${ticker} POP ${formatPrice(price)}: ${text}`);
  }

  // ------------------------------------------------------------ the stocks followed

  private heard(follow: Follow, field: QuoteField, value: number): void {
    if (follow.ended) return;
    if (field === "bid") follow.bid = value;
    else if (field === "ask") follow.ask = value;
    else {
      const start = Math.floor(this.clock() / MINUTE) * MINUTE;
      const minute = follow.minutes.get(start);
      if (minute === undefined) follow.minutes.set(start, { first: value, close: value, ticks: 1, before: follow.last });
      else {
        minute.close = value;
        minute.ticks += 1;
      }
      follow.last = value;
    }
  }

  private async work(): Promise<void> {
    for (const follow of [...this.follows.values()]) {
      // A stream dies with its connection and nobody is told: the following cannot go on blind.
      if (!follow.ended && follow.stop !== null && this.bridge.linkSession() !== follow.session) {
        this.finish(follow, "error", "no_stream", "TWS's connection dropped: the quote stream is gone, and the following with it");
        continue;
      }
      // Each minute that has ended, oldest first; a breakout ends the following inside `look`.
      while (!follow.ended && !this.closed && follow.nextEnd <= follow.untilMs && this.clock() >= follow.nextEnd + ENTRY_LAG_MS) {
        const minuteEnd = follow.nextEnd;
        follow.nextEnd += MINUTE;
        const minute = follow.minutes.get(minuteEnd - MINUTE);
        // Only a minute that traded and whose last trade stands over the level can be the candle…
        if (minute === undefined || !(minute.close > follow.level)) continue;
        // …and not one that is red whichever of the two its open was: the price before it, or the first heard in it.
        if (minute.before !== null && minute.close <= minute.before && minute.close <= minute.first) continue;
        await this.look(follow, minuteEnd);
      }
      if (!follow.ended && !this.closed && follow.nextEnd > follow.untilMs) {
        const waited = Math.max(0, Math.round((follow.untilMs - follow.endMs) / MINUTE));
        const what = `no green candle at ${this.auto.deltaEntryCutPct}% or more closed over ${formatPrice(follow.level)} in ${waited} min`;
        // A candle that could not be read may have been the one: the line must not read as a clean "no".
        if (follow.unread > 0) this.finish(follow, "no_breakout", "unread", `${what} among the ${follow.read} read; ${follow.unread} could not be read`);
        else this.finish(follow, "no_breakout", "no_breakout", `${what} (${follow.read} read)`);
      }
    }
  }

  /** One minute of a followed stock that ended over the level: its seconds, and whether it is the candle. */
  private async look(follow: Follow, minuteEnd: number): Promise<void> {
    const { ticker, pop } = follow;
    const base = { alert_id: pop.alert_id, ticker, alert_at: pop.alert_at, candle_end: new Date(follow.endMs).toISOString(), candle: new Date(minuteEnd - MINUTE).toISOString() };
    const read = await this.seconds(ticker, minuteEnd, "candle");
    if (follow.ended || this.closed) return;
    if ("error" in read) {
      follow.unread += 1;
      this.journal.write("auto_delta_entry", { ...base, action: "candle", reason: read.reason, text: read.error });
      return;
    }
    follow.read += 1;
    follow.kept.reads.push(this.keptRead("candle", minuteEnd, read.bars));
    this.save(follow.file, follow.kept);
    const volume = read.bars.filter((bar) => bar.t >= minuteEnd / 1000 - 60 && bar.t < minuteEnd / 1000).reduce((sum, bar) => sum + bar.v, 0);
    const hot = follow.norm !== null && follow.norm > 0 && (volume / follow.norm) * 100 >= HOT_RVOL;
    const candle = sliceDelta(read.bars, minuteEnd / 1000 - 60, minuteEnd / 1000, hot);
    const cut = this.auto.deltaEntryCutPct;
    const spread = spreadOf(follow.bid, follow.ask);
    const seen = {
      share: candle.share,
      share_without_big: candle.share_without_big,
      cross: candle.cross,
      no_before: candle.no_before,
      slices: candle.slices,
      open: candle.open,
      high: candle.high,
      close: candle.close,
      level: follow.level,
      bid: follow.bid,
      ask: follow.ask,
      spread_pct: spread,
      minutes_after: Math.round((minuteEnd - follow.endMs) / MINUTE),
    };
    const no = (reason: string, text: string): void => {
      this.journal.write("auto_delta_entry", { ...base, action: "candle", reason, text, ...seen });
    };
    const { open, close, share } = candle;
    if (open === null || close === null || share === null) return no("no_seconds", "TWS has no trade in the candle's seconds");
    if (!(close > open)) return no("not_green", `closed ${formatPrice(close)}, not over its open ${formatPrice(open)}`);
    if (!(close > follow.level)) return no("under_level", `closed ${formatPrice(close)}, not over ${formatPrice(follow.level)}`);
    if (share < cut) return no("under_cut", `net ${signed(share)}%, under ${cut}%`);
    if (this.auto.maxSpreadPct > 0 && spread !== null && spread > this.auto.maxSpreadPct + 1e-9) {
      return no("wide_spread", `net ${signed(share)}%, closed ${formatPrice(close)}; bid and ask are ${spread}% apart (the limit is ${this.auto.maxSpreadPct}%)`);
    }
    const limit = close * (1 + ENTRY_CLOSE_LIMIT_PCT / 100);
    const text =
      `the ${nyTime(minuteEnd - MINUTE).slice(0, 5)} candle (New York): net ${signed(share)}%, closed ${formatPrice(close)} over ${formatPrice(follow.level)}: ` +
      `would buy at its close, up to ${formatPrice(limit)}${follow.ask === null ? "" : ` (the ask is ${formatPrice(follow.ask)})`}`;
    this.done.add(ticker);
    this.finish(follow, "would_buy", "at_close", text, { ...seen, how: "at_close", buy_price: close, limit: Math.round(limit * 10000) / 10000, ask_within_limit: follow.ask === null ? null : follow.ask <= limit });
  }

  /** The following of a stock is over: its line, and its stream ended. */
  private finish(follow: Follow, action: string, reason: string, text: string, more: Record<string, unknown> = {}): void {
    if (follow.ended) return;
    follow.ended = true;
    this.endStream(follow);
    this.follows.delete(follow.ticker);
    const { pop } = follow;
    this.journal.write("auto_delta_entry", {
      alert_id: pop.alert_id,
      ticker: follow.ticker,
      alert_at: pop.alert_at,
      candle_end: new Date(follow.endMs).toISOString(),
      price: pop.price,
      pop_high: pop.pop_high,
      action,
      reason,
      text,
      candles_read: follow.read,
      candles_unread: follow.unread,
      ...more,
    });
    this.say(`delta entry ${follow.ticker}: ${text}`);
  }

  private endStream(follow: Follow): void {
    const { stop } = follow;
    follow.stop = null;
    if (stop === null) return;
    try {
      stop();
    } catch (err) {
      console.error("tws-bridge: error ending a quote stream of the delta entry watch:", err);
    }
  }

  // ------------------------------------------------------------ reads and files

  /**
   * A stock's seconds up to `endMs`, within the watch's share of IB's history requests: a POP may
   * use all of it, a followed stock's candle all but what is kept for POPs. The same seconds asked
   * for twice within a quarter of a minute (a new POP of a followed stock, and that minute's own
   * look) are one request.
   */
  private seconds(ticker: string, endMs: number, what: "pop" | "candle"): Promise<{ bars: Candle[] } | { error: string; reason: string }> {
    const now = this.clock();
    for (const [key, recent] of this.recent) if (Math.abs(now - recent.at) >= SAME_READ_MS) this.recent.delete(key);
    const key = `${ticker}|${endMs}`;
    const same = this.recent.get(key);
    if (same !== undefined) return same.read;
    this.asks = this.asks.filter((at) => now - at < TEN_MIN_MS);
    const most = what === "pop" ? ENTRY_READS_PER_10_MIN : ENTRY_READS_PER_10_MIN - ENTRY_POP_RESERVE;
    if (this.asks.length >= most) return Promise.resolve({ reason: "busy", error: `${this.asks.length} reads of seconds in ten minutes already (${most} at most for a ${what === "pop" ? "POP" : "candle"}): not read` });
    this.asks.push(now);
    const read = this.bridge.autoSecondCandles(ticker, endMs, ENTRY_READ_SEC).then(
      (bars) => ({ bars }),
      (err: unknown) => ({ reason: err instanceof BridgeError && err.code === "tws_down" ? "tws_down" : "tws_error", error: errorMessage(err) }),
    );
    this.recent.set(key, { at: now, read });
    return read;
  }

  private keptRead(what: string, endMs: number, bars: readonly Candle[]): Record<string, unknown> {
    return { what, end: new Date(endMs).toISOString(), read_at: new Date(this.clock()).toISOString(), columns: "t o h l c v n", candles: bars.map((bar) => [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v, bar.n]) };
  }

  private fileOf(ticker: string, endMs: number): string {
    return path.join(this.dir, nyDate(endMs), `${ticker.replaceAll(/[^A-Z0-9.]/g, "_")}-${nyTime(endMs).replaceAll(":", "")}.json`);
  }

  /** The seconds read for a POP, kept beside the log. A failure is a line in the log and nothing else. */
  private save(file: string, body: Follow["kept"]): void {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ ...body, source: "TWS, 1 secs, trades, every session" }));
      fs.renameSync(temp, file);
    } catch (err) {
      this.journal.write("auto_delta_entry", { ticker: body.ticker, alert_id: body.alert_id, action: "error", reason: "file", text: `the seconds could not be kept: ${errorMessage(err)}` });
    }
  }

  // ------------------------------------------------------------ the day

  private rollDay(now: number): void {
    const today = nyDate(now);
    if (today === this.day) return;
    this.day = today;
    this.done = new Set();
    this.seen = new Set();
  }

  /** After a restart: today's alerts already judged and stocks already bought at a close, from the log. */
  private restore(): void {
    this.day = nyDate(this.clock());
    let lines: ReturnType<Journal["readDay"]> = [];
    try {
      lines = this.journal.readDay(this.day);
    } catch {
      // a day with no log
    }
    for (const line of lines) {
      if (line["type"] !== "auto_delta_entry") continue;
      const id = line["alert_id"];
      if (typeof id === "string") this.seen.add(id);
      const ticker = line["ticker"];
      if (line["action"] === "would_buy" && line["reason"] === "at_close" && typeof ticker === "string") this.done.add(ticker);
    }
  }
}

function signed(value: number): string {
  return `${value >= 0 ? "+" : ""}${value}`;
}

/** Bid and ask apart, in % of their middle, two decimals; null without both. */
function spreadOf(bid: number | null, ask: number | null): number | null {
  return bid !== null && ask !== null && bid > 0 && ask >= bid ? Math.round(((ask - bid) / ((ask + bid) / 2)) * 10000) / 100 : null;
}

/** The minute of New York's day an instant falls in. */
function nyMinute(ms: number): number {
  const [hour = "0", minute = "0"] = nyTime(ms).split(":");
  return Number(hour) * 60 + Number(minute);
}
