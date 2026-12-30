import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Checkbox, Dropdown, Modal, Typography } from 'antd';
import { CaretDownOutlined, CaretRightOutlined, EllipsisOutlined } from '@ant-design/icons';
import { stageSwitch, type CyclePayload, type OpportunityAlert, type TvSetupInfo, type TvStage } from '../../api/types';
import { tvApi, type TvWatchlist } from '../../api/tv';
import { useAlertLog } from '../../hooks/useAlertLog';
import { useTvAlertStages } from '../../hooks/useTvAlertStages';
import { useHiddenTickers } from '../../hooks/useHiddenTickers';
import { setTvMomoOnly, useTvMomoOnly } from '../../hooks/useTvMomoOnly';
import { activeQuickFilterLabels, passesSetupQuickFilters, useMomentumQuickFilters } from '../../hooks/useMomentumQuickFilters';
import { saveCopiedTvList } from '../../hooks/useTvWatchlistSync';
import { useSelection } from '../../context/SelectionContext';
import { TickerLink } from '../common/TickerLink';
import { TickerLinks } from '../common/TickerLinks';
import { TvStageTag, tvLevelsText, fmtTf, isVbStage, lineTokens, lineDistanceText, crossTfText, retestStopText, popRanText, tapLeadText, brkLeadText, brkLineLeadText, jumpLeadText, pullLeadText, t2LeadText, t2hLeadText, sqzLeadText, isWeakSetup, emaEventKey, popEventKey, tapEventKey, brkEventKey, brkLineEventKey, jumpEventKey, pullEventKey, t2EventKey, t2hEventKey, sqzEventKey, tagNumber, isBandCross, isLineCross, isPopBack, isFreePop, POP_FREE_VOL } from '../common/TvStageTag';
import { GradeCell } from '../common/GradeCell';
import { useIsWarned } from '../common/WarningBadge';
import { TwsBridgeButton, TwsBridgeLine } from './TwsBridgeControl';
import { bridgeActiveOrders, bridgeCard, bridgeQuick, quickKey, useTwsBridge, type BridgeActiveOrder, type BridgeOrderBlock } from '../../hooks/useTwsBridge';
import { BRIDGE_ALERT_MAX_AGE_MS, BRIDGE_EMA_GTD_OPTIONS, BRIDGE_EMA_TIMEFRAMES, BRIDGE_TF_BOUNCE_PRESETS, bridgeArmedActive, bridgeArmedText, bridgeOrderLive, bridgeOrderRequest, bridgePx, bridgeQuickBuyText, bridgeQuickEmaText, bridgeTfLabel, type BridgeArmedBounce, type BridgeButtonText, type BridgeEmaParams, type BridgeEmaTimeframe, type BridgeEntry, type BridgeEodExit, type BridgePreview, type BridgeQuickBuyParams, type BridgeStopParams, type BridgeTargetParams } from '../../api/twsBridge';
import { fmtPct, fmtPrice } from '../../utils/format';
import pineScript from '../../tv/mvwap-bb-setup.pine?raw';
import rvolScript from '../../tv/rvol.pine?raw';
import rvdScript from '../../tv/rvol-delta.pine?raw';
import projEmaScript from '../../tv/projected-ema.pine?raw';
import bbEmaDistScript from '../../tv/bb-ema-distance.pine?raw';

const { Text } = Typography;
const LOCAL_TZ = 'Asia/Tashkent'; // UTC+5, the operator's clock

// What counts as live (operator, 2026-10-05): a fresh CROSS (v21) or RETEST (v28),
// or a pullback still waiting at its line; a v35 EMA cross like a CROSS and its
// v37 BOUNCE like a RETEST. Everything else is "earlier". A v48 POP stays live for the 20
// minutes its BACK can come in (the script's default wait: 20 candles of 1m) unless a BACK or a
// newer POP takes its place first; a BACK like a RETEST.
const LIVE_MIN = { pullback: 60, cross: 15, retest: 15, ema: 15, bounce: 15, band: 15, turn: 15, pop: 20, back: 15, tap: 15, brk: 15, line: 30, jump: 15, pull: 15, t2: 20, t2h: 15, sqz: 20 } as const;   // SQZ 20m; v72: by hand, candle #3; v68: 2T stays live 20m (3m heads-up + 15m candle #3); v65: PULL 15m; v64: JUMP like BRK; v60: LINE waits for break
// The 1m and 2m alerts report the same stage separately; within this window
// they are one event.
const MERGE_MS = 5 * 60_000;
// TWS bridge (2026-11-26): a button that moves money — Buy, Chase, Sell — that has just appeared
// or moved (a new alert pushed the list down, a row above opened, a buy filled and Sell stands
// where Cancel stood) takes no click for this long, so a click aimed at one thing cannot land on
// the button that slid under the cursor. Since 11-27 a move sideways counts too, and an alert's
// two buy buttons (Buy and the stop entry beside it) are held together: when Buy's label changes
// ("sending…" and back) the other slides along, and a click aimed at one could land on the other.
const BUY_HOLD_MS = 600;
// An order's line: still working (or selling), holding shares, over.
const ORDER_TONE = { working: '#d9d9d9', filled: '#95de64', done: '#8c8c8c' } as const;
// The bridge's buttons. Until 12-08 they were smaller than antd's small (20 and 18 px) to keep the card compact. 12-09,
// the operator going back to trading by hand ("I think we should improve buy/sell buttons"): bigger and easier to hit,
// on a row of their own in two equal columns (Buy | Buy if ≥; Sell where Buy stood once shares are held), a short word
// on the button and its details in small text under it.
const BTN_ROW = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, width: '100%', marginTop: 3 } as const;
const BTN_CELL = { display: 'flex', flexDirection: 'column', minWidth: 0 } as const;
const BUY_BTN = { height: 28, padding: '0 8px', fontSize: 12, lineHeight: '26px', fontWeight: 600, width: '100%', overflow: 'hidden' } as const;
const ORDER_BTN = { height: 28, padding: '0 8px', fontSize: 12, lineHeight: '26px', borderRadius: 4, width: '100%', overflow: 'hidden' } as const;
const SELL_BTN = { ...ORDER_BTN, fontWeight: 600 } as const;
const BTN_NOTE = { fontSize: 10, lineHeight: '13px', color: '#8c8c8c', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 } as const;
const SHARED_GRID = { display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 4, marginTop: 5 } as const;
const EMA_GRID = { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4, marginTop: 6, paddingTop: 6, borderTop: '1px solid #262626' } as const;
const EMA_FIELD = { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } as const;
const EMA_LABEL = { fontSize: 9, lineHeight: '11px', color: '#8c8c8c', textTransform: 'uppercase', letterSpacing: 0.3 } as const;
const EMA_INPUT = {
  width: '100%', height: 22, padding: '0 4px', fontSize: 11, lineHeight: '20px', color: '#f0f0f0',
  background: '#1f1f1f', border: '1px solid #3a3a3a', borderRadius: 4, outline: 'none', boxSizing: 'border-box',
} as const;
const EMA_BTN = { ...BUY_BTN, background: '#13c2c2', borderColor: '#13c2c2', color: '#141414', marginTop: 5 } as const;
const ARM_BTN = { ...BUY_BTN, background: '#faad14', borderColor: '#faad14', color: '#141414', marginTop: 0 } as const;
const EMA_STORAGE_KEY = 'twsBridge.emaQuick';
interface QuickStoredSettings extends BridgeEmaParams {
  askOffsetPct: number;
  maxSpreadPct: number;
}
const EMA_DEFAULTS: QuickStoredSettings = {
  amountUsd: null,
  askOffsetPct: 1,
  maxSpreadPct: 0,
  emaLen: 20,
  emaTf: '1m',
  offsetPct: 1,
  takeProfitPct: 15,
  stopPct: 8,
  followEma: true,
  projectEma: false,
  confirmBounce: false,
  bouncePct: 2,
  maxDipPct: 5,
  maxPullbackPct: 20,
  confirmSec: 15,
  reclaimTarget: true,
  eodExit: '15:55',
  validMin: null,
};
const SL_EMA_STORAGE_KEY = 'twsBridge.slEma';

interface SlEmaParams {
  emaLen: number;
  emaTf: BridgeEmaTimeframe;
  offsetPct: number;
}
interface SlEmaDraft {
  emaLen: string;
  emaTf: BridgeEmaTimeframe;
  offsetPct: string;
}
const SL_EMA_DEFAULTS: SlEmaParams = { emaLen: 7, emaTf: '1m', offsetPct: 0.5 };

function loadSlEmaParams(): SlEmaParams {
  try {
    const raw = localStorage.getItem(SL_EMA_STORAGE_KEY);
    if (!raw) return SL_EMA_DEFAULTS;
    const v = JSON.parse(raw) as Partial<Record<keyof SlEmaParams, unknown>>;
    const emaLen = typeof v.emaLen === 'number' && Number.isInteger(v.emaLen) && v.emaLen >= 2 && v.emaLen <= 200 ? v.emaLen : SL_EMA_DEFAULTS.emaLen;
    const emaTf = typeof v.emaTf === 'string' && (BRIDGE_EMA_TIMEFRAMES as readonly string[]).includes(v.emaTf) ? (v.emaTf as BridgeEmaTimeframe) : SL_EMA_DEFAULTS.emaTf;
    const offsetPct = typeof v.offsetPct === 'number' && Number.isFinite(v.offsetPct) && v.offsetPct >= 0 && v.offsetPct <= 10 ? v.offsetPct : SL_EMA_DEFAULTS.offsetPct;
    return { emaLen, emaTf, offsetPct };
  } catch {
    return SL_EMA_DEFAULTS;
  }
}

