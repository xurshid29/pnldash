// Server-side 1h RTH-only BB-EMA Distance `SQZ` scanner (updated 2026-12-31).
//
// Closes the TradingView watchlist "cold-start gap": when a brand-new stock spikes
// onto our Momentum screener before the operator has copied it into their TradingView
// watchlist, TradingView never sees its 1h SQZ bar close. This service runs the exact
// same math as `bb-ema-distance.pine` v2.9 (4-bar latch, RTH-only 09:30–16:00 ET,
// $1+ min price, dist >= 4%, vol >= 2x, <= 15% off 40-bar high) on Yahoo 15m bars
// aggregated into TradingView-aligned whole-hour ETH 1h bars:
//   1. Cold-start catch-up: when a brand-new ticker lands on Momentum during RTH
//      (after server boot cycle #1), checks the most recently closed 1h RTH bar
//      (<= 60m old) and emits SQZ if it just expanded AND isn't already blown out
//      (dist <= 16%, still above EMA 20 and <= EMA 20 + 15%).
//   2. Hourly bar-close sweep: 25s after each 1h close during RTH (11:00–16:00 ET
//      bar closes, covering 10:00–16:00 ET bars), scans active Momentum tickers not
//      yet confirmed on TradingView.
//   3. Two-way dedup & TV ownership: any real TV webhook today puts the ticker in
//      `tvWatchedToday` so TV's clean chart feed owns it (0 Yahoo calls); and if
//      the scanner fires first, `wasEmittedForBar` lets `POST /api/tv/webhook` drop
//      any late duplicate for the same 1h bar.

import { TV_SETUP, type TvSetupSignal } from './tv-setups.js';

export const SQZ_BAR_SEC = 3600; // 1h whole-hour ETH candles (matches TV `BB-EMA Dist 1 hour` alert)
export const SQZ_TF_STR = '60'; // matches Pine `timeframe.period` on 1h charts

export interface SqzBar {
  /** Bar open timestamp in UTC seconds (matches Pine `time`). */
  openTs: number;
  /** Bar close timestamp in UTC seconds (`openTs + SQZ_BAR_SEC`). */
  closeTs: number;
  high?: number;
  close: number;
  volume?: number;
}

export interface SqzConfig {
  bbLen: number;
  bbMult: number;
  emaLen: number;
  sigLen: number;
  maxCoilPct: number;
  minDistPct: number;
  /** Min expansion margin (`distPct - sigPct`, %) to filter thin-feed Yahoo chop grazes. */
  minHistPct: number;
  /** Min stock price ($) — matches BB-EMA Dist v2.6 default (`1.0`). */
  minPrice: number;
  /** Max % below recent 40-bar high (0 = off; default `15.0` skips deep backside bounces). */
  maxOffHi40Pct: number;
  /** Min RTH bar volume ratio vs prior 20-bar avg (applied when Yahoo bar volume > 0; 0 = off). */
  minVolX: number;
  /** Min live 5m dollar turnover (or session dollar vol on cycle #1) required for Yahoo-scanned SQZ. */
  minUsd5m: number;
  /** Max day SQZ count emitted by the Yahoo scanner (never spam `#4 past cap` dimmed rows). */
  maxDaySqzN: number;
  noAfterHours: boolean;
  /** Restrict alerts to Regular Trading Hours (09:30–16:00 ET), skipping Pre-Market too. */
  rthOnly: boolean;
  /** Max age (s) for a live latest-bar SQZ to emit. */
  liveMaxAgeSec: number;
  /** Max age (s) for a cold-start catch-up SQZ (new Momentum arrival). */
  catchupMaxAgeSec: number;
  /** Max closed bars back for cold-start catch-up (1 = most recently closed 1h bar). */
  catchupMaxBarsBack: number;
  /** Max latest closed-bar distPct allowed for a catch-up SQZ (skip blow-offs). */
  catchupMaxCurrentDistPct: number;
  /** Max live price % above latest EMA 20 allowed for a catch-up SQZ. */
  catchupMaxLiveOverEmaPct: number;
  /** Seconds past each 1h boundary before running the sweep (lets TV fire first + Yahoo settle). */
  sweepDelaySec: number;
}

