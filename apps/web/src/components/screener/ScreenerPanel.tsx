import { useEffect, useMemo, useRef, useState } from 'react';
import { App, Table, Tabs, Tag, Typography, Tooltip, Badge, Button, Space, Popover, List } from 'antd';
import { FilterOutlined, CloseOutlined, CopyOutlined, EyeInvisibleOutlined, PushpinOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType, TableProps } from 'antd/es/table';
import { LEAN_COMPONENT_FLAGS, type CatalystInfo, type CyclePayload, type EnrichedRow, type RowStatus, type TradingSession } from '../../api/types';
import { useSelection } from '../../context/SelectionContext';
import { useLayout } from '../../context/LayoutContext';
import { useHiddenTickers } from '../../hooks/useHiddenTickers';
import { useTwsBridge } from '../../hooks/useTwsBridge';
import { bridgeArmedActive, bridgeOrderLive } from '../../api/twsBridge';
import { TickerLink } from '../common/TickerLink';
import { TickerLinks } from '../common/TickerLinks';
import { GradeCell } from '../common/GradeCell';
import { WatchlistStar } from '../common/WatchlistStar';
import { CatalystBadge } from '../common/CatalystBadge';
import { ShelfBadge } from '../common/ShelfBadge';
import { WarningBadge, useIsWarned } from '../common/WarningBadge';
import { fmtPct, fmtFloat, fmtPrice, fmtVolume, fmtUsdCompact, fmtMcap, fmtRelVol, fmtBigPct, num, isFreshArrival } from '../../utils/format';
import {
  isDumpingRow,
  isSellingBurst,
  loadMomentumSort,
  loadQuickFilters,
  move1mPct,
  orderMomentumRows,
  saveMomentumSort,
  saveQuickFilters,
  usd5m,
  vsVwapPct,
  type MomentumQuickFilters,
  type MomentumSort,
  type MomentumSortKey,
  type SortDir,
} from '../../utils/momentumTable';
import { FiltersDialog } from './FiltersDialog';
import { CatalystNewsModal } from './CatalystNewsModal';
import { SwingTable } from './SwingTable';
import { ContinuationTable } from './ContinuationTable';
import { HistoryByDayPanel } from './HistoryByDayPanel';
import { OutcomesPanel } from './OutcomesPanel';
import { EmaReclaimPanel } from './EmaReclaimPanel';
import { MacdMomoPanel } from './MacdMomoPanel';
import { MomoSetupsPanel } from './MomoSetupsPanel';
import { EdgePanel } from './EdgePanel';
import { WatchlistPanel } from './WatchlistPanel';
import { useWatchlist } from '../../hooks/useWatchlist';
import { bareSym, useTvWatchlistSync } from '../../hooks/useTvWatchlistSync';
import { tvSymbols } from '../../api/tvSymbols';

const { Text } = Typography;

interface ScreenerPanelProps {
  payload: CyclePayload | null;
  connected: boolean;
}

const STATUS_COLOR: Record<NonNullable<RowStatus>, string> = {
  NEW: 'blue',
  ACC: 'orange',
  UP: 'green',
  NEWS: 'purple',
};

const SESSION_LABEL: Record<TradingSession, string> = {
  premarket: 'pre-market',
  regular: 'market',
  afterhours: 'after-hours',
  closed: 'closed',
};

const SESSION_COLOR: Record<TradingSession, string> = {
  premarket: '#1890ff',
  regular: '#52c41a',
  afterhours: '#faad14',
  closed: '#8c8c8c',
};

type ScreenerTab = 'momo' | 'setups' | 'ema' | 'momentum' | 'edge' | 'swing' | 'outcomes' | 'continuation' | 'history' | 'watchlist';

// First-appeared time in the operator's TZ (UTC+5), HH:MM, plus how long ago.
// The "ago" is the staleness cue: a top-of-list +600% name first seen 9h ago is
// a stale leftover, not a fresh mover.
const APPEARED_TZ = 'Asia/Tashkent'; // UTC+5, no DST

// Heat value — colour-tiered like a temperature so the eye catches the hot
// (fresh/rising) rows at the top of the default sort.
function HeatCell({ heat }: { heat: number }) {
  const color = heat >= 60 ? '#ff4d4f' : heat >= 40 ? '#fa8c16' : heat >= 20 ? '#fadb14' : '#8c8c8c';
  return (
    <Tooltip title="Activity now: freshness + acceleration + VWAP reclaim + 5m-RVol + 1m+5m burst + fresh news">
      <span style={{ color, fontWeight: 700 }}>{heat}</span>
    </Tooltip>
  );
}

