import type { Contract } from "@stoqey/ib";
import { bandAt } from "./band.js";
import type { BandReading } from "./band.js";
import { isDone } from "./book.js";
import type { OrderRecord } from "./book.js";
import type { SellData, SellScope, StopMove, TargetMove } from "./bridge.js";
import { trailPctFor } from "./config.js";
import type { AutoConfig } from "./config.js";
import { CUT_BAR_SEC, cutAt, cutLevels } from "./cut.js";
import type { CutReading } from "./cut.js";
import { BridgeError, errorMessage } from "./errors.js";
import type { Journal } from "./journal.js";
import type { Candle, QuoteField, QuoteListener } from "./link.js";
import { formatPrice, roundDown, roundNearest } from "./order.js";
import { nyDate, systemClock } from "./time.js";
import type { Clock } from "./time.js";

// The automation's exit watch: when the bridge sells, by itself, what the automation bought.
//
// Every buy of the automation goes out with a take-profit and a stop, and most of the time one of
// the two simply fills. The operator's rule is for the two times it does not (2026-11-28):
//
//   1. The price trades at the take-profit, or through it, and the take-profit does not fill (a
//      fast move jumped over it). After a short wait the position is sold at the bid, as long as
//      the bid is above what the shares cost: a take-profit does not sell at a loss.
//   2. The stop is due (a trade at or under its price, or the stop has sold part) and has not
//      sold everything: its own limit was jumped too. After a short wait, if the bid is still at
//      or under the stop, the rest is sold at the bid, "as soon as possible": from then on there
//      is no price it will not sell at.
//
// One print starts the wait, and one print can be a stray one: so at the end of the wait the bid
// is asked again (`verdict`), and when the reason is gone and nothing has been sent, the order is
// left to its own exits. Once a sell is out, the watch moves it down to the new bid every
// `auto.resellMs` while shares are left (the stop's until the order holds nothing; the
// take-profit's only while the bid is above cost). Each sell is `Bridge.autoSell`, the same sell
// a click on Sell sends, so it never sells more than the order holds or the account has.
//
// It also tends the stop of a position that is doing well, the operator's choice of the same day
// ("I would prefer 1 and 2"), with nothing sold by the watch itself:
//
//   a. Once the price has traded `auto.stopToEntryAtPct` above what the shares cost, the stop is
//      moved up to that cost: a trade that was up 10% no longer ends 10% down.
//   b. The take-profit is for a part of the position (`auto.takeProfitPortion`, half). When it has
//      sold, the stop is made to fit what is left (TWS may have shrunk it, left it, or taken it
//      away with the take-profit: all three are handled), stands at the cost at least, and from
//      then on follows the highest price `auto.trailPct` under it, never down. With
//      `auto.trailSteps` (2026-12-02) the distance is the step the best gain has reached (15%
//      from +10%, 20% from +30% in the operator's file): a wider step never lowers the stop.
//
// Each of those is `Bridge.autoMoveStop`: one stop order changed, or one placed when the bracket's
// is gone. A stop cannot be put at or above the bid (it would sell at once), so when the price is
// already under where the stop should stand, that is the stop being due, and rule 2 takes over.
//
// And, with `auto.runOverBand` (the operator, 2026-12-05: "when price reaches the 20% and above the
// bb upper row, we move stoploss … and keep running", "lets build it with +10%"), a POP's trade is
// kept past its take-profit while the price runs over the Bollinger band's upper line (20, 2, an EMA
// basis: src/band.ts; measured in research/ema-vwap/pop_run_exit_study.py; on candles of
// `auto.runBandMinutes`, 3 minutes as it was built, 2 in the operator's file since 2026-12-08 after
// research/ema-vwap/pop_real_scan.py):
//
//   c. After each of those candles' end the band is read from TWS's candles. While the take-profit's
//      price stands over the upper line as that candle left it, and once the bid has come up to
//      where a kept trade's stop will stand (so a trade that never gets that far never has its
//      take-profit touched), the take-profit order is moved out of the price's way, to
//      `auto.runCeilingPct` ("open"). It goes back where it was placed when the band is at or over
//      that price again or cannot be read, when the bid is back at the price the exits were
//      measured from, and before the bridge stops. A take-profit that is in its place fills as it
//      always did: with the price at or under the band nothing changes.
//   d. A trade at that first price while the take-profit is out of the way, with the bid at or over
//      where the kept trade's stop will stand, is the trade being kept: its stop goes up to
//      `auto.runStopPct` over the price the exits were measured from, as (a) moves a stop.
//   e. A kept trade is sold at the bid, everything it holds, when a candle of the band's that
//      finished after that closes under its own band's upper line ("band_exit"); until then the stop of (d)
//      and the far take-profit stand in TWS.
//
// And, with `auto.earlyCut` (the operator, 2026-12-07: "I'm trying to cut loss earlier as possible, so
// they don't hurt the profitable ones", then "yes, lets build it"; research/ema-vwap/
// pop_early_exit_study.py, and on the helper's own days pop_real_replay.py), a POP's trade that
// never got going is cut before its stop (src/cut.ts):
//
//   f. After each 3-minute candle's end the trade's candles are looked at (the band's read, shared
//      with it, when the band's candles are 3-minute ones too; with the band on other candles a
//      read of the cut's own, asked only while the price stands under the cut's close, and at most
//      `CUT_READS_PER_10_MIN` of them: the band's reads decide an exit and are never held back). A trade that has been `auto.earlyCutUpPct` over what its shares cost has worked,
//      and the rule is over for it. One that has not, whose candle that has just ended closed more
//      than `auto.earlyCutUnderPct` under that cost, is sold at the bid, everything it holds
//      ("cut"), as a band exit is sold. With `auto.earlyCut` "watch" nothing is sold: a line says
//      what would have been, once. Only a candle that ended after the watch took the order up is
//      judged, and only within `CUT_FRESH_MS` of its end: one TWS gives late, or one that ended
//      while the bridge was not running, is let go. It acts only once the buy is over, while the
//      bracket's two exits stand as they were placed and nothing is being sold: an exit moved or
//      cancelled by hand makes the trade the operator's.
//
// When the bridge is stopped (Ctrl-C) it first puts back every take-profit that is out of the way
// for a trade not kept (`putBack`). If it dies without that, the stop still stands in TWS where it
// was (the first one, or a kept trade's) and the far take-profit with it, and a start on the same
// New York day takes the trade up as it finds it. A take-profit at any other price than those two
// was moved by hand, and the rule leaves that order alone.
//
// What it leaves alone: an order that was clicked, not placed by the automation — EXCEPT when
// `order.watchStop` is enabled (`watchClickStops: true`), in which case clicked orders with a
// working stop are monitored for rule 2 (stop rescue) alone, never take-profit, stop moves,
// runOverBand, or earlyCut; an exit the operator has cancelled in TWS (it chases only exits that
// exist); and anything while TWS is not connected. It works while orders are halted and after the
// automation's hour: getting out is never switched off. It needs a real-time quote for each
// position it watches (one stream per order); without one it cannot see the take-profit's or
// stop's price trade, and says so in the log.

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
/** A stop is put no nearer to the bid than this many percent under it: nearer, it would sell on the next tick. */
const STOP_ROOM_PCT = 1.0;
/** A trailing stop is moved only when it would go up by at least this many percent: every move is a message to TWS. */
const STOP_STEP_PCT = 1.0;
/** After the take-profit's first fill, how long TWS is given to say what became of the stop before the watch touches it. */
const HALF_SETTLE_MS = 700;
/** After a stop move that failed, how long before the next try. */
const MOVE_RETRY_MS = 15_000;
/** A stop of the wrong size is made to fit this soon after the last move (the bridge keeps changes to one order 300 ms apart). */
const FIT_GAP_MS = 500;
/**
 * A stop that was still working this long after the take-profit's last fill, and is gone later,
 * was cancelled by hand: TWS takes a bracket's stop away with the fill itself, not seconds after.
 */
const HAND_AFTER_MS = 3000;
/**
 * Refusals of a stop move after which the stop is left alone for good. "stop_gone" is not one:
 * whether a stop that is gone was cancelled by hand is `tend`'s to judge, with time to do it in.
 */
const MOVE_OFF_CODES = new Set(["not_auto", "unknown_order"]);
/** After this many stop moves in a row that TWS or the bridge refused, the watch stops trying for that order and says so. */
const MOVE_GIVE_UP = 5;
/** Failures that are the connection's, not a refusal: they do not count toward giving up. */
const MOVE_WAIT_CODES = new Set(["tws_down", "tws_offline", "tws_timeout", "no_position"]);
/** The cut's candles (`auto.earlyCut`): three minutes, whatever the band's are. */
const CUT_BAR_MS = CUT_BAR_SEC * 1000;
/** The band is read this long after a candle's end: TWS's history has a candle's last trades a moment after it closes. */
const BAND_LAG_MS = 3000;
/** After a candle read that failed, how long before the next try. */
const BAND_RETRY_MS = 10_000;
/** With no band read for this many of its candles, a take-profit that is out of the way goes back where it was placed. */
const BAND_LOST_BARS = 2;
/** After a take-profit move that failed, how long before the next try. */
const TARGET_RETRY_MS = 5000;
/** With no live bid for this long, a take-profit that is out of the way goes back: the watch could not see its price trade. */
const QUOTES_LOST_MS = 10_000;
/**
 * A kept trade's band is read once more this long after a read whose last finished candle was not
 * the one that had just ended (no trade in it, or TWS's history running behind).
 */
const BAND_AGAIN_MS = 20_000;
/** After this many take-profit moves in a row that TWS or the bridge refused, the rule leaves that order alone and says so. */
const TARGET_GIVE_UP = 3;
/**
 * `auto.earlyCut`, with the band on other candles than the cut's (so that each read of the cut's
 * is one more request): the most candle requests of the cut's own in any ten minutes, over all the
 * positions. The helper's requests in ten minutes with five positions: the band on 2-minute
 * candles 25 (a kept trade read twice a candle while TWS's history runs behind: up to 50), the
 * delta watch up to 20, the two candle savers up to 20 each while they have work. IB counts 60 in
 * ten minutes against a client for its small bars and slows the rest: the cut, which asks only
 * when a sign is possible, keeps to this; a candle past it is let go.
 */
