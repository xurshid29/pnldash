import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { BAND_MINUTES } from "./band.js";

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
   * flat. Never touches take-profit, never moves/trails stops, never runs runOverBand or earlyCut.
   * Optional in config.json (default false).
   */
  watchStop: boolean;
  /**
   * Not a setting of config.json's `order`: set only for a buy of the automation
   * (`auto.takeProfitPortion`). The part of the position the take-profit order is for; left out
   * (a click), the take-profit is for all of it.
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
 * The automation (`src/auto.ts`): which alerts it buys, with what, and how its exits are watched.
 * The whole section is optional in config.json, and so is every key in it: what is not in the
 * file takes its value from {@link AUTO_DEFAULTS}. Whether the automation runs at all is not a
 * setting here: it is switched from the dashboard (off / watch only / on) and kept in state.json.
 */
/**
 * One range of the day the automation buys in, with its own money (the operator, 2026-11-28:
 * "multiple groups of time ranges … start, end, budget, amountUsd"). The ranges of a day do not
 * overlap, and each counts its own trades.
 */
export interface AutoWindow {
  /**
   * New York time, "HH:MM": an alert from `start` up to (not including) `end`. No buy waits past
   * `end`; exits keep working after it. New York's clock, so that a range stays where it is in
   * the US session when the clocks change there.
   */
  start: string;
  end: string;
  /** Dollars per buy in this range. */
  amountUsd: number;
  /**
   * The dollars of buys that may fill in this range in one day: `budgetUsd / amountUsd` trades
   * (see {@link windowTrades}). Once that many have filled, the range is done for the day and
   * its buys that are still waiting are cancelled.
   */
  budgetUsd: number;
}

/** One step of a stepped trail: from this gain on (the highest bid over the cost, %), the stop trails this % under the highest bid. */
export interface AutoTrailStep {
  fromPct: number;
  trailPct: number;
}

/** The most steps a stepped trail may have. */
export const MAX_TRAIL_STEPS = 5;

/**
 * The trail for a trade whose best gain so far is `gainedPct`: with `trailSteps`, the `trailPct`
 * of the highest step it has reached (0 before the first: no trail yet); without them, `trailPct`.
 */
export function trailPctAt(auto: Pick<AutoConfig, "trailPct" | "trailSteps">, gainedPct: number): number {
  if (auto.trailSteps.length === 0) return auto.trailPct;
  let pct = 0;
  for (const step of auto.trailSteps) if (gainedPct >= step.fromPct - 1e-9) pct = step.trailPct;
  return pct;
}

/**
 * The trail of one of the automation's trades: a BK's (`back` true) by `backTrailSteps` when it has any
 * (2026-12-03: the BK kept the trail the POP gave up), else everyone's by `trailPctAt`.
 */
export function trailPctFor(auto: Pick<AutoConfig, "trailPct" | "trailSteps" | "backTrailSteps">, back: boolean, gainedPct: number): number {
  if (back && auto.backTrailSteps.length > 0) return trailPctAt({ trailPct: auto.trailPct, trailSteps: auto.backTrailSteps }, gainedPct);
  return trailPctAt(auto, gainedPct);
}