export const DEFAULT_SQZ_CONFIG: SqzConfig = {
  bbLen: 10,
  bbMult: 2.0,
  emaLen: 20,
  sigLen: 7,
  maxCoilPct: 8.0,
  minDistPct: 4.0, // matches operator's live TV alert setting (`Webhook: min distance = 4.0%`)
  minHistPct: 0.5, // skips 0.1-0.2% Yahoo missing-bar chop flickers
  minPrice: 1.0, // matches BB-EMA Dist v2.9 ($1+)
  maxOffHi40Pct: 15.0, // matches BB-EMA Dist v2.9 (front-side only)
  minVolX: 2.0, // matches BB-EMA Dist v2.9 (2x vs 20-bar avg)
  minUsd5m: 30_000, // skips dead low-liquidity chop
  maxDaySqzN: TV_SETUP.sqz_cap,
  noAfterHours: true, // skip 16:00–20:00 ET AH
  rthOnly: true, // 09:30–16:00 ET only (45d backtest: 1h RTH PF 1.61 vs PM+RTH PF 1.26)
  liveMaxAgeSec: 360,
  catchupMaxAgeSec: 60 * 60,
  catchupMaxBarsBack: 1,
  catchupMaxCurrentDistPct: 16.0,
  catchupMaxLiveOverEmaPct: 15.0,
  sweepDelaySec: 25,
};

export interface SqzDetection {
  barIndex: number;
  openTs: number;
  closeTs: number;
  close: number;
  ema20: number;
  emaPct: number;
  distPct: number;
  sigPct: number;
  lowPct: number;
  volX: number | null;
  offHi40Pct: number | null;
  sqzN: number;
  etDate: string;
}

export interface SqzSeriesSnapshot {
  lastBar: {
    barIndex: number;
    openTs: number;
    closeTs: number;
    close: number;
    ema20: number | null;
    distPct: number | null;
    sigPct: number | null;
  } | null;
  signals: SqzDetection[];
}

export interface MomentumRowRef {
  ticker: string;
  price: number | null;
  vol_5min?: number | null;
  volume?: number | null;
}

/**
 * Estimates active dollar turnover for liquidity gating on Yahoo-scanned tickers.
 * Uses trailing 5-minute dollar volume when available, falling back to cumulative
 * session dollar volume on a brand-new arrival's first poll cycle.
 */
export function rowTurnoverUsd(row: MomentumRowRef): number | null {
  const px = row.price;
  if (px == null || !Number.isFinite(px) || px <= 0) return null;
  if (row.vol_5min != null && Number.isFinite(row.vol_5min) && row.vol_5min >= 0) {
    return row.vol_5min * px;
  }
  if (row.volume != null && Number.isFinite(row.volume) && row.volume >= 0) {
    return row.volume * px;
  }
  return null;
}

export type SqzDeliverFn = (sig: TvSetupSignal) => Promise<boolean>;
export type SqzFetchBarsFn = (ticker: string, nowSec: number) => Promise<SqzBar[] | null>;

const ET_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const ET_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function etDateFromSec(sec: number): string {
  return ET_DATE_FMT.format(new Date(sec * 1000));
}

export function etHourMinFromSec(sec: number): { weekday: string; hour: number; minute: number } {
  const parts = ET_PARTS_FMT.formatToParts(new Date(sec * 1000));
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  // Intl can format midnight as "24" in some ICU builds
  return { weekday, hour: hourRaw === 24 ? 0 : hourRaw, minute };
}

export function isEtWeekendSec(sec: number): boolean {
  const { weekday } = etHourMinFromSec(sec);
  return weekday === 'Sat' || weekday === 'Sun';
}

export function inSqzAlertSession(sec: number, noAfterHours = true, rthOnly = false): boolean {
  const { weekday, hour, minute } = etHourMinFromSec(sec);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const mins = hour * 60 + minute;
  if (rthOnly) return mins >= 9 * 60 + 30 && mins < 16 * 60;
  if (!noAfterHours) return true;
  return hour >= 4 && hour < 16;
}

export function isEtEthSec(sec: number): boolean {
  const { weekday, hour } = etHourMinFromSec(sec);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  return hour >= 4 && hour < 20;
}

function emaSeries(vals: Array<number | null>, len: number): Array<number | null> {
  const out: Array<number | null> = new Array(vals.length).fill(null);
  const alpha = 2 / (len + 1);
  let sum = 0;
  let count = 0;
  let ema: number | null = null;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (v == null || !Number.isFinite(v)) continue;
    if (ema === null) {
      sum += v;
      count += 1;
      if (count === len) {
        ema = sum / len;
        out[i] = ema;
      }
    } else {
      ema = alpha * v + (1 - alpha) * ema;
      out[i] = ema;
    }
  }
  return out;
}

// Population standard deviation (divide by N), matching TradingView `ta.stdev(src, length)`.
function stdevSeries(vals: number[], len: number): Array<number | null> {
  const out: Array<number | null> = new Array(vals.length).fill(null);
  for (let i = len - 1; i < vals.length; i++) {
    let mean = 0;
    for (let j = i - len + 1; j <= i; j++) mean += vals[j];
    mean /= len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const d = vals[j] - mean;
      sq += d * d;
    }
    out[i] = Math.sqrt(sq / len);
  }
  return out;
}