const CUT_READS_PER_10_MIN = 10;
const TEN_MIN_MS = 600_000;
/**
 * `auto.earlyCut`: a candle is judged no later than this after its end. The read comes 3 s after
 * it, a second one 20 s later, a retry every 10 s: past this the close is old news, and the
 * research sold at the next minute's open or not at all.
 */
const CUT_FRESH_MS = 45_000;

/** What the watch needs of the bridge. */
export interface WatchHost {
  onOrderChanged: ((record: OrderRecord) => void) | null;
  onLinkUp: (() => void) | null;
  onLinkDown: (() => void) | null;
  allOrders(): OrderRecord[];
  contractFor(record: OrderRecord): Contract;
  /** `scope` "target": only the take-profit order's own shares; "all": everything the order holds. */
  autoSell(orderId: number, bid: number | null, scope: SellScope): Promise<SellData>;
  autoMoveStop(orderId: number, stop: number): Promise<StopMove>;
  /** `auto.runOverBand`: the take-profit order moved to `price` (out of the price's way, or back). */
  autoMoveTarget(orderId: number, price: number): Promise<TargetMove>;
  /** The stock's candles of `minutes` minutes (3 when not given) up to now, oldest first: for the band, and for the cut. */
  autoBandCandles(orderId: number, minutes?: number): Promise<Candle[]>;
  /** The stop order's own size as last sent or reported; null when not known. */
  stopQtyOf(record: OrderRecord): number | null;
  /** The bridge itself asked TWS to cancel the order's current stop (one TWS answered with an error). */
  stopCleanedUp(record: OrderRecord): boolean;
  /** The bridge took the order's stop out so that a sell could go alone: the order has no stop, and the sell goes on. */
  stopOutForASell(record: OrderRecord): boolean;
}

/** The quote streams of the connection to TWS (`TwsLink`). */
export interface QuoteSource {
  isReady(): boolean;
  /** How many times TWS has said it lost IB's servers (`TwsLink.serverOutages`); a source without it never has. */
  serverOutages?(): number;
  watchQuotes(contract: Contract, listener: QuoteListener): number;
  unwatchQuotes(requestId: number): void;
}

export interface ExitWatchOptions {
  auto: AutoConfig;
  /**
   * When true (`order.watchStop`), clicked orders holding shares with a working stop are watched
   * for stop rescue alone: never take-profit, never stop moves/trailing, never runOverBand or
   * earlyCut. Default false.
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
  /** One line for the console. */
  say?: (message: string) => void;
  /** How often an order with nothing due is looked at anyway (default 5 s): the quote stream's upkeep. */
  idleLookMs?: number;
}

/** A take-profit left open over the band (`auto.runOverBand`): what the watch knows and has done for one order. */
interface Run {
  /** The price the exits were measured from (the buy's trigger). */
  base: number;
  /** The take-profit's price as the bracket was placed, a kept trade's stop, and where the take-profit waits while the trade is open. */
  target: number;
  floor: number;
  ceiling: number;
  sinceMs: number;
  /**
   * The band as last read. `mark` counts the band's candles that had ended, with their lag, when
   * the read was asked for: a new read is due when the clock's count has passed it.
   */
  read: {
    mark: number;
    /** When the read was asked for (what "finished" is measured by) and when the answer came. */
    askedMs: number;
    atMs: number;
    band: BandReading | null;
    /** The band's candle is the one that had just ended when the read was asked for. */
    exact: boolean;
    /** This was the second read after the same candle's end (`BAND_AGAIN_MS`). */
    again: boolean;
  } | null;
  reading: boolean;
  readAfterMs: number;
  readErrorCode: string | null;
  /** A take-profit move is on its way; none before `moveAfterMs`. */
  moving: boolean;
  moveAfterMs: number;
  moveErrorCode: string | null;
  moveFailures: number;
  /** The rule leaves this order alone: its take-profit was moved by hand, or TWS refused the rule's moves. */
  off: boolean;
  /** Since when the take-profit has been out of the way (the watch's start, when it was found there). */
  openMs: number | null;
  /** Since when there has been no live bid while it was. */
  noBidSinceMs: number | null;
  /** When the first target traded with the take-profit out of its way: the trade is kept from then. */
  keptMs: number | null;
  /** The start of the last candle a kept trade was held against its band. */
  judgedT: number | null;
  /** A print at the target the bid did not bear out was written down (once). */
  printNoted: boolean;
}

/** The "never worked" cut (`auto.earlyCut`): what the watch knows of one order for it. */
interface Cut {
  /**
   * The trade's highest price is taken from the candle that holds this moment on. "fill": when
   * the watch took the order up, which is when the buy filled, for a buy the watch saw waiting
   * with TWS connected, and to IB's servers, from then to the fill. "placed": when the buy was
   * placed, for any other (a fill heard of after TWS was away, a position found at a start): what
   * the trade did before the watch saw it still counts, and so may a price from before the fill,
   * which can only make it read as worked.
   */
  fromMs: number;
  from: "fill" | "placed";
  /** When the watch took the order up: only a candle that ended after that is judged. */
  beganMs: number;
  /**
   * The trade's candles as last read. `mark` counts the 3-minute candles that had ended, with their
   * lag, when the read was asked for: a new read is due when the clock's count has passed it.
   */
  read: {
    mark: number;
    askedMs: number;
    reading: CutReading | null;
    /** The read held the candle that had just ended (or that candle is not one to judge: it ended before the watch began). */
    exact: boolean;
    /** This was the second read after the same candle's end (`BAND_AGAIN_MS`). */
    again: boolean;
  } | null;
  reading: boolean;
  readAfterMs: number;
  readErrorCode: string | null;
  /** The start of the last candle the trade was judged on. */
  judgedT: number | null;
  /** A candle whose sign was left alone was written down (its start). */
  leftT: number | null;
  /** The rule is over for this order: the trade worked, its sign was written down ("watch"), or its sell began. */
  over: boolean;
}

interface Watched {
  record: OrderRecord;
  streamId: number | null;
  /** When a stream was last asked for, and whether any price has come on the current one. */
  streamAskedMs: number | null;
  heard: boolean;
  silenceNoted: boolean;
  bid: number | null;
  bidAtMs: number;
  ask: number | null;
  last: number | null;
  /** What was seen and when; null until then. Once set it stays: the watch sells until the order holds nothing. */
  due: { state: "tp_crossed" | "stop_due" | "band_exit" | "cut"; sinceMs: number } | null;
  timer: NodeJS.Timeout | null;
  selling: boolean;
  lastSellMs: number | null;
  sells: number;
  lastErrorCode: string | null;
  /** Since when, and how many times in a row, a sell was refused because the account does not hold the shares. */
  noSharesSinceMs: number | null;
  noSharesCount: number;
  /**
   * The wait ended with nothing sent ("cleared") on the trade that is still the last one. That
   * same standing price must not start the wait over and over: for the stop it counts again only
   * once the bid has followed it down; for the take-profit, only a new trade does.
   */
  stopLetGo: boolean;
  takeProfitLetGo: boolean;
  /** The highest trade seen since the watch began: what sends the stop to the entry. Kept when a stream ends. */
  hi: number | null;
  /**
   * The highest bid seen since the watch began: what the stop trails. The bid and not the trade,
   * because one stray print far above the market would lift a trail for good, to a level over
   * the bid, and that would sell the position at once; a stray print does not move the bid.
   */
  hiBid: number | null;
  /** When the last stop move went out (or failed). */
  lastMoveMs: number | null;
  /** A stop move is on its way to TWS. */
  moving: boolean;
  /** No stop move before this time (the gap between two moves, or the wait after one that failed). */
  moveAfterMs: number;
  /** The stop is left alone altogether: it was cancelled by hand. */
  moveOff: boolean;
  /**
   * The watch has given up moving the stop: its moves were refused too often. No more stop orders
   * are tried; if no stop is working, the rule's own level still stands in for one.
   */
  gaveUp: boolean;
  /** Stop moves refused in a row. */
  moveFailures: number;
  lastMoveErrorCode: string | null;
  /** When the take-profit was first seen to have sold something. */
  halfSeenMs: number | null;
  /** When the stop was first seen gone. */
  stopGoneMs: number | null;
  /** When the stop was last seen working. */
  stopSeenMs: number | null;
  /** When the watch last placed a stop of its own for this order. */
  stopPlacedMs: number | null;
  /** How much the take-profit had sold at the last look, and when that last changed (null: not looked yet). */
  targetFilled: number | null;
  targetFillMs: number | null;
  /**
   * Where the rule's stop stands when no order could be put there: the bid was already at or
   * under it. A bid at or under this level is the stop being due, as a trade under the order's
   * price is.
   */
  level: number | null;
  /** The take-profit left open over the band; null when the rule is off or not for this order. */
  run: Run | null;
  /** The "never worked" cut; null when the rule is off or not for this order. */
  cut: Cut | null;
  /**
   * TWS's candles as last asked for, by their length in minutes: the count of candles that had
   * ended (with their lag) then, and the answer. The band and the cut read the same answer when
   * their candles are the same length, so one request serves both.
   */
  candles: Map<number, { mark: number; promise: Promise<Candle[]> }>;
}

