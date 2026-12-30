import { handWhyText, isBandCross, isFreePop, isLineCross, isWeakSetup, lineTokens, popRvolText, popVolText } from '../components/common/TvStageTag';
import { useEffect, useRef } from 'react';
import { useAlertsArmed } from './useAlertsArmed';
import { useHiddenTickers } from './useHiddenTickers';
import { getAlertKinds } from './useAlertKinds';
import { mutedByMomoOnly } from './useTvMomoOnly';
import { mutedByQuickFilters } from './useMomentumQuickFilters';
import type { CyclePayload, OpportunityAlert, TvStage } from '../api/types';

// Browser equivalent of the bash script's audio + voice alerts. Events:
// • Tick WATCH (👀) — soft single ping, price-led early flag from the tick feed
// • Tick CONFIRMED (🛰️) — radar ping, the volume-confirmed tier
// • NEW + catalyst — distinct double-tone (fires even on first poll)
// • FRESH news (Benzinga delta) — single chime (suppressed on first cached payload)
// We dedupe per cycle_id to survive accidental SSE re-deliveries, and track
// already-seen (ticker, tier) pairs so a catch (which persists ~15 min) pings
// once per tier — a real runner gives exactly two pings: flag, then confirm.

// Dashboard alert kill switches — mirrors the server-side ALERTS_DISABLED.
// 2026-07-22: everything muted except EMA-cross confirmations (operator's
// call). 2026-08-21: EMA is parked and the operator asked for alerts when a
// new Live Tick appears — 🛰️ CONFIRMED only (the 👀 watch heads-up was
// switched back off the same morning: too early a tier to act on), plus the
// new ↑ VWAP reclaim list (soft tone on reclaim, bright pair on confirm).
// Disabled, not
// deleted: the seen-set bookkeeping below keeps marking events while muted,
// so flipping a flag back on never back-blasts the day's backlog.
const DASHBOARD_ALERTS: Record<
  'ema_cross_confirm' | 'ema_cross_observe' | 'news_radar' | 'tick_confirmed' | 'tick_watch' | 'accum' | 'new_with_catalyst' | 'fresh_news'
  | 'vwap_reclaimed' | 'vwap_confirmed',
  boolean
> = {
  // 2026-10-06: off with the rest — the dashboard alerts on 📐 setups only
  // (these layers are parked anyway; this keeps them silent if revived).
  ema_cross_confirm: false, // ✅ volume confirmed — bright two-tone + notification
  ema_cross_observe: false, // 📈 new cross appeared — soft single tone
  news_radar: false,
  tick_confirmed: false,    // 🛰️ radar ping + notification (2026-08-21; Live Ticks parked 10-01)
  tick_watch: false,        // 👀 off again (2026-08-21 pm) — confirmed-only, operator's call
  accum: false,
  vwap_reclaimed: false,    // ↑ layer parked 2026-08-22 (COMPONENTS_DISABLED vwap) — graded as noise
  vwap_confirmed: false,
  new_with_catalyst: false,
  fresh_news: false,
};

// Master gate for every sound + notification, mirrored from the Alerts
// ON/OFF button (2026-07-31). Enforced inside beep()/notify() rather than at
// the ~12 call sites: everything audible routes through those two, so a new
// alert type can never accidentally bypass the mute. Starts false so a reload
// before the hook syncs is silent rather than surprising.
let armedGate = false;

let audioCtx: AudioContext | null = null;
function ctx(): AudioContext {
  if (!audioCtx) audioCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  return audioCtx;
}

// Trader-friendly alert tone: sharp attack, ~70% sustain, brief decay.
// Layers a sine + a triangle one octave higher for more presence than a
// pure sine — cuts through background noise without being harsh.
function beep(frequency: number, durationMs: number, when = 0, peak = 0.55) {
  if (!armedGate) return;
  const ac = ctx();
  const t0 = ac.currentTime + when;
  const dur = durationMs / 1000;
  const sustainEnd = t0 + dur * 0.7;
  const end = t0 + dur;

  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.005);
  gain.gain.setValueAtTime(peak, sustainEnd);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  gain.connect(ac.destination);

  const fundamental = ac.createOscillator();
  fundamental.type = 'sine';
  fundamental.frequency.value = frequency;
  fundamental.connect(gain);
  fundamental.start(t0);
  fundamental.stop(end + 0.05);

  // Octave-up harmonic at lower amplitude — gives the tone a brighter,
  // more "alert" character without distorting.
  const harmonic = ac.createOscillator();
  const harmonicGain = ac.createGain();
  harmonic.type = 'triangle';
  harmonic.frequency.value = frequency * 2;
  harmonicGain.gain.value = 0.35;
  harmonic.connect(harmonicGain).connect(gain);
  harmonic.start(t0);
  harmonic.stop(end + 0.05);
}

function dingDing() {
  // 3 ascending tones — major catalyst, deserves a triple ding.
  beep(880, 220);          // A5
  beep(1320, 220, 0.24);   // E6
  beep(1760, 280, 0.48);   // A6
}

function chime() {
  // 2 ascending tones for fresh news.
  beep(660, 220);          // E5
  beep(880, 240, 0.24);    // A5
}

function radarPing() {
  // Distinctive 2-tone "satellite" ping for a CONFIRMED tick catch (🛰️) — sits
  // above the catalyst/news tones so it's recognisable as the early signal.
  beep(1245, 150, 0, 0.5);     // D#6
  beep(1660, 200, 0.15, 0.5);  // G#6
}

function watchPing() {
  // Single soft tone for a tick WATCH (👀) — the price-led early flag. Quieter
  // and lower than the confirm radar ping: a heads-up, not a conviction call.
  beep(990, 180, 0, 0.35);     // B5
}