/**
 * Pure detector matching `apps/web/src/tv/bb-ema-distance.pine` v2.11 (`SQZ` alert, including
 * the 4-bar ignition latch, direct squeeze-floor breakout, and RTH-only session gate).
 * Returns the latest closed bar state plus all `SQZ` alerts across the supplied bars.
 */
export function detectSqzBars(
  bars: SqzBar[],
  cfg: SqzConfig = DEFAULT_SQZ_CONFIG,
): SqzSeriesSnapshot {
  const n = bars.length;
  if (n === 0) return { lastBar: null, signals: [] };

  const closes = bars.map((b) => b.close);
  const bbBasis = emaSeries(closes, cfg.bbLen);
  const bbStd = stdevSeries(closes, cfg.bbLen);
  const refMa = emaSeries(closes, cfg.emaLen);

  const distPct: Array<number | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const b = bbBasis[i];
    const s = bbStd[i];
    const r = refMa[i];
    if (b != null && s != null && r != null && r > 0) {
      const upper = b + cfg.bbMult * s;
      distPct[i] = ((upper - r) / r) * 100;
    }
  }

  const sigPct = emaSeries(distPct, cfg.sigLen);
  const signals: SqzDetection[] = [];

  let curDay = '';
  let sqzDayN = 0;
  let sqzArmBars = -1;
  let sqzFired = false;
  let sqzArmLow: number | null = null;

  for (let i = 0; i < n; i++) {
    const bar = bars[i];
    const day = etDateFromSec(bar.openTs);
    if (day !== curDay) {
      curDay = day;
      sqzDayN = 0;
    }
    if (i < 5) continue;

    const d0 = distPct[i];
    const d1 = distPct[i - 1];
    const s0 = sigPct[i];
    const s1 = sigPct[i - 1];
    const r0 = refMa[i];
    const r1 = refMa[i - 1];
    if (d0 == null || d1 == null || s0 == null || s1 == null || r0 == null || r1 == null) {
      sqzArmBars = -1;
      sqzFired = false;
      sqzArmLow = null;
      continue;
    }

    if (d0 <= s0) {
      sqzFired = false;
      sqzArmLow = null;
    }

    const xUp = d1 <= s1 && d0 > s0;
    const bullish = bar.close >= r0;
    const emaRising = r0 >= r1;

    // ta.lowest(distPct, 5)[1] — requires all 5 prior bars to have valid distPct
    let low5 = Infinity;
    let ok5 = true;
    for (let j = i - 5; j < i; j++) {
      const dj = distPct[j];
      if (dj == null) {
        ok5 = false;
        break;
      }
      if (dj < low5) low5 = dj;
    }
    const fromTightSqz = ok5 && (cfg.maxCoilPct <= 0 || low5 <= cfg.maxCoilPct);
    const bullExpand = xUp && bullish && emaRising && fromTightSqz;

    if (bullExpand) {
      sqzArmBars = 0;
      sqzFired = false;
      sqzArmLow = low5;
    } else if (sqzArmBars >= 0) {
      if (!bullish || !emaRising || d0 <= s0 || sqzArmBars >= 4) {
        sqzArmBars = -1;
        sqzArmLow = null;
      } else {
        sqzArmBars += 1;
      }
    }

    // Direct squeeze-floor breakout (Pine v2.11): catches flat-base launches where `dist` crept
    // above `sig` inside the <=4% coil (>4 bars early or while EMA 20 was sloping down) and then
    // bursts out above the squeeze floor on volume. Bar-0 only (no extra latch).
    const sqzFloorVal = Math.max(4.0, cfg.minDistPct);
    const xSqzFloor = d1 <= sqzFloorVal && d0 > sqzFloorVal;
    const sqzFloorBrk = !sqzFired && xSqzFloor && bullish && emaRising && d0 > s0;

    if (sqzFired) continue;
    const prevStillTight = d1 <= 20.0;
    const viaLatch = sqzArmBars >= 0 && (sqzArmBars === 0 || prevStillTight);
    if (!viaLatch && !sqzFloorBrk) continue;

    const distOk = cfg.minDistPct <= 0 || d0 >= cfg.minDistPct;
    const priceOk = cfg.minPrice <= 0 || bar.close >= cfg.minPrice;

    // Front-side check: % below highest high over last 40 bars (matches Pine `ta.highest(high, 40)`).
    let hi40 = 0;
    for (let j = Math.max(0, i - 39); j <= i; j++) {
      const hj = bars[j].high ?? bars[j].close;
      if (hj > hi40) hi40 = hj;
    }
    const offHi40Pct = hi40 > 0 ? ((hi40 - bar.close) / hi40) * 100 : null;
    const offHiOk = cfg.maxOffHi40Pct <= 0 || offHi40Pct == null || offHi40Pct <= cfg.maxOffHi40Pct;

    // Volume surge check (matches Pine `volume / ta.sma(volume, 20)[1]`):
    // Yahoo returns volume=0 on pre-market bars, so only apply when bar.volume > 0 and prior bars have volume.
    let volX: number | null = null;
    if (bar.volume != null && bar.volume > 0 && i >= 20) {
      let sumV = 0;
      let cntV = 0;
      for (let j = i - 20; j < i; j++) {
        const vj = bars[j].volume ?? 0;
        if (vj > 0) { sumV += vj; cntV += 1; }
      }
      if (cntV >= 5 && sumV > 0) {
        volX = bar.volume / (sumV / cntV);
      }
    }
    const volOk = cfg.minVolX <= 0 || volX == null || volX >= cfg.minVolX;

    if (!distOk || !priceOk || !offHiOk || !volOk) continue;

    // Consume latch on bar close (matches Pine v2.11: green dot fires once per expansion wave, webhook gated by session).
    sqzFired = true;
    sqzArmBars = -1;
    const lowForDet = sqzArmLow ?? (ok5 ? low5 : d1);
    sqzArmLow = null;

    if (!inSqzAlertSession(bar.openTs, cfg.noAfterHours, cfg.rthOnly)) continue;

    sqzDayN += 1;
    signals.push({
      barIndex: i,
      openTs: bar.openTs,
      closeTs: bar.closeTs,
      close: bar.close,
      ema20: r0,
      emaPct: ((bar.close / r0) - 1) * 100,
      distPct: d0,
      sigPct: s0,
      lowPct: lowForDet,
      volX,
      offHi40Pct,
      sqzN: sqzDayN,
      etDate: day,
    });
  }

  const lastIdx = n - 1;
  return {
    lastBar: {
      barIndex: lastIdx,
      openTs: bars[lastIdx].openTs,
      closeTs: bars[lastIdx].closeTs,
      close: bars[lastIdx].close,
      ema20: refMa[lastIdx],
      distPct: distPct[lastIdx],
      sigPct: sigPct[lastIdx],
    },
    signals,
  };
}

