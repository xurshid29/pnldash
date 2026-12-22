import { useState } from 'react';
import { Button, Checkbox, Divider, Input, Popconfirm, Popover, Segmented, Switch, Typography } from 'antd';
import {
  BRIDGE_TONE, bridgeClock, bridgeOrigin, bridgeUsd, tokenLooksRight,
  type AutoAction, type AutoMode, type AutoStatus, type AutoT2Status, type BridgeStatus, type BridgeTone,
} from '../../api/twsBridge';
import type { TwsBridge } from '../../hooks/useTwsBridge';

const { Text } = Typography;

// "5 min", "90 s", "5 min 30 s": a stop entry's wait.
function waitText(sec: number): string {
  if (sec < 60 || !Number.isInteger(sec)) return `${sec} s`;
  const min = Math.floor(sec / 60);
  return sec % 60 === 0 ? `${min} min` : `${min} min ${sec % 60} s`;
}

// "triggers 5% above the alert's price, limit 1% above that, cancelled after 5 min if not reached ·
// take-profit and stop from the trigger" — the stop entry, in the words of the card's button.
function stopEntryText(pct: number, limitPct: number | undefined, validSec: number | undefined): string {
  const parts = [`triggers ${pct}% above the alert's price`];
  if (limitPct != null) parts.push(`limit ${limitPct}% above that`);
  if (validSec != null) parts.push(`cancelled after ${waitText(validSec)} if not reached`);
  return `${parts.join(', ')} · take-profit and stop from the trigger`;
}

// The bridge's own order settings, as /status returns them. Read-only here: they are changed in
// tools/tws-bridge/config.json, then the bridge is restarted.
function orderRows(s: BridgeStatus): Array<[string, string]> {
  const o = s.order;
  const l = s.limits;
  const stop = o.stopPct > 0
    ? `limit − ${o.stopPct}%${o.useAlertStop ? ", or the alert's stop when it has one" : ''} (its own limit ${o.stopLimitOffsetPct}% lower)`
    : 'none';
  // Sized in dollars (order.amountUsd above 0) or in shares.
  const usd = o.amountUsd != null && o.amountUsd > 0 ? o.amountUsd : null;
  const size: [string, string] = usd != null
    ? ['Amount', `${bridgeUsd(usd)} per trade (whole shares at the buy's limit, rounded down)`]
    : ['Shares', `${o.qty}`];
  // Where the buy's limit starts from, and what happens when TWS has no live ask.
  const from = o.priceFrom === 'ask'
    ? `the live ask + ${o.limitOffsetPct}% (${o.askFallback === 'alert' ? `the alert's price + ${o.limitOffsetPct}% when TWS gives no ask` : 'no order when TWS gives no ask'})`
    : `the alert's price + ${o.limitOffsetPct}%`;
  // The chase and sell settings came with a later bridge: an older one sends neither.
  const chase: Array<[string, string]> = o.maxChases == null ? []
    : [['Chase', o.maxChases > 0 ? `up to ${o.maxChases} move${o.maxChases === 1 ? '' : 's'}, never more than ${o.maxChasePct}% past the alert` : 'off']];
  const sell: Array<[string, string]> = o.sellOffsetPct == null ? [] : [['Sell', `the live bid − ${o.sellOffsetPct}%`]];
  // The stop entry (the card's "Buy if ≥" button) came with a later bridge still: an older one
  // sends none of its settings, and the row is left out.
  const stopEntry: Array<[string, string]> = o.entryStopPct == null ? []
    : [['Buy if above', o.entryStopPct > 0 ? stopEntryText(o.entryStopPct, o.entryStopLimitPct, o.entryValidSec) : 'off']];
  const limitEntry: Array<[string, string]> = o.entryLimitOffsetPct == null ? []
    : [[
      'Limit @ level',
      `level + ${o.entryLimitOffsetPct}%, waits ${waitText(o.entryLimitValidSec ?? 600)}`
      + `${o.entryLimitMaxBelowPct != null && o.entryLimitMaxBelowPct > 0 ? ` · skips if ask > ${o.entryLimitMaxBelowPct}% below` : ''}`,
    ]];
  const stopGuard: Array<[string, string]> = o.watchStop == null ? []
    : [['Stop guard', o.watchStop ? 'on (rescues stuck stops at bid)' : 'off']];
  return [
    size,
    ['Limit', `${from} · no order over ${o.maxChasePct}% past the alert`],
    ['Take-profit', o.takeProfitPct > 0 ? `limit + ${o.takeProfitPct}%` : 'none'],
    ['Stop', stop],
    ...stopGuard,
    ...stopEntry,
    ...limitEntry,
    ...chase,
    ...sell,
    ['Max per order', `$${l.maxNotionalUsd.toLocaleString('en-US')} · ${l.maxShares} shares`],
    ['Orders today', `${s.today.orders} of ${l.maxOrdersPerDay} · ${s.today.filled} filled`],
    ['Hours', o.outsideRth ? 'pre-market and after hours too' : 'regular hours only'],
    ['TWS', `port ${s.tws.port} · ${s.tws.accounts.length > 0 ? `account ${s.tws.accounts.join(', ')}` : 'no account reported'} · bridge ${s.version}`],
  ];
}