function saveSlEmaParams(p: SlEmaParams): void {
  try { localStorage.setItem(SL_EMA_STORAGE_KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

function parseSlEmaDraft(d: SlEmaDraft): SlEmaParams | null {
  const emaLen = Number(d.emaLen);
  const offsetPct = Number(d.offsetPct);
  if (d.emaLen.trim() === '' || !Number.isInteger(emaLen) || emaLen < 2 || emaLen > 200) return null;
  if (d.offsetPct.trim() === '' || !Number.isFinite(offsetPct) || offsetPct < 0 || offsetPct > 10) return null;
  return { emaLen, emaTf: d.emaTf, offsetPct };
}

function parseLevelInput(
  raw: string,
  kind: 'sl' | 'tp',
): { kind: 'price'; price: number; label: string } | { kind: 'pct'; pct: number; label: string } | null {
  const s = raw.trim().replaceAll('−', '-');
  if (s === '') return null;
  const isPct = s.endsWith('%') || s.startsWith('+') || s.startsWith('-');
  if (isPct) {
    const cleaned = s.endsWith('%') ? s.slice(0, -1).trim() : s;
    if (cleaned === '' || cleaned === '+' || cleaned === '-') return null;
    const n = Number(cleaned);
    const maxPct = kind === 'sl' ? 500 : 1000;
    if (!Number.isFinite(n) || n < -50 || n > maxPct) return null;
    const sign = n > 0 ? '+' : n < 0 ? '−' : '';
    return { kind: 'pct', pct: n, label: `${sign}${Math.abs(n)}%` };
  }
  const cleaned = s.startsWith('$') ? s.slice(1).trim() : s;
  if (cleaned === '') return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0 || n >= 100_000) return null;
  return { kind: 'price', price: n, label: bridgePx(n) };
}

const MANAGE_BOX = { display: 'flex', flexDirection: 'column', gap: 4, width: '100%', marginTop: 4, paddingTop: 4, borderTop: '1px solid #262626' } as const;
const MANAGE_ROW = { display: 'flex', alignItems: 'center', gap: 4, width: '100%', minWidth: 0 } as const;
const MINI_BTN = { height: 24, padding: '0 6px', fontSize: 11, lineHeight: '22px', borderRadius: 4, flexShrink: 0 } as const;
const MINI_SELL_BTN = { ...MINI_BTN, height: 28, lineHeight: '26px', fontWeight: 600 } as const;
const MINI_INPUT = {
  height: 24, padding: '0 5px', fontSize: 11, lineHeight: '22px', color: '#f0f0f0',
  background: '#1f1f1f', border: '1px solid #3a3a3a', borderRadius: 4, outline: 'none', boxSizing: 'border-box', minWidth: 0,
} as const;
const MANAGE_TAG = { fontSize: 10, color: '#8c8c8c', width: 18, flexShrink: 0, fontWeight: 600 } as const;

interface EmaDraft {
  amountUsd: string;      // '' = bridge config default
  askOffsetPct: string;   // instant Buy ask +% (0..5)
  maxSpreadPct: string;   // instant Buy max spread % (0 or '' = off)
  emaLen: string;
  emaTf: BridgeEmaTimeframe;
  offsetPct: string;
  takeProfitPct: string;
  stopPct: string;
  followEma: boolean;
  projectEma: boolean;
  confirmBounce: boolean;
  bouncePct: string;
  maxDipPct: string;
  maxPullbackPct: string;
  confirmSec: string;
  reclaimTarget: boolean;
  eodExit: BridgeEodExit;
  validMin: string; // '' = Auto (by TF), else minutes (e.g. '30', '60', '120')
}

function loadEmaParams(): QuickStoredSettings {
  try {
    const raw = localStorage.getItem(EMA_STORAGE_KEY);
    if (!raw) return EMA_DEFAULTS;
    const v = JSON.parse(raw) as Partial<Record<keyof QuickStoredSettings, unknown>>;
    const amountUsd = typeof v.amountUsd === 'number' && Number.isFinite(v.amountUsd) && v.amountUsd >= 1 && v.amountUsd <= 100_000 ? v.amountUsd : null;
    const askOffsetPct = typeof v.askOffsetPct === 'number' && Number.isFinite(v.askOffsetPct) && v.askOffsetPct >= 0 && v.askOffsetPct <= 5 ? v.askOffsetPct : EMA_DEFAULTS.askOffsetPct;
    const maxSpreadPct = typeof v.maxSpreadPct === 'number' && Number.isFinite(v.maxSpreadPct) && v.maxSpreadPct >= 0 && v.maxSpreadPct <= 20 ? v.maxSpreadPct : EMA_DEFAULTS.maxSpreadPct;
    const emaLen = typeof v.emaLen === 'number' && Number.isInteger(v.emaLen) && v.emaLen >= 2 && v.emaLen <= 200 ? v.emaLen : EMA_DEFAULTS.emaLen;
    const emaTf = typeof v.emaTf === 'string' && (BRIDGE_EMA_TIMEFRAMES as readonly string[]).includes(v.emaTf) ? (v.emaTf as BridgeEmaTimeframe) : EMA_DEFAULTS.emaTf;
    const offsetPct = typeof v.offsetPct === 'number' && Number.isFinite(v.offsetPct) && v.offsetPct >= 0 && v.offsetPct <= 10 ? v.offsetPct : EMA_DEFAULTS.offsetPct;
    const takeProfitPct = typeof v.takeProfitPct === 'number' && Number.isFinite(v.takeProfitPct) && v.takeProfitPct >= 0 && v.takeProfitPct <= 100 ? v.takeProfitPct : EMA_DEFAULTS.takeProfitPct;
    const stopPct = typeof v.stopPct === 'number' && Number.isFinite(v.stopPct) && v.stopPct >= 0 && v.stopPct <= 50 ? v.stopPct : EMA_DEFAULTS.stopPct;
    const confirmBounce = typeof v.confirmBounce === 'boolean' ? v.confirmBounce : false;
    const bouncePct = typeof v.bouncePct === 'number' && Number.isFinite(v.bouncePct) && v.bouncePct >= 0.5 && v.bouncePct <= 10 ? v.bouncePct : 2;
    const maxDipPct = typeof v.maxDipPct === 'number' && Number.isFinite(v.maxDipPct) && v.maxDipPct >= 1 && v.maxDipPct <= 15 ? v.maxDipPct : 5;
    const maxPullbackPct = typeof v.maxPullbackPct === 'number' && Number.isFinite(v.maxPullbackPct) && v.maxPullbackPct >= 0 && v.maxPullbackPct <= 60 ? v.maxPullbackPct : 20;
    const confirmSec = typeof v.confirmSec === 'number' && Number.isInteger(v.confirmSec) && v.confirmSec >= 0 && v.confirmSec <= 300 ? v.confirmSec : 15;
    const reclaimTarget = typeof v.reclaimTarget === 'boolean' ? v.reclaimTarget : true;
    const eodExit: BridgeEodExit = v.eodExit === '' || v.eodExit === '15:55' || v.eodExit === '19:50' ? v.eodExit : BRIDGE_TF_BOUNCE_PRESETS[emaTf].eodExit;
    const followEma = typeof v.followEma === 'boolean' ? v.followEma : EMA_DEFAULTS.followEma;
    const projectEma = typeof v.projectEma === 'boolean' ? v.projectEma : EMA_DEFAULTS.projectEma;
    const validMin = typeof v.validMin === 'number' && Number.isInteger(v.validMin) && v.validMin >= 1 && v.validMin <= 10080 ? v.validMin : null;
    return { amountUsd, askOffsetPct, maxSpreadPct, emaLen, emaTf, offsetPct, takeProfitPct, stopPct, followEma, projectEma, confirmBounce, bouncePct, maxDipPct, maxPullbackPct, confirmSec, reclaimTarget, eodExit, validMin };
  } catch {
    return EMA_DEFAULTS;
  }
}

function saveEmaParams(p: QuickStoredSettings): void {
  try { localStorage.setItem(EMA_STORAGE_KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

function toEmaDraft(p: QuickStoredSettings): EmaDraft {
  return {
    amountUsd: p.amountUsd != null ? String(p.amountUsd) : '',
    askOffsetPct: String(p.askOffsetPct),
    maxSpreadPct: String(p.maxSpreadPct),
    emaLen: String(p.emaLen),
    emaTf: p.emaTf,
    offsetPct: String(p.offsetPct),
    takeProfitPct: String(p.takeProfitPct),
    stopPct: String(p.stopPct),
    followEma: p.followEma,
    projectEma: p.projectEma,
    confirmBounce: p.confirmBounce === true,
    bouncePct: String(p.bouncePct ?? 2),
    maxDipPct: String(p.maxDipPct ?? 5),
    maxPullbackPct: String(p.maxPullbackPct ?? 20),
    confirmSec: String(p.confirmSec ?? 15),
    reclaimTarget: p.reclaimTarget !== false,
    eodExit: p.eodExit ?? BRIDGE_TF_BOUNCE_PRESETS[p.emaTf].eodExit,
    validMin: p.validMin != null ? String(p.validMin) : '',
  };
}

function parseOptionalUsd(raw: string): { ok: true; value: number | null } | { ok: false } {
  const s = raw.trim();
  if (s === '') return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 1 || n > 100_000) return { ok: false };
  return { ok: true, value: n };
}

function parseCustomPrice(raw: string): { ok: true; value: number | null } | { ok: false } {
  const s = raw.trim().replace(/^\$/, '').trim();
  if (s === '') return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n >= 100_000) return { ok: false };
  return { ok: true, value: n };
}

function parseEmaDraft(d: EmaDraft): BridgeEmaParams | null {
  const usd = parseOptionalUsd(d.amountUsd);
  if (!usd.ok) return null;
  const emaLen = Number(d.emaLen);
  const offsetPct = Number(d.offsetPct);
  const takeProfitPct = Number(d.takeProfitPct);
  const stopPct = Number(d.stopPct);
  const bouncePct = Number(d.bouncePct);
  const maxDipPct = Number(d.maxDipPct);
  const maxPullbackPct = d.maxPullbackPct.trim() === '' ? 0 : Number(d.maxPullbackPct);
  const confirmSec = d.confirmSec.trim() === '' ? 0 : Number(d.confirmSec);
  if (d.emaLen.trim() === '' || !Number.isInteger(emaLen) || emaLen < 2 || emaLen > 200) return null;
  if (d.offsetPct.trim() === '' || !Number.isFinite(offsetPct) || offsetPct < 0 || offsetPct > 10) return null;
  if (d.takeProfitPct.trim() === '' || !Number.isFinite(takeProfitPct) || takeProfitPct < 0 || takeProfitPct > 100) return null;
  if (d.stopPct.trim() === '' || !Number.isFinite(stopPct) || stopPct < 0 || stopPct > 50) return null;
  if (d.confirmBounce) {
    if (d.bouncePct.trim() === '' || !Number.isFinite(bouncePct) || bouncePct < 0.5 || bouncePct > 10) return null;
    if (d.maxDipPct.trim() === '' || !Number.isFinite(maxDipPct) || maxDipPct < 1 || maxDipPct > 15) return null;
    if (!Number.isFinite(maxPullbackPct) || maxPullbackPct < 0 || maxPullbackPct > 60) return null;
    if (!Number.isInteger(confirmSec) || confirmSec < 0 || confirmSec > 300) return null;
  }
  let validMin: number | null = null;
  if (d.validMin !== '') {
    const parsed = Number(d.validMin);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080) return null;
    validMin = parsed;
  }
  return {
    amountUsd: usd.value,
    emaLen, emaTf: d.emaTf, offsetPct, takeProfitPct, stopPct,
    followEma: d.followEma,
    projectEma: d.projectEma,
    confirmBounce: d.confirmBounce,
    bouncePct: Number.isFinite(bouncePct) && bouncePct >= 0.5 && bouncePct <= 10 ? bouncePct : 2,
    maxDipPct: Number.isFinite(maxDipPct) && maxDipPct >= 1 && maxDipPct <= 15 ? maxDipPct : 5,
    maxPullbackPct: Number.isFinite(maxPullbackPct) && maxPullbackPct >= 0 && maxPullbackPct <= 60 ? maxPullbackPct : 20,
    confirmSec: Number.isInteger(confirmSec) && confirmSec >= 0 && confirmSec <= 300 ? confirmSec : 15,
    reclaimTarget: d.reclaimTarget,
    eodExit: d.eodExit,
    validMin,
  };
}

function parseQuickBuyDraft(d: EmaDraft, customPriceRaw: string): BridgeQuickBuyParams | null {
  const usd = parseOptionalUsd(d.amountUsd);
  if (!usd.ok) return null;
  const custom = parseCustomPrice(customPriceRaw);
  if (!custom.ok) return null;
  const takeProfitPct = Number(d.takeProfitPct);
  const stopPct = Number(d.stopPct);
  if (d.takeProfitPct.trim() === '' || !Number.isFinite(takeProfitPct) || takeProfitPct < 0 || takeProfitPct > 100) return null;
  if (d.stopPct.trim() === '' || !Number.isFinite(stopPct) || stopPct < 0 || stopPct > 50) return null;
  const bouncePct = Number(d.bouncePct);
  const maxDipPct = Number(d.maxDipPct);
  const maxPullbackPct = d.maxPullbackPct.trim() === '' ? 0 : Number(d.maxPullbackPct);
  const confirmSec = d.confirmSec.trim() === '' ? 0 : Number(d.confirmSec);
  let validMin: number | null = null;
  if (d.validMin !== '') {
    const parsed = Number(d.validMin);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080) return null;
    validMin = parsed;
  }
  if (custom.value != null) {
    if (d.confirmBounce) {
      if (d.bouncePct.trim() === '' || !Number.isFinite(bouncePct) || bouncePct < 0.5 || bouncePct > 10) return null;
      if (d.maxDipPct.trim() === '' || !Number.isFinite(maxDipPct) || maxDipPct < 1 || maxDipPct > 15) return null;
      if (!Number.isFinite(maxPullbackPct) || maxPullbackPct < 0 || maxPullbackPct > 60) return null;
      if (!Number.isInteger(confirmSec) || confirmSec < 0 || confirmSec > 300) return null;
    }
    return {
      amountUsd: usd.value,
      limitOffsetPct: 0,
      takeProfitPct,
      stopPct,
      maxSpreadPct: 0,
      customPrice: custom.value,
      validMin,
      confirmBounce: d.confirmBounce,
      bouncePct: Number.isFinite(bouncePct) && bouncePct >= 0.5 && bouncePct <= 10 ? bouncePct : 2,
      maxDipPct: Number.isFinite(maxDipPct) && maxDipPct >= 1 && maxDipPct <= 15 ? maxDipPct : 5,
      maxPullbackPct: Number.isFinite(maxPullbackPct) && maxPullbackPct >= 0 && maxPullbackPct <= 60 ? maxPullbackPct : 20,
      confirmSec: Number.isInteger(confirmSec) && confirmSec >= 0 && confirmSec <= 300 ? confirmSec : 15,
      reclaimTarget: d.reclaimTarget,
      eodExit: d.eodExit,
    };
  }
  const askOffsetPct = Number(d.askOffsetPct);
  const maxSpreadPct = d.maxSpreadPct.trim() === '' ? 0 : Number(d.maxSpreadPct);
  if (d.askOffsetPct.trim() === '' || !Number.isFinite(askOffsetPct) || askOffsetPct < 0 || askOffsetPct > 5) return null;
  if (!Number.isFinite(maxSpreadPct) || maxSpreadPct < 0 || maxSpreadPct > 20) return null;
  return {
    amountUsd: usd.value,
    limitOffsetPct: askOffsetPct,
    takeProfitPct,
    stopPct,
    maxSpreadPct,
    customPrice: null,
  };
}

function mergeStoredFromDraft(d: EmaDraft): QuickStoredSettings {
  const prev = loadEmaParams();
  const usd = parseOptionalUsd(d.amountUsd);
  const askOffsetPct = Number(d.askOffsetPct);
  const maxSpreadPct = d.maxSpreadPct.trim() === '' ? 0 : Number(d.maxSpreadPct);
  const emaLen = Number(d.emaLen);
  const offsetPct = Number(d.offsetPct);
  const takeProfitPct = Number(d.takeProfitPct);
  const stopPct = Number(d.stopPct);
  const bouncePct = Number(d.bouncePct);
  const maxDipPct = Number(d.maxDipPct);
  const maxPullbackPct = d.maxPullbackPct.trim() === '' ? 0 : Number(d.maxPullbackPct);
  const confirmSec = d.confirmSec.trim() === '' ? 0 : Number(d.confirmSec);
  const parsedValid = d.validMin === '' ? null : Number(d.validMin);
  return {
    amountUsd: usd.ok ? usd.value : prev.amountUsd,
    askOffsetPct: d.askOffsetPct.trim() !== '' && Number.isFinite(askOffsetPct) && askOffsetPct >= 0 && askOffsetPct <= 5 ? askOffsetPct : prev.askOffsetPct,
    maxSpreadPct: Number.isFinite(maxSpreadPct) && maxSpreadPct >= 0 && maxSpreadPct <= 20 ? maxSpreadPct : prev.maxSpreadPct,
    emaLen: d.emaLen.trim() !== '' && Number.isInteger(emaLen) && emaLen >= 2 && emaLen <= 200 ? emaLen : prev.emaLen,
    emaTf: d.emaTf,
    offsetPct: d.offsetPct.trim() !== '' && Number.isFinite(offsetPct) && offsetPct >= 0 && offsetPct <= 10 ? offsetPct : prev.offsetPct,
    takeProfitPct: d.takeProfitPct.trim() !== '' && Number.isFinite(takeProfitPct) && takeProfitPct >= 0 && takeProfitPct <= 100 ? takeProfitPct : prev.takeProfitPct,
    stopPct: d.stopPct.trim() !== '' && Number.isFinite(stopPct) && stopPct >= 0 && stopPct <= 50 ? stopPct : prev.stopPct,
    followEma: d.followEma,
    projectEma: d.projectEma,
    confirmBounce: d.confirmBounce,
    bouncePct: d.bouncePct.trim() !== '' && Number.isFinite(bouncePct) && bouncePct >= 0.5 && bouncePct <= 10 ? bouncePct : prev.bouncePct,
    maxDipPct: d.maxDipPct.trim() !== '' && Number.isFinite(maxDipPct) && maxDipPct >= 1 && maxDipPct <= 15 ? maxDipPct : prev.maxDipPct,
    maxPullbackPct: Number.isFinite(maxPullbackPct) && maxPullbackPct >= 0 && maxPullbackPct <= 60 ? maxPullbackPct : prev.maxPullbackPct,
    confirmSec: Number.isInteger(confirmSec) && confirmSec >= 0 && confirmSec <= 300 ? confirmSec : prev.confirmSec,
    reclaimTarget: d.reclaimTarget,
    eodExit: d.eodExit,
    validMin: parsedValid === null ? null : (Number.isInteger(parsedValid) && parsedValid >= 1 && parsedValid <= 10080 ? parsedValid : prev.validMin),
  };
}

function t2EmaTimeframe(candleTf: string | null | undefined): BridgeEmaTimeframe {
  const raw = (candleTf ?? '15').trim().toLowerCase();
  if (raw === 'd' || raw === '1d') return '1d';
  if (raw === '60') return '1h';
  if (raw === '120') return '2h';
  if (raw === '240') return '4h';
  const withM = raw.endsWith('m') || raw.endsWith('h') ? raw : `${raw}m`;
  return (BRIDGE_EMA_TIMEFRAMES as readonly string[]).includes(withM) ? (withM as BridgeEmaTimeframe) : '15m';
}

function t2EmaParams(s: TvSetupInfo, current: EmaDraft): BridgeEmaParams {
  const parsed = parseEmaDraft(current);
  const emaLen = typeof s.ema_len === 'number' && Number.isInteger(s.ema_len) && s.ema_len >= 2 && s.ema_len <= 200 ? s.ema_len : 7;
  return {
    amountUsd: parsed?.amountUsd ?? null,
    emaLen,
    emaTf: t2EmaTimeframe(s.candle_tf),
    offsetPct: parsed?.offsetPct ?? 0.5,
    takeProfitPct: parsed?.takeProfitPct ?? 25,
    stopPct: parsed?.stopPct ?? 8,
    // 16-day / 42-day 2T studies: static 15m Proj EMA resting limit (Follow OFF, Bounce OFF) beats chasing on green 2T.
    followEma: false,
    projectEma: true,
    confirmBounce: false,
    bouncePct: parsed?.bouncePct ?? 2,
    maxDipPct: parsed?.maxDipPct ?? 5,
    maxPullbackPct: parsed?.maxPullbackPct ?? 20,
    confirmSec: parsed?.confirmSec ?? 15,
    reclaimTarget: parsed?.reclaimTarget !== false,
    eodExit: parsed?.eodExit ?? BRIDGE_TF_BOUNCE_PRESETS[t2EmaTimeframe(s.candle_tf)].eodExit,
    validMin: null,
  };
}

function makeEmaPreviewKey(ticker: string, p: BridgeEmaParams): string {
  return `${ticker}|${p.amountUsd ?? 'def'}|${p.emaLen}|${p.emaTf}|${p.offsetPct}|${p.takeProfitPct}|${p.stopPct}|${p.projectEma ? 1 : 0}|${p.validMin ?? 'auto'}`;
}
// The same afternoon, with those buttons on screen (five cards filled half the sidebar): "maybe we remove the label
// from buttons and place them before the minutes", and "leave QuickOrder button as-is". On a card the buttons now
// stand in its head row, before the alert's age, with a short word on each ("Buy", "≥ 2.22"; "Sell …" where Buy
// stood once the alert's order holds shares) and nothing under them. What a click sends is spelled out on the
// quick order's two buttons at the top, which use the same settings. The quick order and the Orders tab keep the
// row of two columns with the small text.
const HEAD_BTNS = { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, cursor: 'default' } as const;
const HEAD_BTN = { height: 26, padding: '0 9px', fontSize: 12, lineHeight: '24px', fontWeight: 600, minWidth: 46 } as const;
const HEAD_ORDER_BTN = { ...HEAD_BTN, fontWeight: 400, borderRadius: 4, minWidth: 0 } as const;
// `loose_exit` on an order: the one way this setup could go short, so it is said in so many words.
const LOOSE_EXIT = 'an exit order is still working in TWS on a closed position: the bridge is cancelling it; check TWS';
// 2026-11-28: the small tag before the line of an order the bridge's automation placed by itself.
const AUTO_TAG = {
  display: 'inline-block', fontSize: 9, lineHeight: '13px', padding: '0 4px', marginRight: 4, borderRadius: 3,
  border: '1px solid #13a8a8', color: '#5cdbd3', fontWeight: 600, verticalAlign: 1,
} as const;
// …and what its exit watch is doing: selling at the bid after the take-profit was crossed or the stop came due.
const WATCH_TONE = '#faad14';

interface SetupEvent {
  id: string;
  ids: string[];       // the alert ids of every merged copy (the 1m and 30s alerts' rows), `id` first
  at: number;          // ms
  price: number | null;
  setup: TvSetupInfo;
  tfs: string[];       // the alert timeframes that reported it
  notified: boolean;
}
interface TickerCard {
  ticker: string;
  events: SetupEvent[];   // oldest first, 1m/2m copies merged — every stage (the day trail)
  current: SetupEvent;    // the live event, or the latest one of a shown stage
  live: boolean;
  resolved: boolean;      // CROSS / RETEST / HELD / BROKEN, or a PULLBACK a later BROKEN / HELD closed
  // How a PULLBACK shown as current ended — labelled on the row, since BROKEN /
  // HELD are usually switched off and hidden (2026-10-13, WFF 00:34 → broke 00:35).
  outcome: { stage: 'broken' | 'held'; at: number } | null;
}

// One setup thread per line combination: pullback (session / month / year and
// combinations). A pullback's BROKEN / HELD also closes an open pullback on any
// combination sharing one of its lines. The v21 VWAP + BB cross and its v28
// RETEST are their own thread, one per line combination (v22). The v48 POP and
// its BACK are one thread too: the BACK takes the POP's place as the thread's
// latest event, like a RETEST its CROSS. A BACK whose POP was never stored
// (the script's filters let only the BACK through) starts the thread itself.
// A weak POP or BACK (v49) is in the thread like a weak EMA cross: in the day
// trail, never the ticker's row (`listed` in buildCards).
function threadOf(s: TvSetupInfo): string {
  if (isPopBack(s.stage)) return `pp:${s.candle_tf ?? ''}`;   // v48: one thread per basis timeframe (no VWAP line), apart from TURN's
  if (s.stage === 'tap') return `tp:${s.candle_tf ?? ''}`;    // v57: a setup of its own, one thread whatever line it touched
  if (s.stage === 'brk' || s.stage === 'line') return `br:${s.candle_tf ?? ''}`;    // v59: a setup of its own too; v60: its LINE is in its thread, and the BRK takes the LINE's place like a BACK its POP
  if (s.stage === 'jump') return `jp:${s.candle_tf ?? ''}`;   // v64: a setup of its own, one thread per candle timeframe
  if (s.stage === 'pull') return `pl:${s.candle_tf ?? ''}`;   // v65: Option A pullback toward rising 20 EMA, one thread per candle timeframe
  if (s.stage === 't2') return `t2:${s.candle_tf ?? '15'}`;   // v68: 15m 2-consecutive EMA 7 touch -> 3rd-candle Projected EMA heads-up
  if (s.stage === 't2h') return `t2h:${s.candle_tf ?? '15'}`; // v72: a 2T by hand, a thread of its own
  if (s.stage === 'sqz') return `sqz:${s.candle_tf ?? '5'}`;  // bb-ema-distance v2.3: Fresh Squeeze Expansion, a thread of its own
  if (s.stage === 'turn') return `tn:${s.candle_tf ?? ''}`;   // v47: a setup of its own, one thread per basis timeframe (it has no VWAP line)
  if (isBandCross(s)) return `bd:${lineTokens(s.stage, s.line).join('+')}`;   // v40: the band's crosses, beside the EMA's
  if (s.stage === 'ema' || s.stage === 'bounce') return `em:${lineTokens(s.stage, s.line).join('+')}`;   // v35: its own thread per line, with its v37 BOUNCE
  if (isVbStage(s.stage)) return `vb:${lineTokens(s.stage, s.line).join('+')}`;
  return `pb:${lineTokens(s.stage, s.line).join('+') || 'none'}`;
}

// `shown`: the ⚙ menu's 📐 stage switches (2026-10-06). Every listed alert gets its own
// chronological row (ungrouped by ticker so a newer POP or weak alert never hides a live
// PULL or its Limit @ EMA button); exact multi-timeframe copies still merge via MERGE_MS,
// and each row keeps its ticker's full day trail when expanded.
function buildCards(alerts: OpportunityAlert[], now: number, shown: (stage: TvStage) => boolean): TickerCard[] {
  const byTicker = new Map<string, SetupEvent[]>();
  const sorted = alerts
    .filter((a) => a.kinds.includes('tv_setup') && a.setup)
    .map((a) => ({ a, at: Date.parse(a.at) }))
    .sort((x, y) => x.at - y.at);
  for (const { a, at } of sorted) {
    const s = a.setup!;
    const list = byTicker.get(a.ticker) ?? [];
    // A VB CROSS / RETEST comes from one alert: only a copy of the same one merges, not the next.
    const dup = list.find((e) => e.setup.stage === s.stage && threadOf(e.setup) === threadOf(s) && at - e.at <= MERGE_MS
      && (s.stage !== 'cross' || e.setup.cross_n === s.cross_n) && (s.stage !== 'retest' || e.setup.retest_n === s.retest_n)
      && ((!isLineCross(s.stage) && s.stage !== 'bounce') || emaEventKey(e.setup) === emaEventKey(s))
      && (s.stage !== 'turn' || e.setup.turn_n === s.turn_n)
      // v49: a weak POP / BACK takes no day's number, so the number alone doesn't tell it from the next
      && (!isPopBack(s.stage) || popEventKey(e.setup) === popEventKey(s))
      && (s.stage !== 'tap' || tapEventKey(e.setup) === tapEventKey(s))     // v57: a TAP by its day's number
      && (s.stage !== 'brk' || brkEventKey(e.setup) === brkEventKey(s))     // v59: a BRK the same
      && (s.stage !== 'line' || brkLineEventKey(e.setup) === brkLineEventKey(s))   // v60: and its LINE
      && (s.stage !== 'jump' || jumpEventKey(e.setup) === jumpEventKey(s))     // v64: a JUMP by its day's number
      && (s.stage !== 'pull' || pullEventKey(e.setup) === pullEventKey(s))     // v65: a PULL by its day's number
      && (s.stage !== 't2' || t2EventKey(e.setup) === t2EventKey(s))           // v68: a 2T by its day's number
      && (s.stage !== 't2h' || t2hEventKey(e.setup) === t2hEventKey(s))        // v72: a by-hand one by its own
      && (s.stage !== 'sqz' || sqzEventKey(e.setup) === sqzEventKey(s)));      // bb-ema-distance v2.3: SQZ by its day's number
    if (dup) {
      if (s.tf && !dup.tfs.includes(s.tf)) dup.tfs.push(s.tf);
      if (!dup.ids.includes(a.id)) dup.ids.push(a.id);
      dup.notified ||= s.notified;
    } else {
      list.push({ id: a.id, ids: [a.id], at, price: a.price, setup: s, tfs: s.tf ? [s.tf] : [], notified: s.notified });
    }
    byTicker.set(a.ticker, list);
  }
  const cards: TickerCard[] = [];
  const listed = (e: SetupEvent) => shown(e.setup.stage) && !isWeakSetup(e.setup);
  for (const [ticker, events] of byTicker) {
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!listed(e)) continue;
      const st = e.setup.stage;
      let closer: SetupEvent | null = null;
      if (st === 'pullback') {
        const lines = lineTokens(st, e.setup.line);
        for (let j = i + 1; j < events.length; j++) {
          const x = events[j];
          if ((x.setup.stage === 'broken' || x.setup.stage === 'held')
            && lineTokens(x.setup.stage, x.setup.line).some((t) => lines.includes(t))) {
            closer = x;
            break;
          }
        }
      }
      const closed = closer != null;
      const limit = (LIVE_MIN as Record<string, number | undefined>)[st];
      const live = !closed && limit != null && now - e.at <= limit * 60_000;
      const resolved = st === 'cross' || st === 'retest' || st === 'ema' || st === 'bounce' || st === 'band' || st === 'turn' || st === 'pop' || st === 'back' || st === 'tap' || st === 'brk' || st === 'line' || st === 'jump' || st === 'pull' || st === 't2' || st === 't2h' || st === 'sqz' || st === 'held' || st === 'broken' || closed;
      const outcome = closed ? { stage: closer!.setup.stage as 'broken' | 'held', at: closer!.at } : null;
      cards.push({ ticker, events, current: e, live, resolved, outcome });
    }
  }
  return cards;
}

// 2026-11-27: a row that pinged on any name — an announced POP or BACK that passes the volume
// rule (isFreePop: not weak, a reading of POP_FREE_VOL or more), or any strong cyan PULL.
// Off the Momentum list its card stays visible under "Show only Momentum tickers", is not dimmed,
// and reads "off Momentum" where the ⭐ would be.
function pingedOnAnyName(e: SetupEvent): boolean {
  return (e.notified && isFreePop(e.setup)) || (e.setup.stage === 'pull' && !isWeakSetup(e.setup));
}

// "Show only Momentum tickers ⭐": the cards that stay — a ticker on the Momentum screen right
// now, and (2026-11-27) a card whose row is a POP or a BACK that pinged on any name. Every other
// card off the screen is hidden, and counted in "N off Momentum not shown".
function momoOnlyCards(cards: TickerCard[], onMomentum: (ticker: string) => boolean): TickerCard[] {
  return cards.filter((c) => onMomentum(c.ticker) || pingedOnAnyName(c.current));
}