/**
 * Picks at most one actionable `SQZ` detection for `ticker` on today's ET date:
 *   - Live bar-close: the latest closed bar fired SQZ and closed <= liveMaxAgeSec ago.
 *   - Cold-start catch-up (`isNewArrival = true`): a SQZ fired 1..catchupMaxBarsBack bars
 *     ago (<= catchupMaxAgeSec old) AND the move isn't already blown out or broken below EMA 20.
 */
export function selectActionableSqz(
  snap: SqzSeriesSnapshot,
  nowSec: number,
  isNewArrival: boolean,
  livePrice: number | null,
  cfg: SqzConfig = DEFAULT_SQZ_CONFIG,
): { det: SqzDetection; catchup: boolean } | null {
  const { lastBar, signals } = snap;
  if (!lastBar || signals.length === 0) return null;

  const today = etDateFromSec(nowSec);
  let latestToday: SqzDetection | null = null;
  for (let i = signals.length - 1; i >= 0; i--) {
    if (signals[i].etDate === today) {
      latestToday = signals[i];
      break;
    }
  }
  if (!latestToday) return null;
  if (cfg.maxDaySqzN > 0 && latestToday.sqzN > cfg.maxDaySqzN) return null;
  if (cfg.minHistPct > 0 && (latestToday.distPct - latestToday.sigPct) < cfg.minHistPct) return null;

  const ageSec = nowSec - latestToday.closeTs;
  if (ageSec < -30) return null; // safety guard against clock skew

  // 1. Live bar-close SQZ on the very latest closed 5m candle (identical to TV on bar close).
  if (latestToday.barIndex === lastBar.barIndex && ageSec <= cfg.liveMaxAgeSec) {
    return { det: latestToday, catchup: false };
  }

  // 2. Cold-start catch-up (only on brand-new Momentum arrivals whose SQZ fired right before Finviz picked them up).
  if (!isNewArrival) return null;
  const barsBack = lastBar.barIndex - latestToday.barIndex;
  if (barsBack < 0 || barsBack > cfg.catchupMaxBarsBack) return null;
  if (ageSec > cfg.catchupMaxAgeSec) return null;

  // Guard against already-blown-out or already-broken moves (e.g. +58% BLOW-OFF).
  if (lastBar.distPct == null || lastBar.ema20 == null || !(lastBar.ema20 > 0)) return null;
  if (lastBar.distPct > cfg.catchupMaxCurrentDistPct) return null;

  const px = livePrice != null && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : lastBar.close;
  if (px < lastBar.ema20) return null;
  const overEmaPct = ((px / lastBar.ema20) - 1) * 100;
  if (overEmaPct > cfg.catchupMaxLiveOverEmaPct) return null;

  return { det: latestToday, catchup: true };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function toSqzTvSignal(ticker: string, det: SqzDetection): TvSetupSignal {
  return {
    stage: 'sqz',
    ticker: ticker.toUpperCase(),
    price: det.close,
    mvwap: null,
    px_pct: null,
    day_gain: null,
    ah_gain: null,
    tf: SQZ_TF_STR,
    vol_x: det.volX != null ? round1(det.volX) : null,
    run_pct: null,
    line: null,
    candle_tf: SQZ_TF_STR,
    ema_len: 20,
    ema: det.ema20,
    ema_pct: round1(det.emaPct),
    dist_pct: round1(det.distPct),
    sig_pct: round1(det.sigPct),
    sqz_low_pct: round1(det.lowPct),
    sqz_n: det.sqzN,
  };
}

// Parse Yahoo v8 15m chart JSON and aggregate into deduplicated ascending CLOSED whole-hour
// ETH 1h bars (04:00–20:00 ET, aligned to :00 boundaries to match TradingView `1h` Extended bars;
// Yahoo's native 60m interval splits on :30 during RTH and diverges from TradingView).
export function parseYahoo1hFrom15mChart(json: unknown, nowSec: number): SqzBar[] | null {
  const root = json as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            high?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
    };
  };
  const r0 = root?.chart?.result?.[0];
  const ts = r0?.timestamp ?? [];
  const q = r0?.indicators?.quote?.[0];
  const closes = q?.close ?? [];
  const highs = q?.high ?? [];
  const vols = q?.volume ?? [];
  if (ts.length === 0 || closes.length === 0) return null;

  // Step 1: deduplicate individual 15m sub-bars so duplicate ticks don't double-count volume.
  const sub15 = new Map<number, { t15: number; high: number; close: number; volume: number }>();
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const c = closes[i];
    if (typeof t !== 'number' || c == null || !Number.isFinite(c) || !(c > 0)) continue;
    if (!isEtEthSec(t)) continue;
    const t15 = Math.floor(t / 900) * 900;
    const rawH = highs[i];
    const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : c;
    const rawV = vols[i];
    const v = typeof rawV === 'number' && Number.isFinite(rawV) && rawV >= 0 ? rawV : 0;
    const prev = sub15.get(t15);
    sub15.set(t15, {
      t15,
      high: prev != null ? Math.max(prev.high, h) : h,
      close: c,
      volume: Math.max(prev?.volume ?? 0, v),
    });
  }

  // Step 2: aggregate sorted 15m sub-bars into closed whole-hour 1h ETH candles.
  const sorted15 = [...sub15.values()].sort((a, b) => a.t15 - b.t15);
  const byHour = new Map<number, SqzBar>();
  for (const b of sorted15) {
    const openTs = Math.floor(b.t15 / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    const closeTs = openTs + SQZ_BAR_SEC;
    // Drop the still-open 1h candle (plus 15s grace so Yahoo finishes finalizing the :45–:00 sub-bar).
    if (closeTs > nowSec - 15) continue;
    const prev = byHour.get(openTs);
    byHour.set(openTs, {
      openTs,
      closeTs,
      high: prev?.high != null ? Math.max(prev.high, b.high) : b.high,
      close: b.close,
      volume: (prev?.volume ?? 0) + b.volume,
    });
  }
  const out = [...byHour.values()].sort((a, b) => a.openTs - b.openTs);
  return out.length > 0 ? out : null;
}

