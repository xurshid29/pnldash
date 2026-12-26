// 📐 setups for one ET day — the History tab's "📐 Setups" view (2026-10-17,
// operator: "can we list history of setups, like history tab does?").
// Reads the day's alert log (GET /api/screener/alerts?day=), keeps the
// TradingView setup rows, merges the 30s and 1m copies of an event (same
// ticker, stage and line within 5 min, like the sidebar), and pairs each
// PULLBACK with how it ended (the first later BROKEN / HELD on a shared line).
// Paginated, so a busy day stays light. Click a row → charts + Quote Details.

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Checkbox, Empty, Segmented, Spin, Table, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { stageSwitch, type OpportunityAlert, type TvSetupInfo, type TvStage } from '../../api/types';
import { screenerApi } from '../../api/screener';
import { useSelection } from '../../context/SelectionContext';
import { useTvAlertStages } from '../../hooks/useTvAlertStages';
import { TickerLink } from '../common/TickerLink';
import { TickerLinks } from '../common/TickerLinks';
import { TvStageTag, crossTfText, fmtSignedPct, fmtTf, lineDistanceText, lineTokens, isWeakSetup, emaEventKey, popEventKey, tapEventKey, brkEventKey, brkLineEventKey, jumpEventKey, pullEventKey, t2EventKey, t2hEventKey, sqzEventKey, tagNumber, isLineCross, isPopBack } from '../common/TvStageTag';
import { GradeCell } from '../common/GradeCell';
import { fmtBigPct, fmtPct, fmtPrice } from '../../utils/format';

const { Text } = Typography;
const LOCAL_TZ = 'Asia/Tashkent'; // the operator's clock, like the 📐 sidebar
const MERGE_MS = 5 * 60_000;

interface SetupEvent {
  key: string;
  ticker: string;
  at: number;                 // ms
  price: number | null;
  chg: number | null;         // change % at the signal (on Momentum)
  grade: string | null;       // grade at the signal (on Momentum)
  setup: TvSetupInfo;
  tfs: string[];
  notified: boolean;
  outcome: { stage: 'broken' | 'held'; at: number } | null;
}

type StageFilter = 'on' | 'all' | 'pullback' | 'cross' | 'retest' | 'ema' | 'band' | 'turn' | 'pop' | 'back' | 'tap' | 'brk' | 'line' | 'jump' | 'pull' | 't2' | 't2h' | 'sqz';