function newsRadarPing() {
  // Two soft low tones for a NEWS RADAR hit (📰) — a fresh catalyst on a known
  // runner that isn't moving yet. Lower than everything else: informational,
  // "glance when you can", not "look NOW".
  beep(587, 160, 0, 0.32);     // D5
  beep(740, 200, 0.18, 0.32);  // F#5
}

function accumPing() {
  // Single hushed tone for quiet accumulation (🤫) — volume arriving while
  // price is still flat. The quietest ping in the set, by design.
  beep(523, 200, 0, 0.28);     // C5
}

function crossObservePing() {
  // 📈 a new EMA cross appeared (observing) — single soft mid tone. A
  // heads-up to glance at the chart; deliberately quieter than the confirm.
  beep(659, 220, 0, 0.34);     // E5
}

function crossConfirmPing() {
  // 📈✅ volume confirmed the cross — bright ascending pair, THE alert sound
  // of the dashboard now that everything else is muted (2026-07-22).
  beep(988, 170, 0, 0.5);      // B5
  beep(1480, 240, 0.18, 0.5);  // F#6
}

function setupReadyPing() {
  // 📐 PULLBACK — back near VWAP, be ready: three quick rising tones, between the
  // soft off-list heads-up (watchPing) and the bright CROSS / RETEST pair.
  beep(784, 130, 0, 0.45);     // G5
  beep(988, 130, 0.14, 0.45);  // B5
  beep(1175, 190, 0.28, 0.45); // D6
}

export function edgeAlertPing(kind: 'armed' | 'entry' | 'bailout') {
  if (kind === 'armed') {
    // Soft preparation cue: the chart has reached a decision zone.
    beep(740, 170, 0, 0.32);
    return;
  }
  if (kind === 'entry') {
    // Bright ascending confirmation — completed 1m candle + MACD turn.
    beep(988, 160, 0, 0.52);
    beep(1568, 240, 0.17, 0.52);
    return;
  }
  // Descending loss-of-level cue. It must be unmistakable but brief.
  beep(784, 170, 0, 0.5);
  beep(392, 280, 0.16, 0.55);
}

export function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    void Notification.requestPermission();
  }
}

function notify(title: string, body: string) {
  if (!armedGate) return;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, icon: '/vite.svg', tag: title });
    } catch {
      // some browsers throw if called outside a user gesture; ignore
    }
  }
}

export function notifyEdge(title: string, body: string) {
  notify(title, body);
}

function fmtAlertPrice(p: number | null): string {
  return p == null ? '' : `$${p < 1 ? p.toFixed(4) : p.toFixed(2)}`;
}

const TV_STAGE_TITLE: Record<TvStage, string> = {
  pullback: 'PULLBACK', broken: 'BROKEN', held: 'HELD', cross: 'CROSS', retest: 'RETEST', ema: 'EMA',
  bounce: 'BOUNCE', band: 'BAND', turn: 'TURN', pop: 'POP', back: 'BACK', tap: 'TAP', brk: 'BREAKOUT', line: 'LINE', jump: 'JUMP', pull: 'PULL', t2: '2T', t2h: '2T BY HAND', sqz: 'SQZ',
};
// "5" → "5m", "60" → "1h", "30S" → "30s"
function shortTf(tf: string | null | undefined): string {
  if (!tf) return '?';
  if (/^\d+$/.test(tf)) return Number(tf) >= 60 && Number(tf) % 60 === 0 ? `${Number(tf) / 60}h` : `${tf}m`;
  return tf.toLowerCase();
}
const SHORT_LINE = { session: 'sVWAP', month: 'mVWAP', year: 'yVWAP' } as const;
function fmtSignedPct(p: number | null): string {
  return p == null ? '?' : `${p > 0 ? '+' : ''}${p.toFixed(1)}%`;
}

