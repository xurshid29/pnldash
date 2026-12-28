import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { tvApi } from '../api/tv';
import { tvSymbolSync } from '../api/tvSymbols';
import type { CyclePayload } from '../api/types';
import { useHiddenTickers } from './useHiddenTickers';

// The TradingView watchlist the alerts run on is pasted in by hand (TradingView
// has no watchlist API), and the alerts only see names that are on it. This hook
// remembers what the last Copy list / Download held (this browser) and flags
// today's Momentum screen names that weren't in it — a name that wasn't a runner
// yet goes unwatched all day otherwise (MI 2026-10-05: +634%, no alerts).
// Watchlist alerts pick up added symbols by themselves; no alert recreation.
const LIST_KEY = 'tvList.lastCopied';
const CHANGE_EVENT = 'tv-watchlist-copied-changed';

export interface CopiedList {
  at: number;
  symbols: string[]; // bare tickers
}

export const bareSym = (s: string) => s.replace(/^[A-Z_]+:/i, '').toUpperCase();

function loadCopied(): CopiedList | null {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    return raw ? (JSON.parse(raw) as CopiedList) : null;
  } catch {
    return null;
  }
}

let current: CopiedList | null = loadCopied();

/** Replace the remembered TV watchlist (full Copy / Download) or append to it (Copy new). */
export function saveCopiedTvList(symbols: string[], addTo: CopiedList | null = null): CopiedList {
  const v: CopiedList = {
    at: Date.now(),
    symbols: [...new Set([...(addTo?.symbols ?? []), ...symbols.map(bareSym)])],
  };
  current = v;
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(v));
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return v;
}

export function useTvWatchlistSync(payload: CyclePayload | null) {
  const [copied, setCopied] = useState<CopiedList | null>(current);
  const { hidden } = useHiddenTickers();
  const hiddenKey = [...hidden].sort().join(',');

  useEffect(() => {
    const sync = () => setCopied(current);
    const fromOtherTab = (e: StorageEvent) => {
      if (e.key !== LIST_KEY) return;
      current = loadCopied();
      sync();
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', fromOtherTab);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', fromOtherTab);
    };
  }, []);

  // Today's screen names come first in the server's list (`today` of them).
  const { data: tvList } = useQuery({
    queryKey: ['tv', 'watchlist'],
    queryFn: () => tvApi.watchlist(),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });

  // Newly appeared Momentum stocks not yet in the operator's TradingView watchlist:
  // combine live SSE `payload.rows` (20s latency — instant!) with earlier-today `tvList`
  // names so hot new movers show up immediately instead of waiting 5–15 min.
  // Order live >= $1 movers (highest change_pct first) at the front so the best setups
  // always appear first.
  const missing = useMemo(() => {
    if (!copied) return [];
    const have = new Set(copied.symbols);
    const seen = new Set<string>();
    const out: string[] = [];
    const push = (sym: string) => {
      const bare = bareSym(sym);
      if (!bare || have.has(bare) || hidden.has(bare) || seen.has(bare)) return;
      seen.add(bare);
      out.push(sym.includes(':') ? sym : tvSymbolSync(bare));
    };
    const liveRows = [...(payload?.rows ?? [])].sort((a, b) => {
      const aOk = (a.price ?? 0) >= 1 ? 1 : 0;
      const bOk = (b.price ?? 0) >= 1 ? 1 : 0;
      if (aOk !== bOk) return bOk - aOk;
      return (b.change_pct ?? -Infinity) - (a.change_pct ?? -Infinity);
    });
    for (const r of liveRows) push(r.ticker);
    if (tvList) {
      for (const sym of tvList.symbols.slice(0, tvList.today)) push(sym);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hiddenKey stands in for the Set
  }, [payload?.rows, tvList, copied, hiddenKey]);

  const copyNew = useCallback(async (): Promise<number> => {
    const syms = missing.map((s) => (s.includes(':') ? s : tvSymbolSync(bareSym(s))));
    if (syms.length === 0) return 0;
    await navigator.clipboard.writeText(syms.join(','));
    saveCopiedTvList(syms, current);
    return syms.length;
  }, [missing]);

  return { copied, missing, copyNew };
}