function buildEvents(alerts: OpportunityAlert[]): SetupEvent[] {
  const sorted = alerts
    .filter((a) => a.kinds.includes('tv_setup') && a.setup)
    .map((a) => ({ a, at: Date.parse(a.at) }))
    .sort((x, y) => x.at - y.at);
  const events: SetupEvent[] = [];
  const last = new Map<string, SetupEvent>();   // ticker|stage|lines → its latest event
  for (const { a, at } of sorted) {
    const s = a.setup!;
    // A v21 CROSS / v28 RETEST comes from one alert: only a copy of the same one merges, not the next.
    // (A v47 TURN the same: its day's number tells one from the next. A v48 POP and a BACK too,
    // each by its own number; a weak one (v49) takes no number, so by its own readings.)
    const k = `${a.ticker}|${s.stage}|${lineTokens(s.stage, s.line).join('+')}${s.stage === 'cross' ? `|${s.cross_n ?? ''}` : isLineCross(s.stage) || s.stage === 'bounce' ? `|${emaEventKey(s)}` : s.stage === 'retest' ? `|${s.retest_n ?? ''}` : s.stage === 'turn' ? `|${s.candle_tf ?? ''}|${s.turn_n ?? ''}` : isPopBack(s.stage) ? `|${s.candle_tf ?? ''}|${popEventKey(s)}` : s.stage === 'tap' ? `|${s.candle_tf ?? ''}|${tapEventKey(s)}` : s.stage === 'brk' ? `|${s.candle_tf ?? ''}|${brkEventKey(s)}` : s.stage === 'line' ? `|${s.candle_tf ?? ''}|${brkLineEventKey(s)}` : s.stage === 'jump' ? `|${s.candle_tf ?? ''}|${jumpEventKey(s)}` : s.stage === 'pull' ? `|${s.candle_tf ?? ''}|${pullEventKey(s)}` : s.stage === 't2' ? `|${s.candle_tf ?? ''}|${t2EventKey(s)}` : s.stage === 't2h' ? `|${s.candle_tf ?? ''}|${t2hEventKey(s)}` : s.stage === 'sqz' ? `|${s.candle_tf ?? ''}|${sqzEventKey(s)}` : ''}`;
    const prev = last.get(k);
    if (prev && at - prev.at <= MERGE_MS) {
      if (s.tf && !prev.tfs.includes(s.tf)) prev.tfs.push(s.tf);
      prev.notified ||= s.notified;
      continue;
    }
    const e: SetupEvent = {
      key: a.id, ticker: a.ticker, at, price: a.price, chg: a.change_pct, grade: a.grade,
      setup: s, tfs: s.tf ? [s.tf] : [], notified: s.notified, outcome: null,
    };
    last.set(k, e);
    events.push(e);
  }
  for (const e of events) {
    if (e.setup.stage !== 'pullback') continue;
    const lines = lineTokens('pullback', e.setup.line);
    const o = events.find((x) => x.ticker === e.ticker && x.at > e.at
      && (x.setup.stage === 'broken' || x.setup.stage === 'held')
      && lineTokens(x.setup.stage, x.setup.line).some((t) => lines.includes(t)));
    if (o) e.outcome = { stage: o.setup.stage as 'broken' | 'held', at: o.at };
  }
  return events;
}

function hhmm(ms: number, tz: string): string {
  return new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
}

// The "POP vol" column's sort value: a POP's or a BACK's reading; rows without one sort under them.
function popVol(s: TvSetupInfo): number {
  return isPopBack(s.stage) && s.vol_x != null ? s.vol_x : -1;
}

// The "RVol 1m" column's (v50): the stock's RVol 1m as the TradingView script computes it, on a POP
// and on its BACK (the POP's); rows without one sort under them.
function popRv1(s: TvSetupInfo): number {
  return isPopBack(s.stage) && s.tv_rv1 != null ? s.tv_rv1 : -1;
}

// "30S" < "1" < "2": seconds before minutes.
function tfSeconds(tf: string): number {
  return /^\d+S$/i.test(tf) ? Number.parseInt(tf, 10) : /^\d+$/.test(tf) ? Number(tf) * 60 : Number.MAX_SAFE_INTEGER;
}