export interface AutoConfig {
  /** The ranges it buys in. Left out of config.json: one, the first the operator named (04:00–05:00 New York, $400, $2,000). */
  windows: AutoWindow[];
  /**
   * The most buys waiting at once (placed, nothing filled yet), whatever has filled. A buy that
   * ends unfilled frees its place. Several waiting buys can fill in the same moment, before the
   * cancel that follows a range's last trade reaches them: a range can end up with as many as
   * `maxWaiting − 1` trades more than its budget pays for.
   */
  maxWaiting: number;
  /** The most buys it may place in one New York day, filled or not, over all ranges. */
  maxOrdersPerDay: number;
  /**
   * The money of a cash account (the operator, 2026-12-03, ahead of a first real account of
   * $1,500: "keep running paper but with this new limits, so it simulates the live account"): what
   * the automation may spend in one New York day, POPs and BKs together. Spent = what today's buys
   * that filled cost (a sale gives nothing back the same day: its money settles the next business
   * day) + what its positions from an earlier day still hold, at cost. A buy still waiting counts
   * for nothing, as for the ranges (research/ema-vwap/live_start_study.py: counting the waiting ones
   * too lost most of the profit, the first POPs of a bunch holding the money for their 15 minutes).
   * A buy that does not fit in what is left is skipped (`no_cash`); once no buy fits, the buys still
   * waiting are cancelled. Several waiting buys filling in the same moment can still go over it.
   * 0 = off (the default).
   */
  cashUsd: number;
  /**
   * Before each buy (with the automation On) the account's settled cash is read from TWS (its
   * "SettledCash") and a buy it does not cover is skipped (`no_cash`), as is every buy while TWS does
   * not say. The real account's guard: it sees losses, positions kept overnight and clicks, which
   * `cashUsd` does not. Off by default.
   */
  checkCash: boolean;
  /** The waiting buy triggers this many percent above the alert's price (with `entryFrom` "close"). */
  entryStopPct: number;
  /** Its limit sits this many percent above the trigger. */
  entryStopLimitPct: number;
  /** It waits this many seconds, and never past `windowEnd`; then IB cancels it. */
  entryValidSec: number;
  /**
   * A buy that has triggered and filled nothing this many seconds later is cancelled (src/entry-guard.ts;
   * the operator, 2026-12-08, of fake breakouts: "let's build" it). A triggered stop-limit that does not
   * fill at once was jumped over, and fills only as the price falls back to it. 0 = off (the default).
   * On the paper account's first twenty buys fifteen seconds would have cancelled five losers and one
   * winner; five seconds also the best trade of its day.
   */
  entryUnfilledSec: number;
  /**
   * Where the waiting buy's trigger is measured from (2026-12-03, the operator's "buying above the POP
   * candle high seems like a good opportunity to catch the stock who has an intention to move higher",
   * then "let's build it", after research/ema-vwap/pop_break_study.py): "close" = `entryStopPct` over the
   * alert's price (the POP candle's close), as before; "high" = `entryOverHighPct` over the POP candle's
   * high (script v56's `| high`, the alert's `pop_high`). An alert without the high is skipped (`no_high`).
   */
  entryFrom: "close" | "high";
  /** With `entryFrom` "high": the trigger this many percent over the POP candle's high. */
  entryOverHighPct: number;
  /**
   * With `entryFrom` "high": skip a POP whose buy trigger sits more than this many percent above
   * the alert's price (a huge upper wick on the POP candle). 0 = no such rule (the default).
   */
  maxTriggerGapPct: number;
  /** The exits, measured from the trigger. */
  takeProfitPct: number;
  stopPct: number;
  stopLimitOffsetPct: number;
  /**
   * How much of the position the take-profit sells: 0.5 = half (rounded down, at least one
   * share), 1 = all of it. What it does not sell stays with the stop, which then trails.
   */
  takeProfitPortion: number;
  /**
   * Once the price has traded this many percent above what the shares cost, the stop is moved up
   * to that cost (and it is there at the latest once the take-profit has sold its part). 0 = never.
   */
  stopToEntryAtPct: number;
  /**
   * After the take-profit has sold its part, the stop of what is left follows the highest bid
   * this many percent under it, never under the cost and never down. 0 = no trailing.
   */
  trailPct: number;
  /**
   * A stepped trail in place of `trailPct` (the operator, 2026-12-02, after research 4x: "15% from
   * +10%, 20% from +30%"): the stop of what is left trails the highest bid by the `trailPct` of the
   * highest step whose `fromPct` the best gain has reached, never down (a wider step only waits for
   * the price to lift it). Empty (the default): `trailPct` alone.
   */
  trailSteps: AutoTrailStep[];
  /**
   * The take-profit left open while the price runs over the Bollinger band (the operator, 2026-12-05:
   * "what if we check before exitting at +20%, if it above the bb upper row keep running?", then
   * "when price reaches the 20% and above the bb upper row, we move stoploss … and keep running",
   * "lets build it with +10%"; research/ema-vwap/pop_run_exit_study.py). For a POP's position whose
   * take-profit is for all the shares: while that take-profit's price stands over the band's upper
   * line (20, 2, an EMA basis, 3-minute candles, as the last finished candle left it), the take-profit
   * order waits at `runCeilingPct` instead; when the first price then trades, the stop goes to
   * `runStopPct` over the price the exits were measured from, and the shares are sold at the bid at
   * the first 3-minute candle that closes under its band's upper line (src/watch.ts). With the price
   * at or under the band, or with no band to read, the take-profit stays where it was placed: the
   * plain exit. It needs `takeProfitPortion` 1. Off by default.
   */
  runOverBand: boolean;
  /** A kept trade's stop: this many percent over the price the exits were measured from (the buy's trigger). Under `takeProfitPct`. */
  runStopPct: number;
  /** Where the take-profit order waits while a trade is left open: this many percent over that price. Over `takeProfitPct`. */
  runCeilingPct: number;
  /**
   * The length of the band's candles, in minutes: 2, 3 (the default, as the rule was built) or 5.
   * The operator, 2026-12-08, of the 2-minute band: "Let's replace the current one with this and
   * use this new one" (research/ema-vwap/pop_real_scan.py: on the helper's six real days the one
   * change of the exit ahead on both sets and both counts, +$92; fourteen kept trades).
   */
  runBandMinutes: number;
  /**
   * The "never worked" cut (the operator, 2026-12-07: "I'm trying to cut loss earlier as possible, so
   * they don't hurt the profitable ones", then "yes, lets build it"; research/ema-vwap/
   * pop_early_exit_study.py and pop_real_replay.py). For a POP's position, after each 3-minute
   * candle's end: when that candle closed more than `earlyCutUnderPct` under what the shares cost
   * and no price since the buy was placed has been `earlyCutUpPct` over it, the trade never got going.
   * "sell": everything the order holds is sold at the bid (the exit watch's own sell, as a band
   * exit). "watch": nothing is sold; a line says what would have been (`auto_cut`), so real trades
   * can grade the rule. "off" (the default): the candles are not read for it. On the helper's own
   * four days (12-02 → 12-07) the rule lost against the plain stop, on the replica's five it won:
   * not shown either way, which is why "watch" exists.
   */
  earlyCut: "off" | "watch" | "sell";
  /** The cut's close: this many percent under what the shares cost. Under `stopPct`. */
  earlyCutUnderPct: number;
  /** A trade that has been this many percent over its cost has worked: the cut is over for it. Under `takeProfitPct`. */
  earlyCutUpPct: number;
  /** An alert older than this when it reaches the bridge is not bought. */
  maxAlertAgeSec: number;
  /** An alert whose price is under this many dollars is not bought. 0 = no floor. */
  minPrice: number;
  /**
   * A POP is bought only when its run's high is at least this many percent above its basis (the
   * alert's `ran`). The script's own floor is 10. 0 = every POP. An alert that carries no `ran`
   * is not bought while this is set.
   */
  minRanPct: number;
  /**
   * A POP on a stock of the server's Momentum list is bought only when the list's RVol 1m of
   * that stock is at least this many percent at the alert (the feed's `rv1`). 0 = no such rule.
   * A stock that is not on the list has no such reading: the rule does not apply to it.
   */
  minRvol1: number;
  /**
   * The Bollinger filter (2026-11-29, docs/vwap-setup.md §22.12). A POP is bought only when the
   * band (20, 2, on the 1m candles) stood no wider than this three candles before the POP candle:
   * upper line to lower, in percent of its middle (the alert's `bbw`, script v51). 0 = no such
   * rule. While it is set, an alert that carries no reading is not bought.
   */
  maxBandWidthPct: number;
  /**
   * A POP is bought only when its candle closed over the band's upper line (the alert's `bbo`
   * above 0, script v51). While it is set, an alert that carries no reading is not bought.
   */
  needCloseOverBand: boolean;
  /**
   * The spread (the operator, 2026-12-04, after the first paper day of the live plan: MKZR's buy
   * waited with the bid at 0.91 and the ask at 1.08). A POP whose stock's bid and ask stand further
   * apart than this, in percent of their middle, is not bought (`wide_spread`). The quote is read
   * from TWS when the alert comes, beside the other rules, so a buy waits for it a second at most;
   * with no quote from TWS (not connected, no data, one side only) the rule lets the POP through.
   * Measured on the logged quotes of three days (research/ema-vwap README): the six buys over 5%
   * were four stops and two flat. 0 = no such rule (the default).
   */
  maxSpreadPct: number;
  /**
   * For the log alone (the operator, 2026-11-30: "collect more data, the data which can help us
   * build proper conditions and pick high quality moves"): after each yellow POP is decided, the
   * stock's live bid and ask are read from TWS once and written as an `auto_quote` line with the
   * spread. A read: nothing waits for it, nothing is decided by it, no order follows from it.
   */
  logQuotes: boolean;
  /**
   * For the data alone (src/candles.ts): the day's one-minute candles of every stock that had a
   * yellow POP are read from TWS three hours after its last POP and kept under `logs/candles/`.
   * A read and a file: no order, no market-data line, nothing waits for it.
   */
  saveCandles: boolean;
  /**
   * For the data (2026-12-04, src/fine-candles.ts): TWS's 5-second candles of the hour around every
   * yellow POP the automation bought or would have bought, from five minutes before its alert to 55
   * after, in `logs/candles-5s/`. What a tighter first stop would have done in the seconds after a
   * buy is the question they are kept for. A read; off by default.
   */
  saveFineCandles: boolean;
  /**
   * The candle the automation trades (the operator, 2026-12-10: a 1-minute POP alert running beside
   * the 3-minute one, for the data alone, "yes, let's do that"). With a number of minutes here, a POP
   * or BACK alert whose own candle (`candle_tf`; one minute when the alert names none) is another
   * length is never decided on: a POP is written down (`auto_recorded`) and, a yellow one, has its
   * stock's candles and the 5-second candles of its hour kept when those two savers are on; a BACK
   * is passed over. No order comes of such an alert in any mode, and it counts for nothing.
   * 0 = alerts of every candle are traded (the default, as before).
   */
  popCandleMinutes: number;
  /**
   * The delta entry watch (src/delta-entry.ts, 2026-12-11; the operator's rule for the 1-minute POP,
   * "Let's do it" as a channel that watches first): with this on, every yellow POP of the 1-minute
   * candle (which the automation must not itself trade: `popCandleMinutes` names
   * another; the watch is built for the 1-minute alert's candle and no other) has its seconds read from TWS and its net worked out as the chart's delta pane does.
   * At `deltaEntryCutPct` or more of its volume it is written down as "would buy" the plan's way;
   * under it the stock is followed for `deltaEntryWaitMin` minutes for the first green candle with
   * a net at the cut or more that closes over the POP candle's high: "would buy at its close".
   * `auto_delta_entry` log lines and the seconds read, in `logs/delta-entry/`. It places, changes
   * and cancels nothing in any mode. Off by default.
   */
  deltaEntryWatch: boolean;
  deltaEntryCutPct: number;
  deltaEntryWaitMin: number;
  /**
   * The delta watch (the operator, 2026-12-07, asked what the helper should do with live 5-second
   * candles for the delta they watch on the chart: "Watch only"). With this on, for every order of
   * the book that holds shares, a few seconds after each 3-minute candle's end, the hour of TWS's
   * 5-second candles is read, each finished candle's volume delta since the buy is written down
   * (`auto_delta`), and a line says so when a divergence the research sold on appears ("would
   * sell"); the candles are kept in `logs/delta/`. It places, changes and cancels nothing. Off by
   * default.
   */
  deltaWatch: boolean;
  /**
   * The BK channel (the operator, 2026-12-01: "BK should not replace POPs, it should work in
   * parallel, as a second profit channel. For now, we will watch them, and collect data"). With
   * this on, every BACK alert after a yellow POP is judged by the BK's own rule beside the POPs
   * (it never touches a POP's buy, its budget or its one trade a ticker) and written down as
   * `auto_back`: what it would buy, or why not. It places nothing: buying a BK is not built.
   */
  backWatch: boolean;
  /** A BK is taken only within this many candles of its POP (the alert's `since`). */
  backMaxCandles: number;
  /** A BK is taken only when its POP came out of a band no wider than this, percent (the alert's `bbw`); 0 = no such rule. */
  backMaxBandWidthPct: number;
  /**
   * The buy's limit: this many percent over the line the BACK touched (the alert's `touched`), or
   * over the ask when the ask is under the line. The operator, 2026-12-01, after research 4n (every
   * 1% the buy pays over the line cost about a third of the result): "nice. Let's add them".
   */
  backLimitPct: number;
  /** A BK's take-profit: all its shares, this many percent over the price the buy was worked out from (the line, or the ask under it). */
  backTakeProfitPct: number;
  /** A BK's stop: this many percent under that price. (Research 4n: +7% / −5% for all the shares, against the POP's exit.) */
  backStopPct: number;
  /**
   * The BK channel buys (the operator, 2026-12-01: "lets build it then"): with this on and the
   * automation On, a BK that passes is bought at once, a limit at the line + `backLimitPct`, with
   * its own exits (`backTakeProfitPct`, `backStopPct`) and the POP's exit watch. Off, or in Watch
   * only, it only writes down what it would buy. It never touches a POP's order either way.
   */
  backBuy: boolean;
  /** How long a BK's buy waits to fill before IB cancels it (never past its range's end), seconds. */
  backValidSec: number;
  /** A BK's limit is at most this many percent above the BACK alert's price: past it, the price has run and nothing is bought. */
  backMaxChasePct: number;
  /**
   * A BK is taken only when its POP's candle closed green (the operator, 2026-12-01: "POP should
   * be green candle only", for the BKs). The alert's `body` (script v54): the POP candle's close
   * against its open, %; a BACK carries its POP's. An alert without it is skipped while this is on.
   */
  backNeedGreenPop: boolean;
  /**
   * The operator, 2026-12-02, moving the 1-minute alert to 3-minute candles for the BK measured in
   * research/ema-vwap/bk_close_study.py and tf_switch_study.py ("lets build this"): four switches of
   * the BK channel, all off by default.
   *
   * A BK after a gray POP counts too (on 3m nearly every POP after a stock's first fails the
   * script's volume test): the helper remembers every POP, gray ones included, and takes a BACK
   * whether or not its POP was gray. The green-POP rule and the rest still apply.
   */
  backAnyPop: boolean;
  /**
   * Only a BACK sent at its touch candle's close above the basis (script v55, `| at close`) is a
   * BK; one sent at the touch itself, or at the bounce's close, is skipped (`not_at_close`). Such a
   * BK is bought from its own price, that close (not from the line it touched), whatever this says.
   */
  backNeedClose: boolean;
  /**
   * A BK's exits: "back" = its own (`backTakeProfitPct` for all the shares, `backStopPct`); "pop" =
   * the POP's (`takeProfitPct` for `takeProfitPortion` of the shares, `stopPct`, the stop to the
   * entry at `stopToEntryAtPct`, the rest trailing as `trailPct` / `trailSteps` say), measured from
   * the price the buy was worked out from.
   */
  backExit: "back" | "pop";
  /**
   * BKs of one stock a day: the next only once the stock's last BK is over (nothing waiting, nothing
   * held). 1 = one a stock a day, as before.
   */
  backPerTicker: number;
  /**
   * The BK channel's own stepped trail, in place of `trailSteps` for its trades (2026-12-03): the
   * operator moved the POP's trail to 15% from +10% and 10% from +50%, which cost the 3m BK more
   * than it gave the POP (research/ema-vwap/pop_break_exit_study.py), so the BK keeps the one before.
   * Empty (the default) = the BKs trail as the POPs do.
   */
  backTrailSteps: AutoTrailStep[];
  /** The automation's own lock: it places nothing on an account that is not a paper one. By hand only. */
  paperOnly: boolean;
  /** The take-profit's price has traded and the take-profit has not filled this long after: sell at the bid. */
  tpGraceMs: number;
  /** The stop is due and has not sold everything this long after: sell at the bid. */
  stopGraceMs: number;
  /** While such a sell has not sold everything, it is moved down to the bid again this often. */
  resellMs: number;
}