export function opportunityTitle(a: OpportunityAlert): string {
  if (a.kinds.includes('tv_setup') && a.setup) {
    const s = a.setup;
    // v21: "📐 CROSS AIXI — 5m candle over sVWAP + 2m BB · #1" (v22: mVWAP / yVWAP too)
    if (s.stage === 'cross') {
      const ln = lineTokens(s.stage, s.line).map((t) => SHORT_LINE[t]).join(' + ');
      return `${s.on_screen ? '⭐ ' : ''}📐 CROSS ${a.ticker} — ${shortTf(s.candle_tf)} candle over ${ln} + ${shortTf(s.bb_tf)} BB${s.cross_n != null ? ` · #${s.cross_n}` : ''}`;
    }
    // v28: "📐 RETEST AIOK — back at the session VWAP after the 5m VB · stop $17.09"
    if (s.stage === 'retest') {
      const tokens = lineTokens(s.stage, s.line);
      return `${s.on_screen ? '⭐ ' : ''}📐 RETEST ${a.ticker} — back at the ${tokens.join(' + ')} VWAP after the ${shortTf(s.candle_tf)} VB`
        + `${s.stop != null ? ` · stop ${fmtAlertPrice(s.stop)}` : ''}${s.retest_n != null ? ` · #${s.retest_n}` : ''}`;
    }
    // v35: "📐 EMA OMH — 3m EMA 9 over sVWAP · #1"
    if (isLineCross(s.stage)) {   // the EMA's cross and the band's (v40)
      const ln = lineTokens(s.stage, s.line).map((t) => SHORT_LINE[t]).join(' + ') || 'VWAP';
      // v40, the band as the line: "📐 BAND OMH — 45s BB upper over sVWAP at the 3m close · #1"
      if (isBandCross(s)) {
        return `${s.on_screen ? '⭐ ' : ''}📐 BAND ${a.ticker} — ${shortTf(s.bb_tf)} BB upper over ${ln} at the ${shortTf(s.candle_tf)} close${s.cross_n != null ? ` · #${s.cross_n}` : ''}`;
      }
      return `${s.on_screen ? '⭐ ' : ''}📐 EMA ${a.ticker} — ${shortTf(s.candle_tf)} EMA ${s.ema_len ?? '?'} over ${ln}${s.cross_n != null ? ` · #${s.cross_n}` : ''}`;
    }
    // v37: "📐 BOUNCE PARA — bounced off the EMA after the 3m EMA 9 cross · stop $0.0985 · #1"
    if (s.stage === 'bounce') {
      const off = s.bounce_from === 'ema+vwap' ? 'the EMA and the VWAP' : s.bounce_from === 'vwap' ? 'the VWAP' : 'the EMA';
      return `${s.on_screen ? '⭐ ' : ''}📐 BOUNCE ${a.ticker} — bounced off ${off} after the ${shortTf(s.candle_tf)} EMA ${s.ema_len ?? '?'} cross`
        + `${s.stop != null ? ` · stop ${fmtAlertPrice(s.stop)}` : ''}${s.bounce_n != null ? ` · #${s.bounce_n}` : ''}`;
    }
    // v47: "📐 TURN NIVF — bounced off the 1m basis 15 after it turned up · stop $0.0206 · #1"
    if (s.stage === 'turn') {
      return `${s.on_screen ? '⭐ ' : ''}📐 TURN ${a.ticker} — bounced off the ${shortTf(s.candle_tf)} basis ${s.sma_len ?? '?'} after it turned up`
        + `${s.stop != null ? ` · stop ${fmtAlertPrice(s.stop)}` : ''}${s.turn_n != null ? ` · #${s.turn_n}` : ''}`;
    }
    // v48: "📐 POP SVRE — ran +12.6% above the 1m basis 15 · a heads-up, no entry yet · #1"
    if (s.stage === 'pop') {
      return `${s.on_screen ? '⭐ ' : ''}📐 POP ${a.ticker} — ran ${fmtSignedPct(s.ran_pct ?? null)} above the ${shortTf(s.candle_tf)} basis ${s.sma_len ?? '?'}`
        + ` · a heads-up, no entry yet${s.pop_n != null ? ` · #${s.pop_n}` : ''}`;
    }
    // v48: "📐 BACK SVRE — bounced off the 1m basis 15 after the pop · stop $1.84 · #1"
    if (s.stage === 'back') {
      return `${s.on_screen ? '⭐ ' : ''}📐 BACK ${a.ticker} — bounced off the ${shortTf(s.candle_tf)} basis ${s.sma_len ?? '?'} after the pop`
        + `${s.stop != null ? ` · stop ${fmtAlertPrice(s.stop)}` : ''}${s.back_n != null ? ` · #${s.back_n}` : ''}`;
    }
    // v57: "📐 TAP EVRL — touched the session VWAP, fell back 4.1% and turned up · up +45% on the day · #1"
    if (s.stage === 'tap') {
      const names = lineTokens(s.stage, s.line);
      return `${s.on_screen ? '⭐ ' : ''}📐 TAP ${a.ticker} — touched the ${names.length > 0 ? names.join(' + ') : 'session'} VWAP`
        + `${s.drop_pct != null ? `, fell back ${s.drop_pct.toFixed(1)}%` : ''} and turned up`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')} on the day` : ''}${s.tap_n != null ? ` · #${s.tap_n}` : ''}`;
    }
    // v59: "📐 BREAKOUT TWG — over the first push's high 1.90 after 31 candles back at the basis · up +127% on the day · #1"
    if (s.stage === 'brk') {
      const to = s.pull_to === 'vwap' ? 'the session VWAP' : s.pull_to === 'part' ? 'a part pullback' : 'the basis';
      return `${s.on_screen ? '⭐ ' : ''}📐 BREAKOUT ${a.ticker} — over the first push's high${s.brk_top != null ? ` ${fmtAlertPrice(s.brk_top)}` : ''}`
        + `${s.base_n != null ? ` after ${s.base_n} candle${s.base_n === 1 ? '' : 's'} back at ${to}` : ''}`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')} on the day` : ''}${s.brk_n != null ? ` · #${s.brk_n}` : ''}`;
    }
    // v60: "📐 LINE TWG — pulled back to the basis: the line to break is 1.90 · up +127% on the day · #1"
    if (s.stage === 'line') {
      const to = s.pull_to === 'vwap' ? 'to the session VWAP' : s.pull_to === 'part' ? 'part of the way' : 'to the basis';
      return `${s.on_screen ? '⭐ ' : ''}📐 LINE ${a.ticker} — pulled back ${to}: the line to break${s.brk_top != null ? ` is ${fmtAlertPrice(s.brk_top)}` : ' is up'}`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')} on the day` : ''}${s.line_n != null ? ` · #${s.line_n}` : ''}`;
    }
    // v64: "📐 JUMP GNLN — back over the basis off the BB lower band: the upper band 1.15 is the aim · up +131% on the day · #1"
    if (s.stage === 'jump') {
      return `${s.on_screen ? '⭐ ' : ''}📐 JUMP ${a.ticker} — back over the basis off the BB lower band: the upper band${s.jump_roof != null ? ` ${fmtAlertPrice(s.jump_roof)}` : ''} is the aim`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')} on the day` : ''}${s.jump_n != null ? ` · #${s.jump_n}` : ''}`;
    }
    // v65: "📐 PULL NWGL — approaching 20 EMA $4.95 (+2.0%) · $3.4M/5m · up +82% · #1"
    if (s.stage === 'pull') {
      const usd5 = s.usd5_k != null ? (s.usd5_k >= 1000 ? `$${(s.usd5_k / 1000).toFixed(1)}M/5m` : `$${Math.round(s.usd5_k)}K/5m`) : null;
      return `${s.on_screen ? '⭐ ' : ''}📐 PULL ${a.ticker} — approaching ${s.ema_len ?? 20} EMA${s.ema != null ? ` ${fmtAlertPrice(s.ema)}` : ''}`
        + `${s.ema_pct != null ? ` (${fmtSignedPct(s.ema_pct)})` : ''}`
        + `${usd5 ? ` · ${usd5}` : ''}`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')}` : ''}${s.pull_n != null ? ` · #${s.pull_n}` : ''}`;
    }
    // v68: "⭐ 📐 2T JUNS — 15m 2-touch EMA 7 · Proj $2.74 · closes in 3m · $4.8M/30m · up +185% · #1"
    if (s.stage === 't2') {
      const usd30 = s.usd30_k != null ? (s.usd30_k >= 1000 ? `$${(s.usd30_k / 1000).toFixed(1)}M/30m` : `$${Math.round(s.usd30_k)}K/30m`) : null;
      return `${s.on_screen ? '⭐ ' : ''}📐 2T ${a.ticker} — ${shortTf(s.candle_tf ?? '15')} 2-touch EMA ${s.ema_len ?? 7}`
        + `${s.proj_ema != null ? ` · Proj ${fmtAlertPrice(s.proj_ema)}` : ''}`
        + `${s.rem_min != null && s.rem_min > 0 ? ` · closes in ${s.rem_min}m` : ''}`
        + `${usd30 ? ` · ${usd30}` : ''}`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')}` : ''}${s.t2_n != null ? ` · #${s.t2_n}` : ''}`;
    }
    // v72: "⭐ 📐 2T ✋ OMSW — look at the chart: halfway $0.7490 · EMA too steep, far below the high · up +58% · #1"
    if (s.stage === 't2h') {
      return `${s.on_screen ? '⭐ ' : ''}📐 2T ✋ ${a.ticker} — look at the chart`
        + `${s.half_px != null ? `: halfway ${fmtAlertPrice(s.half_px)}` : ''}`
        + `${handWhyText(s.hand_why) ? ` · ${handWhyText(s.hand_why)}` : ''}`
        + `${s.gain_pct != null ? ` · up ${fmtSignedPct(Math.round(s.gain_pct)).replace('.0%', '%')}` : ''}${s.hand_n != null ? ` · #${s.hand_n}` : ''}`;
    }
    // bb-ema-distance v2.3: "⭐ 📐 SQZ HTCR — 5m fresh squeeze · dist +6.2% > sig +5.4% · coil 3.8% · #1"
    if (s.stage === 'sqz') {
      return `${s.on_screen ? '⭐ ' : ''}📐 SQZ ${a.ticker} — ${shortTf(s.candle_tf ?? s.tf ?? '5')} fresh squeeze`
        + `${s.dist_pct != null ? ` · dist ${fmtSignedPct(s.dist_pct)}` : ''}`
        + `${s.sig_pct != null ? ` > sig ${fmtSignedPct(s.sig_pct)}` : ''}`
        + `${s.sqz_low_pct != null ? ` · coil ${s.sqz_low_pct.toFixed(1)}%` : ''}${s.sqz_n != null ? ` · #${s.sqz_n}` : ''}`;
    }
    // PULLBACK / BROKEN / HELD (the reclaim setup's stages went with script v27)
    const tokens = lineTokens(s.stage, s.line);
    const lineName = tokens.length > 0 ? `${tokens.join(' + ')} VWAP` : 'VWAP';
    const first = tokens[0] ?? 'session';
    const pct = first === 'session' ? s.spx_pct : first === 'month' ? s.px_pct : s.ypx_pct;
    const what = s.stage === 'pullback' ? `${fmtSignedPct(pct ?? null)} vs ${lineName}${s.touch != null ? ` · touch ${s.touch}` : ''}`
      : s.stage === 'broken' ? `closed under the ${lineName}` : '+10% from the pullback';
    return `${s.on_screen ? '⭐ ' : ''}📐 ${TV_STAGE_TITLE[s.stage]} ${a.ticker} — ${what}`;
  }
  if (a.kinds.includes('grade_aplus')) return `🅰️ ${a.ticker} — ${a.new_on_screen ? 'new A+' : `A+ (was ${a.prev_grade ?? '—'})`}`;
  if (a.kinds.includes('fast_move')) return `⚡ ${a.ticker} +${a.move_pct}% in 60s`;
  return `📰 ${a.ticker}${a.news?.direction === 'bearish' ? ' ⚠️' : ''} — ${a.news?.title.slice(0, 60) ?? 'news'}`;
}