export function SetupsHistoryTable({ date }: { date: string }) {
  const { selected, setSelected } = useSelection();
  const { settings } = useTvAlertStages();
  const [stageFilter, setStageFilter] = useState<StageFilter>('on');
  const [momentumOnly, setMomentumOnly] = useState(false);

  const { data, isFetching } = useQuery({
    // Its own key: the live alert log invalidates ['screener', 'alerts'] on
    // every new alert, and a past day doesn't need that.
    queryKey: ['tv-setups-history', date],
    queryFn: () => screenerApi.alerts(date),
    staleTime: 60_000,
  });
  const events = useMemo(() => buildEvents(data ?? []), [data]);

  const visible = useMemo(() => {
    const on = new Set<TvStage>(settings?.announced ?? ['pullback', 'cross', 'retest']);
    return events.filter((e) => {
      const st = e.setup.stage;
      if (stageFilter === 'on' && !on.has(stageSwitch(st))) return false;   // a BOUNCE rides the EMA switch
      if (stageFilter === 'pullback' && st !== 'pullback') return false;
      if (stageFilter === 'cross' && st !== 'cross') return false;
      if (stageFilter === 'retest' && st !== 'retest') return false;
      if (stageFilter === 'ema' && stageSwitch(st) !== 'ema') return false;   // the EMA cross and its BOUNCE
      if (stageFilter === 'band' && st !== 'band') return false;             // the BB upper band over the VWAP
      if (stageFilter === 'turn' && st !== 'turn') return false;             // the bounce off a basis that turned up
      if (stageFilter === 'pop' && st !== 'pop') return false;               // a run popped above its basis (the heads-up)
      if (stageFilter === 'back' && st !== 'back') return false;             // its first pullback to the basis, at the bounce (the entry)
      if (stageFilter === 'tap' && st !== 'tap') return false;               // a touch of a VWAP line from below, then the turn up (v57)
      if (stageFilter === 'line' && st !== 'line') return false;             // the BRK's heads-up: the level is up (v60)
      if (stageFilter === 'brk' && st !== 'brk') return false;               // over the first push's high after a pullback to the band's basis (v59)
      if (stageFilter === 'jump' && st !== 'jump') return false;             // off the Bollinger lower band, back over its basis (v64)
      if (stageFilter === 'pull' && st !== 'pull') return false;             // Option A pullback toward rising 20 EMA (v65)
      if (stageFilter === 't2' && st !== 't2') return false;                 // 15m 2-consecutive EMA 7 touch (v68)
      if (stageFilter === 't2h' && st !== 't2h') return false;               // …the ones for the operator's eyes (v72)
      if (stageFilter === 'sqz' && st !== 'sqz') return false;               // BB-EMA Distance Fresh Squeeze Expansion (bb-ema-distance v2.3)
      return !momentumOnly || e.setup.on_screen;
    });
  }, [events, settings, stageFilter, momentumOnly]);

  const pullbacks = visible.filter((e) => e.setup.stage === 'pullback');
  const held = pullbacks.filter((e) => e.outcome?.stage === 'held').length;
  const broke = pullbacks.filter((e) => e.outcome?.stage === 'broken').length;
  const crosses = visible.filter((e) => e.setup.stage === 'cross').length;
  const retests = visible.filter((e) => e.setup.stage === 'retest').length;
  const emas = visible.filter((e) => e.setup.stage === 'ema').length;
  const weakEmas = visible.filter((e) => e.setup.stage === 'ema' && isWeakSetup(e.setup)).length;   // v36: the ones the script's filter kept quiet
  const bounces = visible.filter((e) => e.setup.stage === 'bounce').length;
  const weakBounces = visible.filter((e) => e.setup.stage === 'bounce' && isWeakSetup(e.setup)).length;
  const bands = visible.filter((e) => e.setup.stage === 'band').length;
  const weakBands = visible.filter((e) => e.setup.stage === 'band' && isWeakSetup(e.setup)).length;
  const turns = visible.filter((e) => e.setup.stage === 'turn').length;
  const pops = visible.filter((e) => e.setup.stage === 'pop').length;
  const weakPops = visible.filter((e) => e.setup.stage === 'pop' && isWeakSetup(e.setup)).length;   // v49: the ones under the script's volume minimum
  const backs = visible.filter((e) => e.setup.stage === 'back').length;
  const weakBacks = visible.filter((e) => e.setup.stage === 'back' && isWeakSetup(e.setup)).length;  // …and the BACKs after them
  const sqzs = visible.filter((e) => e.setup.stage === 'sqz').length;

  const columns: ColumnsType<SetupEvent> = useMemo(() => [
    {
      title: 'Time', key: 'at', width: 64,
      sorter: (a, b) => a.at - b.at, defaultSortOrder: 'descend',
      render: (_v, e) => (
        <span style={{ whiteSpace: 'nowrap' }}>{hhmm(e.at, LOCAL_TZ)}</span>
      ),
    },
    { title: '', key: 'links', width: 64, render: (_v, e) => <TickerLinks ticker={e.ticker} /> },
    {
      title: 'Ticker', key: 'ticker', width: 96,
      sorter: (a, b) => a.ticker.localeCompare(b.ticker),
      render: (_v, e) => (
        <span>
          <TickerLink ticker={e.ticker} onSelect={setSelected} stopPropagation style={{ color: '#fff', fontWeight: 600 }} />
          {e.setup.on_screen && <span style={{ color: '#fadb14', fontSize: 11, marginLeft: 3 }}>⭐</span>}
        </span>
      ),
    },
    {
      title: 'Setup', key: 'setup', width: 170,
      render: (_v, e) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <TvStageTag stage={e.setup.stage} dim={!e.notified} line={e.setup.line}
            touch={tagNumber(e.setup)} tfs={crossTfText(e.setup)} />
          {e.setup.capped && <Text type="secondary" style={{ fontSize: 10 }}>past cap</Text>}
          {isWeakSetup(e.setup) && <Text type="secondary" style={{ fontSize: 10 }}>weak</Text>}
        </span>
      ),
    },
    {
      title: 'Outcome', key: 'outcome', width: 96,
      render: (_v, e) => (e.outcome ? (
        <span style={{ fontSize: 11, color: e.outcome.stage === 'held' ? '#52c41a' : '#ff4d4f', whiteSpace: 'nowrap' }}>
          {e.outcome.stage === 'held' ? '✓ held' : '✗ broke'} {hhmm(e.outcome.at, LOCAL_TZ)}
        </span>
      ) : <Text type="secondary">—</Text>),
    },
    { title: 'Price', key: 'price', width: 72, align: 'right', render: (_v, e) => fmtPrice(e.price) },
    {
      title: 'vs line', key: 'line', width: 110,
      render: (_v, e) => {
        const first = lineTokens(e.setup.stage, e.setup.line)[0] ?? 'session';
        return <Text type="secondary" style={{ fontSize: 11 }}>{lineDistanceText(e.setup, first) ?? '—'}</Text>;
      },
    },
    {
      title: 'Day high', key: 'day', width: 72, align: 'right',
      sorter: (a, b) => (a.setup.day_gain ?? -1e9) - (b.setup.day_gain ?? -1e9),
      render: (_v, e) => (e.setup.day_gain == null ? '—' : fmtSignedPct(Math.round(e.setup.day_gain)).replace('.0%', '%')),
    },
    {
      // v49: the POP's volume reading, on a POP's row and on its BACK's — the biggest volume among
      // the POP candle and the two candles before it ÷ the average of the 20 candles before those
      // three (what the script's volume test judges; under its minimum the row is weak). Other
      // stages' rows show none here.
      title: 'POP vol', key: 'popvol', width: 88, align: 'right',
      sorter: (a, b) => popVol(a.setup) - popVol(b.setup),
      render: (_v, e) => (isPopBack(e.setup.stage) && e.setup.vol_x != null ? `${e.setup.vol_x.toFixed(1)}×` : <Text type="secondary">—</Text>),
    },
    {
      // v50: the stock's RVol 1m at the POP, as the TradingView script computes it — the last
      // minute's volume against the stock's average day, in percent — on a POP's row and on its
      // BACK's (the POP's). Not the Momentum table's RVol 1m (this table doesn't show that one).
      // Rows from before v50, and a POP the script had no reading for, show none.
      title: 'RVol 1m', key: 'rv1', width: 96, align: 'right',
      sorter: (a, b) => popRv1(a.setup) - popRv1(b.setup),
      render: (_v, e) => (isPopBack(e.setup.stage) && e.setup.tv_rv1 != null ? fmtBigPct(e.setup.tv_rv1) : <Text type="secondary">—</Text>),
    },
    { title: 'Grade', key: 'grade', width: 62, render: (_v, e) => <GradeCell grade={e.grade} /> },
    { title: 'Chg', key: 'chg', width: 64, align: 'right', render: (_v, e) => (e.chg == null ? '—' : fmtPct(e.chg)) },
    {
      title: 'TF', key: 'tf', width: 64,
      render: (_v, e) => <Text type="secondary" style={{ fontSize: 11 }}>{[...e.tfs].sort((a, b) => tfSeconds(a) - tfSeconds(b)).map(fmtTf).join('+')}</Text>,
    },
  ], [setSelected]);

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px', borderBottom: '1px solid #262626', flexWrap: 'wrap' }}>
        <Segmented
          size="small"
          value={stageFilter}
          onChange={(v) => setStageFilter(v as StageFilter)}
          options={[
            { label: 'Stages switched on', value: 'on' },
            { label: 'All stages', value: 'all' },
            { label: 'PULLBACK', value: 'pullback' },
            { label: 'CROSS', value: 'cross' },
            { label: 'RETEST', value: 'retest' },
            { label: 'EMA + BOUNCE', value: 'ema' },
            { label: 'BAND', value: 'band' },
            { label: 'TURN', value: 'turn' },
            { label: 'POP', value: 'pop' },
            { label: 'BACK', value: 'back' },
            { label: 'TAP', value: 'tap' },
            { label: 'LINE', value: 'line' },
            { label: 'BREAKOUT', value: 'brk' },
            { label: 'JUMP', value: 'jump' },
            { label: 'PULL', value: 'pull' },
            { label: '2T', value: 't2' },
            { label: '2T ✋', value: 't2h' },
            { label: 'SQZ', value: 'sqz' },
          ]}
        />
        <Checkbox checked={momentumOnly} onChange={(e) => setMomentumOnly(e.target.checked)}>
          <span style={{ fontSize: 12 }}>⭐ on Momentum only</span>
        </Checkbox>
        <Text type="secondary" style={{ fontSize: 11 }}>
          {isFetching ? <Spin size="small" /> : (
            <>
              {visible.length} setup{visible.length === 1 ? '' : 's'} · {pullbacks.length} PULLBACK
              {pullbacks.length > 0 && <> (<span style={{ color: '#52c41a' }}>{held} held</span> / <span style={{ color: '#ff4d4f' }}>{broke} broke</span>)</>}
              {crosses > 0 && <> · {crosses} CROSS</>}
              {retests > 0 && <> · {retests} RETEST</>}
              {emas > 0 && <> · {emas} EMA{weakEmas > 0 && <> ({weakEmas} weak)</>}</>}
              {bounces > 0 && <> · {bounces} BOUNCE{weakBounces > 0 && <> ({weakBounces} weak)</>}</>}
              {bands > 0 && <> · {bands} BAND{weakBands > 0 && <> ({weakBands} weak)</>}</>}
              {turns > 0 && <> · {turns} TURN</>}
              {pops > 0 && <> · {pops} POP{weakPops > 0 && <> ({weakPops} weak)</>}</>}
              {backs > 0 && <> · {backs} BACK{weakBacks > 0 && <> ({weakBacks} weak)</>}</>}
              {sqzs > 0 && <> · {sqzs} SQZ</>}
            </>
          )}
        </Text>
      </div>
      {visible.length === 0 && !isFetching ? (
        <div style={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40 }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<Text type="secondary" style={{ fontSize: 12 }}>No 📐 setups for {date} with these filters.</Text>} />
        </div>
      ) : (
        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
          <Table<SetupEvent>
            rowKey="key"
            size="small"
            columns={columns}
            dataSource={visible}
            pagination={{ pageSize: 50, size: 'small', showSizeChanger: false, hideOnSinglePage: true }}
            sticky
            onRow={(e) => ({
              onClick: () => setSelected(e.ticker),
              style: { cursor: 'pointer', background: e.ticker === selected ? '#15395b' : undefined },
            })}
          />
        </div>
      )}
    </div>
  );
}