// ---------------------------------------------------------------- Option A PULL automation
// Trades cyan (strong) PULL alerts: rests a GTD limit buy slightly above the 20 EMA with a fixed
// +TP / -Stop bracket, live TWS spread / anti-knife / 1s RVD red-crash-bar filters, per-ticker cap,
// and daily stop kill-switch.

const MODE_WORD: Record<AutoMode, string> = { off: 'Off', watch: 'Watch only', on: 'On' };
const MODE_OPTIONS = (['off', 'watch', 'on'] as const).map((m) => ({ value: m, label: MODE_WORD[m] }));
const ACTION_WORD: Record<AutoAction, string> = { placed: 'placed', would_place: 'would place', skipped: 'skipped', failed: 'failed' };
const ACTION_COLOR: Record<AutoAction, string> = { placed: '#95de64', would_place: '#69b1ff', skipped: '#8c8c8c', failed: '#ff4d4f' };
const CALM_BLOCKS = new Set<string>(['outside_hours', 'day_full', 'no_slot', 'no_cash']);

function usd(n: number): string {
  return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function autoHours(a: AutoStatus): { start: string; end: string } {
  return {
    start: bridgeClock(a.window.start_at, false) ?? `${a.window.start} New York`,
    end: bridgeClock(a.window.end_at, false) ?? `${a.window.end} New York`,
  };
}

function autoChannelsLabel(a: AutoStatus): string {
  const parts: string[] = [];
  if (a.pull_enabled !== false) parts.push('Option A PULL');
  if (a.t2?.enabled) parts.push('15m 2T');
  return parts.length > 0 ? parts.join(' + ') : 'Automation';
}

function autoT2Ranges(t2: AutoT2Status): Array<{ start: string; end: string; open: boolean; amount_usd: number; budget_usd: number; max_trades: number; trades: number; waiting: number }> {
  if (Array.isArray(t2.windows) && t2.windows.length > 0) {
    return t2.windows.map((w) => ({
      start: bridgeClock(w.start_at, false) ?? `${w.start} New York`,
      end: bridgeClock(w.end_at, false) ?? `${w.end} New York`,
      open: w.open,
      amount_usd: w.amount_usd,
      budget_usd: w.budget_usd,
      max_trades: w.max_trades,
      trades: w.trades,
      waiting: w.waiting,
    }));
  }
  return [{
    start: bridgeClock(t2.window.start_at, false) ?? `${t2.window.start} New York`,
    end: bridgeClock(t2.window.end_at, false) ?? `${t2.window.end} New York`,
    open: t2.window.open,
    amount_usd: t2.rule.amount_usd,
    budget_usd: t2.rule.budget_usd,
    max_trades: t2.rule.max_trades,
    trades: t2.today.trades,
    waiting: t2.today.waiting,
  }];
}

function autoT2ConditionsText(r: AutoT2Status['rule']): string[] {
  const out: string[] = [];
  if (r.momentum_only) out.push('Momentum-only');
  if (r.min_price > 0) out.push(`price ≥ $${r.min_price.toFixed(2)}`);
  if (r.min_usd30_k > 0) {
    out.push(r.min_usd30_k >= 1000 ? `30m vol ≥ $${(r.min_usd30_k / 1000).toFixed(1).replace(/\.0$/, '')}M` : `30m vol ≥ $${r.min_usd30_k}K`);
  }
  if (r.min_slope_pct > 0 || r.max_slope_pct > 0) {
    out.push(r.max_slope_pct > 0 ? `slope +${r.min_slope_pct}–${r.max_slope_pct}%` : `slope ≥ +${r.min_slope_pct}%`);
  }
  if (r.min_c1_slope_pct > 0) out.push(`c1 ≥ +${r.min_c1_slope_pct}%`);
  if (r.max_spread_pct > 0) out.push(`spread ≤ ${r.max_spread_pct}%`);
  if (r.entry_limit_max_below_pct > 0) out.push(`anti-knife ≤ ${r.entry_limit_max_below_pct}% below`);
  if (r.max_red_delta_pct > 0) out.push(`RVD skip red ≤ −${r.max_red_delta_pct}%`);
  return out;
}

function autoT2RuleLine(t2: AutoT2Status): string {
  const r = t2.rule;
  const parts = [
    `${r.candle_minutes}m 2T`,
    `${r.wait_for_close ? 'wait c2 close → ' : ''}static @ Proj EMA ${r.ema_len} + ${r.entry_limit_offset_pct}% (${waitText(r.entry_valid_sec)})`,
    `TP +${r.take_profit_pct}% · stop −${r.stop_pct}%`,
    `${r.max_waiting} waiting max`,
    `max ${r.max_per_ticker}/ticker`,
  ];
  if (r.max_stops_per_day > 0) parts.push(`kill-switch ${r.max_stops_per_day} stops`);
  parts.push(...autoT2ConditionsText(r));
  return parts.join(' · ');
}

function autoT2TodayLine(t2: AutoT2Status): string {
  const t = t2.today;
  const parts: string[] = [`${t.strong_t2s} strong`];
  if (t.weak_t2s > 0) parts.push(`${t.weak_t2s} weak`);
  if (t.offlist_t2s > 0) parts.push(`${t.offlist_t2s} off-list`);
  const stops = t.max_stops > 0 ? ` · stops ${t.stops}/${t.max_stops}` : '';
  return `Today (2T): ${t.held} held${stops} · ${parts.join(', ')} 2T seen`;
}

function autoConfirmText(a: AutoStatus, s: BridgeStatus): string {
  const r = a.rule;
  const account = r.paper_only || s.paper_only || s.tws.paper ? 'the paper account' : 'your LIVE account';
  const sections: string[] = [];
  if (a.t2?.enabled) {
    const tr = a.t2.rule;
    const t2When = autoT2Ranges(a.t2).map((w) => `${w.start}–${w.end} (${usd(w.amount_usd)} × ${w.max_trades})`).join(' and ');
    sections.push(
      `15m 2T in ${t2When}: wait for candle #2 close, static limit @ Proj EMA ${tr.ema_len} + ${tr.entry_limit_offset_pct}% `
      + `(${waitText(tr.entry_valid_sec)}, Follow OFF), TP +${tr.take_profit_pct}% · stop −${tr.stop_pct}%`
      + `${tr.max_stops_per_day > 0 ? ` · kill-switch ${tr.max_stops_per_day} stops` : ''}`,
    );
  }
  if (a.pull_enabled !== false) {
    const ranges = autoRanges(a);
    const when = ranges.map((w) => `${w.start}–${w.end} (${usd(w.amount_usd)} × ${w.max_trades})`).join(' and ');
    const offset = r.entry_limit_offset_pct ?? 0.5;
    sections.push(
      `Option A PULL in ${when}: resting limit @ 20 EMA + ${offset}% (${waitText(r.entry_valid_sec)}), `
      + `TP +${r.take_profit_pct}% · stop −${r.stop_pct}%`
      + `${typeof r.max_stops_per_day === 'number' && r.max_stops_per_day > 0 ? ` · kill-switch ${r.max_stops_per_day} stops` : ''}`,
    );
  }
  return `The helper will place orders by itself on ${account}: ${sections.join('; ')}. It runs while the helper runs, also with this page closed.`;
}

function autoRanges(a: AutoStatus): Array<{ start: string; end: string; open: boolean; amount_usd: number; budget_usd: number; max_trades: number; trades: number; waiting: number }> {
  if (Array.isArray(a.windows) && a.windows.length > 0) {
    return a.windows.map((w) => ({
      start: bridgeClock(w.start_at, false) ?? `${w.start} New York`,
      end: bridgeClock(w.end_at, false) ?? `${w.end} New York`,
      open: w.open,
      amount_usd: w.amount_usd,
      budget_usd: w.budget_usd,
      max_trades: w.max_trades,
      trades: w.trades,
      waiting: w.waiting,
    }));
  }
  const h = autoHours(a);
  return [{ start: h.start, end: h.end, open: a.window.open, amount_usd: a.rule.amount_usd, budget_usd: a.rule.budget_usd, max_trades: a.rule.max_trades, trades: a.today.trades, waiting: a.today.waiting }];
}

function autoNowLine(a: AutoStatus, s: BridgeStatus, busy: AutoMode | null): { text: string; tone: BridgeTone } {
  if (busy != null) return { text: `Switching to ${MODE_WORD[busy]}…`, tone: 'muted' };
  if (a.mode === 'off') return { text: a.blocked_text ?? 'Off: the helper places nothing by itself', tone: 'muted' };
  const label = autoChannelsLabel(a);
  if (a.mode === 'watch') {
    return { text: `Watch only: ${label} logs what it would do and places nothing`, tone: 'muted' };
  }
  const pullReady = a.pull_enabled !== false && a.blocked == null;
  const t2Ready = a.t2?.enabled === true && a.t2.blocked == null;
  if (pullReady || t2Ready) {
    const active = [t2Ready ? '15m 2T' : null, pullReady ? 'cyan PULL' : null].filter(Boolean).join(' + ');
    return { text: `On: trading ${active}`, tone: s.tws.paper ? 'ok' : 'danger' };
  }
  const why = a.blocked != null && a.blocked !== 'off' && a.blocked !== 'watch'
    ? (a.blocked_text ?? a.blocked)
    : (a.t2?.blocked_text ?? a.t2?.blocked ?? 'Blocked');
  const code = a.blocked ?? a.t2?.blocked ?? '';
  return { text: why, tone: CALM_BLOCKS.has(code) ? 'muted' : 'warn' };
}

function minPriceText(min: number | undefined): string | null {
  return typeof min === 'number' && min > 0 ? `$${min.toFixed(2)}` : null;
}

function conditionsText(r: AutoStatus['rule']): string[] {
  const out: string[] = [];
  const floor = minPriceText(r.min_price);
  if (floor != null) out.push(`EMA ≥ ${floor}`);
  if (typeof r.min_usd5_k === 'number' && r.min_usd5_k > 0) {
    out.push(r.min_usd5_k >= 1000 ? `5m vol ≥ $${(r.min_usd5_k / 1000).toFixed(1).replace(/\.0$/, '')}M` : `5m vol ≥ $${r.min_usd5_k}K`);
  }
  if (typeof r.min_slope_pct === 'number' && r.min_slope_pct > 0) out.push(`slope ≥ +${r.min_slope_pct}%`);
  if (typeof r.max_spread_pct === 'number' && r.max_spread_pct > 0) out.push(`spread ≤ ${r.max_spread_pct}%`);
  if (typeof r.entry_limit_max_below_pct === 'number' && r.entry_limit_max_below_pct > 0) out.push(`anti-knife ≤ ${r.entry_limit_max_below_pct}% below`);
  if (typeof r.max_red_delta_pct === 'number' && r.max_red_delta_pct > 0) out.push(`RVD skip red ≤ −${r.max_red_delta_pct}%`);
  return out;
}

function autoRuleLine(a: AutoStatus): string {
  const r = a.rule;
  const offset = r.entry_limit_offset_pct ?? 0.5;
  const parts = [
    `Option A PULL`,
    `limit @ EMA + ${offset}% (${waitText(r.entry_valid_sec)})`,
    `TP +${r.take_profit_pct}% · stop −${r.stop_pct}%`,
  ];
  if (typeof r.max_waiting === 'number') parts.push(`${r.max_waiting} waiting max`);
  if (typeof r.max_per_ticker === 'number') parts.push(`max ${r.max_per_ticker}/ticker`);
  if (typeof r.max_stops_per_day === 'number' && r.max_stops_per_day > 0) parts.push(`kill-switch ${r.max_stops_per_day} stops`);
  parts.push(...conditionsText(r));
  return parts.join(' · ');
}

function autoRangeLines(a: AutoStatus): Array<{ text: string; open: boolean }> {
  return autoRanges(a).map((w) => ({
    open: w.open,
    text: `${w.start}–${w.end} · ${usd(w.amount_usd)} × ${w.max_trades} = ${usd(w.budget_usd)} · `
      + `${w.trades} of ${w.max_trades} filled${w.waiting > 0 ? `, ${w.waiting} waiting` : ''}`,
  }));
}

function autoTodayLine(a: AutoStatus): string {
  const t = a.today;
  const strong = t.strong_pulls ?? t.strong_pops;
  const weak = t.weak_pulls ?? t.weak_pops;
  const n = strong + weak;
  const pulls = `${strong} cyan${weak > 0 ? ` and ${weak} gray` : ''} PULL${n === 1 ? '' : 's'} seen`;
  const stops = typeof t.max_stops === 'number' && t.max_stops > 0 ? ` · stops ${t.stops ?? 0}/${t.max_stops}` : '';
  return `Today: ${t.held} held${stops} · ${pulls}`;
}

// The day's money (2026-12-03, auto.cashUsd): "Money: $600 of $1,500 spent today, $900 left · settled cash $1,480.20 (TWS, 17:03)",
// or with a position from an earlier day "Money: $300 today + $300 held from earlier of $1,500, $900 left". Null with
// no limit and no cash check, or when the bridge says nothing of it.
function autoMoneyLine(a: AutoStatus): string | null {
  const m = a.money;
  if (m == null || (m.cash_usd <= 0 && !m.check_cash)) return null;
  const parts: string[] = [];
  if (m.cash_usd > 0) {
    const spent = m.held_usd > 0 ? `${usd(m.spent_usd)} today + ${usd(m.held_usd)} held from earlier` : `${usd(m.spent_usd)}`;
    parts.push(`${spent} of ${usd(m.cash_usd)} spent today, ${usd(Math.max(0, m.free_usd ?? 0))} left (by the fills)`);
  }
  if (m.check_cash) {
    const c = m.settled_cash;
    const when = c == null ? '' : new Date(c.at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Tashkent', hour: '2-digit', minute: '2-digit' });
    parts.push(c == null ? 'settled cash read from TWS at each buy' : c.usd != null ? `settled cash ${usd(c.usd)} (TWS, ${when})` : `settled cash unknown at ${when}: ${c.error ?? 'TWS did not say'}`);
  }
  return `Money: ${parts.join(' · ')}`;
}

// Whether the helper hears the server's alerts.
function autoFeedLine(a: AutoStatus): { text: string; tone: BridgeTone } {
  const f = a.feed;
  if (!f.paired) {
    return a.mode === 'off'
      ? { text: 'Alerts: not connected to the server (it connects when you pick Watch only or On)', tone: 'muted' }
      : { text: 'Alerts: not connected to the server yet', tone: 'warn' };
  }
  switch (f.state) {
    case 'connected': {
      const last = bridgeClock(f.last_event_at) ?? bridgeClock(f.connected_at);
      return { text: `Alerts: connected${last != null ? ` · last heard ${last}` : ''}`, tone: 'ok' };
    }
    case 'connecting':
      return { text: 'Alerts: connecting…', tone: 'muted' };
    case 'retrying':
      return { text: `Alerts: not connected: ${f.error ?? 'no answer from the server'} · trying again`, tone: 'warn' };
    case 'unauthorized':
      return { text: `Alerts: not connected: ${f.error ?? 'the server refused the helper'}${a.mode !== 'off' ? ' · asking the server again' : ''}`, tone: 'warn' };
    case 'off':
      return { text: a.mode === 'off' ? 'Alerts: not listening while it is off' : 'Alerts: not connected', tone: a.mode === 'off' ? 'muted' : 'warn' };
    default:
      return { text: `Alerts: ${String(f.state)}`, tone: 'muted' };
  }
}

function AutomationBlock({ bridge, status }: { bridge: TwsBridge; status: BridgeStatus }) {
  const { auto, autoMissing, autoFailure, autoBusy, autoError, linkError } = bridge;
  // The confirm before On: opened by picking On, closed by its buttons or a click elsewhere.
  const [confirmOn, setConfirmOn] = useState(false);
  const head = <span style={{ fontWeight: 600 }}>Automation</span>;
  const line = (text: string, tone: BridgeTone) => <div style={{ fontSize: 11, color: BRIDGE_TONE[tone] }}>{text}</div>;

  // An older bridge: one line, nothing else.
  if (autoMissing) return <div>{head}{line('This helper version has no automation: restart it from the updated folder', 'warn')}</div>;
  if (auto == null) {
    return <div>{head}{autoFailure != null ? line(`No answer from the helper about it: ${autoFailure}`, 'warn') : line('checking…', 'muted')}</div>;
  }

  const choose = (m: AutoMode) => {
    if (m === auto.mode) return;
    if (m === 'on') { setConfirmOn(true); return; }
    setConfirmOn(false);
    bridge.setAutoMode(m);
  };
  const now = autoNowLine(auto, status, autoBusy);
  const feed = autoFeedLine(auto);
  const live = !(auto.rule.paper_only || status.paper_only || status.tws.paper);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {head}
        <Popconfirm
          open={confirmOn}
          onOpenChange={(o) => { if (!o) setConfirmOn(false); }}
          placement="bottomRight"
          title="Turn the automation on?"
          description={<div style={{ maxWidth: 290, fontSize: 12 }}>{autoConfirmText(auto, status)}</div>}
          okText="Turn on"
          okButtonProps={{ danger: live }}
          cancelText="Cancel"
          onConfirm={() => { setConfirmOn(false); bridge.setAutoMode('on'); }}
          onCancel={() => setConfirmOn(false)}
        >
          <span style={{ display: 'inline-block', marginLeft: 'auto' }}>
            <Segmented<AutoMode> size="small" options={MODE_OPTIONS} value={auto.mode} disabled={autoBusy != null} onChange={choose} />
          </span>
        </Popconfirm>
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: BRIDGE_TONE[now.tone] }}>{now.text}</div>
      {/* 15m 2T automation channel */}
      {auto.t2?.enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid #2b3b1f', background: 'rgba(149, 222, 100, 0.05)' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#95de64' }}>15m 2T (Proj EMA {auto.t2.rule.ema_len})</div>
          {autoT2Ranges(auto.t2).map((w, i) => (
            <div key={`t2-${i}`} style={{ fontSize: 11, fontWeight: w.open ? 600 : 400 }}>
              {w.start}–{w.end} · {usd(w.amount_usd)} × {w.max_trades} = {usd(w.budget_usd)} · {w.trades} of {w.max_trades} filled
              {w.waiting > 0 ? `, ${w.waiting} waiting` : ''}
            </div>
          ))}
          <div style={{ fontSize: 11, color: '#bfbfbf' }}>{autoT2RuleLine(auto.t2)}</div>
          <div style={{ fontSize: 11 }}>{autoT2TodayLine(auto.t2)}</div>
          {auto.t2.pending.length > 0 && (
            <div style={{ fontSize: 11, color: '#fadb14' }}>
              Waiting c2 close:{' '}
              {auto.t2.pending.map((p) => {
                const when = bridgeClock(p.ready_at) ?? '';
                const px = p.proj_ema != null ? ` Proj $${p.proj_ema >= 1 ? p.proj_ema.toFixed(2) : p.proj_ema.toFixed(4)}` : '';
                return `${p.ticker} (${when}${px})`;
              }).join(', ')}
            </div>
          )}
        </div>
      )}
      {/* Option A PULL automation channel */}
      {auto.pull_enabled !== false && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 6px', borderRadius: 4, border: '1px solid #1d3940', background: 'rgba(54, 207, 201, 0.04)' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#36cfc9' }}>Option A PULL (1m 20 EMA)</div>
          {autoRangeLines(auto).map((w, i) => (
            <div key={`pl-${i}`} style={{ fontSize: 11, fontWeight: w.open ? 600 : 400 }}>{w.text}</div>
          ))}
          <div style={{ fontSize: 11, color: '#bfbfbf' }}>{autoRuleLine(auto)}</div>
          <div style={{ fontSize: 11 }}>{autoTodayLine(auto)}</div>
        </div>
      )}
      {autoMoneyLine(auto) != null && <div style={{ fontSize: 11 }}>{autoMoneyLine(auto)}</div>}
      {line(feed.text, feed.tone)}
      {linkError != null && auto.feed.state !== 'connected' && line(linkError, 'warn')}
      {autoError != null && line(`The switch did not take: ${autoError}`, 'danger')}
      {autoFailure != null && line(`No fresh answer from the helper: ${autoFailure}`, 'warn')}
      {/* Today's decisions, newest first: about 8 rows, then it scrolls. */}
      <div style={{ maxHeight: 165, overflowY: 'auto', border: '1px solid #303030', borderRadius: 4, padding: '3px 6px', marginTop: 2 }}>
        {auto.decisions.length === 0
          ? <div style={{ fontSize: 11, color: '#8c8c8c' }}>Nothing decided yet today</div>
          : auto.decisions.map((d, i) => (
            <div key={`${d.at}|${d.alert_id}|${i}`} style={{ fontSize: 11, lineHeight: '16px', padding: '1px 0' }}>
              <span style={{ color: '#8c8c8c' }}>{bridgeClock(d.at) ?? '—'}</span>{' '}
              <span style={{ fontWeight: 700, color: d.stage === 't2' ? '#95de64' : '#36cfc9', fontSize: 10 }}>
                {d.stage === 't2' ? '2T' : 'PULL'}
              </span>{' '}
              <span style={{ fontWeight: 600 }}>{d.ticker}</span>{' '}
              <span style={{ color: ACTION_COLOR[d.action], fontWeight: 600 }}>{ACTION_WORD[d.action]}</span>{' '}
              <span style={{ color: '#bfbfbf' }}>{d.text}</span>
            </div>
          ))}
      </div>
    </div>
  );
}