function AppearedCell({ iso }: { iso: string | null }) {
  if (!iso) return <Text type="secondary">—</Text>;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return <Text type="secondary">—</Text>;
  const hhmm = t.toLocaleTimeString('en-GB', {
    timeZone: APPEARED_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const mins = Math.max(0, Math.round((Date.now() - t.getTime()) / 60000));
  const ago = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`;
  // Older than ~2h on a momentum runner = likely past its move; dim it.
  const stale = mins >= 120;
  return (
    <Tooltip title={`First appeared ${hhmm} (UTC+5) · ${ago} ago`}>
      <span style={{ lineHeight: 1.15, display: 'inline-block' }}>
        <div style={{ fontSize: 12 }}>{hhmm}</div>
        <div style={{ fontSize: 10, color: stale ? '#fa8c16' : '#8c8c8c' }}>{ago} ago</div>
      </span>
    </Tooltip>
  );
}

type TwsRowState = 'held' | 'waiting' | 'armed';

const TWS_PILL_STYLE: Record<TwsRowState, { label: string; color: string; bg: string; border: string }> = {
  held: { label: 'HOLD', color: '#95de64', bg: '#135200', border: '#389e0d' },
  waiting: { label: 'LMT', color: '#5cdbd3', bg: '#112123', border: '#13c2c2' },
  armed: { label: 'ARM', color: '#ffd666', bg: '#2b2111', border: '#d48806' },
};

function FilterPill({
  active,
  tone = 'blue',
  onClick,
  children,
}: {
  active: boolean;
  tone?: 'blue' | 'green' | 'amber';
  onClick: () => void;
  children: React.ReactNode;
}) {
  const palette = tone === 'amber'
    ? { bg: '#2b2111', border: '#faad14', color: '#ffd666' }
    : tone === 'green'
      ? { bg: '#162312', border: '#52c41a', color: '#95de64' }
      : { bg: '#111d2c', border: '#1890ff', color: '#69c0ff' };
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        height: 22,
        padding: '0 7px',
        fontSize: 11,
        lineHeight: '20px',
        fontWeight: active ? 600 : 400,
        borderRadius: 4,
        cursor: 'pointer',
        background: active ? palette.bg : '#1a1a1a',
        border: `1px solid ${active ? palette.border : '#383838'}`,
        color: active ? palette.color : '#a6a6a6',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </button>
  );
}

export function ScreenerPanel({ payload, connected }: ScreenerPanelProps) {
  const { message } = App.useApp();
  const { selected, setSelected } = useSelection();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [catalystModal, setCatalystModal] = useState<{ ticker: string; catalyst: CatalystInfo | null } | null>(null);
  const [activeTab, setActiveTab] = useState<ScreenerTab>('momentum');
  const [sort, setSort] = useState<MomentumSort>(() => loadMomentumSort());
  const [quickFilters, setQuickFilters] = useState<MomentumQuickFilters>(() => loadQuickFilters());
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null);
  const [tickerQuery, setTickerQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'momentum' || e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab]);
  const toggleQuickFilter = (key: keyof MomentumQuickFilters) => {
    setQuickFilters((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveQuickFilters(next);
      return next;
    });
  };
  // Same TanStack Query cache as the panel itself — the tab label's count is free.
  const { entries: watchEntries } = useWatchlist();
  const { copied: tvListCopied, missing: tvMissing, copyNew: copyTvMissing } = useTvWatchlistSync(payload);
  const tws = useTwsBridge();
  const twsByTicker = useMemo(() => {
    const m = new Map<string, TwsRowState>();
    if (!tws.settings.enabled) return m;
    for (const a of tws.status?.armed ?? []) {
      if (bridgeArmedActive(a)) m.set(a.ticker, 'armed');
    }
    for (const o of tws.orders) {
      if (!bridgeOrderLive(o)) continue;
      const held = (o.held_qty ?? 0) > 0;
      const cur = m.get(o.ticker);
      if (held) m.set(o.ticker, 'held');
      else if (cur !== 'held') m.set(o.ticker, 'waiting');
    }
    return m;
  }, [tws.settings.enabled, tws.orders, tws.status?.armed]);
  // Momentum rows with a 📐 setup alert in the last 15 min get a 📐 badge, so
  // the table itself shows what just fired (payload.alerts = last hour). Only
  // 📐 since 2026-10-06 — the dashboard dropped the 🅰️ / ⚡ / 📰 alerts.
  const recentSetupAlerts = useMemo(() => {
    const m = new Map<string, number>();   // ticker → latest 📐 alert, ms
    const cutoff = Date.now() - 15 * 60_000;
    for (const a of payload?.alerts ?? []) {
      const t = Date.parse(a.at);
      if (t < cutoff || !a.kinds.includes('tv_setup')) continue;
      m.set(a.ticker, Math.max(m.get(a.ticker) ?? 0, t));
    }
    return m;
  }, [payload]);
  // Row highlight: a pulse for the first 90s, then a cyan left edge until the
  // 15-min badge window ends.
  const alertRowClass = useMemo(() => {
    const m = new Map<string, string>();
    const now = Date.now();
    for (const [ticker, t] of recentSetupAlerts) {
      m.set(ticker, `screener-row-alert screener-row-alert-setup${now - t <= 90_000 ? ' screener-row-alert-pulse' : ''}`);
    }
    return m;
  }, [recentSetupAlerts]);
  const components = payload?.components ?? LEAN_COMPONENT_FLAGS;
  const { hidden, hide, unhide } = useHiddenTickers();
  const { momentumNewsOnly, setMomentumNewsOnly } = useLayout();
  const isWarned = useIsWarned();

  const sortOrderFor = (key: MomentumSortKey): SortDir | null =>
    sort.key === key ? sort.dir : null;

  const handleTableChange: TableProps<EnrichedRow>['onChange'] = (_pagination, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    const colKey = typeof s?.columnKey === 'string' ? s.columnKey : null;
    if (!colKey) return;
    const key = colKey as MomentumSortKey;
    setFrozenOrder(null);
    const nextDir: SortDir = s.order === 'ascend' || s.order === 'descend'
      ? s.order
      : key === 'float_m' || key === 'ticker' || key === 'country' ? 'ascend' : 'descend';
    const next: MomentumSort = { key, dir: nextDir };
    setSort(next);
    saveMomentumSort(next);
  };

  const columns: ColumnsType<EnrichedRow> = useMemo(
    () => [
      {
        title: '',
        key: 'links',
        width: 86,
        render: (_v, row) => (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <WatchlistStar ticker={row.ticker} />
            <TickerLinks ticker={row.ticker} finvizUrl={row.finviz_url} />
          </span>
        ),
      },
      {
        title: '',
        dataIndex: 'status',
        key: 'status',
        width: 50,
        render: (s: RowStatus) =>
          s ? <Tag color={STATUS_COLOR[s]} style={{ margin: 0, fontSize: 10 }}>{s}</Tag> : null,
      },
      {
        title: 'Ticker',
        dataIndex: 'ticker',
        key: 'ticker',
        width: 146,
        sorter: true,
        sortDirections: ['ascend', 'descend'],
        sortOrder: sortOrderFor('ticker'),
        render: (t: string, row) => {
          const twsState = twsByTicker.get(t);
          const pill = twsState ? TWS_PILL_STYLE[twsState] : null;
          return (
            <span style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'nowrap', gap: 3 }}>
              <TickerLink
                ticker={t}
                onSelect={setSelected}
                stopPropagation
                style={{ color: '#fff', fontWeight: 600 }}
              />
              {pill && (
                <span
                  style={{
                    fontSize: 9,
                    lineHeight: '13px',
                    padding: '0 3px',
                    borderRadius: 3,
                    fontWeight: 700,
                    color: pill.color,
                    background: pill.bg,
                    border: `1px solid ${pill.border}`,
                    flexShrink: 0,
                  }}
                >
                  {pill.label}
                </span>
              )}
              {recentSetupAlerts.has(t) && <span style={{ fontSize: 11 }}>📐</span>}
              {row.is_fresh_news && <span>🚨</span>}
              {row.vwap_reclaim && (
                <span style={{ color: '#52c41a', fontWeight: 700, fontSize: 10 }}>↑V</span>
              )}
              {row.has_today_news && (
                <CatalystBadge
                  score={row.catalyst?.score ?? null}
                  hype={row.catalyst?.hype}
                  reason={row.catalyst?.reason}
                  type={row.catalyst?.type}
                  onOpen={() => setCatalystModal({ ticker: row.ticker, catalyst: row.catalyst ?? null })}
                />
              )}
              {row.shelf && <ShelfBadge shelf={row.shelf} />}
              <WarningBadge ticker={t} />
            </span>
          );
        },
      },
      {
        // Momentum grade — default sort when none persisted. Controlled sort
        // via `orderMomentumRows` keeps faded caps and persistence consistent.
        title: 'Grade',
        dataIndex: 'grade',
        key: 'grade',
        width: 70,
        align: 'center',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('grade'),
        render: (g: string | null | undefined, row) => <GradeCell grade={g} faded={row.grade_faded} offHigh={row.off_high_pct} />,
      },
      {
        title: 'Heat',
        dataIndex: 'heat',
        key: 'heat',
        width: 52,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('heat'),
        render: (h: number) => <HeatCell heat={h} />,
      },
      {
        // After-hours cycles carry the after-hours move in change_pct.
        // Compact 2nd line shows distance off 10-min high (`HOD` / `-4% hi` / `▼15%`).
        title: payload?.session === 'afterhours' ? 'AH Chg %' : 'Chg %',
        dataIndex: 'change_pct',
        key: 'change_pct',
        width: 78,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('change_pct'),
        render: (raw, row) => {
          const v = num(raw);
          const off = num(row.off_high_pct);
          return (
            <span style={{ lineHeight: 1.15, display: 'inline-block' }}>
              <div style={{ fontSize: 12, color: (v ?? 0) >= 0 ? '#52c41a' : '#ff4d4f' }}>{fmtPct(raw)}</div>
              {off != null && (
                <div
                  style={{
                    fontSize: 10,
                    fontWeight: off >= -1 || off <= -8 ? 600 : 400,
                    color: off >= -1 ? '#5cdbd3' : off <= -8 ? '#ff4d4f' : '#8c8c8c',
                  }}
                >
                  {off >= -1 ? 'HOD' : off <= -8 ? `▼${Math.round(Math.abs(off))}%` : `−${Math.round(Math.abs(off))}% hi`}
                </div>
              )}
            </span>
          );
        },
      },
      {
        title: 'Float',
        dataIndex: 'float_m',
        key: 'float_m',
        width: 64,
        align: 'right',
        sorter: true,
        sortDirections: ['ascend', 'descend'],
        sortOrder: sortOrderFor('float_m'),
        render: (raw, row) =>
          row.float_is_proxy ? (
            <span style={{ color: '#bfbfbf' }}>{fmtFloat(raw)}<span style={{ color: '#888' }}>*</span></span>
          ) : (
            fmtFloat(raw)
          ),
      },
      {
        title: 'Volume',
        dataIndex: 'volume',
        key: 'volume',
        width: 72,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('volume'),
        render: fmtVolume,
      },
      {
        // Real 5-minute dollar turnover (`vol_5min * price`) — separates true
        // liquid runners ($1M+ in 5m) from micro-baseline RVol illusions.
        title: '5m $Vol',
        key: 'usd_5m',
        width: 76,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('usd_5m'),
        render: (_v, row) => {
          const u = usd5m(row);
          const color = u == null ? undefined
            : u >= 1_000_000 ? '#faad14'
            : u >= 250_000 ? '#52c41a'
            : u < 50_000 ? '#8c8c8c'
            : undefined;
          return <Text style={{ color, fontWeight: u != null && u >= 1_000_000 ? 600 : 400 }}>{fmtUsdCompact(u)}</Text>;
        },
      },
      {
        // Directional 1-min RVol: green/rising bursts sort above red dumps,
        // and compact 2nd line shows true relative 1m price change (%).
        title: 'RVol 1m',
        dataIndex: 'rel_vol_1min',
        key: 'rel_vol_1min',
        width: 94,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('rel_vol_1min'),
        render: (raw, row) => {
          const v = num(raw);
          const m1 = move1mPct(row);
          const selling = isSellingBurst(row);
          const color = v == null ? undefined
            : selling && v > 0 ? (v >= 1000 ? '#ff4d4f' : '#ff7875')
            : v >= 15000 ? '#faad14'
            : v >= 1000 ? '#52c41a'
            : undefined;
          const m1Color = m1 == null ? '#8c8c8c'
            : m1 >= 0.5 ? '#52c41a'
            : m1 <= -1.0 ? '#ff4d4f'
            : m1 < -0.3 ? '#ff7875'
            : '#8c8c8c';
          const m1Sign = m1 != null ? (m1 > 0.05 ? '+' : m1 < -0.05 ? '−' : '') : '';
          return (
            <span style={{ lineHeight: 1.15, display: 'inline-block' }}>
              <div style={{ fontSize: 12, color }}>{fmtBigPct(raw)}</div>
              {m1 != null && (
                <div style={{ fontSize: 10, color: m1Color, fontWeight: Math.abs(m1) >= 1.5 ? 600 : 400 }}>
                  {m1Sign}{Math.abs(m1).toFixed(1)}% 1m
                </div>
              )}
            </span>
          );
        },
      },
      {
        title: 'RVol 5m',
        dataIndex: 'rel_vol_5min',
        key: 'rel_vol_5min',
        width: 84,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('rel_vol_5min'),
        render: (raw) => {
          const v = num(raw);
          const color = v == null ? undefined : v >= 10000 ? '#faad14' : v >= 1000 ? '#52c41a' : undefined;
          return <Text style={{ color }}>{fmtBigPct(raw)}</Text>;
        },
      },
      {
        title: 'RVol Day',
        dataIndex: 'rel_volume',
        key: 'rel_volume',
        width: 74,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('rel_volume'),
        render: (raw) => {
          const v = num(raw);
          const color = v == null ? undefined : v >= 5 ? '#faad14' : v >= 2 ? '#52c41a' : undefined;
          return <Text style={{ color }}>{fmtRelVol(raw)}</Text>;
        },
      },
      {
        title: 'Price',
        dataIndex: 'price',
        key: 'price',
        width: 78,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('price'),
        render: (raw, row) => {
          const dv = vsVwapPct(row);
          const above = row.above_vwap === true || (dv != null && dv >= 0);
          return (
            <span style={{ lineHeight: 1.15, display: 'inline-block' }}>
              <div style={{ fontSize: 12 }}>{fmtPrice(raw)}</div>
              {dv != null && (
                <div
                  style={{
                    fontSize: 10,
                    color: above ? '#73d13d' : dv <= -2 ? '#ff7875' : '#8c8c8c',
                  }}
                >
                  {above ? '>V' : '<V'} {dv > 0.05 ? '+' : dv < -0.05 ? '−' : ''}{Math.abs(dv).toFixed(1)}%
                </div>
              )}
            </span>
          );
        },
      },
      {
        title: 'MCap',
        dataIndex: 'mcap_m',
        key: 'mcap_m',
        width: 62,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('mcap_m'),
        render: fmtMcap,
      },
      {
        title: 'Country',
        dataIndex: 'country',
        key: 'country',
        width: 84,
        ellipsis: true,
        sorter: true,
        sortDirections: ['ascend', 'descend'],
        sortOrder: sortOrderFor('country'),
      },
      {
        title: 'Appeared',
        dataIndex: 'first_seen_at',
        key: 'first_seen_at',
        width: 84,
        align: 'right',
        sorter: true,
        sortDirections: ['descend', 'ascend'],
        sortOrder: sortOrderFor('first_seen_at'),
        render: (iso: string) => <AppearedCell iso={iso} />,
      },
      {
        title: '',
        key: 'hide',
        width: 32,
        align: 'center',
        render: (_v, row) => (
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined style={{ fontSize: 11, color: '#888' }} />}
            onClick={(e) => { e.stopPropagation(); hide(row.ticker); }}
            style={{ width: 22, height: 22, padding: 0 }}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sortOrderFor reads sort
    [hide, payload?.session, recentSetupAlerts, sort, twsByTicker],
  );

  const allRows = payload?.rows ?? [];
  const searchQ = tickerQuery.trim().toUpperCase();
  const validSearchTicker = /^[A-Z]{1,6}(?:[.-][A-Z])?$/.test(searchQ);
  const unhiddenRows = useMemo(
    () => allRows.filter((r) => !hidden.has(r.ticker)),
    [allRows, hidden],
  );
  // Client-side display filters (never touch server Finviz polling or Telegram alerts).
  // While a ticker search query is active, bypass quick display filters and hidden-list
  // filtering so any live Momentum ticker can always be found immediately.
  const filteredRows = useMemo(() => {
    if (searchQ !== '') {
      return allRows.filter((r) => r.ticker.includes(searchQ));
    }
    return unhiddenRows.filter((r) => {
      if (momentumNewsOnly && !r.has_today_news) return false;
      if (quickFilters.minPrice1) {
        const px = num(r.price);
        if (px == null || px < 1) return false;
      }
      if (quickFilters.aboveVwap && r.above_vwap === false) return false;
      if (quickFilters.maxFloat20) {
        const fl = num(r.float_m);
        if (fl != null && fl > 20) return false;
      }
      if (quickFilters.minUsd5_250k) {
        const u5 = usd5m(r);
        if (u5 == null || u5 < 250_000) return false;
      }
      if (quickFilters.noDumps && isDumpingRow(r, isWarned(r.ticker))) return false;
      return true;
    });
  }, [allRows, unhiddenRows, searchQ, momentumNewsOnly, quickFilters, isWarned]);
  const rows = useMemo(() => {
    const ordered = orderMomentumRows(filteredRows, sort, searchQ === '' ? frozenOrder : null);
    if (searchQ === '') return ordered;
    // Rank exact ticker match first, then prefix matches, then substring matches.
    const score = (t: string) => (t === searchQ ? 0 : t.startsWith(searchQ) ? 1 : 2);
    return [...ordered].sort((a, b) => score(a.ticker) - score(b.ticker));
  }, [filteredRows, sort, frozenOrder, searchQ]);
  const selectSearchMatch = () => {
    if (searchQ === '') return;
    const exact = allRows.find((r) => r.ticker === searchQ);
    if (exact) {
      setSelected(exact.ticker);
      searchInputRef.current?.select();
      return;
    }
    if (rows.length > 0) {
      setSelected(rows[0].ticker);
      searchInputRef.current?.select();
      return;
    }
    if (validSearchTicker) {
      setSelected(searchQ);
      searchInputRef.current?.select();
    }
  };
  const hasQuickFilter = searchQ !== ''
    || momentumNewsOnly
    || quickFilters.minPrice1
    || quickFilters.aboveVwap
    || quickFilters.maxFloat20
    || quickFilters.minUsd5_250k
    || quickFilters.noDumps;
  const toggleFreeze = () => {
    setFrozenOrder((prev) => (prev == null ? rows.map((r) => r.ticker) : null));
  };
  const hiddenInScreener = allRows.filter((r) => hidden.has(r.ticker)).map((r) => r.ticker);
  // Tickers the user hid that aren't currently in the screener — still show
  // them in the "Hidden" list so the user can unhide blind if they want.
  const hiddenOutside = [...hidden].filter((t) => !allRows.some((r) => r.ticker === t));
  const hiddenList = [...hiddenInScreener, ...hiddenOutside];

  // Copy (operator, 2026-11-09: "so I can copy current momentum stocks for tv watchlist"):
  // the rows shown now (hidden and quick display filters applied), NASDAQ:-prefixed like the 📐 list.
  const copyMomentum = () => {
    const tickers = rows.map((r) => r.ticker);
    if (tickers.length === 0) {
      message.info('Nothing on Momentum to copy');
      return;
    }
    tvSymbols(tickers)
      .then((syms) => navigator.clipboard.writeText(syms.join(',')))
      .then(() => message.success(`Copied ${tickers.length} Momentum ticker${tickers.length === 1 ? '' : 's'} — paste them into a TradingView watchlist (⋯ → Import list)`))
      .catch(() => message.error('Clipboard blocked by the browser'));
  };

  const handleCopyTvMissing = () => {
    copyTvMissing()
      .then((n) => {
        if (n > 0) {
          message.success(`Copied ${n} new symbol${n === 1 ? '' : 's'} — add them to the TradingView watchlist; the alerts pick them up by themselves`);
        }
      })
      .catch(() => message.error('Clipboard blocked by the browser'));
  };

  // Header controls — Filters & quick display chips are Momentum-specific;
  // hidden popover + live indicator are universal across tabs.
  const extraControls = (
    <Space size={6} style={{ paddingRight: 8 }}>
      {activeTab === 'momentum' && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              width: 118,
              height: 22,
              padding: '0 5px',
              background: '#141414',
              border: `1px solid ${searchQ !== '' ? '#1890ff' : '#383838'}`,
              borderRadius: 4,
              boxSizing: 'border-box',
            }}
          >
            <SearchOutlined style={{ fontSize: 11, color: searchQ !== '' ? '#69c0ff' : '#737373', flexShrink: 0 }} />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Ticker (/)"
              aria-label="Search ticker"
              value={tickerQuery}
              onChange={(e) => setTickerQuery(e.target.value.toUpperCase().replace(/\s+/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  selectSearchMatch();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setTickerQuery('');
                  searchInputRef.current?.blur();
                }
              }}
              style={{
                width: '100%',
                minWidth: 0,
                height: '100%',
                padding: 0,
                fontSize: 11,
                fontWeight: searchQ !== '' ? 600 : 400,
                color: '#f0f0f0',
                background: 'transparent',
                border: 'none',
                outline: 'none',
              }}
            />
            {tickerQuery !== '' && (
              <button
                type="button"
                aria-label="Clear ticker search"
                onClick={() => {
                  setTickerQuery('');
                  searchInputRef.current?.focus();
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#8c8c8c',
                  cursor: 'pointer',
                  padding: '0 1px',
                  fontSize: 12,
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                ×
              </button>
            )}
          </div>
          <FilterPill active={frozenOrder != null} tone="amber" onClick={toggleFreeze}>
            <PushpinOutlined style={{ fontSize: 10 }} />
            {frozenOrder != null ? 'Frozen' : 'Freeze'}
          </FilterPill>
          <FilterPill active={quickFilters.minPrice1} onClick={() => toggleQuickFilter('minPrice1')}>
            ≥ $1
          </FilterPill>
          <FilterPill active={quickFilters.aboveVwap} tone="green" onClick={() => toggleQuickFilter('aboveVwap')}>
            &gt; VWAP
          </FilterPill>
          <FilterPill active={quickFilters.maxFloat20} onClick={() => toggleQuickFilter('maxFloat20')}>
            ≤ 20M
          </FilterPill>
          <FilterPill active={quickFilters.minUsd5_250k} tone="green" onClick={() => toggleQuickFilter('minUsd5_250k')}>
            ≥ $250K
          </FilterPill>
          <FilterPill active={quickFilters.noDumps} tone="green" onClick={() => toggleQuickFilter('noDumps')}>
            No dumps
          </FilterPill>
          <FilterPill active={momentumNewsOnly} tone="amber" onClick={() => setMomentumNewsOnly(!momentumNewsOnly)}>
            🔥 News
          </FilterPill>
        </span>
      )}
      {hiddenList.length > 0 && (
        <Popover
          trigger="click"
          placement="bottomRight"
          content={
            <List
              size="small"
              style={{ minWidth: 160 }}
              dataSource={hiddenList}
              locale={{ emptyText: 'Nothing hidden' }}
              renderItem={(t) => (
                <List.Item style={{ padding: '4px 0' }}>
                  <Text strong style={{ flex: 1 }}>{t}</Text>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => unhide(t)}
                    style={{ padding: 0, height: 'auto' }}
                  >
                    unhide
                  </Button>
                </List.Item>
              )}
            />
          }
        >
          <Button size="small" icon={<EyeInvisibleOutlined />}>
            {hiddenList.length} hidden
          </Button>
        </Popover>
      )}
      {activeTab === 'momentum' && (
        <Button size="small" icon={<CopyOutlined />} onClick={copyMomentum}>
          Copy
        </Button>
      )}
      {activeTab === 'momentum' && (
        <Button size="small" icon={<FilterOutlined />} onClick={() => setFiltersOpen(true)}>
          Filters
        </Button>
      )}
      <Badge
        status={connected ? 'success' : 'default'}
        text={
          <Text type="secondary" style={{ fontSize: 12 }}>
            {connected ? 'live' : 'offline'}
            {payload?.session && (
              <>
                {' · '}
                <span style={{ color: SESSION_COLOR[payload.session] }}>
                  {SESSION_LABEL[payload.session]}
                </span>
              </>
            )}
            {payload?.polled_at && ` · ${new Date(payload.polled_at).toLocaleTimeString()}`}
          </Text>
        }
      />
    </Space>
  );

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <FiltersDialog
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        config={payload?.config ?? null}
      />
      <CatalystNewsModal
        ticker={catalystModal?.ticker ?? null}
        catalyst={catalystModal?.catalyst ?? null}
        onClose={() => setCatalystModal(null)}
      />
      {/* destroyOnHidden (2026-10-06): only the visible tab renders. A tab
          visited once used to stay mounted and re-render on every cycle and
          every alert (the Alerts log reached ~800 unvirtualized rows a day).
          The Alerts tab itself was removed the same day (toasts are how the
          operator reads alerts; the 📐 sidebar keeps the setup trail). */}
      <Tabs
        size="small"
        destroyOnHidden
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as ScreenerTab)}
        className="tabs-fill-height"
        tabBarStyle={{ margin: 0, padding: '0 8px', borderBottom: '1px solid #303030' }}
        tabBarExtraContent={extraControls}
        items={[
          {
            key: 'momo',
            // Distinct names — each ticker carries a row per MACD variant.
            label: `⤴ MOMO${payload?.macd_momo?.length ? ` · ${new Set(payload.macd_momo.map((x) => x.ticker)).size}` : ''}`,
            children: (
              <MacdMomoPanel
                items={payload?.macd_momo ?? []}
                session={payload?.session}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
          {
            key: 'setups',
            label: `🎯 SETUPS${payload?.momo_setups?.length ? ` · ${payload.momo_setups.length}` : ''}`,
            children: (
              <MomoSetupsPanel
                items={payload?.momo_setups ?? []}
                session={payload?.session}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
          {
            key: 'ema',
            label: `↗ EMA${payload?.ema_crosses?.length ? ` · ${payload.ema_crosses.length}` : ''}`,
            children: (
              <EmaReclaimPanel
                crosses={payload?.ema_crosses ?? []}
                session={payload?.session}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
          {
            key: 'momentum',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span>
                  Momentum · {hasQuickFilter && rows.length !== unhiddenRows.length ? `${rows.length}/${unhiddenRows.length}` : rows.length}
                </span>
                {activeTab !== 'momentum' && tvListCopied && tvMissing.length > 0 && (
                  <span
                    style={{
                      fontSize: 10,
                      lineHeight: '14px',
                      padding: '0 4px',
                      borderRadius: 3,
                      background: '#2b2111',
                      border: '1px solid #614700',
                      color: '#ffd666',
                      fontWeight: 600,
                    }}
                  >
                    ⚠ {tvMissing.length}
                  </span>
                )}
              </span>
            ),
            children: (
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                {tvListCopied && tvMissing.length > 0 && (
                  <div
                    style={{
                      flexShrink: 0,
                      padding: '4px 10px',
                      background: '#2b2111',
                      borderBottom: '1px solid #614700',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ fontSize: 12, color: '#ffd666', fontWeight: 500, whiteSpace: 'nowrap' }}>
                      ⚠ {tvMissing.length} new, not in your TV list:
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}>
                      {tvMissing.map((sym) => {
                        const bare = bareSym(sym);
                        const isSel = selected === bare;
                        return (
                          <button
                            key={bare}
                            type="button"
                            onClick={() => setSelected(bare)}
                            title={`Select ${bare} in Quote Details & Quick Order`}
                            style={{
                              padding: '0 6px',
                              height: 20,
                              lineHeight: '18px',
                              fontSize: 11,
                              fontWeight: 600,
                              borderRadius: 3,
                              cursor: 'pointer',
                              background: isSel ? '#15395b' : '#3d2f14',
                              border: `1px solid ${isSel ? '#1890ff' : '#7c5b1a'}`,
                              color: isSel ? '#e6f7ff' : '#ffe58f',
                            }}
                          >
                            {bare}
                          </button>
                        );
                      })}
                    </span>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={handleCopyTvMissing}
                      style={{ marginLeft: 'auto', flexShrink: 0 }}
                    >
                      Copy
                    </Button>
                  </div>
                )}
                {!tvListCopied && (
                  <div
                    style={{
                      flexShrink: 0,
                      padding: '3px 10px',
                      borderBottom: '1px solid #262626',
                      fontSize: 11,
                      color: '#8c8c8c',
                    }}
                  >
                    Setups ⋯ → Copy list / Download .txt once, and new Momentum stocks missing from your TV list will flag here immediately.
                  </div>
                )}
                <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                  <Table<EnrichedRow>
                    rowKey="ticker"
                    size="small"
                    columns={columns}
                    dataSource={rows}
                    onChange={handleTableChange}
                    pagination={false}
                    sticky
                    locale={
                      searchQ !== ''
                        ? {
                          emptyText: (
                            <div style={{ padding: '14px 0', color: '#8c8c8c', fontSize: 12 }}>
                              <div>No live Momentum row matching <b style={{ color: '#e6e6e6' }}>{searchQ}</b>.</div>
                              {validSearchTicker && (
                                <Button
                                  type="primary"
                                  size="small"
                                  onClick={selectSearchMatch}
                                  style={{ marginTop: 8 }}
                                >
                                  Select {searchQ} for Quick Order &amp; Quote (Enter)
                                </Button>
                              )}
                            </div>
                          ),
                        }
                        : undefined
                    }
                    rowClassName={(r) =>
                      [
                        isWarned(r.ticker) ? 'screener-row-warned' : '',
                        r.is_fresh_news ? 'screener-row-fresh' : '',
                        isFreshArrival(r.first_seen_at) ? 'screener-row-new' : '',
                        alertRowClass.get(r.ticker) ?? '',
                      ]
                        .filter(Boolean)
                        .join(' ')
                    }
                    onRow={(r) => ({
                      onClick: () => setSelected(r.ticker),
                      style: {
                        cursor: 'pointer',
                        background: r.ticker === selected ? '#15395b' : undefined,
                      },
                    })}
                  />
                </div>
              </div>
            ),
          },
          {
            key: 'edge',
            label: '⚡ Edge',
            children: <EdgePanel />,
          },
          {
            key: 'swing',
            label: `Swing${payload?.swing && payload.swing.length ? ` · ${payload.swing.length}` : ''}`,
            children: (
              <SwingTable
                rows={payload?.swing ?? []}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
          {
            key: 'history',
            label: 'History',
            children: (
              <HistoryByDayPanel
                payload={payload}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
          {
            // Moved here from the left rail (2026-10-01): a tab next to the
            // two the operator lives in, instead of a full-height column.
            key: 'watchlist',
            label: `Watchlist · ${watchEntries.length}`,
            children: <WatchlistPanel showHeader={false} />,
          },
          {
            key: 'outcomes',
            label: 'Outcomes',
            children: <OutcomesPanel />,
          },
          {
            // Demoted to last + reframed (2026-06-11). Our outcome data showed
            // the continuation pattern is a NEGATIVE long signal: multi-day-
            // prior names averaged −2.4% / 28% win over 5d vs +3.2% / 39% for
            // fresh first-day names. So this is no longer a buy list — it's a
            // "these already ran, watch for the fade/short" context tab.
            key: 'continuation',
            label: `Faders${payload?.continuation && payload.continuation.length ? ` · ${payload.continuation.length}` : ''}`,
            children: (
              <ContinuationTable
                rows={payload?.continuation ?? []}
                payload={payload}
                onOpenCatalyst={(ticker, catalyst) => setCatalystModal({ ticker, catalyst })}
              />
            ),
          },
        ].filter((item) => {
          if (item.key === 'momo') return components.momo;
          if (item.key === 'setups') return components.setups;
          if (item.key === 'ema') return components.ema;
          if (item.key === 'swing') return components.swing;
          if (item.key === 'outcomes') return components.outcomes;
          if (item.key === 'continuation') return components.continuation;
          if (item.key === 'edge') return components.edge === true;
          return true;
        })}
      />
    </div>
  );
}
