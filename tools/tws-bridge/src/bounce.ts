import type { Contract } from "@stoqey/ib";
import { deserializeContract, serializeContract } from "./armed-store.js";
import type { ArmedSnapshot, ArmedStore, PersistedArm } from "./armed-store.js";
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
/** Default max pullback (%) from arm/peak high to target before blocking/aborting as a waterfall crash (0 = off). */
export const BOUNCE_DEFAULT_MAX_PULLBACK_PCT = 20.0;
/** Default seconds price must hold >= trigger without slipping back before firing the buy (0 = instant). */
export const BOUNCE_DEFAULT_CONFIRM_SEC = 15;
/** Minimum chase ceiling (%) above the target level (expands to bounce_pct + 3% when bounce_pct > 3%). */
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
  /** Max % drop from arm/peak high to target before blocking/aborting as a crash (0 = off). */
  max_pullback_pct: number;
  /** Seconds price must hold >= trigger before firing the buy (0 = instant). */
  confirm_sec: number;
  /** Highest price observed from arm time while waiting for touch (feeds max_pullback_pct guard). */
  peak_price: number | null;
  /** ISO timestamp when price first held >= trigger during confirm_sec countdown; null otherwise. */
  confirming_since: string | null;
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
  /** Optional end-of-day auto-flatten time in NY HH:MM (e.g. "15:55" or "19:50"); null when off. */
  eod_exit: string | null;
  /** Exact UTC ISO timestamp when `eod_exit` fires once filled; null when off. */
  eod_exit_at: string | null;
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
  maxPullbackPct?: number;
  confirmSec?: number;
  takeProfitPct: number;
  stopPct: number;
  qty: number | null;
  amountUsd: number | null;
  initialAsk: number | null;
  note: string | null;
  emaLen?: number | null;
  emaTf?: EmaTimeframe | null;
  projectEma?: boolean | null;
  eodExit?: string | null;
  eodExitAt?: string | null;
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
  /** Milliseconds per `confirm_sec` second (default 1000; tests shorten this). */
  confirmUnitMs?: number;
  /** Optional local persistence store (`armed.json`) so active arms survive restarts. */
  store?: ArmedStore;
}

