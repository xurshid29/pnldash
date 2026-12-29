import type { Contract } from "@stoqey/ib";
import type { OrderRecord } from "./book.js";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { QuoteField, QuoteListener } from "./link.js";
import { formatPrice, roundDown, roundNearest, roundUp } from "./order.js";
import type { EmaTimeframe } from "./order.js";
import { nyDate, nyTime, systemClock } from "./time.js";
import type { Clock } from "./time.js";
import type { QuoteSource } from "./watch.js";

// Armed bounce-confirmed entry ("Touch -> Reclaim"):
// Holds the entry locally inside tws-bridge (nothing resting in TWS while price is falling):
//   1. Wait for live price (last or ask) to touch <= target level.
//   2. Abort automatically if price flushes below `floor = target * (1 - maxDipPct / 100)` (e.g. -5% knife).
//   3. Once touched, track `dip_low`; fire a marketable buy bracket ONLY when price rebounds
//      `>= dip_low * (1 + bouncePct / 100)` (default +1.5%) while staying <= `max_chase` (+6% over target).
//   4. Disarms cleanly on operator `/disarm`, order halt, or expiry (`good_until`).

const PRICE_EPS = 1e-9;
/** Freshness window for using the stream's ask when pricing the bounce trigger limit. */
const ASK_FRESH_MS = 5000;
/** Retry delay (ms) after TWS refuses an armed quote stream (e.g. code 10197 competing session). */
const STREAM_RETRY_MS = 15_000;
/** Warn in UI if an armed quote stream receives zero ticks for this long after subscribing. */
const STREAM_SILENT_MS = 15_000;
/** Default interval (ms) for stepping an armed bounce's EMA target upward while still waiting for touch. */
const FOLLOW_INTERVAL_MS = 30_000;

export interface ArmedBounceFollow {
  ema_len: number;
  ema_tf: EmaTimeframe;
  offset_pct: number;
  project_ema: boolean;
  ema: number;
  moves: number;
  last_checked_at: string | null;
}
/** Default rebound (%) above the post-touch dip low required to confirm buyers stepped in. */
export const BOUNCE_DEFAULT_PCT = 2.0;
/** Default maximum drop (%) below the target level before aborting the armed entry as a falling knife. */
export const BOUNCE_DEFAULT_MAX_DIP_PCT = 5.0;
/** Default: require price to reclaim back >= target level (prevents weak dead-cat bounces below a broken EMA). */
export const BOUNCE_DEFAULT_RECLAIM = true;
/** Hard ceiling (%) above the target level: never chase a runaway bounce beyond this. */
export const BOUNCE_MAX_CHASE_PCT = 6.0;
/** Small marketable buffer (%) above trigger/ask on confirmed bounce so the buy limit fills cleanly. */
export const BOUNCE_BUY_SLIP_PCT = 0.5;

export type ArmedBounceState =
  | "waiting"
  | "touched"
  | "triggering"
  | "triggered"
  | "aborted"
  | "disarmed"
  | "expired"
  | "failed";

