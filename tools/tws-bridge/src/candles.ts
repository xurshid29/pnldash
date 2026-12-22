import fs from "node:fs";
import path from "node:path";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { Candle } from "./link.js";
import { nyDate, nyInstant, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The candle saver (`auto.saveCandles`, 2026-11-30): for the data alone.
//
// The operator, on the first Watch-only day: "we should keep our helper running and collect more
// data, the data which can help us build proper conditions and pick high quality moves". What a
// POP did afterwards had been read off Yahoo's one-minute candles, which in the pre-market carry
// prints TradingView does not show and no volume at all; two of the day's three ranges are
// pre-market. TWS has the true candles, so this keeps them: for every stock that had a yellow POP
// (and a BK decision of the BK channel; since 2026-12-02 a gray POP too, for the 3-minute alert,
// where most POPs are gray), the one-minute candles (trades, every session) of the day and of the trading day before it, up
// to three hours after its last POP, in `logs/candles/<New York date>/<TICKER>.json`. The day
// before is there for the chart's lines: a band of 30 candles or an average of 15 at 04:05 New
// York is made of the evening before (the first files, of 2026-11-30, began at 04:00 and could
// not give one).
//
// It reads and writes files. It sends no order, holds no market-data line, and nothing of the
// automation waits for it or is decided by it; whatever fails in it ends in its own log line.

/** What the saver needs of the bridge: a stock's one-minute candles of the two trading days up to an instant. */
export interface CandleHost {
  autoCandles(ticker: string, endMs: number): Promise<Candle[]>;
}

/** The span a file must say it holds to count as saved: a file of an older build is fetched again. */
const SPAN = "2 trading days";

export interface CandleSaverOptions {
  bridge: CandleHost;
  journal: Journal;
  /** Where the files go: `<dir>/<New York date>/<TICKER>.json`. */
  dir: string;
  clock?: Clock;
  /** How often it looks for work (default a minute); 0 = never by itself (a test calls `sweep`). */
  everyMs?: number;
  /** How long after a stock's last POP its candles are asked for, and how far they reach (default 3 hours). */
  afterMs?: number;
  /** Requests per look (default 2): IB allows 60 history requests in ten minutes. */
  perSweep?: number;
}

/** One stock on one New York day: the candles wanted, and how the asking has gone. */
interface Job {
  day: string;
  ticker: string;
  endMs: number;
  attempts: number;
  notBeforeMs: number;
}

const MINUTE = 60_000;
/** A day's candles end with the after-hours' last minute: 20:00 New York. */
const DAY_END_MIN = 20 * 60;
/** A minute past the window's end before it is asked for, so its last candle is whole. */
const SETTLE_MS = MINUTE;
/** A request that failed is tried again after this, and no more than this many times. */
const RETRY_MS = 5 * MINUTE;
const MAX_ATTEMPTS = 3;

export class CandleSaver {
  private readonly bridge: CandleHost;
  private readonly journal: Journal;
  private readonly dir: string;
  private readonly clock: Clock;
  private readonly everyMs: number;
  private readonly afterMs: number;
  private readonly perSweep: number;
  private readonly jobs = new Map<string, Job>();
  /** Per job, the end of the window its file on disk covers (0 = no file). */
  private readonly saved = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(options: CandleSaverOptions) {
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.dir = options.dir;
    this.clock = options.clock ?? systemClock;
    this.everyMs = options.everyMs ?? MINUTE;
    this.afterMs = options.afterMs ?? 180 * MINUTE;
    this.perSweep = options.perSweep ?? 2;
    this.restore();
  }

  /** Starts looking for work on its timer. The timer never keeps the process alive. */
  start(): void {
    if (this.timer !== null || this.everyMs <= 0) return;
    this.timer = setInterval(() => void this.sweep(), this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** A POP was heard (a yellow one decided, a gray one, or a BK decided): its stock's candles are wanted up to `afterMs` past it. Never throws. */
  note(ticker: string, alertAt: string): void {
    const alertMs = Date.parse(alertAt);
    if (typeof ticker !== "string" || ticker === "" || !Number.isFinite(alertMs)) return;
    const day = nyDate(alertMs);
    const symbol = ticker.toUpperCase();
    const key = `${day}|${symbol}`;
    const endMs = Math.min(alertMs + this.afterMs, nyInstant(day, DAY_END_MIN));
    const job = this.jobs.get(key);
    if (job === undefined) {
      this.jobs.set(key, { day, ticker: symbol, endMs, attempts: 0, notBeforeMs: 0 });
    } else if (endMs > job.endMs) {
      // A later POP of the same stock: the window grows, and the asking starts over for it.
      job.endMs = endMs;
      job.attempts = 0;
      job.notBeforeMs = 0;
    }
  }

  /** The jobs still to do, oldest window first: for tests and the status line. */
  pending(): Array<{ day: string; ticker: string; end: string }> {
    return [...this.jobs.entries()]
      .filter(([key, job]) => this.savedTo(key, job) < job.endMs && job.attempts < MAX_ATTEMPTS)
      .map(([, job]) => job)
      .sort((a, b) => a.endMs - b.endMs)
      .map((job) => ({ day: job.day, ticker: job.ticker, end: new Date(job.endMs).toISOString() }));
  }

  /**
   * One look for work: the windows that have ended and are not on disk yet, a few at a time. A
   * second call while one runs waits for that one and does no more. Never throws.
   */
  sweep(): Promise<void> {
    if (this.running !== null) return this.running;
    this.running = this.work()
      .catch((err: unknown) => {
        console.error("tws-bridge: error in the candle saver:", err);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async work(): Promise<void> {
    const now = this.clock();
    // Yesterday's leftovers are still wanted (a POP late in the day, the helper off overnight); older ones are let go.
    const oldest = nyDate(now - 36 * 60 * MINUTE);
    for (const [key, job] of this.jobs) if (job.day < oldest) this.jobs.delete(key);

    const due = [...this.jobs.entries()]
      .filter(([key, job]) => now >= job.endMs + SETTLE_MS && now >= job.notBeforeMs && job.attempts < MAX_ATTEMPTS && this.savedTo(key, job) < job.endMs)
      .sort((a, b) => a[1].endMs - b[1].endMs)
      .slice(0, this.perSweep);
    for (const [key, job] of due) {
      const span = { day: job.day, ticker: job.ticker, to: new Date(job.endMs).toISOString() };
      try {
        const candles = await this.bridge.autoCandles(job.ticker, job.endMs);
        const first = candles[0];
        const from = first === undefined ? null : new Date(first.t * 1000).toISOString();
        const file = this.fileOf(job);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const body = { ...span, from, span: SPAN, saved_at: new Date(this.clock()).toISOString(), source: "TWS, 1 min, trades, every session", columns: "t o h l c v n", candles: candles.map((bar) => [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v, bar.n]) };
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(body));
        fs.renameSync(temp, file);
        this.saved.set(key, job.endMs);
        this.journal.write("auto_candles", { ...span, from, candles: candles.length, file: path.relative(this.dir, file) });
      } catch (err) {
        // TWS is not there: nothing was asked, so nothing counts against the stock, and the rest can wait too.
        if (err instanceof BridgeError && err.code === "tws_down") return;
        job.attempts += 1;
        job.notBeforeMs = this.clock() + RETRY_MS;
        this.journal.write("auto_candles", { ...span, candles: null, error: errorMessage(err), attempt: job.attempts, gave_up: job.attempts >= MAX_ATTEMPTS });
      }
    }
  }

  private fileOf(job: Job): string {
    // A class share's dot is a dot in the file's name too; nothing else of a ticker is odd.
    return path.join(this.dir, job.day, `${job.ticker.replaceAll(/[^A-Z0-9.]/g, "_")}.json`);
  }

  /** The end of the window the job's file covers, read from the file once and remembered. */
  private savedTo(key: string, job: Job): number {
    const known = this.saved.get(key);
    if (known !== undefined) return known;
    let to = 0;
    try {
      const body = JSON.parse(fs.readFileSync(this.fileOf(job), "utf8")) as { to?: unknown; span?: unknown };
      const parsed = typeof body.to === "string" ? Date.parse(body.to) : Number.NaN;
      if (Number.isFinite(parsed) && body.span === SPAN) to = parsed;
    } catch {
      // no file, or one that does not read: it is written again
    }
    this.saved.set(key, to);
    return to;
  }

  /** The POPs (gray ones too) and BKs the log already holds for today and yesterday: what a restart would otherwise forget. */
  private restore(): void {
    const now = this.clock();
    for (const day of new Set([nyDate(now - 24 * 60 * MINUTE), nyDate(now)])) {
      let lines: ReturnType<Journal["readDay"]> = [];
      try {
        lines = this.journal.readDay(day);
      } catch {
        // a day with no log
      }
      for (const line of lines) {
        // a POP's decision, a BK's (the BK channel), or an on-list gray alert (gray POP, gray 2T, or 2T by hand):
        // skip off-Momentum gray alerts so a restart never floods TWS with the whole TradingView watchlist
        const gray = line["type"] === "auto_alert" && line["weak"] === true && line["off_list"] !== true;
        // …or a yellow POP of another candle than the automation trades (auto.popCandleMinutes, 2026-12-10)
        const recorded = line["type"] === "auto_recorded" && line["weak"] !== true;
        if (line["type"] !== "auto_decision" && line["type"] !== "auto_back" && !gray && !recorded) continue;
        const ticker = line["ticker"];
        const at = line["alert_at"];
        if (typeof ticker === "string" && typeof at === "string") this.note(ticker, at);
      }
    }
  }
}
