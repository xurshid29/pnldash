import { isDone } from "./book.js";
import type { OrderRecord } from "./book.js";
import { errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import { formatPrice } from "./order.js";
import { systemClock } from "./time.js";
import type { Clock } from "./time.js";

// A buy that has triggered and does not fill (`auto.entryUnfilledSec`, 2026-12-08).
//
// The automation's buy is a stop-limit over the market: it triggers when its price trades and
// then stands in TWS as a limit order 1% over that. Most fill in the same second. One that does
// not has been jumped over (or IB has capped its price, notice 2161), and from then on it can fill
// only as the price comes back down to it: the breakout it was meant to buy is failing by then.
// The operator, after a paper day of five such breakouts: "working with first POP seems very
// dangerous. We need to find better way avoiding such fake breakouts", then, of this rule, "let's
// build" it. On the paper account's first twenty buys (2026-12-03 → 12-08), twelve filled within
// two seconds of triggering, two near ten seconds (one of them the best trade of its day), and six
// later than fifteen: five of those lost, one made +18%; without the six the four days come out
// about $99 better (research/ema-vwap/README.md, "A breakout that must prove itself first").
//
// So: an automation buy with a trigger that TWS reports "Submitted" (a waiting stop is
// "PreSubmitted": held by IB until its price trades; "Submitted" is that order triggered and
// working as a limit) with nothing filled, and still so `auto.entryUnfilledSec` later, is
// cancelled. That is all it does: it cancels a buy of the automation that holds nothing, through
// the bridge's own cancel of waiting buys. A buy that has filled anything is a position and is left
// to its bracket; a clicked order is never touched. The stock is free for its next POP, as after
// any buy that ended unfilled.

/** What the guard needs of the bridge. */
export interface EntryGuardHost {
  allOrders(): OrderRecord[];
  addOrderListener(listener: (record: OrderRecord) => void): () => void;
  cancelAutoWaiting(why: string, only?: (record: OrderRecord) => boolean): number[];
}

export interface EntryGuardOptions {
  /** `auto.entryUnfilledSec`: 0 = the rule is off. */
  unfilledSec: number;
  bridge: EntryGuardHost;
  journal: Journal;
  clock?: Clock;
  /** One line for the console. */
  say?: (message: string) => void;
  /** How often the triggered buys are looked at (default 250 ms). */
  everyMs?: number;
}

/** A buy of the automation that is triggered, working, and has bought nothing. */
function triggeredUnfilled(record: OrderRecord): boolean {
  return record.source === "auto" && record.entry === "stop" && record.status === "Submitted" && record.filled_qty === 0;
}

export class EntryGuard {
  private readonly limitMs: number;
  private readonly bridge: EntryGuardHost;
  private readonly journal: Journal;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly everyMs: number;
  /** The buys seen triggered with nothing filled: when each was first seen so. */
  private readonly since = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  private unlisten: (() => void) | null = null;
  private closed = false;

  constructor(options: EntryGuardOptions) {
    this.limitMs = options.unfilledSec * 1000;
    this.bridge = options.bridge;
    this.journal = options.journal;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.everyMs = options.everyMs ?? 250;
    if (!(this.limitMs > 0)) return;
    this.unlisten = this.bridge.addOrderListener((record) => this.note(record));
    // A buy that was triggered before the bridge started counts from now.
    for (const record of this.bridge.allOrders()) this.note(record);
  }

  /** Ends its timer and its listening. Orders stay as they are in TWS. */
  close(): void {
    this.closed = true;
    this.unlisten?.();
    this.unlisten = null;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.since.clear();
  }

  /** The buys being timed now: for tests. */
  timing(): number[] {
    return [...this.since.keys()];
  }

  /** An order changed: one that is triggered with nothing filled is timed from its first such sighting; any other is let go. */
  private note(record: OrderRecord): void {
    if (this.closed) return;
    const id = record.order_id;
    if (!triggeredUnfilled(record)) {
      this.since.delete(id);
      return;
    }
    if (!this.since.has(id)) this.since.set(id, this.clock());
    if (this.timer === null) {
      this.timer = setInterval(() => this.look(), this.everyMs);
      this.timer.unref();
    }
  }

  /** Every buy that has stood triggered and unfilled for the limit is cancelled. Never throws. */
  private look(): void {
    if (this.closed) return;
    try {
      const now = this.clock();
      const live = new Map(this.bridge.allOrders().map((record) => [record.order_id, record]));
      for (const [id, sinceMs] of [...this.since]) {
        const record = live.get(id);
        if (record === undefined || !triggeredUnfilled(record) || isDone(record.status)) {
          this.since.delete(id);
          continue;
        }
        if (now - sinceMs < this.limitMs) continue;
        const secs = Math.round((now - sinceMs) / 1000);
        const why = `triggered and nothing filled in ${secs} s`;
        // (None while TWS is not connected: it is asked again at the next look.)
        const cancelled = this.bridge.cancelAutoWaiting(why, (other) => other.order_id === id && triggeredUnfilled(other));
        if (cancelled.length === 0) continue;
        this.since.delete(id);
        this.journal.write("auto_unfilled", {
          order_id: id,
          ticker: record.ticker,
          trigger: record.sent.trigger,
          limit: record.sent.limit,
          secs,
        });
        this.say(
          `auto order ${id} ${record.ticker}: its buy triggered at ${record.sent.trigger === null ? "its price" : formatPrice(record.sent.trigger)} ` +
            `and filled nothing in ${secs} s: cancelled (it could only fill now as the price comes back down)`,
        );
      }
      if (this.since.size === 0 && this.timer !== null) {
        clearInterval(this.timer);
        this.timer = null;
      }
    } catch (err) {
      this.journal.write("internal_error", { where: "the entry guard", message: errorMessage(err) });
      console.error("tws-bridge: error in the entry guard:", err);
    }
  }
}
