import fs from "node:fs";
import path from "node:path";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { Candle } from "./link.js";
import { nyDate, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The fine candle saver (`auto.saveFineCandles`, 2026-12-04): for the data alone.
//
// The operator asked how to cut a POP trade before its stop ("we need to cut the loss as earlier as
// possible"). The one thing that measured ahead was a tighter first stop, and one-minute candles
// could not say whether it holds: a breakout buy fills inside a minute, and whether that minute's
// low came before the buy or after it decides the answer (research/ema-vwap/
// pop_early_exit_study.py, `--pess`). "yes, lets save them": so for every yellow POP the automation
// bought or would have bought, TWS's 5-second candles (trades, every session) of the hour around
// it, from five minutes before its alert to 55 after, in
// `logs/candles-5s/<New York date>/<TICKER>-<the alert's New York time, hhmmss>.json`. One request
// a POP: an hour is the most TWS gives of 5-second candles at once.
//
// Since 2026-12-10 also for every yellow POP of another candle than the automation trades
// (`auto.popCandleMinutes`, the `auto_recorded` lines): the operator's 1-minute POP alert, kept
// running beside the 3-minute one so that an entry by the POP candle's delta can be measured on
// real alerts (research/ema-vwap/pop_delta_entry_study.py).
//
// It reads and writes files. It sends no order, holds no market-data line, and nothing of the
// automation waits for it or is decided by it; whatever fails in it ends in its own log line.

/** What the saver needs of the bridge: a stock's 5-second candles of the hour up to an instant. */
export interface FineCandleHost {
  autoFineCandles(ticker: string, endMs: number): Promise<Candle[]>;
}

export interface FineCandleSaverOptions {
  bridge: FineCandleHost;
  journal: Journal;
  /** Where the files go: `<dir>/<New York date>/<TICKER>-<hhmmss>.json`. */
  dir: string;
  clock?: Clock;
  /** How often it looks for work (default a minute); 0 = never by itself (a test calls `sweep`). */
  everyMs?: number;
  /** Requests per look (default 2): IB allows 60 history requests in ten minutes, and the one-minute saver asks too. */
  perSweep?: number;
}

/** One POP: the hour of candles wanted, and how the asking has gone. */
interface Job {
  day: string;
  ticker: string;
  alertMs: number;
  endMs: number;
  attempts: number;
  notBeforeMs: number;
  done: boolean;
}

const MINUTE = 60_000;
/** The window: from this long before the alert… */
export const FINE_BEFORE_MS = 5 * MINUTE;
/** …to this long after it (the two make the hour one request holds). */
export const FINE_AFTER_MS = 55 * MINUTE;
/** A minute past the window's end before it is asked for, so its last candle is whole. */
const SETTLE_MS = MINUTE;
/** A request that failed is tried again after this, and no more than this many times. */
const RETRY_MS = 5 * MINUTE;
const MAX_ATTEMPTS = 3;

export class FineCandleSaver {
  private readonly bridge: FineCandleHost;
  private readonly journal: Journal;
  private readonly dir: string;
  private readonly clock: Clock;
  private readonly everyMs: number;
  private readonly perSweep: number;
  private readonly jobs = new Map<string, Job>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(options: FineCandleSaverOptions) {
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.dir = options.dir;
    this.clock = options.clock ?? systemClock;
    this.everyMs = options.everyMs ?? MINUTE;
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

  /** A POP the automation bought or would have bought: the hour around its alert is wanted. Never throws. */
  note(ticker: string, alertAt: string): void {
    const alertMs = Date.parse(alertAt);
    if (typeof ticker !== "string" || ticker === "" || !Number.isFinite(alertMs)) return;
    const symbol = ticker.toUpperCase();
    const key = `${symbol}|${alertMs}`;
    if (this.jobs.has(key)) return;
    const job: Job = { day: nyDate(alertMs), ticker: symbol, alertMs, endMs: alertMs + FINE_AFTER_MS, attempts: 0, notBeforeMs: 0, done: false };
    // A file already there (a restart): nothing to ask.
    job.done = fs.existsSync(this.fileOf(job));
    this.jobs.set(key, job);
  }

  /** The jobs still to do, oldest window first: for tests and the status line. */
  pending(): Array<{ day: string; ticker: string; end: string }> {
    return [...this.jobs.values()]
      .filter((job) => !job.done && job.attempts < MAX_ATTEMPTS)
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
        console.error("tws-bridge: error in the fine candle saver:", err);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async work(): Promise<void> {
    const now = this.clock();
    // Yesterday's leftovers are still wanted (the helper off overnight); older ones are let go.
    const oldest = nyDate(now - 36 * 60 * MINUTE);
    for (const [key, job] of this.jobs) if (job.day < oldest) this.jobs.delete(key);

    const due = [...this.jobs.values()]
      .filter((job) => !job.done && now >= job.endMs + SETTLE_MS && now >= job.notBeforeMs && job.attempts < MAX_ATTEMPTS)
      .sort((a, b) => a.endMs - b.endMs)
      .slice(0, this.perSweep);
    for (const job of due) {
      const span = { day: job.day, ticker: job.ticker, alert_at: new Date(job.alertMs).toISOString(), to: new Date(job.endMs).toISOString() };
      try {
        const all = await this.bridge.autoFineCandles(job.ticker, job.endMs);
        // The request reaches an hour back from the window's end; a quiet stock's hour can begin before it.
        const candles = all.filter((bar) => bar.t * 1000 >= job.alertMs - FINE_BEFORE_MS);
        const first = candles[0];
        const from = first === undefined ? null : new Date(first.t * 1000).toISOString();
        const file = this.fileOf(job);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const body = { ...span, from, saved_at: new Date(this.clock()).toISOString(), source: "TWS, 5 secs, trades, every session", columns: "t o h l c v n", candles: candles.map((bar) => [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v, bar.n]) };
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(body));
        fs.renameSync(temp, file);
        job.done = true;
        this.journal.write("auto_fine_candles", { ...span, from, candles: candles.length, file: path.relative(this.dir, file) });
      } catch (err) {
        // TWS is not there: nothing was asked, so nothing counts against the POP, and the rest can wait too.
        if (err instanceof BridgeError && err.code === "tws_down") return;
        job.attempts += 1;
        job.notBeforeMs = this.clock() + RETRY_MS;
        this.journal.write("auto_fine_candles", { ...span, candles: null, error: errorMessage(err), attempt: job.attempts, gave_up: job.attempts >= MAX_ATTEMPTS });
      }
    }
  }

  private fileOf(job: Job): string {
    // "hhmmss" of the alert in New York: a stock can have several POPs in a day.
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .format(new Date(job.alertMs))
      .replaceAll(":", "");
    return path.join(this.dir, job.day, `${job.ticker.replaceAll(/[^A-Z0-9.]/g, "_")}-${time}.json`);
  }

  /** The POPs the log already holds for today and yesterday that were bought or would have been, and the yellow ones of another candle: what a restart would otherwise forget. */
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
        const wanted =
          (line["type"] === "auto_decision" && (line["action"] === "placed" || line["action"] === "would_place")) ||
          (line["type"] === "auto_recorded" && line["weak"] !== true);
        if (!wanted) continue;
        const ticker = line["ticker"];
        const at = line["alert_at"];
        if (typeof ticker === "string" && typeof at === "string") this.note(ticker, at);
      }
    }
  }
}
