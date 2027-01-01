import type { EnrichedRow } from '../api/types';
import { num } from './format';

export type MomentumSortKey =
  | 'ticker'
  | 'grade'
  | 'heat'
  | 'change_pct'
  | 'float_m'
  | 'volume'
  | 'usd_5m'
  | 'rel_vol_1min'
  | 'rel_vol_5min'
  | 'rel_volume'
  | 'price'
  | 'mcap_m'
  | 'country'
  | 'first_seen_at';

export type SortDir = 'ascend' | 'descend';

export interface MomentumSort {
  key: MomentumSortKey;
  dir: SortDir;
}

export type QuickMinPrice = 0 | 1 | 2 | 3;
export const QUICK_MIN_PRICES: readonly (1 | 2 | 3)[] = [1, 2, 3];

export interface MomentumQuickFilters {
  minPrice: QuickMinPrice;
  aboveVwap: boolean;
  maxFloat20: boolean;
  minUsd5_250k: boolean;
  noDumps: boolean;
}

const SORT_STORAGE_KEY = 'momentumTable.sort';
const FILTERS_STORAGE_KEY = 'momentumTable.quickFilters';

export const DEFAULT_MOMENTUM_SORT: MomentumSort = { key: 'grade', dir: 'descend' };
export const DEFAULT_QUICK_FILTERS: MomentumQuickFilters = {
  minPrice: 0,
  aboveVwap: false,
  maxFloat20: false,
  minUsd5_250k: false,
  noDumps: false,
};

const VALID_SORT_KEYS = new Set<string>([
  'ticker', 'grade', 'heat', 'change_pct', 'float_m', 'volume', 'usd_5m',
  'rel_vol_1min', 'rel_vol_5min', 'rel_volume', 'price', 'mcap_m', 'country', 'first_seen_at',
]);

export function loadMomentumSort(): MomentumSort {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return DEFAULT_MOMENTUM_SORT;
    const v = JSON.parse(raw) as Partial<MomentumSort>;
    if (typeof v.key === 'string' && VALID_SORT_KEYS.has(v.key) && (v.dir === 'ascend' || v.dir === 'descend')) {
      return { key: v.key as MomentumSortKey, dir: v.dir };
    }
  } catch { /* private mode */ }
  return DEFAULT_MOMENTUM_SORT;
}

export function saveMomentumSort(s: MomentumSort): void {
  try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

export function loadQuickFilters(): MomentumQuickFilters {
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return DEFAULT_QUICK_FILTERS;
    const v = JSON.parse(raw) as Record<string, unknown>;
    const rawMin = v.minPrice;
    const minPrice: QuickMinPrice =
      rawMin === 1 || rawMin === 2 || rawMin === 3
        ? rawMin
        : rawMin === 0
          ? 0
          : v.minPrice1 === true
            ? 1
            : 0;
    return {
      minPrice,
      aboveVwap: v.aboveVwap === true,
      maxFloat20: v.maxFloat20 === true,
      minUsd5_250k: v.minUsd5_250k === true,
      noDumps: v.noDumps === true,
    };
  } catch { /* private mode */ }
  return DEFAULT_QUICK_FILTERS;
}

export function saveQuickFilters(f: MomentumQuickFilters): void {
  try { localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(f)); } catch { /* private mode */ }
}

/**
 * Exact relative 1-minute price return (%) derived from `change_pct` and `chg_delta_1min`.
 * Unlike raw daily-change points (`chg_delta_1min`), `-1.5%` means the same 1-minute drop
 * whether the stock is up +8% or +125% on the day.
 */
export function move1mPct(row: Pick<EnrichedRow, 'change_pct' | 'chg_delta_1min'>): number | null {
  const d = num(row.chg_delta_1min);
  if (d == null) return null;
  const chg = num(row.change_pct);
  if (chg == null) return d;
  const prevBase = 100 + chg - d;
  if (prevBase <= 1) return d;
  return (d / prevBase) * 100;
}

/** Estimated trailing 5-minute dollar turnover (`vol_5min * price`), or null if unavailable. */
export function usd5m(row: Pick<EnrichedRow, 'vol_5min' | 'price'>): number | null {
  const v5 = num(row.vol_5min);
  const px = num(row.price);
  if (v5 == null || px == null || v5 < 0 || px <= 0) return null;
  return v5 * px;
}

/** Distance of current price vs session/anchored VWAP in %, or null if unavailable. */
export function vsVwapPct(row: Pick<EnrichedRow, 'price' | 'vwap'>): number | null {
  const px = num(row.price);
  const v = num(row.vwap);
  if (px == null || v == null || px <= 0 || v <= 0) return null;
  return ((px / v) - 1) * 100;
}

/**
 * True when a stock's 1-minute volume burst is sell-side pressure / dumping:
 * dropped >= 1.0% in the last minute, OR already faded >= 8% off its 10m high while still ticking down.
 */
export function isSellingBurst(row: Pick<EnrichedRow, 'change_pct' | 'chg_delta_1min' | 'grade_faded' | 'off_high_pct'>): boolean {
  const m1 = move1mPct(row);
  if (m1 == null) return false;
  if (m1 <= -1.0) return true;
  const faded = row.grade_faded === true || (row.off_high_pct != null && row.off_high_pct <= -8);
  return faded && m1 < 0;
}