/** Public snapshot of one armed bounce watch (returned by POST /arm, POST /disarm, and GET /status). */
export interface ArmedBounceRecord {
  arm_id: string;
  ticker: string;
  conid: number;
  armed_at: string;
  good_until: string;
  stage: string | null;
  alert_id: string | null;
  alert_price: number;
  alert_at: string | null;
  quick: boolean;
  /** Target touch level (limit price after EMA/level offset). */
  target: number;
  /** Abort floor: target * (1 - max_dip_pct / 100), rounded down to tick. */
  floor: number;
  /** Chase ceiling: target * (1 + 6%), rounded to nearest tick. */
  max_chase: number;
  bounce_pct: number;
  max_dip_pct: number;
  /** When true, bounce trigger is at least `target` (must reclaim back above EMA / level, not bounce below it). */
  reclaim_target: boolean;
  take_profit_pct: number;
  stop_pct: number;
  qty: number | null;
  amount_usd: number | null;
  state: ArmedBounceState;
  /** Lowest price observed once touched; null while still waiting for touch. */
  dip_low: number | null;
  /** Live bounce trigger price (`dip_low * (1 + bounce_pct / 100)`), null until touched. */
  trigger_price: number | null;
  last: number | null;
  bid: number | null;
  ask: number | null;
  /** ISO timestamp of the latest live tick received from TWS; null until the stream delivers one. */
  last_tick_at: string | null;
  /** Non-null when TWS refused or dropped the quote stream (e.g. code 10197) or no ticks arrived yet. */
  quote_error: string | null;
  /** Optional EMA source metadata when armed from a live TWS EMA (present even with Follow OFF). */
  ema_len: number | null;
  ema_tf: EmaTimeframe | null;
  project_ema: boolean | null;
  /** Upward EMA follow state while still waiting for touch (`follow_ema: true`); null when static. */
  follow: ArmedBounceFollow | null;
  note: string | null;
  reason: string | null;
  order_id: number | null;
  ended_at: string | null;
}

export interface ArmBounceSpec {
  ticker: string;
  conid: number;
  contract: Contract;
  stage: string | null;
  alertId: string | null;
  alertPrice: number;
  alertAt: string | null;
  quick: boolean;
  target: number;
  goodUntilMs: number;
  bouncePct: number;
  maxDipPct: number;
  reclaimTarget?: boolean;
  takeProfitPct: number;
  stopPct: number;
  qty: number | null;
  amountUsd: number | null;
  initialAsk: number | null;
  note: string | null;
  emaLen?: number | null;
  emaTf?: EmaTimeframe | null;
  projectEma?: boolean | null;
  follow?: {
    emaLen: number;
    emaTf: EmaTimeframe;
    offsetPct: number;
    projectEma: boolean;
    ema: number;
  } | null;
}

export interface BounceHost {
  fireBounce(record: ArmedBounceRecord, contract: Contract, buyLimit: number): Promise<OrderRecord>;
  /** Re-computes live EMA target for an armed bounce with `follow` enabled while still waiting for touch. */
  readFollowTarget?(record: ArmedBounceRecord): Promise<{ ema: number; target: number } | null>;
}

export interface BounceWatchOptions {
  host: BounceHost;
  link: QuoteSource;
  journal: Journal;
  clock?: Clock;
  say?: (message: string) => void;
  /** Retry delay (ms) after a quote stream error such as IBKR code 10197 (default 15 s). */
  streamRetryMs?: number;
  /** Warn after this many ms with zero ticks on a newly opened stream (default 15 s; 0 = off). */
  streamSilentMs?: number;
  /** How often an armed bounce with `follow_ema: true` checks live EMA while waiting (default 30 s; 0 = off). */
  followIntervalMs?: number;
}

interface Entry {
  record: ArmedBounceRecord;
  contract: Contract;
  date: string;
  goodUntilMs: number;
  streamId: number | null;
  askAtMs: number;
  heard: boolean;
  expiryTimer: NodeJS.Timeout | null;
  retryTimer: NodeJS.Timeout | null;
  silentTimer: NodeJS.Timeout | null;
  followTimer: NodeJS.Timeout | null;
  followInFlight: boolean;
}

export function isArmedActive(state: ArmedBounceState): boolean {
  return state === "waiting" || state === "touched" || state === "triggering";
}

function oneTick(price: number): number {
  return price >= 1 - PRICE_EPS ? 0.01 : 0.0001;
}

export function computeBounceTrigger(dipLow: number, bouncePct: number, reclaimFloor: number | null = null): number {
  const raw = roundUp(dipLow * (1 + bouncePct / 100));
  const stepped = raw > dipLow + PRICE_EPS ? raw : roundUp(dipLow + oneTick(dipLow));
  return reclaimFloor !== null && reclaimFloor > stepped + PRICE_EPS ? reclaimFloor : stepped;
}