// The chart level a card's limit button rests its buy at: a PULL's 20 EMA; (v72) a by-hand 2T's halfway price, because on
// the runs it is for the price seldom comes back to the EMA itself. None on the other stages.
function limitLevelOf(s: TvSetupInfo): number | null {
  const level = s.stage === 'pull' ? s.ema : s.stage === 't2h' ? s.half_px : null;
  return typeof level === 'number' && Number.isFinite(level) && level > 0 ? level : null;
}

// "+1.2% vs sVWAP" — where price sat against the setup's own line at the signal.
function lineDistance(s: TvSetupInfo): string {
  const first = lineTokens(s.stage, s.line)[0] ?? 'session';
  return lineDistanceText(s, first) ?? '';
}

// A pullback to a line that already held today, or its 3rd+ touch (a 3rd
// touch only comes after one held: the cap counts failures). First live
// grading, 2026-10-18: these held 33–36% vs 24% for the rest. Announced
// pullbacks only — the quiet ones past the cap held 6%.
function provenLine(c: TickerCard, e: SetupEvent): string | null {
  if (e.setup.stage !== 'pullback' || !e.notified) return null;
  const lines = lineTokens('pullback', e.setup.line);
  const heldBefore = c.events.some((x) => x.setup.stage === 'held' && x.at < e.at
    && lineTokens('held', x.setup.line).some((t) => lines.includes(t)));
  if (heldBefore) return '↺ held before';
  return (e.setup.touch ?? 0) >= 3 ? '↺ touch 3+' : null;
}

// TWS bridge: a setup that is over gets no Buy button — a card whose row is a BROKEN or a HELD
// event, or a PULLBACK already marked "✗ broke" (its BROKEN is usually switched off, so the row
// stays the PULLBACK). A PULLBACK marked "✓ held" keeps it, and so does a POP: the operator acts
// on POPs.
function setupOver(c: TickerCard): boolean {
  const st = c.current.setup.stage;
  return st === 'broken' || st === 'held' || c.outcome?.stage === 'broken';
}

// The moment of a click on Buy, on both clocks: the page's own (what the Buy button's hold is
// measured on) and the wall clock (the alert's age). Read in the click's handler, never while
// rendering.
function clickTime(): { sinceLoad: number; at: number } {
  return { sinceLoad: performance.now(), at: Date.now() };
}

function age(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}

// "30S" < "1" < "2": seconds before minutes, then by length.
function tfSeconds(tf: string): number {
  return /^\d+S$/i.test(tf) ? Number.parseInt(tf, 10) : /^\d+$/.test(tf) ? Number(tf) * 60 : Number.MAX_SAFE_INTEGER;
}
function byTf(a: string, b: string): number {
  return tfSeconds(a) - tfSeconds(b);
}

function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { timeZone: LOCAL_TZ, hour: '2-digit', minute: '2-digit', hour12: false });
}

