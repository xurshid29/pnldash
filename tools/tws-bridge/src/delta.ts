import type { Candle } from "./link.js";

// Volume delta of a 1-minute candle computed from TWS 1-second bars (Option A PULL red-crash-bar
// filter). Uses the same uptick/downtick slice rule as TradingView's RVD indicator
// (apps/web/src/tv/rvol-delta.pine, 1S slices): a slice counts wholly as bought (+v) when
// close > open, sold (-v) when close < open, and flat slices inherit close vs prior close (or
// the previous slice's sign).

/** One clock-aligned 1-minute candle with its 1-second volume delta. */
export interface PullDeltaCandle {
  /** Candle start (epoch seconds, multiple of 60). */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  delta: number;
  /** delta / v * 100, rounded to 0.1%. */
  deltaPct: number;
  /** True when the 1-minute candle closed below its open (red candle). */
  red: boolean;
  /** Number of 1-second slices aggregated into this candle. */
  slices: number;
}

/** +1 or -1 for each slice, in order (0 only before the first slice that establishes direction). */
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

/** Clock-aligned 1-minute candles (oldest first) aggregated from 1-second bars, each with volume delta. */
export function oneMinDeltaCandles(bars: readonly Candle[]): PullDeltaCandle[] {
  const signs = sliceSigns(bars);
  const raw: Array<{ t: number; o: number; h: number; l: number; c: number; v: number; delta: number; slices: number }> = [];
  bars.forEach((bar, i) => {
    const t = Math.floor(bar.t / 60) * 60;
    const sign = signs[i] ?? 0;
    const last = raw[raw.length - 1];
    if (last !== undefined && last.t === t) {
      last.h = Math.max(last.h, bar.h);
      last.l = Math.min(last.l, bar.l);
      last.c = bar.c;
      last.v += bar.v;
      last.delta += sign * bar.v;
      last.slices += 1;
    } else {
      raw.push({ t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v, delta: sign * bar.v, slices: 1 });
    }
  });
  return raw
    .filter((c) => c.v > 0)
    .map((c) => ({
      ...c,
      deltaPct: Math.round((c.delta / c.v) * 1000) / 10,
      red: c.c < c.o,
    }));
}

/**
 * Evaluates the active 1-minute candle's volume delta for a live PULL alert from 1-second bars.
 * If the current forming minute has fewer than 3 slices (e.g. alert arrived at :01/:02), falls
 * back to the immediately preceding minute when available. Returns null if no recent bar has volume.
 */
export function pullCandleDelta(bars: readonly Candle[], nowSec?: number): PullDeltaCandle | null {
  const candles = oneMinDeltaCandles(bars);
  const last = candles[candles.length - 1];
  if (last === undefined) return null;
  if (nowSec !== undefined && nowSec - last.t > 120) return null;
  if (last.slices < 3 && candles.length >= 2) {
    const prev = candles[candles.length - 2];
    if (prev !== undefined && prev.t === last.t - 60 && prev.slices >= 3) return prev;
  }
  return last;
}
