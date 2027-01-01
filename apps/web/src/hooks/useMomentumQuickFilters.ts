import { useEffect, useState } from 'react';
import type { CyclePayload, EnrichedRow, OpportunityAlert } from '../api/types';
import { num } from '../utils/format';
import {
  isDumpingRow,
  loadQuickFilters,
  saveQuickFilters,
  usd5m,
  type MomentumQuickFilters,
} from '../utils/momentumTable';

// Shared Momentum quick-filter bar state (≥ $1, > VWAP, ≤ 20M, ≥ $250K, No dumps)
// synced across the Momentum table, the 📐 Setups sidebar, and dashboard setup
// toasts/sounds — device-local, matching useTvMomoOnly.
const STORAGE_KEY = 'momentumTable.quickFilters';
const CHANGE_EVENT = 'momentum-quick-filters-changed';

let current: MomentumQuickFilters = loadQuickFilters();

export function getMomentumQuickFilters(): MomentumQuickFilters {
  return current;
}

export function setMomentumQuickFilters(next: MomentumQuickFilters): void {
  current = next;
  saveQuickFilters(next);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export type QuickBoolFilterKey = Exclude<keyof MomentumQuickFilters, 'minPrice'>;

export function toggleMomentumQuickFilter(key: QuickBoolFilterKey): void {
  setMomentumQuickFilters({ ...current, [key]: !current[key] });
}

export function toggleMomentumMinPrice(price: 1 | 2 | 3): void {
  setMomentumQuickFilters({ ...current, minPrice: current.minPrice === price ? 0 : price });
}

export function activeQuickFilterLabels(f: MomentumQuickFilters): string[] {
  const out: string[] = [];
  if (f.minPrice > 0) out.push(`≥ $${f.minPrice}`);
  if (f.aboveVwap) out.push('> VWAP');
  if (f.maxFloat20) out.push('≤ 20M');
  if (f.minUsd5_250k) out.push('≥ $250K');
  if (f.noDumps) out.push('No dumps');
  return out;
}

/**
 * Evaluates the Momentum quick filters for a sidebar setup card or incoming setup alert.
 * - `≥ $1/$2/$3` uses the live Momentum price when on-screen, falling back to the alert's own price
 *   (so off-Momentum 1h/2h/4h/D SQZ cards under the price floor are filtered too).
 * - `No dumps` checks Momentum dump state when on-screen, plus burned/avoid warnings everywhere.
 * - `> VWAP`, `≤ 20M`, `≥ $250K` apply whenever the ticker has a live Momentum row.
 */
export function passesSetupQuickFilters(
  row: EnrichedRow | undefined,
  alertPrice: number | null,
  warned: boolean,
  f: MomentumQuickFilters,
): boolean {
  if (f.minPrice > 0) {
    const px = num(row?.price) ?? (alertPrice != null && Number.isFinite(alertPrice) && alertPrice > 0 ? alertPrice : null);
    if (px != null ? px < f.minPrice : row != null) return false;
  }
  if (f.noDumps) {
    if (warned) return false;
    if (row != null && isDumpingRow(row, false)) return false;
  }
  if (row != null) {
    if (f.aboveVwap && row.above_vwap === false) return false;
    if (f.maxFloat20) {
      const fl = num(row.float_m);
      if (fl != null && fl > 20) return false;
    }
    if (f.minUsd5_250k) {
      const u5 = usd5m(row);
      if (u5 == null || u5 < 250_000) return false;
    }
  }
  return true;
}

/** True when an incoming 📐 setup alert should stay silent under the active quick filters. */
export function mutedByQuickFilters(a: OpportunityAlert, payload: CyclePayload): boolean {
  const f = current;
  if (f.minPrice === 0 && !f.aboveVwap && !f.maxFloat20 && !f.minUsd5_250k && !f.noDumps) return false;
  const row = (payload.rows ?? []).find((r) => r.ticker === a.ticker);
  const alertPrice = a.price ?? a.setup?.ema ?? null;
  return !passesSetupQuickFilters(row, alertPrice, false, f);
}

export function useMomentumQuickFilters(): [
  MomentumQuickFilters,
  (key: QuickBoolFilterKey) => void,
  (price: 1 | 2 | 3) => void,
] {
  const [filters, setFilters] = useState<MomentumQuickFilters>(current);
  useEffect(() => {
    const sync = () => setFilters(current);
    const fromOtherTab = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      current = loadQuickFilters();
      sync();
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', fromOtherTab);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', fromOtherTab);
    };
  }, []);
  return [filters, toggleMomentumQuickFilter, toggleMomentumMinPrice];
}