export function opportunityBody(a: OpportunityAlert): string {
  if (a.kinds.includes('tv_setup') && a.setup) {
    const s = a.setup;
    const bits = [fmtAlertPrice(a.price)];
    if ((s.stage === 'bounce' || s.stage === 'turn' || s.stage === 'back') && s.stop != null && a.price != null && a.price > 0) bits.push(`stop ${fmtSignedPct((s.stop / a.price - 1) * 100)} under the pullback's low`);
    if (s.stage === 'bounce' && s.since_n != null) bits.push(`${s.since_n} candle${s.since_n === 1 ? '' : 's'} after the cross`);
    // v48 POP / BACK: how far the run's highs got above the basis, the basis, and for a BACK how
    // long after the POP candle. A POP has no stop. v49: the POP's volume reading (the biggest of
    // the POP candle and the two before it against the 20 candles before those): "volume 212.4×
    // the 20 candles before the pop"; on a BACK "the pop's volume 212.4× the 20 candles before it".
    // v50: the stock's RVol 1m as the TradingView script computes it, short: "RVol 1m 48K%"; on a
    // BACK its POP's, "the pop's RVol 1m 48K%" (not the Momentum row's RVol, a.rel_vol_1min).
    if (s.stage === 'back' && s.ran_pct != null) bits.push(`ran ${fmtSignedPct(s.ran_pct)} above the basis`);
    bits.push(popVolText(s) ?? '', popRvolText(s, true) ?? '');   // null on other stages and on a row with no reading
    if ((s.stage === 'pop' || s.stage === 'back') && s.sma != null) bits.push(`basis ${fmtAlertPrice(s.sma)}`);
    if (s.stage === 'back' && s.since_n != null) bits.push(`${s.since_n} candle${s.since_n === 1 ? '' : 's'} after the pop`);
    // v57 TAP: the Bollinger middle, the dollars a minute before the touch, how long after the touch
    if (s.stage === 'tap' && s.bb_mid != null) bits.push(`BB middle ${fmtAlertPrice(s.bb_mid)}`);
    if (s.stage === 'tap' && s.usd_k != null) bits.push(`$${s.usd_k >= 10 ? Math.round(s.usd_k) : s.usd_k.toFixed(1)}K a minute`);
    if (s.stage === 'tap' && s.since_n != null) bits.push(`${s.since_n} candle${s.since_n === 1 ? '' : 's'} after the touch`);
    // v59 BRK: the first push's size and volume, and how far the level stands over the pullback's low (v60: its LINE the same)
    if (s.stage === 'line' && s.push_pct != null) bits.push(`push ${fmtSignedPct(s.push_pct)}${s.push_vol_x != null ? ` on ${s.push_vol_x.toFixed(1)}× volume` : ''}`);
    if (s.stage === 'line' && s.pull_pct != null) bits.push(`${s.pull_pct.toFixed(1)}% over the pullback's low so far`);
    if (s.stage === 'brk' && s.push_pct != null) bits.push(`push ${fmtSignedPct(s.push_pct)}${s.push_vol_x != null ? ` on ${s.push_vol_x.toFixed(1)}× volume` : ''}`);
    if (s.stage === 'brk' && s.pull_pct != null) bits.push(`${s.pull_pct.toFixed(1)}% over the pullback's low`);
    // v64 JUMP: the low since the touch of the lower band, the band's width, how long after the touch
    if (s.stage === 'jump' && s.jump_floor != null) bits.push(`low ${fmtAlertPrice(s.jump_floor)}`);
    if (s.stage === 'jump' && s.band_wide_pct != null) bits.push(`band ${s.band_wide_pct.toFixed(1)}% wide`);
    if (s.stage === 'jump' && s.wait_n != null) bits.push(s.wait_n === 0 ? 'on the candle of the touch' : `${s.wait_n} candle${s.wait_n === 1 ? '' : 's'} after the touch`);
    // v65 PULL (Option A): 20 EMA level, 5m dollar liquidity, EMA slope, recent high
    if (s.stage === 'pull' && s.ema != null) bits.push(`EMA ${s.ema_len ?? 20} ${fmtAlertPrice(s.ema)}${s.ema_pct != null ? ` (${fmtSignedPct(s.ema_pct)})` : ''}`);
    if (s.stage === 'pull' && s.usd5_k != null) bits.push(`5m ${s.usd5_k >= 1000 ? `$${(s.usd5_k / 1000).toFixed(1)}M` : `$${Math.round(s.usd5_k)}K`}`);
    if (s.stage === 'pull' && s.slope_pct != null) bits.push(`slope ${fmtSignedPct(s.slope_pct)}`);
    if (s.stage === 'pull' && s.brk_top != null) bits.push(`top ${fmtAlertPrice(s.brk_top)}`);
    // v68 2T: Projected EMA, live EMA, candle #2 countdown, 30m dollar volume, slope
    // (v72: a by-hand one the same, without the countdown: its candle #2 has closed)
    const t2Any = s.stage === 't2' || s.stage === 't2h';
    if (t2Any && s.proj_ema != null) bits.push(`Proj EMA ${s.ema_len ?? 7} ${fmtAlertPrice(s.proj_ema)}`);
    if (t2Any && s.ema != null) bits.push(`EMA ${s.ema_len ?? 7} ${fmtAlertPrice(s.ema)}${s.ema_pct != null ? ` (${fmtSignedPct(s.ema_pct)})` : ''}`);
    if (s.stage === 't2' && s.rem_min != null && s.rem_min > 0) bits.push(`closes in ${s.rem_min}m`);
    if (t2Any && s.usd30_k != null) bits.push(`30m ${s.usd30_k >= 1000 ? `$${(s.usd30_k / 1000).toFixed(1)}M` : `$${Math.round(s.usd30_k)}K`}`);
    if (t2Any && s.slope_pct != null) bits.push(`slope ${fmtSignedPct(s.slope_pct)}`);
    // bb-ema-distance v2.3 SQZ: EMA level + dist/coil readout
    if (s.stage === 'sqz' && s.ema != null) bits.push(`EMA ${s.ema_len ?? 20} ${fmtAlertPrice(s.ema)}${s.ema_pct != null ? ` (${fmtSignedPct(s.ema_pct)})` : ''}`);
    if (s.stage === 'sqz' && s.dist_pct != null) bits.push(`dist ${fmtSignedPct(s.dist_pct)}${s.sig_pct != null ? ` > sig ${fmtSignedPct(s.sig_pct)}` : ''}`);
    if (s.stage === 'sqz' && s.sqz_low_pct != null) bits.push(`coil ${s.sqz_low_pct.toFixed(1)}%`);
    // v47 TURN: how far the basis fell before it turned, the basis, how long after the close above it
    if (s.stage === 'turn' && s.fall_pct != null) bits.push(`fall ${fmtSignedPct(-Math.abs(s.fall_pct))}`);
    if (s.stage === 'turn' && s.sma != null) bits.push(`basis ${fmtAlertPrice(s.sma)}`);
    if (s.stage === 'turn' && s.since_n != null) bits.push(`${s.since_n} candle${s.since_n === 1 ? '' : 's'} after the break`);
    if ((s.stage === 'ema' || s.stage === 'bounce') && s.ema != null) bits.push(`EMA ${fmtAlertPrice(s.ema)}`);
    if (s.svwap != null) bits.push(`sVWAP ${fmtAlertPrice(s.svwap)}`);
    if (s.upper != null) bits.push(`${shortTf(s.bb_tf)} BB upper ${fmtAlertPrice(s.upper)}`);
    if (s.mvwap != null) bits.push(`mVWAP ${fmtAlertPrice(s.mvwap)}`);
    if (s.yvwap != null) bits.push(`yVWAP ${fmtAlertPrice(s.yvwap)}`);
    if (s.stage === 'pullback' && s.peak_pct != null) bits.push(`ran +${Math.round(s.peak_pct)}% above the line`);
    if (s.day_gain != null) bits.push(`day high ${s.day_gain >= 0 ? '+' : ''}${Math.round(s.day_gain)}%`);
    if (s.ah_gain != null) bits.push(`after hours +${Math.round(s.ah_gain)}%`);
    if (a.grade) bits.push(`grade ${a.grade}`);
    // 2026-11-27: a POP or a BACK that rang on a name off the Momentum list (the volume rule,
    // isFreePop) says so, where an on-list one has its grade.
    if (!s.on_screen && isFreePop(s)) bits.push('off Momentum');
    if (s.tf) bits.push(`tf ${s.tf}`);
    return bits.filter(Boolean).join(' · ');
  }
  const parts = [fmtAlertPrice(a.price)];
  if (a.change_pct != null) parts.push(`${a.change_pct >= 0 ? '+' : ''}${a.change_pct.toFixed(1)}%`);
  if (a.grade) parts.push(`grade ${a.grade}`);
  if (a.float_m != null) parts.push(`float ${a.float_m.toFixed(1)}M`);
  const line = parts.filter(Boolean).join(' · ');
  return a.news && !a.kinds.every((k) => k === 'news') ? `${line}\n📰 ${a.news.title.slice(0, 90)}` : line;
}