export interface BounceRestoreOptions {
  /** Skip restoring any active arms when the bridge boots halted or disabled. */
  haltedOrDisabled?: boolean;
  /** Return true if `ticker` already has a live order in OrderBook (prevents double entry). */
  hasLiveOrderForTicker?: (ticker: string) => boolean;
  /** Return true if `alertId` was already used by an order on `date`. */
  isAlertUsed?: (alertId: string, date: string) => boolean;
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
  confirmTimer: NodeJS.Timeout | null;
  confirmSinceMs: number | null;
  confirmRefPrice: number | null;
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
  private readonly confirmUnitMs: number;
  private readonly store: ArmedStore | undefined;
  private readonly entries = new Map<string, Entry>();
  private readonly lastSavedPeak = new Map<string, number>();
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
    this.confirmUnitMs = options.confirmUnitMs ?? 1000;
    this.store = options.store;
  }

  /**
   * Loads unexpired active arms (`waiting` / `touched`) saved before the last restart.
   * Always clears transient live quotes & `confirm_sec` timers so restored arms wait for fresh
   * live TWS quotes before triggering, and skips anything expired, halted, or conflicting with
   * an already-live order on the same ticker or alert.
   */
  restore(options: BounceRestoreOptions = {}): number {
    if (this.store === undefined || this.closed) return 0;
    const { snapshot, problem } = this.store.load();
    if (problem !== null) {
      this.journal.write("bounce_restore_note", { problem });
      this.say(`Note: ${problem}`);
    }
    if (snapshot.seq > this.seq) this.seq = snapshot.seq;
    if (snapshot.arms.length === 0) return 0;

    const now = this.clock();
    const restored: ArmedBounceRecord[] = [];
    let dirty = false;

    for (const item of snapshot.arms) {
      const rec = cloneRecord(item.record);
      const ticker = rec.ticker.toUpperCase();
      rec.ticker = ticker;
      const numMatch = /^arm-(\d+)$/.exec(rec.arm_id);
      if (numMatch !== null) {
        const n = Number(numMatch[1]);
        if (Number.isInteger(n) && n > this.seq) this.seq = n;
      }

      const skip = (reason: string): void => {
        dirty = true;
        this.journal.write("bounce_restore_skipped", {
          arm_id: rec.arm_id,
          ticker,
          state: rec.state,
          target: rec.target,
          good_until: rec.good_until,
          reason,
        });
      };

      if (options.haltedOrDisabled === true) {
        skip("bridge_halted_or_disabled");
        continue;
      }
      if (now >= item.goodUntilMs) {
        skip("expired_while_offline");
        continue;
      }
      if (this.entries.has(rec.arm_id) || this.activeForTicker(ticker) !== undefined) {
        skip("duplicate_ticker");
        continue;
      }
      if (options.hasLiveOrderForTicker?.(ticker) === true) {
        skip("ticker_already_open");
        continue;
      }
      if (
        rec.alert_id !== null &&
        (this.activeForAlert(rec.alert_id) !== undefined || options.isAlertUsed?.(rec.alert_id, item.date) === true)
      ) {
        skip("alert_already_used");
        continue;
      }

      // Clear transient live-session fields so restored arms require fresh live TWS quotes + fresh confirm hold.
      rec.confirming_since = null;
      rec.last = null;
      rec.bid = null;
      rec.ask = null;
      rec.last_tick_at = null;
      rec.quote_error = null;
      rec.reason = null;
      rec.order_id = null;
      rec.ended_at = null;

      const entry: Entry = {
        record: rec,
        contract: deserializeContract(item.contract),
        date: item.date,
        goodUntilMs: item.goodUntilMs,
        streamId: null,
        askAtMs: 0,
        heard: false,
        expiryTimer: null,
        retryTimer: null,
        silentTimer: null,
        followTimer: null,
        followInFlight: false,
        confirmTimer: null,
        confirmSinceMs: null,
        confirmRefPrice: null,
      };
      this.entries.set(rec.arm_id, entry);
      if (rec.peak_price !== null) this.lastSavedPeak.set(rec.arm_id, rec.peak_price);

      const waitMs = Math.max(0, item.goodUntilMs - now);
      const timer = setTimeout(() => this.onExpire(rec.arm_id), waitMs);
      timer.unref();
      entry.expiryTimer = timer;

      this.journal.write("bounce_restored", {
        arm_id: rec.arm_id,
        ticker,
        state: rec.state,
        target: rec.target,
        floor: rec.floor,
        dip_low: rec.dip_low,
        trigger_price: rec.trigger_price,
        peak_price: rec.peak_price,
        good_until: rec.good_until,
      });

      if (this.link.isReady()) this.openStream(entry);
      if (rec.state === "waiting" && rec.follow !== null) this.startFollow(entry);
      restored.push(rec);
    }

    if (dirty) this.persist();
    if (restored.length > 0) {
      const summary = restored
        .map((r) => {
          const tf = r.ema_tf !== null && r.ema_len !== null ? ` (${r.ema_tf} ${r.project_ema ? "Proj " : ""}EMA ${r.ema_len})` : "";
          return `${r.ticker} @ ${formatPrice(r.target)}${tf}`;
        })
        .join(", ");
      this.say(`restored ${restored.length} armed bounce${restored.length === 1 ? "" : "s"}: ${summary}`);
    }
    return restored.length;
  }

  private persist(): void {
    if (this.store === undefined) return;
    const arms: PersistedArm[] = [];
    for (const entry of this.entries.values()) {
      const st = entry.record.state;
      // Only persist arms still waiting for entry; exclude triggering/terminal arms so a crash can never double-fire.
      if (st !== "waiting" && st !== "touched") continue;
      const rec = cloneRecord(entry.record);
      rec.confirming_since = null;
      arms.push({
        record: rec,
        contract: serializeContract(entry.contract, rec.conid, rec.ticker),
        date: entry.date,
        goodUntilMs: entry.goodUntilMs,
      });
    }
    const snapshot: ArmedSnapshot = {
      version: 1,
      seq: this.seq,
      savedAt: new Date(this.clock()).toISOString(),
      arms,
    };
    try {
      this.store.save(snapshot);
    } catch (err) {
      this.journal.write("bounce_persist_error", { message: errorMessage(err) });
    }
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
    const maxPullbackPct = spec.maxPullbackPct ?? BOUNCE_DEFAULT_MAX_PULLBACK_PCT;
    const confirmSec = spec.confirmSec ?? BOUNCE_DEFAULT_CONFIRM_SEC;
    const chaseCapPct = Math.max(BOUNCE_MAX_CHASE_PCT, spec.bouncePct + 3);
    const floor = roundDown(spec.target * (1 - spec.maxDipPct / 100));
    const maxChase = roundNearest(spec.target * (1 + chaseCapPct / 100));
    if (spec.initialAsk !== null && spec.initialAsk < floor - PRICE_EPS) {
      const dropPct = Math.abs(((spec.initialAsk - spec.target) / spec.target) * 100).toFixed(1);
      throw new BridgeError(
        422,
        "already_flushed",
        `live ask ${formatPrice(spec.initialAsk)} is already ${dropPct}% below target ${formatPrice(spec.target)} (abort floor ${formatPrice(floor)})`,
      );
    }
    if (maxPullbackPct > 0 && spec.initialAsk !== null && spec.initialAsk > spec.target + PRICE_EPS) {
      const pullbackPct = ((spec.initialAsk - spec.target) / spec.initialAsk) * 100;
      if (pullbackPct > maxPullbackPct + PRICE_EPS) {
        throw new BridgeError(
          422,
          "too_extended",
          `live ask ${formatPrice(spec.initialAsk)} is ${pullbackPct.toFixed(1)}% above target ${formatPrice(spec.target)} (max drop ${maxPullbackPct}%): waiting for a -${pullbackPct.toFixed(1)}% drop is a crash, not a pullback`,
        );
      }
    }

    const reclaimTarget = spec.reclaimTarget ?? BOUNCE_DEFAULT_RECLAIM;
    const alreadyTouched = spec.initialAsk !== null && spec.initialAsk <= spec.target + PRICE_EPS;
    const dipLow = alreadyTouched && spec.initialAsk !== null ? spec.initialAsk : null;
    const triggerPrice = dipLow !== null ? computeBounceTrigger(dipLow, spec.bouncePct, reclaimTarget ? spec.target : null) : null;
    const peakPrice = spec.initialAsk !== null ? Math.max(spec.initialAsk, spec.target) : null;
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
      max_pullback_pct: maxPullbackPct,
      confirm_sec: confirmSec,
      peak_price: peakPrice,
      confirming_since: null,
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
      eod_exit: spec.eodExit ?? null,
      eod_exit_at: spec.eodExitAt ?? null,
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
      confirmTimer: null,
      confirmSinceMs: null,
      confirmRefPrice: null,
    };
    this.entries.set(armId, entry);
    if (record.peak_price !== null) this.lastSavedPeak.set(armId, record.peak_price);

    const waitMs = Math.max(0, spec.goodUntilMs - now);
    const timer = setTimeout(() => this.onExpire(armId), waitMs);
    timer.unref();
    entry.expiryTimer = timer;

    this.persist();
    this.journal.write("bounce_armed", { ...record });
    this.say(
      `armed bounce ${armId} ${ticker}: touch <= ${formatPrice(record.target)} -> +${record.bounce_pct}% bounce` +
        (confirmSec > 0 ? ` (hold ${confirmSec}s)` : "") +
        (record.eod_exit !== null ? ` [EOD ${record.eod_exit} ET]` : "") +
        ` (abort < ${formatPrice(record.floor)},` +
        (maxPullbackPct > 0 ? ` max drop -${maxPullbackPct}%,` : "") +
        ` max ${formatPrice(record.max_chase)}, until ${nyTime(spec.goodUntilMs)} New York)` +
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
      this.clearConfirm(entry);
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
      if (entry.record.state === "waiting" && entry.record.follow !== null && entry.followTimer === null) {
        this.startFollow(entry);
      }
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
      const chaseCapPct = Math.max(BOUNCE_MAX_CHASE_PCT, rec.bounce_pct + 3);
      rec.target = reading.target;
      rec.floor = newFloor;
      rec.max_chase = roundNearest(reading.target * (1 + chaseCapPct / 100));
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
        if (this.checkPullbackCrash(entry, livePx)) return;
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
      this.persist();
    } catch (err) {
      this.journal.write("bounce_follow_error", { arm_id: armId, ticker: rec.ticker, message: errorMessage(err) });
    } finally {
      entry.followInFlight = false;
    }
  }

  private clearConfirm(entry: Entry): void {
    if (entry.confirmTimer !== null) {
      clearTimeout(entry.confirmTimer);
      entry.confirmTimer = null;
    }
    entry.confirmSinceMs = null;
    entry.confirmRefPrice = null;
    entry.record.confirming_since = null;
  }

  /**
   * Anti-waterfall guard: if price ran up after arming (or started high) and crashed more than
   * `max_pullback_pct` from `peak_price` down to `touchPrice`, abort instead of catching the knife.
   */
  private checkPullbackCrash(entry: Entry, touchPrice: number): boolean {
    const rec = entry.record;
    if (!(rec.max_pullback_pct > 0) || rec.peak_price === null || !(rec.peak_price > touchPrice + PRICE_EPS)) {
      return false;
    }
    const dropPct = ((rec.peak_price - touchPrice) / rec.peak_price) * 100;
    if (!(dropPct > rec.max_pullback_pct + PRICE_EPS)) return false;
    const reason = `aborted: dropped -${dropPct.toFixed(1)}% from peak ${formatPrice(rec.peak_price)} to ${formatPrice(touchPrice)} (max drop ${rec.max_pullback_pct}%)`;
    this.finish(entry, "aborted", reason);
    this.journal.write("bounce_aborted", {
      arm_id: rec.arm_id,
      ticker: rec.ticker,
      target: rec.target,
      peak_price: rec.peak_price,
      max_pullback_pct: rec.max_pullback_pct,
      price: touchPrice,
      reason,
    });
    this.say(`armed bounce ${rec.arm_id} ${rec.ticker}: ${reason} — no order sent`);
    return true;
  }

  private release(entry: Entry): void {
    this.clearStreamTimers(entry);
    this.clearFollowTimer(entry);
    this.clearConfirm(entry);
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
    this.lastSavedPeak.delete(entry.record.arm_id);
    this.persist();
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

    // 2. Waiting -> Touched phase: track peak while waiting; touch <= target locks or aborts if waterfall.
    if (rec.state === "waiting") {
      if ((field === "last" || field === "ask") && (rec.peak_price === null || price > rec.peak_price + PRICE_EPS)) {
        rec.peak_price = price;
        const savedPeak = this.lastSavedPeak.get(armId);
        if (savedPeak === undefined || (price - savedPeak) / savedPeak >= 0.005) {
          this.lastSavedPeak.set(armId, price);
          this.persist();
        }
      }
      if ((field === "last" || field === "ask") && price <= rec.target + PRICE_EPS) {
        if (this.checkPullbackCrash(entry, price)) return;
        this.clearFollowTimer(entry); // Target & floor lock permanently once touched.
        rec.state = "touched";
        rec.dip_low = price;
        rec.trigger_price = computeBounceTrigger(price, rec.bounce_pct, rec.reclaim_target ? rec.target : null);
        this.persist();
        this.journal.write("bounce_touched", {
          arm_id: armId,
          ticker: rec.ticker,
          target: rec.target,
          dip_low: rec.dip_low,
          trigger_price: rec.trigger_price,
        });
        this.say(
          `armed bounce ${armId} ${rec.ticker}: touched ${formatPrice(price)} — waiting for +${rec.bounce_pct}% bounce >= ${formatPrice(rec.trigger_price)}` +
            (rec.confirm_sec > 0 ? ` (hold ${rec.confirm_sec}s)` : ""),
        );
      }
      return;
    }

    // 3. Touched phase: track lower lows, or confirm & trigger on sustained rebound (with bid-lift spread guard).
    if (rec.dip_low !== null && (field === "last" || field === "ask") && price < rec.dip_low - PRICE_EPS) {
      this.clearConfirm(entry);
      rec.dip_low = price;
      rec.trigger_price = computeBounceTrigger(price, rec.bounce_pct, rec.reclaim_target ? rec.target : null);
      this.persist();
      return;
    }

    const trig = rec.trigger_price;
    if (trig === null) return;

    // While holding for `confirm_sec`, any drop back under trigger (or bid collapsing back to dip_low) resets confirmation.
    if (entry.confirmSinceMs !== null) {
      const slipped =
        (field === "last" && price < trig - PRICE_EPS) ||
        (field === "ask" && price < trig - PRICE_EPS) ||
        (field === "bid" && rec.dip_low !== null && price <= rec.dip_low + PRICE_EPS);
      if (slipped) {
        this.clearConfirm(entry);
        this.journal.write("bounce_confirm_reset", {
          arm_id: armId,
          ticker: rec.ticker,
          field,
          price,
          trigger_price: trig,
        });
        return;
      }
    }

    // Spread-noise guard: when TWS has reported a live bid, require buyers to actually lift the
    // bid above `dip_low` so bid->ask ping-pong prints inside a wide pre-market spread never fire.
    const bidLifted = rec.bid === null || rec.dip_low === null || rec.bid > rec.dip_low + PRICE_EPS;
    const bounced =
      (field === "last" && price >= trig - PRICE_EPS && bidLifted) ||
      (field === "bid" && rec.ask !== null && rec.bid !== null && rec.bid >= trig - PRICE_EPS);
    if (!bounced) return;

    if (rec.confirm_sec <= 0) {
      this.triggerBounce(entry, price, now);
      return;
    }

    const holdMs = rec.confirm_sec * this.confirmUnitMs;
    if (entry.confirmSinceMs === null) {
      entry.confirmSinceMs = now;
      entry.confirmRefPrice = price;
      rec.confirming_since = new Date(now).toISOString();
      const timer = setTimeout(() => this.onConfirmElapsed(armId), holdMs);
      timer.unref();
      entry.confirmTimer = timer;
      this.journal.write("bounce_confirming", {
        arm_id: armId,
        ticker: rec.ticker,
        price,
        trigger_price: trig,
        confirm_sec: rec.confirm_sec,
      });
      this.say(
        `armed bounce ${armId} ${rec.ticker}: reached ${formatPrice(price)} (>= ${formatPrice(trig)}) — holding ${rec.confirm_sec}s to confirm`,
      );
      return;
    }

    entry.confirmRefPrice = price;
    if (now - entry.confirmSinceMs >= holdMs) {
      this.triggerBounce(entry, price, now);
    }
  }

  private onConfirmElapsed(armId: string): void {
    const entry = this.entries.get(armId);
    if (entry === undefined || this.closed) return;
    entry.confirmTimer = null;
    const rec = entry.record;
    if (rec.state !== "touched" || entry.confirmSinceMs === null) return;
    const now = this.clock();
    if (now >= entry.goodUntilMs) {
      this.onExpire(armId);
      return;
    }
    if (!this.link.isReady()) {
      this.clearConfirm(entry);
      return;
    }
    const trig = rec.trigger_price;
    if (trig === null) {
      this.clearConfirm(entry);
      return;
    }
    const bidLifted = rec.bid === null || rec.dip_low === null || rec.bid > rec.dip_low + PRICE_EPS;
    const heldByLast = rec.last !== null && rec.last >= trig - PRICE_EPS && bidLifted;
    const heldByBid = rec.bid !== null && rec.ask !== null && rec.bid >= trig - PRICE_EPS;
    const askOk = rec.ask === null || rec.ask >= trig - PRICE_EPS;
    if ((!heldByLast && !heldByBid) || !askOk) {
      this.clearConfirm(entry);
      return;
    }
    const refPx = rec.last ?? entry.confirmRefPrice ?? trig;
    this.triggerBounce(entry, refPx, now);
  }

  private triggerBounce(entry: Entry, price: number, now: number): void {
    const rec = entry.record;
    const armId = rec.arm_id;
    const trig = rec.trigger_price;
    if (trig === null) return;

    const freshAsk = rec.ask !== null && now - entry.askAtMs <= ASK_FRESH_MS ? rec.ask : null;
    const refPx = freshAsk !== null ? Math.max(freshAsk, price) : price;
    if (refPx > rec.max_chase + PRICE_EPS) {
      const chaseCapPct = Math.max(BOUNCE_MAX_CHASE_PCT, rec.bounce_pct + 3);
      const reason = `aborted: bounced to ${formatPrice(refPx)}, above +${chaseCapPct}% chase cap (${formatPrice(rec.max_chase)})`;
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
    // Lock immediately, stop stream, and remove from persistent store BEFORE sending order so a
    // fast second tick or mid-send crash can NEVER double-fire!
    this.release(entry);
    rec.state = "triggering";
    this.lastSavedPeak.delete(armId);
    this.persist();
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