/** True when a row is actively dumping, deeply faded off its 10m high, or marked as a burned pump-and-dump. */
export function isDumpingRow(
  row: Pick<EnrichedRow, 'change_pct' | 'chg_delta_1min' | 'grade_faded' | 'off_high_pct'>,
  warned: boolean,
): boolean {
  if (warned) return true;
  if (row.grade_faded === true) return true;
  if (row.off_high_pct != null && row.off_high_pct <= -8) return true;
  const m1 = move1mPct(row);
  return m1 != null && m1 <= -1.5;
}

/**
 * Signed directional sort score for `RVol 1m`:
 * - Positive (bullish / flat) bursts rank first in descending order by `rel_vol_1min`.
 * - Zero / lull ticks (Finviz pre-market snapshot pause) sit cleanly in the middle,
 *   tie-broken gently by `rel_vol_5min` so active names like 600% 5m RVol stay above dead 0%/0% names.
 * - Red sell-offs / dumps carry negative values (`-rel_vol_1min`), sinking below green bursts
 *   on descending sort (and rising to the top on ascending sort if the operator inspects dumps).
 */
export function rvol1mSortKey(row: EnrichedRow): number | null {
  const r1 = num(row.rel_vol_1min);
  const r5 = num(row.rel_vol_5min);
  if (r1 == null && r5 == null) return null;
  const v1 = r1 ?? 0;
  if (v1 > 0 && isSellingBurst(row)) {
    return -(v1 + 1);
  }
  if (v1 > 0) {
    return v1 + 1;
  }
  // v1 === 0 (or null with r5 present): keep in [0, 0.999] ordered by RVol 5m so it stays below
  // any live positive 1m burst (> 1) and above any negative dump (< -1).
  const tie = r5 != null && r5 > 0 ? Math.min(0.99, Math.log10(1 + r5) / 10) : 0;
  return tie;
}

function gradeSortKey(row: EnrichedRow): number | null {
  if (row.grade_score == null) return null;
  return row.grade_faded ? Math.min(row.grade_score, 1.5649) : row.grade_score;
}

function numericSortValue(row: EnrichedRow, key: MomentumSortKey): number | null {
  switch (key) {
    case 'grade': return gradeSortKey(row);
    case 'heat': return num(row.heat);
    case 'change_pct': return num(row.change_pct);
    case 'float_m': return num(row.float_m);
    case 'volume': return num(row.volume);
    case 'usd_5m': return usd5m(row);
    case 'rel_vol_1min': return rvol1mSortKey(row);
    case 'rel_vol_5min': return num(row.rel_vol_5min);
    case 'rel_volume': return num(row.rel_volume);
    case 'price': return num(row.price);
    case 'mcap_m': return num(row.mcap_m);
    case 'first_seen_at': {
      const t = Date.parse(row.first_seen_at);
      return Number.isFinite(t) ? t : null;
    }
    default: return null;
  }
}

export function compareMomentumRows(a: EnrichedRow, b: EnrichedRow, sort: MomentumSort): number {
  const sign = sort.dir === 'ascend' ? 1 : -1;
  if (sort.key === 'ticker') {
    return sign * a.ticker.localeCompare(b.ticker);
  }
  if (sort.key === 'country') {
    const ca = a.country?.trim() ?? '';
    const cb = b.country?.trim() ?? '';
    if (!ca && !cb) return a.ticker.localeCompare(b.ticker);
    if (!ca) return 1;  // nulls/blanks always last
    if (!cb) return -1;
    const cmp = ca.localeCompare(cb);
    return cmp !== 0 ? sign * cmp : a.ticker.localeCompare(b.ticker);
  }
  const va = numericSortValue(a, sort.key);
  const vb = numericSortValue(b, sort.key);
  if (va == null && vb == null) return a.ticker.localeCompare(b.ticker);
  if (va == null) return 1;  // nulls always last regardless of direction
  if (vb == null) return -1;
  if (va !== vb) return sign * (va - vb);
  // Deterministic secondary tie-breaker so rows never jitter on ties.
  const ga = gradeSortKey(a) ?? -99;
  const gb = gradeSortKey(b) ?? -99;
  if (ga !== gb) return gb - ga;
  return a.ticker.localeCompare(b.ticker);
}

/**
 * Sorts rows by `sort`, or preserves `frozenOrder` while frozen (appending newly arrived tickers
 * at the bottom in their normal sorted order so existing rows never shift under the cursor).
 */
export function orderMomentumRows(
  rows: EnrichedRow[],
  sort: MomentumSort,
  frozenOrder: string[] | null,
): EnrichedRow[] {
  if (frozenOrder == null) {
    return [...rows].sort((a, b) => compareMomentumRows(a, b, sort));
  }
  const rank = new Map<string, number>();
  frozenOrder.forEach((t, i) => rank.set(t, i));
  return [...rows].sort((a, b) => {
    const ra = rank.get(a.ticker);
    const rb = rank.get(b.ticker);
    if (ra != null && rb != null) return ra - rb;
    if (ra != null) return -1;
    if (rb != null) return 1;
    return compareMomentumRows(a, b, sort);
  });
}
