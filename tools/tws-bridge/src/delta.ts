import type { Candle } from "./link.js";

// The volume delta of a 3-minute candle from the 5-second candles inside it, and the signs the
// operator reads off it (`auto.deltaWatch`, 2026-12-07). The arithmetic is the one of the chart's
// companion indicator (apps/web/src/tv/volume-delta-seconds.pine, at a slice of 5 seconds) and of
// the research (apps/api/scripts/research/ema-vwap/pop_cvd_study.py, tables 6 and 6b): a slice
// counts whole as bought when it closed over its open and as sold when it closed under it; one that
// closed where it opened goes by its close against the slice before, and failing that as the slice
// before went.

/** The chart candle the delta is summed over, in seconds. */
export const DELTA_BAR_SEC = 180;
/** A red delta at least this many times the average size of the candles before it is a big one… */
export const DELTA_BIG_X = 2;
/** …over this many candles before it (fewer when there are fewer). */
export const DELTA_BEFORE = 10;
/** "The high met again": within this of it. */
export const DELTA_NEAR_HIGH = 0.99;

/** One 3-minute candle with its delta: its start (epoch seconds), prices, shares, and how many 5-second candles made it. */
export interface DeltaCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  delta: number;
  slices: number;
}

/**
 * The signs, each a divergence of the price from the delta:
 * - `green_red`: the candle closed over its open and its delta is red (selling inside a green candle);
 * - `green_big_red`: the same with a big red delta;
 * - `high_red`: the highest high since the buy made or met again by a candle whose delta is red;
 * - `weaker_high`: that high met again or passed on under half the delta of the candle that made it
 *   (which was bought into).
 */
export type DeltaSign = "green_red" | "green_big_red" | "high_red" | "weaker_high";

export interface DeltaReading {
  candle: DeltaCandle;
  /** The delta's size against the average size of the candles before it; null when there is none to measure by. */
  times: number | null;
  green: boolean;
  big: boolean;
  signs: DeltaSign[];
}

/** +1 or -1 for each 5-second candle, in order (0 only before the first one that says anything). */
export function sliceSigns(bars: readonly Candle[]): number[] {
  const out: number[] = [];
  let last = 0;
  let prevClose: number | null = null;
  for (const bar of bars) {
    let sign = bar.c > bar.o ? 1 : bar.c < bar.o ? -1 : 0;
    if (sign === 0) sign = prevClose !== null && bar.c > prevClose ? 1 : prevClose !== null && bar.c < prevClose ? -1 : last;
    last = sign;
    prevClose = bar.c;
    out.push(sign);
  }
  return out;
}

/** The 3-minute candles of these 5-second candles (oldest first, clock-aligned), each with its delta. */
export function deltaCandles(bars: readonly Candle[]): DeltaCandle[] {
  const signs = sliceSigns(bars);
  const out: DeltaCandle[] = [];
  bars.forEach((bar, i) => {
    const t = Math.floor(bar.t / DELTA_BAR_SEC) * DELTA_BAR_SEC;
    const sign = signs[i] ?? 0;
    const last = out[out.length - 1];
    if (last !== undefined && last.t === t) {
      last.h = Math.max(last.h, bar.h);
      last.l = Math.min(last.l, bar.l);
      last.c = bar.c;
      last.v += bar.v;
      last.delta += sign * bar.v;
      last.slices += 1;
    } else {
      out.push({ t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v, delta: sign * bar.v, slices: 1 });
    }
  });
  return out;
}

/** The delta as it stood inside a 3-minute candle at one 5-second candle's close. */
export interface DeltaMoment {
  /** That 5-second candle's start (epoch seconds) and close. */
  t: number;
  price: number;
  /** The 3-minute candle's delta so far, that slice included… */
  running: number;
  /** …and the average size of the deltas of the (up to ten) whole candles before it; 0 when there is none. */
  usual: number;
}

/**
 * The delta inside the candles, slice by slice, from the first slice at or after `fromSec`: where
 * it stood just before that moment (`before`: the buy's candle as the buy filled; null when the
 * buy opens a candle or nothing is known of it), and the first moment it was red and at least
 * `DELTA_BIG_X` times the usual size (`bright`: what the chart's indicator draws bright red while
 * the candle is still forming).
 */
export function deltaInside(bars: readonly Candle[], fromSec: number): { before: DeltaMoment | null; bright: DeltaMoment | null } {
  const signs = sliceSigns(bars);
  const whole = deltaCandles(bars);
  let before: DeltaMoment | null = null;
  let bright: DeltaMoment | null = null;
  let candleT = Number.NaN;
  let running = 0;
  let usual = 0;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i] as Candle;
    const t = Math.floor(bar.t / DELTA_BAR_SEC) * DELTA_BAR_SEC;
    if (t !== candleT) {
      candleT = t;
      running = 0;
      const sizes = whole.filter((c) => c.t < t).slice(-DELTA_BEFORE).map((c) => Math.abs(c.delta));
      usual = sizes.length === 0 ? 0 : sizes.reduce((sum, x) => sum + x, 0) / sizes.length;
    }
    running += (signs[i] ?? 0) * bar.v;
    const moment = { t: bar.t, price: bar.c, running, usual };
    if (bar.t < fromSec) {
      // Only a slice of the buy's own candle says how that candle stood as the buy filled.
      before = t === Math.floor(fromSec / DELTA_BAR_SEC) * DELTA_BAR_SEC ? moment : null;
      continue;
    }
    if (usual > 0 && running <= -DELTA_BIG_X * usual) {
      bright = moment;
      break;
    }
  }
  return { before, bright };
}

/**
 * What candle `i` shows. `from` is the candle the buy filled in: the two signs that speak of "the
 * high since the buy" need a candle after it, and look no further back than it.
 */
export function readDelta(candles: readonly DeltaCandle[], from: number, i: number): DeltaReading {
  const candle = candles[i];
  if (candle === undefined) throw new RangeError(`no candle ${i}`);
  const before = candles.slice(Math.max(0, i - DELTA_BEFORE), i).map((c) => Math.abs(c.delta));
  const average = before.length === 0 ? 0 : before.reduce((sum, x) => sum + x, 0) / before.length;
  const times = average > 0 ? Math.abs(candle.delta) / average : null;
  const green = candle.c > candle.o;
  const red = candle.delta < 0;
  const big = red && times !== null && times >= DELTA_BIG_X;
  const signs: DeltaSign[] = [];
  if (green && red) signs.push("green_red");
  if (green && big) signs.push("green_big_red");
  if (i > from && from >= 0) {
    let top = from;
    for (let k = from; k < i; k++) if ((candles[k]?.h ?? 0) > (candles[top]?.h ?? 0)) top = k;
    const maker = candles[top];
    if (maker !== undefined && candle.h >= DELTA_NEAR_HIGH * maker.h) {
      if (red) signs.push("high_red");
      if (maker.delta > 0 && candle.delta < 0.5 * maker.delta) signs.push("weaker_high");
    }
  }
  return { candle, times, green, big, signs };
}