// The panel behind the "TWS" button: the status, this browser's settings, the bridge's own order
// settings (read-only), the halt switch, the automation (2026-11-28) and where the token is.
export function TwsBridgePanel({ bridge }: { bridge: TwsBridge }) {
  const { settings, status, view } = bridge;
  // Drafts: the address and the token are saved when the field is left (or Enter), so a half-typed
  // one is never called. A pasted token of the right form is saved at once.
  const [url, setUrl] = useState(settings.url);
  const [token, setToken] = useState(settings.token);
  const [haltBusy, setHaltBusy] = useState(false);
  const [haltError, setHaltError] = useState<string | null>(null);

  const saveUrl = () => bridge.update({ url });
  const saveToken = (v: string) => bridge.update({ token: v });
  const onToken = (v: string) => {
    setToken(v);
    const t = v.trim();
    if (t === '' || tokenLooksRight(t)) saveToken(t);
  };
  const flipHalt = async () => {
    if (status == null || haltBusy) return;
    setHaltBusy(true);
    setHaltError(await bridge.halt(!status.halted));
    setHaltBusy(false);
  };

  const tokenText = token.trim();
  const label = { fontSize: 11, color: '#8c8c8c', display: 'block', marginBottom: 2 } as const;
  // With the automation's block the panel can be taller than the screen: it scrolls then.
  return (
    <div style={{ width: 330, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' }}>
      <div style={{ color: settings.enabled ? BRIDGE_TONE[view.tone] : '#8c8c8c', fontWeight: 600 }}>
        {settings.enabled ? view.text : 'Off in this browser.'}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
        <Switch size="small" checked={settings.enabled} onChange={(v) => bridge.update({ enabled: v })} />
        <span>Use the TWS bridge in this browser</span>
      </label>
      <div>
        <span style={label}>Token</span>
        <Input.Password
          size="small" value={token} autoComplete="off" spellCheck={false} placeholder="64 characters, from config.json"
          onChange={(e) => onToken(e.target.value)} onBlur={() => saveToken(tokenText)} onPressEnter={() => saveToken(tokenText)}
        />
        {tokenText !== '' && !tokenLooksRight(tokenText) && (
          <span style={{ fontSize: 11, color: BRIDGE_TONE.warn }}>
            The bridge's token is 64 characters (0-9, a-f); this one has {tokenText.length}.
          </span>
        )}
      </div>
      <div>
        <span style={label}>Bridge address</span>
        <Input
          size="small" value={url} autoComplete="off" spellCheck={false}
          onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} onPressEnter={saveUrl}
        />
        {bridgeOrigin(url) == null && (
          <span style={{ fontSize: 11, color: BRIDGE_TONE.warn }}>
            It must be http://127.0.0.1:&lt;port&gt;: the bridge runs on this computer, and the token is sent nowhere else.
          </span>
        )}
      </div>
      <Checkbox checked={settings.buy} onChange={(e) => bridge.update({ buy: e.target.checked })}>
        <span style={{ fontSize: 12 }}>Show the Buy buttons on alerts up to 10 minutes old</span>
      </Checkbox>
      {settings.enabled && status != null && (
        <>
          <Divider style={{ margin: '2px 0' }} />
          <div>
            <span style={{ fontWeight: 600 }}>The bridge's order settings</span>
            <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
              read from the bridge · change them in its config.json, then restart it
            </Text>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', fontSize: 11 }}>
            {orderRows(status).map(([name, value]) => (
              <div key={name} style={{ display: 'contents' }}>
                <span style={{ color: '#8c8c8c', whiteSpace: 'nowrap' }}>{name}</span>
                <span>{value}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button size="small" danger={!status.halted} loading={haltBusy} onClick={() => { void flipHalt(); }}>
              {status.halted ? 'Resume orders' : 'Halt orders'}
            </Button>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {status.halted
                ? 'Halted: no new order and no Chase until you resume. Sell and Cancel still work; orders already in TWS stay there.'
                : 'Halt = no new order and no Chase until you resume. Sell and Cancel still work.'}
            </Text>
          </div>
          {haltError && <span style={{ fontSize: 11, color: BRIDGE_TONE.danger }}>{haltError}</span>}
          <Divider style={{ margin: '2px 0' }} />
          <AutomationBlock bridge={bridge} status={status} />
        </>
      )}
      <Divider style={{ margin: '2px 0' }} />
      <div style={{ fontSize: 11, color: '#8c8c8c', lineHeight: 1.5 }}>
        <div>The token is in <code>tools/tws-bridge/config.json</code> on this computer; the file appears after the first <code>npm start</code> in that folder.</div>
        <div>The browser asks once for permission to reach a program on this computer (Chrome's local network access prompt): allow it. Safari may block the call.</div>
      </div>
    </div>
  );
}

// The sidebar header's "TWS" button: one small button for everybody, and all there is of the
// feature until it is switched on in this browser. It opens the bridge's panel (a click, no hover).
export function TwsBridgeButton({ bridge }: { bridge: TwsBridge }) {
  return (
    <Popover trigger="click" placement="bottomLeft" title="TWS bridge" content={<TwsBridgePanel bridge={bridge} />}>
      <Button size="small" type="text" style={{ marginLeft: 'auto', padding: '0 6px', fontSize: 11, color: '#8c8c8c' }}>TWS</Button>
    </Popover>
  );
}

// The status line under the header, only while the feature is on: "TWS: paper · ready",
// "TWS bridge not running (or the browser blocked the call)", "TWS: LIVE account · ready" in red.
export function TwsBridgeLine({ bridge }: { bridge: TwsBridge }) {
  const { settings, view } = bridge;
  if (!settings.enabled) return null;
  return (
    <div style={{ padding: '2px 8px', borderBottom: '1px solid #262626', fontSize: 11, color: BRIDGE_TONE[view.tone], fontWeight: view.live ? 700 : 400 }}>
      {view.text}
      {view.canOrder && !settings.buy && <span style={{ color: '#8c8c8c', fontWeight: 400 }}> · Buy buttons off</span>}
    </div>
  );
}
