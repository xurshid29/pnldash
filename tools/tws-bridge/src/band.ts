import type { Candle } from "./link.js";

// The Bollinger band the exit watch holds a take-profit against (`auto.runOverBand`, src/watch.ts):
// the operator's chart band, 20 candles, 2 deviations, the basis an EMA of the closes, on 3-minute
// candles. It is the band of research/ema-vwap/band_break_study.py (`band`), which is what the rule
// was measured with: the basis an EMA that starts at the first close it is given, the deviation the
// one TradingView's `ta.stdev` gives (of the last 20 closes around their own mean, not around the EMA).

/**
 * The band's candles as the rule was first built: three minutes, on the clock's :00, :03, :06 … as
 * the chart draws them. `auto.runBandMinutes` (2026-12-08) sets another length; the arithmetic is
 * the same on any.
 */
export const BAND_BAR_SEC = 180;
/**
 * The candle lengths the band may be read on, in minutes. research/ema-vwap/pop_real_scan.py
 * measured these and 1 minute; 1 is left out: it was behind on one of the two sets of days, and a
 * read a minute for every position is twice the requests of 2-minute candles.
 */
export const BAND_MINUTES = [2, 3, 5] as const;
export const BAND_LENGTH = 20;
export const BAND_MULT = 2;

/** The band as one finished candle left it. */
export interface BandReading {
  /** The candle's start, epoch seconds. */
  t: number;
  high: number;
  close: number;
  basis: number;
  upper: number;
}

/**
 * The band on the last candle that had finished by `nowMs`, from TWS's candles of `barSec` seconds
 * oldest first (the one still forming is left out); null with fewer than `BAND_LENGTH` finished
 * candles, or with a price that is no price.
 */
export function bandAt(candles: readonly Candle[], nowMs: number, barSec: number = BAND_BAR_SEC): BandReading | null {
  const done = candles.filter((candle) => (candle.t + barSec) * 1000 <= nowMs && Number.isFinite(candle.c) && candle.c > 0);
  if (done.length < BAND_LENGTH) return null;
  const k = 2 / (BAND_LENGTH + 1);
  let basis = Number.NaN;
  for (const candle of done) basis = Number.isNaN(basis) ? candle.c : basis + k * (candle.c - basis);
  const window = done.slice(-BAND_LENGTH).map((candle) => candle.c);
  const mean = window.reduce((sum, close) => sum + close, 0) / BAND_LENGTH;
  const variance = window.reduce((sum, close) => sum + (close - mean) ** 2, 0) / BAND_LENGTH;
  const last = done[done.length - 1];
  if (last === undefined || !Number.isFinite(basis)) return null;
  return { t: last.t, high: last.h, close: last.c, basis, upper: basis + BAND_MULT * Math.sqrt(variance) };
}