const HOW_TO = (
  <div style={{ fontSize: 13, lineHeight: 1.6 }}>
    <div><b>1.</b> <b>Copy Pine script</b> → TradingView Pine Editor → paste → Add to chart. Its yellow line is the month VWAP, the purple one the session VWAP. With “VWAP lines from: chart bars” they sit exactly on TradingView's own “VWAP Month” and “VWAP Session”; with the default, 30s bars, they can differ a little on a 5m chart (see <b>VWAP lines</b> below). Its blue line is this year's VWAP built from hourly bars (v14). On liquid names it can differ from TradingView's own “VWAP Year” on an intraday chart, which only reaches back as far as the chart has loaded. Trust the blue one.</div>
    <div><b>2.</b> <b>Download .txt</b> → watchlist menu → Import list (or paste <b>Copy list</b>). Refresh it each morning. During the day the banner on top of the Momentum table flags new names missing from it — <b>Copy</b> and add them to the watchlist (the alerts pick up added symbols by themselves).</div>
    <div><b>3.</b> Create <b>two</b> alerts → Symbols: that watchlist → Condition: <i>mVWAP-BB</i> → “Any alert() function call” · session Extended · once per bar close — one on <b>1 minute</b>, one on <b>30 seconds</b>.</div>
    <div><b>↻</b> After a script update: paste the new version, Save, then delete and recreate both alerts. For <b>v28</b>: after pasting it, open the indicator's Settings → Defaults → <b>Reset settings</b> once more. The defaults are your settings (gainer filter 10%, VB candle 5m, band 45s, tolerance 0), and the reset also restores the chart markers (BROKEN / HELD hidden, RETEST shown). Then recreate both alerts, and tick <b>RETEST</b> in ⚙ → 📐 Stages that alert if it isn't. For <b>v35</b> nothing shifts (the “EMA cross over VWAP” settings come last): paste, Save, recreate both alerts, and tick <b>EMA</b> in ⚙ → 📐 Stages that alert. For <b>v36</b> nothing shifts (the four “EMA filter” settings come last): paste, Save, recreate both alerts. For <b>v37</b> the same (the five “EMA bounce” settings come last); BOUNCE alerts follow the <b>EMA + BOUNCE</b> switch in ⚙. For <b>v39</b> a reset is needed: the VB lanes were removed with their settings, so the saved ones moved. After pasting, open Settings → Defaults → <b>Reset settings</b>, then check your own values. Recreate both alerts. For <b>v40</b> nothing shifts (its one setting, “EMA cross: the line that crosses the VWAP”, comes last and starts on <b>Both</b>): paste, Save, recreate both alerts. For <b>v41</b> the same (one setting, last: the band cross's middle-line test, on). For <b>v44</b> a reset is needed again: the RSI cross (with its DIP and MACD) and the BASIS cross were removed with their settings, so the saved ones moved. After pasting, open Settings → Defaults → <b>Reset settings</b>, check your own values, then recreate both alerts. The defaults are now what your alerts were running: VB candle 2m, band 30s, EMA candle 2m, and the BB upper band as the line that crosses. For <b>v45</b> nothing shifts (three settings, last, shown at the end of the Pullback group): paste and Save. It only draws a line, so the alerts can stay as they are. For <b>v46</b> the same (three settings, last, shown at the end of the “EMA cross over VWAP” group). For <b>v47</b> nothing shifts (TURN's thirteen settings come last, in their own group): paste, Save, and recreate both alerts — this one sends alerts. <b>TURN</b> is on in ⚙ unless you untick it. For <b>v48</b> nothing shifts either (the twelve POP and BACK settings come last, in their own group), so no Reset settings: paste, Save, and recreate both alerts — this one sends alerts too. <b>POP</b> and <b>BACK</b> are on in ⚙ unless you untick them. For <b>v49</b> nothing shifts (its two settings, the POP's volume test, come last, at the end of the POP and BACK group), so no Reset settings: paste, Save, and recreate both alerts. From then on a POP is weak when the biggest of its candle and the two candles before it traded under 10 times the average of the 20 candles before them: gray on the chart, stored, and it doesn't ping. For <b>v50</b> nothing shifts (it adds no setting), so no Reset settings: paste, Save, and recreate both alerts. From then on every POP and BACK carries the stock's RVol 1m and 5m (see <b>POP and BACK</b> below).</div>
    <div><b>Pullback basis line</b> (v45): a white line on the chart — the basis (middle line) of a Bollinger Band of its own timeframe, which is the average of that timeframe's last closes (default: the last 20 closes of 15-second bars). It is there to time an entry after a PULLBACK: a close back above it. A line only — no alert and no row here. Its switch, timeframe and length are the last three settings of the Inputs' Pullback group.</div>
    <div><b>Band cross basis line</b> (v46): the same kind of line for the band cross, in teal — the basis of a Bollinger Band of its own timeframe and length (default: the last 20 closes of 15-second bars), drawn while the EMA cross setup is on. It is not the band the cross itself uses (that one is the VWAP + BB cross's band). A line only — no alert and no row here. Its switch, timeframe and length are the last three settings of the Inputs' “EMA cross over VWAP” group. With the same timeframe and length as the Pullback basis line the two sit on top of each other.</div>
    <div><b>On / off</b>: each setup has a switch in the script's Inputs — “Pullback setup on”, “VWAP + BB cross setup on”. Off = no markers and no alerts from it; a VWAP line no setup uses isn't drawn. The alerts copy the switches when you create them.</div>
    <div><b>VWAP lines</b> (v28): the Inputs' “VWAP lines from” picks how the script builds its VWAPs, for the lines it draws and for every setup. <b>30s bars</b> (ours, the default): built from 30-second bars, so the line is the same on your 5m and 30s charts and closer to the true VWAP. <b>Chart bars</b>: TradingView's built-in way, from each chart's own bars, so it differs by timeframe (on your alerts, a 5m chart's line sat a median 0.4% from the 30s chart's, a 10m chart's 1.6%). The alerts copy the choice when you create them. The month line has its own switch (v31), “Month VWAP from”: <b>30s bars</b> (the default) builds it from this month's hourly bars plus today's 30-second bars — the yellow line you see is then the one PULLBACK and the VB use, on every chart (on a name whose one day dwarfs the month, TradingView's own month VWAP can sit several % away: ROMA 10-28, ~6%); <b>chart bars</b> = TradingView's anchored VWAP, as before.</div>
    <div><b>4.</b> Notifications → Webhook URL: <code>https://pnldash.uz/api/tv/webhook?key=…</code> (the key is TV_WEBHOOK_SECRET).</div>
    <div><b>RVol</b> (optional): ⋯ → <b>Copy RVol script</b> → a new Pine Editor tab → Add to chart. It shows the Momentum table's RVol 1m / 5m / Day in its own pane, in the same units; set the pane's scale to Logarithmic. No alert needed.</div>
    <div><b>RVol + delta</b> (optional, 12-09): ⋯ → <b>Copy RVol + delta script</b> → a new Pine Editor tab → Add to chart (a 1-minute chart, or 5 / 10 minutes and up: each reads in its own candles). One pane for how unusual the volume is and which side it is on: a gray column for the candle's whole volume (in % of a normal minute), and on it how much of that was one-sided: <b>green inside the column when more was bought, red hanging under zero when more was sold</b>, its length against the column being the share (a sliver = heavy volume both ways). The line is the same for the last 5 candles. On a 1-minute chart: triangle = a burst (green: buyers ahead, red: sellers), circle = drying up. The columns' scale is compressed: 1 = 1,000%, 2 = 10,000%; the real numbers are in the status line and the table. It shows what the candle did, not where the price goes next: measured on our own data, green is not “safe to buy” and red is not “about to fall”.</div>
    <div><b>TWS bridge</b> (optional, 11-26): a small program on your own computer (<code>tools/tws-bridge</code>) that talks to the TWS you are logged in to. The <b>TWS</b> button in this panel's header switches it on for this browser and holds its settings; until then nothing changes here. With it on, a row whose alert is no older than 10 minutes has <b>Buy</b>, with the shares and the limit price on it: one click places your bracket in TWS (a limit buy with a take-profit and a stop), and the row then reads what was sent, then the fill against the alert's price, with <b>Cancel</b> beside it until the buy fills. A setup that is over has no Buy: a BROKEN or a HELD row, and a PULLBACK already marked “✗ broke”. A POP has one. One alert, one order at a time: after a buy that is working or filled the button is gone; cancel it unfilled and the button returns, with “cancelled” before it (the same when TWS refused the order). <b>Chase</b>, beside Cancel on a buy that has not filled because the price ran: one click moves that buy up to the live ask plus the same offset, and its take-profit and stop with it; never past the cap against the alert's price, and only so many times (3% and 5 moves unless you changed them in the bridge's config). The line then says where the buy is and where it started (“moved 2×, first 0.4302”). <b>Sell</b>, on an order that holds shares: one click sells what it holds just under the live bid (2% under unless you changed it; a limit order, so it should fill at the bid and no lower than that limit). While that sell is working the button reads <b>Sell lower</b>, and a click moves it down to the bid of that moment; when it is done the line reads what was sold against the buy (“sold 929 @ 0.4101 (−4.7% vs the buy)”). On a buy that only part filled, <b>Cancel the rest</b> cancels what has not filled, and <b>Sell 40</b> sells the shares that did (the bridge cancels the rest first). Every price change is a click: nothing on this page and nothing in the bridge re-prices by itself. Sell and Cancel work while the bridge is halted and whatever the alert's age: an order that holds shares keeps its line and its Sell button on the card for as long as it holds them, after a reload and under a newer alert too (as “earlier order”). If an exit order is left working in TWS on a position that is already closed, the bridge cancels it and the card says so in amber; check TWS when you see it. <b>Dollar sizing</b>: with <code>order.amountUsd</code> in the bridge's config (400, say), a buy is as many whole shares as that pays for at its limit, rounded down, and the button reads <b>Buy $400 ≈ 929 @ 0.4302</b>; when the limit comes from the live ask it reads <b>Buy $400 @ ask +1%</b> and the shares are worked out at the click. A chase does not change the shares. Orders go from this computer straight to TWS and never through the pnldash server. The bridge refuses a live account until its own config says otherwise (<code>"paperOnly": false</code>, set by hand in its file; the button then reads <b>Buy LIVE</b>, in red). It also refuses an alert older than 10 minutes and a second order for the same ticker within 10 seconds (a Buy clicked that soon after the order you cancelled is refused with the bridge's “duplicate” text: click again a few seconds later), and it places nothing while TWS has lost IB's servers (the TWS line then reads “offline”). The prices are the bridge's settings, not this page's: the page sends the ticker, the alert's price and the alert's stop, and the shares, the limit, the take-profit and the stop are worked out by the bridge from <code>tools/tws-bridge/config.json</code> (the TWS button's panel shows them).</div>
    <div><b>Buy if ≥</b> (TWS bridge, 11-27), the outlined button beside Buy: one click places the same bracket with a buy that waits above the alert's price (<b>Buy $400 if ≥ 0.3744 (+5%)</b>), so it fills only if the price gets up there, and a pop that goes nowhere buys nothing. While it waits the row reads <b>waiting: buy … if the price reaches …</b> with the time it waits until; IB then cancels it by itself if it has not filled, the row reads <b>expired unfilled at …</b>, and the two buttons come back while the alert is under 10 minutes old. It has <b>Cancel</b> and no Chase, and its numbers (how far above the alert it triggers, its limit above that, how long it waits) are the bridge's settings, shown in the TWS button's panel as <b>Buy if above</b>.</div>
    <div><b>Automation</b> (TWS bridge, 11-28): the TWS button's panel has a switch, <b>Off / Watch only / On</b>. On, the helper buys every yellow POP (one that is not weak) in its hour of the day by itself, with the same waiting buy as <b>Buy if ≥</b>, and sells by itself at its take-profit or stop; <b>Watch only</b> logs what it would do and places nothing. It works from the server's alerts and goes on with this page closed; the panel shows its rule, today's counts and every decision, and <b>Halt orders</b> stops its buying too. Its orders show on their cards like yours, with a small <b>auto</b> tag before the line, Cancel while they wait and Sell while they hold, and the line says when it is getting out at the bid. The <b>Orders</b> tab at the top of this panel (12-06, there while the bridge is on) lists every order that is waiting or holds shares in one place, yours and the automation's, each with the same line and buttons as on its card; its label turns amber while there is one.</div>
    <div><b>Quick order</b> (12-07, while the bridge is on): a box at the top of this panel, under the tabs with a gap over it (12-09; its buttons stand on its second row, so that a click on a tab cannot land on a buy), for the ticker selected on the page (click any ticker anywhere), with the same two buttons as a card, <b>Buy $…</b> (at the ask +1%) and <b>Buy if ≥ ask +5%</b>, and no alert needed. The helper reads TWS's live ask at the click and prices the same bracket from it; with no live ask it sends nothing and says so. While an order of that ticker is waiting or holds shares the strip shows that order with its Cancel, Chase and Sell in place of the buy buttons. A click in the first moment after you select another ticker is held back, so a buy never lands on the wrong name.</div>
    <div style={{ marginTop: 8, color: '#8c8c8c' }}>
      <b>Reading the list.</b> Five setups: <b>PULLBACK</b> (price back near a VWAP line after a run; then BROKEN or HELD), the <b>VWAP + BB cross</b> (CROSS, then RETEST), (v35) the <b>EMA cross</b> over VWAP, with (v37) its <b>BOUNCE</b>, (v47) <b>TURN</b> (a bounce off a basis line that fell and turned up), and (v48) <b>POP and BACK</b> (a run gets 10% above its basis line: POP, a heads-up; then it comes back to the basis and bounces: BACK, the entry; since v49 a POP without a volume surge is weak and stays quiet, and so does its BACK). A CROSS or a RETEST pings only when the name is on Momentum (⭐) or its day high is +30% or more; an EMA cross, a BAND cross, a BOUNCE, a TURN, a POP or a BACK pings only when the name is on Momentum (since 11-15; ⚙ → <b>EMA / BAND / BOUNCE / TURN / POP / BACK: Momentum list only</b> — untick it to let a +30% day high ping off the list too). The rule has one exception since 11-27: <b>a POP or a BACK with volume {POP_FREE_VOL}× and over alerts on any name</b>, on the list or not. Off-list ones show dimmed, except such a POP or BACK that pinged: it is a full row and reads <b>off Momentum</b> where the ⭐ would be. <b>Show only Momentum tickers</b> (the checkbox under the title) hides the rows without a ⭐ and silences their toasts and sounds on this dashboard (Telegram is unchanged), again except a POP or a BACK with volume {POP_FREE_VOL}× and over that pinged: it stays in the list and still rings. The browser remembers the checkbox.
      <span style={{ color: '#95de64' }}> ↺ held before</span> / <span style={{ color: '#95de64' }}>↺ touch 3+</span> on a pullback: that line already held today, or this is its 3rd+ touch. On the first 10 live days (to 10-16) those held 33–36% of the time, against 24% for the rest.
      <div style={{ marginTop: 6 }}>
        <b>CROSS</b> (v21, the 30s alert only): a candle of the timeframe you set (default <b>2m</b>) crosses a VWAP line and the upper BB of the other timeframe you set (default <b>30s</b>): at a 30s close inside it, its open is under both as they stand then (with the tolerance setting above 0, an open up to that % over the lower line also counts; default 0) and the close is above both — the body crosses the lines the chart draws for that candle (v23; the day's first candle counts). The lines (v22): session (<b>S</b>), month (<b>M</b>) and year (<b>Y</b>), each with its own count. It rings while the candle is still open, and on the candle timeframe's chart that candle gets a marker: teal <b>VB</b> (session), yellow <b>VB M</b> (month), blue <b>VB Y</b> (year). The tag shows the line, the timeframes and the day's cross number on that line (#1 = first); after a line's 3rd cross of the day, its crosses stay quiet, and so do crosses on names off our Momentum list unless the day high is +30% or more (a runner the screen hasn't caught yet). ⚙ → 📐 Stages that alert → CROSS turns it on or off.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>RETEST</b> (v28, the 30s alert only): your entry. After the VB candle closes, price comes back to the VWAP line it crossed (within 1% of it, or under it), and (v30) <b>the candle that came back closes above the line</b> — it rings at that candle's close (a candle closing under it gives no RETEST and ends it); the Inputs' “VB retest fires” can switch back to v28's first green 30s close above the line. Its row shows <b>retest · stop $X</b>: the stop under the pullback's low, with its distance from the RETEST price. A newer VB candle starts a new one, and a candle closing back under the line cancels it (on your VB timeframe, so a wick under the line doesn't). Like CROSS it pings only on Momentum names (or a day high of +30% or more), its tag shows the timeframes and the ticker's retest number for the day, and after its 3rd of the day it stays quiet. It waits up to 6 candles after the VB candle closes (an input). Measured on four months: the cheapest entry per trade (−0.9% against −1.3% for buying the break of the VB high and −1.9% for buying the CROSS), with a ~2% stop, but stopped more often — a heads-up, not an edge. ⚙ → RETEST turns it on or off.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>EMA</b> (v35, the 30s alert only): the EMA of a timeframe's closes (default <b>EMA 9</b> of <b>2m</b> candles) crosses above a VWAP line — the <b>session</b> line by default; month and year are switches in the Inputs. Since v44 the script's default line is the band (BAND, below): set “EMA cross: the line that crosses the VWAP” to EMA or Both to run this one. It is judged when each 2m candle closes: the EMA above the line at that close, at or under it at the close before. The day's first candle can't fire (the session line starts over there), and a cross on a day's last candle is not sent the next morning. The script draws the EMA (aqua) and an orange <b>EMA</b> marker on a chart whose bars divide the EMA's timeframe: a 2m, 1m or 30s chart for a 2m EMA. The tag shows the line, the timeframe and length (<b>2m/9</b>) and the day's cross number on that line; after a line's 3rd cross of the day it stays quiet. Gainers only by default, and it pings only on Momentum names (the ⚙ rule “EMA / BAND / BOUNCE / TURN / POP / BACK: Momentum list only”, on by default; off, a day high of +30% or more pings off the list too, like CROSS; the rule's one exception is a POP or a BACK with volume {POP_FREE_VOL}× and over, which alerts on any name). The line is the script's own VWAP (from 30s bars by default), so it can sit a little off TradingView's built-in VWAP on a 2m chart. Not graded. ⚙ → EMA turns it on or off.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>EMA filter</b> (v36): the script calls a cross <b>weak</b> when its candle opened before <b>07:00</b> New York time, when the EMA had been under the line for fewer than <b>5</b> candles before it, or when the EMA and the line crossed more than <b>2</b> times in the 20 candles before (chop). A weak cross gets a small gray <b>ema</b> marker on the chart, is stored and listed in the Setups history with <b>weak</b> beside it, and never pings or takes a row here; it doesn't take a day's cross number either. Measured on three months of our Momentum names (3,768 crosses): the weak ones closed back under the VWAP within 5 candles 57% of the time, the rest 41–44%. The plain cross still loses on average with a stop and a 2R target (about −0.16R after the filter, −0.21R before) — fewer false ones, not an edge. The three numbers and the on/off switch are in the Inputs' “EMA cross over VWAP”, last four; change them, then recreate both alerts. The expanded row shows what the script measured (<b>12 candles under · 1 flip</b>).
      </div>
      <div style={{ marginTop: 6 }}>
        <b>BOUNCE</b> (v37, the 30s alert only): the pullback after an EMA cross. After the cross candle, the script waits up to <b>10</b> of the EMA's candles (20 minutes on 2m) for a candle whose <b>low comes down to the EMA</b> (at or under it) <b>or to the VWAP</b> (within 1% above it), and then for that candle or a later one to <b>close green above the EMA</b> — that close is the BOUNCE. A candle closing under the VWAP first ends the wait, and so does a newer cross (it starts its own). Its row shows <b>bounce · stop $X</b>: a tick under the pullback's lowest low. On the chart it is a lime <b>BNC</b> label; a bounce after a weak cross is a small gray <b>bnc</b>, stored with <b>weak</b> and not announced. Like the EMA cross it pings only on Momentum names (the same ⚙ rule) and stays quiet after its 3rd of the day on a line. Measured on the same three months: about 44% of the crosses give a bounce; those entries closed back under the VWAP within 5 candles 35% of the time (48% for buying the cross) and lost about −0.08R with that stop and a 2R target (−0.21R for the cross) — fewer false ones and under half the loss, still not an edge on its own. The crosses that never gave a bounce were mostly the failures, not runs that got away. The settings (on / off, EMA or VWAP or both, the wait, the two touch distances) are the last five in the Inputs' “EMA cross over VWAP”. It rides the <b>EMA + BOUNCE</b> switch in ⚙.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>BAND</b> (v40, the 30s alert only): the EMA cross's rule with the <b>upper Bollinger Band</b> as the line that crosses the VWAP. “EMA cross: the line that crosses the VWAP” picks <b>EMA</b>, <b>BB upper</b> (the default since v44) or <b>Both</b>; with Both each line runs on its own, with its own alerts and day's cross numbers. The band is the VWAP + BB cross's own: its BB timeframe (default <b>30s</b>), length and StdDev, built from the 30s bars, so every chart and the alert read one line. The rest is the EMA cross's: judged at each close of the EMA's candle timeframe (default 2m) — the band above the VWAP at that close, at or under it at the close before — the same lines, gainer filter, weak-cross filter (counting the band's own candles under the line and its crossings) and the day's cap. There is <b>no BOUNCE</b> after a band cross: the bounce is a pullback to the EMA and follows the EMA's crosses. The band usually sits above price, so it crosses the VWAP before price does: an earlier heads-up, often with price still under the line. The chart draws the band (orange) on a 2m, 1m or 30s chart for a 2m timeframe, whether or not the VWAP + BB cross is on, and marks the cross with a maroon <b>BB</b> label (a small gray <b>bb</b> for a weak one). Here its pill reads <b>BAND</b> (maroon) with the timeframes (<b>2m/30s</b>), and since 11-16 it has its own switch in ⚙ → <b>BAND (BB upper)</b> (it started with the EMA switch's value). The alerts copy the choice when you create them. <b>v41, the middle-line test:</b> a fast drop widens the band, so its upper line can rise over the VWAP while the price falls away from it (CLRO 11-16). A band cross whose candle <b>closed under the band's middle line</b> (the average the band is built around) is that kind: the script draws it as a small gray <b>bb</b>, sends it with “weak”, and it never pings or takes a row here; the expanded row and the history show how far under the middle the price was. The last input switches the test off. Measured on three months of our Momentum names (a 1m band, 5,563 crosses): a quarter of the band's crosses are of this kind, and they were followed by a bounce more often than the rest (about +0.2% to +0.8% five candles later against −0.5% to −0.6%), so it is a different event — a dip, not a push — rather than a worse one; the first push of a move from flat (the RBNE / GP kind) happens before a name reaches our screen and isn't in that data.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>TURN</b> (v47, the 1m alert only): a bounce off a basis line that fell and turned up. The <b>basis</b> is the average of the last <b>15</b> closes of <b>1-minute</b> candles. It must have <b>fallen at least 10%</b> before its low, and that low must be recent (within the last 15 candles). Then a candle <b>closes above the basis</b>, and within the next <b>10</b> candles a candle's <b>low comes back to the basis</b> (within 1% above it counts) and that candle or a later one <b>closes green above the basis</b>, with the basis rising and the MACD green (above its signal line) — that close is the TURN. A candle closing under the basis first ends the wait. Its row shows <b>turn · stop $X</b>: a tick under the pullback's lowest low. On the chart it is a fuchsia <b>TN</b> label and its basis is the fuchsia line, both on a chart of the basis's timeframe (1m). Here its pill reads <b>TURN</b> (fuchsia) with the timeframe and the length (<b>1m·15</b>) and the ticker's TURN number for the day. Like the EMA cross it pings only on Momentum names (the same ⚙ rule) and stays quiet after its 3rd of the day on a ticker. Measured on 71 days before it was built: after a 10% fall about one in five went +5% and one in eleven +10% before closing back under the basis — about break-even with that stop and a 2R target. An experiment, not an edge. Its settings are the Inputs' group “TURN: the bounce off a basis that turned up” (the last one before v48's). ⚙ → TURN turns it on or off.
      </div>
      <div style={{ marginTop: 6 }}>
        <b>POP and BACK</b> (v48, the 1m alert only): one setup in two steps, on a basis line of its own — the average of the last <b>15</b> closes of <b>1-minute</b> candles. A <b>run</b> starts when a candle closes above the basis and ends when one closes under it. <b>POP</b> is a heads-up, not an entry: the first candle of a run by which a high has reached <b>10%</b> above the basis, one per run. Open the chart and be ready. <b>BACK</b> is the entry: after the POP candle a candle's <b>low comes back to the basis</b> (within 1% above it counts), then that candle or a later one <b>closes green above the basis</b>, with the basis rising and the MACD green (12 26 9, above its signal line), within <b>20</b> candles of the POP candle — that close is the BACK. A candle closing under the basis first ends the wait, and a POP has one BACK at most. A BACK's row shows <b>back · stop $X</b>: a tick under the pullback's lowest low. A POP's row shows <b>pop · ran +X% · RVol N% · vol N×</b> (how far a high of the run got above the basis, since v49 its volume reading, explained under the volume test below, and since v50 the stock's RVol 1m, explained at the end) and has no stop. On the chart POP is a yellow <b>POP</b> label above its candle and BACK an aqua <b>BK</b> label under its candle, both on a chart of the basis's timeframe (1m); the basis line (“POP basis (v48)”) is hidden until you switch it on in the indicator's Style tab, and with the default settings it is the same line as TURN's. Here the pills read <b>POP</b> (gold) and <b>BACK</b> (purple) with the timeframe and the length (<b>1m·15</b>) and the ticker's POP or BACK number for the day. A BACK takes its POP's place as the ticker's row, and the POP stays in the day trail (click the row). A BACK can also come with no POP before it, and a POP's BACK can go unsent: the gainer filter is read at each alert's own candle. A BACK and a TURN can ring on the same candle: they are separate setups and both are sent. Since 11-27 a POP or a BACK that is not weak and whose volume reading is <b>{POP_FREE_VOL}× or more</b> pings on <b>any name</b>, on the Momentum list or not, whatever the ⚙ rule says. The reason: a stock with no volume that suddenly pops is not on the Momentum screen yet. On the first live morning (11-27) there were 12 strong POPs and only 2 pinged, because the other 10 were on names not on the list at that moment. Off the list such a row reads <b>off Momentum</b> where the ⭐ would be and isn't dimmed, and <b>Show only Momentum tickers</b> no longer hides it or silences its toast and sound. A POP or a BACK with a lower reading, or with no reading, still pings only on Momentum names, like TURN (the same ⚙ rule). The {POP_FREE_VOL}× is the server's own number: it doesn't move with the script's minimum. Each still answers to its own ⚙ switch and stays quiet after its 3rd of the day on a ticker. Measured on 71 days of our own 1m bars before it was built: about 35 POPs a day on Momentum names (28 after the 3-a-day cap); a BACK followed 28% of the POPs, a median 7 candles later and 1–2% under the POP candle's close — about 10 BACKs a day. Of the BACKs, 29–35% went +5% and 16–20% went +10% before a close back under the basis; with that stop and a 2R target they came to −0.05R to −0.08R, about break-even. Buying the POP candle itself was measured first and loses (a third of the pops were back under the basis within 5 candles), which is why POP is only a heads-up. With 5% in place of 10% there were 110–130 POPs a day and the BACKs did worse (−0.22R). An experiment, not an edge. Its twelve settings are in the script's last group, the Inputs' “POP and BACK: a pop off the basis and its first pullback (v48)” (v49's two come after them). ⚙ → POP and ⚙ → BACK turn each on or off. <b>v49, the volume test:</b> the script takes <b>the biggest volume among the POP candle and the two candles before it</b> and reads it <b>against the average volume of the 20 candles before those three</b>. Three candles, because a pop often takes two or three candles to reach the 10% mark, and against the 20 candles before the POP candle alone its own first candles would water the average down. A POP whose reading is under <b>10×</b> is <b>weak</b>: the script draws it as a small gray <b>pop</b> label and sends it with “weak”; it is stored and listed in the Setups history with <b>weak</b> beside it, and it never pings or takes a row here. It doesn't take a day's POP number either. The <b>BACK after a weak POP is weak</b> the same way (a small gray <b>bk</b> label, stored, no ping, no row, no BACK number). Every POP and BACK row shows the reading: a POP's row here reads <b>vol 212×</b> after <b>ran</b>, the expanded row spells it out (<b>volume 212.4× the 20 candles before the pop</b>; on a BACK it is its POP's, <b>the pop's volume 212.4× the 20 candles before it</b>), and the Setups history has it in the <b>POP vol</b> column, the weak ones included. Two cases have no reading: those 20 candles had no volume at all (a POP with volume now then counts as a surge), or the chart has fewer than 23 candles (that POP is weak). Rows from before v49 have none either. The reason is your observation: the POPs worth taking come out of a stock with almost no volume before (RAYA 11-25: the pop off a flat base was the kind you want; the later one, at the end of a slow climb on steady volume, was not, and reads 6.2×). Measured on our own 71 days of 1m bars before it was built: among names already on the Momentum screen the reading did not sort the POPs (a high +10% above the POP's close followed about as many whatever the reading). That data has no pops from stocks that were not yet on the screen, which is the case you mean, so the stored readings will show whether it holds. The two settings are the script's last, at the end of the POP and BACK group: the switch (“POP: only a pop with a volume surge is announced (v49)”) and the minimum, 10 (“POP: …the biggest of the POP candle and the two candles before it traded at least this many times the average of the 20 candles before them”). With the switch off every POP is announced as before, and the reading is still sent. Change them, then recreate both alerts. <b>v50, the stock's RVol:</b> since v50 every POP and BACK comes with the script's own <b>RVol 1m</b> (TradingView), the last minute's volume against the stock's average day in percent, and <b>RVol 5m</b>, the same for the last 5 minutes (a BACK carries its POP's); it is not the Momentum table's RVol, which only names on the Momentum screen have. Measured on 76 days of our own data, with a buy that waits 5% above the alert, a take-profit at +20% and a stop at −10%, the take-profit came first for about 20% of the POPs on the lowest RVol and 32–34% on the highest, and POPs on a stock at about 12,000% RVol 1m or more were the one group positive in both halves (37% and 45% take-profits first, on 67 and 42 trades). The groups are small, so it is a lead to confirm, not a rule: nothing is hidden, dimmed or sorted by it, and it shows as <b>RVol 48K%</b> on a POP's row, in full in the expanded row (<b>RVol 1m 48,210% · 5m 11,975%</b>) and in the Setups history's <b>RVol 1m</b> column.
      </div>
    </div>
  </div>
);

// 📐 setups in the left rail (operator, 2026-10-05: "organize this list … move
// it to the sidebar"). One row per ticker with its CURRENT state — the stage,
// its line (S session / M month / Y year), touch #, age and the distance to
// the line — live setups first, the rest under "Earlier today", each section
// newest first (operator: order by alert time; ⭐ still marks Momentum names).
// The 1m and 2m alerts' copies merge into one event. A click selects the
// ticker and opens its day trail.
export function TvSetupsSidebar({ payload }: { payload: CyclePayload | null }) {
  const { message } = App.useApp();
  const { selected, setSelected } = useSelection();
  const { alerts } = useAlertLog(payload);
  const { settings: stageSettings } = useTvAlertStages();
  // A ticker hidden from Momentum (today, this user) is hidden here too (2026-10-07).
  const { hidden } = useHiddenTickers();
  const hiddenKey = [...hidden].sort().join(',');
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showEarlier, setShowEarlier] = useState(() => {
    try { return localStorage.getItem('tvSidebar.earlier') !== '0'; } catch { return true; }
  });
  // 11-03 (operator): "Show only momentum tickers" — only the ⭐ rows; their
  // toasts and sounds follow it (useTvMomoOnly). 11-27: a POP or a BACK that
  // pinged on any name stays, off the list too (momoOnlyCards).
  const momoOnly = useTvMomoOnly();
  const [quickFilters] = useMomentumQuickFilters();
  const isWarned = useIsWarned();
  const [howTo, setHowTo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [emaDraft, setEmaDraft] = useState<EmaDraft>(() => toEmaDraft(loadEmaParams()));
  const [customPrice, setCustomPrice] = useState('');
  const [lastQuickMode, setLastQuickMode] = useState<'buy' | 'ema'>('buy');
  // Safety: always clear the custom @ $ price whenever the selected ticker changes so an old
  // ticker's price can never be sent on a new ticker.
  useEffect(() => { setCustomPrice(''); }, [selected]);
  const emaParams = useMemo(() => parseEmaDraft(emaDraft), [emaDraft]);
  const quickBuyParams = useMemo(() => parseQuickBuyDraft(emaDraft, customPrice), [emaDraft, customPrice]);
  const updateEmaDraft = (patch: Partial<EmaDraft>) => setEmaDraft((prev) => {
    const next = { ...prev, ...patch };
    saveEmaParams(mergeStoredFromDraft(next));
    return next;
  });
  const [emaPreview, setEmaPreview] = useState<{
    key: string;
    loading: boolean;
    at: number;
    data: BridgePreview | null;
    error: string | null;
  } | null>(null);
  const emaPreviewReqRef = useRef(0);
  const [slEmaDraft, setSlEmaDraft] = useState<SlEmaDraft>(() => {
    const p = loadSlEmaParams();
    return { emaLen: String(p.emaLen), emaTf: p.emaTf, offsetPct: String(p.offsetPct) };
  });
  const slEmaParams = useMemo(() => parseSlEmaDraft(slEmaDraft), [slEmaDraft]);
  const updateSlEmaDraft = (patch: Partial<SlEmaDraft>) => setSlEmaDraft((prev) => {
    const next = { ...prev, ...patch };
    const valid = parseSlEmaDraft(next);
    if (valid) saveSlEmaParams(valid);
    return next;
  });
  // Per-order inline drafts for partial sell %, optional manual sell limit $, custom SL, and custom TP.
  const [orderDrafts, setOrderDrafts] = useState<Record<number, { pct: string; sl: string; tp: string; sellPx: string }>>({});
  const getOrderDraft = (orderId: number) => orderDrafts[orderId] ?? { pct: '33', sl: '', tp: '', sellPx: '' };
  const patchOrderDraft = (orderId: number, patch: Partial<{ pct: string; sl: string; tp: string; sellPx: string }>) =>
    setOrderDrafts((prev) => ({ ...prev, [orderId]: { ...(prev[orderId] ?? { pct: '33', sl: '', tp: '', sellPx: '' }), ...patch } }));
  // TWS bridge (2026-11-26): off unless switched on in this browser. Then a fresh alert's row
  // has a Buy button that places the operator's bracket order — through a program on this
  // computer, never through our API — and the row shows that order with what can be asked of it:
  // Cancel, Chase (move a buy that has not filled up to the ask) and Sell (get out of what it
  // holds), since 2026-11-27. Every one is a click; nothing re-prices by itself. (The first
  // version also had a per-row "TWS" button and a row click that moved TWS's windows to the
  // ticker; removed 2026-11-27 at the operator's request.)
  const tws = useTwsBridge();
  const twsOn = tws.settings.enabled;
  // The Orders tab (12-06): with the bridge on, a second list beside the setups, of every order
  // that is waiting or holds shares. A browser without the bridge sees no tabs at all.
  const [tab, setTab] = useState<'setups' | 'orders'>('setups');
  const view = twsOn ? tab : 'setups';
  const activeOrders = twsOn ? bridgeActiveOrders(tws) : [];
  const listRef = useRef<HTMLDivElement | null>(null);
  // The Buy, stop-entry, Chase and Sell buttons on screen, by what they are for ("buy:<alert id>",
  // "stop:<alert id>", "chase:<order id>", "sell:<order id>:first" / ":lower").
  const buyEls = useRef(new Map<string, HTMLElement>());
  const buyTops = useRef(new Map<string, { top: number; left: number }>());   // where each sat after the last render
  const buyHold = useRef(new Map<string, number>());          // …and until when it takes no click
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // Where a button sits on screen, with the list's own scrolling taken out: scrolling the list
    // is the operator's doing, anything else that moves a button is not.
    const scrolled = list.scrollTop;
    const t = performance.now();
    const tops = new Map<string, { top: number; left: number }>();
    const moved: string[] = [];
    for (const [id, el] of buyEls.current) {
      const box = el.getBoundingClientRect();
      const at = { top: Math.round(box.top + scrolled), left: Math.round(box.left) };
      tops.set(id, at);
      const was = buyTops.current.get(id);
      if (was == null || Math.abs(was.top - at.top) > 2 || Math.abs(was.left - at.left) > 2) moved.push(id);
    }
    for (const id of moved) {
      buyHold.current.set(id, t + BUY_HOLD_MS);
      // An alert's two buy buttons are held as one (Buy + Stop, or Limit @ EMA + Buy).
      const pairs = /^buy:/.test(id)
        ? [id.replace(/^buy:/, 'stop:'), id.replace(/^buy:/, 'limit:')]
        : /^stop:/.test(id)
          ? [id.replace(/^stop:/, 'buy:')]
          : /^limit:/.test(id)
            ? [id.replace(/^limit:/, 'buy:')]
            : [];
      for (const pair of pairs) if (tops.has(pair)) buyHold.current.set(pair, t + BUY_HOLD_MS);
    }
    buyTops.current = tops;
    for (const id of [...buyHold.current.keys()]) if (!tops.has(id)) buyHold.current.delete(id);
  });

  useEffect(() => {
    // 5 s (was 30 s): the 20-s "just rang" highlight below has to clear on time.
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  const rowByTicker = useMemo(() => new Map((payload?.rows ?? []).map((r) => [r.ticker, r])), [payload]);
  // Until the switches load, show every stage rather than flash an empty list.
  const allCards = useMemo(() => {
    const on = stageSettings ? new Set(stageSettings.announced) : null;
    return buildCards(alerts, now, (st) => on == null || on.has(stageSwitch(st)));   // a BOUNCE rides the EMA switch
  }, [alerts, now, stageSettings]);
  const cards = useMemo(
    () => allCards.filter((c) => !hidden.has(c.ticker)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hiddenKey stands in for the Set
    [allCards, hiddenKey],
  );
  const hiddenCount = allCards.length - cards.length;
  // On Momentum = on the screen right now (the ⭐). Before the first cycle
  // arrives nothing is, so the filter waits for it. `offMomo` counts the cards
  // the checkbox really hides: a POP or a BACK that pinged on any name is shown.
  const momoFiltered = momoOnly && payload ? momoOnlyCards(cards, (t) => rowByTicker.has(t)) : cards;
  const offMomo = cards.length - momoFiltered.length;
  // Sync with the Momentum toolbar quick filters (≥ $1, > VWAP, ≤ 20M, ≥ $250K, No dumps).
  const activeFilterLabels = activeQuickFilterLabels(quickFilters);
  const shown = activeFilterLabels.length > 0
    ? momoFiltered.filter((c) => {
        const row = rowByTicker.get(c.ticker);
        const alertPx = c.current.price ?? c.current.setup.ema ?? null;
        return passesSetupQuickFilters(row, alertPx, isWarned(c.ticker), quickFilters);
      })
    : momoFiltered;
  const quickFilteredOut = momoFiltered.length - shown.length;
  const live = shown.filter((c) => c.live).sort((x, y) => y.current.at - x.current.at);
  const earlier = shown.filter((c) => !c.live).sort((x, y) => y.current.at - x.current.at);

  const toggleEarlier = () => setShowEarlier((v) => {
    try { localStorage.setItem('tvSidebar.earlier', v ? '0' : '1'); } catch { /* private mode */ }
    return !v;
  });
  const toggleOpen = (t: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(t)) n.delete(t); else n.add(t);
    return n;
  });

  // A place for a button that moves money: where it sits is remembered (the layout effect above),
  // so a click on it right after it appeared or moved can be held back.
  const holdRef = (key: string) => (el: HTMLElement | null) => {
    if (el) buyEls.current.set(key, el); else buyEls.current.delete(key);
  };
  // True, with a line on the card saying so, when the button under the click only just got there.
  const heldBack = (key: string, ticker: string, what: string): boolean => {
    if (clickTime().sinceLoad >= (buyHold.current.get(key) ?? 0)) return false;
    tws.note(ticker, `The list just moved under the button: nothing was sent. Click ${what} again.`);
    return true;
  };
  // One click on Buy = one /order call for that alert (the bridge controller's lock sees to it).
  // The page sends the ticker, the alert's price, its stop when it has one, and what the alert was.
  // The second button (11-27) is the same call with `entry: "stop"`: the buy waits above the
  // alert's price. The two share the alert's one lock, so a click on both sends one order.
  const buyRow = (c: TickerCard, entry: BridgeEntry) => {
    const e = c.current;
    if (setupOver(c)) return;   // no button there; a second look costs nothing
    const holdKey = entry === 'stop' ? `stop:${e.id}` : entry === 'limit' ? `limit:${e.id}` : `buy:${e.id}`;
    const what = entry === 'stop' ? '“Buy if ≥”' : entry === 'limit' ? (e.setup.stage === 't2h' ? 'The halfway limit' : 'Limit @ EMA') : 'Buy';
    if (heldBack(holdKey, c.ticker, what)) return;
    const click = clickTime();
    if (click.at - e.at > BRIDGE_ALERT_MAX_AGE_MS) {
      tws.note(c.ticker, 'This alert is older than 10 minutes: nothing was sent.');
      return;
    }
    const req = bridgeOrderRequest({ ticker: c.ticker, price: e.price, stop: e.setup.stop, stage: e.setup.stage, at: e.at, id: e.id });
    if (!req) return;
    if (entry === 'limit') {
      const level = limitLevelOf(e.setup);
      if (level == null) return;
      if (e.setup.stage === 't2h' && emaDraft.confirmBounce && tws.status?.bounce_entry === true) {
        const bp = emaParams?.bouncePct ?? 2;
        const ap = emaParams?.maxDipPct ?? 5;
        const mp = emaParams?.maxPullbackPct ?? 20;
        const cs = emaParams?.confirmSec ?? 15;
        const recl = emaParams?.reclaimTarget !== false;
        tws.arm(e.id, { ...req, entry: 'limit', limit_price: level, bounce_pct: bp, max_dip_pct: ap, max_pullback_pct: mp, confirm_sec: cs, reclaim_target: recl });
        return;
      }
      tws.buy(e.id, { ...req, entry: 'limit', limit_price: level });
      return;
    }
    tws.buy(e.id, req);
  };

  const withList = async (use: (list: TvWatchlist) => Promise<void> | void) => {
    setBusy(true);
    try {
      await use(await tvApi.watchlist());
    } catch (err) {
      message.error(`Could not build the list: ${err instanceof Error ? err.message : 'error'}`);
    } finally {
      setBusy(false);
    }
  };
  const menu = {
    items: [
      { key: 'copy', label: 'Copy list' },
      { key: 'download', label: 'Download .txt' },
      { key: 'script', label: 'Copy Pine script' },
      { key: 'rvol', label: 'Copy RVol script' },
      { key: 'rvd', label: 'Copy RVol + delta script' },
      { key: 'projema', label: 'Copy Projected EMA script' },
      { key: 'bbemadist', label: 'Copy BB-EMA Distance script' },
      { key: 'howto', label: 'How to set up the alerts' },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'copy') {
        void withList(async (list) => {
          await navigator.clipboard.writeText(list.symbols.join(','));
          saveCopiedTvList(list.symbols, null);
          message.success(`Copied ${list.symbols.length} symbols — ${list.today} on today's screen + ${list.runners} runners (≥+${list.min_chg}% in ${list.days}d, ≥+${list.recent_min_chg}% in the last 3 sessions)`);
        });
      } else if (key === 'download') {
        void withList((list) => {
          const url = URL.createObjectURL(new Blob([list.symbols.join(',')], { type: 'text/plain;charset=utf-8' }));
          const a = document.createElement('a');
          a.href = url;
          const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
          a.download = `pnldash-runners-${etDay}.txt`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          saveCopiedTvList(list.symbols, null);
          message.success(`Downloaded ${list.symbols.length} symbols (${list.today} today + ${list.runners} runners) — import it from the TradingView watchlist menu`);
        });
      } else if (key === 'script') {
        navigator.clipboard.writeText(pineScript)
          .then(() => message.success('Pine script copied — paste it into the TradingView Pine Editor'))
          .catch(() => message.error('Clipboard blocked by the browser'));
      } else if (key === 'rvol') {
        navigator.clipboard.writeText(rvolScript)
          .then(() => message.success('RVol script copied — paste it into a new Pine Editor tab and Add to chart (no alert needed)'))
          .catch(() => message.error('Clipboard blocked by the browser'));
      } else if (key === 'rvd') {
        navigator.clipboard.writeText(rvdScript)
          .then(() => message.success('RVol + delta script copied — paste it into a new Pine Editor tab and Add to chart (no alert needed)'))
          .catch(() => message.error('Clipboard blocked by the browser'));
      } else if (key === 'projema') {
        navigator.clipboard.writeText(projEmaScript)
          .then(() => message.success('Projected EMA script copied — paste it into a new Pine Editor tab and Add to chart (no alert needed)'))
          .catch(() => message.error('Clipboard blocked by the browser'));
      } else if (key === 'bbemadist') {
        navigator.clipboard.writeText(bbEmaDistScript)
          .then(() => message.success('BB-EMA Distance MACD script copied — paste it into a new Pine Editor tab and Add to chart'))
          .catch(() => message.error('Clipboard blocked by the browser'));
      } else {
        setHowTo(true);
      }
    },
  };

  // One click on Chase = one /chase call: the bridge moves that buy up to the live ask + offset,
  // once. One click on Sell = one /sell call: it sells what the order holds just under the live
  // bid, or moves a sell that is already working lower. The page sends the order's id, no price.
  // `scope`: where the button stands ('' = a card or the Orders tab, 'q:' = the quick-order strip),
  // so that the same order's button in two places is held back by its own place's moves.
  const chaseOrder = (b: BridgeOrderBlock, ticker: string, scope: string) => {
    if (heldBack(`${scope}chase:${b.order_id}`, ticker, 'Chase')) return;
    tws.chase(b.order_id, ticker);
  };
  const sellOrder = (b: BridgeOrderBlock, ticker: string, scope: string, pct?: number, holdTag?: string, limitPrice?: number) => {
    const key = pct != null && pct < 100
      ? `${scope}sell:${b.order_id}:${holdTag ?? `p${pct}`}`
      : `${scope}sell:${b.order_id}:${b.sell?.lower ? 'lower' : 'first'}`;
    const label = pct != null && pct < 100 ? `Sell ${pct}%` : (b.sell?.label ?? 'Sell');
    if (b.sell == null || heldBack(key, ticker, label)) return;
    if (limitPrice != null) patchOrderDraft(b.order_id, { sellPx: '' });
    tws.sell(b.order_id, ticker, pct, limitPrice);
  };
  const stopOrderClick = (b: BridgeOrderBlock, ticker: string, params: BridgeStopParams) => {
    tws.moveStop(b.order_id, ticker, params);
  };
  const targetOrderClick = (b: BridgeOrderBlock, ticker: string, params: BridgeTargetParams) => {
    tws.moveTarget(b.order_id, ticker, params);
  };
  const positionManage = tws.status?.position_manage === true;
  // An order's buttons in the Orders tab and Quick Order strip. For a held position (when no sell
  // is currently working), includes 1-click partial sells (50%, 25%, custom N%), SL moves (BE,
  // live EMA, custom price/%), and TP moves / Remove TP alongside the full red Sell button.
  const orderButtons = (b: BridgeOrderBlock, ticker: string, scope = '') => {
    if (b.sell == null && !b.chase && b.cancel == null) return null;
    const m = b.manage;
    const showManage = b.sell != null && !b.sell.lower && m != null;
    const draft = b.sell != null ? getOrderDraft(b.order_id) : null;
    const sellPxTrim = draft?.sellPx.trim().replace(/^\$/, '') ?? '';
    const usingSellPx = sellPxTrim !== '';
    const parsedSellPxRaw = usingSellPx ? Number(sellPxTrim) : Number.NaN;
    const manualSellPx = usingSellPx && Number.isFinite(parsedSellPxRaw) && parsedSellPxRaw > 0 && parsedSellPxRaw < 100_000 ? parsedSellPxRaw : undefined;
    const sellPxInvalid = usingSellPx && manualSellPx == null;
    const supportsSellPx = tws.status?.sell_limit_price === true;
    const dataDown = Boolean(tws.status?.tws.connected && tws.status?.tws.market_data_error);
    const parsedPct = draft != null && draft.pct.trim() !== '' ? Number(draft.pct) : Number.NaN;
    const validPct = Number.isFinite(parsedPct) && parsedPct >= 1 && parsedPct < 100 ? parsedPct : null;
    const parsedSl = draft != null ? parseLevelInput(draft.sl, 'sl') : null;
    const parsedTp = draft != null ? parseLevelInput(draft.tp, 'tp') : null;
    const canPartial = m != null && m.heldQty >= 2;
    const canMoveSl = m != null && (m.hasStop || !m.hasTp);
    const canMoveTp = m != null && (m.hasTp || !m.hasStop);
    const submitCustomPct = () => {
      if (validPct == null || !canPartial || b.busy != null || sellPxInvalid) return;
      sellOrder(b, ticker, scope, validPct, 'pcustom', manualSellPx);
    };
    const submitSl = () => {
      if (parsedSl == null || !canMoveSl || b.busy != null) return;
      stopOrderClick(b, ticker, parsedSl.kind === 'price' ? { price: parsedSl.price } : { pct: parsedSl.pct });
      patchOrderDraft(b.order_id, { sl: '' });
    };
    const submitTp = () => {
      if (parsedTp == null || !canMoveTp || b.busy != null) return;
      targetOrderClick(b, ticker, parsedTp.kind === 'price' ? { price: parsedTp.price } : { pct: parsedTp.pct });
      patchOrderDraft(b.order_id, { tp: '' });
    };
    return (
      <div style={{ width: '100%' }}>
        {showManage && positionManage ? (
          <>
            <div style={{ ...MANAGE_ROW, marginTop: 4 }}>
              <span ref={holdRef(`${scope}sell:${b.order_id}:first`)} style={{ flex: 1.4, minWidth: 0, display: 'flex' }}>
                <Button
                  type="primary"
                  danger
                  disabled={b.busy != null || sellPxInvalid}
                  onClick={() => sellOrder(b, ticker, scope, undefined, undefined, manualSellPx)}
                  style={SELL_BTN}
                >
                  {b.busy === 'sell' ? 'selling…' : `${b.sell!.label}${manualSellPx != null ? ` @ ${bridgePx(manualSellPx)}` : ''}`}
                </Button>
              </span>
              <span ref={holdRef(`${scope}sell:${b.order_id}:p50`)} style={{ display: 'inline-flex' }}>
                <Button
                  danger
                  disabled={b.busy != null || !canPartial || sellPxInvalid}
                  title={canPartial ? `Sell 50% (${Math.floor(m.heldQty * 0.5)} sh)${manualSellPx != null ? ` @ ${bridgePx(manualSellPx)}` : ' at bid'}` : 'Only 1 share held — use Sell'}
                  onClick={() => sellOrder(b, ticker, scope, 50, undefined, manualSellPx)}
                  style={MINI_SELL_BTN}
                >
                  50%
                </Button>
              </span>
              <span ref={holdRef(`${scope}sell:${b.order_id}:p25`)} style={{ display: 'inline-flex' }}>
                <Button
                  danger
                  disabled={b.busy != null || !canPartial || sellPxInvalid}
                  title={canPartial ? `Sell 25% (${Math.floor(m.heldQty * 0.25)} sh)${manualSellPx != null ? ` @ ${bridgePx(manualSellPx)}` : ' at bid'}` : 'Only 1 share held — use Sell'}
                  onClick={() => sellOrder(b, ticker, scope, 25, undefined, manualSellPx)}
                  style={MINI_SELL_BTN}
                >
                  25%
                </Button>
              </span>
              <input
                type="number"
                min={1}
                max={99}
                step={5}
                value={draft!.pct}
                onChange={(e) => patchOrderDraft(b.order_id, { pct: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitCustomPct(); } }}
                aria-label="Partial sell percent"
                title="Custom partial sell % (1–99)"
                style={{ ...MINI_INPUT, height: 28, width: 38, textAlign: 'center', flexShrink: 0 }}
              />
              <span ref={holdRef(`${scope}sell:${b.order_id}:pcustom`)} style={{ display: 'inline-flex' }}>
                <Button
                  danger
                  disabled={b.busy != null || !canPartial || validPct == null || sellPxInvalid}
                  title={validPct != null ? `Sell ${validPct}% (${Math.floor(m.heldQty * validPct / 100)} sh)${manualSellPx != null ? ` @ ${bridgePx(manualSellPx)}` : ' at bid'}` : 'Enter 1–99%'}
                  onClick={submitCustomPct}
                  style={{ ...MINI_SELL_BTN, padding: '0 6px' }}
                >
                  %
                </Button>
              </span>
            </div>
            {supportsSellPx && (dataDown || usingSellPx) && (
              <div style={{ ...MANAGE_ROW, marginTop: 4 }}>
                <span style={{ ...MANAGE_TAG, color: dataDown ? '#faad14' : '#5cdbd3' }}>@ $</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={dataDown ? 'TWS data down — enter TV price to sell' : 'manual sell limit $ (blank = bid)'}
                  value={draft!.sellPx}
                  onChange={(e) => patchOrderDraft(b.order_id, { sellPx: e.target.value })}
                  style={{ ...MINI_INPUT, flex: 1, borderColor: sellPxInvalid ? '#ff4d4f' : dataDown ? '#faad14' : '#13c2c2' }}
                />
              </div>
            )}
            {(b.chase || b.cancel != null) && (
              <div style={BTN_ROW}>
                {b.chase && (
                  <span ref={holdRef(`${scope}chase:${b.order_id}`)} style={BTN_CELL}>
                    <Button disabled={b.busy != null} onClick={() => chaseOrder(b, ticker, scope)} style={ORDER_BTN}>
                      {b.busy === 'chase' ? 'moving…' : 'Chase'}
                    </Button>
                    <span style={BTN_NOTE}>up to the ask</span>
                  </span>
                )}
                {b.cancel != null && (
                  <span style={BTN_CELL}>
                    <Button disabled={b.busy != null} onClick={() => tws.cancel(b.order_id, ticker)} style={ORDER_BTN}>
                      {b.busy === 'cancel' ? 'cancelling…' : b.cancel}
                    </Button>
                  </span>
                )}
              </div>
            )}
            <div style={MANAGE_BOX}>
              <div style={MANAGE_ROW}>
                <Button
                  size="small"
                  disabled={b.busy != null || !canMoveSl}
                  title={canMoveSl ? `Move stop to breakeven (${bridgePx(m.entryPrice)})` : 'Remove TP first to place a new stop'}
                  onClick={() => stopOrderClick(b, ticker, { breakeven: true })}
                  style={{ ...MINI_BTN, borderColor: '#52c41a', color: '#95de64' }}
                >
                  {b.busy === 'stop' ? '…' : 'SL→BE'}
                </Button>
                <Button
                  size="small"
                  disabled={b.busy != null || !canMoveSl || slEmaParams == null}
                  title={
                    !canMoveSl
                      ? 'Remove TP first to place a new stop'
                      : slEmaParams != null
                        ? `Move stop to live ${bridgeTfLabel(slEmaParams.emaTf)} EMA${slEmaParams.emaLen} − ${slEmaParams.offsetPct}%`
                        : 'Enter valid EMA length / offset'
                  }
                  onClick={() => {
                    if (slEmaParams == null) return;
                    stopOrderClick(b, ticker, { ema_len: slEmaParams.emaLen, ema_tf: slEmaParams.emaTf, ema_offset_pct: slEmaParams.offsetPct });
                  }}
                  style={{ ...MINI_BTN, borderColor: '#13c2c2', color: '#5cdbd3' }}
                >
                  {b.busy === 'stop' ? '…' : 'SL→EMA'}
                </Button>
                <input
                  type="number"
                  min={2}
                  max={200}
                  step={1}
                  value={slEmaDraft.emaLen}
                  onChange={(e) => updateSlEmaDraft({ emaLen: e.target.value })}
                  title="EMA length (e.g. 7 or 20)"
                  style={{ ...MINI_INPUT, width: 34, textAlign: 'center', flexShrink: 0 }}
                />
                <select
                  value={slEmaDraft.emaTf}
                  onChange={(e) => updateSlEmaDraft({ emaTf: e.target.value as BridgeEmaTimeframe })}
                  title="EMA timeframe"
                  style={{ ...MINI_INPUT, width: 46, padding: '0 2px', flexShrink: 0 }}
                >
                  {BRIDGE_EMA_TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{bridgeTfLabel(tf)}</option>)}
                </select>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={slEmaDraft.offsetPct}
                  onChange={(e) => updateSlEmaDraft({ offsetPct: e.target.value })}
                  title="% buffer below live EMA"
                  style={{ ...MINI_INPUT, width: 38, textAlign: 'center', flexShrink: 0 }}
                />
                <span style={{ fontSize: 10, color: '#8c8c8c', flexShrink: 0 }}>-%</span>
              </div>
              <div style={MANAGE_ROW}>
                <span style={MANAGE_TAG}>SL</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={m.stopPrice != null ? `${bridgePx(m.stopPrice)} · $ or ±%` : '$ or ±% (e.g. 0.95 / +10%)'}
                  value={draft!.sl}
                  onChange={(e) => patchOrderDraft(b.order_id, { sl: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitSl(); } }}
                  style={{ ...MINI_INPUT, flex: 1 }}
                />
                <Button
                  size="small"
                  disabled={b.busy != null || !canMoveSl || parsedSl == null}
                  title={canMoveSl ? 'Move stop to price (e.g. 0.95) or % vs entry (e.g. +10%, -5%)' : 'Remove TP first to place a new stop'}
                  onClick={submitSl}
                  style={{ ...MINI_BTN, minWidth: 68 }}
                >
                  {b.busy === 'stop' ? '…' : parsedSl != null ? `SL ${parsedSl.label}` : 'Set SL'}
                </Button>
              </div>
              <div style={MANAGE_ROW}>
                <span style={MANAGE_TAG}>TP</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={m.tpPrice != null ? `${bridgePx(m.tpPrice)} · $ or +%` : '$ or +% (e.g. 1.40 / +30%)'}
                  value={draft!.tp}
                  onChange={(e) => patchOrderDraft(b.order_id, { tp: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitTp(); } }}
                  style={{ ...MINI_INPUT, flex: 1 }}
                />
                <Button
                  size="small"
                  disabled={b.busy != null || !canMoveTp || parsedTp == null}
                  title={canMoveTp ? 'Move take-profit to price (e.g. 1.40) or % vs entry (e.g. +30%)' : 'No working TP while stop is open'}
                  onClick={submitTp}
                  style={{ ...MINI_BTN, minWidth: 68 }}
                >
                  {b.busy === 'target' ? '…' : parsedTp != null ? `TP ${parsedTp.label}` : 'Set TP'}
                </Button>
                <Button
                  size="small"
                  danger
                  disabled={b.busy != null || !m.hasTp}
                  title={m.hasTp ? 'Remove take-profit leg only (keeps stop alive for a runner)' : 'No working take-profit'}
                  onClick={() => targetOrderClick(b, ticker, { cancel: true })}
                  style={{ ...MINI_BTN, padding: '0 6px' }}
                >
                  {b.busy === 'target' ? '…' : '× TP'}
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div style={BTN_ROW}>
              {b.sell != null && (
                <span ref={holdRef(`${scope}sell:${b.order_id}:${b.sell.lower ? 'lower' : 'first'}`)} style={BTN_CELL}>
                  <div style={{ display: 'flex', gap: 4, width: '100%' }}>
                    {supportsSellPx && (dataDown || usingSellPx) && (
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="@ $"
                        value={draft!.sellPx}
                        onChange={(e) => patchOrderDraft(b.order_id, { sellPx: e.target.value })}
                        style={{ ...MINI_INPUT, width: 62, height: 28, borderColor: sellPxInvalid ? '#ff4d4f' : '#faad14' }}
                      />
                    )}
                    <Button
                      type="primary"
                      danger
                      disabled={b.busy != null || sellPxInvalid}
                      onClick={() => sellOrder(b, ticker, scope, undefined, undefined, manualSellPx)}
                      style={SELL_BTN}
                    >
                      {b.busy === 'sell' ? 'selling…' : `${b.sell.label}${manualSellPx != null ? ` @ ${bridgePx(manualSellPx)}` : ''}`}
                    </Button>
                  </div>
                  <span style={BTN_NOTE}>{manualSellPx != null ? 'manual limit' : 'at the bid'}</span>
                </span>
              )}
              {b.chase && (
                <span ref={holdRef(`${scope}chase:${b.order_id}`)} style={BTN_CELL}>
                  <Button disabled={b.busy != null} onClick={() => chaseOrder(b, ticker, scope)} style={ORDER_BTN}>
                    {b.busy === 'chase' ? 'moving…' : 'Chase'}
                  </Button>
                  <span style={BTN_NOTE}>up to the ask</span>
                </span>
              )}
              {b.cancel != null && (
                <span style={BTN_CELL}>
                  <Button disabled={b.busy != null} onClick={() => tws.cancel(b.order_id, ticker)} style={ORDER_BTN}>
                    {b.busy === 'cancel' ? 'cancelling…' : b.cancel}
                  </Button>
                </span>
              )}
            </div>
            {showManage && !positionManage && (
              <div style={{ fontSize: 10, color: '#8c8c8c', marginTop: 3 }}>
                restart local tws-bridge for partial sell / SL / TP controls
              </div>
            )}
          </>
        )}
      </div>
    );
  };
  // A card's buttons for one order, small and with nothing under them: in the card's head row for the alert's own
  // order (Sell where Buy stood), at the end of its line for another order of the ticker. Null when it has none.
  const headOrder = (b: BridgeOrderBlock, ticker: string, scope = '') => {
    if (b.sell == null && !b.chase && b.cancel == null) return null;
    return (
      <>
        {b.sell != null && (
          <span ref={holdRef(`${scope}sell:${b.order_id}:${b.sell.lower ? 'lower' : 'first'}`)} style={{ display: 'inline-flex' }}>
            <Button type="primary" danger disabled={b.busy != null} onClick={() => sellOrder(b, ticker, scope)} style={HEAD_BTN}>
              {b.busy === 'sell' ? 'selling…' : b.sell.label}
            </Button>
          </span>
        )}
        {b.chase && (
          <span ref={holdRef(`${scope}chase:${b.order_id}`)} style={{ display: 'inline-flex' }}>
            <Button disabled={b.busy != null} onClick={() => chaseOrder(b, ticker, scope)} style={HEAD_ORDER_BTN}>
              {b.busy === 'chase' ? 'moving…' : 'Chase'}
            </Button>
          </span>
        )}
        {b.cancel != null && (
          <Button disabled={b.busy != null} onClick={() => tws.cancel(b.order_id, ticker)} style={HEAD_ORDER_BTN}>
            {b.busy === 'cancel' ? 'cancelling…' : b.cancel}
          </Button>
        )}
      </>
    );
  };
  // …and an alert's Buy buttons there: on a PULL card with an EMA level, the primary button is the 1-click
  // resting limit ("@ 4.97", GTD at EMA + 0.5%) with a secondary outlined "Buy" (now) beside it; on every other
  // card, solid "Buy" then outlined stop entry ("≥ 2.22"). While any call is in flight both disable.
  const headBuy = (
    keys: { buy: string; stop: string; limit?: string },
    buy: BridgeButtonText | null,
    limit: BridgeButtonText | null,
    sending: BridgeEntry | null,
    click: (entry: BridgeEntry) => void,
    armStyle = false,
  ) => {
    if (buy == null && limit == null) return null;
    if (limit != null) {
      return (
        <>
          <span ref={holdRef(keys.limit ?? keys.buy)} style={{ display: 'inline-flex' }}>
            <Button
              type="primary"
              danger={tws.view.live}
              disabled={sending != null}
              title={limit.detail}
              onClick={() => click('limit')}
              style={armStyle && !tws.view.live ? { ...HEAD_BTN, background: '#faad14', borderColor: '#faad14', color: '#141414' } : HEAD_BTN}
            >
              {sending === 'limit' ? '…' : limit.short}
            </Button>
          </span>
          {buy != null && (
            <span ref={holdRef(keys.buy)} style={{ display: 'inline-flex' }}>
              <Button type="primary" ghost danger={tws.view.live} disabled={sending != null} title={buy.detail} onClick={() => click('now')} style={HEAD_BTN}>
                {sending === 'now' ? '…' : buy.short}
              </Button>
            </span>
          )}
        </>
      );
    }
    return (
      <>
        {buy != null && (
          <span ref={holdRef(keys.buy)} style={{ display: 'inline-flex' }}>
            <Button type="primary" danger={tws.view.live} disabled={sending != null} onClick={() => click('now')} style={HEAD_BTN}>
              {sending === 'now' ? '…' : buy.short}
            </Button>
          </span>
        )}
      </>
    );
  };
  const armedBlock = (a: BridgeArmedBounce, showDisarmBtn = true) => {
    const active = bridgeArmedActive(a);
    const tone = a.state === 'touched' ? '#5cdbd3'
      : active ? '#faad14'
        : a.state === 'aborted' || a.state === 'failed' ? '#ff7875'
          : '#8c8c8c';
    const busy = tws.armBusy[a.arm_id] === true;
    return (
      <div key={a.arm_id} style={{ color: tone, width: '100%', fontSize: 11 }}>
        <div>{bridgeArmedText(a)}</div>
        {active && a.quote_error && (
          <div style={{ color: '#ff7875', fontSize: 10, marginTop: 2 }}>
            ⚠ no live quotes: {a.quote_error}
          </div>
        )}
        {showDisarmBtn && active && a.state !== 'triggering' && (
          <div style={{ marginTop: 4 }}>
            <Button
              size="small"
              disabled={busy}
              onClick={() => tws.disarm(a.arm_id, a.ticker)}
              style={{ ...ORDER_BTN, height: 24, lineHeight: '22px', fontSize: 11, borderColor: '#faad14', color: '#ffd666' }}
            >
              {busy ? 'disarming…' : 'Disarm'}
            </Button>
          </div>
        )}
      </div>
    );
  };
  // One order on a card: its line, then what the bridge or TWS had to say about it (a notice, a
  // refused change, an exit left working on a closed position), then its buttons. An error on an
  // order that is still working takes no button away. An order the bridge's automation placed
  // (11-28) is the same line with a small "auto" tag before it, and while its exit watch is
  // selling at the bid the line says so.
  // `buttons`: 'row' = the row of two columns with the small text (the quick order, the Orders tab); 'end' = small
  // ones at the end of the block (another order of a card's ticker); 'none' = the card's head row has them.
  const orderBlock = (b: BridgeOrderBlock, ticker: string, lead: string | null, scope = '', buttons: 'row' | 'end' | 'none' = 'row') => {
    const small = buttons === 'end' ? headOrder(b, ticker, scope) : null;
    const showEodSelect = buttons === 'row' && (b.sell != null || b.cancel != null) && !b.sell?.lower;
    return (
      <div key={b.order_id} style={{ color: ORDER_TONE[b.tone], width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {lead}{b.auto && <span style={AUTO_TAG}>auto</span>}{b.text}
            {b.follow && <span style={{ color: '#5cdbd3' }}> · {b.follow}</span>}
            {b.watch && <span style={{ color: WATCH_TONE }}> · {b.watch.text}</span>}
            {b.watch?.error && <span style={{ color: '#ff7875' }}> · {b.watch.error}</span>}
            {b.note && <span style={{ color: '#8c8c8c' }}> · {b.note}</span>}
            {b.error && <span style={{ color: '#ff7875' }}> · {b.error}</span>}
            {b.loose && <span style={{ color: '#faad14' }}> · {LOOSE_EXIT}</span>}
          </div>
          {showEodSelect && (
            <select
              value={b.eodExit ?? ''}
              disabled={b.busy != null}
              title={b.eodExit ? `Auto-flatten 100% at ${b.eodExit} ET — switch to Off to cancel` : 'Optional EOD auto-flatten before close/overnight'}
              onChange={(ev) => {
                const v = ev.target.value;
                tws.setEod(b.order_id, ticker, v === '' ? null : v);
              }}
              style={{
                ...MINI_INPUT,
                height: 20,
                padding: '0 4px',
                fontSize: 10,
                flexShrink: 0,
                color: b.eodExit ? '#ffd666' : '#8c8c8c',
                borderColor: b.eodExit ? '#875c00' : '#303030',
                background: b.eodExit ? '#2b2111' : '#141414',
                fontWeight: b.eodExit ? 600 : 400,
              }}
            >
              <option value="">EOD off</option>
              <option value="15:55">EOD 15:55</option>
              <option value="19:50">EOD 19:50</option>
            </select>
          )}
        </div>
        {buttons === 'row' && orderButtons(b, ticker, scope)}
        {small != null && <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, marginTop: 2 }}>{small}</div>}
      </div>
    );
  };

  // The quick-order strip (12-07): the click's bracket for the ticker selected on the page, priced
  // by the bridge from TWS's live ask (or a custom @ $ resting limit / armed bounce, or live TWS
  // EMA). While an order or armed bounce of the ticker is active, shows that order/arm in place of
  // the buy controls. A click right after the selection changed is held back like any moved button.
  const quick = twsOn && selected ? bridgeQuick(tws, selected, now) : null;
  const quickPrimaryBuy = (ticker: string) => {
    const usingCustom = customPrice.trim() !== '';
    const what = usingCustom
      ? (emaDraft.confirmBounce ? `Arm bounce @ ${customPrice.trim()}` : `Limit @ ${customPrice.trim()}`)
      : 'Buy';
    if (heldBack(`buy:quick:${ticker}`, ticker, what)) return;
    setLastQuickMode('buy');
    if (quick == null || !quick.quickControls) {
      if (usingCustom) return;
      tws.quick(ticker, 'now');
      return;
    }
    if (!quickBuyParams) return;
    if (quickBuyParams.customPrice != null) {
      setCustomPrice('');
      if (quickBuyParams.confirmBounce) {
        tws.quickCustomArm(ticker, quickBuyParams);
      } else {
        tws.quickBuy(ticker, quickBuyParams);
      }
      return;
    }
    tws.quickBuy(ticker, quickBuyParams);
  };
  const emaPreviewKey = selected && emaParams ? makeEmaPreviewKey(selected, emaParams) : '';
  const activeEmaPreview = emaPreview != null && emaPreview.key === emaPreviewKey ? emaPreview : null;
  const runEmaPreview = (ticker: string, params: BridgeEmaParams) => {
    const key = makeEmaPreviewKey(ticker, params);
    const seq = ++emaPreviewReqRef.current;
    setEmaPreview({ key, loading: true, at: Date.now(), data: null, error: null });
    void tws.previewQuickEma(ticker, params).then((res) => {
      if (emaPreviewReqRef.current !== seq) return;
      setEmaPreview({ key, loading: false, at: Date.now(), data: res.preview, error: res.error });
    });
  };
  const previewQuickEma = (ticker: string) => {
    if (!emaParams) return;
    runEmaPreview(ticker, emaParams);
  };
  const applyEmaParams = (params: BridgeEmaParams) => {
    setEmaDraft((prev) => {
      const stored = mergeStoredFromDraft(prev);
      const nextStored: QuickStoredSettings = { ...stored, ...params };
      saveEmaParams(nextStored);
      return toEmaDraft(nextStored);
    });
  };
  const prepT2Card = (c: TickerCard) => {
    const params = t2EmaParams(c.current.setup, emaDraft);
    setSelected(c.ticker);
    applyEmaParams(params);
    const hasLive = tws.orders.some((o) => o.ticker === c.ticker && bridgeOrderLive(o));
    if (!hasLive && tws.status?.ema_limit === true && tws.status?.ema_project === true) {
      runEmaPreview(c.ticker, params);
    }
  };
  const buyT2Card = (c: TickerCard) => {
    const e = c.current;
    if (setupOver(c)) return;
    const params = t2EmaParams(e.setup, emaDraft);
    if (heldBack(`limit:${e.id}`, c.ticker, `@ ${params.emaTf}`)) return;
    setSelected(c.ticker);
    applyEmaParams(params);
    setEmaPreview(null);
    tws.quickEma(c.ticker, params);
  };
  const quickEmaBuy = (ticker: string) => {
    if (!emaParams) return;
    if (heldBack(`limit:quick:${ticker}`, ticker, emaParams.confirmBounce ? `Arm bounce @ EMA${emaParams.emaLen}` : `Limit @ EMA${emaParams.emaLen}`)) return;
    setLastQuickMode('ema');
    setEmaPreview(null);
    if (emaParams.confirmBounce) {
      tws.quickArm(ticker, emaParams);
    } else {
      tws.quickEma(ticker, emaParams);
    }
  };
  const allArmedToday = tws.status?.armed ?? [];
  const activeArmed = allArmedToday.filter(bridgeArmedActive);
  const recentEndedArmed = allArmedToday.filter((a) =>
    !bridgeArmedActive(a) && a.state !== 'triggered'
    && a.ended_at != null && now - Date.parse(a.ended_at) < 30 * 60_000);
  const quickStrip = () => {
    if (quick == null || selected == null || !quick.any) return null;
    // On the Orders tab, skip duplicating the selected ticker's active order/armed block when it is already listed right below.
    if (view === 'orders' && (activeOrders.some((o) => o.ticker === selected) || activeArmed.some((a) => a.ticker === selected))) {
      return null;
    }
    const r = rowByTicker.get(selected);
    const q = r ? null : payload?.tv_quotes?.[selected] ?? null;
    const nowPx = r?.price != null ? Number(r.price) : q?.price ?? null;
    const nowChg = r?.change_pct != null ? Number(r.change_pct) : q?.change_pct ?? null;
    const parsedUsd = parseOptionalUsd(emaDraft.amountUsd);
    const overMaxNotional = parsedUsd.ok && parsedUsd.value != null
      && quick.maxNotionalUsd != null && parsedUsd.value > quick.maxNotionalUsd;
    const usingCustomPrice = customPrice.trim() !== '';
    const parsedCustomPx = parseCustomPrice(customPrice);
    const customPriceValid = parsedCustomPx.ok && parsedCustomPx.value != null;
    const customArmMode = usingCustomPrice && customPriceValid && emaDraft.confirmBounce;
    const defaultUsdPlaceholder = quick.orderSettings?.amountUsd != null && quick.orderSettings.amountUsd > 0
      ? String(quick.orderSettings.amountUsd)
      : 'def';
    const quickBuyText = quick.buyText != null && quick.orderSettings != null && quickBuyParams != null
      ? bridgeQuickBuyText(quick.orderSettings, quickBuyParams)
      : null;
    const emaText = quick.buyText != null && quick.orderSettings != null && emaParams != null
      ? bridgeQuickEmaText(quick.orderSettings, quick.quickControls ? emaParams : { ...emaParams, amountUsd: null }, quick.emaValidSec)
      : null;
    const buyDisabled = quick.sending != null
      || overMaxNotional
      || (usingCustomPrice && (!quick.quickControls || !customPriceValid))
      || (customArmMode && !quick.bounceEntry)
      || (quick.quickControls && quickBuyParams == null);
    const buySending = quick.sending === 'now' || (quick.sending === 'limit' && lastQuickMode === 'buy');
    const emaSending = quick.sending === 'limit' && lastQuickMode === 'ema';
    const buyBtnLabel = buySending
      ? (customArmMode ? 'arming…' : 'sending…')
      : !quick.quickControls && !usingCustomPrice && quick.buyText != null
        ? quick.buyText.main
        : quickBuyText != null
          ? usingCustomPrice
            ? emaDraft.confirmBounce
              ? `${tws.view.live ? 'Arm LIVE' : 'Arm bounce'} ${quickBuyText.main}`
              : `${tws.view.live ? 'Limit LIVE' : 'Limit'} ${quickBuyText.main}`
            : `${tws.view.live ? 'Buy LIVE' : 'Buy'} ${quickBuyText.main}`
          : usingCustomPrice && !customPriceValid
            ? 'Invalid @ price'
            : 'Check Buy inputs';
    const buyBtnStyle = tws.view.live
      ? BUY_BTN
      : customArmMode
        ? ARM_BTN
        : usingCustomPrice && customPriceValid
          ? { ...EMA_BTN, marginTop: 0 }
          : BUY_BTN;
    const buyNoteText = overMaxNotional
      ? `$${parsedUsd.ok ? parsedUsd.value : ''} exceeds bridge max ($${quick.maxNotionalUsd})`
      : usingCustomPrice && !customPriceValid
        ? 'Enter a valid price > 0 (or clear for live ask)'
        : !quick.quickControls
          ? usingCustomPrice
            ? 'restart local tws-bridge to use custom @ $ limit'
            : `${quick.buyText?.detail ?? 'ask'} · restart tws-bridge for custom $/TP/SL/spr`
          : customArmMode && !quick.bounceEntry
            ? 'restart local tws-bridge to enable Confirm bounce'
            : quickBuyText != null
              ? quickBuyText.detail
              : '$ 1–100k · TP 0–100 · SL 0–50 · Ask +0–5 · Spr 0–20';
    // 12-09: a box of its own under the tabs, with a gap over it: its name line first, the buttons lower,
    // so a click aimed at a tab lands on neither.
    return (
      <div style={{ flexShrink: 0, margin: '14px 8px 6px', padding: '6px 8px 7px', border: '1px solid #303030', borderRadius: 6, background: '#141414', fontSize: 11 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
          <span style={{ color: '#8c8c8c' }}>Quick order</span>
          <span style={{ color: '#fff', fontWeight: 600, fontSize: 13 }}>{selected}</span>
          {nowPx != null && (
            <span style={{ color: '#bfbfbf', marginLeft: 'auto', whiteSpace: 'nowrap' }}>
              {fmtPrice(nowPx)}{nowChg != null && <span style={{ color: nowChg >= 0 ? '#95de64' : '#ff7875' }}> {fmtPct(nowChg)}</span>}
            </span>
          )}
        </div>
        {quick.buyText != null && (
          <div>
            {/* Row 1: shared trade settings ($ Size, TP%, SL%) + instant Buy controls (Ask +%, Max Spread %) */}
            <div style={SHARED_GRID}>
              <label
                style={EMA_FIELD}
                title={`Dollar size for both Buy and EMA orders (blank = bridge default $${defaultUsdPlaceholder}${quick.maxNotionalUsd != null ? `, hard cap $${quick.maxNotionalUsd}` : ''})`}
              >
                <span style={EMA_LABEL}>$</span>
                <input
                  type="number"
                  min={1}
                  max={quick.maxNotionalUsd ?? 100_000}
                  step={50}
                  placeholder={defaultUsdPlaceholder}
                  value={emaDraft.amountUsd}
                  onChange={(e) => updateEmaDraft({ amountUsd: e.target.value })}
                  style={{ ...EMA_INPUT, borderColor: overMaxNotional || !parsedUsd.ok ? '#ff4d4f' : '#3a3a3a' }}
                />
              </label>
              <label style={EMA_FIELD} title="Take-profit % above entry for both Buy and EMA orders (0 = no TP / runner)">
                <span style={EMA_LABEL}>TP%</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={emaDraft.takeProfitPct}
                  onChange={(e) => updateEmaDraft({ takeProfitPct: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
              <label style={EMA_FIELD} title="Stop-loss % below entry for both Buy and EMA orders (0 = no SL)">
                <span style={EMA_LABEL}>SL%</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step={1}
                  value={emaDraft.stopPct}
                  onChange={(e) => updateEmaDraft({ stopPct: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
              <label
                style={{ ...EMA_FIELD, opacity: usingCustomPrice ? 0.45 : 1 }}
                title="Instant Buy limit offset % above live ask (0–5%; unused when custom @ $ price is set)"
              >
                <span style={EMA_LABEL}>Ask +%</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  step={0.5}
                  value={emaDraft.askOffsetPct}
                  onChange={(e) => updateEmaDraft({ askOffsetPct: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
              <label
                style={{ ...EMA_FIELD, opacity: usingCustomPrice ? 0.45 : 1 }}
                title="Max live bid-ask spread % allowed for instant Buy (0 = off; e.g. 3 blocks wide pre-market spreads)"
              >
                <span style={EMA_LABEL}>Spr ≤%</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  step={0.5}
                  placeholder="0"
                  value={emaDraft.maxSpreadPct}
                  onChange={(e) => updateEmaDraft({ maxSpreadPct: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
            </div>
            {/* Row 2: optional custom @ $ level + primary Buy button */}
            <div style={BTN_CELL}>
              <div style={{ display: 'flex', alignItems: 'stretch', gap: 4, marginTop: 5 }}>
                <div
                  title="Optional custom limit price ($) — auto-clears when switching ticker. Leave blank to buy immediately at live ask +%."
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    width: 88,
                    height: 28,
                    padding: '0 4px',
                    background: '#1f1f1f',
                    border: `1px solid ${usingCustomPrice ? (!customPriceValid ? '#ff4d4f' : customArmMode ? '#faad14' : '#13c2c2') : '#3a3a3a'}`,
                    borderRadius: 4,
                    boxSizing: 'border-box',
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontSize: 10, color: usingCustomPrice ? (customArmMode ? '#ffd666' : '#5cdbd3') : '#8c8c8c', marginRight: 2, userSelect: 'none' }}>@</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="ask"
                    aria-label="Custom limit price"
                    value={customPrice}
                    onChange={(e) => setCustomPrice(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && usingCustomPrice) {
                        e.preventDefault();
                        setCustomPrice('');
                      }
                    }}
                    style={{
                      width: '100%',
                      minWidth: 0,
                      height: '100%',
                      padding: 0,
                      fontSize: 11,
                      color: '#f0f0f0',
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                    }}
                  />
                  {usingCustomPrice && (
                    <button
                      type="button"
                      onClick={() => setCustomPrice('')}
                      title="Clear custom price (back to live ask)"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#8c8c8c',
                        cursor: 'pointer',
                        padding: '0 2px',
                        fontSize: 12,
                        lineHeight: 1,
                        flexShrink: 0,
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                <span ref={holdRef(`buy:quick:${selected}`)} style={{ flex: 1, minWidth: 0 }}>
                  <Button
                    type="primary"
                    danger={tws.view.live}
                    disabled={buyDisabled}
                    onClick={() => quickPrimaryBuy(selected)}
                    style={buyBtnStyle}
                  >
                    {buyBtnLabel}
                  </Button>
                </span>
              </div>
              <span style={{ ...BTN_NOTE, color: overMaxNotional || (usingCustomPrice && !customPriceValid) ? '#ff7875' : '#8c8c8c' }}>
                {buyNoteText}
              </span>
            </div>
            {/* Row 3: EMA Limit / Arm bounce section (shares $, TP%, SL% from top row) */}
            <div style={EMA_GRID}>
              <label style={EMA_FIELD}>
                <span style={EMA_LABEL}>EMA</span>
                <input
                  type="number"
                  min={2}
                  max={200}
                  step={1}
                  value={emaDraft.emaLen}
                  onChange={(e) => updateEmaDraft({ emaLen: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
              <label style={EMA_FIELD}>
                <span style={EMA_LABEL}>TF</span>
                <select
                  value={emaDraft.emaTf}
                  onChange={(e) => {
                    const tf = e.target.value as BridgeEmaTimeframe;
                    const preset = BRIDGE_TF_BOUNCE_PRESETS[tf];
                    updateEmaDraft({
                      emaTf: tf,
                      bouncePct: String(preset.bouncePct),
                      maxDipPct: String(preset.maxDipPct),
                      maxPullbackPct: String(preset.maxPullbackPct),
                      confirmSec: String(preset.confirmSec),
                      eodExit: preset.eodExit,
                    });
                  }}
                  style={{
                    ...EMA_INPUT,
                    fontWeight: 700,
                    color:
                      emaDraft.emaTf === '30m' || emaDraft.emaTf === '1h' || emaDraft.emaTf === '2h' || emaDraft.emaTf === '4h' || emaDraft.emaTf === '1d'
                        ? '#ffd666'
                        : emaDraft.emaTf === '15m' || emaDraft.emaTf === '10m'
                          ? '#73d13d'
                          : '#5cdbd3',
                  }}
                >
                  {BRIDGE_EMA_TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{bridgeTfLabel(tf)}</option>)}
                </select>
              </label>
              <label style={EMA_FIELD}>
                <span style={EMA_LABEL}>+%</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={emaDraft.offsetPct}
                  onChange={(e) => updateEmaDraft({ offsetPct: e.target.value })}
                  style={EMA_INPUT}
                />
              </label>
              <label
                style={EMA_FIELD}
                title="Order GTD expiry for EMA & custom @ $ orders (Auto: 1m→10m, 2m→15m, 3m→20m, 5m→30m, 10m→45m, 15m→1h, 30m→2h, 1h→4h, 2h→6h, 4h→8h, D→1d; custom @ $ → 10m)"
              >
                <span style={EMA_LABEL}>GTD</span>
                <select
                  value={emaDraft.validMin}
                  onChange={(e) => updateEmaDraft({ validMin: e.target.value })}
                  style={{ ...EMA_INPUT, padding: '0 3px' }}
                >
                  <option value="">Auto</option>
                  {BRIDGE_EMA_GTD_OPTIONS.map((m) => (
                    <option key={m} value={String(m)}>
                      {m >= 1440 && m % 1440 === 0 ? `${m / 1440}d` : m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px' }}>
              <Checkbox
                checked={emaDraft.followEma}
                onChange={(e) => updateEmaDraft({ followEma: e.target.checked })}
              >
                <span
                  style={{ fontSize: 10, color: '#bfbfbf' }}
                  title="Step target upward every 30s as EMA rises (with Confirm bounce, steps upward locally before touch and locks once touched)"
                >
                  Follow ↑
                </span>
              </Checkbox>
              <Checkbox checked={emaDraft.projectEma} onChange={(e) => updateEmaDraft({ projectEma: e.target.checked })}>
                <span
                  style={{ fontSize: 10, color: '#5cdbd3' }}
                  title="Projected EMA: max(EMA at open, EMA[1] + capped upward slope, max 6%) — locked at bar open, matches Proj EMA indicator"
                >
                  Proj +1
                </span>
              </Checkbox>
              <Checkbox
                checked={emaDraft.confirmBounce}
                onChange={(e) => updateEmaDraft({ confirmBounce: e.target.checked })}
              >
                <span
                  style={{ fontSize: 10, color: '#faad14', fontWeight: 600 }}
                  title="Hold order in local tws-bridge (not TWS): wait for touch ≤ level, abort on knife flush, buy only on confirmed bid-lifted bounce. Applies to EMA, custom @ $, and amber 2T ✋ ½ clicks."
                >
                  Confirm bounce
                </span>
              </Checkbox>
              <select
                value={emaDraft.eodExit}
                onChange={(e) => updateEmaDraft({ eodExit: e.target.value as BridgeEodExit })}
                title="Auto-flatten 100% before regular close (15:55 ET) or before overnight (19:50 ET). Auto-sets to 15:55 ET on ≤15m and Off on ≥30m swings; cancellable on any open order."
                style={{
                  ...MINI_INPUT,
                  marginLeft: 'auto',
                  height: 20,
                  padding: '0 4px',
                  fontSize: 10,
                  color: emaDraft.eodExit ? '#ffd666' : '#8c8c8c',
                  borderColor: emaDraft.eodExit ? '#875c00' : '#303030',
                  background: emaDraft.eodExit ? '#2b2111' : '#141414',
                  fontWeight: emaDraft.eodExit ? 600 : 400,
                }}
              >
                <option value="">EOD off</option>
                <option value="15:55">EOD 15:55</option>
                <option value="19:50">EOD 19:50</option>
              </select>
            </div>
            {emaDraft.confirmBounce && (
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', padding: '3px 6px', borderRadius: 4, background: '#1e1910', border: '1px solid #4d3800' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Rebound % above dip low required to confirm bounce (default 2%, range 0.5–10%)">
                  <span style={{ fontSize: 9, color: '#ffd666', textTransform: 'uppercase' }}>Bounce +%</span>
                  <input
                    type="number"
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={emaDraft.bouncePct}
                    onChange={(e) => updateEmaDraft({ bouncePct: e.target.value })}
                    style={{ ...EMA_INPUT, width: 42, height: 20, fontSize: 10, textAlign: 'center' }}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Max % drop below target before aborting as a falling knife (default 5%; try 3% on fast 1m–3m)">
                  <span style={{ fontSize: 9, color: '#ff7875', textTransform: 'uppercase' }}>Abort −%</span>
                  <input
                    type="number"
                    min={1}
                    max={15}
                    step={0.5}
                    value={emaDraft.maxDipPct}
                    onChange={(e) => updateEmaDraft({ maxDipPct: e.target.value })}
                    style={{ ...EMA_INPUT, width: 42, height: 20, fontSize: 10, textAlign: 'center' }}
                  />
                </label>
                <Checkbox
                  checked={emaDraft.reclaimTarget}
                  onChange={(e) => updateEmaDraft({ reclaimTarget: e.target.checked })}
                  style={{ marginLeft: 'auto' }}
                >
                  <span
                    style={{ fontSize: 10, color: '#ffd666' }}
                    title="Require confirmed bounce to reclaim back >= target EMA/level (blocks below-EMA dead-cat bounces)"
                  >
                    Reclaim ≥ lvl
                  </span>
                </Checkbox>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Max % pullback from arm/peak high to target (default 20%, 0 = off; blocks waterfall crashes like AKAN)">
                  <span style={{ fontSize: 9, color: '#ff7875', textTransform: 'uppercase' }}>Max drop %</span>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    step={1}
                    value={emaDraft.maxPullbackPct}
                    onChange={(e) => updateEmaDraft({ maxPullbackPct: e.target.value })}
                    style={{ ...EMA_INPUT, width: 42, height: 20, fontSize: 10, textAlign: 'center' }}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Seconds price must hold >= trigger before buying (default 15s, 0 = instant)">
                  <span style={{ fontSize: 9, color: '#5cdbd3', textTransform: 'uppercase' }}>Hold s</span>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    step={5}
                    value={emaDraft.confirmSec}
                    onChange={(e) => updateEmaDraft({ confirmSec: e.target.value })}
                    style={{ ...EMA_INPUT, width: 42, height: 20, fontSize: 10, textAlign: 'center' }}
                  />
                </label>
              </div>
            )}
            <div style={BTN_CELL}>
              <div style={{ display: 'flex', alignItems: 'stretch', gap: 4, marginTop: 5 }}>
                <span ref={holdRef(`limit:quick:${selected}`)} style={{ flex: 1, minWidth: 0 }}>
                  <Button
                    type="primary"
                    danger={tws.view.live}
                    disabled={
                      quick.sending != null
                      || overMaxNotional
                      || !quick.emaLimit
                      || (emaDraft.projectEma && !quick.emaProject)
                      || (emaDraft.validMin !== '' && !quick.emaValidSec)
                      || (emaDraft.confirmBounce && !quick.bounceEntry)
                      || emaParams == null
                    }
                    onClick={() => quickEmaBuy(selected)}
                    style={tws.view.live ? BUY_BTN : emaDraft.confirmBounce ? ARM_BTN : { ...EMA_BTN, marginTop: 0 }}
                  >
                    {emaSending
                      ? (emaDraft.confirmBounce ? 'arming…' : 'calculating EMA…')
                      : emaText != null
                        ? emaDraft.confirmBounce
                          ? `${tws.view.live ? 'Arm LIVE' : 'Arm bounce'} ${emaText.main}`
                          : `${tws.view.live ? 'Limit LIVE' : 'Limit'} ${emaText.main}`
                        : 'Enter valid EMA / TP / SL'}
                  </Button>
                </span>
                <Button
                  disabled={
                    quick.sending != null
                    || overMaxNotional
                    || !quick.emaLimit
                    || (emaDraft.projectEma && !quick.emaProject)
                    || (emaDraft.validMin !== '' && !quick.emaValidSec)
                    || emaParams == null
                    || activeEmaPreview?.loading === true
                  }
                  title="Check exact TWS EMA, limit price, shares, TP & SL without placing an order"
                  onClick={() => previewQuickEma(selected)}
                  style={{
                    height: 28,
                    padding: '0 8px',
                    fontSize: 11,
                    lineHeight: '26px',
                    borderRadius: 4,
                    flexShrink: 0,
                    borderColor: emaDraft.confirmBounce ? '#faad14' : '#13c2c2',
                    color: emaDraft.confirmBounce ? '#ffd666' : '#5cdbd3',
                    background: '#141414',
                  }}
                >
                  {activeEmaPreview?.loading ? '…' : 'Preview'}
                </Button>
              </div>
              <span style={BTN_NOTE}>
                {!quick.emaLimit
                  ? 'restart local tws-bridge to enable live EMA limit'
                  : emaDraft.projectEma && !quick.emaProject
                    ? 'restart local tws-bridge to enable Project +1 bar'
                    : emaDraft.validMin !== '' && !quick.emaValidSec
                      ? 'restart local tws-bridge to set custom GTD'
                      : emaDraft.confirmBounce && !quick.bounceEntry
                        ? 'restart local tws-bridge to enable Confirm bounce'
                        : emaText != null
                          ? emaText.detail
                          : 'EMA 2–200 · +% 0–10 · TP 0–100 · SL 0–50'}
              </span>
              {activeEmaPreview != null && !activeEmaPreview.loading && activeEmaPreview.error != null && (
                <div style={{ color: '#ff7875', fontSize: 10, marginTop: 3 }}>
                  Preview: {activeEmaPreview.error}
                </div>
              )}
              {activeEmaPreview != null && !activeEmaPreview.loading && activeEmaPreview.data != null && (
                <div
                  style={{
                    marginTop: 4,
                    padding: '4px 6px',
                    borderRadius: 4,
                    background: emaDraft.confirmBounce ? '#2b2111' : '#112123',
                    border: `1px solid ${emaDraft.confirmBounce ? '#614700' : '#134e4e'}`,
                    fontSize: 10,
                    lineHeight: '14px',
                  }}
                >
                  <div style={{ color: emaDraft.confirmBounce ? '#ffd666' : '#5cdbd3', fontWeight: 600 }}>
                    {emaDraft.confirmBounce ? 'Target' : 'Limit'} {bridgePx(activeEmaPreview.data.limit)} ({activeEmaPreview.data.qty} sh · ${activeEmaPreview.data.notional.toFixed(0)})
                    {' · '}TP {activeEmaPreview.data.take_profit != null ? bridgePx(activeEmaPreview.data.take_profit) : 'off'}
                    {' · '}SL {activeEmaPreview.data.stop != null ? bridgePx(activeEmaPreview.data.stop) : 'off'}
                  </div>
                  {emaDraft.confirmBounce && (
                    <div style={{ color: '#faad14' }}>
                      Touch ≤ {bridgePx(activeEmaPreview.data.limit)} → +{emaParams?.bouncePct ?? 2}%{emaParams?.reclaimTarget !== false ? ' & ≥lvl' : ''}{(emaParams?.confirmSec ?? 15) > 0 ? ` (${emaParams?.confirmSec ?? 15}s)` : ''} · abort &lt; {bridgePx(activeEmaPreview.data.limit * (1 - (emaParams?.maxDipPct ?? 5) / 100))}{(emaParams?.maxPullbackPct ?? 20) > 0 ? ` · max −${emaParams?.maxPullbackPct ?? 20}%` : ''} · max {bridgePx(activeEmaPreview.data.limit * (1 + Math.max(6, (emaParams?.bouncePct ?? 2) + 3) / 100))}
                    </div>
                  )}
                  <div style={{ color: '#8c8c8c', display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {activeEmaPreview.data.note ?? ''}
                    </span>
                    <span style={{ flexShrink: 0 }}>
                      {new Date(activeEmaPreview.at).toLocaleTimeString('en-GB', {
                        timeZone: LOCAL_TZ,
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false,
                      })}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        {quick.armed != null && (
          <div style={{ marginTop: 4 }}>
            {armedBlock(quick.armed, true)}
          </div>
        )}
        {quick.orders.length > 0 && (
          <div style={{ marginTop: 3, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {quick.orders.map((b) => orderBlock(b, selected, null, 'q:'))}
          </div>
        )}
        {quick.error && <div style={{ color: '#ff7875', marginTop: 2 }}>{quick.error}</div>}
        {quick.note && <div style={{ color: '#ff7875', marginTop: 2 }}>{quick.note}</div>}
      </div>
    );
  };

  const armedRow = (a: BridgeArmedBounce) => {
    const r = rowByTicker.get(a.ticker);
    const q = r ? null : payload?.tv_quotes?.[a.ticker] ?? null;
    const nowPx = a.last ?? (r?.price != null ? Number(r.price) : q?.price ?? null);
    const nowChg = r?.change_pct != null ? Number(r.change_pct) : q?.change_pct ?? null;
    return (
      <div
        key={a.arm_id}
        onClick={() => setSelected(a.ticker)}
        style={{ padding: '5px 8px', borderBottom: '1px solid #262626', cursor: 'pointer', background: a.ticker === selected ? '#111d2c' : undefined }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <TickerLinks ticker={a.ticker} />
          <TickerLink ticker={a.ticker} onSelect={setSelected} stopPropagation style={{ color: '#fff', fontWeight: 600 }} />
          {r && <span style={{ color: '#fadb14', fontSize: 11 }}>⭐</span>}
          <Text type="secondary" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>armed {hhmm(Date.parse(a.armed_at))}</Text>
          {nowPx != null && (
            <span style={{ marginLeft: 'auto', fontSize: 11, color: '#bfbfbf', whiteSpace: 'nowrap' }}>
              now {fmtPrice(nowPx)}{nowChg != null && <span style={{ color: nowChg >= 0 ? '#95de64' : '#ff7875' }}> {fmtPct(nowChg)}</span>}
            </span>
          )}
        </div>
        <div
          onClick={(ev) => { ev.stopPropagation(); setSelected(a.ticker); }}
          style={{ paddingTop: 3, fontSize: 11, cursor: 'default' }}
        >
          {armedBlock(a, true)}
        </div>
      </div>
    );
  };

  // One order in the Orders tab: the ticker (a click shows its chart), when it was placed, the
  // stock's price now when the page knows it, then the same line and buttons as on its card, and
  // why a click did nothing when one did.
  const orderRow = (b: BridgeActiveOrder) => {
    const r = rowByTicker.get(b.ticker);
    const q = r ? null : payload?.tv_quotes?.[b.ticker] ?? null;
    const nowPx = r?.price != null ? Number(r.price) : q?.price ?? null;
    const nowChg = r?.change_pct != null ? Number(r.change_pct) : q?.change_pct ?? null;
    const note = tws.notes[b.ticker] ?? null;
    return (
      <div
        key={b.order_id}
        onClick={() => setSelected(b.ticker)}
        style={{ padding: '5px 8px', borderBottom: '1px solid #262626', cursor: 'pointer', background: b.ticker === selected ? '#111d2c' : undefined }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <TickerLinks ticker={b.ticker} />
          <TickerLink ticker={b.ticker} onSelect={setSelected} stopPropagation style={{ color: '#fff', fontWeight: 600 }} />
          {r && <span style={{ color: '#fadb14', fontSize: 11 }}>⭐</span>}
          <Text type="secondary" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>placed {hhmm(Date.parse(b.placed_at))}</Text>
          {nowPx != null && (
            <span style={{ marginLeft: 'auto', fontSize: 11, color: '#bfbfbf', whiteSpace: 'nowrap' }}>
              now {fmtPrice(nowPx)}{nowChg != null && <span style={{ color: nowChg >= 0 ? '#95de64' : '#ff7875' }}> {fmtPct(nowChg)}</span>}
            </span>
          )}
        </div>
        <div
          onClick={(ev) => { ev.stopPropagation(); setSelected(b.ticker); }}
          style={{ paddingTop: 3, fontSize: 11, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 6px', cursor: 'default' }}
        >
          {orderBlock(b, b.ticker, null)}
          {note && <span style={{ color: '#ff7875' }}>{note}</span>}
        </div>
      </div>
    );
  };
  const heldOrders = activeOrders.filter((b) => b.held);
  const waitingOrders = activeOrders.filter((b) => !b.held);

  const row = (c: TickerCard, dim: boolean) => {
    const e = c.current;
    const s = e.setup;
    const r = rowByTicker.get(c.ticker);
    // Current price / change: the Momentum row when the name is on our screen,
    // otherwise the server's ~1-min quote for 📐 tickers off it (no grade there).
    const q = r ? null : payload?.tv_quotes?.[c.ticker] ?? null;
    const nowPx = r?.price != null ? Number(r.price) : q?.price ?? null;
    const nowChg = r?.change_pct != null ? Number(r.change_pct) : q?.change_pct ?? null;
    const since = nowPx != null && e.price != null && e.price > 0 ? (nowPx / e.price - 1) * 100 : null;
    const expanded = open.has(e.id);
    const resolved = c.resolved;
    const proven = provenLine(c, e);
    // 10-20: a setup that just rang is lit for 20 s, so the row behind the sound
    // is easy to find.
    const fresh = e.notified && now - e.at < 20_000;
    // 11-27: a POP or a BACK that pinged on any name, on a ticker that is not on the Momentum
    // screen now. It is a full row like a ⭐ one (not dimmed as off-list) and reads "off Momentum"
    // where the ⭐ would be. (Before the first cycle arrives nothing has a ⭐ yet: no label then.)
    const anyName = payload != null && !r && pingedOnAnyName(e);
    const full = r != null || anyName;
    // v28: a RETEST row leads with its stop (under the pullback's low) against the RETEST price;
    // a v37 BOUNCE row, a v47 TURN row and a v48 BACK row with their own. A v48 POP has no stop
    // (it is a heads-up): its row leads with how far the run got above the basis and (v49) its
    // volume reading, the biggest of the POP candle and the two candles before it against the 20
    // candles before those, and (v50) the stock's RVol 1m as the TradingView script computes it
    // ("pop · ran +31.5% · RVol 48K% · vol 212×"). The line ellipsizes what doesn't fit.
    const retestStop = s.stage === 'pop' ? popRanText(s)
      : s.stage === 'tap' ? tapLeadText(s)   // v57: no stop either; the fall and the two strength readings
      : s.stage === 'brk' ? brkLeadText(s)   // v59: the level, the push and the pullback
      : s.stage === 'line' ? brkLineLeadText(s, e.price)   // v60: the level to break and how far away it is
      : s.stage === 'jump' ? jumpLeadText(s, e.price)   // v64: the upper band it aims at and how far away it is, the low, the band's width
      : s.stage === 'pull' ? pullLeadText(s)   // v65: Option A pullback — EMA 20 level, 5m $ vol, slope, day gain
      : s.stage === 't2' ? t2LeadText(s)       // v68: 15m 2-consecutive EMA 7 touch — Proj EMA 7, countdown, 30m $ vol, slope, day gain
      : s.stage === 't2h' ? t2hLeadText(s)     // v72: 2T by hand — the halfway level, why it isn't green, 30m $ vol, day gain
      : s.stage === 'sqz' ? sqzLeadText(s)     // bb-ema-distance v2.3: Fresh Squeeze Expansion — dist > sig, coil low, EMA 20
      : s.stage === 'retest' || s.stage === 'bounce' || s.stage === 'turn' || s.stage === 'back' ? retestStopText(s, e.price) : null;
    // TWS bridge: the Buy button of a fresh alert, the order it made, a refusal's text.
    const t = twsOn ? bridgeCard(tws, { ticker: c.ticker, ids: e.ids, at: e.at, price: e.price, limitPrice: limitLevelOf(s), limitLevel: s.stage === 't2h' ? 'half' : 'ema', over: setupOver(c) }, now) : null;
    // The card's buttons, in its head row before the age: the alert's own order's while it works or holds shares
    // (Sell where Buy stood), else the two Buy buttons of an alert up to 10 minutes old.
    const ownOrder = t != null && t.order != null && !t.orderEnded ? t.order : null;
    // 2T cards (2026-12-21): instead of generic Buy / ≥ stop buttons, offer dedicated 15m buttons so a
    // 2T heads-up never accidentally fires a 1m order: `15m` loads 15m / EMA 7 / Project +1 bar / static
    // limit (Follow off) / Auto GTD into Quick Order + previews exact TWS prices (read-only); `@ 15m`
    // places the live TWS 15m Projected EMA resting limit directly.
    const t2HeadBtns = (() => {
      if (t == null || ownOrder != null || s.stage !== 't2' || !c.live || setupOver(c)) return null;
      if (!tws.settings.buy || tws.status?.ema_limit !== true || tws.status?.ema_project !== true) return null;
      const t2P = t2EmaParams(s, emaDraft);
      const t2Click = tws.clicks[quickKey(c.ticker)] ?? null;
      const t2Sending = t2Click?.phase === 'sending' ? t2Click.entry : null;
      const t2HasOrder = tws.orders.some((o) => o.ticker === c.ticker && bridgeOrderLive(o));
      const t2CanPlace = tws.view.canOrder && (t2Sending != null || (!t2HasOrder && t2Click?.phase !== 'unknown'));
      const t2Detail = tws.status?.order != null ? bridgeQuickEmaText(tws.status.order, t2P, tws.status.ema_valid_sec === true) : null;
      const remNote = s.rem_min != null && s.rem_min > 0 ? ` · candle #2 closes in ~${s.rem_min}m` : '';
      return (
        <>
          <Button
            disabled={t2Sending != null}
            title={`Load ${t2P.emaTf} EMA ${t2P.emaLen} · Project +1 bar · static limit (Follow off) · Auto GTD into Quick Order and preview exact TWS limit (places nothing)`}
            onClick={() => prepT2Card(c)}
            style={{ ...HEAD_ORDER_BTN, borderColor: '#73d13d', color: '#95de64', background: '#141414', fontWeight: 600 }}
          >
            {t2P.emaTf}
          </Button>
          {t2CanPlace && (
            <span ref={holdRef(`limit:${e.id}`)} style={{ display: 'inline-flex' }}>
              <Button
                type="primary"
                danger={tws.view.live}
                disabled={t2Sending != null}
                title={
                  t2Detail != null
                    ? `${tws.view.live ? 'Limit LIVE' : 'Limit'} ${t2Detail.main} (${t2Detail.detail})${remNote}`
                    : `Place resting limit @ live TWS ${t2P.emaTf} Proj EMA ${t2P.emaLen} +${t2P.offsetPct}%${remNote}`
                }
                onClick={() => buyT2Card(c)}
                style={tws.view.live ? HEAD_BTN : { ...HEAD_BTN, background: '#13c2c2', borderColor: '#13c2c2', color: '#141414' }}
              >
                {t2Sending === 'limit' ? '…' : tws.view.live ? `LIVE @ ${t2P.emaTf}` : `@ ${t2P.emaTf}`}
              </Button>
            </span>
          )}
        </>
      );
    })();
    const ownArm = t?.armed != null && bridgeArmedActive(t.armed) ? t.armed : null;
    const t2hArmOn = s.stage === 't2h' && emaDraft.confirmBounce && tws.status?.bounce_entry === true;
    const t2hLimitText = t?.limitText != null && t2hArmOn
      ? {
          ...t.limitText,
          short: t.limitText.short.replace('½ ', '½↗ '),
          detail: `Arm bounce (touch ≤ lvl → +${emaParams?.bouncePct ?? 2}%${emaParams?.reclaimTarget !== false ? ' & ≥lvl' : ''}${(emaParams?.confirmSec ?? 15) > 0 ? ` ${emaParams?.confirmSec ?? 15}s` : ''}, abort −${emaParams?.maxDipPct ?? 5}%${(emaParams?.maxPullbackPct ?? 20) > 0 ? `, max −${emaParams?.maxPullbackPct ?? 20}%` : ''}) · ${t.limitText.detail}`,
        }
      : t?.limitText ?? null;
    const headBtns = t == null ? null
      : ownOrder != null ? headOrder(ownOrder, c.ticker)
      : ownArm != null ? (
          ownArm.state !== 'triggering' ? (
            <Button
              disabled={tws.armBusy[ownArm.arm_id] === true}
              onClick={() => tws.disarm(ownArm.arm_id, c.ticker)}
              style={{ ...HEAD_ORDER_BTN, borderColor: '#faad14', color: '#ffd666' }}
            >
              {tws.armBusy[ownArm.arm_id] ? '…' : 'Disarm'}
            </Button>
          ) : null
        )
      : s.stage === 't2' ? t2HeadBtns
      // v72: a by-hand 2T has the halfway level alone (arms bounce when Confirm bounce is checked, else resting limit).
      : s.stage === 't2h' ? headBuy({ buy: `buy:${e.id}`, stop: `stop:${e.id}`, limit: `limit:${e.id}` }, null, t2hLimitText, t.sending, (entry) => buyRow(c, entry), t2hArmOn)
      : headBuy({ buy: `buy:${e.id}`, stop: `stop:${e.id}`, limit: `limit:${e.id}` }, t.buyText, t.limitText, t.sending, (entry) => buyRow(c, entry));
    // …and under the card's two lines, only what has words: an order's line, an armed bounce, an error, a note.
    const hasLines = t != null && (t.order != null || t.armed != null || t.error != null || t.others.length > 0 || t.note != null);
    return (
      <div
        key={e.id}
        onClick={() => { setSelected(c.ticker); toggleOpen(e.id); }}
        style={{
          padding: '5px 8px', borderBottom: '1px solid #262626', cursor: 'pointer',
          borderLeft: `3px solid ${fresh ? '#faad14' : 'transparent'}`,
          background: fresh ? 'rgba(250, 173, 20, 0.12)' : c.ticker === selected ? '#111d2c' : undefined,
          opacity: dim ? (full ? 0.7 : 0.45) : full ? 1 : 0.7,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, ...(headBtns != null ? { flexWrap: 'wrap', rowGap: 3 } : {}) }}>
          {expanded ? <CaretDownOutlined style={{ fontSize: 9, color: '#8c8c8c' }} /> : <CaretRightOutlined style={{ fontSize: 9, color: '#595959' }} />}
          <TickerLinks ticker={c.ticker} />
          <TickerLink ticker={c.ticker} onSelect={setSelected} stopPropagation style={{ color: '#fff', fontWeight: 600 }} />
          {r && <span style={{ color: '#fadb14', fontSize: 11 }}>⭐</span>}
          {anyName && <span style={{ color: '#bfbfbf', fontSize: 10, whiteSpace: 'nowrap' }}>off Momentum</span>}
          <TvStageTag stage={s.stage} dim={!e.notified} line={s.line} touch={tagNumber(s)} tfs={crossTfText(s)} />
          {/* v16: past the day's cap — pings only for a B+-or-better Momentum name */}
          {s.capped && <Text type="secondary" style={{ fontSize: 10 }}>past cap</Text>}
          {proven && <span style={{ fontSize: 10, color: '#95de64', whiteSpace: 'nowrap' }}>{proven}</span>}
          {c.outcome && (
            <span style={{ fontSize: 10, color: c.outcome.stage === 'held' ? '#52c41a' : '#ff4d4f', whiteSpace: 'nowrap' }}>
              {c.outcome.stage === 'held' ? '✓ held' : '✗ broke'} {hhmm(c.outcome.at)}
            </span>
          )}
          {/* The buttons take the row's free end; where the row is too full for them they wrap under it, still at the right. */}
          {headBtns != null && <span onClick={(ev) => { ev.stopPropagation(); setSelected(c.ticker); }} style={HEAD_BTNS}>{headBtns}</span>}
          <Text type="secondary" style={{ fontSize: 10, marginLeft: headBtns != null ? 0 : 'auto', whiteSpace: 'nowrap' }}>{age(now - e.at)}</Text>
        </div>
        <div style={{ fontSize: 11, color: '#8c8c8c', paddingLeft: 59, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ color: nowChg == null ? '#595959' : nowChg >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 700, fontSize: 12 }}>
            {nowChg == null ? '—' : fmtPct(nowChg)}
          </span>
          <span style={{ transform: 'scale(0.9)', transformOrigin: 'left center' }}>
            <GradeCell grade={r?.grade} faded={r?.grade_faded} offHigh={r?.off_high_pct} />
          </span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {retestStop && <span style={{ color: '#5cdbd3', fontWeight: 600 }}>{retestStop} · </span>}
            {resolved
              ? (since != null
                ? <span style={{ color: since >= 0 ? '#52c41a' : '#ff4d4f' }}>since {since >= 0 ? '+' : ''}{since.toFixed(1)}%</span>
                : 'since —')
              : lineDistance(s)}
            {e.tfs.length > 0 && <> · {[...e.tfs].sort(byTf).map(fmtTf).join('+')}</>}
          </span>
        </div>
        {/* TWS bridge: a third block only when there is something to say in it — the order that came of the
            alert, another order of the ticker, or an error. 12-09: it starts under the card's icons (not
            under its text); the buttons themselves are in the head row since that afternoon. */}
        {t && hasLines && (
          <div
            onClick={(ev) => { ev.stopPropagation(); setSelected(c.ticker); }}
            style={{ paddingLeft: 15, paddingTop: 3, fontSize: 11, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 6px', cursor: 'default' }}
          >
            {/* An order that ended with nothing filled (cancelled, refused, a stop entry that
                expired) freed its alert: its line comes first, then the buttons — "cancelled · Buy
                100 @ 0.4302", "expired unfilled at 15:06:30 · Buy … · Buy if ≥ …". */}
            {t.order != null && t.orderEnded && (
              <span style={{ color: ORDER_TONE[t.order.tone] }}>
                {t.order.auto && <span style={AUTO_TAG}>auto</span>}{t.order.text}
                {t.order.error && <span style={{ color: '#ff7875' }}> · {t.order.error}</span>}
              </span>
            )}
            {/* The alert's order while it works or holds shares: its line (its buttons are in the head row). */}
            {ownOrder != null && orderBlock(ownOrder, c.ticker, null, '', 'none')}
            {t.armed != null && armedBlock(t.armed, false)}
            {t.error && <span style={{ color: '#ff7875' }}>{t.error}</span>}
            {/* Other alerts' orders on this ticker that are working or hold shares (and, beside a
                Buy button, the last one that filled): each keeps its Cancel and its Sell here. */}
            {t.others.map((b) => orderBlock(b, c.ticker, `earlier order ${hhmm(Date.parse(b.placed_at))}: `, `${e.id}:`, 'end'))}
            {t.note && <span style={{ color: '#ff7875' }}>{t.note}</span>}
          </div>
        )}
        {expanded && (
          <div style={{ paddingLeft: 59, paddingTop: 4, fontSize: 11 }} onClick={(ev) => { ev.stopPropagation(); setSelected(c.ticker); }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
              {c.events.map((x) => (
                <span key={x.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <TvStageTag stage={x.setup.stage} dim={!x.notified} line={x.setup.line} touch={tagNumber(x.setup)} />
                  {isWeakSetup(x.setup) && <Text type="secondary" style={{ fontSize: 10 }}>weak</Text>}
                  <Text type="secondary" style={{ fontSize: 10 }}>{hhmm(x.at)}</Text>
                </span>
              ))}
            </div>
            <div style={{ color: '#bfbfbf', marginTop: 3 }}>
              {fmtPrice(e.price)} · {tvLevelsText(s, e.price)}
              {s.day_gain != null && <> · day high {s.day_gain >= 0 ? '+' : '−'}{Math.abs(Math.round(s.day_gain))}%</>}
              {/* v28: which VWAP the script used — our 30s-bar line or TradingView's chart-bar one */}
              {s.vwap_src && <> · VWAP from {s.vwap_src === '30s' ? '30s bars' : 'chart bars'}</>}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ padding: '6px 8px', borderBottom: '1px solid #303030', display: 'flex', alignItems: 'center', gap: 6 }}>
        <Text strong style={{ fontSize: 13 }}>📐 Setups</Text>
        <Text type="secondary" style={{ fontSize: 11, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {live.length} live · {earlier.length} earlier{hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ''}
        </Text>
        {/* The TWS bridge's button: all there is of it until it is switched on in this browser. */}
        <TwsBridgeButton bridge={tws} />
        <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
          <Button size="small" type="text" icon={<EllipsisOutlined />} loading={busy} />
        </Dropdown>
      </div>
      {/* The two lists (12-06), only with the bridge on: the setups, and the orders that are waiting
          or hold shares. The Orders label is lit while there is one. */}
      {twsOn && (
        <div style={{ display: 'flex', borderBottom: '1px solid #262626' }}>
          {(['setups', 'orders'] as const).map((k) => (
            <div
              key={k}
              onClick={() => setTab(k)}
              style={{
                flex: 1, textAlign: 'center', padding: '4px 0', fontSize: 11, cursor: 'pointer',
                fontWeight: view === k ? 600 : 400, borderBottom: `2px solid ${view === k ? '#1668dc' : 'transparent'}`,
                color: view === k ? '#e6e6e6' : k === 'orders' && (activeOrders.length + activeArmed.length) > 0 ? '#faad14' : '#8c8c8c',
              }}
            >
              {k === 'setups' ? `Setups · ${live.length} live` : `Orders · ${activeOrders.length + activeArmed.length}`}
            </div>
          ))}
        </div>
      )}
      {/* The quick order (12-07) stood right under the tabs first, then at the panel's foot (the operator: "a bit
          dangerous to click the Orders tab now"). 12-09 it is back under the tabs at their word ("move Quick Order
          to the top of the sidebar, as before, but add some spaces between sidebar tabs and it"): a gap over its
          box, and its buttons on its second row. */}
      {quickStrip()}
      {view === 'setups' && (
        <div style={{ padding: '2px 8px', borderBottom: '1px solid #262626', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 6px' }}>
          <Checkbox checked={momoOnly} onChange={(e) => setTvMomoOnly(e.target.checked)}>
            <span style={{ fontSize: 11 }}>Show only Momentum tickers ⭐</span>
          </Checkbox>
          {((momoOnly && offMomo > 0) || quickFilteredOut > 0) && (
            <Text type="secondary" style={{ fontSize: 10, marginLeft: 'auto', whiteSpace: 'nowrap' }}>
              {[
                momoOnly && offMomo > 0 ? `${offMomo} off Momentum` : null,
                quickFilteredOut > 0 ? `${quickFilteredOut} by ${activeFilterLabels.join(', ')}` : null,
              ].filter(Boolean).join(' · ')} not shown
            </Text>
          )}
        </div>
      )}
      <TwsBridgeLine bridge={tws} />
      {view === 'orders' && (
        <div ref={listRef} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
          <div style={{ padding: '4px 8px', fontSize: 10, color: '#8c8c8c', letterSpacing: 0.5, background: '#141414', marginTop: 2 }}>
            HOLDING SHARES · {heldOrders.length}
          </div>
          {heldOrders.length === 0 && <div style={{ padding: '8px', fontSize: 11, color: '#595959' }}>No order holds shares right now.</div>}
          {heldOrders.map(orderRow)}
          {(activeArmed.length > 0 || recentEndedArmed.length > 0) && (
            <>
              <div style={{ padding: '4px 8px', fontSize: 10, color: '#faad14', letterSpacing: 0.5, background: '#141414', marginTop: 2 }}>
                ARMED BOUNCE · {activeArmed.length}
              </div>
              {activeArmed.map(armedRow)}
              {recentEndedArmed.map(armedRow)}
            </>
          )}
          <div style={{ padding: '4px 8px', fontSize: 10, color: '#8c8c8c', letterSpacing: 0.5, background: '#141414', marginTop: 2 }}>
            WAITING TO FILL · {waitingOrders.length}
          </div>
          {waitingOrders.length === 0 && <div style={{ padding: '8px', fontSize: 11, color: '#595959' }}>No buy is waiting right now.</div>}
          {waitingOrders.map(orderRow)}
          <div style={{ padding: '8px', fontSize: 10, color: '#595959' }}>
            Today&apos;s orders plus any open positions carried from earlier days (automation tagged auto). Shares sold by hand in TWS are not known here.
          </div>
        </div>
      )}
      {view === 'setups' && <div ref={listRef} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        <div style={{ padding: '4px 8px', fontSize: 10, color: '#8c8c8c', letterSpacing: 0.5, background: '#141414', marginTop: 2 }}>
          LIVE · {live.length}
        </div>
        {live.length === 0 && (
          <div style={{ padding: '8px', fontSize: 11, color: '#595959' }}>Nothing live{momoOnly ? ' on Momentum' : ''} right now.</div>
        )}
        {live.map((c) => row(c, false))}
        <div
          onClick={toggleEarlier}
          style={{ padding: '4px 8px', fontSize: 10, color: '#8c8c8c', letterSpacing: 0.5, background: '#141414', cursor: 'pointer', marginTop: 2 }}
        >
          {showEarlier ? '▾' : '▸'} EARLIER TODAY · {earlier.length}
        </div>
        {showEarlier && earlier.map((c) => row(c, true))}
        {shown.length === 0 && (
          <div style={{ padding: '8px', fontSize: 11, color: '#595959' }}>
            {cards.length > 0
              ? `No setups match the active filters${activeFilterLabels.length > 0 ? ` (${activeFilterLabels.join(', ')})` : ''}${momoOnly ? ' on Momentum' : ''}. Clear filters to see the rest.`
              : 'No setups yet today. Signals appear here when the TradingView alerts fire (⋯ → How to).'}
          </div>
        )}
      </div>}
      <Modal open={howTo} onCancel={() => setHowTo(false)} footer={null} title="Set up the TradingView alerts" width={560}>
        {HOW_TO}
      </Modal>
    </div>
  );
}