function same(a: number | null, b: number): boolean {
  return a !== null && Math.abs(a - b) <= 1e-6;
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
  /** Orders the watch has given up on (a sell that cannot go through): not taken up again. */
  private readonly givenUp = new Set<number>();
  private closed = false;
  /** The bridge is stopping: no take-profit is moved out of the way any more. */
  private stopping = false;
  /** `keptInLog`'s answer, once read. */
  private keptLogged: Set<number> | null = null;
  /** The band's candles (`auto.runBandMinutes`). */
  private readonly bandMinutes: number;
  private readonly bandBarMs: number;
  /**
   * The band reads other candles than the cut's: a read of the cut's is then a request of its own,
   * asked only while a sign is possible and counted (`CUT_READS_PER_10_MIN`). With the band off, or
   * on 3-minute candles, the cut reads after every candle's end as it did before the band's candles
   * were a setting: there the band's own request serves it, or there is no band's to add to.
   */
  private readonly cutFrugal: boolean;
  /** When each of those reads of the last ten minutes was asked for. */
  private cutAsks: number[] = [];
  /** Since when this watch has seen TWS connected without a break; null while it is away. */
  private linkSinceMs: number | null = null;
  /**
   * `auto.earlyCut`: the automation's buys seen waiting with nothing filled, and how the connection
   * stood then. A fill that comes with the connection unchanged since was heard as it came.
   */
  private readonly seenWaiting = new Map<number, { linkSinceMs: number; outages: number }>();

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
    this.bandMinutes = this.auto.runBandMinutes;
    this.bandBarMs = this.bandMinutes * 60_000;
    this.cutFrugal = this.auto.runOverBand && this.bandBarMs !== CUT_BAR_MS;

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

  /**
   * Before the bridge stops (`auto.runOverBand`): every take-profit the rule has moved out of the
   * way goes back where it was placed, unless its trade is kept with the raised stop standing in
   * TWS (that one is safe as it is: its stop and its far take-profit stay). So no trade is left in
   * TWS without its take-profit, or with a kept trade's gain unprotected, while nobody watches it.
   * One it cannot put back (TWS not connected, or TWS refusing) is named, to be put back by hand.
   * Resolves with how many went back; never rejects.
   */
  async putBack(): Promise<number> {
    this.stopping = true;
    const moves: Array<Promise<number>> = [];
    for (const watch of this.watched.values()) {
      const run = watch.run;
      const { record } = watch;
      if (run === null || run.off || watch.due !== null || !this.atCeiling(watch) || this.keptStopStands(watch)) continue;
      const why = run.keptMs !== null ? "stopping, kept with no stop at its level yet" : "stopping";
      const byHand = (reason: string): void => {
        this.say(
          `auto order ${record.order_id} ${record.ticker}: its take-profit could NOT be put back before stopping (${reason}): ` +
            `it waits at ${formatPrice(run.ceiling)} in TWS; put it at ${formatPrice(run.target)} by hand`,
        );
      };
      if (!this.link.isReady()) {
        this.journal.write("auto_run_failed", { order_id: record.order_id, ticker: record.ticker, what: "back", why, take_profit: run.target, code: "tws_down", message: "TWS is not connected" });
        byHand("TWS is not connected");
        continue;
      }
      moves.push(
        this.bridge.autoMoveTarget(record.order_id, run.target).then(
          (moved) => {
            this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "back", why, take_profit: moved.take_profit, target: run.target });
            if (run.keptMs !== null) {
              run.keptMs = null;
              this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "not_kept", take_profit: moved.take_profit });
            }
            this.say(`auto order ${record.order_id} ${record.ticker}: its take-profit is back at ${formatPrice(moved.take_profit)} (the bridge is stopping)`);
            this.showRun(watch);
            return 1;
          },
          (err: unknown) => {
            const code = err instanceof BridgeError ? err.code : "internal";
            this.journal.write("auto_run_failed", { order_id: record.order_id, ticker: record.ticker, what: "back", why, take_profit: run.target, code, message: errorMessage(err) });
            byHand(errorMessage(err));
            return 0;
          },
        ),
      );
    }
    const done = await Promise.all(moves);
    return done.reduce((sum, one) => sum + one, 0);
  }

  /** The orders being watched now: for tests and the start-up line. */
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

  /**
   * An order changed. One of the automation's that holds shares is watched; with `watchClickStops`,
   * a clicked order holding shares with a working stop is watched for stop rescue alone. One that
   * holds none is let go.
   */
  private consider(record: OrderRecord): void {
    const isAuto = record.source === "auto";
    if (this.closed || (!isAuto && !(this.watchClickStops && record.source === "click"))) return;
    const id = record.order_id;
    const known = this.watched.get(id);
    if (record.held_qty <= 0) {
      if (known !== undefined) this.finish(known);
      else if (isAuto) this.noteWaiting(record);
      return;
    }
    if (this.givenUp.has(id)) return;
    if (known === undefined && !isAuto && !this.hasWorkingStop(record)) return;
    this.look(known ?? this.begin(record));
  }

  /** TWS is connected (again): every position of the automation is taken up, and its quotes asked for anew. */
  private resume(): void {
    if (this.closed) return;
    this.linkSinceMs = this.clock();
    for (const record of this.bridge.allOrders()) this.consider(record);
  }

  /** TWS is gone, and its quote streams with it. What was seen stays seen; nothing can be sold until it is back. */
  private pause(): void {
    this.linkSinceMs = null;
    for (const watch of this.watched.values()) {
      watch.streamId = null;
      watch.streamAskedMs = null;
      this.forgetQuotes(watch);
      if (watch.timer !== null) clearTimeout(watch.timer);
      watch.timer = null;
    }
  }

  /**
   * The prices of a stream that has ended say nothing about now. TWS sends the bid and the last
   * trade only when they change, so while a stream is open the last one heard is the current
   * one, however long ago it came; once the stream is gone, it is nobody's.
   */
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
      hi: null,
      hiBid: null,
      lastMoveMs: null,
      moving: false,
      moveAfterMs: 0,
      moveOff: false,
      gaveUp: false,
      moveFailures: 0,
      lastMoveErrorCode: null,
      halfSeenMs: null,
      stopGoneMs: null,
      stopSeenMs: null,
      stopPlacedMs: null,
      targetFilled: null,
      targetFillMs: null,
      level: null,
      run: this.runFor(record),
      cut: this.cutFor(record),
      candles: new Map(),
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
      ...(watch.run === null ? {} : { run: { target: watch.run.target, stop: watch.run.floor, ceiling: watch.run.ceiling, kept: watch.run.keptMs !== null } }),
      ...(watch.cut === null ? {} : { cut: { mode: this.auto.earlyCut, under_pct: this.auto.earlyCutUnderPct, up_pct: this.auto.earlyCutUpPct, from: watch.cut.from } }),
    });
    this.showRun(watch);
    return watch;
  }

  /**
   * The rule's prices for one order, when the rule is for it: a POP's position of the automation
   * whose take-profit is for all its shares. Taken up as it is found: a take-profit at the far
   * price with the stop at the kept trade's level is a trade that was kept before a restart.
   */
  private runFor(record: OrderRecord): Run | null {
    const { auto } = this;
    const { sent } = record;
    if (!auto.runOverBand || record.source !== "auto" || record.asked.stage === "back") return null;
    const target = sent.first_take_profit;
    if (target === null || !(target > 0)) return null;
    if (sent.take_profit_qty !== null && sent.take_profit_qty < sent.qty) return null;
    // The price the exits were measured from: the buy's trigger.
    const base = sent.trigger ?? target / (1 + auto.takeProfitPct / 100);
    const floor = roundDown(base * (1 + auto.runStopPct / 100));
    const ceiling = roundNearest(base * (1 + auto.runCeilingPct / 100));
    if (!(floor > 0) || !(floor < target) || !(ceiling > target)) return null;
    const now = this.clock();
    const out = same(sent.take_profit, ceiling);
    // Kept before a restart: the far take-profit with the stop already at the kept trade's level,
    // or with the day's log saying so (a trade kept with the bid too near that level for a stop
    // order to go there has its first stop still).
    const kept = out && ((sent.stop !== null && sent.stop >= floor - PRICE_EPS) || this.keptInLog().has(record.order_id));
    return {
      base,
      target,
      floor,
      ceiling,
      sinceMs: now,
      read: null,
      reading: false,
      readAfterMs: 0,
      readErrorCode: null,
      moving: false,
      moveAfterMs: 0,
      moveErrorCode: null,
      moveFailures: 0,
      off: false,
      openMs: out ? now : null,
      noBidSinceMs: null,
      keptMs: kept ? now : null,
      judgedT: null,
      printNoted: false,
    };
  }

  /** The orders the day's log says were kept (and not un-kept since): read once, at the first position taken up. */
  private keptInLog(): Set<number> {
    if (this.keptLogged !== null) return this.keptLogged;
    const kept = new Set<number>();
    try {
      for (const line of this.journal.readDay(nyDate(this.clock()))) {
        const id = line["order_id"];
        if (line["type"] !== "auto_run" || typeof id !== "number") continue;
        if (line["what"] === "kept") kept.add(id);
        else if (line["what"] === "not_kept") kept.delete(id);
      }
    } catch (err) {
      this.journal.write("internal_error", { where: "the exit watch, reading the day's log", message: errorMessage(err) });
    }
    this.keptLogged = kept;
    return kept;
  }

  /**
   * The cut's state for one order, when the rule is for it: a POP's position of the automation,
   * bought with a waiting buy over the market.
   */
  private cutFor(record: OrderRecord): Cut | null {
    if (this.auto.earlyCut === "off" || record.source !== "auto" || record.asked.stage === "back" || record.sent.trigger === null) return null;
    const placedMs = Date.parse(record.placed_at);
    if (!Number.isFinite(placedMs)) return null;
    const now = this.clock();
    // The buy was seen waiting, and the connection has not changed since: its fill was heard as it came.
    const seen = this.seenWaiting.get(record.order_id);
    this.seenWaiting.delete(record.order_id);
    const live = seen !== undefined && this.linkSinceMs !== null && seen.linkSinceMs === this.linkSinceMs && seen.outages === this.outages();
    return {
      fromMs: live ? now : placedMs,
      from: live ? "fill" : "placed",
      beganMs: now,
      read: null,
      reading: false,
      readAfterMs: 0,
      readErrorCode: null,
      judgedT: null,
      leftT: null,
      over: false,
    };
  }

  private outages(): number {
    return this.link.serverOutages?.() ?? 0;
  }

  /** A buy of the automation that holds nothing: while it waits, how the connection stands is written down, once (`seenWaiting`). */
  private noteWaiting(record: OrderRecord): void {
    const id = record.order_id;
    if (this.auto.earlyCut === "off") return;
    if (isDone(record.status)) {
      this.seenWaiting.delete(id);
      return;
    }
    if (record.filled_qty > 0 || this.seenWaiting.has(id) || this.linkSinceMs === null || !this.link.isReady()) return;
    this.seenWaiting.set(id, { linkSinceMs: this.linkSinceMs, outages: this.outages() });
  }

  /** The take-profit order stands at the far price by the rule's own move: working, with no sell on it. It may have sold part. */
  private atCeiling(watch: Watched): boolean {
    const run = watch.run;
    const { record } = watch;
    const leg = record.legs.take_profit;
    return run !== null && record.exit === null && leg !== null && !isDone(leg.status) && same(record.sent.take_profit, run.ceiling);
  }

  /** …and has sold nothing: out of the price's way, to be kept or put back. */
  private open(watch: Watched): boolean {
    return this.atCeiling(watch) && (watch.record.legs.take_profit?.filled_qty ?? 0) === 0;
  }

  /** A kept trade whose stop stands in TWS at the kept trade's level (or over it): it is safe there without the bridge. */
  private keptStopStands(watch: Watched): boolean {
    const run = watch.run;
    const { record } = watch;
    const leg = record.legs.stop;
    return run !== null && run.keptMs !== null && leg !== null && !isDone(leg.status) && record.sent.stop !== null && record.sent.stop >= run.floor - PRICE_EPS;
  }

  /** What the dashboard shows of the rule on this order (`OrderRecord.run`). */
  private showRun(watch: Watched): void {
    const run = watch.run;
    const { record } = watch;
    const state = run === null || run.off || !this.open(watch) ? null : run.keptMs !== null ? "kept" : "open";
    record.run = run === null || state === null ? null : { state, target: run.target, stop: run.floor };
  }

  /** The order holds nothing any more: the watch on it is over. */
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
        // TWS ended the stream: it is asked for again later. Until then only the stop's own fills are seen.
        watch.streamId = null;
        this.forgetQuotes(watch);
        this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "no_quotes", code, message, ...(record.source === "auto" ? {} : { source: record.source }) });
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
      if (watch.hiBid === null || price > watch.hiBid) watch.hiBid = price;
    } else if (field === "ask") {
      watch.ask = price;
    } else if (field === "last") {
      watch.last = price;
      if (watch.hi === null || price > watch.hi) watch.hi = price;
      // A new trade: whatever was let go on the one before is open again.
      watch.stopLetGo = false;
      watch.takeProfitLetGo = false;
      this.runPrint(watch, price);
    }
    this.look(watch);
  }

  // ------------------------------------------------------------ the rule

  // Only exits that exist are looked at: a take-profit or a stop the operator has cancelled in
  // TWS is theirs to have cancelled.

  /** The stop has sold part: it triggered for certain, and what is left is what its limit did not reach. */
  private stopSoldPart(watch: Watched): boolean {
    return (watch.record.legs.stop?.filled_qty ?? 0) > 0;
  }

  /** The stop is due: it has sold part, a trade printed at or under its price, or both bid and ask stand at or under it. */
  private stopDue(watch: Watched): boolean {
    const { record, last, bid, ask } = watch;
    const stop = record.sent.stop;
    const leg = record.legs.stop;
    // The rule's own level, where no order could be put (`tend`): the bid at or under it.
    if (watch.level !== null && bid !== null && bid <= watch.level + PRICE_EPS) return true;
    if (stop === null || leg === null) return false;
    if (leg.filled_qty > 0) return true;
    if (isDone(leg.status)) return false;
    // Both bid and ask at or under the stop: the whole market is below the stop (catches extended-hours
    // odd-lot drops or fresh streams where consolidated `last` has not updated there yet).
    if (bid !== null && ask !== null && bid <= stop + PRICE_EPS && ask <= stop + PRICE_EPS) return true;
    if (last === null || last > stop + PRICE_EPS) return false;
    // That print was let go once, because the bid stood above the stop: it counts again only now
    // that the bid has come down to the stop too. (Trades that go on at the same price bring no
    // new "last" from TWS, so waiting for a new one alone could wait for ever.)
    return !watch.stopLetGo || (bid !== null && bid <= stop + PRICE_EPS);
  }

  /**
   * The take-profit was passed over: its price has traded while it is still working, and no sell
   * has begun (a sell moves the take-profit under the market: its price trading then means nothing).
   */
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

  /**
   * The wait is over and a sell is about to go out: is there still reason to? One print started
   * the wait, and one print can be a stray one, or the price can have come back. This is asked
   * before every sell of the watch, and answers one of:
   *
   * - "sell": go on.
   * - "wait": nothing now, look again soon (a sell that is already out stays where it is).
   * - "clear": nothing was sent yet and the reason is gone: the order is left to its own exits,
   *   as if nothing had been seen. A later print starts it afresh.
   *
   * The stop: once a sell is out it goes on until the order holds nothing ("as soon as possible":
   * no price it will not sell at). Before the first, the bid decides: at or under the stop's
   * price the market is where the stop said to get out; above it the print that started the wait
   * did not hold (and if TWS's own stop did trigger on it, that order has sold by now).
   *
   * The take-profit: it is a take-profit, so it never sells under what the shares cost. With the
   * bid at or under the buy's average price nothing is sent; the stop is what answers a price
   * down there.
   */
  private verdict(watch: Watched): "sell" | "wait" | "clear" {
    const { record } = watch;
    const due = watch.due;
    if (due === null) return "wait";
    // A kept trade whose candle closed under the band, and a trade that never worked whose candle
    // closed under the cut's level, are sold, whatever the price does next.
    if (due.state === "band_exit" || due.state === "cut") return "sell";
    // The stream's last word on the bid: current while the stream is open, forgotten when it ends.
    const bid = watch.bid;
    if (due.state === "stop_due") {
      // The stop was taken out for this sell (one sell order at a time): there is no stop to go
      // back to, so the sell goes on as if one were out, whatever the bid does and whether or not
      // the first message got through.
      if (watch.sells > 0 || this.stopSoldPart(watch) || this.bridge.stopOutForASell(record)) return "sell";
      const leg = record.legs.stop;
      const working = record.sent.stop !== null && leg !== null && !isDone(leg.status);
      // The stop was cancelled (by hand, or with a Sell of the operator's) while the watch waited,
      // and the rule has no level of its own standing: nothing to chase.
      if (!working && watch.level === null) return "clear";
      // Where the stop stands: the order's price, or the rule's level where no order could be put.
      const stop = Math.max(working ? (record.sent.stop ?? 0) : 0, watch.level ?? 0);
      if (bid !== null) return bid <= stop + PRICE_EPS ? "sell" : "clear";
      // No live bid to go by: the last trade is all there is.
      if (watch.last !== null) return watch.last <= stop + PRICE_EPS ? "sell" : "clear";
      // No price at all: the stream has just been opened (TWS was away and is back), or there is
      // none. That is not the reason being gone. What was seen stays seen until a price says otherwise.
      return "wait";
    }
    const cost = record.avg_fill_price;
    if (watch.sells === 0) {
      // The take-profit filled part or was cancelled, or the operator began a Sell: theirs now.
      const leg = record.legs.take_profit;
      if (leg === null || isDone(leg.status) || record.exit !== null) return "clear";
    }
    // Without a live bid or a cost there is nothing to hold the bid against: not yet.
    if (bid === null || cost === null) return "wait";
    if (bid > cost + PRICE_EPS) return "sell";
    return watch.sells === 0 ? "clear" : "wait";
  }

  /** Looks at one order: after a price, after a change to it, and when its timer runs out. */
  private look(watch: Watched): void {
    if (this.closed) return;
    const { record } = watch;
    if (this.watched.get(record.order_id) !== watch) return;
    if (record.held_qty <= 0) {
      this.finish(watch);
      return;
    }
    // For clicked orders (`order.watchStop`), stop watching and free the quote stream if the
    // operator cancelled the stop by hand while nothing is due/selling.
    if (
      record.source !== "auto" &&
      watch.due === null &&
      !watch.selling &&
      !this.hasWorkingStop(record) &&
      !this.bridge.stopOutForASell(record)
    ) {
      this.finish(watch);
      return;
    }
    const now = this.clock();
    this.openStream(watch, now);
    if (!watch.silenceNoted && !watch.heard && watch.streamId !== null && watch.streamAskedMs !== null && now - watch.streamAskedMs >= STREAM_SILENT_MS) {
      watch.silenceNoted = true;
      this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "quotes_silent", ms: now - watch.streamAskedMs, ...(record.source === "auto" ? {} : { source: record.source }) });
      this.say(
        `${this.orderLabel(record)}: no live price from TWS yet; ` +
          `${record.source === "auto" ? "the take-profit" : "the stop"} cannot be watched without one`,
      );
    }

    // The take-profit that was passed over has sold now (by itself, or through the watch's sell):
    // that chase is over. What the order still holds is the stop's, which is tended below.
    if (watch.due?.state === "tp_crossed") {
      const leg = record.legs.take_profit;
      if (leg === null || isDone(leg.status)) {
        // "target_gone": it ended without selling (cancelled in TWS): nothing left to chase either.
        const what = (leg?.filled_qty ?? 0) > 0 ? "target_sold" : "target_gone";
        this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what, sells: watch.sells, held: record.held_qty });
        watch.due = null;
        watch.sells = 0;
        watch.lastSellMs = null;
        record.watch = null;
      }
    }
    // The stop of a position that is doing well: to the entry, to fit what is left, trailing.
    // `soon`: it wants to look again in so many ms (TWS is settling, or a move must wait its turn).
    // It goes on while a passed-over take-profit is being chased: that chase can last (it does not
    // sell under cost), and the stop beside it must still fit what is held.
    // The take-profit left open over the band (`auto.runOverBand`) comes first: it may keep the
    // trade, which is what sends the stop up below, or find a kept trade's candle closed under the band.
    const runSoon = this.tendRun(watch, now);
    // The "never worked" cut (`auto.earlyCut`) next: it reads the same candles, and may find the trade's to be sold.
    const cutSoon = this.tendCut(watch, now);
    const stopSoon = watch.due === null || watch.due.state === "tp_crossed" ? this.tend(watch, now) : null;
    const soons = [runSoon, cutSoon, stopSoon].filter((ms): ms is number => ms !== null);
    const soon = soons.length === 0 ? null : Math.min(...soons);

    // The stop being due outranks the take-profit having been passed: a price that came all the
    // way back down is the stop's business, and the stop sells at any price where the take-profit
    // does not sell under cost. A band exit and a cut are not outranked: they sell everything at any price already.
    const state: "tp_crossed" | "stop_due" | null =
      watch.due?.state !== "stop_due" && watch.due?.state !== "band_exit" && watch.due?.state !== "cut" && this.stopDue(watch)
        ? "stop_due"
        : watch.due === null && this.takeProfitPassed(watch)
          ? "tp_crossed"
          : null;
    if (state !== null) {
      // The stop taking over from a take-profit chase starts its own count: what that chase sent
      // is not the stop's first sell, and the stop's first sell asks the bid.
      if (watch.due !== null) {
        watch.sells = 0;
        watch.lastSellMs = null;
      }
      watch.due = { state, sinceMs: now };
      record.watch = { state, since: new Date(now).toISOString(), sells: watch.sells, last_error: null };
      const level = state === "tp_crossed" ? record.sent.take_profit : Math.max(record.sent.stop ?? 0, watch.level ?? 0) || null;
      this.journal.write("auto_watch", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: state,
        level,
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
          : `${this.orderLabel(record)}: the stop ${level === null ? "" : formatPrice(level)} is due${seen} and has not sold everything`,
      );
    }

    if (watch.due === null) {
      // A stop move on its way looks again itself when it is done.
      if (!watch.moving) this.lookAgainIn(watch, soon === null ? this.idleLookMs : Math.min(this.idleLookMs, soon));
      return;
    }
    const grace =
      watch.due.state === "tp_crossed"
        ? this.auto.tpGraceMs
        : watch.due.state === "band_exit" || watch.due.state === "cut"
          ? 0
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
      // Nothing was sent, and the reason for sending is gone.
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
          : !this.hasWorkingStop(record) && watch.level === null
            ? `${this.orderLabel(record)}: nothing sold: the stop is no longer working`
            : `${this.orderLabel(record)}: nothing sold: the bid is back above the stop`,
      );
      // The trade that started it is let go: standing there as the last one, it must not start
      // the wait over (see `stopLetGo`).
      if (watch.due.state === "stop_due") watch.stopLetGo = true;
      else watch.takeProfitLetGo = true;
      watch.due = null;
      watch.level = null;
      record.watch = null;
      if (record.source !== "auto" && !this.hasWorkingStop(record) && !this.bridge.stopOutForASell(record)) {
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
      // Nothing waits for this promise: whatever it throws is said and logged here, and the order
      // is looked at again all the same (a sell ends by looking again itself; this is for the
      // case that it could not).
      this.sell(watch).catch((err: unknown) => {
        this.journal.write("internal_error", { where: "the exit watch", message: errorMessage(err) });
        console.error("tws-bridge: error in the exit watch:", err);
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, this.auto.resellMs);
      });
      return;
    }
    // While a sell is on its way, or TWS is away, it is looked at again soon.
    this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
  }

  // ------------------------------------------------------- tending the stop

  /**
   * Where the stop of this order should stand now, and a move of it when that is worth a message.
   * Nothing is sold here. It runs while nothing is due, the buy is over, no sell is working and
   * the stop has not begun to sell.
   */
  private tend(watch: Watched, now: number): number | null {
    const { auto } = this;
    const { record } = watch;
    if (record.source !== "auto") return null;
    // A trade kept past its take-profit (`auto.runOverBand`) has its stop held at the rule's level.
    const keptAt = watch.run !== null && watch.run.keptMs !== null && !watch.run.off ? watch.run.floor : null;
    const tended = auto.stopToEntryAtPct > 0 || auto.takeProfitPortion < 1 || keptAt !== null;
    if (!tended || watch.moveOff || watch.moving || watch.selling || !this.link.isReady()) return null;
    const cost = record.avg_fill_price;
    if (cost === null || !(cost > 0)) return null;
    if (!(isDone(record.status) || record.filled_qty >= record.sent.qty)) return null;
    // A sell order for everything held has taken the stop's place. A sell through the take-profit
    // order has not: that order is for its own shares, and the stop beside it is still tended.
    if (record.exit !== null && !isDone(record.exit.status) && record.exit.via !== "take_profit") return null;
    const stopLeg = record.legs.stop;
    if (stopLeg !== null && stopLeg.filled_qty > 0) return null;
    const stopWorking = record.sent.stop !== null && stopLeg !== null && !isDone(stopLeg.status);
    const targetFilled = record.legs.take_profit?.filled_qty ?? 0;
    const targetSold = targetFilled > 0;
    if (targetFilled !== watch.targetFilled) {
      watch.targetFilled = targetFilled;
      watch.targetFillMs = now;
    }
    if (stopWorking) {
      // A stop that is being cancelled is not one seen working: the time it waits for TWS's
      // answer must not count as time it stood.
      if (stopLeg.status !== "PendingCancel") watch.stopSeenMs = now;
      watch.stopGoneMs = null;
    } else {
      // The stop is gone. TWS takes a bracket's stop away with a fill of its take-profit, at once;
      // the bridge takes a stop of the watch's own away when TWS answered it with an error; a
      // move of the watch's that TWS answers "no such order" marks it not working ("Inactive");
      // TWS may refuse a stop of the watch's own just after it was placed. A stop that goes in
      // any other way was cancelled by hand, and an exit cancelled by hand is left alone for
      // good. So: with nothing sold by the take-profit it is "by hand" once the settle time has
      // passed with still nothing sold (TWS's word that the stop is gone can arrive a moment
      // before its word of the fill that took it). With something sold it is "by hand" when TWS
      // says it was cancelled, the bridge did not ask for that, and it was still seen working
      // well after the last thing that could have taken it (the take-profit's last fill; for a
      // stop of the watch's own, its placing).
      watch.stopGoneMs ??= now;
      const since = Math.max(watch.targetFillMs ?? 0, watch.stopPlacedMs ?? 0);
      const byHand = targetSold
        ? stopLeg?.status !== "Inactive" &&
          !this.bridge.stopCleanedUp(record) &&
          watch.stopSeenMs !== null &&
          watch.stopSeenMs - since > HAND_AFTER_MS
        : now - watch.stopGoneMs >= HALF_SETTLE_MS;
      if (byHand) {
        watch.moveOff = true;
        watch.level = null;
        this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "stop_by_hand", held: record.held_qty });
        this.say(`auto order ${record.order_id} ${record.ticker}: its stop was cancelled by hand: the watch leaves the stop alone from here`);
        return null;
      }
      if (!targetSold) return HALF_SETTLE_MS - (now - watch.stopGoneMs);
    }

    // Where the stop should stand: never under where it stood last (also when that order is gone).
    // The gain is the highest bid's, as the trail's is: a stray print does not move a stop.
    const base = record.sent.stop ?? 0;
    let want = base;
    let why: "to_entry" | "trail" | "fit" | "run" = "fit";
    const gained = watch.hiBid === null ? 0 : (watch.hiBid / cost - 1) * 100;
    // To the cost: once the price has gained enough, and in any case once the take-profit has sold
    // (what is left of a trade that reached its target does not go back under what it cost).
    if (((auto.stopToEntryAtPct > 0 && gained >= auto.stopToEntryAtPct) || targetSold) && cost > want) {
      want = cost;
      why = "to_entry";
    }
    // a BK's own trail when `auto.backTrailSteps` has steps (an order of the automation for a BACK)
    const trail = trailPctFor(auto, record.source === "auto" && record.asked.stage === "back", gained);
    if (targetSold && trail > 0 && watch.hiBid !== null && watch.hiBid * (1 - trail / 100) > want) {
      want = watch.hiBid * (1 - trail / 100);
      why = "trail";
    }
    if (keptAt !== null && keptAt > want) {
      want = keptAt;
      why = "run";
    }
    want = roundDown(want);
    if (!(want > 0)) return null;

    // While no stop order is working (TWS took it with the take-profit's fill and the new one is
    // not in yet, or could not be placed), the rule's own level stands in for it: a bid at or
    // under it is the stop being due (`stopDue`), and what is held is sold at the bid. This comes
    // before every wait below, so there is no moment with neither an order nor a level.
    if (!stopWorking && watch.bid !== null && watch.bid <= want + PRICE_EPS) {
      watch.level = want;
      return null;
    }
    // The watch has given up moving this order's stop (TWS refused it too often). The level above
    // still stands in for a stop that is not there; no more orders are tried.
    if (watch.gaveUp) return null;
    if (targetSold) {
      watch.halfSeenMs ??= now;
      // TWS has a moment to say what became of the stop when the take-profit filled.
      if (now - watch.halfSeenMs < HALF_SETTLE_MS) return HALF_SETTLE_MS - (now - watch.halfSeenMs);
    }

    // Is a move worth a message? The stop is gone (after the take-profit sold), it is not known
    // to be the size of what is held, or it would go up: to the entry in one move, trailing by a
    // step. A size that is not known (after a restart TWS reports the size of every order it
    // still has, within the settle time: one it did not report may be gone) is asked of TWS by
    // the move itself: it takes the change, or says it has no such order.
    const knownQty = this.bridge.stopQtyOf(record);
    const wrongSize = stopWorking && targetSold && knownQty !== record.held_qty;
    const up = want > base + PRICE_EPS && (why !== "trail" || want >= base * (1 + STOP_STEP_PCT / 100));
    if (stopWorking && !wrongSize && !up) return null;
    // Two moves are kept apart, and a move that failed waits longer. A stop of the wrong size, or
    // no stop at all, does not wait out a failure: only a short gap since the last try.
    const urgent = wrongSize || !stopWorking;
    const sinceLast = (watch.lastMoveMs ?? Number.NEGATIVE_INFINITY) + (wrongSize ? FIT_GAP_MS : auto.resellMs);
    const notBefore = urgent ? Math.min(watch.moveAfterMs, sinceLast) : watch.moveAfterMs;
    if (now < notBefore) return notBefore - now;

    // A stop at or over the bid would sell at once: no order goes there.
    const ref = watch.bid ?? watch.last;
    if (ref === null) {
      // No price to hold the place against (no live quotes for this stock). The size and the
      // presence of a stop do not need one: it is made to fit, or put back, where it stood.
      if (!wrongSize && stopWorking) return null;
      want = roundDown(base);
      why = "fit";
      if (!(want > 0)) return null;
    }
    const ceiling = ref === null ? Number.POSITIVE_INFINITY : ref * (1 - STOP_ROOM_PCT / 100);
    if (want >= ceiling) {
      const hit = watch.bid !== null && watch.bid <= want + PRICE_EPS;
      // The bid is already at or under where the stop should stand, and no order of TWS's stands
      // there to act on it: the rule's stop is hit. That is the stop being due (`stopDue`), and
      // what is held is sold at the bid by that rule.
      if (hit && (!stopWorking || want > base + PRICE_EPS)) {
        watch.level = want;
        return null;
      }
      if (!stopWorking) {
        // No stop at all, and the place it should have is too near the bid: as near as there is room for.
        want = roundDown(Math.min(want, ceiling));
        if (!(want > 0)) return null;
      } else if (wrongSize) {
        // Too near to raise: it is still made to fit what is held, where it stands.
        want = base;
        why = "fit";
      } else {
        // Too near to raise and not hit: asked again with the next price.
        return null;
      }
    }

    watch.moving = true;
    watch.lastMoveMs = now;
    // With no stop working, this move places one.
    if (!stopWorking) watch.stopPlacedMs = now;
    const hi = watch.hi;
    const hiBid = watch.hiBid;
    this.bridge
      .autoMoveStop(record.order_id, want)
      .then((moved) => {
        watch.level = null;
        watch.lastMoveErrorCode = null;
        watch.moveFailures = 0;
        watch.moveAfterMs = this.clock() + this.auto.resellMs;
        this.journal.write("auto_stop", {
          order_id: record.order_id,
          ticker: record.ticker,
          why,
          stop: moved.stop,
          stop_limit: moved.stop_limit,
          qty: moved.qty,
          via: moved.via,
          leg_order_id: moved.leg_order_id,
          cost,
          hi,
          hi_bid: hiBid,
        });
      })
      .catch((err: unknown) => {
        const code = err instanceof BridgeError ? err.code : "internal";
        // "no_change": the stop is there already. "too_soon" / "busy": asked again shortly.
        const soon = code === "no_change" || code === "too_soon" || code === "busy";
        watch.moveAfterMs = this.clock() + (soon ? this.auto.resellMs : MOVE_RETRY_MS);
        if (code === "no_change") return;
        if (MOVE_OFF_CODES.has(code)) watch.moveOff = true;
        if (code !== watch.lastMoveErrorCode) {
          const message = errorMessage(err);
          this.journal.write("auto_stop_failed", { order_id: record.order_id, ticker: record.ticker, why, stop: want, code, message });
          if (!soon) this.say(`auto order ${record.order_id} ${record.ticker}: the stop was not moved: ${message}`);
        }
        watch.lastMoveErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
        // The same thing refused again and again is not going to be taken: the watch stops asking,
        // and says so where it will be seen. A connection that is away, or slow, is not a refusal.
        if (!soon && !MOVE_WAIT_CODES.has(code)) watch.moveFailures += 1;
        if (watch.moveFailures >= MOVE_GIVE_UP && !watch.gaveUp) {
          watch.gaveUp = true;
          const note = `the exit watch could not set this order's stop (${errorMessage(err)}): look at it in TWS`;
          record.note = note;
          this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "stop_gave_up", code, tries: watch.moveFailures, note });
          this.say(`auto order ${record.order_id} ${record.ticker}: ${note}`);
        }
      })
      .finally(() => {
        watch.moving = false;
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
      });
    return null;
  }

  // ------------------------------------------- the take-profit left open over the band

  /**
   * A trade printed at the first target, or over it, while the take-profit is out of its way: the
   * trade is kept from here, when the bid bears the print out (it stands at or over where the kept
   * trade's stop goes). One print far over a market that is not there keeps nothing.
   */
  private runPrint(watch: Watched, price: number): void {
    const run = watch.run;
    if (run === null || run.off || run.keptMs !== null || watch.due !== null || price < run.target - PRICE_EPS || !this.open(watch)) return;
    const { record } = watch;
    const bid = watch.bid;
    if (bid === null || bid < run.floor - PRICE_EPS) {
      if (!run.printNoted) {
        run.printNoted = true;
        this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "print_ignored", last: price, bid, target: run.target, stop: run.floor });
      }
      return;
    }
    run.keptMs = this.clock();
    this.journal.write("auto_run", {
      order_id: record.order_id,
      ticker: record.ticker,
      what: "kept",
      last: price,
      bid,
      target: run.target,
      stop: run.floor,
      upper: run.read?.band?.upper ?? null,
    });
    this.say(
      `auto order ${record.order_id} ${record.ticker}: ${formatPrice(run.target)} traded over the band (last ${formatPrice(price)}): the trade is kept, ` +
        `its stop goes to ${formatPrice(run.floor)}, and it is sold when a ${this.bandMinutes}-minute candle closes under the band's upper line`,
    );
    this.showRun(watch);
  }

  /**
   * The rule of `auto.runOverBand` for one order, at every look: the band read after each candle's
   * end, the take-profit moved out of the price's way or back, and a kept trade held against its
   * band. Returns in how many ms it wants to look again (the next candle's end); null when the rule
   * is not for this order.
   */
  private tendRun(watch: Watched, now: number): number | null {
    const run = watch.run;
    if (run === null || run.off) return null;
    const { record } = watch;
    const leg = record.legs.take_profit;
    const takeProfit = record.sent.take_profit;
    this.showRun(watch);
    // Only a take-profit that is working, with no sell on it, is the rule's.
    if (watch.due !== null || record.exit !== null || leg === null || takeProfit === null || isDone(leg.status)) return null;
    if (leg.status === "PendingCancel" || !this.link.isReady()) return null;
    if (leg.filled_qty > 0) {
      // It has begun to sell. At its first price that is the plain exit at work, and a kept trade's
      // far take-profit selling is the trade's best end. But one that was on its way out while its
      // first shares filled must not leave the rest waiting at the far price: back where it was placed.
      if (run.keptMs === null && same(takeProfit, run.ceiling) && !run.moving && !watch.selling && !this.stopping) {
        if (now < run.moveAfterMs) return run.moveAfterMs - now;
        this.moveTarget(watch, run, run.target, null, "the take-profit had begun to sell");
      }
      return null;
    }

    // The band, once after each candle's end, and never in the first moments after one (a first
    // read waits them out too): TWS's history has a candle's last trades a moment after it closes.
    // A kept trade's is read once more a little later when the answer did not hold the candle
    // that had just ended (TWS's history can run behind).
    const bar = this.bandBarMs;
    const mark = Math.floor((now - BAND_LAG_MS) / bar);
    const sinceEnd = now - Math.floor(now / bar) * bar;
    let soon = (mark + 1) * bar + BAND_LAG_MS - now;
    const last = run.read;
    const unsure = last !== null && last.mark === mark && !last.exact && !last.again && run.keptMs !== null;
    const again = unsure && now - last.askedMs >= BAND_AGAIN_MS;
    if (unsure && !again) soon = Math.min(soon, BAND_AGAIN_MS - (now - last.askedMs));
    if ((last === null || last.mark < mark || again) && sinceEnd >= BAND_LAG_MS && !run.reading) {
      if (now >= run.readAfterMs) this.readBand(watch, run, mark, now, again);
      else soon = Math.min(soon, run.readAfterMs - now);
    }
    if (run.moving || watch.moving || watch.selling || this.stopping) return soon;
    if (!(isDone(record.status) || record.filled_qty >= record.sent.qty)) return soon;
    // The stop is due: that is the stop's business, below, and nothing of this rule's comes before its sell.
    if (this.stopDue(watch)) return soon;

    const atTarget = same(takeProfit, run.target);
    const isOpen = same(takeProfit, run.ceiling);
    if (!atTarget && !isOpen) {
      // Neither of the rule's two prices: it was moved by hand, and is left where it was put.
      run.off = true;
      this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "by_hand", take_profit: takeProfit, target: run.target });
      this.say(`auto order ${record.order_id} ${record.ticker}: its take-profit was moved by hand (${formatPrice(takeProfit)}): the watch leaves it there`);
      this.showRun(watch);
      return null;
    }

    const read = run.read;
    if (run.keptMs !== null && atTarget) {
      // TWS did not take the move that put the take-profit out of the way: it stands at its first
      // price after all, where it sells as it always did. Not a kept trade.
      run.keptMs = null;
      this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "not_kept", take_profit: takeProfit });
    }
    if (run.keptMs !== null) {
      // A kept trade: each candle that finished after it was kept is held against its own band, once.
      const band = read?.band ?? null;
      if (isOpen && band !== null && band.t !== run.judgedT && band.t * 1000 + bar > run.keptMs) {
        run.judgedT = band.t;
        if (band.close < band.upper - PRICE_EPS) {
          watch.due = { state: "band_exit", sinceMs: now };
          watch.sells = 0;
          watch.lastSellMs = null;
          record.watch = { state: "band_exit", since: new Date(now).toISOString(), sells: 0, last_error: null };
          this.journal.write("auto_watch", {
            order_id: record.order_id,
            ticker: record.ticker,
            what: "band_exit",
            candle: new Date(band.t * 1000).toISOString(),
            close: band.close,
            upper: band.upper,
            basis: band.basis,
            last: watch.last,
            bid: watch.bid,
            held: record.held_qty,
          });
          this.say(
            `auto order ${record.order_id} ${record.ticker}: the ${this.bandMinutes}-minute candle closed at ${formatPrice(band.close)}, under the band's upper line ` +
              `${formatPrice(band.upper)}: the kept trade is sold`,
          );
        }
      }
      return soon;
    }

    // Not kept (yet): is the take-profit's price over the band as the last finished candle left it?
    const known = read !== null && mark - read.mark <= 1;
    const band = known ? read.band : null;
    const over = band !== null && run.target > band.upper + PRICE_EPS;
    const stopLeg = record.legs.stop;
    const stopStands = record.sent.stop !== null && stopLeg !== null && !isDone(stopLeg.status) && stopLeg.filled_qty === 0 && !watch.moveOff;
    const bid = watch.bid;
    let to: number | null = null;
    let why: string | null = null;
    if (atTarget && over && stopStands) {
      // Out of the price's way, once the bid has come up to where a kept trade's stop will stand
      // (a trade that never gets that far never has its take-profit touched) and while the price
      // is still under the take-profit: with the price there already the take-profit is filling,
      // and without a live bid the watch could not see the price get there.
      const reached = bid !== null && bid >= run.floor - PRICE_EPS;
      const under = bid !== null && bid < run.target - PRICE_EPS && (watch.last === null || watch.last < run.target - PRICE_EPS);
      if (reached && under) to = run.ceiling;
    } else if (isOpen) {
      // Back where it was placed: the band is at or over that price again, there is no band to
      // read, the stop the rule stands on is gone, the gain is (the bid is back at the price the
      // exits were measured from), or the watch can no longer see the price get there: no live bid
      // for a while, or a candle since shows the price was there and the trade was not kept.
      const bandGone = known ? !over : now - (read?.atMs ?? run.sinceMs) > BAND_LOST_BARS * bar;
      const gainGone = bid !== null && bid <= run.base + PRICE_EPS;
      if (bid === null) run.noBidSinceMs ??= now;
      else run.noBidSinceMs = null;
      const quotesGone = run.noBidSinceMs !== null && now - run.noBidSinceMs >= QUOTES_LOST_MS;
      const missed = band !== null && run.openMs !== null && band.t * 1000 >= run.openMs && band.high >= run.target - PRICE_EPS;
      if (!stopStands) why = "its stop is gone";
      else if (bandGone) why = known ? "the band is at or over it" : "no band to read";
      else if (gainGone) why = "the gain is gone";
      else if (quotesGone) why = "no live bid";
      else if (missed) why = "its price traded and the trade was not kept";
      if (why !== null) to = run.target;
    }
    if (to === null) {
      // No move wanted: a live bid, where there is one, is all that can be said of the quotes.
      if (!isOpen) run.noBidSinceMs = null;
      return soon;
    }
    if (now < run.moveAfterMs) return Math.min(soon, run.moveAfterMs - now);
    this.moveTarget(watch, run, to, band, why);
    return soon;
  }

  /** One read of the stock's candles of the band's length, and the band on the last finished one. Looks again when it is in. */
  private readBand(watch: Watched, run: Run, mark: number, askedMs: number, again: boolean): void {
    const { record } = watch;
    run.reading = true;
    const bar = this.bandBarMs;
    ((again ? null : this.candlesHad(watch, this.bandMinutes, mark)) ?? this.candlesAsked(watch, this.bandMinutes, mark))
      .then((candles) => {
        // A candle is finished when it had ended as the read was asked for: one that ended while
        // the answer was on its way may be in it without its last trades.
        const band = bandAt(candles, askedMs, bar / 1000);
        const justEnded = (Math.floor(askedMs / bar) - 1) * bar;
        run.read = { mark, askedMs, atMs: this.clock(), band, exact: band !== null && band.t * 1000 === justEnded, again };
        run.readErrorCode = null;
        this.journal.write("auto_band", {
          order_id: record.order_id,
          ticker: record.ticker,
          minutes: this.bandMinutes,
          candles: candles.length,
          candle: band === null ? null : new Date(band.t * 1000).toISOString(),
          high: band?.high ?? null,
          close: band?.close ?? null,
          basis: band?.basis ?? null,
          upper: band?.upper ?? null,
          target: run.target,
          over: band === null ? null : run.target > band.upper + PRICE_EPS,
          kept: run.keptMs !== null,
          ...(again ? { again: true } : {}),
        });
      })
      .catch((err: unknown) => {
        const code = err instanceof BridgeError ? err.code : "internal";
        run.readAfterMs = this.clock() + BAND_RETRY_MS;
        if (code !== run.readErrorCode) {
          this.journal.write("auto_band_failed", { order_id: record.order_id, ticker: record.ticker, code, message: errorMessage(err) });
        }
        // Worth a line in the window only while the rule has done something for this order.
        if (code !== run.readErrorCode && record.run !== null) {
          this.say(
            `auto order ${record.order_id} ${record.ticker}: no candles from TWS for the band (${errorMessage(err)})` +
              (run.keptMs !== null ? ": the kept trade stays on its stop until there are" : ""),
          );
        }
        run.readErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
      })
      .finally(() => {
        run.reading = false;
        // (through the timer, which answers for whatever the look throws)
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, 1);
      });
  }

  /** One move of the take-profit order: out of the price's way (`to` the far price) or back where it was placed. */
  private moveTarget(watch: Watched, run: Run, to: number, band: BandReading | null, why: string | null = null): void {
    const { record } = watch;
    const what = to === run.ceiling ? "open" : "back";
    run.moving = true;
    this.bridge
      .autoMoveTarget(record.order_id, to)
      .then((moved) => {
        run.moveErrorCode = null;
        run.moveFailures = 0;
        run.moveAfterMs = this.clock() + this.auto.resellMs;
        run.openMs = what === "open" ? this.clock() : null;
        run.noBidSinceMs = null;
        this.journal.write("auto_run", {
          order_id: record.order_id,
          ticker: record.ticker,
          what,
          ...(why === null ? {} : { why }),
          take_profit: moved.take_profit,
          target: run.target,
          upper: band?.upper ?? null,
          candle: band === null ? null : new Date(band.t * 1000).toISOString(),
          bid: watch.bid,
          last: watch.last,
        });
        this.say(
          what === "open"
            ? `auto order ${record.order_id} ${record.ticker}: its take-profit ${formatPrice(run.target)} stands over the band's upper line ` +
                `${band === null ? "" : formatPrice(band.upper)}: left open (the order waits at ${formatPrice(moved.take_profit)})`
            : `auto order ${record.order_id} ${record.ticker}: its take-profit is back at ${formatPrice(moved.take_profit)}` +
                (why === null ? "" : ` (${why}${band === null ? "" : `; the band's upper line is ${formatPrice(band.upper)}`})`),
        );
      })
      .catch((err: unknown) => {
        const code = err instanceof BridgeError ? err.code : "internal";
        // "no_change": it is there already. "too_soon" / "busy": asked again shortly.
        const soon = code === "no_change" || code === "too_soon" || code === "busy";
        run.moveAfterMs = this.clock() + (soon ? this.auto.resellMs : TARGET_RETRY_MS);
        if (code === "no_change") return;
        if (code !== run.moveErrorCode) {
          this.journal.write("auto_run_failed", { order_id: record.order_id, ticker: record.ticker, what, take_profit: to, code, message: errorMessage(err) });
        }
        run.moveErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
        if (!soon && !MOVE_WAIT_CODES.has(code)) run.moveFailures += 1;
        if (run.moveFailures >= TARGET_GIVE_UP && !run.off) {
          run.off = true;
          this.journal.write("auto_run", { order_id: record.order_id, ticker: record.ticker, what: "gave_up", code, tries: run.moveFailures });
          this.say(`auto order ${record.order_id} ${record.ticker}: its take-profit could not be moved (${errorMessage(err)}): the watch leaves it where it is`);
        }
      })
      .finally(() => {
        run.moving = false;
        this.showRun(watch);
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, Math.min(this.idleLookMs, this.auto.resellMs));
      });
  }

  // ------------------------------------------------------- the "never worked" cut

  /**
   * TWS's candles of `minutes` minutes of the order's stock are asked for once for each candle's
   * end: a second asker in the same candle gets the first one's answer (a candle is finished by
   * the clock's count of ended candles, which is the same for both). This is that answer, when
   * there is one for this count; null otherwise.
   */
  private candlesHad(watch: Watched, minutes: number, mark: number): Promise<Candle[]> | null {
    const had = watch.candles.get(minutes);
    return had !== undefined && had.mark === mark ? had.promise : null;
  }

  /** One request to TWS for those candles, kept for a second asker. A read that failed is not kept. */
  private candlesAsked(watch: Watched, minutes: number, mark: number): Promise<Candle[]> {
    const kept = { mark, promise: this.bridge.autoBandCandles(watch.record.order_id, minutes) };
    watch.candles.set(minutes, kept);
    kept.promise.catch(() => {
      if (watch.candles.get(minutes) === kept) watch.candles.delete(minutes);
    });
    return kept.promise;
  }

  /** The bid (the last trade, with no bid) stands at or under the cut's close now: a candle TWS has not given yet could be the one. */
  private underCut(watch: Watched): boolean {
    const cost = watch.record.avg_fill_price;
    const price = watch.bid ?? watch.last;
    if (cost === null || !(cost > 0) || price === null) return false;
    return price <= cutLevels(cost, this.auto.earlyCutUnderPct, this.auto.earlyCutUpPct).under + PRICE_EPS;
  }

  /**
   * The rule of `auto.earlyCut` for one order, at every look: the candles read after each candle's
   * end, and the trade held against them. Returns in how many ms it wants to look again (the next
   * candle's end); null when the rule is not for this order, or is over for it.
   */
  private tendCut(watch: Watched, now: number): number | null {
    const cut = watch.cut;
    if (cut === null || cut.over) return null;
    const { record } = watch;
    // Something is being sold already, by the watch or by a click: the rule waits it out.
    if (watch.due !== null || record.exit !== null || !this.link.isReady()) return null;
    // A trade the quote stream has shown far enough up has worked: no candles are needed to say so.
    const paid = record.avg_fill_price;
    if (paid !== null && paid > 0 && watch.hi !== null && watch.hi >= cutLevels(paid, this.auto.earlyCutUnderPct, this.auto.earlyCutUpPct).up - PRICE_EPS) {
      cut.over = true;
      const best = watch.hi;
      this.journal.write("auto_cut", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: "worked",
        best,
        best_pct: Math.round((best / paid - 1) * 10000) / 100,
        best_candle: null,
        cost: paid,
        up: cutLevels(paid, this.auto.earlyCutUnderPct, this.auto.earlyCutUpPct).up,
      });
      return null;
    }

    // As the band's: once after each candle's end, never in its first moments, and once more a
    // little later when the answer did not hold the candle that had just ended while the price
    // stands where that candle could be the one.
    const mark = Math.floor((now - BAND_LAG_MS) / CUT_BAR_MS);
    const sinceEnd = now - Math.floor(now / CUT_BAR_MS) * CUT_BAR_MS;
    let soon = (mark + 1) * CUT_BAR_MS + BAND_LAG_MS - now;
    const last = cut.read;
    const unsure = last !== null && last.mark === mark && !last.exact && !last.again && this.underCut(watch);
    const again = unsure && now - last.askedMs >= BAND_AGAIN_MS;
    if (unsure && !again) soon = Math.min(soon, BAND_AGAIN_MS - (now - last.askedMs));
    if ((last === null || last.mark < mark || again) && sinceEnd >= BAND_LAG_MS && !cut.reading) {
      if (now >= cut.readAfterMs) this.readCut(watch, cut, mark, now, again);
      else soon = Math.min(soon, cut.readAfterMs - now);
    }
    if (watch.selling || this.stopping) return soon;
    // The stop is due: that is the stop's business, and nothing of this rule's comes before its sell.
    if (this.stopDue(watch)) return soon;

    const reading = last?.reading ?? null;
    const cost = record.avg_fill_price;
    if (reading === null || cost === null || !(cost > 0)) return soon;
    const { under, up } = cutLevels(cost, this.auto.earlyCutUnderPct, this.auto.earlyCutUpPct);
    const pct = (price: number): number => Math.round((price / cost - 1) * 10000) / 100;
    // The highest price since the buy: the candles' (the one still forming too), and any trade the quote stream showed over them.
    const best = Math.max(reading.best, watch.hi ?? 0);
    if (best >= up - PRICE_EPS) {
      cut.over = true;
      // `best_candle`: the candle the high is in; null when it is a trade the quote stream showed over the candles.
      const bestCandle = reading.best >= best ? new Date(reading.bestT * 1000).toISOString() : null;
      this.journal.write("auto_cut", { order_id: record.order_id, ticker: record.ticker, what: "worked", best, best_pct: pct(best), best_candle: bestCandle, cost, up });
      return null;
    }
    // The candle to judge: one that ended after the watch took the order up, while its close is
    // still news (so never one that TWS gives a candle late: its history can run behind, and a
    // candle without a trade is no candle), and once.
    const candleOf = reading.last;
    if (candleOf === null || candleOf.t === cut.judgedT) return soon;
    const endMs = (candleOf.t + CUT_BAR_SEC) * 1000;
    if (endMs <= cut.beganMs || now - endMs > CUT_FRESH_MS) return soon;
    // The buy is over: one still working for a part of its shares is left to its stop until it is.
    if (!(isDone(record.status) || record.filled_qty >= record.sent.qty)) return soon;
    cut.judgedT = candleOf.t;
    const candle = new Date(candleOf.t * 1000).toISOString();
    const close = candleOf.close;
    const sign = close < under - PRICE_EPS;
    this.journal.write("auto_cut", {
      order_id: record.order_id,
      ticker: record.ticker,
      what: "candle",
      candle,
      close,
      close_pct: pct(close),
      best,
      best_pct: pct(best),
      cost,
      under,
      up,
      candles: reading.candles,
      sign,
    });
    if (!sign) return soon;

    // The sign is there. It is acted on only while the bracket's two exits stand as they were
    // placed, with nothing sold: an exit moved or cancelled by hand makes the trade the operator's.
    const { sent } = record;
    const stopLeg = record.legs.stop;
    const targetLeg = record.legs.take_profit;
    const stopAsPlaced = stopLeg !== null && !isDone(stopLeg.status) && stopLeg.filled_qty === 0 && sent.first_stop !== null && same(sent.stop, sent.first_stop);
    const targetAsPlaced =
      targetLeg !== null && !isDone(targetLeg.status) && targetLeg.filled_qty === 0 && sent.first_take_profit !== null && same(sent.take_profit, sent.first_take_profit);
    if (!stopAsPlaced || !targetAsPlaced) {
      if (cut.leftT !== candleOf.t) {
        cut.leftT = candleOf.t;
        const why = !stopAsPlaced ? "its stop is not as it was placed" : "its take-profit is not as it was placed";
        this.journal.write("auto_cut", { order_id: record.order_id, ticker: record.ticker, what: "left", why, candle, close });
      }
      return soon;
    }

    cut.over = true;
    const words =
      `the 3-minute candle closed at ${formatPrice(close)} (${pct(close)}% from the buy at ${formatPrice(cost)}) ` +
      `and the trade has never been ${this.auto.earlyCutUpPct}% up (its best ${pct(best)}%)`;
    if (this.auto.earlyCut !== "sell") {
      this.journal.write("auto_cut", {
        order_id: record.order_id,
        ticker: record.ticker,
        what: "would_sell",
        candle,
        close,
        close_pct: pct(close),
        best_pct: pct(best),
        cost,
        last: watch.last,
        bid: watch.bid,
        bid_pct: watch.bid === null ? null : pct(watch.bid),
        held: record.held_qty,
      });
      this.say(`auto order ${record.order_id} ${record.ticker} (the cut, watching only): ${words}: it would be sold now` + (watch.bid === null ? "" : `, the bid ${formatPrice(watch.bid)}`));
      return null;
    }
    watch.due = { state: "cut", sinceMs: now };
    watch.sells = 0;
    watch.lastSellMs = null;
    record.watch = { state: "cut", since: new Date(now).toISOString(), sells: 0, last_error: null };
    this.journal.write("auto_watch", {
      order_id: record.order_id,
      ticker: record.ticker,
      what: "cut",
      candle,
      close,
      close_pct: pct(close),
      best_pct: pct(best),
      cost,
      under,
      last: watch.last,
      bid: watch.bid,
      held: record.held_qty,
    });
    this.say(`auto order ${record.order_id} ${record.ticker}: ${words}: the trade is sold`);
    return null;
  }

  /**
   * One read of the stock's 3-minute candles for the cut: the band's own answer when the band's
   * candles are 3-minute ones and it has asked, else a request of the cut's own (`cutFrugal`: when
   * the band reads other candles, only while a sign is possible, and only so many in ten minutes).
   * Looks again when it is in.
   */
  private readCut(watch: Watched, cut: Cut, mark: number, askedMs: number, again: boolean): void {
    const { record } = watch;
    let asked = again ? null : this.candlesHad(watch, CUT_BAR_SEC / 60, mark);
    if (asked === null && this.cutFrugal) {
      // A request of the cut's own, beside the band's. Only while it can lead somewhere: the price
      // stands at or under the cut's close, and the candle that has just ended is one to judge (it
      // ended after the watch took the order up, and no longer ago than a close stays news).
      const endMs = Math.floor(askedMs / CUT_BAR_MS) * CUT_BAR_MS;
      if (!this.underCut(watch) || endMs <= cut.beganMs || askedMs - endMs > CUT_FRESH_MS) return;
      this.cutAsks = this.cutAsks.filter((at) => askedMs - at < TEN_MIN_MS);
      if (this.cutAsks.length >= CUT_READS_PER_10_MIN) {
        // The band's reads decide an exit, the cut's must not crowd them out: this candle is let
        // go, and the next look for candles is after the next one's end.
        cut.readAfterMs = (mark + 1) * CUT_BAR_MS + BAND_LAG_MS;
        if (cut.readErrorCode !== "busy") {
          this.journal.write("auto_cut_failed", {
            order_id: record.order_id,
            ticker: record.ticker,
            code: "busy",
            message: `the cut has asked TWS for candles ${CUT_READS_PER_10_MIN} times in ten minutes: no more until that has passed`,
          });
        }
        cut.readErrorCode = "busy";
        return;
      }
      this.cutAsks.push(askedMs);
    }
    asked ??= this.candlesAsked(watch, CUT_BAR_SEC / 60, mark);
    cut.reading = true;
    asked
      .then((candles) => {
        // A candle is finished when it had ended as the read was asked for (as the band's).
        const reading = cutAt(candles, askedMs, cut.fromMs);
        const endMs = Math.floor(askedMs / CUT_BAR_MS) * CUT_BAR_MS;
        const held = reading !== null && reading.last !== null && (reading.last.t + CUT_BAR_SEC) * 1000 === endMs;
        cut.read = { mark, askedMs, reading, exact: held || endMs <= cut.beganMs, again };
        cut.readErrorCode = null;
      })
      .catch((err: unknown) => {
        const code = err instanceof BridgeError ? err.code : "internal";
        cut.readAfterMs = this.clock() + BAND_RETRY_MS;
        if (code !== cut.readErrorCode) {
          this.journal.write("auto_cut_failed", { order_id: record.order_id, ticker: record.ticker, code, message: errorMessage(err) });
        }
        cut.readErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
      })
      .finally(() => {
        cut.reading = false;
        // (through the timer, which answers for whatever the look throws)
        if (!this.closed && this.watched.get(record.order_id) === watch) this.lookAgainIn(watch, 1);
      });
  }

  private lookAgainIn(watch: Watched, ms: number): void {
    if (watch.timer !== null) clearTimeout(watch.timer);
    watch.timer = setTimeout(
      () => {
        watch.timer = null;
        try {
          this.look(watch);
        } catch (err) {
          // A timer has nobody to answer to: said and logged, never thrown.
          this.journal.write("internal_error", { where: "the exit watch", message: errorMessage(err) });
          console.error("tws-bridge: error in the exit watch:", err);
        }
      },
      Math.max(1, Math.ceil(ms)),
    );
  }

  /** One sell at the bid: the first for this order, or the next move down of the one before. */
  private async sell(watch: Watched): Promise<void> {
    const { record } = watch;
    const due = watch.due;
    if (due === null) return;
    watch.selling = true;
    const now = this.clock();
    const bid = watch.bid !== null && now - watch.bidAtMs <= BID_FRESH_MS ? watch.bid : null;
    try {
      // A take-profit that was passed over: its own shares, through that order. The stop due, a
      // kept trade's candle closed under the band, or a trade that never worked cut: everything the order holds.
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
      // "no_change": the sell already sits at or under the bid less the offset. It is marketable
      // as it stands; there is nothing to move, and nothing wrong.
      if (code !== "no_change") {
        const message = errorMessage(err);
        if (record.watch !== null) record.watch.last_error = message;
        // The same refusal every two seconds is one line, not thirty a minute.
        if (code !== watch.lastErrorCode) {
          this.journal.write("auto_sell_failed", { order_id: record.order_id, ticker: record.ticker, why: due.state, code, message, ...(record.source === "auto" ? {} : { source: record.source }) });
          this.say(`${this.orderLabel(record)}: the sell did not go out: ${message}`);
        }
        watch.lastErrorCode = code;
        if (!(err instanceof BridgeError)) console.error("tws-bridge: error in the exit watch:", err);
        if (GIVE_UP_CODES.has(code)) {
          this.giveUp(watch, code, message);
          return;
        }
        // "The account does not hold these shares" can be a moment's truth: TWS's position can
        // lag a fill, and another order's sell can have the shares spoken for. Only when it has
        // been the answer for a while is it the answer.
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

  /**
   * A sell that cannot go through however often it is tried (after 20 s of "the account does not
   * hold the shares the book says the order holds": they were sold by hand in TWS, most likely).
   * The watch on the order ends, and the order keeps the reason for the dashboard to show.
   */
  private giveUp(watch: Watched, code: string, message: string): void {
    const { record } = watch;
    this.givenUp.add(record.order_id);
    this.journal.write("auto_watch", { order_id: record.order_id, ticker: record.ticker, what: "gave_up", code, message, ...(record.source === "auto" ? {} : { source: record.source }) });
    this.say(`${this.orderLabel(record)}: the exit watch has stopped (${message})`);
    record.run = null;
    this.release(watch);
    this.watched.delete(record.order_id);
  }
}