const YAHOO_TIMEOUT_MS = 6000;
const MIN_WARMUP_BARS = 40;

async function fetchYahoo15mFor1h(ticker: string, range: string, nowSec: number): Promise<SqzBar[] | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=15m&range=${range}&includePrePost=true`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), YAHOO_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: ctrl.signal });
    if (!res.ok) return null;
    return parseYahoo1hFrom15mChart(await res.json(), nowSec);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchYahoo1hBars(ticker: string, nowSec = Math.floor(Date.now() / 1000)): Promise<SqzBar[] | null> {
  // 1mo of 15m ETH bars yields ~300+ whole-hour 1h bars (ample warmup for 40-bar high & 20 EMA).
  let bars = await fetchYahoo15mFor1h(ticker, '1mo', nowSec);
  if ((bars?.length ?? 0) < MIN_WARMUP_BARS) {
    await new Promise((r) => setTimeout(r, 250));
    const deeper = await fetchYahoo15mFor1h(ticker, '60d', nowSec);
    if (deeper && deeper.length > (bars?.length ?? 0)) bars = deeper;
  }
  return bars;
}

const MAX_CONCURRENCY = 4;
const BATCH_PAUSE_MS = 100;

export class SqzScanner {
  private readonly cfg: SqzConfig;
  private readonly fetchBars: SqzFetchBarsFn;
  private readonly nowSecFn: () => number;
  private deliver: SqzDeliverFn | null = null;

  private day = '';
  /** Momentum tickers already seen today (cold-start arrival check). */
  private seenToday = new Set<string>();
  /**
   * Tickers confirmed to be inside the operator's TradingView watchlist today (any real
   * TV webhook received today, or seeded from today's `tier_events` on boot). TradingView's
   * consolidated chart feed owns these — Yahoo never second-guesses them.
   */
  private tvWatchedToday = new Set<string>();
  /** Latest 5m bar close timestamp already swept across all active Momentum tickers. */
  private lastSweepBarTs = 0;
  /** Latest 5m bar close timestamp fetched per ticker (avoids duplicate Yahoo calls in the same 5m bar). */
  private lastFetchedBar = new Map<string, number>();
  /** Bar close timestamps already emitted by this scanner (`TICKER|closeTs`). */
  private emittedBarKeys = new Set<string>();
  /** Most recent bar close timestamp emitted by this scanner per ticker. */
  private emittedLatestBar = new Map<string, number>();
  /** Most recent bar close timestamp already delivered by TradingView per ticker. */
  private externalLatestBar = new Map<string, number>();
  /** Most recent wall-clock second a TradingView SQZ arrived per ticker. */
  private externalLatestSec = new Map<string, number>();

  private inFlight = false;
  private pendingArrivals = new Map<string, MomentumRowRef>();
  private lastSweepAt: string | null = null;
  private scannedToday = 0;
  private emittedToday = 0;
  private catchupEmittedToday = 0;
  private tvDedupedToday = 0;
  private errorsToday = 0;

  constructor(opts?: {
    config?: Partial<SqzConfig>;
    fetchBars?: SqzFetchBarsFn;
    nowSec?: () => number;
  }) {
    this.cfg = { ...DEFAULT_SQZ_CONFIG, ...(opts?.config ?? {}) };
    this.fetchBars = opts?.fetchBars ?? fetchYahoo1hBars;
    this.nowSecFn = opts?.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }

  setDeliver(fn: SqzDeliverFn): void {
    this.deliver = fn;
  }

  private resetIfNewDay(nowSec: number): void {
    const today = etDateFromSec(nowSec);
    if (this.day === today) return;
    this.day = today;
    this.seenToday.clear();
    this.tvWatchedToday.clear();
    this.lastSweepBarTs = 0;
    this.lastFetchedBar.clear();
    this.emittedBarKeys.clear();
    this.emittedLatestBar.clear();
    this.externalLatestBar.clear();
    this.externalLatestSec.clear();
    this.pendingArrivals.clear();
    this.scannedToday = 0;
    this.emittedToday = 0;
    this.catchupEmittedToday = 0;
    this.tvDedupedToday = 0;
    this.errorsToday = 0;
  }

  /**
   * Marks `ticker` as actively watched by TradingView today (called on ANY real TV webhook,
   * regardless of stage or whether it was weak/quiet/capped). Once TV proves it watches a
   * ticker, Yahoo steps aside for the rest of the day to avoid thin-feed discrepancies.
   */
  noteTvWatched(ticker: string, nowSec = this.nowSecFn()): void {
    this.resetIfNewDay(nowSec);
    this.tvWatchedToday.add(ticker.toUpperCase());
  }

  /** Seeds `tvWatchedToday` at boot from today's DB `tv_setup` tickers so mid-session deploys don't re-scan them. */
  seedTvWatched(tickers: Iterable<string>, nowSec = this.nowSecFn()): void {
    this.resetIfNewDay(nowSec);
    for (const t of tickers) {
      if (t) this.tvWatchedToday.add(t.toUpperCase());
    }
  }

  /** Called by `POST /api/tv/webhook` when TradingView delivers a `sqz` alert. */
  noteExternalSqz(ticker: string, nowSec = this.nowSecFn()): void {
    this.resetIfNewDay(nowSec);
    const t = ticker.toUpperCase();
    this.tvWatchedToday.add(t);
    // Round to nearest 15m boundary so a webhook at :14:59 or :15:02 maps cleanly to :15:00.
    const barTs = Math.round(nowSec / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    this.externalLatestBar.set(t, Math.max(this.externalLatestBar.get(t) ?? 0, barTs));
    this.externalLatestSec.set(t, nowSec);
  }

  /**
   * Returns true if this scanner already emitted a `SQZ` for `ticker` on the same 15m bar
   * (used by `POST /api/tv/webhook` to drop a late TradingView duplicate for the same candle).
   */
  wasEmittedForBar(ticker: string, nowSec = this.nowSecFn()): boolean {
    this.resetIfNewDay(nowSec);
    const t = ticker.toUpperCase();
    const lastBar = this.emittedLatestBar.get(t);
    if (lastBar == null) return false;
    const barTs = Math.round(nowSec / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    if (lastBar === barTs) {
      this.tvDedupedToday += 1;
      return true;
    }
    return false;
  }

  private coveredByExternal(ticker: string, barCloseTs: number, nowSec: number): boolean {
    const extBar = this.externalLatestBar.get(ticker);
    if (extBar != null && extBar === barCloseTs) return true;
    const extSec = this.externalLatestSec.get(ticker);
    if (extSec != null && Math.abs(nowSec - extSec) <= 300) return true;
    return false;
  }

  /**
   * Called at the end of every Momentum poller cycle (fire-and-forget).
   * Safe across restarts: `wasFirstPoll = true` seeds existing tickers without firing old catch-ups.
   */
  onCycle(rows: MomentumRowRef[], wasFirstPoll: boolean): Promise<void> {
    if (!this.deliver) return Promise.resolve();
    const nowSec = this.nowSecFn();
    this.resetIfNewDay(nowSec);

    const closedBarTs = Math.floor(nowSec / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    const closedBarOpenTs = closedBarTs - SQZ_BAR_SEC;
    const secIntoBar = nowSec - closedBarTs;

    // On process startup, seed today's existing Momentum names + current 1h bucket so a
    // mid-session deploy never blasts catch-up alerts for bars that already happened.
    if (wasFirstPoll) {
      for (const r of rows) this.seenToday.add(r.ticker.toUpperCase());
      this.lastSweepBarTs = closedBarTs;
      return Promise.resolve();
    }

    // Active during RTH (or right after the 15:00–16:00 ET closing-hour bar finishes at 16:00:25 ET).
    const sessionActive =
      inSqzAlertSession(nowSec, this.cfg.noAfterHours, this.cfg.rthOnly)
      || (secIntoBar <= this.cfg.liveMaxAgeSec && inSqzAlertSession(closedBarOpenTs, this.cfg.noAfterHours, this.cfg.rthOnly));
    if (!sessionActive || rows.length === 0) {
      return Promise.resolve();
    }

    const newArrivals: MomentumRowRef[] = [];
    for (const r of rows) {
      const t = r.ticker.toUpperCase();
      if (!this.seenToday.has(t)) {
        this.seenToday.add(t);
        newArrivals.push({ ticker: t, price: r.price, vol_5min: r.vol_5min, volume: r.volume });
      }
    }

    const sweepDue = closedBarTs > this.lastSweepBarTs && secIntoBar >= this.cfg.sweepDelaySec;

    if (this.inFlight) {
      // Queue any newly arrived tickers so they are scanned immediately when the current pass finishes.
      for (const a of newArrivals) this.pendingArrivals.set(a.ticker, a);
      return Promise.resolve();
    }

    if (!sweepDue && newArrivals.length === 0 && this.pendingArrivals.size === 0) {
      return Promise.resolve();
    }

    if (sweepDue) this.lastSweepBarTs = closedBarTs;

    // Merge queued arrivals + current arrivals + (if sweepDue) all live Momentum rows.
    const targets = new Map<string, { row: MomentumRowRef; isNewArrival: boolean }>();
    for (const [t, r] of this.pendingArrivals) targets.set(t, { row: r, isNewArrival: true });
    this.pendingArrivals.clear();
    for (const a of newArrivals) targets.set(a.ticker, { row: a, isNewArrival: true });
    if (sweepDue) {
      for (const r of rows) {
        const t = r.ticker.toUpperCase();
        if (!targets.has(t)) {
          targets.set(t, {
            row: { ticker: t, price: r.price, vol_5min: r.vol_5min, volume: r.volume },
            isNewArrival: false,
          });
        }
      }
    }

    return this.runBatch([...targets.values()], closedBarTs, sweepDue);
  }

  private async runBatch(
    items: Array<{ row: MomentumRowRef; isNewArrival: boolean }>,
    closedBarTs: number,
    isSweep: boolean,
  ): Promise<void> {
    this.inFlight = true;
    try {
      const nowSec = this.nowSecFn();
      if (isSweep) this.lastSweepAt = new Date(nowSec * 1000).toISOString();

      for (let i = 0; i < items.length; i += MAX_CONCURRENCY) {
        const slice = items.slice(i, i + MAX_CONCURRENCY);
        await Promise.all(slice.map((item) => this.checkOne(item.row, item.isNewArrival, closedBarTs)));
        if (i + MAX_CONCURRENCY < items.length) {
          await new Promise((r) => setTimeout(r, BATCH_PAUSE_MS));
        }
      }
    } finally {
      this.inFlight = false;
    }
  }

  private async checkOne(row: MomentumRowRef, isNewArrival: boolean, closedBarTs: number): Promise<void> {
    const ticker = row.ticker.toUpperCase();
    const nowSec = this.nowSecFn();

    // TradingView owns every ticker it is already watching today (prevents thin Yahoo bar mismatches).
    if (this.tvWatchedToday.has(ticker)) {
      this.tvDedupedToday += 1;
      return;
    }

    // If TradingView already delivered SQZ for this 5m bar, skip the Yahoo fetch altogether.
    if (this.coveredByExternal(ticker, closedBarTs, nowSec)) {
      this.tvDedupedToday += 1;
      return;
    }

    // Liquidity guard: skip ultra-thin dead-chop tickers where Yahoo pre-market bars drop ticks.
    if (this.cfg.minUsd5m > 0) {
      const turnover = rowTurnoverUsd(row);
      if (turnover !== null && turnover < this.cfg.minUsd5m) return;
    }

    // Don't re-fetch the same ticker twice for the same closed 5m bar unless it's a brand-new arrival.
    if (!isNewArrival && this.lastFetchedBar.get(ticker) === closedBarTs) return;

    const bars = await this.fetchBars(ticker, nowSec);
    if (!bars) {
      this.errorsToday += 1;
      return;
    }
    this.lastFetchedBar.set(ticker, closedBarTs);
    this.scannedToday += 1;

    const snap = detectSqzBars(bars, this.cfg);
    const pick = selectActionableSqz(snap, nowSec, isNewArrival, row.price, this.cfg);
    if (!pick) return;

    const { det, catchup } = pick;
    const barKey = `${ticker}|${det.closeTs}`;
    if (this.emittedBarKeys.has(barKey)) return;
    if (this.coveredByExternal(ticker, det.closeTs, nowSec)) {
      this.tvDedupedToday += 1;
      return;
    }

    this.emittedBarKeys.add(barKey);
    this.emittedLatestBar.set(ticker, Math.max(this.emittedLatestBar.get(ticker) ?? 0, det.closeTs));

    const sig = toSqzTvSignal(ticker, det);
    try {
      const delivered = await this.deliver!(sig);
      if (delivered) {
        this.emittedToday += 1;
        if (catchup) this.catchupEmittedToday += 1;
        console.log(
          `[sqz-scan] ${catchup ? 'catch-up' : 'live'} 1h SQZ #${det.sqzN} ${ticker} $${det.close.toFixed(4)} ` +
          `(dist +${det.distPct.toFixed(1)}% > sig +${det.sigPct.toFixed(1)}%, coil ${det.lowPct.toFixed(1)}%` +
          `${det.volX != null ? `, vol ${det.volX.toFixed(1)}x` : ''}, ` +
          `ema20 $${det.ema20.toFixed(4)} ${det.emaPct >= 0 ? '+' : ''}${det.emaPct.toFixed(1)}%)`,
        );
      }
    } catch (err) {
      this.errorsToday += 1;
      console.error(`[sqz-scan] deliver failed for ${ticker}:`, err instanceof Error ? err.message : err);
    }
  }

  status() {
    return {
      enabled: this.deliver !== null,
      tf: SQZ_TF_STR === '60' ? '1h' : `${SQZ_TF_STR}m`,
      rth_only: this.cfg.rthOnly,
      day: this.day || null,
      seen_today: this.seenToday.size,
      tv_watched_today: this.tvWatchedToday.size,
      last_sweep_at: this.lastSweepAt,
      scanned_today: this.scannedToday,
      emitted_today: this.emittedToday,
      catchup_emitted_today: this.catchupEmittedToday,
      tv_deduped_today: this.tvDedupedToday,
      errors_today: this.errorsToday,
    };
  }
}

export const sqzScanner = new SqzScanner();