// A 📐 setup that sounds and toasts at full priority: its ticker was on the Momentum list at the
// signal. A setup on a name off the list is the soft tone and the short plain toast. The one
// exception is a POP or a BACK that alerts on any name (2026-11-27, isFreePop): it is the alert
// the operator asked for, so it sounds and toasts like an on-list one, and the server makes its
// phone push buzz the same way (it is left out of TV_SETUP.offscreen_silent). The sound and the
// toast both read this one test.
export function tvFullPriority(a: OpportunityAlert): boolean {
  return a.setup?.on_screen === true || (a.setup != null && isFreePop(a.setup));
}

// The sound of a cycle's new alerts: one per cycle, the loudest wins. A+ / 📐 CROSS (v21) /
// RETEST (v28) bright pair > fast-move radar > 📐 PULLBACK triple > news chime > soft single
// tone (every 📐 stage on a ticker that is NOT on our Momentum list — lower priority). A v35 EMA
// cross, its v37 BOUNCE, a v40 BAND cross, a v47 TURN and a v48 POP or BACK sound like a CROSS.
// 📐 BROKEN / HELD never arrive here while switched off: the server stores them quietly
// (TV_SETUP.quiet_stages in tv-setups.ts).
export type OpportunitySound = 'bright' | 'radar' | 'ready' | 'chime' | 'soft';
const BRIGHT_STAGES: readonly TvStage[] = ['cross', 'retest', 'ema', 'bounce', 'band', 'turn', 'pop', 'back', 'tap', 'brk', 'line', 'jump', 'pull', 't2', 't2h', 'sqz'];
export function opportunitySound(audible: OpportunityAlert[]): OpportunitySound {
  const tvStage = (st: TvStage) => audible.some((a) => a.kinds.includes('tv_setup') && a.setup?.stage === st && tvFullPriority(a));
  if (audible.some((a) => a.kinds.includes('grade_aplus')) || BRIGHT_STAGES.some(tvStage)) return 'bright';
  if (audible.some((a) => a.kinds.includes('fast_move'))) return 'radar';
  if (tvStage('pullback')) return 'ready';
  if (audible.some((a) => a.kinds.includes('news'))) return 'chime';
  return 'soft';
}