export const AUTO_DEFAULTS: AutoConfig = {
  windows: [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 2000 }],
  maxWaiting: 5,
  maxOrdersPerDay: 60,
  cashUsd: 0,
  checkCash: false,
  entryStopPct: 5.0,
  entryStopLimitPct: 1.0,
  entryValidSec: 300,
  entryUnfilledSec: 0,
  entryFrom: "close",
  entryOverHighPct: 1,
  maxTriggerGapPct: 0,
  takeProfitPct: 20.0,
  stopPct: 10.0,
  stopLimitOffsetPct: 3.0,
  takeProfitPortion: 0.5,
  stopToEntryAtPct: 10.0,
  trailPct: 20.0,
  trailSteps: [],
  runOverBand: false,
  runStopPct: 10.0,
  runCeilingPct: 100.0,
  runBandMinutes: 3,
  earlyCut: "off",
  earlyCutUnderPct: 3.0,
  earlyCutUpPct: 3.0,
  maxAlertAgeSec: 60,
  minPrice: 0.5,
  minRanPct: 0,
  minRvol1: 0,
  maxBandWidthPct: 0,
  needCloseOverBand: false,
  maxSpreadPct: 0,
  logQuotes: false,
  saveCandles: false,
  saveFineCandles: false,
  popCandleMinutes: 0,
  deltaEntryWatch: false,
  deltaEntryCutPct: 20,
  deltaEntryWaitMin: 15,
  deltaWatch: false,
  backWatch: false,
  backMaxCandles: 10,
  backMaxBandWidthPct: 9.6,
  backLimitPct: 0.5,
  backTakeProfitPct: 7,
  backStopPct: 5,
  backBuy: false,
  backValidSec: 60,
  backMaxChasePct: 6,
  backNeedGreenPop: false,
  backAnyPop: false,
  backNeedClose: false,
  backExit: "back",
  backPerTicker: 1,
  backTrailSteps: [],
  paperOnly: true,
  tpGraceMs: 1500,
  stopGraceMs: 1000,
  resellMs: 2000,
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
    // Its own copy of the ranges: a config changed after it is made must not change the defaults.
    auto: { ...AUTO_DEFAULTS, windows: AUTO_DEFAULTS.windows.map((window) => ({ ...window })) },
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

  /**
   * An object with these keys and no others: an unknown key is a typo, and a missing key is
   * never defaulted, except the `optional` ones (settings newer than the config files already in
   * use), which take their default when the file does not have them.
   */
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

  /** `whenMissing` is what an optional setting is when the file does not have it. */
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
    // Newer than the config files already in use: a file without it runs on AUTO_DEFAULTS.
    ["auto"],
  );

  const tws = "tws" in root ? c.section(root["tws"], "tws", ["host", "port", "clientId"]) : {};
  const host = tws["host"];
  if ("host" in tws && (typeof host !== "string" || host.trim() === "" || /\s/.test(host))) {
    c.problems.push("tws.host must be a host name or address");
  }
  const twsPort = c.number(tws, "tws", "port", { integer: true, min: 1, max: 65535 });
  // Client id 0 is TWS's "master" id: it adopts the orders typed into TWS by hand. Stay off it.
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
  const quickLimitOffsetPct = "quickLimitOffsetPct" in order ? c.number(order, "order", "quickLimitOffsetPct", { min: 0, max: 20 }) : limitOffsetPct;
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
  // Whole seconds: the time IB is given to cancel the order at has no fractions.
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
    { integer: true, min: 10, max: 3600 },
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

  // The automation. Every key is optional; an unknown one is still a typo.
  const autoKeys = Object.keys(AUTO_DEFAULTS);
  const auto = "auto" in root ? c.section(root["auto"], "auto", [], autoKeys) : {};
  const D = AUTO_DEFAULTS;
  // The ranges of the day. Left out: the default one. Given: a list of one to MAX_AUTO_WINDOWS,
  // each with all four of its settings (a range half-written is a mistake, not a default).
  let autoWindows: AutoWindow[] = D.windows.map((window) => ({ ...window }));
  if ("windows" in auto) {
    const list = auto["windows"];
    autoWindows = [];
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_AUTO_WINDOWS) {
      c.problems.push(`auto.windows must be a list of 1 to ${MAX_AUTO_WINDOWS} ranges, each { "start", "end", "amountUsd", "budgetUsd" }`);
    } else {
      list.forEach((item, index) => {
        const where = `auto.windows[${index}]`;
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
        const amountUsd = c.number(range, where, "amountUsd", { above: 0 });
        const budgetUsd = c.number(range, where, "budgetUsd", { above: 0 });
        if (budgetUsd < amountUsd) {
          c.problems.push(`${where}.budgetUsd (${budgetUsd}) is under its amountUsd (${amountUsd}): it pays for no buy at all`);
        }
        autoWindows.push({ start, end, amountUsd, budgetUsd });
      });
      // One alert belongs to one range: two ranges may touch (one ends where the next starts), not overlap.
      const byStart = autoWindows
        .map((window, index) => ({ index, from: minutesOfDay(window.start), to: minutesOfDay(window.end) }))
        .filter((w): w is { index: number; from: number; to: number } => w.from !== null && w.to !== null)
        .sort((a, b) => a.from - b.from);
      for (let i = 1; i < byStart.length; i += 1) {
        const before = byStart[i - 1];
        const after = byStart[i];
        if (before !== undefined && after !== undefined && after.from < before.to) {
          c.problems.push(`auto.windows[${before.index}] and auto.windows[${after.index}] overlap: an alert must belong to one range`);
        }
      }
    }
  }
  const autoMaxWaiting = c.number(auto, "auto", "maxWaiting", { integer: true, min: 1, max: 50 }, D.maxWaiting);
  const autoMaxOrders = c.number(auto, "auto", "maxOrdersPerDay", { integer: true, min: 1, max: 500 }, D.maxOrdersPerDay);
  const autoCashUsd = c.number(auto, "auto", "cashUsd", { min: 0, max: 10_000_000 }, D.cashUsd);
  const autoCheckCash = "checkCash" in auto ? c.boolean(auto, "auto", "checkCash") : D.checkCash;
  const largestBuy = Math.max(0, ...autoWindows.map((window) => window.amountUsd));
  if (autoCashUsd > 0 && autoCashUsd < largestBuy) {
    c.problems.push(`auto.cashUsd (${autoCashUsd}) is under a range's amountUsd (${largestBuy}): no buy of that range would fit; 0 turns it off`);
  }
  // A waiting buy needs a trigger above the alert: 0 is not "off" here, the dashboard's switch is.
  const autoEntryStopPct = c.number(auto, "auto", "entryStopPct", { above: 0, max: 50 }, D.entryStopPct);
  const autoEntryStopLimitPct = c.number(auto, "auto", "entryStopLimitPct", { min: 0.1, max: 20 }, D.entryStopLimitPct);
  const autoEntryValidSec = c.number(auto, "auto", "entryValidSec", { integer: true, min: 10, max: 3600 }, D.entryValidSec);
  const autoEntryUnfilledSec = c.number(auto, "auto", "entryUnfilledSec", { integer: true, min: 0, max: 600 }, D.entryUnfilledSec);
  if (autoEntryUnfilledSec === 1) c.problems.push("auto.entryUnfilledSec must be 0 (off) or at least 2: a fill takes a moment to be reported");
  const entryFromRaw = "entryFrom" in auto ? auto["entryFrom"] : D.entryFrom;
  if (entryFromRaw !== "close" && entryFromRaw !== "high") c.problems.push('auto.entryFrom must be "close" or "high"');
  const autoEntryFrom: "close" | "high" = entryFromRaw === "high" ? "high" : "close";
  const autoEntryOverHighPct = c.number(auto, "auto", "entryOverHighPct", { min: 0, max: 20 }, D.entryOverHighPct);
  const autoMaxTriggerGapPct = c.number(auto, "auto", "maxTriggerGapPct", { min: 0, max: 100 }, D.maxTriggerGapPct);
  // The automation never places a buy without both exits.
  const autoTakeProfitPct = c.number(auto, "auto", "takeProfitPct", { above: 0 }, D.takeProfitPct);
  const autoStopPct = c.number(auto, "auto", "stopPct", { above: 0, below: 100 }, D.stopPct);
  const autoStopLimitOffsetPct = c.number(auto, "auto", "stopLimitOffsetPct", { min: 0, below: 100 }, D.stopLimitOffsetPct);
  // 1 = the take-profit sells everything (the plain bracket); under 1 the rest is left to the stop.
  const autoTakeProfitPortion = c.number(auto, "auto", "takeProfitPortion", { min: 0.1, max: 1 }, D.takeProfitPortion);
  const autoStopToEntryAtPct = c.number(auto, "auto", "stopToEntryAtPct", { min: 0, max: 1000 }, D.stopToEntryAtPct);
  // A trail under 5% is inside the ordinary swing of a minute in these stocks; 0 switches it off.
  const autoTrailPct = c.number(auto, "auto", "trailPct", { min: 0, max: 90 }, D.trailPct);
  if (autoTrailPct > 0 && autoTrailPct < 5) c.problems.push("auto.trailPct must be 0 (no trailing) or at least 5");
  // The stepped trail: up to MAX_TRAIL_STEPS steps, each { fromPct, trailPct }, their gains rising
  // (an empty list, what the defaults write, is no steps: `trailPct` alone).
  // `backTrailSteps` (2026-12-03) is read the same way.
  const readSteps = (name: "trailSteps" | "backTrailSteps"): AutoTrailStep[] => {
    const steps: AutoTrailStep[] = [];
    if (!(name in auto)) return steps;
    const list = auto[name];
    if (!Array.isArray(list) || list.length > MAX_TRAIL_STEPS) {
      c.problems.push(`auto.${name} must be a list of up to ${MAX_TRAIL_STEPS} steps, each { "fromPct", "trailPct" }`);
      return steps;
    }
    list.forEach((item, index) => {
      const where = `auto.${name}[${index}]`;
      const step = c.section(item, where, ["fromPct", "trailPct"]);
      const fromPct = c.number(step, where, "fromPct", { min: 0, max: 1000 });
      const trailPct = c.number(step, where, "trailPct", { min: 5, max: 90 });
      const before = steps[steps.length - 1];
      if (before !== undefined && !(fromPct > before.fromPct)) {
        c.problems.push(`${where}.fromPct (${fromPct}) must be above the step before it (${before.fromPct})`);
      }
      steps.push({ fromPct, trailPct });
    });
    return steps;
  };
  const autoTrailSteps = readSteps("trailSteps");
  const autoBackTrailSteps = readSteps("backTrailSteps");
  // The take-profit left open over the band: its stop under the first target, its far take-profit over it.
  const autoRunOverBand = "runOverBand" in auto ? c.boolean(auto, "auto", "runOverBand") : D.runOverBand;
  const autoRunStopPct = c.number(auto, "auto", "runStopPct", { min: 0, max: 1000 }, D.runStopPct);
  const autoRunCeilingPct = c.number(auto, "auto", "runCeilingPct", { above: 0, max: 10000 }, D.runCeilingPct);
  const autoRunBandMinutes = c.number(auto, "auto", "runBandMinutes", { integer: true, min: 2, max: 5 }, D.runBandMinutes);
  if (!(BAND_MINUTES as readonly number[]).includes(autoRunBandMinutes)) c.problems.push(`auto.runBandMinutes must be one of ${BAND_MINUTES.join(", ")}`);
  if (autoRunOverBand) {
    if (autoTakeProfitPortion < 1) {
      c.problems.push("auto.runOverBand needs auto.takeProfitPortion 1: the take-profit it leaves open must be for all the shares");
    }
    if (!(autoRunStopPct < autoTakeProfitPct)) {
      c.problems.push(`auto.runStopPct (${autoRunStopPct}) must be under auto.takeProfitPct (${autoTakeProfitPct}): a kept trade's stop stands under the price it was kept at`);
    }
    if (!(autoRunCeilingPct > autoTakeProfitPct)) {
      c.problems.push(`auto.runCeilingPct (${autoRunCeilingPct}) must be over auto.takeProfitPct (${autoTakeProfitPct}): it is where the take-profit waits while a trade is left open`);
    }
  }
  // The "never worked" cut: its close under the stop's distance, its "worked" under the take-profit's.
  const earlyCutRaw = "earlyCut" in auto ? auto["earlyCut"] : D.earlyCut;
  if (earlyCutRaw !== "off" && earlyCutRaw !== "watch" && earlyCutRaw !== "sell") c.problems.push('auto.earlyCut must be "off", "watch" or "sell"');
  const autoEarlyCut: "off" | "watch" | "sell" = earlyCutRaw === "watch" || earlyCutRaw === "sell" ? earlyCutRaw : "off";
  const autoEarlyCutUnderPct = c.number(auto, "auto", "earlyCutUnderPct", { above: 0, max: 100 }, D.earlyCutUnderPct);
  const autoEarlyCutUpPct = c.number(auto, "auto", "earlyCutUpPct", { above: 0, max: 1000 }, D.earlyCutUpPct);
  if (autoEarlyCut !== "off") {
    if (!(autoEarlyCutUnderPct < autoStopPct)) {
      c.problems.push(`auto.earlyCutUnderPct (${autoEarlyCutUnderPct}) must be under auto.stopPct (${autoStopPct}): a close that far down is the stop's already`);
    }
    if (!(autoEarlyCutUpPct < autoTakeProfitPct)) {
      c.problems.push(`auto.earlyCutUpPct (${autoEarlyCutUpPct}) must be under auto.takeProfitPct (${autoTakeProfitPct}): a trade that far up has been sold`);
    }
  }
  const autoMaxAlertAgeSec = c.number(auto, "auto", "maxAlertAgeSec", { integer: true, min: 5, max: 600 }, D.maxAlertAgeSec);
  const autoMinPrice = c.number(auto, "auto", "minPrice", { min: 0, max: 10000 }, D.minPrice);
  const autoMinRanPct = c.number(auto, "auto", "minRanPct", { min: 0, max: 1000 }, D.minRanPct);
  const autoMinRvol1 = c.number(auto, "auto", "minRvol1", { min: 0, max: 100_000_000 }, D.minRvol1);
  const autoMaxBandWidthPct = c.number(auto, "auto", "maxBandWidthPct", { min: 0, max: 1000 }, D.maxBandWidthPct);
  const autoNeedCloseOverBand = "needCloseOverBand" in auto ? c.boolean(auto, "auto", "needCloseOverBand") : D.needCloseOverBand;
  const autoMaxSpreadPct = c.number(auto, "auto", "maxSpreadPct", { min: 0, max: 100 }, D.maxSpreadPct);
  const autoLogQuotes = "logQuotes" in auto ? c.boolean(auto, "auto", "logQuotes") : D.logQuotes;
  const autoSaveCandles = "saveCandles" in auto ? c.boolean(auto, "auto", "saveCandles") : D.saveCandles;
  const autoSaveFineCandles = "saveFineCandles" in auto ? c.boolean(auto, "auto", "saveFineCandles") : D.saveFineCandles;
  const autoPopCandleMinutes = c.number(auto, "auto", "popCandleMinutes", { integer: true, min: 0, max: 240 }, D.popCandleMinutes);
  const autoDeltaEntryWatch = "deltaEntryWatch" in auto ? c.boolean(auto, "auto", "deltaEntryWatch") : D.deltaEntryWatch;
  const autoDeltaEntryCutPct = c.number(auto, "auto", "deltaEntryCutPct", { min: -100, max: 100 }, D.deltaEntryCutPct);
  const autoDeltaEntryWaitMin = c.number(auto, "auto", "deltaEntryWaitMin", { integer: true, min: 1, max: 60 }, D.deltaEntryWaitMin);
  // Until 2026-12-12 the watch needed `popCandleMinutes` to name another candle than the 1-minute
  // one: it heard only the POPs the automation wrote down and did not decide on. It is told of the
  // plan's own yellow POPs too now (`onYellowPop`), so the plan may read the 1-minute alert beside it.
  const autoDeltaWatch = "deltaWatch" in auto ? c.boolean(auto, "auto", "deltaWatch") : D.deltaWatch;
  const autoBackWatch = "backWatch" in auto ? c.boolean(auto, "auto", "backWatch") : D.backWatch;
  const autoBackMaxCandles = c.number(auto, "auto", "backMaxCandles", { integer: true, min: 1, max: 100 }, D.backMaxCandles);
  const autoBackMaxBandWidthPct = c.number(auto, "auto", "backMaxBandWidthPct", { min: 0, max: 1000 }, D.backMaxBandWidthPct);
  const autoBackLimitPct = c.number(auto, "auto", "backLimitPct", { min: 0, max: 5 }, D.backLimitPct);
  const autoBackTakeProfitPct = c.number(auto, "auto", "backTakeProfitPct", { min: 0.5, max: 100 }, D.backTakeProfitPct);
  const autoBackStopPct = c.number(auto, "auto", "backStopPct", { min: 0.5, max: 50 }, D.backStopPct);
  const autoBackBuy = "backBuy" in auto ? c.boolean(auto, "auto", "backBuy") : D.backBuy;
  const autoBackValidSec = c.number(auto, "auto", "backValidSec", { integer: true, min: 10, max: 3600 }, D.backValidSec);
  const autoBackMaxChasePct = c.number(auto, "auto", "backMaxChasePct", { min: 0, max: 50 }, D.backMaxChasePct);
  const autoBackNeedGreenPop = "backNeedGreenPop" in auto ? c.boolean(auto, "auto", "backNeedGreenPop") : D.backNeedGreenPop;
  const autoBackAnyPop = "backAnyPop" in auto ? c.boolean(auto, "auto", "backAnyPop") : D.backAnyPop;
  const autoBackNeedClose = "backNeedClose" in auto ? c.boolean(auto, "auto", "backNeedClose") : D.backNeedClose;
  const backExitRaw = "backExit" in auto ? auto["backExit"] : D.backExit;
  if (backExitRaw !== "back" && backExitRaw !== "pop") c.problems.push('auto.backExit must be "back" or "pop"');
  const autoBackExit: "back" | "pop" = backExitRaw === "pop" ? "pop" : "back";
  const autoBackPerTicker = c.number(auto, "auto", "backPerTicker", { integer: true, min: 1, max: 10 }, D.backPerTicker);
  const autoPaperOnly = "paperOnly" in auto ? c.boolean(auto, "auto", "paperOnly") : D.paperOnly;
  const tpGraceMs = c.number(auto, "auto", "tpGraceMs", { integer: true, min: 0, max: 60000 }, D.tpGraceMs);
  const stopGraceMs = c.number(auto, "auto", "stopGraceMs", { integer: true, min: 0, max: 60000 }, D.stopGraceMs);
  // Not under a second: every move of a sell is a message to TWS.
  const resellMs = c.number(auto, "auto", "resellMs", { integer: true, min: 1000, max: 60000 }, D.resellMs);
  // A range's amountUsd above limits.maxNotionalUsd is not refused here, unlike order.amountUsd:
  // an owner who lowers the limit for their clicks must not find the bridge unable to start over
  // an automation that is switched off. Such a buy is refused when it is tried, and says why.

  if (c.problems.length > 0) throw new ConfigError(c.problems);

  return {
    auto: {
      windows: autoWindows,
      maxWaiting: autoMaxWaiting,
      maxOrdersPerDay: autoMaxOrders,
      cashUsd: autoCashUsd,
      checkCash: autoCheckCash,
      entryStopPct: autoEntryStopPct,
      entryStopLimitPct: autoEntryStopLimitPct,
      entryValidSec: autoEntryValidSec,
      entryUnfilledSec: autoEntryUnfilledSec,
      entryFrom: autoEntryFrom,
      entryOverHighPct: autoEntryOverHighPct,
      maxTriggerGapPct: autoMaxTriggerGapPct,
      takeProfitPct: autoTakeProfitPct,
      stopPct: autoStopPct,
      stopLimitOffsetPct: autoStopLimitOffsetPct,
      takeProfitPortion: autoTakeProfitPortion,
      stopToEntryAtPct: autoStopToEntryAtPct,
      trailPct: autoTrailPct,
      trailSteps: autoTrailSteps,
      runOverBand: autoRunOverBand,
      runStopPct: autoRunStopPct,
      runCeilingPct: autoRunCeilingPct,
      runBandMinutes: autoRunBandMinutes,
      earlyCut: autoEarlyCut,
      earlyCutUnderPct: autoEarlyCutUnderPct,
      earlyCutUpPct: autoEarlyCutUpPct,
      maxAlertAgeSec: autoMaxAlertAgeSec,
      minPrice: autoMinPrice,
      minRanPct: autoMinRanPct,
      minRvol1: autoMinRvol1,
      maxBandWidthPct: autoMaxBandWidthPct,
      needCloseOverBand: autoNeedCloseOverBand,
      maxSpreadPct: autoMaxSpreadPct,
      logQuotes: autoLogQuotes,
      saveCandles: autoSaveCandles,
      saveFineCandles: autoSaveFineCandles,
      popCandleMinutes: autoPopCandleMinutes,
      deltaEntryWatch: autoDeltaEntryWatch,
      deltaEntryCutPct: autoDeltaEntryCutPct,
      deltaEntryWaitMin: autoDeltaEntryWaitMin,
      deltaWatch: autoDeltaWatch,
      backWatch: autoBackWatch,
      backMaxCandles: autoBackMaxCandles,
      backMaxBandWidthPct: autoBackMaxBandWidthPct,
      backLimitPct: autoBackLimitPct,
      backTakeProfitPct: autoBackTakeProfitPct,
      backStopPct: autoBackStopPct,
      backBuy: autoBackBuy,
      backValidSec: autoBackValidSec,
      backMaxChasePct: autoBackMaxChasePct,
      backNeedGreenPop: autoBackNeedGreenPop,
      backAnyPop: autoBackAnyPop,
      backNeedClose: autoBackNeedClose,
      backExit: autoBackExit,
      backPerTicker: autoBackPerTicker,
      backTrailSteps: autoBackTrailSteps,
      paperOnly: autoPaperOnly,
      tpGraceMs,
      stopGraceMs,
      resellMs,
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