function cloneRecord(r: ArmedBounceRecord): ArmedBounceRecord {
  return { ...r, follow: r.follow === null ? null : { ...r.follow } };
}

export class BounceWatch {
  private readonly host: BounceHost;
  private readonly link: QuoteSource;
  private readonly journal: Journal;
  private readonly clock: Clock;
  private readonly say: (message: string) => void;
  private readonly streamRetryMs: number;
  private readonly streamSilentMs: number;
  private readonly followIntervalMs: number;
  private readonly entries = new Map<string, Entry>();
  private seq = 0;
  private closed = false;

  constructor(options: BounceWatchOptions) {
    this.host = options.host;
    this.link = options.link;
    this.journal = options.journal;
    this.clock = options.clock ?? systemClock;
    this.say = options.say ?? (() => undefined);
    this.streamRetryMs = options.streamRetryMs ?? STREAM_RETRY_MS;
    this.streamSilentMs = options.streamSilentMs ?? STREAM_SILENT_MS;
    this.followIntervalMs = options.followIntervalMs ?? FOLLOW_INTERVAL_MS;
  }

  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) {
      this.release(entry);
    }
  }

  activeForTicker(ticker: string): ArmedBounceRecord | undefined {
    const upper = ticker.toUpperCase();
    for (const entry of this.entries.values()) {
      if (entry.record.ticker === upper && isArmedActive(entry.record.state)) {
        return cloneRecord(entry.record);
      }
    }
    return undefined;
  }

  activeForAlert(alertId: string): ArmedBounceRecord | undefined {
    for (const entry of this.entries.values()) {
      if (entry.record.alert_id === alertId && isArmedActive(entry.record.state)) {
        return cloneRecord(entry.record);
      }
    }
    return undefined;
  }

  listToday(): ArmedBounceRecord[] {
    const today = nyDate(this.clock());
    const out: ArmedBounceRecord[] = [];
    for (const entry of this.entries.values()) {
      if (entry.date === today || isArmedActive(entry.record.state)) out.push(cloneRecord(entry.record));
    }
    return out.reverse();
  }

  arm(spec: ArmBounceSpec): ArmedBounceRecord {
    if (this.closed) throw new BridgeError(503, "closed", "bridge is shutting down");
    const ticker = spec.ticker.toUpperCase();
    const existingTicker = this.activeForTicker(ticker);
    if (existingTicker !== undefined) {
      throw new BridgeError(
        409,
        "already_armed",
        `${ticker} already has an armed bounce (${existingTicker.arm_id} @ ${formatPrice(existingTicker.target)}): disarm it first`,
      );
    }
    if (spec.alertId !== null) {
      const existingAlert = this.activeForAlert(spec.alertId);
      if (existingAlert !== undefined) {
        throw new BridgeError(
          409,
          "duplicate_alert",
          `this alert already has an armed bounce (${existingAlert.arm_id}, ${existingAlert.ticker})`,
        );
      }
    }

    const now = this.clock();
    const floor = roundDown(spec.target * (1 - spec.maxDipPct / 100));
    const maxChase = roundNearest(spec.target * (1 + BOUNCE_MAX_CHASE_PCT / 100));
    if (spec.initialAsk !== null && spec.initialAsk < floor - PRICE_EPS) {
      const dropPct = Math.abs(((spec.initialAsk - spec.target) / spec.target) * 100).toFixed(1);
      throw new BridgeError(
        422,
        "already_flushed",
        `live ask ${formatPrice(spec.initialAsk)} is already ${dropPct}% below target ${formatPrice(spec.target)} (abort floor ${formatPrice(floor)})`,
      );
    }

    const reclaimTarget = spec.reclaimTarget ?? BOUNCE_DEFAULT_RECLAIM;
    const alreadyTouched = spec.initialAsk !== null && spec.initialAsk <= spec.target + PRICE_EPS;
    const dipLow = alreadyTouched && spec.initialAsk !== null ? spec.initialAsk : null;
    const triggerPrice = dipLow !== null ? computeBounceTrigger(dipLow, spec.bouncePct, reclaimTarget ? spec.target : null) : null;
    this.seq += 1;
    const armId = `arm-${this.seq}`;
    const record: ArmedBounceRecord = {
      arm_id: armId,
      ticker,
      conid: spec.conid,
      armed_at: new Date(now).toISOString(),
      good_until: new Date(spec.goodUntilMs).toISOString(),
      stage: spec.stage,
      alert_id: spec.alertId,
      alert_price: spec.alertPrice,
      alert_at: spec.alertAt,
      quick: spec.quick,
      target: spec.target,
      floor,
      max_chase: maxChase,
      bounce_pct: spec.bouncePct,
      max_dip_pct: spec.maxDipPct,
      reclaim_target: reclaimTarget,
      take_profit_pct: spec.takeProfitPct,
      stop_pct: spec.stopPct,
      qty: spec.qty,
      amount_usd: spec.amountUsd,
      state: alreadyTouched ? "touched" : "waiting",
      dip_low: dipLow,
      trigger_price: triggerPrice,
      last: null,
      bid: null,
      ask: spec.initialAsk,
      last_tick_at: null,
      quote_error: null,
      ema_len: spec.emaLen ?? spec.follow?.emaLen ?? null,
      ema_tf: spec.emaTf ?? spec.follow?.emaTf ?? null,
      project_ema: spec.projectEma ?? spec.follow?.projectEma ?? null,
      follow: spec.follow
        ? {
            ema_len: spec.follow.emaLen,
            ema_tf: spec.follow.emaTf,
            offset_pct: spec.follow.offsetPct,
            project_ema: spec.follow.projectEma,
            ema: spec.follow.ema,
            moves: 0,
            last_checked_at: new Date(now).toISOString(),
          }
        : null,
      note: spec.note,
      reason: null,
      order_id: null,
      ended_at: null,
    };

    const entry: Entry = {
      record,
      contract: spec.contract,
      date: nyDate(now),
      goodUntilMs: spec.goodUntilMs,
      streamId: null,
      askAtMs: spec.initialAsk !== null ? now : 0,
      heard: false,
      expiryTimer: null,
      retryTimer: null,
      silentTimer: null,
      followTimer: null,
      followInFlight: false,
    };
    this.entries.set(armId, entry);

    const waitMs = Math.max(0, spec.goodUntilMs - now);
    const timer = setTimeout(() => this.onExpire(armId), waitMs);
    timer.unref();
    entry.expiryTimer = timer;

    this.journal.write("bounce_armed", { ...record });
    this.say(
      `armed bounce ${armId} ${ticker}: touch <= ${formatPrice(record.target)} -> +${record.bounce_pct}% bounce ` +
        `(abort < ${formatPrice(record.floor)}, max ${formatPrice(record.max_chase)}, until ${nyTime(spec.goodUntilMs)} New York)` +
        (record.follow
          ? ` [follow ${record.follow.ema_tf} ${record.follow.project_ema ? "Proj " : ""}EMA ${record.follow.ema_len} upward]`
          : record.ema_tf !== null && record.ema_len !== null
            ? ` [${record.ema_tf} ${record.project_ema ? "Proj " : ""}EMA ${record.ema_len}]`
            : "") +
        (alreadyTouched && dipLow !== null && triggerPrice !== null
          ? ` [already touched ${formatPrice(dipLow)}, trigger >= ${formatPrice(triggerPrice)}]`
          : ""),
    );

    if (this.link.isReady()) this.openStream(entry);
    if (record.state === "waiting" && record.follow !== null) this.startFollow(entry);
    return cloneRecord(record);
  }

  disarm(armId: string): ArmedBounceRecord {
    const entry = this.entries.get(armId);
    if (entry === undefined) {
      throw new BridgeError(404, "unknown_arm", `no armed bounce with id "${armId}"`);
    }
    if (entry.record.state === "triggering") {
      throw new BridgeError(409, "arm_triggering", `armed bounce ${armId} is already sending its order to TWS`);
    }
    if (!isArmedActive(entry.record.state)) {
      throw new BridgeError(409, "arm_done", `armed bounce ${armId} already ended (${entry.record.state})`);
    }
    this.finish(entry, "disarmed", "disarmed by operator");
    this.journal.write("bounce_disarmed", { arm_id: armId, ticker: entry.record.ticker });
    this.say(`disarmed ${armId} ${entry.record.ticker}`);
    return cloneRecord(entry.record);
  }

  disarmAll(reason: string): void {
    for (const entry of this.entries.values()) {
      if (entry.record.state === "waiting" || entry.record.state === "touched") {
        this.finish(entry, "disarmed", reason);
        this.journal.write("bounce_disarmed", { arm_id: entry.record.arm_id, ticker: entry.record.ticker, reason });
        this.say(`disarmed ${entry.record.arm_id} ${entry.record.ticker}: ${reason}`);
      }
    }
  }

  onLinkDown(): void {
    for (const entry of this.entries.values()) {
      entry.streamId = null;
      this.clearStreamTimers(entry);
      if (entry.record.state === "waiting" || entry.record.state === "touched") {
        entry.record.quote_error = "TWS disconnected — waiting to reconnect";
      }
    }
  }

  onLinkUp(): void {
    if (this.closed || !this.link.isReady()) return;
    const now = this.clock();
    for (const entry of this.entries.values()) {
      if (entry.record.state !== "waiting" && entry.record.state !== "touched") continue;
      if (now >= entry.goodUntilMs) {
        this.onExpire(entry.record.arm_id);
        continue;
      }
      entry.record.quote_error = null;
      if (entry.streamId === null) this.openStream(entry);
    }
  }

  // -------------------------------------------------------------- internals

  private clearStreamTimers(entry: Entry): void {
    if (entry.retryTimer !== null) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    if (entry.silentTimer !== null) {
      clearTimeout(entry.silentTimer);
      entry.silentTimer = null;
    }
  }

  private scheduleRetry(entry: Entry): void {
    if (this.closed || entry.retryTimer !== null || !(this.streamRetryMs > 0)) return;
    const armId = entry.record.arm_id;
    const timer = setTimeout(() => {
      entry.retryTimer = null;
      if (this.closed) return;
      if (entry.record.state !== "waiting" && entry.record.state !== "touched") return;
      if (this.clock() >= entry.goodUntilMs) {
        this.onExpire(armId);
        return;
      }
      if (this.link.isReady() && entry.streamId === null) this.openStream(entry);
    }, this.streamRetryMs);
    timer.unref();
    entry.retryTimer = timer;
  }

  private openStream(entry: Entry): void {
    if (this.closed || !this.link.isReady() || entry.streamId !== null) return;
    this.clearStreamTimers(entry);
    entry.heard = false;
    const armId = entry.record.arm_id;
    const listener: QuoteListener = {
      onPrice: (field, price) => this.onPrice(armId, field, price),
      onError: (code, message) => {
        entry.streamId = null;
        this.clearStreamTimers(entry);
        const active = entry.record.state === "waiting" || entry.record.state === "touched";
        if (active) {
          entry.record.quote_error = `${message} (code ${code}) — retrying`;
          this.scheduleRetry(entry);
        }
        this.journal.write("bounce_quote_error", { arm_id: armId, ticker: entry.record.ticker, code, message });
        this.say(`armed bounce ${armId} ${entry.record.ticker}: no live quotes from TWS (${message}, code ${code}) — retrying`);
      },
    };
    try {
      entry.streamId = this.link.watchQuotes(entry.contract, listener);
    } catch (err) {
      const msg = errorMessage(err);
      entry.record.quote_error = `${msg} — retrying`;
      this.journal.write("bounce_quote_error", { arm_id: armId, ticker: entry.record.ticker, message: msg });
      this.scheduleRetry(entry);
      return;
    }
    if (this.streamSilentMs > 0) {
      const silent = setTimeout(() => {
        entry.silentTimer = null;
        if (this.closed || entry.heard || entry.streamId === null) return;
        if (entry.record.state !== "waiting" && entry.record.state !== "touched") return;
        if (entry.record.quote_error === null) {
          entry.record.quote_error = "no live ticks from TWS yet (check market data / competing session)";
          this.journal.write("bounce_quote_silent", { arm_id: armId, ticker: entry.record.ticker });
        }
      }, this.streamSilentMs);
      silent.unref();
      entry.silentTimer = silent;
    }
  }

  private clearFollowTimer(entry: Entry): void {
    if (entry.followTimer !== null) {
      clearInterval(entry.followTimer);
      entry.followTimer = null;
    }
  }

  private startFollow(entry: Entry): void {
    if (this.closed || !(this.followIntervalMs > 0) || this.host.readFollowTarget === undefined) return;
    if (entry.record.follow === null || entry.record.state !== "waiting") return;
    this.clearFollowTimer(entry);
    const armId = entry.record.arm_id;
    const timer = setInterval(() => {
      void this.tickFollow(armId);
    }, this.followIntervalMs);
    timer.unref();
    entry.followTimer = timer;
  }

  private async tickFollow(armId: string): Promise<void> {
    const entry = this.entries.get(armId);
    if (entry === undefined || this.closed || entry.followInFlight) return;
    const rec = entry.record;
    if (rec.state !== "waiting" || rec.follow === null || this.host.readFollowTarget === undefined) {
      this.clearFollowTimer(entry);
      return;
    }
    if (!this.link.isReady()) return;
    if (this.clock() >= entry.goodUntilMs) {
      this.onExpire(armId);
      return;
    }
    entry.followInFlight = true;
    try {
      const reading = await this.host.readFollowTarget(cloneRecord(rec));
      if (reading === null || this.closed || rec.state !== "waiting" || rec.follow === null) return;
      const now = this.clock();
      rec.follow.last_checked_at = new Date(now).toISOString();
      if (!(reading.target > rec.target + PRICE_EPS)) return;

      const newFloor = roundDown(reading.target * (1 - rec.max_dip_pct / 100));
      const livePx = rec.last ?? rec.ask;
      // Never step target upward if live price is already below the new abort floor.
      if (livePx !== null && livePx < newFloor - PRICE_EPS) return;

      const prevTarget = rec.target;
      rec.target = reading.target;
      rec.floor = newFloor;
      rec.max_chase = roundNearest(reading.target * (1 + BOUNCE_MAX_CHASE_PCT / 100));
      rec.follow.ema = reading.ema;
      rec.follow.moves += 1;
      this.journal.write("bounce_follow_move", {
        arm_id: armId,
        ticker: rec.ticker,
        prev_target: prevTarget,
        target: rec.target,
        floor: rec.floor,
        ema: reading.ema,
        moves: rec.follow.moves,
      });
      this.say(
        `armed bounce ${armId} ${rec.ticker}: target moved up ${formatPrice(prevTarget)} -> ${formatPrice(rec.target)} ` +
          `(floor ${formatPrice(rec.floor)}, move #${rec.follow.moves})`,
      );

      // If live price is already at/below the stepped-up target (and above floor), enter touched state now and lock target.
      if (livePx !== null && livePx <= rec.target + PRICE_EPS) {
        this.clearFollowTimer(entry);
        rec.state = "touched";
        rec.dip_low = livePx;
        rec.trigger_price = computeBounceTrigger(livePx, rec.bounce_pct, rec.reclaim_target ? rec.target : null);
        this.journal.write("bounce_touched", {
          arm_id: armId,
          ticker: rec.ticker,
          target: rec.target,
          dip_low: rec.dip_low,
          trigger_price: rec.trigger_price,
        });
      }
    } catch (err) {
      this.journal.write("bounce_follow_error", { arm_id: armId, ticker: rec.ticker, message: errorMessage(err) });
    } finally {
      entry.followInFlight = false;
    }
  }

  private release(entry: Entry): void {
    this.clearStreamTimers(entry);
    this.clearFollowTimer(entry);
    if (entry.expiryTimer !== null) {
      clearTimeout(entry.expiryTimer);
      entry.expiryTimer = null;
    }
    if (entry.streamId !== null) {
      const id = entry.streamId;
      entry.streamId = null;
      this.link.unwatchQuotes(id);
    }
  }

  private finish(entry: Entry, state: ArmedBounceState, reason: string | null): void {
    this.release(entry);
    entry.record.state = state;
    entry.record.quote_error = null;
    entry.record.reason = reason;
    entry.record.ended_at = new Date(this.clock()).toISOString();
  }

  private onExpire(armId: string): void {
    const entry = this.entries.get(armId);
    if (entry === undefined) return;
    if (entry.record.state !== "waiting" && entry.record.state !== "touched") return;
    const reason = entry.record.state === "touched"
      ? `expired without +${entry.record.bounce_pct}% bounce (low ${formatPrice(entry.record.dip_low ?? entry.record.target)})`
      : `expired without touching ${formatPrice(entry.record.target)}`;
    this.finish(entry, "expired", reason);
    this.journal.write("bounce_expired", {
      arm_id: armId,
      ticker: entry.record.ticker,
      touched: entry.record.dip_low !== null,
      dip_low: entry.record.dip_low,
      reason,
    });
    this.say(`armed bounce ${armId} ${entry.record.ticker} ${reason}`);
  }

  private onPrice(armId: string, field: QuoteField, price: number): void {
    const entry = this.entries.get(armId);
    if (entry === undefined || this.closed) return;
    const rec = entry.record;
    if (rec.state !== "waiting" && rec.state !== "touched") return;
    if (!Number.isFinite(price) || !(price > 0)) return;

    const now = this.clock();
    if (now >= entry.goodUntilMs) {
      this.onExpire(armId);
      return;
    }

    entry.heard = true;
    if (entry.silentTimer !== null) {
      clearTimeout(entry.silentTimer);
      entry.silentTimer = null;
    }
    rec.quote_error = null;
    rec.last_tick_at = new Date(now).toISOString();

    if (field === "bid") rec.bid = price;
    else if (field === "ask") {
      rec.ask = price;
      entry.askAtMs = now;
    } else if (field === "last") {
      rec.last = price;
    }

    // 1. Knife abort guard: a real print below floor, OR both bid & ask sitting below floor.
    const printFlushed = field === "last" && price < rec.floor - PRICE_EPS;
    const quoteFlushed =
      rec.bid !== null && rec.ask !== null && rec.bid < rec.floor - PRICE_EPS && rec.ask < rec.floor - PRICE_EPS;
    if (printFlushed || quoteFlushed) {
      const ref = printFlushed ? price : (rec.ask ?? price);
      const dropPct = Math.abs(((ref - rec.target) / rec.target) * 100).toFixed(1);
      const reason = `aborted: flushed -${dropPct}% below ${formatPrice(rec.target)} (floor ${formatPrice(rec.floor)})`;
      this.finish(entry, "aborted", reason);
      this.journal.write("bounce_aborted", {
        arm_id: armId,
        ticker: rec.ticker,
        target: rec.target,
        floor: rec.floor,
        price: ref,
        reason,
      });
      this.say(`armed bounce ${armId} ${rec.ticker}: ${reason} — no order sent`);
      return;
    }

    // 2. Waiting -> Touched phase: last trade or ask dips to/below target level.
    if (rec.state === "waiting") {
      if ((field === "last" || field === "ask") && price <= rec.target + PRICE_EPS) {
        this.clearFollowTimer(entry); // Target & floor lock permanently once touched.
        rec.state = "touched";
        rec.dip_low = price;
        rec.trigger_price = computeBounceTrigger(price, rec.bounce_pct, rec.reclaim_target ? rec.target : null);
        this.journal.write("bounce_touched", {
          arm_id: armId,
          ticker: rec.ticker,
          target: rec.target,
          dip_low: rec.dip_low,
          trigger_price: rec.trigger_price,
        });
        this.say(
          `armed bounce ${armId} ${rec.ticker}: touched ${formatPrice(price)} — waiting for +${rec.bounce_pct}% bounce >= ${formatPrice(rec.trigger_price)}`,
        );
      }
      return;
    }

    // 3. Touched phase: track lower lows, or trigger on confirmed rebound (with bid-lift spread guard).
    if (rec.dip_low !== null && (field === "last" || field === "ask") && price < rec.dip_low - PRICE_EPS) {
      rec.dip_low = price;
      rec.trigger_price = computeBounceTrigger(price, rec.bounce_pct, rec.reclaim_target ? rec.target : null);
      return;
    }

    const trig = rec.trigger_price;
    if (trig === null) return;
    // Spread-noise guard: when TWS has reported a live bid, require buyers to actually lift the
    // bid above `dip_low` so bid->ask ping-pong prints inside a wide pre-market spread never fire.
    const bidLifted = rec.bid === null || rec.dip_low === null || rec.bid > rec.dip_low + PRICE_EPS;
    const bounced =
      (field === "last" && price >= trig - PRICE_EPS && bidLifted) ||
      (field === "bid" && rec.ask !== null && rec.bid !== null && rec.bid >= trig - PRICE_EPS);
    if (!bounced) return;

    const freshAsk = rec.ask !== null && now - entry.askAtMs <= ASK_FRESH_MS ? rec.ask : null;
    const refPx = freshAsk !== null ? Math.max(freshAsk, price) : price;
    if (refPx > rec.max_chase + PRICE_EPS) {
      const reason = `aborted: bounced to ${formatPrice(refPx)}, above +${BOUNCE_MAX_CHASE_PCT}% chase cap (${formatPrice(rec.max_chase)})`;
      this.finish(entry, "aborted", reason);
      this.journal.write("bounce_aborted", {
        arm_id: armId,
        ticker: rec.ticker,
        target: rec.target,
        max_chase: rec.max_chase,
        price: refPx,
        reason,
      });
      this.say(`armed bounce ${armId} ${rec.ticker}: ${reason}`);
      return;
    }

    const buyLimit = Math.min(rec.max_chase, roundNearest(refPx * (1 + BOUNCE_BUY_SLIP_PCT / 100)));
    // Lock immediately and stop stream so a fast second tick can NEVER double-fire!
    this.release(entry);
    rec.state = "triggering";
    rec.reason = `bounce confirmed @ ${formatPrice(price)} (low ${formatPrice(rec.dip_low ?? rec.target)}): placing buy @ ${formatPrice(buyLimit)}`;

    void this.host
      .fireBounce(cloneRecord(rec), entry.contract, buyLimit)
      .then((order) => {
        rec.state = "triggered";
        rec.order_id = order.order_id;
        rec.ended_at = new Date(this.clock()).toISOString();
        rec.reason = `bounce confirmed (low ${formatPrice(rec.dip_low ?? rec.target)} -> ${formatPrice(price)}): order ${order.order_id} @ ${formatPrice(order.sent.limit)}`;
        this.journal.write("bounce_triggered", {
          arm_id: armId,
          ticker: rec.ticker,
          order_id: order.order_id,
          dip_low: rec.dip_low,
          trigger_price: trig,
          buy_limit: order.sent.limit,
        });
      })
      .catch((err) => {
        rec.state = "failed";
        rec.ended_at = new Date(this.clock()).toISOString();
        rec.reason = `bounce confirmed, order failed: ${errorMessage(err)}`;
        this.journal.write("bounce_failed", {
          arm_id: armId,
          ticker: rec.ticker,
          dip_low: rec.dip_low,
          buy_limit: buyLimit,
          error: errorMessage(err),
        });
        this.say(`armed bounce ${armId} ${rec.ticker}: ${rec.reason}`);
      });
  }
}