export function useScreenerAlerts(payload: CyclePayload | null) {
  // The Alerts ON/OFF button is a real mute (2026-07-31). It used to be
  // cosmetic: nothing read its state, so confirmations beeped with alerts
  // "OFF". Bookkeeping below still runs while muted — the seen-sets keep
  // marking events — so re-arming never back-blasts the day's backlog, the
  // same principle as the server-side ALERTS_DISABLED.
  const armed = useAlertsArmed();
  // Mirror into the module gate during render so it is already correct when
  // the payload effect below runs (effects fire after render, and a stale
  // gate would leak exactly one beep on the cycle the user hits mute).
  armedGate = armed;
  // Tickers hidden from Momentum stay silent too (2026-10-07). A ref, so the
  // payload effect reads the current set without re-running on it.
  const { hidden } = useHiddenTickers();
  const hiddenRef = useRef(hidden);
  // Declared before the payload effect, so it runs first in the same commit.
  useEffect(() => { hiddenRef.current = hidden; });
  // Track cycle ids we've already handled so SSE replay (e.g. on reconnect) doesn't double-fire.
  const handled = useRef<Set<string>>(new Set());
  // Skip the very first payload (which is the cached snapshot the server pushes
  // immediately on subscribe — not a real new cycle).
  const seenFirst = useRef(false);
  // Tick catches persist ~15 min (many payloads); track (ticker, tier) keys
  // we've already pinged so each catch alerts once per tier, not every cycle.
  const seenTicks = useRef<Set<string>>(new Set());
  // News-radar entries persist ~90 min; ping each article once.
  const seenRadar = useRef<Set<string>>(new Set());
  // Opportunity alerts ride in every payload for an hour; play each id once.
  const seenAlerts = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!payload) return;
    if (handled.current.has(payload.cycle_id)) return;
    handled.current.add(payload.cycle_id);

    const tickKeys = (payload.tick_catches ?? [])
      .filter((t) => t.status !== 'faded')
      .map((t) => ({ key: `${t.ticker}:${t.status ?? 'confirmed'}`, ticker: t.ticker, status: t.status ?? 'confirmed' }));
    const radarKeys = (payload.news_radar ?? [])
      .map((n) => ({ key: `${n.ticker}:${n.url}`, ticker: n.ticker }));
    // EMA-cross layer: two distinct sounds — a soft tone when a NEW cross
    // appears (observing; the nomination itself is the operator's cue on the
    // HTF layers) and a bright pair when volume CONFIRMS.
    const crossConfirmKeys = (payload.ema_crosses ?? [])
      .filter((x) => x.status === 'confirmed')
      .map((x) => ({ key: `${x.tf}|${x.signal}|${x.ticker}:${x.confirmed_at}`, ticker: x.ticker }));
    const crossObserveKeys = (payload.ema_crosses ?? [])
      .map((x) => ({ key: `${x.tf}|${x.signal}|${x.ticker}:${x.cross_at}`, ticker: x.ticker, confirmed: x.status === 'confirmed' }));

    if (!seenFirst.current) {
      seenFirst.current = true;
      // Seed seen ticks so catches already on screen at load don't all ping.
      tickKeys.forEach((t) => seenTicks.current.add(t.key));
      radarKeys.forEach((n) => seenRadar.current.add(n.key));
      crossConfirmKeys.forEach((x) => seenTicks.current.add(x.key));
      crossObserveKeys.forEach((x) => seenTicks.current.add(x.key));
      (payload.vwap_reclaims ?? []).forEach((v) => seenTicks.current.add(`${v.ticker}:vwap:${v.reclaim_at}:${v.status}`));
      (payload.alerts ?? []).forEach((a) => seenAlerts.current.add(a.id));
      return;
    }

    // Opportunity alerts (2026-10-01). Since 2026-10-06 only 📐 setups pass
    // getAlertKinds() here; 🅰️ / ⚡ / 📰 go to the phone only. One sound per
    // cycle (loudest wins), one notification per alert.
    const newAlerts = (payload.alerts ?? []).filter((a) => !seenAlerts.current.has(a.id));
    newAlerts.forEach((a) => seenAlerts.current.add(a.id));
    const kindsOn = getAlertKinds();
    const audible = newAlerts
      .filter((a) => !hiddenRef.current.has(a.ticker))
      // 11-03: a 📐 setup off Momentum stays quiet while the sidebar shows only ⭐ names
      // (11-27: except a POP or a BACK that alerts on any name — mutedByMomoOnly lets it through).
      // v49: a weak setup (an EMA / band cross or a BOUNCE the script's filter kept quiet, a POP
      // under its volume minimum, the BACK after one) never sounds. The server doesn't put one
      // in payload.alerts; this holds it here too.
      .map((a) => ({ ...a, kinds: a.kinds.filter((k) => kindsOn[k] && !(k === 'tv_setup' && (mutedByMomoOnly(a, payload) || mutedByQuickFilters(a, payload) || (a.setup != null && isWeakSetup(a.setup))))) }))
      .filter((a) => a.kinds.length > 0);
    if (audible.length > 0) {
      // Loudest wins (opportunitySound has the order).
      try {
        const sound = opportunitySound(audible);
        if (sound === 'bright') crossConfirmPing();
        else if (sound === 'radar') radarPing();
        else if (sound === 'ready') setupReadyPing();
        else if (sound === 'chime') chime();
        else watchPing();
      } catch { /* audio context not unlocked */ }
      for (const a of audible.slice(0, 4)) notify(opportunityTitle(a), opportunityBody(a));
      if (audible.length > 4) notify(`+${audible.length - 4} more alerts`, audible.slice(4).map((a) => a.ticker).join(', '));
    }

    const newConfirmedCrosses = crossConfirmKeys.filter((x) => !seenTicks.current.has(x.key));
    newConfirmedCrosses.forEach((x) => seenTicks.current.add(x.key));
    // A row that arrives already confirmed (instant confirm) only plays the
    // confirm sound — mark its cross key as seen without the observe tone.
    const newObserving = crossObserveKeys.filter((x) => !seenTicks.current.has(x.key));
    newObserving.forEach((x) => seenTicks.current.add(x.key));
    const newObservingOnly = newObserving.filter((x) => !x.confirmed);

    if (DASHBOARD_ALERTS.ema_cross_confirm && newConfirmedCrosses.length > 0) {
      try { crossConfirmPing(); } catch { /* audio context not unlocked */ }
      notify(
        '📈✅ EMA cross confirmed — volume expanding',
        newConfirmedCrosses.length <= 3 ? newConfirmedCrosses.map((x) => x.ticker).join(', ') : `${newConfirmedCrosses.length} confirmed crosses`,
      );
    } else if (DASHBOARD_ALERTS.ema_cross_observe && newObservingOnly.length > 0) {
      try { crossObservePing(); } catch { /* audio context not unlocked */ }
    }

    // News radar — soft ping for each new entry (a fresh catalyst on a known
    // runner). Escalations don't ping here: the tick/screen paths that caused
    // them fire their own, stronger alerts.
    const newRadar = radarKeys.filter((n) => !seenRadar.current.has(n.key));
    newRadar.forEach((n) => seenRadar.current.add(n.key));
    if (DASHBOARD_ALERTS.news_radar && newRadar.length > 0) {
      try { newsRadarPing(); } catch { /* audio context not unlocked */ }
      notify(
        '📰 News radar — fresh catalyst, not moving yet',
        newRadar.length <= 3 ? newRadar.map((n) => n.ticker).join(', ') : `${newRadar.length} known runners with news`,
      );
    }

    // Live tick events — ping each new (ticker, tier) once, independent of the
    // catalyst/news events below (a tick catch is its own signal). A watch that
    // gets confirmed pings again with the stronger tone.
    const newTicks = tickKeys.filter((t) => !seenTicks.current.has(t.key));
    newTicks.forEach((t) => seenTicks.current.add(t.key));
    const newConfirmed = newTicks.filter((t) => t.status === 'confirmed').map((t) => t.ticker);
    const newWatches = newTicks.filter((t) => t.status === 'watch').map((t) => t.ticker);
    const newAccums = newTicks.filter((t) => t.status === 'accum').map((t) => t.ticker);
    if (DASHBOARD_ALERTS.tick_confirmed && newConfirmed.length > 0) {
      try { radarPing(); } catch { /* audio context not unlocked */ }
      notify(
        '🛰️ Live tick confirmed',
        newConfirmed.length <= 3 ? newConfirmed.join(', ') : `${newConfirmed.length} confirmed live ticks`,
      );
    } else if (DASHBOARD_ALERTS.tick_watch && newWatches.length > 0) {
      try { watchPing(); } catch { /* audio context not unlocked */ }
      notify(
        '👀 Tick watch — confirmation pending',
        newWatches.length <= 3 ? newWatches.join(', ') : `${newWatches.length} new tick watches`,
      );
    } else if (DASHBOARD_ALERTS.accum && newAccums.length > 0) {
      try { accumPing(); } catch { /* audio context not unlocked */ }
      notify(
        '🤫 Quiet accumulation — volume before price',
        newAccums.length <= 3 ? newAccums.join(', ') : `${newAccums.length} names accumulating`,
      );
    }

    // ↑ VWAP reclaims — one key per (ticker, episode, status): a reclaim tones
    // softly, its confirm pings brightly; a lost row is silent (the list greys
    // it). Seeded on the first payload like everything else.
    const vwapKeys = (payload.vwap_reclaims ?? [])
      .filter((v) => v.status !== 'lost')
      .map((v) => ({ key: `${v.ticker}:vwap:${v.reclaim_at}:${v.status}`, ticker: v.ticker, status: v.status }));
    const newVwap = vwapKeys.filter((v) => !seenTicks.current.has(v.key));
    newVwap.forEach((v) => seenTicks.current.add(v.key));
    const newVwapConfirmed = newVwap.filter((v) => v.status === 'confirmed').map((v) => v.ticker);
    const newVwapReclaimed = newVwap.filter((v) => v.status === 'reclaimed').map((v) => v.ticker);
    if (DASHBOARD_ALERTS.vwap_confirmed && newVwapConfirmed.length > 0) {
      try { crossConfirmPing(); } catch { /* audio context not unlocked */ }
      notify(
        '↑✅ VWAP reclaim confirmed — holding above session VWAP',
        newVwapConfirmed.length <= 3 ? newVwapConfirmed.join(', ') : `${newVwapConfirmed.length} confirmed VWAP reclaims`,
      );
    } else if (DASHBOARD_ALERTS.vwap_reclaimed && newVwapReclaimed.length > 0) {
      try { crossObservePing(); } catch { /* audio context not unlocked */ }
    }

    const { new_with_catalyst, fresh_news } = payload.banners;

    if (DASHBOARD_ALERTS.new_with_catalyst && new_with_catalyst.length > 0) {
      try { dingDing(); } catch { /* audio context not unlocked */ }
      notify(
        '🆕 New entrant with catalyst',
        new_with_catalyst.length <= 3
          ? new_with_catalyst.join(', ')
          : `${new_with_catalyst.length} new gainers with news`,
      );
    } else if (DASHBOARD_ALERTS.fresh_news && fresh_news.length > 0) {
      try { chime(); } catch { /* audio context not unlocked */ }
      notify(
        '🚨 Fresh news',
        fresh_news.length <= 3
          ? fresh_news.join(', ')
          : `${fresh_news.length} tickers with fresh news`,
      );
    }
  }, [payload]);
}
