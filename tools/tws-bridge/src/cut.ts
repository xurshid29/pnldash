import type { Candle } from "./link.js";

// The "never worked" cut (`auto.earlyCut`, src/watch.ts): the one early exit of
// research/ema-vwap/pop_early_exit_study.py that stood ahead of the plain stop on the replica's
// week (`never_worked(3, 3)` there), on the candles it was measured on: three minutes, on the
// clock's :00, :03, :06 … whatever the band's own candles are (`auto.runBandMinutes`).
//
// A trade "never worked" at a candle's close when that candle closed far enough under what the
// shares cost and no price since the buy has been far enough over it. The highest price is taken
// over every candle from a first one on, the one still forming among them. Which candle is the
// first is the watch's to say (src/watch.ts, `cutFor`): the one the buy filled in, whole, as in the
// research (a buy stop fills on the way up, so a high over the buy inside that candle came with
// the buy or after it); or, when the fill may have been heard of late, the one the buy was placed
// in, which can only err towards "worked", that is towards leaving the trade to its stop.

/** The cut's candles: three minutes. */
export const CUT_BAR_SEC = 180;

/** What the trade's candles say. */
export interface CutReading {
  /** The last candle that had finished: its start, epoch seconds, and its close. Null when none had. */
  last: { t: number; close: number } | null;
  /** The highest high over all of them, the one still forming counted, and the start of the candle it is in. */
  best: number;
  bestT: number;
  /** How many had finished. */
  candles: number;
}

/**
 * The candles from the one that holds `fromMs` on, out of TWS's candles oldest first, as they stood
 * at `nowMs`; null when there is none, or one of them holds a price that is no price.
 */
export function cutAt(candles: readonly Candle[], nowMs: number, fromMs: number): CutReading | null {
  const first = Math.floor(fromMs / 1000 / CUT_BAR_SEC) * CUT_BAR_SEC;
  const since = candles.filter((candle) => candle.t >= first);
  if (since.length === 0) return null;
  let best = 0;
  let bestT = first;
  let last: CutReading["last"] = null;
  let done = 0;
  for (const candle of since) {
    if (!Number.isFinite(candle.h) || !Number.isFinite(candle.c) || !(candle.h > 0) || !(candle.c > 0)) return null;
    if (candle.h > best) {
      best = candle.h;
      bestT = candle.t;
    }
    if ((candle.t + CUT_BAR_SEC) * 1000 > nowMs) continue;
    last = { t: candle.t, close: candle.c };
    done += 1;
  }
  return { last, best, bestT, candles: done };
}

/** The cut's two prices for shares that cost `cost`: the close it needs, and the price a trade that worked has seen. */
export function cutLevels(cost: number, underPct: number, upPct: number): { under: number; up: number } {
  return { under: cost * (1 - underPct / 100), up: cost * (1 + upPct / 100) };
}
