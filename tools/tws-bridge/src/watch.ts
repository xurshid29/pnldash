import type { Contract } from "@stoqey/ib";
import { isDone } from "./book.js";
import type { OrderRecord } from "./book.js";
import type { SellData, SellScope } from "./bridge.js";
import type { AutoConfig } from "./config.js";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { QuoteField, QuoteListener } from "./link.js";
import { formatPrice } from "./order.js";
import { isNyEthSession, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The exit watch: rescues bracket exits that IBKR fails to fill in fast or extended-hours markets.
//
//   1. Take-profit rescue (automation orders only): if price trades at or above the working
//      take-profit and it does not fill after `auto.tpGraceMs`, sell at the bid while the bid is
//      above cost (a take-profit never sells at a loss).
//   2. Stop rescue (automation orders, plus clicked orders when `order.watchStop` is enabled):
//      if the stop has sold part, a trade prints at or under the stop, or both bid and ask sit at
//      or under the stop, and after grace (`auto.stopGraceMs` / `clickStopGraceMs`) the bid is
//      still at or under the stop, cancel the stuck stop and sell at the bid every `auto.resellMs`
//      until the order holds nothing.
//
// Clicked orders are left completely alone unless `watchClickStops` (`order.watchStop`) is enabled,
// in which case they are monitored strictly for rule 2 (stop rescue) — never take-profit.

const PRICE_EPS = 1e-9;
/** Default grace period (ms) before rescuing a clicked order's stuck stop (`order.watchStop`). */
const CLICK_STOP_GRACE_MS = 1500;
/** A bid from the stream is used for a sell only while it is this fresh; else the sell reads one from TWS. */
const BID_FRESH_MS = 5000;
/** A quote stream TWS refused is asked for again after this long. */
const STREAM_RETRY_MS = 30_000;
/** No price at all this long after a stream opened: worth a line in the log, once. */
const STREAM_SILENT_MS = 15_000;
/** Refusals of a sell after which trying again cannot help: the watch on that order ends at once. */
const GIVE_UP_CODES = new Set(["not_auto", "unknown_order"]);
/**
 * "Nothing to sell" (the account does not hold the shares the book says the order holds) ends the
 * watch only after it has been the answer this many times, over at least this long.
 */
const NO_SHARES_TRIES = 3;
const NO_SHARES_MS = 20_000;

/** What the watch needs of the bridge. */
export interface WatchHost {
  onOrderChanged: ((record: OrderRecord) => void) | null;
  onLinkUp: (() => void) | null;
  onLinkDown: (() => void) | null;
  allOrders(): OrderRecord[];
  contractFor(record: OrderRecord): Contract;
  /** `scope` "target": take-profit leg's shares; "all": everything the order holds. */
  autoSell(orderId: number, bid: number | null, scope: SellScope): Promise<SellData>;
  /** The bridge took the order's stop out so that a sell could go alone: the sell keeps going. */
  stopOutForASell(record: OrderRecord): boolean;
}

/** The quote streams of the connection to TWS (`TwsLink`). */
export interface QuoteSource {
  isReady(): boolean;
  watchQuotes(contract: Contract, listener: QuoteListener): number;
  unwatchQuotes(requestId: number): void;
}

export interface ExitWatchOptions {
  auto: AutoConfig;
  /**
   * When true (`order.watchStop`), clicked orders holding shares with a working stop are watched
   * strictly for stop rescue — never take-profit. Default false.
   */
  watchClickStops?: boolean;
  /**
   * Grace period (ms) before rescuing a clicked order's stop. Defaults to
   * `Math.max(auto.stopGraceMs, CLICK_STOP_GRACE_MS)` (1500 ms unless `auto.stopGraceMs` is larger).
   */
  clickStopGraceMs?: number;
  bridge: WatchHost;
  link: QuoteSource;
  journal: Journal;
  clock?: Clock;
  say?: (message: string) => void;
  /** How often an order with nothing due is looked at anyway (default 5 s): quote stream upkeep. */
  idleLookMs?: number;
}

interface Watched {
  record: OrderRecord;
  streamId: number | null;
  streamAskedMs: number | null;
  heard: boolean;
  silenceNoted: boolean;
  bid: number | null;
  bidAtMs: number;
  ask: number | null;
  last: number | null;
  due: { state: "tp_crossed" | "stop_due" | "eod_exit"; sinceMs: number } | null;
  timer: NodeJS.Timeout | null;
  selling: boolean;
  lastSellMs: number | null;
  sells: number;
  lastErrorCode: string | null;
  noSharesSinceMs: number | null;
  noSharesCount: number;
  stopLetGo: boolean;
  takeProfitLetGo: boolean;
}

export class ExitWatch {
  private readonly auto: AutoConfig;
  private readonly watchClickStops: boolean;
  private readonly clickStopGraceMs: number;
  private readonly bridge: WatchHost;
  private readonly link: QuoteSource;
  private readonly journal: Journal;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly idleLookMs: number;

  private readonly watched = new Map<number, Watched>();
  private readonly givenUp = new Set<number>();
  private closed = false;

  constructor(options: ExitWatchOptions) {
    this.auto = options.auto;
    this.watchClickStops = options.watchClickStops ?? false;
    this.clickStopGraceMs = options.clickStopGraceMs ?? Math.max(this.auto.stopGraceMs, CLICK_STOP_GRACE_MS);
    this.bridge = options.bridge;
    this.link = options.link;
    this.journal = options.journal;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.idleLookMs = options.idleLookMs ?? 5000;

    this.bridge.onOrderChanged = (record) => this.consider(record);
    this.bridge.onLinkUp = () => this.resume();
    this.bridge.onLinkDown = () => this.pause();
    if (this.link.isReady()) this.resume();
  }

  /** Ends every timer and stream. Orders and positions stay as they are in TWS. */
  close(): void {
    this.closed = true;
    for (const watch of this.watched.values()) this.release(watch);
    this.watched.clear();
  }

  /** The orders being watched now: for tests and diagnostics. */
  watching(): number[] {
    return [...this.watched.keys()];
  }

  // -------------------------------------------------------------- events

  private orderLabel(record: OrderRecord): string {
    return record.source === "auto"
      ? `auto order ${record.order_id} ${record.ticker}`
      : `order ${record.order_id} ${record.ticker} (stop guard)`;
  }

  private hasWorkingStop(record: OrderRecord): boolean {
    const leg = record.legs.stop;
    return record.sent.stop !== null && leg !== null && (!isDone(leg.status) || leg.filled_qty > 0);
  }

  private hasEodExit(record: OrderRecord): boolean {
    return typeof record.eod_exit_at === "string" && Number.isFinite(Date.parse(record.eod_exit_at));
  }

  private eodDueMs(record: OrderRecord): number | null {
    if (typeof record.eod_exit_at !== "string") return null;
    const ms = Date.parse(record.eod_exit_at);
    return Number.isFinite(ms) ? ms : null;
  }

  private wantsClickWatch(record: OrderRecord): boolean {
    return (this.watchClickStops && this.hasWorkingStop(record)) || this.hasEodExit(record);
  }

  private consider(record: OrderRecord): void {
    const isAuto = record.source === "auto";
    if (this.closed || (!isAuto && record.source !== "click")) return;
    const id = record.order_id;
    const known = this.watched.get(id);
    if (record.held_qty <= 0) {
      if (known !== undefined) this.finish(known);
      return;
    }
    if (!isAuto && known === undefined && !this.wantsClickWatch(record)) return;
    if (this.givenUp.has(id)) return;
    this.look(known ?? this.begin(record));
  }

  private resume(): void {
    if (this.closed) return;
    for (const record of this.bridge.allOrders()) this.consider(record);
  }

  private pause(): void {
    for (const watch of this.watched.values()) {
      watch.streamId = null;
      watch.streamAskedMs = null;
      this.forgetQuotes(watch);
      if (watch.timer !== null) clearTimeout(watch.timer);
      watch.timer = null;
    }
  }

  private forgetQuotes(watch: Watched): void {
    watch.bid = null;
    watch.bidAtMs = 0;
    watch.ask = null;
    watch.last = null;
  }

  private begin(record: OrderRecord): Watched {
    const watch: Watched = {
      record,
      streamId: null,
      streamAskedMs: null,
      heard: false,
      silenceNoted: false,
      bid: null,
      bidAtMs: 0,
      ask: null,
      last: null,
      due: null,
      timer: null,
      selling: false,
      lastSellMs: null,
      sells: 0,
      lastErrorCode: null,
      noSharesSinceMs: null,
      noSharesCount: 0,
      stopLetGo: false,
      takeProfitLetGo: false,
    };
    this.watched.set(record.order_id, watch);
    this.journal.write("auto_watch", {
      order_id: record.order_id,
      ticker: record.ticker,
      what: "watching",
      held: record.held_qty,
      take_profit: record.sent.take_profit,
      stop: record.sent.stop,
      ...(record.source === "auto" ? {} : { source: record.source, stop_only: true }),
    });
    return watch;
  }

  private finish(watch: Watched): void {
    const { record } = watch;
    if (watch.due !== null) {
      this.journal.write("auto_watch", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: "flat",
        after: watch.due.state,
        sells: watch.sells,
        ...(record.source === "auto" ? {} : { source: record.source }),
      });
    }
    record.watch = null;
    record.run = null;
    this.release(watch);
    this.watched.delete(record.order_id);
  }

  private release(watch: Watched): void {
    if (watch.timer !== null) clearTimeout(watch.timer);
    watch.timer = null;
    if (watch.streamId !== null) this.link.unwatchQuotes(watch.streamId);
    watch.streamId = null;
  }

  // -------------------------------------------------------------- quotes

  private openStream(watch: Watched, now: number): void {
    if (watch.streamId !== null || !this.link.isReady()) return;
    if (watch.streamAskedMs !== null && now - watch.streamAskedMs < STREAM_RETRY_MS) return;
    watch.streamAskedMs = now;
    watch.heard = false;
    this.forgetQuotes(watch);
    const { record } = watch;
    const listener: QuoteListener = {
      onPrice: (field, price) => this.onPrice(watch, field, price),
      onError: (code, message) => {
        watch.streamId = null;
        this.forgetQuotes(watch);
        this.journal.write("auto_watch", {
          order_id: record.order_id,
          ticker: record.ticker,
          what: "no_quotes",
          code,
          message,
          ...(record.source === "auto" ? {} : { source: record.source }),
        });
        this.say(
          `${this.orderLabel(record)}: no live quotes from TWS (${message}); ` +
            `${record.source === "auto" ? "the take-profit" : "the stop"} cannot be watched`,
        );
      },
    };
    try {
      watch.streamId = this.link.watchQuotes(this.bridge.contractFor(record), listener);
    } catch (err) {
      this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "no_quotes", message: errorMessage(err) });
    }
  }

  private onPrice(watch: Watched, field: QuoteField, price: number): void {
    if (this.closed || this.watched.get(watch.record.order_id) !== watch) return;
    watch.heard = true;
    if (field === "bid") {
      watch.bid = price;
      watch.bidAtMs = this.clock();
    } else if (field === "ask") {
      watch.ask = price;
    } else if (field === "last") {
      watch.last = price;
      watch.stopLetGo = false;
      watch.takeProfitLetGo = false;
    }
    this.look(watch);
  }

  // ------------------------------------------------------------ the rule

  private stopSoldPart(watch: Watched): boolean {
    return (watch.record.legs.stop?.filled_qty ?? 0) > 0;
  }

  private stopDue(watch: Watched): boolean {
    const { record, last, bid, ask } = watch;
    if (record.source !== "auto" && !this.watchClickStops) return false;
    const stop = record.sent.stop;
    const leg = record.legs.stop;
    if (stop === null || leg === null) return false;
    if (leg.filled_qty > 0) return true;
    if (isDone(leg.status)) return false;
    // Both bid and ask at or under the stop catches extended-hours drops when consolidated `last` lags.
    if (bid !== null && ask !== null && bid <= stop + PRICE_EPS && ask <= stop + PRICE_EPS) return true;
    if (last === null || last > stop + PRICE_EPS) return false;
    return !watch.stopLetGo || (bid !== null && bid <= stop + PRICE_EPS);
  }

  private eodDue(watch: Watched, now: number): boolean {
    const dueMs = this.eodDueMs(watch.record);
    return dueMs !== null && now >= dueMs && isNyEthSession(now);
  }

  private takeProfitPassed(watch: Watched): boolean {
    const { record, last } = watch;
    if (record.source !== "auto") return false;
    const takeProfit = record.sent.take_profit;
    const leg = record.legs.take_profit;
    return (
      !watch.takeProfitLetGo &&
      record.exit === null &&
      takeProfit !== null &&
      leg !== null &&
      !isDone(leg.status) &&
      last !== null &&
      last >= takeProfit - PRICE_EPS
    );
  }

  private verdict(watch: Watched): "sell" | "wait" | "clear" {
    const { record } = watch;
    const due = watch.due;
    if (due === null) return "wait";
    const bid = watch.bid;
    if (due.state === "stop_due") {
      if (watch.sells > 0 || this.stopSoldPart(watch) || this.bridge.stopOutForASell(record)) return "sell";
      const leg = record.legs.stop;
      const working = record.sent.stop !== null && leg !== null && !isDone(leg.status);
      if (!working) return "clear";
      const stop = record.sent.stop ?? 0;
      if (bid !== null) return bid <= stop + PRICE_EPS ? "sell" : "clear";
      if (watch.last !== null) return watch.last <= stop + PRICE_EPS ? "sell" : "clear";
      return "wait";
    }
    if (due.state === "eod_exit") {
      if (watch.sells > 0) return isNyEthSession(this.clock()) ? "sell" : "wait";
      if (!this.hasEodExit(record)) return "clear";
      return isNyEthSession(this.clock()) ? "sell" : "wait";
    }
    const cost = record.avg_fill_price;
    if (watch.sells === 0) {
      const leg = record.legs.take_profit;
      if (leg === null || isDone(leg.status) || record.exit !== null) return "clear";
    }
    if (bid === null || cost === null) return "wait";
    if (bid > cost + PRICE_EPS) return "sell";
    return watch.sells === 0 ? "clear" : "wait";
  }

  private look(watch: Watched): void {
    if (this.closed) return;
    const { record } = watch;
    if (this.watched.get(record.order_id) !== watch) return;
    if (record.held_qty <= 0) {
      this.finish(watch);
      return;
    }
    if (
      record.source !== "auto" &&
      watch.due === null &&
      !watch.selling &&
      !this.wantsClickWatch(record) &&
      !this.bridge.stopOutForASell(record)
    ) {
      this.finish(watch);
      return;
    }
    const now = this.clock();
    const needsLiveQuotes =
      record.source === "auto" ||
      (this.watchClickStops && this.hasWorkingStop(record)) ||
      watch.due !== null ||
      (this.eodDueMs(record) !== null && this.eodDueMs(record)! - now <= 60_000);
    if (needsLiveQuotes) this.openStream(watch, now);
    if (
      needsLiveQuotes &&
      !watch.silenceNoted &&
      !watch.heard &&
      watch.streamId !== null &&
      watch.streamAskedMs !== null &&
      now - watch.streamAskedMs >= STREAM_SILENT_MS
    ) {
      watch.silenceNoted = true;
      this.journal.write("auto_watch", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: "quotes_silent",
        ms: now - watch.streamAskedMs,
        ...(record.source === "auto" ? {} : { source: record.source }),
      });
      this.say(
        `${this.orderLabel(record)}: no live price from TWS yet; ` +
          `${record.source === "auto" ? "the take-profit" : "the stop"} cannot be watched without one`,
      );
    }

    if (watch.due?.state === "eod_exit" && !this.hasEodExit(record) && watch.sells === 0) {
      watch.due = null;
      record.watch = null;
      if (record.source !== "auto" && !this.wantsClickWatch(record) && !this.bridge.stopOutForASell(record)) {
        this.finish(watch);
        return;
      }
    }

    if (watch.due?.state === "tp_crossed") {
      const leg = record.legs.take_profit;
      if (leg === null || isDone(leg.status)) {
        const what = (leg?.filled_qty ?? 0) > 0 ? "target_sold" : "target_gone";
        this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what, sells: watch.sells, held: record.held_qty });
        watch.due = null;
        watch.sells = 0;
        watch.lastSellMs = null;
        record.watch = null;
      }
    }

    // Priority: stop due > EOD auto-flatten > take-profit chase (stop & EOD sell 100% at any price until flat).
    const state: "tp_crossed" | "stop_due" | "eod_exit" | null =
      watch.due?.state !== "stop_due" && this.stopDue(watch)
        ? "stop_due"
        : watch.due?.state !== "stop_due" && watch.due?.state !== "eod_exit" && this.eodDue(watch, now)
          ? "eod_exit"
          : watch.due === null && this.takeProfitPassed(watch)
            ? "tp_crossed"
            : null;
    if (state !== null) {
      if (watch.due !== null) {
        watch.sells = 0;
        watch.lastSellMs = null;
      }
      watch.due = { state, sinceMs: now };
      record.watch = { state, since: new Date(now).toISOString(), sells: watch.sells, last_error: null };
      const level = state === "tp_crossed" ? record.sent.take_profit : state === "stop_due" ? record.sent.stop : null;
      this.journal.write("auto_watch", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: state,
        level,
        ...(state === "eod_exit" ? { eod_exit: record.eod_exit } : {}),
        last: watch.last,
        bid: watch.bid,
        held: record.held_qty,
        ...(record.source === "auto" ? {} : { source: record.source }),
      });
      const seen =
        watch.last !== null && (state === "tp_crossed" || level === null || watch.last <= level + PRICE_EPS)
          ? ` (last ${formatPrice(watch.last)})`
          : watch.bid !== null && watch.ask !== null
            ? ` (bid ${formatPrice(watch.bid)} / ask ${formatPrice(watch.ask)})`
            : watch.last === null
              ? ""
              : ` (last ${formatPrice(watch.last)})`;
      this.say(
        state === "tp_crossed"
          ? `${this.orderLabel(record)}: the take-profit ${level === null ? "" : formatPrice(level)} traded${seen} and has not filled`
          : state === "eod_exit"
            ? `${this.orderLabel(record)}: EOD exit ${record.eod_exit ?? ""} ET reached — flattening ${record.held_qty} sh${seen}`
            : `${this.orderLabel(record)}: the stop ${level === null ? "" : formatPrice(level)} is due${seen} and has not sold everything`,
      );
    }

    if (watch.due === null) {
      const eodMs = this.eodDueMs(record);
      const waitMs = eodMs !== null && eodMs > now ? Math.min(this.idleLookMs, eodMs - now) : this.idleLookMs;
      this.lookAgainIn(watch, waitMs);
      return;
    }
    const grace =
      watch.due.state === "eod_exit"
        ? 0
        : watch.due.state === "tp_crossed"
          ? this.auto.tpGraceMs
          : record.source === "auto"
            ? this.auto.stopGraceMs
            : this.clickStopGraceMs;
    const sellAt = Math.max(watch.due.sinceMs + grace, watch.lastSellMs === null ? 0 : watch.lastSellMs + this.auto.resellMs);
    if (now < sellAt) {
      this.lookAgainIn(watch, sellAt - now);
      return;
    }
    if (watch.selling) {
      this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
      return;
    }
    const verdict = this.verdict(watch);
    if (verdict === "clear") {
      this.journal.write("auto_watch", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: "cleared",
        was: watch.due.state,
        last: watch.last,
        bid: watch.bid,
        ...(record.source === "auto" ? {} : { source: record.source }),
      });
      this.say(
        watch.due.state === "tp_crossed"
          ? `${this.orderLabel(record)}: nothing sold: the take-profit is no longer there to chase, or the bid is back under what the shares cost`
          : watch.due.state === "eod_exit"
            ? `${this.orderLabel(record)}: EOD exit cancelled before selling`
            : !this.hasWorkingStop(record)
              ? `${this.orderLabel(record)}: nothing sold: the stop is no longer working`
              : `${this.orderLabel(record)}: nothing sold: the bid is back above the stop`,
      );
      if (watch.due.state === "stop_due") watch.stopLetGo = true;
      else if (watch.due.state === "tp_crossed") watch.takeProfitLetGo = true;
      watch.due = null;
      record.watch = null;
      if (record.source !== "auto" && !this.wantsClickWatch(record) && !this.bridge.stopOutForASell(record)) {
        this.finish(watch);
        return;
      }
      this.lookAgainIn(watch, this.idleLookMs);
      return;
    }
    if (verdict === "wait") {
      this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
      return;
    }
    if (this.link.isReady()) {
      this.sell(watch).catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the exit watch", message: errorMessage(err) });
        console.error("tws-bridge: error in the exit watch:", err);
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, this.auto.resellMs);
      });
      return;
    }
    this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
  }

  private lookAgainIn(watch: Watched, ms: number): void {
    if (watch.timer !== null) clearTimeout(watch.timer);
    watch.timer = setTimeout(
      () => {
        watch.timer = null;
        try {
          this.look(watch);
        } catch (err) {
          this.journal.write("internal_error", { where: "the exit watch", message: errorMessage(err) });
          console.error("tws-bridge: error in the exit watch:", err);
        }
      },
      Math.max(1, Math.ceil(ms)),
    );
  }

  private async sell(watch: Watched): Promise<void> {
    const { record } = watch;
    const due = watch.due;
    if (due === null) return;
    watch.selling = true;
    const now = this.clock();
    const bid = watch.bid !== null && now - watch.bidAtMs <= BID_FRESH_MS ? watch.bid : null;
    try {
      const scope: SellScope = due.state === "tp_crossed" ? "target" : "all";
      const sold = await this.bridge.autoSell(record.order_id, bid, scope);
      watch.sells += 1;
      watch.lastErrorCode = null;
      watch.noSharesSinceMs = null;
      watch.noSharesCount = 0;
      if (record.watch !== null) {
        record.watch.sells = watch.sells;
        record.watch.last_error = null;
      }
      this.journal.write("auto_sell", {
        order_id: record.order_id,
        ticker: record.ticker,
        why: due.state,
        qty: sold.qty,
        limit: sold.limit,
        via: sold.via,
        status: sold.status,
        bid,
        bid_from: bid === null ? "tws" : "stream",
        sells: watch.sells,
        ...(record.source === "auto" ? {} : { source: record.source }),
      });
    } catch (err) {
      const code = err instanceof BridgeError ? err.code : "internal";
      if (code !== "no_change") {
        const message = errorMessage(err);
        if (record.watch !== null) record.watch.last_error = message;
        if (code !== watch.lastErrorCode) {
          this.journal.write("auto_sell_failed", {
            order_id: record.order_id,
            ticker: record.ticker,
            why: due.state,
            code,
            message,
            ...(record.source === "auto" ? {} : { source: record.source }),
          });
          this.say(`${this.orderLabel(record)}: the sell did not go out: ${message}`);
        }
        watch.lastErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
        if (GIVE_UP_CODES.has(code)) {
          this.giveUp(watch, code, message);
          return;
        }
        if (code === "nothing_to_sell") {
          const at = this.clock();
          watch.noSharesSinceMs ??= at;
          watch.noSharesCount += 1;
          if (watch.noSharesCount >= NO_SHARES_TRIES && at - watch.noSharesSinceMs >= NO_SHARES_MS) {
            this.giveUp(watch, code, message);
            return;
          }
        } else {
          watch.noSharesSinceMs = null;
          watch.noSharesCount = 0;
        }
      }
    } finally {
      watch.selling = false;
      watch.lastSellMs = this.clock();
    }
    if (!this.closed && this.watched.get(record.order_id) === watch) this.look(watch);
  }

  private giveUp(watch: Watched, code: string, message: string): void {
    const { record } = watch;
    this.givenUp.add(record.order_id);
    this.journal.write("auto_watch", {
      order_id: record.order_id,
      ticker: record.ticker,
      what: "gave_up",
      code,
      message,
      ...(record.source === "auto" ? {} : { source: record.source }),
    });
    this.say(`${this.orderLabel(record)}: the exit watch has stopped (${message})`);
    record.run = null;
    this.release(watch);
    this.watched.delete(record.order_id);
  }
}
