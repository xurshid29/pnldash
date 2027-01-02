// Regression for the 📐 TradingView VWAP-setup webhook (services/tv-setups.ts).
// Run:  npx tsx scripts/verify-tv-setups.ts
// Pins the message contract with the Pine script (apps/web/src/tv/
// mvwap-bb-setup.pine) and the duplicate gate that keeps the phone usable.
// Since script v27 (2026-10-28) the script has two setups, PULLBACK and the VWAP +
// BB cross; RECLAIM (FORMING / READY / GO) and the BB breakout (TOUCH / BREAKOUT /
// TRIGGERED) were removed, and their messages are rejected. v28 replaced the VB break
// (LEVEL / BREAK) with RETEST and added `vwap 30s|chart` to every message. v35 added the
// EMA cross over VWAP (stage EMA); v36 its filter; v37 its BOUNCE, which rides the EMA's switch;
// v40 the BB upper band as the line that crosses (stage BAND since 11-16); v41 its middle line.
// v39 removed v38's LIFT and v29's VB lanes. v44 (2026-11-22) removed the RSI cross (v32), its
// DIP (v34), the MACD cross after a DIP (v39) and the BASIS cross (v42): their messages are
// rejected, a saved switch of theirs is dropped, and the script had three setups (PULLBACK, the
// VWAP + BB cross, the EMA cross). v47 (2026-11-25) added a fourth, TURN (stage `turn`, from the 1m
// alert): after a basis fell and turned up, price closes above it, comes back to it and bounces.
// v48 (2026-11-26) added a fifth in two steps, POP and BACK (stages `pop` and `back`, from the 1m
// alert): a run's high gets well above its basis (a heads-up), then the price comes back to the basis
// and bounces (the entry). v49 (2026-11-26) gave the POP a volume test: both messages carry the POP's
// volume reading (`| vol 212.4x`: the largest volume among the POP candle and the two before it against
// the 20 candles before those three), and a POP under the script's minimum is `| weak`, with its BACK:
// stored, never announced, never past the cap. Weak is the script's word alone, never read off `vol`. v50 (2026-11-28)
// put the stock's RVol over 1 and 5 minutes at the POP in both messages (`| rvol1 48210 | rvol5 11975`, after `vol`), read
// into `tv_rv1` / `tv_rv5` (never a row's `rv1`, the dashboard's own RVol): stored and shown, a reading only.
// v59 (2026-12-06) added BRK (stage `brk`, shown as BREAKOUT, from the 3-minute alert on its own candles): through the
// Bollinger upper band, back to its basis, then over the push's high; its block is the file's last.
// v57 (2026-12-04) added TAP (stage `tap`, from the 3-minute alert, judged on 1-minute candles): a touch of a VWAP line from
// below, the fall toward the Bollinger middle, the turn up. An alert for the eyes, announced on or off the Momentum list
// unless the script calls the stock weak. The same version switched off PULLBACK, the VWAP + BB cross, the EMA cross and
// TURN in the script (their inputs are constants); the server still reads their messages.
// v64 (2026-12-15) added JUMP (stage `jump`, from the 3-minute alert on its own candles): a low at the Bollinger lower band,
// then the first close back over its basis; an alert for the eyes like a TAP and a BRK. Its block is the file's last but one.

import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  parseTvMessage, normTicker, TvSetupGate, TV_SETUP, formatTvSetupAlert, lineTokens,
  parseStageList, DEFAULT_ANNOUNCED, TV_STAGE_ORDER, pastCap, gradeAtLeast, tfMinutes, stageSwitch, readStoredStages, storedStages,
  emaByBand, emaFields, EMA_BAND_LABEL, readStoredRules, emaLineStage, storedSetupFields, storedStage,
  EMA_STAGES, LINE_CROSS_STAGES, TV_STAGE_LABEL, turnFields, vbFields, VB_STAGES, PULLBACK_STAGES,
  popFields, popBandFields, BASIS_STAGES, POP_STAGES, WEAK_STAGES, isWeak, popFreeOfList, momentumRuleText, tapFields, brkFields, BRK_STAGES,
  jumpFields, pullFields, t2Fields, sqzFields, sqzFreeOfList, halfwayPrice, handWhyText,
  type TvSetupSignal,
} from '../src/services/tv-setups.js';
import * as tvSetups from '../src/services/tv-setups.js';
import { alertDisabled } from '../src/services/telegram.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

console.log('Parse — common fields');
{
  const s = parseTvMessage('PULLBACK AIXI 1.48 | sVWAP 1.45 (+2.1%) | mVWAP 1.57 (-5.7%) | line session | touch 1 | day high +41% | tf 1');
  check('parses', s != null);
  check('stage/ticker/price', s?.stage === 'pullback' && s.ticker === 'AIXI' && s.price === 1.48, JSON.stringify(s));
  check('levels', s?.svwap === 1.45 && s.spx_pct === 2.1 && s.mvwap === 1.57 && s.px_pct === -5.7, JSON.stringify(s));
  check('day gain + timeframe', s?.day_gain === 41 && s.tf === '1', JSON.stringify(s));
  const sub = parseTvMessage('PULLBACK NIVF 0.1650 | sVWAP 0.1601 (+3.1%) | mVWAP 0.1880 (-12.2%) | line session | touch 1 | day high +38% | tf 2');
  check('sub-dollar prices keep their decimals', sub?.price === 0.165 && sub.mvwap === 0.188 && sub.svwap === 0.1601, JSON.stringify(sub));
  const minus = parseTvMessage('BROKEN AIXI 1.40 | sVWAP 1.45 (−3.4%) | mVWAP 1.57 (−10.8%) | line session | touch 1 | tf 1');
  check('unicode minus reads as negative', minus?.spx_pct === -3.4 && minus.px_pct === -10.8, JSON.stringify(minus));
  const ah = parseTvMessage('PULLBACK AMOD 1.38 | sVWAP 1.35 (+2.2%) | line session | touch 1 | day high +20% | ah +34% | tf 1');
  check('v3 after-hours gain', ah?.ah_gain === 34 && ah.day_gain === 20, JSON.stringify(ah));
  check('no after-hours gain outside after hours', s?.ah_gain === null, JSON.stringify(s));
  const neg = parseTvMessage('BROKEN MEDS 4.47 | sVWAP 4.6 (-2.8%) | line session | touch 2 | day high -2% | tf 1');
  check('negative day high', neg?.day_gain === -2, JSON.stringify(neg));
  const legacyNeg = parseTvMessage('BROKEN MEDS 4.47 | sVWAP 4.6 (-2.8%) | line session | touch 2 | day high +-2% | tf 1');
  check('the old "+-2%" spelling reads as -2', legacyNeg?.day_gain === -2, JSON.stringify(legacyNeg));
}

console.log('Parse — JSON and prefixes');
{
  const bare = parseTvMessage('held nxl');
  check('lower-case stage, no price', bare?.stage === 'held' && bare.ticker === 'NXL' && bare.price == null, JSON.stringify(bare));
  const pre = parseTvMessage('PULLBACK NASDAQ:AIXI 1.48');
  check('exchange prefix stripped', pre?.ticker === 'AIXI', JSON.stringify(pre));
  const js = parseTvMessage('{"stage":"PULLBACK","ticker":"amex:soar","price":0.31,"svwap":0.30,"line":"session","tf":2}');
  check('JSON text body', js?.stage === 'pullback' && js.ticker === 'SOAR' && js.price === 0.31 && js.svwap === 0.3 && js.tf === '2', JSON.stringify(js));
  const obj = parseTvMessage({ stage: 'cross', ticker: 'MEDS', price: '4.41' });
  check('pre-parsed JSON object', obj?.stage === 'cross' && obj.ticker === 'MEDS' && obj.price === 4.41, JSON.stringify(obj));
}

console.log('Parse — rejects');
{
  check('unknown stage', parseTvMessage('BUY AIXI 1.48') == null);
  check('empty body', parseTvMessage('') == null && parseTvMessage(undefined) == null && parseTvMessage({}) == null);
  check('malformed JSON', parseTvMessage('{"stage":"PULLBACK",') == null);
  check('implausible ticker', parseTvMessage('PULLBACK 123ABC 1.0') == null && normTicker('TOO-LONG-TICKER') == null);
  check('array body', parseTvMessage(['PULLBACK', 'AIXI']) == null);
  // v27 removed RECLAIM and the BB breakout: a stale alert's message is unrecognised (400).
  for (const m of ['FORMING NIVF 0.165 | mVWAP 0.188 (-12.2%) | basis 0.169 (-10.1%) | tf 2',
    'READY AIXI 1.48 | mVWAP 1.57 (-5.7%) | basis 1.49 (-5.1%) | day high +41% | tf 1 | path base',
    'GO NIVF 0.1961 | mVWAP 0.188 (4.3%) | basis 0.169 (-10.1%) | tf 1 | via reclaim', 'READY AIXI 1.48 | tf 1',
    'TOUCH NWGL 0.1302 | upper 0.1305 (-0.2%) | tf 30S',
    'BREAKOUT XLAB 2.38 | upper 2.33 (+2.1%) | trigger 2.41 | stop 2.25 | tf 30S',
    'TRIGGERED XLAB 2.42 | upper 2.35 (+3.0%) | trigger 2.41 | stop 2.25 | tf 30S']) {
    check(`v27: rejects ${m.split(' ')[0]}`, parseTvMessage(m) == null);
  }
  check('v27: rejects their JSON too', parseTvMessage({ stage: 'go', ticker: 'NXL' }) == null && parseTvMessage({ stage: 'breakout', ticker: 'X' }) == null);
  // v28 replaced the VB break with RETEST: a v25–v27 alert's LEVEL / BREAK is unrecognised too.
  check('v28: rejects LEVEL and BREAK', parseTvMessage('LEVEL TANH 12.48 | level 12.59 | stop 11.8 | line month | candle 10 | bb 2 | tf 30S') == null
    && parseTvMessage('BREAK TANH 12.6 | level 12.59 | stop 11.8 | line month | candle 10 | bb 2 | break 1 | tf 30S') == null
    && parseTvMessage({ stage: 'break', ticker: 'TANH' }) == null);
}

console.log('PULLBACK setup (v10)');
{
  const pb = parseTvMessage('PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1');
  check('parses', pb?.stage === 'pullback' && pb.ticker === 'SAIQ' && pb.price === 6.2, JSON.stringify(pb));
  check('both lines', pb?.svwap === 6.16 && pb.spx_pct === 0.7 && pb.mvwap === 4.1 && pb.px_pct === 51.2, JSON.stringify(pb));
  check('line, touch, peak', pb?.line === 'session' && pb.touch === 2 && pb.peak_pct === 17, JSON.stringify(pb));
  check('context', pb?.day_gain === 336 && pb.vol_x === 0.6 && pb.run_pct === -9.6 && pb.tf === '1', JSON.stringify(pb));
  const br = parseTvMessage('BROKEN SAIQ 5.98 | sVWAP 6.15 (-2.8%) | mVWAP 4.1 (+45.9%) | line session | touch 2 | day high +336% | tf 1');
  check('BROKEN under the line', br?.stage === 'broken' && br.spx_pct === -2.8 && br.touch === 2 && br.peak_pct === null, JSON.stringify(br));
  const held = parseTvMessage('HELD VEEA 3.75 | sVWAP 3.9 (-3.8%) | mVWAP 3.41 (+10.0%) | line month | touch 1 | day high +98% | tf 2');
  check('HELD on the month line', held?.stage === 'held' && held.line === 'month' && held.px_pct === 10 && held.tf === '2', JSON.stringify(held));
  const both = parseTvMessage('PULLBACK NXL 7.01 | sVWAP 6.89 (+1.7%) | mVWAP 6.86 (+2.2%) | line both | touch 1 | peak +15% | day high +60% | tf 1');
  check('line both', both?.line === 'both' && both.touch === 1, JSON.stringify(both));
  const nan = parseTvMessage('PULLBACK X 1.00 | sVWAP 0.97 (+3.1%) | mVWAP NaN (NaN%) | line session | touch 1 | peak +22% | day high NaN% | tf 1');
  check('a NaN month line reads as null', nan?.mvwap === null && nan.px_pct === null && nan.svwap === 0.97 && nan.day_gain === null, JSON.stringify(nan));
  const js = parseTvMessage({ stage: 'pullback', ticker: 'SDEV', price: 6.31, svwap: 6.035, line: 'SESSION', touch: '1' });
  check('JSON body', js?.stage === 'pullback' && js.line === 'session' && js.touch === 1 && js.svwap === 6.035, JSON.stringify(js));

  const html = formatTvSetupAlert(pb!, 'NASDAQ:SAIQ', { change_pct: 340, grade: 'B+', float_m: 3.1 });
  check('Telegram: names the line', html.includes('<b>PULLBACK</b>') && html.includes('back near the session VWAP after the run — be ready'), html);
  check('Telegram: touch + run', html.includes('touch 2') && !html.includes('(first)') && html.includes('ran +17% above the line first'), html);
  check('Telegram: both levels, no basis', html.includes('sVWAP $6.16 (+0.7%)') && html.includes('mVWAP $4.10 (+51.2%)') && !html.includes('basis'), html);
  const first = formatTvSetupAlert(both!, 'NASDAQ:NXL', null);
  check('Telegram: first touch says so', first.includes('touch 1 (first)') && first.includes('session + month VWAP'), first);
  const brHtml = formatTvSetupAlert(br!, 'NASDAQ:SAIQ', null);
  check('Telegram: BROKEN', brHtml.includes('<b>BROKEN</b>') && brHtml.includes('closed under the session VWAP — setup broken') && !brHtml.includes('ran +'), brHtml);
  const heldHtml = formatTvSetupAlert(held!, 'NASDAQ:VEEA', null);
  check('Telegram: HELD', heldHtml.includes('<b>HELD</b>') && heldHtml.includes('held — ran +10% from the pullback'), heldHtml);

  const T0 = 1_790_000_000;
  const g = new TvSetupGate();
  check('session PULLBACK notifies', g.admit(pb!, T0) === 'notify');
  check('same line + tf again within 2 min is a duplicate', g.admit(pb!, T0 + 20) === 'drop');
  check('a PULLBACK on another line a minute later is its own announcement', g.admit({ ...pb!, line: 'month' }, T0 + 60) === 'notify');
  check('BROKEN is its own stage → stored quietly (2026-10-05)', g.admit(br!, T0 + 70) === 'quiet');
}

console.log('Line combos (v14)');
{
  const pb3 = parseTvMessage('PULLBACK MI 5.31 | sVWAP 4.67 (+13.7%) | mVWAP 4.65 (+14.2%) | yVWAP 5.2 (+2.1%) | line year | touch 1 | peak +27% | day high +600% | tf 1');
  check('PULLBACK on the year line', pb3?.stage === 'pullback' && pb3.line === 'year' && pb3.yvwap === 5.2 && pb3.ypx_pct === 2.1 && pb3.peak_pct === 27, JSON.stringify(pb3));
  const all3 = parseTvMessage('BROKEN X 1.00 | sVWAP 1.01 (-1.0%) | mVWAP 1.02 (-2.0%) | yVWAP 1.01 (-1.0%) | line session+month+year | touch 1 | tf 30S');
  check('three lines at once', all3?.line === 'session+month+year' && all3.tf === '30S', JSON.stringify(all3));
  const js = parseTvMessage({ stage: 'pullback', ticker: 'MI', line: 'YEAR+session' });
  check('JSON line normalised to script order', js?.line === 'session+year', JSON.stringify(js));
  check('an unknown line part is rejected', parseTvMessage({ stage: 'pullback', ticker: 'MI', line: 'session+week' })?.line === null);
  check('lineTokens: legacy both, combos, no line',
    JSON.stringify(lineTokens('pullback', 'both')) === '["session","month"]'
      && JSON.stringify(lineTokens('broken', 'session+month+year')) === '["session","month","year"]'
      && JSON.stringify(lineTokens('pullback', null)) === '[]' && JSON.stringify(lineTokens('cross', null)) === '["session"]');
  const yHtml = formatTvSetupAlert(pb3!, 'AMEX:MI', null);
  check('Telegram: year-line PULLBACK names the line, year level first',
    yHtml.includes('back near the year VWAP after the run') && yHtml.indexOf('yVWAP $5.20') < yHtml.indexOf('sVWAP $4.67'), yHtml);
  const allHtml = formatTvSetupAlert(all3!, 'X', null);
  check('Telegram: three-line BROKEN', allHtml.includes('closed under the session + month + year VWAP'), allHtml);
}

console.log('Gate — duplicates, other timeframes, flood');
{
  const T0 = 1_790_000_000;
  const sig = (over: Partial<TvSetupSignal> = {}): TvSetupSignal => ({
    stage: 'pullback', ticker: 'AIXI', price: 1.48, mvwap: 1.57, px_pct: -5.7, day_gain: 41, ah_gain: null, tf: '1',
    vol_x: null, run_pct: null, svwap: 1.45, spx_pct: 2.1, line: 'session', touch: 1, fails: 0, ...over,
  });
  const g = new TvSetupGate();
  check('first PULLBACK notifies', g.admit(sig(), T0) === 'notify');
  check('same PULLBACK + tf within 2 min is a duplicate', g.admit(sig(), T0 + 30) === 'drop');
  check('same PULLBACK on 30s within 5 min is logged only', g.admit(sig({ tf: '30S' }), T0 + 60) === 'log');
  check('another ticker is independent', g.admit(sig({ ticker: 'NXL' }), T0 + 95) === 'notify');
  check('PULLBACK again after the dup window (1m) is logged, not re-announced', g.admit(sig(), T0 + TV_SETUP.dup_sec + 10) === 'log');
  check('PULLBACK after the merge window announces again', g.admit(sig(), T0 + TV_SETUP.notify_merge_sec + 140) === 'notify');
  const flood = new TvSetupGate();
  let verdicts: string[] = [];
  for (let i = 0; i < TV_SETUP.max_per_min + 5; i++) verdicts.push(flood.admit(sig({ ticker: `T${i}` }), T0));
  check('flood guard trips after max_per_min', verdicts.slice(0, TV_SETUP.max_per_min).every((v) => v === 'notify') && verdicts.slice(TV_SETUP.max_per_min).every((v) => v === 'flood'));
  verdicts = [flood.admit(sig({ ticker: 'LATER' }), T0 + 61)];
  check('…and recovers a minute later', verdicts[0] === 'notify');
}

console.log('Gate — quiet stages (2026-10-05)');
{
  const T0 = 1_791_200_000;
  const sig = (over: Partial<TvSetupSignal> = {}): TvSetupSignal => ({
    stage: 'broken', ticker: 'RETO', price: 1.95, mvwap: 2.05, px_pct: -4.9, day_gain: 30, ah_gain: null,
    tf: '1', vol_x: null, run_pct: null, svwap: 2.0, spx_pct: -2.5, line: 'session', touch: 1, ...over,
  });
  check('quiet stages are BROKEN / HELD', JSON.stringify(TV_SETUP.quiet_stages) === '["broken","held"]');
  const g = new TvSetupGate();
  check('BROKEN is quiet', g.admit(sig(), T0) === 'quiet');
  check('…its 30s copy is logged as a copy', g.admit(sig({ tf: '30S' }), T0 + 40) === 'log');
  check('HELD is quiet', g.admit(sig({ stage: 'held', line: 'month' }), T0 + 100) === 'quiet');
  check('PULLBACK still announces', g.admit(sig({ stage: 'pullback' }), T0 + 200) === 'notify');
}

console.log('Gate — the 5-min PULLBACK limit counts per line (2026-10-05)');
{
  const T0 = 1_791_227_851;   // 2026-10-05 15:17:31 ET, MI's year-line PULLBACK
  const pb = (over: Partial<TvSetupSignal> = {}): TvSetupSignal => ({
    stage: 'pullback', ticker: 'MI', price: 5.86, mvwap: null, px_pct: null, day_gain: null, ah_gain: null,
    tf: '30S', vol_x: null, run_pct: null, line: 'year', touch: 6, ...over,
  });
  const g = new TvSetupGate();
  check('MI 15:17 year-line PULLBACK notifies', g.admit(pb(), T0) === 'notify');
  check('…its 1m copy is logged', g.admit(pb({ tf: '1' }), T0 + 31) === 'log');
  check('MI 15:21 BROKEN on the year line is quiet', g.admit(pb({ stage: 'broken', tf: '1' }), T0 + 214) === 'quiet');
  check('MI 15:21 session-line PULLBACK 3½ min later notifies (it was logged before)',
    g.admit(pb({ line: 'session', tf: '1', price: 5.61, touch: 3 }), T0 + 214) === 'notify');
  check('…and its 30s copy is logged', g.admit(pb({ line: 'session', price: 5.61, touch: 3 }), T0 + 214) === 'log');

  const a = new TvSetupGate();
  const apus = (over: Partial<TvSetupSignal>) => pb({ ticker: 'APUS', ...over });
  check('APUS 08:04 session+month PULLBACK notifies', a.admit(apus({ line: 'session+month', tf: '1' }), T0) === 'notify');
  check('…the 2m alert\'s session-only copy is the same level → logged', a.admit(apus({ line: 'session', tf: '2' }), T0) === 'log');
  check('…a month-line PULLBACK 4 min later is still that level → logged', a.admit(apus({ line: 'month', tf: '2' }), T0 + 240) === 'log');
  check('…the year line within those 5 min is a new level → notifies', a.admit(apus({ line: 'year', tf: '2' }), T0 + 250) === 'notify');
  check('…the month line again after the window notifies', a.admit(apus({ line: 'month', tf: '2' }), T0 + 600) === 'notify');
}

console.log('Gate — the ⚙ stage switches (2026-10-06)');
{
  const T0 = 1_791_276_000;   // 2026-10-06 04:40 ET
  const sig = (over: Partial<TvSetupSignal> = {}): TvSetupSignal => ({
    stage: 'pullback', ticker: 'NAUT', price: 2, mvwap: 2.1, px_pct: -4.8, day_gain: 25, ah_gain: null,
    tf: '1', vol_x: null, run_pct: null, svwap: 1.95, spx_pct: 2.6, line: 'session', touch: 1, fails: 0, ...over,
  });
  check('default switches: PULLBACK, CROSS, RETEST, EMA, BAND, (v47) TURN and (v48) POP and BACK on', JSON.stringify(DEFAULT_ANNOUNCED) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('parseStageList keeps known stages in menu order, drops the rest (v27: a saved go / ready / forming too)',
    JSON.stringify(parseStageList(['held', 'GO', 'bogus', 'pullback', 'ready', 7])) === '["pullback","held"]'
      && parseStageList('pullback') === null && JSON.stringify(parseStageList([])) === '[]');
  check('menu order lists the ten stages (v28: RETEST in BREAK\'s place; a saved "break" is dropped; v35 EMA; 11-16 BAND after it; v44: RSI, DIP, MACD and BASIS left, a saved one is dropped like a saved "lift"; v47: TURN after BAND; v48: POP and BACK after TURN)',
    JSON.stringify(TV_STAGE_ORDER) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","broken","held"]'
      && JSON.stringify(parseStageList(['pullback', 'cross', 'break'])) === '["pullback","cross"]'
      && JSON.stringify(parseStageList(['dip', 'lift', 'macd'])) === '[]'
      && JSON.stringify(parseStageList(['rsi', 'basis', 'band', 'ema'])) === '["ema","band"]');
  // The switches are stored as { announced, known } since 2026-11-13; before that as a plain list. A stage the saved
  // list didn't know takes the switch it follows (BAND ← EMA since 11-16), any other its default. v44: a saved RSI,
  // DIP, MACD or BASIS is dropped and switches nothing on or off.
  // v47: TURN follows no switch and is on by default, so every list saved before v47 (none of them knew it) reads back
  // with TURN on. The expectations below were the same lists without "turn" until v47.
  // v48: the same for POP and BACK, two switches that follow none: every list saved before v48 reads back with both on
  // (the expectations below were the same lists without "pop","back" until v48).
  // v57 / v59 / v60 / v64 / v65 / v68 / v72 / SQZ: TAP, LINE, BRK, JUMP, PULL, 2T, 2T by hand and SQZ the same: switches that follow none, on for every list here.
  const legacy = readStoredStages(['pullback', 'cross', 'rsi', 'ema']);
  check('v44: an old saved list (a plain array) with RSI in it → the RSI is dropped, the rest as saved; EMA on → BAND with it (v47: and TURN at its default, on; v48: POP and BACK too)',
    JSON.stringify(legacy) === '["pullback","cross","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]', JSON.stringify(legacy));
  check('…with EMA off → BAND off; an RSI alone, or an empty old list, leaves nothing on but (v47) the TURN and (v48) the POP and the BACK it never knew',
    JSON.stringify(readStoredStages(['pullback', 'cross', 'ema'])) === '["pullback","cross","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(['pullback', 'cross'])) === '["pullback","cross","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(['rsi'])) === '["turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]' && JSON.stringify(readStoredStages([])) === '["turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('a new saved list is read as saved: EMA on and BAND off stays so; BAND on alone',
    JSON.stringify(readStoredStages(storedStages(['pullback', 'ema']))) === '["pullback","ema"]'
      && JSON.stringify(readStoredStages(storedStages(['band']))) === '["band"]'
      && JSON.stringify(readStoredStages(storedStages(['ema', 'band']))) === '["ema","band"]'
      && JSON.stringify(readStoredStages(storedStages([]))) === '[]');
  check('…a stage the saved list didn\'t know takes the switch it follows (BAND ← EMA), any other its default (v47: TURN, on; v48: POP and BACK, on)',
    JSON.stringify(readStoredStages({ announced: ['ema'], known: ['pullback', 'cross', 'retest', 'rsi', 'ema', 'broken', 'held'] })) === '["ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ announced: ['rsi'], known: ['pullback', 'cross', 'retest', 'rsi', 'ema', 'broken', 'held'] })) === '["turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ announced: [], known: ['pullback'] })) === '["cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  // 2026-11-16: BAND got a switch; a list saved before starts it at the EMA's value (the saved DIP and MACD are dropped)
  const v42 = { known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'macd', 'ema', 'broken', 'held'], announced: ['pullback', 'dip', 'macd', 'ema'] };
  check('a list saved before 11-16 with EMA on → BAND on; with EMA off → BAND off (v47: TURN on either way; v48: POP and BACK too)',
    JSON.stringify(readStoredStages(v42)) === '["pullback","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...v42, announced: ['pullback', 'dip', 'macd'] })) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  // the operator's switches as saved on 11-13 (PULLBACK and DIP on), and under v38, which knew LIFT
  const saved = { known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'ema', 'broken', 'held'], announced: ['pullback', 'dip'] };
  const v38 = { known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'lift', 'ema', 'broken', 'held'], announced: ['pullback', 'dip', 'lift'] };
  check('…lists saved on 11-13 and under v38: the DIP, the RSI and the LIFT are dropped, PULLBACK stays, nothing else comes on but (v47) the TURN and (v48) the POP and the BACK',
    JSON.stringify(readStoredStages(saved)) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...saved, announced: ['pullback', 'rsi'] })) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(v38)) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...v38, announced: ['pullback', 'lift', 'ema'] })) === '["pullback","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  // the operator's switches as saved on 2026-11-22, before v44: every stage v44 kept is in `known`, so none of those changes;
  // v47's TURN is not, so it comes on (its default), and v48's POP and BACK likewise
  const today = { known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'macd', 'ema', 'band', 'basis', 'broken', 'held'], announced: ['pullback', 'band'] };
  check('v44: the operator\'s saved switches (PULLBACK and BAND on, the list knowing all eleven stages) read back as PULLBACK, BAND (v47: and TURN; v48: and POP, BACK)',
    JSON.stringify(readStoredStages(today)) === '["pullback","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]', JSON.stringify(readStoredStages(today)));
  check('…with a removed stage switched on there too, the same; with EMA on and BAND off, BAND stays off',
    JSON.stringify(readStoredStages({ ...today, announced: ['pullback', 'rsi', 'dip', 'macd', 'band', 'basis'] })) === '["pullback","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...today, announced: ['ema', 'basis'] })) === '["ema","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('…stored as { announced, known }; anything else is no list',
    JSON.stringify(storedStages(['band'])) === `{"announced":["band"],"known":${JSON.stringify(TV_STAGE_ORDER)}}`
      && readStoredStages('pullback') === null && readStoredStages({ announced: ['ema'] }) === null && readStoredStages(null) === null);
  const g = new TvSetupGate();
  g.setAnnounced(['cross']);
  check('PULLBACK switched off → quiet', g.admit(sig(), T0) === 'quiet' && !g.announces('pullback'));
  g.setAnnounced(['pullback', 'held']);
  check('PULLBACK back on → the next one (another line) notifies', g.admit(sig({ line: 'month' }), T0 + 60) === 'notify');
  check('HELD switched on → announces', g.admit(sig({ stage: 'held' }), T0 + 2100) === 'notify');
  check('BROKEN still off → quiet', g.admit(sig({ stage: 'broken' }), T0 + 2200) === 'quiet');
  check('announcedStages() reports menu order', JSON.stringify(g.announcedStages()) === '["pullback","held"]');
  g.setAnnounced([]);
  check('everything off → every first copy is quiet', g.admit(sig({ line: 'year' }), T0 + 2300) === 'quiet');
}

console.log('PULLBACK cap moved to the server (v16, 2026-10-10)');
{
  const msg = 'PULLBACK WFF 3.53 | sVWAP 3.12 (+13.1%) | mVWAP 3.11 (+13.5%) | yVWAP 3.39 (+4.1%) | line year | touch 4 | fails 2 | peak +45% | day high +120% | tf 30S';
  const w = parseTvMessage(msg);
  check('parses fails', w?.fails === 2 && w.touch === 4 && w.line === 'year' && w.peak_pct === 45, JSON.stringify(w));
  check('JSON fails', parseTvMessage({ stage: 'pullback', ticker: 'WFF', line: 'year', touch: 4, fails: 2 })?.fails === 2);
  const old = parseTvMessage('PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | tf 1');
  check('a v10–v15 message has no fails', old?.fails === null, JSON.stringify(old));
  check('past the cap: PULLBACK with 2 failed before', pastCap(w!) && !pastCap({ ...w!, fails: 1 }) && !pastCap(old!)
    && !pastCap({ ...w!, stage: 'broken' }), JSON.stringify(TV_SETUP));
  check('cap defaults: 2 failures, B+ exemption', TV_SETUP.pb_cap === 2 && TV_SETUP.pb_cap_exempt === 'B+');
  check('gradeAtLeast follows the ladder', gradeAtLeast('A+', 'B+') && gradeAtLeast('B+', 'B+') && !gradeAtLeast('B', 'B+')
    && !gradeAtLeast(null, 'B+') && !gradeAtLeast('?', 'B+'));

  const T0 = 1_791_563_700;   // 2026-10-09 12:35 ET
  const g = new TvSetupGate();
  check('past the cap, not exempt → quiet (stored, no ping)', g.admit(w!, T0) === 'quiet');
  check('…its 1m copy is logged', g.admit({ ...w!, tf: '1' }, T0 + 30) === 'log');
  const g2 = new TvSetupGate();
  check('past the cap, B+ on Momentum → announces', g2.admit(w!, T0, true) === 'notify');
  const g3 = new TvSetupGate();
  check('1 failed before → announces as before', g3.admit({ ...w!, fails: 1 }, T0) === 'notify');
  check('a pre-v16 message (no fails) is never capped here', new TvSetupGate().admit(old!, T0) === 'notify');
  check('BROKEN/HELD keep their stage switch', new TvSetupGate().admit({ ...w!, stage: 'broken' }, T0) === 'quiet');

  const ex = formatTvSetupAlert(w!, 'NASDAQ:WFF', { change_pct: 110, grade: 'A-', float_m: 2.1 });
  check('Telegram: says why a capped pullback was sent', ex.includes('touch 4') && ex.includes('2 failed before — past the cap, sent for grade A-'), ex);
  const one = formatTvSetupAlert({ ...w!, fails: 1 }, 'NASDAQ:WFF', null);
  check('Telegram: 1 failed before', one.includes('1 failed before') && !one.includes('past the cap'), one);
  const zero = formatTvSetupAlert({ ...w!, fails: 0, touch: 1 }, 'NASDAQ:WFF', null);
  check('Telegram: no failures, no mention', !zero.includes('failed before'), zero);
}

console.log('Telegram format');
{
  const html = formatTvSetupAlert(
    { stage: 'pullback', ticker: 'AIXI', price: 1.48, mvwap: 1.57, px_pct: -5.7, day_gain: 41, ah_gain: 34, tf: '1',
      vol_x: null, run_pct: null, svwap: 1.45, spx_pct: 2.1, line: 'session', touch: 1, fails: 0 },
    'NASDAQ:AIXI',
    { change_pct: 21.8, grade: 'B+', float_m: 3.2 },
  );
  check('headline', html.includes('<b>PULLBACK</b>') && html.includes('<b>AIXI</b>') && html.includes('$1.48'), html);
  check('levels line', html.includes('sVWAP $1.45 (+2.1%)') && html.includes('mVWAP $1.57 (-5.7%)'), html);
  check('context line', html.includes('day high +41%') && html.includes('now +21.8%') && html.includes('grade B+') && html.includes('tf 1'), html);
  check('on Momentum → ⭐ priority line', html.startsWith('⭐ ') && html.includes('⭐ <b>on Momentum</b> · grade B+'), html);
  check('chart link is exchange-qualified', html.includes('symbol=NASDAQ%3AAIXI'), html);
  check('after-hours gain shown', html.includes('after hours +34%'), html);
  const bare = formatTvSetupAlert({ stage: 'held', ticker: 'NXL', price: null, mvwap: null, px_pct: null, day_gain: null, ah_gain: null, tf: null, vol_x: null, run_pct: null }, 'NXL', null);
  check('off Momentum → no star, says so', !bare.includes('⭐') && bare.includes('not on our Momentum list'), bare);
  check('a bare message renders without levels', bare.includes('<b>HELD</b>') && !bare.includes('VWAP $') && !bare.includes('undefined') && !bare.includes('null'), bare);
}

console.log('VWAP + BB cross (v21, 2026-10-20)');
{
  const msg = 'CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S';
  const x = parseTvMessage(msg);
  check('CROSS parses', x?.stage === 'cross' && x.ticker === 'AIXI' && x.price === 2.61, JSON.stringify(x));
  check('…session VWAP and the band', x?.svwap === 2.47 && x.spx_pct === 5.7 && x.upper === 2.58 && x.upper_pct === 1.2, JSON.stringify(x));
  check('…candle open, timeframes, count', x?.candle_open === 2.5 && x.candle_tf === '5' && x.bb_tf === '2' && x.cross_n === 1, JSON.stringify(x));
  check('…day high, volume, alert timeframe', x?.day_gain === 25 && x.vol_x === 1.8 && x.tf === '30S', JSON.stringify(x));
  check('…a v21 message: no line (= the session line), no month VWAP', x?.line === null && x.mvwap === null
    && JSON.stringify(lineTokens('cross', null)) === '["session"]', JSON.stringify(x));
  const hour = parseTvMessage('CROSS WORX 3.9 | sVWAP 3.7 (+5.4%) | upper 3.85 (+1.3%) | open 3.62 | candle 60 | bb 45 | cross 2 | day high +6% | ah +3% | tf 30S');
  check('1h candles on a 45m band', hour?.candle_tf === '60' && hour.bb_tf === '45' && hour.cross_n === 2 && hour.ah_gain === 3, JSON.stringify(hour));
  check('a 30s band reads as "30S"', parseTvMessage('CROSS X 1.0 | candle 1 | bb 30s | cross 1 | tf 30S')?.bb_tf === '30S');
  // Field names a ticker could spell must not be read off the ticker (BlackBerry, Opendoor).
  const bb = parseTvMessage('CROSS BB 4.52 | sVWAP 4.4 (+2.7%) | upper 4.5 (+0.4%) | open 4.38 | candle 5 | bb 2 | cross 1 | tf 30S');
  check('ticker BB is not the band timeframe', bb?.ticker === 'BB' && bb.bb_tf === '2' && bb.price === 4.52, JSON.stringify(bb));
  const op = parseTvMessage('CROSS OPEN 2.31 | sVWAP 2.2 (+5.0%) | upper 2.3 (+0.4%) | open 2.18 | candle 5 | bb 2 | cross 3 | tf 30S');
  check('ticker OPEN is not the candle open', op?.ticker === 'OPEN' && op.candle_open === 2.18 && op.cross_n === 3, JSON.stringify(op));
  check('JSON cross', parseTvMessage({ stage: 'cross', ticker: 'NWGL', price: 0.15, candle_tf: '5', bb_tf: 2, cross_n: 1 })?.bb_tf === '2');
  check('CROSS is in the ⚙ menu and on by default', TV_STAGE_ORDER.includes('cross') && DEFAULT_ANNOUNCED.includes('cross'));

  const T0 = 1_792_166_400;   // 2026-10-16 11:20 ET
  const g = new TvSetupGate();
  check('CROSS announces', g.admit(x!, T0) === 'notify');
  check('…a re-delivery within 20 s is dropped', g.admit(x!, T0 + 10) === 'drop');
  // The 30s alert alone sends it: the next candle's cross a minute later is a new event,
  // not a copy to merge (PULLBACK merges for 5 min).
  const second = parseTvMessage(msg.replace('cross 1', 'cross 2'))!;
  check('…the next candle\'s cross 60 s later announces too', g.admit(second, T0 + 60) === 'notify');
  check(`past the cap (cross ${TV_SETUP.vb_cap + 1}) → quiet`,
    pastCap(parseTvMessage(msg.replace('cross 1', `cross ${TV_SETUP.vb_cap + 1}`))!)
      && g.admit(parseTvMessage(msg.replace('cross 1', `cross ${TV_SETUP.vb_cap + 1}`))!, T0 + 400) === 'quiet');
  check(`…cross ${TV_SETUP.vb_cap} still announces`, g.admit(parseTvMessage(msg.replace('cross 1', `cross ${TV_SETUP.vb_cap}`))!, T0 + 800) === 'notify');
  check('…a CROSS without a count (JSON) is never capped', !pastCap({ ...x!, cross_n: null }));
  const off = new TvSetupGate();
  off.setAnnounced(['pullback']);
  check('switched off in ⚙ → quiet', off.admit(x!, T0) === 'quiet');
  check('…PULLBACK unaffected', off.admit(parseTvMessage('PULLBACK AIXI 2.5 | sVWAP 2.47 (+1.2%) | line session | touch 1 | fails 0 | tf 1')!, T0 + 30, false, true) === 'notify');
  check('off Momentum → quiet (vb_momentum_only, 2026-10-20)', TV_SETUP.vb_momentum_only && new TvSetupGate().admit(x!, T0, false, false) === 'quiet');
  check('…on Momentum → announces', new TvSetupGate().admit(x!, T0, false, true) === 'notify');
  check(`…off Momentum but day high ≥ +${TV_SETUP.vb_fresh_gain}% → announces (a runner the screen hasn't caught yet, 2026-10-21)`,
    new TvSetupGate().admit({ ...x!, day_gain: TV_SETUP.vb_fresh_gain }, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...x!, day_gain: 264 }, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...x!, day_gain: TV_SETUP.vb_fresh_gain - 1 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...x!, day_gain: null }, T0, false, false) === 'quiet');
  check('…a fresh runner past the cap stays quiet', new TvSetupGate().admit({ ...x!, day_gain: 264, cross_n: TV_SETUP.vb_cap + 1 }, T0, false, false) === 'quiet');
  check('…off-list quiet doesn\'t use up the line: the same ticker on Momentum a candle later announces',
    (() => { const q = new TvSetupGate(); return q.admit(x!, T0, false, false) === 'quiet' && q.admit(second, T0 + 300, false, true) === 'notify'; })());

  const html = formatTvSetupAlert(x!, 'NASDAQ:AIXI', { change_pct: 24.1, grade: 'A', float_m: 5.3 });
  check('Telegram: headline', html.includes('⏫ <b>CROSS</b>') && html.includes('<b>AIXI</b>') && html.includes('$2.61'), html);
  check('Telegram: names both timeframes', html.includes('the 5m candle crossed over the session VWAP and the 2m BB upper band'), html);
  check('Telegram: count, open and levels', html.includes('cross 1 today (first)') && html.includes('opened $2.50')
    && html.includes('sVWAP $2.47 (+5.7%)') && html.includes('2m BB upper $2.58 (+1.2%)'), html);
  check('Telegram: Momentum, context, links', html.includes('⭐ <b>on Momentum</b> · grade A') && html.includes('day high +25%')
    && html.includes('volume 1.8× its last 20 candles') && html.includes('tf 30S') && html.includes('symbol=NASDAQ%3AAIXI'), html);
  const capHtml = formatTvSetupAlert(parseTvMessage('CROSS WORX 3.9 | candle 60 | bb 45 | cross 4 | tf 30S')!, 'NASDAQ:WORX', null);
  check('Telegram: 1h / 45m, past the cap, off Momentum', capHtml.includes('the 1h candle') && capHtml.includes('the 45m BB upper band')
    && capHtml.includes('cross 4 today — past the cap') && capHtml.includes('not on our Momentum list') && !capHtml.includes('null'), capHtml);

  // v22: the month and year lines, each with its own state; lines crossing on one bar are one message.
  const both = parseTvMessage('CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | mVWAP 2.55 (+2.4%) | yVWAP 3.1 (-15.8%) | upper 2.58 (+1.2%) | open 2.5 | line session+month | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S');
  check('v22 parses the line and all three VWAPs', both?.line === 'session+month' && both.svwap === 2.47 && both.mvwap === 2.55 && both.px_pct === 2.4
    && both.yvwap === 3.1 && both.ypx_pct === -15.8 && JSON.stringify(lineTokens('cross', both.line)) === '["session","month"]', JSON.stringify(both));
  const yr = parseTvMessage('CROSS MI 5.31 | sVWAP 4.67 (+13.7%) | mVWAP 4.65 (+14.2%) | yVWAP 5.2 (+2.1%) | upper 5.25 (+1.1%) | open 5.12 | line year | candle 5 | bb 2 | cross 1 | tf 30S');
  check('…a year-line cross', yr?.line === 'year' && JSON.stringify(lineTokens('cross', yr.line)) === '["year"]', JSON.stringify(yr));
  const gl = new TvSetupGate();
  const month1 = parseTvMessage('CROSS MI 5.31 | mVWAP 5.2 (+2.1%) | upper 5.25 (+1.1%) | line month | candle 5 | bb 2 | cross 1 | tf 30S')!;
  check('lines are separate events: a session cross, then a month cross 30 s later, both announce',
    gl.admit(parseTvMessage('CROSS MI 5.3 | sVWAP 5.1 (+3.9%) | upper 5.25 (+1.0%) | line session | candle 5 | bb 2 | cross 1 | tf 30S')!, T0) === 'notify'
      && gl.admit(month1, T0 + 30) === 'notify');
  check('…a re-delivery of the month cross drops', gl.admit(month1, T0 + 35) === 'drop');
  const yHtml = formatTvSetupAlert(yr!, 'NASDAQ:MI', null);
  check('Telegram: names the year line and lists it first', yHtml.includes('crossed over the year VWAP and the 2m BB upper band')
    && yHtml.indexOf('yVWAP $5.20 (+2.1%)') < yHtml.indexOf('2m BB upper $') && yHtml.indexOf('2m BB upper $') < yHtml.indexOf('sVWAP $4.67'), yHtml);
  check('Telegram: two lines', formatTvSetupAlert(both!, 'NASDAQ:AIXI', null).includes('crossed over the session + month VWAP'));
}

console.log('VB retest (v28, 2026-10-29)');
{
  const msg = 'RETEST AIOK 17.28 | stop 17.09 | sVWAP 17.1 (+1.1%) | mVWAP 14.2 (+21.7%) | line session | candle 5 | bb 45S | retest 1 | day high +46% | vwap 30s | tf 30S';
  const r = parseTvMessage(msg);
  check('RETEST parses', r?.stage === 'retest' && r.ticker === 'AIOK' && r.price === 17.28 && r.stop === 17.09 && r.retest_n === 1
    && r.line === 'session' && r.candle_tf === '5' && r.bb_tf === '45S' && r.day_gain === 46 && r.tf === '30S', JSON.stringify(r));
  check('…the lines and the VWAP source', r?.svwap === 17.1 && r.spx_pct === 1.1 && r.mvwap === 14.2 && r.vwap_src === '30s', JSON.stringify(r));
  check('…"vwap chart", and a message without it (before v28) is null',
    parseTvMessage(msg.replace('vwap 30s', 'vwap chart'))?.vwap_src === 'chart'
      && parseTvMessage('CROSS X 1.0 | sVWAP 0.98 (+2.0%) | candle 5 | bb 2 | cross 1 | tf 30S')?.vwap_src === null);
  check('…the sVWAP / mVWAP labels are not read as the source', parseTvMessage('PULLBACK X 1.0 | sVWAP 0.98 (+2.0%) | line session | touch 1 | tf 1')?.vwap_src === null);
  check('…JSON retest', parseTvMessage({ stage: 'retest', ticker: 'AIOK', stop: 17.09, retest: 2, vwap: 'chart' })?.retest_n === 2);
  check('…a CROSS has no retest count, a RETEST no cross count', parseTvMessage('CROSS X 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')?.retest_n === null && r?.cross_n === null);
  check('…without a line it is the session line', JSON.stringify(lineTokens('retest', null)) === '["session"]');
  const T0 = 1_792_166_400;
  const g = new TvSetupGate();
  check('RETEST on Momentum announces', g.admit(r!, T0, false, true) === 'notify');
  check('…a re-delivery within 20 s drops', g.admit(r!, T0 + 5, false, true) === 'drop');
  check('…off Momentum: quiet under +30%, announced at +46% (fresh runner)',
    new TvSetupGate().admit({ ...r!, day_gain: 20 }, T0, false, false) === 'quiet' && new TvSetupGate().admit(r!, T0, false, false) === 'notify');
  check(`…past the cap (retest ${TV_SETUP.vb_cap + 1}) quiet`, pastCap({ ...r!, retest_n: TV_SETUP.vb_cap + 1 })
    && new TvSetupGate().admit({ ...r!, retest_n: TV_SETUP.vb_cap + 1 }, T0, false, true) === 'quiet');
  const off = new TvSetupGate();
  off.setAnnounced(['pullback', 'cross']);
  check('…its own ⚙ switch (a list saved before v28 → quiet until ticked)', off.admit(r!, T0, false, true) === 'quiet');
  const html = formatTvSetupAlert(r!, 'NASDAQ:AIOK', { change_pct: 46, grade: 'A', float_m: 1.2 });
  check('Telegram: RETEST headline and what happened', html.includes('🔁 <b>RETEST</b>') && html.includes('<b>AIOK</b>') && html.includes('$17.28')
    && html.includes('back at the session VWAP after the 5m VB candle (45s BB) and bounced'), html);
  check('Telegram: stop, count, levels, Momentum', html.includes('stop $17.09 (-1.1%, under the pullback low)') && html.includes('retest 1 today (first)')
    && html.includes('sVWAP $17.10 (+1.1%)') && html.includes('⭐ <b>on Momentum</b>') && !html.includes('null') && !html.includes('undefined'), html);
}

// v39 removed the script's three extra VB lanes (v29: 1h / 4h / 1D on month + year). The VB's one
// candle timeframe is still an input, so a longer one still parses; off Momentum it now follows
// the same rule as any other VB (v29–v38 announced 60m+ candles there, `vb_long_min`).
console.log('VB on a longer candle (the v29 lanes were removed in v39)');
{
  const h1 = parseTvMessage('CROSS AIOK 18.2 | mVWAP 17.6 (+3.4%) | yVWAP 15.1 (+20.5%) | upper 18.1 (+0.6%) | open 17.5 | line month+year | candle 60 | bb 10 | cross 1 | day high +46% | vwap 30s | tf 30S');
  check('a 1h-candle CROSS parses', h1?.stage === 'cross' && h1.candle_tf === '60' && h1.bb_tf === '10' && h1.line === 'month+year', JSON.stringify(h1));
  const d1 = parseTvMessage('CROSS AIOK 18.2 | mVWAP 17.6 (+3.4%) | upper 18.0 (+1.1%) | open 17.4 | line month | candle 1D | bb 60 | cross 1 | vwap 30s | tf 30S');
  check('…a daily candle ("1D"), and a bare "D" reads as "1D"', d1?.candle_tf === '1D' && d1.bb_tf === '60'
    && parseTvMessage('CROSS X 1.0 | candle D | bb 60 | cross 1 | tf 30S')?.candle_tf === '1D'
    && parseTvMessage({ stage: 'cross', ticker: 'X', candle_tf: 'd' })?.candle_tf === '1D', JSON.stringify(d1));
  check('tfMinutes', tfMinutes('5') === 5 && tfMinutes('240') === 240 && tfMinutes('1D') === 1440 && tfMinutes('30S') === 0.5
    && tfMinutes('1W') === 10080 && tfMinutes(null) === null && tfMinutes('x') === null);
  const T0 = 1_792_166_400;
  check('v39: off Momentum a 1h or daily candle is quiet like a 5m one (under +30%); the long-candle exception is gone',
    new TvSetupGate().admit({ ...h1!, day_gain: 8 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...d1!, day_gain: 3 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...h1!, candle_tf: '5', bb_tf: '45S', day_gain: 8 }, T0, false, false) === 'quiet'
      && !('vb_long_min' in TV_SETUP));
  check('…on Momentum, or with a day high of +30% or more, it announces', new TvSetupGate().admit({ ...h1!, day_gain: 8 }, T0, false, true) === 'notify'
    && new TvSetupGate().admit(h1!, T0, false, false) === 'notify');
  check('…the cap applies', new TvSetupGate().admit({ ...h1!, cross_n: TV_SETUP.vb_cap + 1 }, T0, false, true) === 'quiet');
  const r1 = parseTvMessage('RETEST AIOK 17.7 | stop 17.5 | mVWAP 17.6 (+0.6%) | line month | candle 240 | bb 30 | retest 1 | vwap 30s | tf 30S');
  check('…a 4h-candle RETEST off Momentum is quiet too', new TvSetupGate().admit(r1!, T0, false, false) === 'quiet', JSON.stringify(r1));
  const g = new TvSetupGate();
  check('a changed VB candle is another event (the candle is in the key)',
    g.admit(h1!, T0, false, true) === 'notify' && g.admit({ ...h1!, candle_tf: '240', bb_tf: '30' }, T0, false, true) === 'notify'
      && g.admit(h1!, T0 + 5, false, true) === 'drop');
  const html = formatTvSetupAlert(d1!, 'NASDAQ:AIOK', null);
  check('Telegram: a daily candle', html.includes('the 1D candle crossed over the month VWAP and the 1h BB upper band') && !html.includes('null'), html);
}

// v44 (operator, 2026-11-22) removed four stages from the script, the server and the dashboard: the RSI cross (v32), its
// DIP (v34), the MACD cross after a DIP (v39) and the BASIS cross (v42). A message of theirs — from an alert not recreated
// yet — is no longer read, so the webhook answers 400 and nothing is stored or announced. The EMA cross and the BAND
// cross, whose messages share the BASIS cross's "EMA" head word, are read as before.
console.log('Removed in v44 (2026-11-22): the RSI cross, its DIP, the MACD cross after a DIP, the BASIS cross');
{
  const rsiMsg = 'RSI XTND 1.07 | rsi 720 29.2 ma 27.0 | rsi 180 41.2 ma 30.7 | low 22.1 | candle 360 | tf 30S';
  const dipMsg = 'DIP OMH 8.09 | rsi 15 31.4 ma 31.3 | low 30.9 | stop 7.89 | dip 1 | since 8 | candle 15 | tf 30S';
  const macdMsg = 'MACD KRMN 38.12 | macd 5 12 26 | base 37.53 | stop 37.2 | dip 1 | after 200m | candle 10 | tf 30S';
  const basisMsg = 'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | basis 8.03 (+0.7%) | bb 45S | len 10 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S';
  check('v44: an RSI message is no longer read', parseTvMessage(rsiMsg) === null
    && parseTvMessage('RSI DKI 74.5 | rsi 720 31.0 ma 30.1 | low 22.4 | candle 360 | late | tf 30S') === null
    && parseTvMessage('RSI NCPL 1.26 | rsi 30 28.4 ma 26.9 | low 24.1 | candle 30 | tf 30S') === null);
  check('v44: a DIP message is no longer read', parseTvMessage(dipMsg) === null
    && parseTvMessage('DIP OMH 0.4412 | rsi 30 28.0 ma 33.5 | low 26.1 | stop 0.4299 | dip 2 | since 11 | candle 30 | late | tf 30S') === null);
  check('v44: a MACD message is no longer read', parseTvMessage(macdMsg) === null
    && parseTvMessage('MACD AKAN 0.6921 | macd 15 8 21 | base 0.686 | stop 0.6612 | dip 2 | after 1575m | candle 15 | late | tf 30S') === null);
  check('v44: an "EMA …" message about the basis (`| basis … | bb … | len …` in the EMA\'s place) is no longer read', parseTvMessage(basisMsg) === null
    && parseTvMessage('EMA NCPL 0.4412 | sVWAP 0.4391 (+.5%) | mVWAP 0.41 (+7.6%) | basis 0.4401 (+.2%) | bb 2 | len 1 | line session+month | candle 5 | cross 0 | under 3 | flips 4 | weak | late | vwap chart | tf 30S') === null
    && parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | basis 8.03 (+0.7%) | bb 1 | len 10 | line session | candle 1 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S') === null);
  check('…it is rejected, not read as a BAND cross for its `| bb` or as an EMA cross (without the "(…%)", lower-case, without the band too)',
    parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | basis 8.03 | bb 45S | len 10 | line session | candle 3 | cross 1 | tf 30S') === null
      && parseTvMessage(basisMsg.toLowerCase()) === null
      && parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | basis 8.03 (+0.7%) | line session | candle 3 | cross 1 | tf 30S') === null);
  check('v44: a JSON body naming a removed stage is rejected', parseTvMessage({ stage: 'rsi', ticker: 'XTND', rsi_tf: '720', rsi: 29.2, rsi_ma: 27, low: 22.1, candle: '360' }) === null
    && parseTvMessage({ stage: 'dip', ticker: 'OMH', rsi_tf: '15', rsi: 31.4, rsi_ma: 31.3, low: 30.9, stop: 7.89, dip: 2, since: 8, candle: '15' }) === null
    && parseTvMessage({ stage: 'macd', ticker: 'KRMN', macd_tf: '5', macd_fast: 12, macd_slow: 26, base: 37.53, after: 200, stop: 37.2 }) === null
    && parseTvMessage({ stage: 'basis', ticker: 'OMH', basis: 8.03, bb: '1', len: 10 }) === null
    && parseTvMessage('{"stage":"MACD","ticker":"KRMN","price":38.12}') === null);
  check('…and a JSON "ema" body that names a basis and no EMA', parseTvMessage({ stage: 'ema', ticker: 'OMH', basis: 8.03, bb: '45S', len: 10, candle: '3' }) === null
    && parseTvMessage({ stage: 'ema', ticker: 'OMH', basis: 8.03, bb_len: 20 }) === null
    && parseTvMessage('{"stage":"ema","ticker":"OMH","basis":8.03,"bb":"1"}') === null);
  // v38's LIFT was removed in v39 with the script's level: its messages are rejected (400) like these.
  check('v39: a LIFT message is no longer read', parseTvMessage('LIFT KRMN 40.55 | lift 40.53 | base 37.53 | up 8 | stop 37.2 | dip 1 | after 290m | by touch | candle 10 | tf 30S') === null
    && parseTvMessage({ stage: 'lift', ticker: 'KRMN', lift: 40.53, base: 37.53 }) === null);

  // The two crosses that keep the "EMA" head word parse as before.
  const ema = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S');
  const band = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 45S | mid 8.02 (+0.9%) | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S');
  check('v44: an EMA message with `| ema …` still parses as an EMA cross', ema?.stage === 'ema' && ema.ticker === 'OMH' && ema.price === 8.09 && ema.ema_len === 9
    && ema.ema === 8.03 && ema.svwap === 8.01 && ema.spx_pct === 1 && ema.line === 'session' && ema.candle_tf === '3' && ema.cross_n === 1 && ema.under_n === 12
    && ema.flips_n === 1 && ema.weak === false && ema.late === false && ema.day_gain === 25 && ema.vwap_src === '30s' && ema.tf === '30S'
    && ema.upper === null && ema.bb_tf === null && ema.bb_mid === null, JSON.stringify(ema));
  check('v44: a BAND message (`| upper … | bb … | mid …`) still parses as a BAND cross', band?.stage === 'band' && band.ticker === 'OMH' && band.price === 8.09
    && band.upper === 8.13 && band.upper_pct === -0.5 && band.bb_tf === '45S' && band.bb_mid === 8.02 && band.bb_mid_pct === 0.9 && band.ema === null
    && band.ema_len === null && band.svwap === 8.01 && band.line === 'session' && band.candle_tf === '3' && band.cross_n === 1 && band.under_n === 12
    && band.flips_n === 1 && band.weak === false && band.day_gain === 25 && band.tf === '30S' && emaByBand(band), JSON.stringify(band));
  check('…and their Telegram headlines read EMA and BAND', formatTvSetupAlert(ema!, 'NASDAQ:OMH', null).includes('〽️ <b>EMA</b>')
    && formatTvSetupAlert(ema!, 'NASDAQ:OMH', null).includes('the 3m EMA 9 crossed above the session VWAP (at the 3m close)')
    && formatTvSetupAlert(band!, 'NASDAQ:OMH', null).includes('〽️ <b>BAND</b>')
    && formatTvSetupAlert(band!, 'NASDAQ:OMH', null).includes('the 45s BB upper band crossed above the session VWAP (at the 3m close)')
    && !formatTvSetupAlert(band!, 'NASDAQ:OMH', null).toLowerCase().includes('basis'));
  const removedFields = ['rsi_tf', 'rsi', 'rsi_ma', 'rsi2_tf', 'rsi2', 'rsi2_ma', 'rsi_low', 'dip_n', 'macd_tf', 'macd_fast', 'macd_slow', 'dip_px', 'after_min',
    'basis', 'basis_pct', 'bb_len'];
  const pbSig = parseTvMessage('PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1');
  check('v44: no signal carries a removed stage\'s field (the RSI\'s, the DIP\'s, the MACD\'s, the basis\'s)',
    [ema, band, pbSig, parseTvMessage({ stage: 'band', ticker: 'OMH', upper: 8.13, bb: '30S', basis: 8.03, len: 10, rsi: 30, macd_tf: '5', dip: 1 })]
      .every((s) => s != null && removedFields.every((k) => !(k in s))), JSON.stringify(band));
  check('…nor does a stored row\'s field set', !('basis' in emaFields(band!)) && !('bb_len' in emaFields(band!)) && !('basis' in emaFields(ema!))
    && emaFields(band!).upper === 8.13 && emaFields(band!).bb_mid_pct === 0.9 && emaFields(ema!).ema === 8.03);
  check('v44: RSI, DIP, MACD and BASIS as tickers still parse as tickers',
    parseTvMessage('PULLBACK RSI 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'RSI'
      && parseTvMessage('PULLBACK DIP 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'DIP'
      && parseTvMessage('PULLBACK MACD 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'MACD'
      && parseTvMessage('CROSS BASIS 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')?.ticker === 'BASIS'
      && parseTvMessage('CROSS BASIS 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')?.stage === 'cross');
  check('v44: emaLineStage has no stage for the basis shape (a basis and no EMA); EMA and BAND as before',
    emaLineStage({ stage: 'ema', bb_tf: '1', basis: 8.03 }) === null && emaLineStage({ stage: 'ema', basis: 8.03 }) === null
      && emaLineStage({ stage: 'ema', ema: 8.03 }) === 'ema' && emaLineStage({ stage: 'ema', bb_tf: '45S' }) === 'band'
      && emaLineStage({ stage: 'ema' }) === 'ema');
  check('v44: the stage lists carry the eight kept stages only (and v47\'s TURN, the ninth, and v48\'s POP and BACK)', JSON.stringify(Object.keys(TV_STAGE_LABEL).sort()) === '["back","band","bounce","brk","broken","cross","ema","held","jump","line","pop","pull","pullback","retest","sqz","t2","t2h","tap","turn"]'   // v68: 2T; v72: t2h; SQZ
    && JSON.stringify(TV_STAGE_ORDER) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","broken","held"]'
    && JSON.stringify([...EMA_STAGES]) === '["ema","bounce","band"]' && JSON.stringify([...LINE_CROSS_STAGES]) === '["ema","band"]');
  check('v44: the module no longer exports the removed stages\' helpers',
    ['RSI_STAGES', 'rsiFields', 'emaByBasis', 'EMA_BASIS_LABEL', 'fmtMinutes'].every((name) => !(name in tvSetups))
      && 'emaByBand' in tvSetups && 'EMA_BAND_LABEL' in tvSetups && 'emaFields' in tvSetups && 'vbFields' in tvSetups);
  const g = new TvSetupGate();
  check('v44: the default switches and a gate\'s announced stages name no removed stage',
    JSON.stringify(g.announcedStages()) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && [...DEFAULT_ANNOUNCED, ...TV_STAGE_ORDER].every((s) => !['rsi', 'dip', 'macd', 'basis', 'lift'].includes(s)));
}

console.log('EMA cross over VWAP (v35, 2026-11-13)');
{
  const T0 = 1_794_570_000;
  const msg = 'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | mVWAP 7.5 (+7.9%) | ema 9 8.03 | line session | candle 3 | cross 1 | day high +25% | vwap 30s | tf 30S';
  const e = parseTvMessage(msg);
  check('EMA parses', e?.stage === 'ema' && e.ticker === 'OMH' && e.price === 8.09 && e.svwap === 8.01 && e.spx_pct === 1 && e.mvwap === 7.5
    && e.px_pct === 7.9 && e.ema_len === 9 && e.ema === 8.03 && e.line === 'session' && e.candle_tf === '3' && e.cross_n === 1 && e.day_gain === 25
    && e.vwap_src === '30s' && e.tf === '30S' && e.late === false, JSON.stringify(e));
  check('…no VB band, retest or pullback fields', e?.upper === null && e?.bb_tf === null && e?.retest_n === null && e?.touch === null
    && e?.stop === null, JSON.stringify(e));
  const late = parseTvMessage('EMA NCPL 0.4412 | sVWAP 0.4391 (+.5%) | ema 20 0.4402 | line session+month | candle 5 | cross 4 | late | vwap chart | tf 30S');
  check('…a late one on two lines, sub-dollar, another length and timeframe', late?.late === true && late.ema_len === 20 && late.ema === 0.4402
    && late.line === 'session+month' && late.candle_tf === '5' && late.cross_n === 4 && late.spx_pct === 0.5 && late.vwap_src === 'chart', JSON.stringify(late));
  check('…JSON', parseTvMessage({ stage: 'ema', ticker: 'OMH', ema_len: 9, ema: 8.03, line: 'session', candle: '3', cross: 2 })?.ema === 8.03);
  check('…a CROSS has no EMA fields, and "EMA" as a ticker still parses as one',
    parseTvMessage('CROSS X 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')?.ema === null
      && parseTvMessage('PULLBACK EMA 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'EMA');
  const g = new TvSetupGate();
  check('EMA on Momentum announces', g.admit(e!, T0, false, true) === 'notify');
  check('…the same candle again is a re-delivery; the next cross is a new event', g.admit(e!, T0 + 5, false, true) === 'drop'
    && g.admit({ ...e!, cross_n: 2 }, T0 + 200, false, true) === 'notify');
  // 2026-11-15 (operator: "ema cross must be checked only with momentum list … make it configurable"): Momentum names
  // only is the default; the ⚙ rule switched off brings back the VB's +30% day-high exception.
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  check('…off Momentum quiet, with a +30% day high too (the ⚙ rule, on by default)', TV_SETUP.em_momentum_only === true
    && new TvSetupGate().emaMomentumOnly() && new TvSetupGate().admit(e!, T0, false, false) === 'quiet'
    && new TvSetupGate().admit({ ...e!, day_gain: 31 }, T0, false, false) === 'quiet'
    && new TvSetupGate().admit({ ...e!, day_gain: 300 }, T0, false, false) === 'quiet');
  check('…the rule switched off: a day high of +30% or more announces off the list, under it stays quiet; on the list either way',
    lax().admit({ ...e!, day_gain: 31 }, T0, false, false) === 'notify' && lax().admit(e!, T0, false, false) === 'quiet'
      && !lax().emaMomentumOnly() && lax().admit(e!, T0, false, true) === 'notify' && new TvSetupGate().admit(e!, T0, false, true) === 'notify');
  check('…a CROSS keeps its own rule whatever the EMA\'s: +30% off the list announces',
    new TvSetupGate().admit(parseTvMessage('CROSS OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.0 (+1.1%) | open 7.9 | line session | candle 5 | bb 45S | cross 1 | day high +31% | tf 30S')!, T0, false, false) === 'notify');
  check('the stored rules read back: true / false as saved; a missing row, a missing field or junk is the default',
    readStoredRules({ ema_momo_only: false }).ema_momo_only === false && readStoredRules({ ema_momo_only: true }).ema_momo_only === true
      && readStoredRules(undefined).ema_momo_only === true && readStoredRules(null).ema_momo_only === true
      && readStoredRules({}).ema_momo_only === true && readStoredRules({ ema_momo_only: 'no' }).ema_momo_only === true
      && readStoredRules([false]).ema_momo_only === true);
  check(`…past the cap (cross ${TV_SETUP.em_cap + 1}) quiet`, pastCap({ ...e!, cross_n: TV_SETUP.em_cap + 1 }) && !pastCap(e!)
    && new TvSetupGate().admit({ ...e!, cross_n: TV_SETUP.em_cap + 1 }, T0, false, true) === 'quiet');
  const off = new TvSetupGate();
  off.setAnnounced(['pullback', 'cross']);
  check('…switched off in ⚙ (the operator\'s saved list has no EMA yet) → quiet', off.admit(e!, T0, false, true) === 'quiet' && !off.announces('ema'));
  check('…two EMA timeframes crossing on one 30s bar are two events (the candle is in the key)',
    (() => { const g2 = new TvSetupGate(); return g2.admit(e!, T0, false, true) === 'notify' && g2.admit({ ...e!, candle_tf: '5' }, T0, false, true) === 'notify'; })());
  const html = formatTvSetupAlert(e!, 'NASDAQ:OMH', { change_pct: 24.1, grade: 'B+', float_m: 3.2 });
  check('Telegram: EMA headline and what happened', html.includes('〽️ <b>EMA</b>') && html.includes('<b>OMH</b>') && html.includes('$8.09')
    && html.includes('the 3m EMA 9 crossed above the session VWAP (at the 3m close)'), html);
  check('Telegram: the EMA, the count, the levels, Momentum', html.includes('EMA $8.03 · cross 1 today (first)')
    && html.includes('sVWAP $8.01 (+1.0%) · mVWAP $7.50 (+7.9%)') && html.includes('on Momentum') && html.includes('grade B+') && !html.includes('null'), html);
  check('Telegram: a late one on two lines says so', formatTvSetupAlert(late!, 'NASDAQ:NCPL', null).includes('crossed above the session + month VWAP (at the 5m close, a bar late)')
    && formatTvSetupAlert(late!, 'NASDAQ:NCPL', null).includes('cross 4 today — past the cap'));

  // v36: the script's filter — its readings ride every EMA message, `| weak` when it calls the cross weak
  check('v35 messages carry no filter readings and are not weak', e?.under_n === null && e?.flips_n === null && e?.weak === false
    && late?.weak === false, JSON.stringify(e));
  const strong = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S');
  check('v36: a strong cross parses with its readings', strong?.stage === 'ema' && strong.under_n === 12 && strong.flips_n === 1 && strong.weak === false
    && strong.cross_n === 1 && strong.day_gain === 25 && strong.ema === 8.03 && strong.candle_tf === '3', JSON.stringify(strong));
  const weak = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 0 | under 3 | flips 4 | weak | day high +25% | late | vwap 30s | tf 30S');
  check('v36: a weak cross parses (cross 0: it takes no number)', weak?.weak === true && weak.under_n === 3 && weak.flips_n === 4 && weak.cross_n === 0
    && weak.late === true && weak.day_gain === 25 && weak.tf === '30S', JSON.stringify(weak));
  check('…JSON', parseTvMessage({ stage: 'ema', ticker: 'OMH', ema_len: 9, ema: 8.03, under: 3, flips: 4, weak: true })?.weak === true
    && parseTvMessage({ stage: 'ema', ticker: 'OMH', under_n: 7, flips_n: 0 })?.under_n === 7);
  check('…"weak", "under" and "flips" are read after a "|" only (a ticker named WEAK is not a weak cross)',
    parseTvMessage('EMA WEAK 1.0 | sVWAP 1 (+0%) | ema 9 1.0 | line session | candle 3 | cross 1 | under 9 | flips 0 | tf 30S')?.weak === false
      && parseTvMessage('PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 1 | fails 2 | tf 1')?.flips_n === null);
  check('v36: a strong cross on Momentum announces; a weak one is quiet, on Momentum and with a +30% day high alike',
    new TvSetupGate().admit(strong!, T0, false, true) === 'notify' && new TvSetupGate().admit(weak!, T0, false, true) === 'quiet'
      && new TvSetupGate().admit({ ...weak!, day_gain: 80 }, T0, false, true) === 'quiet');
  check('…a weak cross does not use up the cap (cross 0), and the next strong one announces',
    !pastCap(weak!) && (() => { const g3 = new TvSetupGate(); return g3.admit(weak!, T0, false, true) === 'quiet' && g3.admit(strong!, T0 + 400, false, true) === 'notify'; })());
  const wHtml = formatTvSetupAlert(weak!, 'NASDAQ:OMH', null);
  check('Telegram: the readings, and "filtered as weak"', formatTvSetupAlert(strong!, 'NASDAQ:OMH', null).includes('12 candles under the line before · 1 crossing in the 20 before')
    && !formatTvSetupAlert(strong!, 'NASDAQ:OMH', null).includes('weak')
    && wHtml.includes('3 candles under the line before · 4 crossings in the 20 before · filtered as weak'), wHtml);
}

// v40 (operator: "can we make EMA Cross use BollingerBands upper row instead of EMA? … switch between
// EMA and BB Upper row", then "or, could we do both?"): the script's line that crosses the VWAP is the
// EMA, the BB upper band, or both. A band cross is an EMA-stage message with `| upper … | bb …` in
// the place of `| ema …`: the same switch, cap and filter; shown as BAND; its own event.
console.log('The band as the line that crosses (v40, 2026-11-15)');
{
  const T0 = 1_794_760_000;
  const ema = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S');
  const b = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 45S | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S');
  check('a band cross parses: an "EMA …" message read as stage BAND (11-16), the band and its timeframe, no EMA', b?.stage === 'band' && b.ticker === 'OMH' && b.price === 8.09 && b.upper === 8.13
    && b.upper_pct === -0.5 && b.bb_tf === '45S' && b.ema === null && b.ema_len === null && b.svwap === 8.01 && b.line === 'session' && b.candle_tf === '3'
    && b.cross_n === 1 && b.under_n === 12 && b.flips_n === 1 && b.weak === false && b.day_gain === 25 && b.tf === '30S', JSON.stringify(b));
  check('emaByBand: the band cross yes; an EMA cross, a CROSS and a BOUNCE no', emaByBand(b!) && !emaByBand(ema!)
    && !emaByBand(parseTvMessage('CROSS X 1.0 | upper 0.99 (+1.0%) | candle 5 | bb 45S | cross 1 | tf 30S')!)
    && !emaByBand(parseTvMessage('BOUNCE X 1.0 | stop 0.9 | ema 9 0.99 | line session | from ema | candle 3 | bounce 1 | since 2 | tf 30S')!));
  const bl = parseTvMessage('EMA NCPL 0.4412 | sVWAP 0.4391 (+.5%) | mVWAP 0.41 (+7.6%) | upper 0.4405 (+.2%) | bb 2 | line session+month | candle 5 | cross 0 | under 3 | flips 4 | weak | late | vwap chart | tf 30S');
  check('…a weak, late one on two lines with a 2m band', bl?.upper === 0.4405 && bl.upper_pct === 0.2 && bl.bb_tf === '2' && bl.weak === true && bl.late === true
    && bl.line === 'session+month' && bl.candle_tf === '5' && bl.cross_n === 0 && emaByBand(bl), JSON.stringify(bl));
  check('…JSON', emaByBand(parseTvMessage({ stage: 'ema', ticker: 'OMH', upper: 8.13, bb: '45S', line: 'session', candle: '3', cross: 2 })!)
    && !emaByBand(parseTvMessage({ stage: 'ema', ticker: 'OMH', ema_len: 9, ema: 8.03, candle: '3' })!));
  check('its row fields carry the band; an EMA cross\'s don\'t', emaFields(b!).upper === 8.13 && emaFields(b!).upper_pct === -0.5 && emaFields(b!).bb_tf === '45S'
    && emaFields(b!).cross_n === 1 && emaFields(b!).under_n === 12 && !('upper' in emaFields(ema!)) && !('bb_tf' in emaFields(ema!)), JSON.stringify(emaFields(b!)));
  const g = new TvSetupGate();
  check('"Both": the EMA cross and the band cross of one candle are two events, each announced', g.admit(ema!, T0, false, true) === 'notify'
    && g.admit(b!, T0, false, true) === 'notify');
  check('…each again is a re-delivery', g.admit(ema!, T0 + 5, false, true) === 'drop' && g.admit(b!, T0 + 5, false, true) === 'drop');
  check('the band cross is limited like the EMA cross: Momentum names only (a +30% day high only with the ⚙ rule off), the cap, the EMA switch, weak ones quiet',
    new TvSetupGate().admit(b!, T0, false, false) === 'quiet' && new TvSetupGate().admit({ ...b!, day_gain: 31 }, T0, false, false) === 'quiet'
      && (() => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x.admit({ ...b!, day_gain: 31 }, T0, false, false) === 'notify'; })()
      && new TvSetupGate().admit({ ...b!, cross_n: TV_SETUP.em_cap + 1 }, T0, false, true) === 'quiet'
      && (() => { const off = new TvSetupGate(); off.setAnnounced(['pullback', 'cross']); return off.admit(b!, T0, false, true) === 'quiet'; })()
      && new TvSetupGate().admit(bl!, T0, false, true) === 'quiet' && stageSwitch('ema') === 'ema');
  const html = formatTvSetupAlert(b!, 'NASDAQ:OMH', { change_pct: 24.1, grade: 'B+', float_m: 3.2 });
  check('Telegram: BAND headline and what happened', html.includes(`〽️ <b>${EMA_BAND_LABEL}</b>`) && EMA_BAND_LABEL === 'BAND' && html.includes('<b>OMH</b>')
    && html.includes('$8.09') && html.includes('the 45s BB upper band crossed above the session VWAP (at the 3m close)') && !html.includes('<b>EMA</b>'), html);
  check('Telegram: the band, the count, the readings, the levels', html.includes('45s BB upper $8.13 (-0.5%) · cross 1 today (first)')
    && html.includes('12 candles under the line before · 1 crossing in the 20 before') && html.includes('sVWAP $8.01 (+1.0%)')
    && html.includes('on Momentum') && !html.includes('null') && !html.includes('EMA $'), html);
  const lHtml = formatTvSetupAlert(bl!, 'NASDAQ:NCPL', null);
  check('Telegram: a weak, late one on two lines', lHtml.includes('the 2m BB upper band crossed above the session + month VWAP (at the 5m close, a bar late)')
    && lHtml.includes('filtered as weak'), lHtml);
  check('an EMA cross still reads EMA', formatTvSetupAlert(ema!, 'NASDAQ:OMH', null).includes('〽️ <b>EMA</b>')
    && formatTvSetupAlert(ema!, 'NASDAQ:OMH', null).includes('the 3m EMA 9 crossed above the session VWAP'));

  // v41 (operator, CLRO 11-16: "bb upper row moves away from price if it drops too fast, and crosses up the near vwap"):
  // every band cross carries the band's middle line and the price against it; one that closed under the middle
  // (the band widened on a drop) is what the script's bbMidOn input calls weak.
  const up = parseTvMessage('EMA GP 1.74 | sVWAP 1.62 (+7.4%) | upper 1.71 (+1.8%) | bb 45S | mid 1.58 (+10.1%) | line session | candle 3 | cross 1 | under 30 | flips 0 | day high +28% | vwap 30s | tf 30S');
  const dn = parseTvMessage('EMA CLRO 4.88 | sVWAP 5.22 (-6.5%) | upper 5.24 (-6.9%) | bb 45S | mid 5.04 (-3.2%) | line session | candle 3 | cross 0 | under 6 | flips 1 | weak | day high +41% | vwap 30s | tf 30S');
  check('v41: the band\'s middle line parses, with the price against it', up?.bb_mid === 1.58 && up.bb_mid_pct === 10.1 && up.upper === 1.71 && up.upper_pct === 1.8
    && up.bb_tf === '45S' && up.weak === false && up.cross_n === 1 && emaByBand(up), JSON.stringify(up));
  check('…a cross made by a drop: under the middle, weak, no number', dn?.bb_mid === 5.04 && dn.bb_mid_pct === -3.2 && dn.upper_pct === -6.9 && dn.weak === true
    && dn.cross_n === 0 && dn.spx_pct === -6.5 && emaByBand(dn), JSON.stringify(dn));
  check('…v40 band crosses and every other message have none; JSON reads it too', b?.bb_mid === null && b?.bb_mid_pct === null && ema?.bb_mid === null
    && parseTvMessage('PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.bb_mid === null
    && parseTvMessage({ stage: 'ema', ticker: 'GP', upper: 1.71, bb: '45S', mid: 1.58, bb_mid_pct: 10.1 })?.bb_mid === 1.58);
  check('…its row fields carry them (a band cross only)', emaFields(up!).bb_mid === 1.58 && emaFields(up!).bb_mid_pct === 10.1
    && emaFields(dn!).bb_mid_pct === -3.2 && !('bb_mid' in emaFields(ema!)));
  check('…the push announces on Momentum; the drop-made one is quiet there too', new TvSetupGate().admit(up!, T0, false, true) === 'notify'
    && new TvSetupGate().admit(dn!, T0, false, true) === 'quiet');
  const upHtml = formatTvSetupAlert(up!, 'NASDAQ:GP', { change_pct: 28, grade: 'B', float_m: 5 });
  const dnHtml = formatTvSetupAlert(dn!, 'NASDAQ:CLRO', { change_pct: 20, grade: 'B', float_m: 1 });
  check('Telegram: the price against the band\'s middle, and what a drop-made cross is', upHtml.includes('price +10.1% over the band\'s middle')
    && dnHtml.includes('price -3.2% under the band\'s middle (the band widened on a drop)') && dnHtml.includes('filtered as weak')
    && !html.includes('the band\'s middle'), `${upHtml}\n${dnHtml}`);
}

// 2026-11-16 (operator, with a sidebar of BAND pills and the ⚙ menu: "can we separate what band are these? … and, these
// ones also?"): BAND is a stage of its own, with a ⚙ switch; the script still heads its message "EMA". (v42's BASIS
// cross became a stage the same day; v44 removed it — the checks above.)
// And the day's rows a reloaded page reads carry every stage-specific field (they carried the VB's alone).
console.log('BAND as a stage with its own switch (2026-11-16)');
{
  const T0 = 1_794_830_000;
  const ema = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 1 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!;
  const band = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 1 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!;
  const bounce = parseTvMessage('BOUNCE OMH 8.2 | stop 8.0 | sVWAP 8.01 (+2.4%) | ema 9 8.1 | line session | from ema | candle 1 | bounce 1 | since 3 | vwap 30s | tf 30S')!;
  check('the stage follows the line the message names: EMA, BAND', ema.stage === 'ema' && band.stage === 'band'
    && emaLineStage({ stage: 'ema', ema: 8.03 }) === 'ema' && emaLineStage({ stage: 'ema', bb_tf: '45S' }) === 'band'
    && emaLineStage({ stage: 'ema' }) === 'ema'
    && emaLineStage({ stage: 'cross', bb_tf: '45S' }) === 'cross' && emaLineStage({ stage: 'bounce', ema: 8.1 }) === 'bounce');
  check('…a JSON body may name the stage itself', parseTvMessage({ stage: 'band', ticker: 'OMH', upper: 8.13, bb: '30S' })?.stage === 'band'
    && parseTvMessage({ stage: 'ema', ticker: 'OMH', upper: 8.13, bb: '30S' })?.stage === 'band');
  check('BAND has its own switch, after EMA in the menu; the BOUNCE still rides the EMA\'s', stageSwitch('band') === 'band'
    && stageSwitch('bounce') === 'ema' && TV_STAGE_ORDER.indexOf('band') === TV_STAGE_ORDER.indexOf('ema') + 1);
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const g = new TvSetupGate(); g.setAnnounced(stages); return g; };
  check('BAND off, EMA on → the band cross is quiet, the EMA cross and the bounce announce',
    only(['ema']).admit(band, T0, false, true) === 'quiet' && only(['ema']).admit(ema, T0, false, true) === 'notify'
      && only(['ema']).admit(bounce, T0, false, true) === 'notify' && !only(['ema']).announces('band') && only(['ema']).announces('ema'));
  check('BAND alone on → only the band cross announces (no EMA, no bounce)',
    only(['band']).admit(band, T0, false, true) === 'notify'
      && only(['band']).admit(ema, T0, false, true) === 'quiet' && only(['band']).admit(bounce, T0, false, true) === 'quiet');
  check('…it still follows the Momentum rule, the cap and the weak rule', new TvSetupGate().admit(band, T0, false, false) === 'quiet'
    && pastCap({ ...band, cross_n: TV_SETUP.em_cap + 1 })
    && !pastCap(band) && new TvSetupGate().admit({ ...band, weak: true }, T0, false, true) === 'quiet');
  check('labels', formatTvSetupAlert(band, 'NASDAQ:OMH', null).includes('<b>BAND</b>')
    && formatTvSetupAlert(band, 'NASDAQ:OMH', null).includes('the 30s BB upper band crossed above the session VWAP (at the 1m close)'));

  // A reloaded page's rows (GET /api/screener/alerts): the stored meta → the setup info
  const bandRow = { stage: 'ema', ...emaFields(band), candle_tf: '1' };          // as stored on 11-15 / 11-16: stage `ema`
  // a basis cross as v42 stored it on 11-16 (stage `ema`, no EMA, the basis with its band's timeframe and length)
  const basisRow = { stage: 'ema', candle_tf: '1', cross_n: 1, ema_len: null, ema: null, late: false, under_n: 12, flips_n: 1, weak: false,
    basis: 8.03, basis_pct: 0.7, bb_tf: '1', bb_len: 10 };
  check('a row stored as `ema` reads BAND by its fields; an EMA row stays EMA; other stages are themselves',
    storedStage(bandRow) === 'band' && storedStage({ stage: 'ema', ...emaFields(ema) }) === 'ema'
      && storedStage({ stage: 'band' }) === 'band' && storedStage({ stage: 'cross', bb_tf: '45S' }) === 'cross' && storedStage({}) === null);
  check('v44: a basis cross stored as `ema` still reads `basis` (the removed stage GET /api/screener/alerts leaves out), not EMA or BAND',
    storedStage(basisRow) === 'basis' && storedStage({ stage: 'basis', basis: 8.03, bb_tf: '1' }) === 'basis'
      && storedStage({ stage: 'ema', basis: 8.03 }) === 'basis' && storedStage({ stage: 'ema', ema: 8.03, basis: 8.01 }) === 'ema');
  check('…an EMA row carries its length, readings and weak flag, a band row its band and middle line',
    storedSetupFields({ stage: 'ema', ...emaFields({ ...ema, weak: true }) }).weak === true
      && storedSetupFields({ stage: 'ema', ...emaFields(ema) }).ema_len === 9 && storedSetupFields({ stage: 'ema', ...emaFields(ema) }).under_n === 12
      && storedSetupFields(bandRow).bb_mid_pct === 0.9 && storedSetupFields(bandRow).upper === 8.13 && storedSetupFields(bandRow).bb_tf === '30S'
      && storedSetupFields(bandRow).cross_n === 1, JSON.stringify(storedSetupFields(bandRow)));
  const rsiRow = { stage: 'rsi', rsi_tf: '10', rsi: 28.4, rsi_ma: 26.9, rsi_low: 24.1, candle_tf: '60', late: true };
  const macdRow = { stage: 'macd', macd_tf: '5', macd_fast: 12, macd_slow: 26, dip_px: 37.53, after_min: 200, stop: 37.2, dip_n: 1 };
  check('…the BOUNCE\'s fields too; v44: the RSI\'s, the DIP\'s, the MACD\'s and the basis\'s are no longer copied',
    storedSetupFields({ stage: 'bounce', bounce_n: 2, bounce_from: 'ema+vwap', since_n: 3 }).bounce_from === 'ema+vwap'
      && storedSetupFields({ stage: 'bounce', bounce_n: 2, bounce_from: 'ema+vwap', since_n: 3 }).since_n === 3
      && ['rsi_tf', 'rsi', 'rsi_ma', 'rsi_low'].every((k) => !(k in storedSetupFields(rsiRow)))
      && ['macd_tf', 'macd_fast', 'macd_slow', 'dip_px', 'after_min', 'dip_n'].every((k) => !(k in storedSetupFields(macdRow)))
      && ['basis', 'basis_pct', 'bb_len'].every((k) => !(k in storedSetupFields(basisRow))), JSON.stringify(storedSetupFields(basisRow)));
  check('…only what the row has (a PULLBACK row gets none), and junk reads as null', Object.keys(storedSetupFields({ stage: 'pullback', touch: 1, line: 'session' })).length === 0
    && storedSetupFields({ ema_len: '9', bb_tf: 45 }).ema_len === null && storedSetupFields({ ema_len: '9', bb_tf: 45 }).bb_tf === null);
}

console.log('EMA bounce (v37, 2026-11-13)');
{
  const T0 = 1_794_580_000;
  const msg = 'BOUNCE PARA 0.1021 | stop 0.0985 | sVWAP 0.0975 (+4.7%) | ema 9 0.099 | line session | from ema+vwap | candle 3 | bounce 1 | since 3 | day high +25% | vwap 30s | tf 30S';
  const b = parseTvMessage(msg);
  check('BOUNCE parses', b?.stage === 'bounce' && b.ticker === 'PARA' && b.price === 0.1021 && b.stop === 0.0985 && b.svwap === 0.0975 && b.spx_pct === 4.7
    && b.ema_len === 9 && b.ema === 0.099 && b.line === 'session' && b.bounce_from === 'ema+vwap' && b.candle_tf === '3' && b.bounce_n === 1
    && b.since_n === 3 && b.day_gain === 25 && b.vwap_src === '30s' && b.tf === '30S' && b.weak === false && b.late === false, JSON.stringify(b));
  check('…no cross number, filter readings or VB fields', b?.cross_n === null && b?.under_n === null && b?.flips_n === null && b?.upper === null
    && b?.retest_n === null && b?.touch === null, JSON.stringify(b));
  const wk = parseTvMessage('BOUNCE OMH 8.12 | stop 8.01 | sVWAP 8.03 (+1.1%) | mVWAP 7.5 (+8.3%) | ema 9 8.06 | line session+month | from vwap | candle 5 | bounce 0 | since 9 | weak | late | vwap chart | tf 30S');
  check('…one after a weak cross: late, two lines, off the VWAP, a 5m EMA', wk?.weak === true && wk.late === true && wk.bounce_from === 'vwap' && wk.bounce_n === 0
    && wk.since_n === 9 && wk.line === 'session+month' && wk.candle_tf === '5' && wk.stop === 8.01 && wk.px_pct === 8.3, JSON.stringify(wk));
  check('…"from ema" alone, and JSON', parseTvMessage(msg.replace('from ema+vwap', 'from ema'))?.bounce_from === 'ema'
    && parseTvMessage({ stage: 'bounce', ticker: 'PARA', stop: 0.0985, bounce: 2, since: 4, from: 'ema', candle: '3' })?.bounce_n === 2
    && parseTvMessage({ stage: 'bounce', ticker: 'PARA', bounce_from: 'ema+vwap' })?.bounce_from === 'ema+vwap');
  check('…other stages carry no bounce fields, and "BOUNCE" as a ticker still parses as one',
    parseTvMessage('EMA X 1.0 | sVWAP 1 (+0%) | ema 9 1.0 | line session | candle 3 | cross 1 | under 9 | flips 0 | tf 30S')?.bounce_n === null
      && parseTvMessage('EMA X 1.0 | sVWAP 1 (+0%) | ema 9 1.0 | line session | candle 3 | cross 1 | tf 30S')?.bounce_from === null
      && parseTvMessage('PULLBACK BOUNCE 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'BOUNCE');
  check('BOUNCE rides the EMA switch', stageSwitch('bounce') === 'ema' && stageSwitch('ema') === 'ema' && !TV_STAGE_ORDER.includes('bounce'));
  check('BOUNCE on Momentum announces', new TvSetupGate().admit(b!, T0, false, true) === 'notify');
  const g = new TvSetupGate();
  check('…the same one again is a re-delivery; the next is a new event; an EMA cross on the same bar is its own event',
    g.admit(b!, T0, false, true) === 'notify' && g.admit(b!, T0 + 5, false, true) === 'drop'
      && g.admit({ ...b!, bounce_n: 2 }, T0 + 400, false, true) === 'notify'
      && g.admit(parseTvMessage('EMA PARA 0.1021 | sVWAP 0.0975 (+4.7%) | ema 9 0.099 | line session | candle 3 | cross 2 | under 6 | flips 1 | tf 30S')!, T0 + 400, false, true) === 'notify');
  check('…off Momentum quiet, with a +30% day high too; with the ⚙ rule off that one announces', new TvSetupGate().admit(b!, T0, false, false) === 'quiet'
    && new TvSetupGate().admit({ ...b!, day_gain: 31 }, T0, false, false) === 'quiet'
    && (() => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x.admit({ ...b!, day_gain: 31 }, T0, false, false) === 'notify'; })());
  check(`…past the cap (bounce ${TV_SETUP.em_cap + 1}) quiet`, pastCap({ ...b!, bounce_n: TV_SETUP.em_cap + 1 }) && !pastCap(b!)
    && new TvSetupGate().admit({ ...b!, bounce_n: TV_SETUP.em_cap + 1 }, T0, false, true) === 'quiet');
  check('…after a weak cross quiet, on Momentum too', new TvSetupGate().admit(wk!, T0, false, true) === 'quiet' && !pastCap(wk!));
  const off = new TvSetupGate();
  off.setAnnounced(['pullback', 'cross']);
  check('…the EMA switch off → quiet', off.admit(b!, T0, false, true) === 'quiet' && !off.announces('bounce'));
  const on = new TvSetupGate();
  on.setAnnounced(['ema']);
  check('…the EMA switch on → announces', on.announces('bounce') && on.admit(b!, T0, false, true) === 'notify');
  const html = formatTvSetupAlert(b!, 'NASDAQ:PARA', { change_pct: 24.1, grade: 'B+', float_m: 3.2 });
  check('Telegram: BOUNCE headline and what happened', html.includes('<b>BOUNCE</b>') && html.includes('<b>PARA</b>') && html.includes('$0.1021')
    && html.includes('after the 3m EMA 9 crossed above the session VWAP, price pulled back to the EMA and the VWAP and bounced (at the 3m close)'), html);
  check('Telegram: the stop, the count, the levels, Momentum', html.includes("stop $0.0985 (-3.5%, under the pullback's low)")
    && html.includes('bounce 1 today (first) · 3 candles after the cross') && html.includes('EMA $0.0990 · sVWAP $0.0975 (+4.7%)')
    && html.includes('on Momentum') && !html.includes('null') && !html.includes('weak'), html);
  const wkHtml = formatTvSetupAlert(wk!, 'NASDAQ:OMH', null);
  check('Telegram: one after a weak cross says so', wkHtml.includes('price pulled back to the VWAP and bounced (at the 5m close, a bar late)')
    && wkHtml.includes('after a weak cross') && wkHtml.includes('crossed above the session + month VWAP'), wkHtml);
}

// v47 (operator, 2026-11-25, on three moves of NIVF and one of APUS: "bb basis goes down (usually big drop), and after
// that, it starts moving up, price crosses it, and bounces (also, macd turns green)"; "I want to experiment with it,
// let's build it … a separate setup"): TURN, the script's fourth setup, sent from the 1m alert alone. Its own stage,
// ⚙ switch (on by default; it split from no other switch), cap (`turn N`) and Telegram text. The ⚙ rule "Momentum list
// only" that governs the EMA family governs it too. It names no VWAP line and has no weak filter.
const TURN_MSG = 'TURN NIVF 0.0213 | stop 0.0206 | sVWAP 0.0211 (+0.9%) | mVWAP 0.023 (-7.4%) | sma 15 0.0207 (+2.9%) | fall 12.3% | candle 1 | turn 1 | since 3 | green 1 | day high +25% | vwap 30s | tf 1';
console.log('TURN: the bounce off a basis that turned up (v47, 2026-11-25)');
{
  const T0 = 1_795_600_000;
  const t = parseTvMessage(TURN_MSG);
  check('v47: TURN parses — the head and the stop', t?.stage === 'turn' && t.ticker === 'NIVF' && t.price === 0.0213 && t.stop === 0.0206, JSON.stringify(t));
  check('v47: …the VWAP lines it carries (no year line here)', t?.svwap === 0.0211 && t.spx_pct === 0.9 && t.mvwap === 0.023 && t.px_pct === -7.4
    && t.yvwap === null && t.ypx_pct === null, JSON.stringify(t));
  check('v47: …the basis (`sma <length> <value> (<price vs it>%)`), its fall and its timeframe', t?.sma_len === 15 && t.sma === 0.0207 && t.sma_pct === 2.9
    && t.fall_pct === 12.3 && t.candle_tf === '1', JSON.stringify(t));
  check('v47: …the day\'s number, the candles after the break, the MACD green', t?.turn_n === 1 && t.since_n === 3 && t.macd_green === true, JSON.stringify(t));
  check('v47: …the day high, the VWAP source, and `tf 1` (the 1m alert sends it)', t?.day_gain === 25 && t.ah_gain === null && t.vwap_src === '30s' && t.tf === '1', JSON.stringify(t));
  check('v47: …no line, no cross / retest / bounce number, no EMA or band, not weak, not late', t?.line === null && t.cross_n === null && t.retest_n === null
    && t.bounce_n === null && t.bounce_from === null && t.ema === null && t.ema_len === null && t.upper === null && t.bb_tf === null && t.bb_mid === null
    && t.touch === null && t.fails === null && t.weak === false && t.late === false && JSON.stringify(lineTokens('turn', null)) === '[]', JSON.stringify(t));
  const bare = parseTvMessage('TURN APUS 1.52 | stop 1.47 | sma 15 1.5 (+1.3%) | candle 1 | turn 2 | since 1 | green 1 | vwap chart | tf 1');
  check('v47: a TURN without `| fall` and without the VWAP fields still parses', bare?.stage === 'turn' && bare.ticker === 'APUS' && bare.price === 1.52
    && bare.stop === 1.47 && bare.sma_len === 15 && bare.sma === 1.5 && bare.sma_pct === 1.3 && bare.fall_pct === null && bare.svwap === null
    && bare.spx_pct === null && bare.mvwap === null && bare.px_pct === null && bare.yvwap === null && bare.candle_tf === '1' && bare.turn_n === 2
    && bare.since_n === 1 && bare.macd_green === true && bare.day_gain === null && bare.vwap_src === 'chart' && bare.tf === '1', JSON.stringify(bare));
  const red = parseTvMessage(TURN_MSG.replace('green 1', 'green 0'));
  check('v47: `green 0` reads as the MACD not green; a message that doesn\'t say reads null',
    red?.macd_green === false && red.stage === 'turn' && red.turn_n === 1 && red.since_n === 3
      && parseTvMessage(TURN_MSG.replace(' | green 1', ''))?.macd_green === null, JSON.stringify(red));
  const full = parseTvMessage('TURN OMH 8.09 | stop 7.95 | sVWAP 8.01 (+1.0%) | mVWAP 7.5 (+7.9%) | yVWAP 9.2 (-12.1%) | sma 20 8.05 (+.5%) | fall 10.0% | candle 2 | turn 3 | since 10 | green 0 | day high +41% | ah +12% | vwap chart | tf 2');
  check('v47: all three VWAP lines, an after-hours gain, another basis (2m, 20 closes), a ".5" percent', full?.stage === 'turn' && full.svwap === 8.01
    && full.mvwap === 7.5 && full.px_pct === 7.9 && full.yvwap === 9.2 && full.ypx_pct === -12.1 && full.sma_len === 20 && full.sma === 8.05 && full.sma_pct === 0.5
    && full.fall_pct === 10 && full.candle_tf === '2' && full.turn_n === 3 && full.since_n === 10 && full.macd_green === false && full.day_gain === 41
    && full.ah_gain === 12 && full.vwap_src === 'chart' && full.tf === '2' && full.stop === 7.95, JSON.stringify(full));
  const pb = parseTvMessage('PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')!;
  const bounce = parseTvMessage('BOUNCE OMH 8.2 | stop 8.0 | sVWAP 8.01 (+2.4%) | ema 9 8.1 | line session | from ema | candle 1 | bounce 1 | since 3 | vwap 30s | tf 30S')!;
  const band = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 2 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!;
  const turnOnly = ['sma_len', 'sma', 'sma_pct', 'fall_pct', 'turn_n', 'macd_green'] as const;
  check('v47: the other stages\' messages carry no TURN reading', [pb, bounce, band,
    parseTvMessage('CROSS X 1.0 | sVWAP 0.98 (+2.0%) | upper 0.99 (+1.0%) | open 0.97 | candle 5 | bb 2 | cross 1 | tf 30S')!,
    parseTvMessage('RETEST X 1.0 | stop 0.97 | sVWAP 0.99 (+1.0%) | line session | candle 5 | bb 45S | retest 1 | vwap 30s | tf 30S')!]
    .every((s) => turnOnly.every((k) => s[k] === null)), JSON.stringify(bounce));
  // A JSON body: `stage: "turn"` and the signal's field names; the message's short names are read too.
  const js = parseTvMessage({ stage: 'turn', ticker: 'NIVF', price: 0.0213, stop: 0.0206, svwap: 0.0211, spx_pct: 0.9, mvwap: 0.023, px_pct: -7.4,
    sma_len: 15, sma: 0.0207, sma_pct: 2.9, fall_pct: 12.3, candle_tf: '1', turn_n: 1, since_n: 3, macd_green: true, day_gain: 25, vwap_src: '30s', tf: '1' });
  check('v47: the JSON body (stage "turn", the same field names) reads field for field as the message does',
    js != null && t != null && (Object.keys(t) as Array<keyof TvSetupSignal>).every((k) => js[k] === t[k]) && Object.keys(js).length === Object.keys(t).length,
    JSON.stringify(js));
  const jsShort = parseTvMessage('{"stage":"TURN","ticker":"nasdaq:nivf","price":"0.0213","stop":0.0206,"sma_len":15,"sma":0.0207,"fall":12.3,"turn":2,"since":3,"green":0,"candle":1,"vwap":"chart","tf":1}');
  check('v47: …JSON text, an exchange prefix and the message\'s short names (fall, turn, since, green, candle)', jsShort?.stage === 'turn' && jsShort.ticker === 'NIVF'
    && jsShort.price === 0.0213 && jsShort.fall_pct === 12.3 && jsShort.turn_n === 2 && jsShort.since_n === 3 && jsShort.macd_green === false
    && jsShort.candle_tf === '1' && jsShort.vwap_src === 'chart' && jsShort.tf === '1' && jsShort.sma_pct === null, JSON.stringify(jsShort));
  check('v47: …`green` as 1 / "1" / true is green, 0 / "0" / false is not, anything else or nothing is no reading',
    [1, '1', true].every((v) => parseTvMessage({ stage: 'turn', ticker: 'NIVF', green: v })?.macd_green === true)
      && [0, '0', false].every((v) => parseTvMessage({ stage: 'turn', ticker: 'NIVF', macd_green: v })?.macd_green === false)
      && parseTvMessage({ stage: 'turn', ticker: 'NIVF', green: 'yes' })?.macd_green === null
      && parseTvMessage({ stage: 'turn', ticker: 'NIVF' })?.macd_green === null
      && parseTvMessage({ stage: 'turn', ticker: 'NIVF' })?.turn_n === null);
  check('v47: a TURN ticker named like another head word still parses, and stays a TURN',
    ['EMA', 'BOUNCE', 'CROSS', 'RETEST', 'PULLBACK', 'BROKEN', 'HELD', 'TURN'].every((name) => {
      const s = parseTvMessage(TURN_MSG.replace('NIVF', name));
      return s?.stage === 'turn' && s.ticker === name && s.price === 0.0213 && s.turn_n === 1 && s.sma === 0.0207 && s.cross_n === null
        && s.bounce_n === null && s.retest_n === null && s.ema === null;
    }));
  check('v47: …"TURN" as another stage\'s ticker is a ticker, and "turn nivf" in lower case is a TURN',
    parseTvMessage('PULLBACK TURN 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'TURN'
      && parseTvMessage('PULLBACK TURN 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.stage === 'pullback'
      && parseTvMessage('PULLBACK TURN 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.turn_n === null
      && parseTvMessage(TURN_MSG.toLowerCase())?.stage === 'turn' && parseTvMessage(TURN_MSG.toLowerCase())?.sma_len === 15);
  check('v47: …`sma`, `fall`, `turn` and `green` are read after a "|" only (tickers named SMA, FALL, GREEN)',
    (() => { const s = parseTvMessage('TURN SMA 15 | stop 14 | sma 20 14.5 (+3.4%) | candle 1 | turn 1 | since 2 | green 1 | tf 1');
      return s?.ticker === 'SMA' && s.price === 15 && s.sma_len === 20 && s.sma === 14.5 && s.sma_pct === 3.4; })()
      && parseTvMessage('CROSS GREEN 1 | candle 5 | bb 2 | cross 1 | tf 30S')?.macd_green === null
      && parseTvMessage('CROSS FALL 12 | upper 11.9 (+0.8%) | candle 5 | bb 2 | cross 1 | tf 30S')?.fall_pct === null);

  // The stage lists and the ⚙ switch
  check('v47: the stage lists — TURN in the menu after BAND, before (v48) POP / BACK and BROKEN / HELD; on by default; label TURN (v48: eleven stages, ten in the menu, eight on)',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.turn === 'TURN'   // SQZ: nineteen
      && JSON.stringify(TV_STAGE_ORDER) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","broken","held"]'
      && JSON.stringify(DEFAULT_ANNOUNCED) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(new TvSetupGate().announcedStages()) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('v47: TURN has its own switch (not the EMA\'s) and is none of the EMA family\'s, the VB\'s or the PULLBACK\'s stages',
    stageSwitch('turn') === 'turn' && new TvSetupGate().announces('turn') && !EMA_STAGES.has('turn') && !LINE_CROSS_STAGES.has('turn')
      && !VB_STAGES.has('turn') && !PULLBACK_STAGES.has('turn') && !emaByBand(t!) && emaLineStage({ stage: 'turn', bb_tf: '45S' }) === 'turn');
  const saved = { known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'macd', 'ema', 'band', 'basis', 'broken', 'held'], announced: ['pullback', 'band'] };
  check('v47: the operator\'s saved switches (PULLBACK and BAND on; the list never knew TURN) read back as PULLBACK, BAND, TURN (v48: and POP, BACK, which it never knew either)',
    JSON.stringify(readStoredStages(saved)) === '["pullback","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]', JSON.stringify(readStoredStages(saved)));
  check('v47: a saved list that knows TURN and doesn\'t announce it keeps it off; one that announces it keeps it on',
    JSON.stringify(readStoredStages({ known: [...saved.known, 'turn', 'pop', 'back'], announced: ['pullback', 'band'] })) === '["pullback","band","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: [...saved.known, 'turn'], announced: ['pullback', 'band'] })) === '["pullback","band","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pullback', 'band']))) === '["pullback","band"]'
      && JSON.stringify(readStoredStages(storedStages(['pullback', 'band', 'turn']))) === '["pullback","band","turn"]'
      && JSON.stringify(readStoredStages(storedStages(['turn']))) === '["turn"]' && JSON.stringify(readStoredStages(storedStages([]))) === '[]'
      && storedStages(['pullback']).known.includes('turn'));
  check('v47: TURN split from no other switch: unknown to a saved list it is on, whatever the EMA\'s or the BAND\'s switch says',
    JSON.stringify(readStoredStages({ ...saved, announced: [] })) === '["turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...saved, announced: ['ema'] })) === '["ema","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...saved, announced: ['ema', 'band', 'broken'] })) === '["ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","broken"]'
      && JSON.stringify(readStoredStages(['pullback'])) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('v47: a posted list keeps TURN, in menu order', JSON.stringify(parseStageList(['held', 'TURN', 'pullback'])) === '["pullback","turn","held"]');

  // The gate: stored always; announced with its switch on, on Momentum (the EMA family's ⚙ rule), up to the cap
  check('v47: the cap is 3 TURNs a day on a ticker (`turn N`)', TV_SETUP.tn_cap === 3 && !pastCap(t!) && !pastCap({ ...t!, turn_n: 3 }) && pastCap({ ...t!, turn_n: 4 })
    && !pastCap({ ...t!, turn_n: null }) && !pastCap({ ...t!, turn_n: null, cross_n: 9, bounce_n: 9, retest_n: 9, fails: 9 }));
  check('v47: gate — on Momentum → announced', new TvSetupGate().admit(t!, T0, false, true) === 'notify');
  const g = new TvSetupGate();
  check('v47: gate — a re-delivery within 20 s is dropped; the next TURN three minutes later is a new event (one alert sends it: no copy to merge)',
    g.admit(t!, T0, false, true) === 'notify' && g.admit(t!, T0 + 5, false, true) === 'drop'
      && g.admit({ ...t!, turn_n: 2 }, T0 + 180, false, true) === 'notify' && g.admit({ ...t!, turn_n: 3 }, T0 + 360, false, true) === 'notify');
  check('v47: gate — off Momentum with the rule on (the default) → quiet, with a +30% day high too',
    new TvSetupGate().emaMomentumOnly() && new TvSetupGate().admit(t!, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...t!, day_gain: TV_SETUP.vb_fresh_gain }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...t!, day_gain: 300 }, T0, false, false) === 'quiet');
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  check(`v47: gate — off Momentum, the rule off, a day high ≥ +${TV_SETUP.vb_fresh_gain}% → announced; under it or without one, quiet; on the list either way`,
    lax().admit({ ...t!, day_gain: TV_SETUP.vb_fresh_gain }, T0, false, false) === 'notify' && lax().admit({ ...t!, day_gain: 264 }, T0, false, false) === 'notify'
      && lax().admit({ ...t!, day_gain: TV_SETUP.vb_fresh_gain - 1 }, T0, false, false) === 'quiet' && lax().admit(t!, T0, false, false) === 'quiet'
      && lax().admit({ ...t!, day_gain: null }, T0, false, false) === 'quiet' && lax().admit(t!, T0, false, true) === 'notify');
  check('v47: gate — `turn 4` → quiet (past the cap): on Momentum, as a fresh runner with the rule off, and with a grade exemption alike; `turn 3` announces',
    new TvSetupGate().admit({ ...t!, turn_n: 4 }, T0, false, true) === 'quiet'
      && lax().admit({ ...t!, turn_n: 4, day_gain: 264 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...t!, turn_n: 4 }, T0, true, true) === 'quiet'
      && new TvSetupGate().admit({ ...t!, turn_n: 3 }, T0, false, true) === 'notify');
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const x = new TvSetupGate(); x.setAnnounced(stages); return x; };
  check('v47: gate — its ⚙ switch off → quiet, on Momentum too; the EMA\'s and the BAND\'s switches don\'t announce it',
    only(['pullback', 'cross', 'retest', 'ema', 'band']).admit(t!, T0, false, true) === 'quiet'
      && !only(['pullback', 'cross', 'retest', 'ema', 'band']).announces('turn') && only([]).admit(t!, T0, false, true) === 'quiet');
  check('v47: gate — its switch alone on → the TURN announces, and no EMA, BAND or BOUNCE with it',
    only(['turn']).admit(t!, T0, false, true) === 'notify' && only(['turn']).announces('turn') && !only(['turn']).announces('ema')
      && !only(['turn']).announces('bounce') && only(['turn']).admit(band, T0, false, true) === 'quiet'
      && only(['turn']).admit(bounce, T0, false, true) === 'quiet');
  check('v47: gate — a quiet TURN uses nothing up: the same ticker\'s next one, on Momentum, announces',
    (() => { const q = new TvSetupGate(); return q.admit(t!, T0, false, false) === 'quiet' && q.admit({ ...t!, turn_n: 2 }, T0 + 240, false, true) === 'notify'; })());
  check('v47: gate — the key carries the ticker, the stage and the basis\'s timeframe: another basis timeframe, another ticker or a BOUNCE on that bar is its own event',
    (() => { const k = new TvSetupGate();
      return k.admit(t!, T0, false, true) === 'notify' && k.admit({ ...t!, candle_tf: '2' }, T0, false, true) === 'notify'
        && k.admit({ ...t!, ticker: 'APUS' }, T0, false, true) === 'notify' && k.admit({ ...bounce, ticker: 'NIVF' }, T0, false, true) === 'notify'
        && k.admit(t!, T0 + 1, false, true) === 'drop' && k.admit({ ...t!, candle_tf: '2' }, T0 + 1, false, true) === 'drop'
        && k.admit(t!, T0 + TV_SETUP.vb_dup_sec + 1, false, true) === 'notify'; })());
  check('v47: the other stages\' gates are as they were: a CROSS off the list with a +30% day high announces; a BAND there stays quiet',
    new TvSetupGate().admit(parseTvMessage('CROSS OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.0 (+1.1%) | open 7.9 | line session | candle 5 | bb 45S | cross 1 | day high +31% | tf 30S')!, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...band, day_gain: 31 }, T0, false, false) === 'quiet' && new TvSetupGate().admit(band, T0, false, true) === 'notify');

  // Telegram
  const html = formatTvSetupAlert(t!, 'NASDAQ:NIVF', { change_pct: 24.1, grade: 'B+', float_m: 3.2 });
  check('v47: Telegram — the TURN headline (⭐ on Momentum), the ticker, the price', html.startsWith('⭐ 📐 ⤴️ <b>TURN</b>  <b>NIVF</b>  $0.0213\n'), html);
  check('v47: Telegram — what happened, in words: the basis, its fall, the close above it, the bounce',
    html.includes('<i>after its 1m basis (SMA 15) fell 12.3% and turned up, price closed above it, came back to it and bounced (at the 1m close)</i>'), html);
  check('v47: Telegram — the stop with its distance, the day\'s number, the candles after the break, the MACD',
    html.includes("\nstop $0.0206 (-3.3%, under the pullback's low) · turn 1 today (first) · 3 candles after the close above the basis · MACD green\n"), html);
  check('v47: Telegram — the basis with the price against it, then the VWAP lines the message carries',
    html.includes('\nbasis $0.0207 (+2.9%) · sVWAP $0.0211 (+0.9%) · mVWAP $0.0230 (-7.4%)\n') && !html.includes('yVWAP'), html);
  check('v47: Telegram — Momentum, the context, the links; nothing null or undefined', html.includes('⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M')
    && html.includes('day high +25% · tf 1') && html.includes('symbol=NASDAQ%3ANIVF') && html.includes('finviz.com/quote.ashx?t=NIVF')
    && !html.includes('null') && !html.includes('undefined') && !html.includes('weak') && !html.includes('EMA'), html);
  const capHtml = formatTvSetupAlert({ ...full!, turn_n: 4 }, 'NASDAQ:OMH', null);
  check('v47: Telegram — past the cap, the MACD not green, the year line, a 2m basis, off Momentum (no ⭐)',
    capHtml.startsWith('📐 ⤴️ <b>TURN</b>  <b>OMH</b>  $8.09\n') && capHtml.includes('after its 2m basis (SMA 20) fell 10.0% and turned up')
      && capHtml.includes('bounced (at the 2m close)') && capHtml.includes("stop $7.95 (-1.7%, under the pullback's low) · turn 4 today — past the cap")
      && capHtml.includes('10 candles after the close above the basis · MACD not green')
      && capHtml.includes('basis $8.05 (+0.5%) · sVWAP $8.01 (+1.0%) · mVWAP $7.50 (+7.9%) · yVWAP $9.20 (-12.1%)')
      && capHtml.includes('not on our Momentum list') && capHtml.includes('day high +41% · after hours +12% · tf 2') && !capHtml.includes('⭐'), capHtml);
  const bareHtml = formatTvSetupAlert(bare!, 'APUS', null);
  check('v47: Telegram — without a fall or VWAP lines: no "fell", the basis alone, "1 candle"',
    bareHtml.includes('<i>after its 1m basis (SMA 15) turned up, price closed above it, came back to it and bounced (at the 1m close)</i>')
      && !bareHtml.includes('fell') && bareHtml.includes('turn 2 today · 1 candle after the close above the basis · MACD green')
      && bareHtml.includes('\nbasis $1.50 (+1.3%)\n') && !bareHtml.includes('VWAP $') && !bareHtml.includes('null') && !bareHtml.includes('undefined'), bareHtml);
  const jsHtml = formatTvSetupAlert(parseTvMessage({ stage: 'turn', ticker: 'NIVF' })!, 'NIVF', null);
  check('v47: Telegram — a bare JSON TURN renders without levels, a MACD word, null or undefined', jsHtml.includes('<b>TURN</b>  <b>NIVF</b>')
    && !jsHtml.includes('MACD') && !jsHtml.includes('basis $') && !jsHtml.includes('stop') && !jsHtml.includes('null') && !jsHtml.includes('undefined'), jsHtml);

  // What a TURN row stores (tier_events meta), and what a reloaded page reads back (GET /api/screener/alerts)
  const row = turnFields(t!);
  check('v47: a TURN row stores its nine fields (turnFields); other stages store none of them, and a TURN none of the VB\'s or the EMA family\'s',
    JSON.stringify(row) === JSON.stringify({ candle_tf: '1', stop: 0.0206, since_n: 3, sma_len: 15, sma: 0.0207, sma_pct: 2.9, fall_pct: 12.3, turn_n: 1, macd_green: true })
      && Object.keys(turnFields(bounce)).length === 0 && Object.keys(turnFields(pb)).length === 0 && Object.keys(turnFields(band)).length === 0
      && Object.keys(vbFields(t!)).length === 0 && Object.keys(emaFields(t!)).length === 0, JSON.stringify(row));
  const stored = storedSetupFields({ stage: 'turn', price: 0.0213, svwap: 0.0211, tf: '1', ...row });
  check('v47: storedSetupFields copies the TURN\'s fields — sma_len, sma, sma_pct, fall_pct, turn_n as numbers, macd_green as a boolean — with stop, since_n and candle_tf',
    stored.sma_len === 15 && stored.sma === 0.0207 && stored.sma_pct === 2.9 && stored.fall_pct === 12.3 && stored.turn_n === 1 && stored.macd_green === true
      && stored.stop === 0.0206 && stored.since_n === 3 && stored.candle_tf === '1' && Object.keys(stored).length === 9, JSON.stringify(stored));
  check('v47: …`green 0` comes back false; a row without a fall has it as null; junk reads as null',
    storedSetupFields({ stage: 'turn', ...turnFields(red!) }).macd_green === false
      && 'fall_pct' in storedSetupFields({ stage: 'turn', ...turnFields(bare!) }) && storedSetupFields({ stage: 'turn', ...turnFields(bare!) }).fall_pct === null
      && storedSetupFields({ sma_len: '15', sma: 'x', turn_n: null, macd_green: 'yes' }).sma_len === null
      && storedSetupFields({ sma_len: '15', sma: 'x', turn_n: null, macd_green: 'yes' }).sma === null
      && storedSetupFields({ sma_len: '15', sma: 'x', turn_n: null, macd_green: 'yes' }).turn_n === null
      && storedSetupFields({ sma_len: '15', sma: 'x', turn_n: null, macd_green: 'yes' }).macd_green === null);
  check('v47: …a row of another stage gets none of them, and a stored TURN row\'s stage reads `turn`',
    turnOnly.every((k) => !(k in storedSetupFields({ stage: 'bounce', ...emaFields(bounce) })))
      && turnOnly.every((k) => !(k in storedSetupFields({ stage: 'band', ...emaFields(band) })))
      && turnOnly.every((k) => !(k in storedSetupFields({ stage: 'pullback', touch: 1, line: 'session' })))
      && storedStage({ stage: 'turn', ...row }) === 'turn');
}

// v48 (operator, 2026-11-26, with a 1m / 15-close basis line on SVRE, ZNB, APUS and WHLR: "these moves are initial pop,
// and their first pullback to bb basis row … how to catch such pullbacks?"; buying the pop's own candle was measured
// first and loses, so: "yes, lets do that"): the script's fifth setup, in two steps, both from the 1m alert alone.
// POP is a heads-up with no entry and no stop; BACK is the entry, the first pullback to the basis at its bounce. Two
// stages, each with its own ⚙ switch (on by default; neither follows another switch, BACK not POP's either), its own
// day's number (`pop N`, `back N`) against TV_SETUP.pp_cap, its own Telegram slug and text. Announced like the TURN:
// the ⚙ rule "Momentum list only" governs both. A BACK is announced on its own conditions, whatever became of its POP.
const POP_MSG = 'POP SVRE 1.85 | sVWAP 1.62 (+14.2%) | mVWAP 1.4 (+32.1%) | sma 15 1.66 (+11.4%) | ran 12.6% | candle 1 | pop 1 | day high +38% | vwap 30s | tf 1';
const BACK_MSG = 'BACK SVRE 1.92 | stop 1.84 | sVWAP 1.7 (+12.9%) | mVWAP 1.41 (+36.2%) | sma 15 1.88 (+2.1%) | ran 18.4% | candle 1 | back 1 | since 6 | green 1 | day high +45% | vwap 30s | tf 1';
console.log('POP and BACK: a pop off the basis and its first pullback (v48, 2026-11-26)');
{
  const T0 = 1_795_690_000;
  const p = parseTvMessage(POP_MSG);
  const b = parseTvMessage(BACK_MSG);
  // The two messages of the contract
  check('v48: POP parses — the head (no stop follows it)', p?.stage === 'pop' && p.ticker === 'SVRE' && p.price === 1.85, JSON.stringify(p));
  check('v48: …the VWAP lines it carries (no year line here)', p?.svwap === 1.62 && p.spx_pct === 14.2 && p.mvwap === 1.4 && p.px_pct === 32.1
    && p.yvwap === null && p.ypx_pct === null, JSON.stringify(p));
  check('v48: …the basis (`sma <length> <value> (<price vs it>%)`), how far the run\'s high got above it, its timeframe', p?.sma_len === 15 && p.sma === 1.66
    && p.sma_pct === 11.4 && p.ran_pct === 12.6 && p.candle_tf === '1', JSON.stringify(p));
  check('v48: …the day\'s number, the day high, the VWAP source, and `tf 1` (the 1m alert sends it)', p?.pop_n === 1 && p.day_gain === 38 && p.ah_gain === null
    && p.vwap_src === '30s' && p.tf === '1', JSON.stringify(p));
  check('v48: a POP has no stop, no `since`, no MACD reading and no BACK number', p?.stop === null && p.since_n === null && p.macd_green === null && p.back_n === null,
    JSON.stringify(p));
  check('v48: …and nothing of the other setups: no line, no TURN reading, no cross / retest / bounce number, no EMA or band, not weak, not late',
    p?.line === null && p.turn_n === null && p.fall_pct === null && p.cross_n === null && p.retest_n === null && p.bounce_n === null && p.bounce_from === null
      && p.ema === null && p.ema_len === null && p.upper === null && p.bb_tf === null && p.bb_mid === null && p.touch === null && p.fails === null
      && p.weak === false && p.late === false && JSON.stringify(lineTokens('pop', null)) === '[]', JSON.stringify(p));
  check('v48: BACK parses — the head and the stop', b?.stage === 'back' && b.ticker === 'SVRE' && b.price === 1.92 && b.stop === 1.84, JSON.stringify(b));
  check('v48: …the VWAP lines it carries', b?.svwap === 1.7 && b.spx_pct === 12.9 && b.mvwap === 1.41 && b.px_pct === 36.2 && b.yvwap === null && b.ypx_pct === null,
    JSON.stringify(b));
  check('v48: …the basis, how far the run\'s high got above it, its timeframe', b?.sma_len === 15 && b.sma === 1.88 && b.sma_pct === 2.1 && b.ran_pct === 18.4
    && b.candle_tf === '1', JSON.stringify(b));
  check('v48: …the day\'s number, the candles after the POP candle, the MACD green', b?.back_n === 1 && b.since_n === 6 && b.macd_green === true, JSON.stringify(b));
  check('v48: …the day high, the VWAP source, and `tf 1`', b?.day_gain === 45 && b.ah_gain === null && b.vwap_src === '30s' && b.tf === '1', JSON.stringify(b));
  check('v48: …no POP number, and nothing of the other setups', b?.pop_n === null && b.line === null && b.turn_n === null && b.fall_pct === null && b.cross_n === null
    && b.retest_n === null && b.bounce_n === null && b.bounce_from === null && b.ema === null && b.upper === null && b.bb_tf === null && b.touch === null
    && b.fails === null && b.weak === false && b.late === false && JSON.stringify(lineTokens('back', null)) === '[]', JSON.stringify(b));

  // Variants: the year line and an after-hours gain, another basis, `green 0`, a ".5" percent, no VWAP fields
  const pFull = parseTvMessage('POP OMH 8.09 | sVWAP 8.01 (+1.0%) | mVWAP 7.5 (+7.9%) | yVWAP 9.2 (-12.1%) | sma 20 7.3 (+10.8%) | ran 11.0% | candle 2 | pop 3 | day high +41% | ah +12% | vwap chart | tf 2');
  check('v48: a POP with all three VWAP lines and an after-hours gain, another basis (2m, 20 closes)', pFull?.stage === 'pop' && pFull.ticker === 'OMH'
    && pFull.price === 8.09 && pFull.svwap === 8.01 && pFull.spx_pct === 1 && pFull.mvwap === 7.5 && pFull.px_pct === 7.9 && pFull.yvwap === 9.2
    && pFull.ypx_pct === -12.1 && pFull.sma_len === 20 && pFull.sma === 7.3 && pFull.sma_pct === 10.8 && pFull.ran_pct === 11 && pFull.candle_tf === '2'
    && pFull.pop_n === 3 && pFull.day_gain === 41 && pFull.ah_gain === 12 && pFull.vwap_src === 'chart' && pFull.tf === '2' && pFull.stop === null
    && pFull.back_n === null, JSON.stringify(pFull));
  const bFull = parseTvMessage('BACK OMH 8.09 | stop 7.95 | sVWAP 8.01 (+1.0%) | mVWAP 7.5 (+7.9%) | yVWAP 9.2 (-12.1%) | sma 20 8.05 (+.5%) | ran .5% | candle 2 | back 3 | since 20 | green 0 | day high +41% | ah +12% | vwap chart | tf 2');
  check('v48: a BACK with all three VWAP lines and an after-hours gain, `green 0`, and ".5" percents (what a "#.0" format prints for 0.5)', bFull?.stage === 'back'
    && bFull.stop === 7.95 && bFull.svwap === 8.01 && bFull.mvwap === 7.5 && bFull.px_pct === 7.9 && bFull.yvwap === 9.2 && bFull.ypx_pct === -12.1
    && bFull.sma_len === 20 && bFull.sma === 8.05 && bFull.sma_pct === 0.5 && bFull.ran_pct === 0.5 && bFull.candle_tf === '2' && bFull.back_n === 3
    && bFull.since_n === 20 && bFull.macd_green === false && bFull.day_gain === 41 && bFull.ah_gain === 12 && bFull.vwap_src === 'chart' && bFull.tf === '2'
    && bFull.pop_n === null, JSON.stringify(bFull));
  check('v48: the optional fields one by one — a yVWAP field without an mVWAP one, an `ah` field (after the day high, or alone), a negative day high',
    parseTvMessage(POP_MSG.replace(' | mVWAP 1.4 (+32.1%)', ' | yVWAP 2.2 (-15.9%)'))?.yvwap === 2.2
      && parseTvMessage(POP_MSG.replace(' | mVWAP 1.4 (+32.1%)', ' | yVWAP 2.2 (-15.9%)'))?.ypx_pct === -15.9
      && parseTvMessage(POP_MSG.replace(' | mVWAP 1.4 (+32.1%)', ' | yVWAP 2.2 (-15.9%)'))?.mvwap === null
      && parseTvMessage(POP_MSG.replace(' | day high +38%', ' | ah +7%'))?.ah_gain === 7
      && parseTvMessage(POP_MSG.replace(' | day high +38%', ' | ah +7%'))?.day_gain === null
      && parseTvMessage(BACK_MSG.replace('day high +45%', 'day high +45% | ah -3%'))?.ah_gain === -3
      && parseTvMessage(BACK_MSG.replace('day high +45%', 'day high -2%'))?.day_gain === -2);
  const red = parseTvMessage(BACK_MSG.replace('green 1', 'green 0'));
  check('v48: `green 0` reads as the MACD not green; a BACK that doesn\'t say reads null', red?.macd_green === false && red.stage === 'back' && red.back_n === 1
    && red.since_n === 6 && parseTvMessage(BACK_MSG.replace(' | green 1', ''))?.macd_green === null, JSON.stringify(red));
  const pBare = parseTvMessage('POP APUS 1.52 | sma 15 1.38 (+10.1%) | ran 10.4% | candle 1 | pop 2 | vwap chart | tf 1');
  const bBare = parseTvMessage('BACK APUS 1.5 | stop 1.47 | sma 15 1.48 (+1.4%) | ran 14.0% | candle 1 | back 2 | since 1 | green 1 | vwap chart | tf 1');
  check('v48: a POP and a BACK without the VWAP fields or a day high still parse', pBare?.stage === 'pop' && pBare.ticker === 'APUS' && pBare.price === 1.52
    && pBare.sma === 1.38 && pBare.sma_pct === 10.1 && pBare.ran_pct === 10.4 && pBare.pop_n === 2 && pBare.svwap === null && pBare.mvwap === null
    && pBare.yvwap === null && pBare.day_gain === null && pBare.vwap_src === 'chart' && bBare?.stage === 'back' && bBare.price === 1.5 && bBare.stop === 1.47
    && bBare.sma === 1.48 && bBare.ran_pct === 14 && bBare.back_n === 2 && bBare.since_n === 1 && bBare.macd_green === true && bBare.svwap === null
    && bBare.day_gain === null, `${JSON.stringify(pBare)} ${JSON.stringify(bBare)}`);
  check('v48: a sub-dollar POP keeps its decimals, a unicode minus reads as negative, and lower case parses',
    parseTvMessage('POP NIVF 0.0251 | sVWAP 0.0262 (−4.2%) | sma 15 0.0227 (+10.6%) | ran 11.9% | candle 1 | pop 1 | tf 1')?.price === 0.0251
      && parseTvMessage('POP NIVF 0.0251 | sVWAP 0.0262 (−4.2%) | sma 15 0.0227 (+10.6%) | ran 11.9% | candle 1 | pop 1 | tf 1')?.spx_pct === -4.2
      && parseTvMessage('POP NIVF 0.0251 | sVWAP 0.0262 (−4.2%) | sma 15 0.0227 (+10.6%) | ran 11.9% | candle 1 | pop 1 | tf 1')?.sma === 0.0227
      && parseTvMessage(POP_MSG.toLowerCase())?.stage === 'pop' && parseTvMessage(POP_MSG.toLowerCase())?.ran_pct === 12.6
      && parseTvMessage(BACK_MSG.toLowerCase())?.stage === 'back' && parseTvMessage(BACK_MSG.toLowerCase())?.back_n === 1
      && parseTvMessage('POP NASDAQ:SVRE 1.85 | ran 12.6% | pop 1 | tf 1')?.ticker === 'SVRE');

  // The head word: PULLBACK ends in "BACK" and must stay a PULLBACK; POP and BACK are whole words
  const pb = parseTvMessage('PULLBACK AIXI 1.48 | sVWAP 1.45 (+2.1%) | mVWAP 1.57 (-5.7%) | line session | touch 1 | day high +41% | tf 1')!;
  check('v48: PULLBACK still parses as a PULLBACK (not a BACK), with no POP / BACK reading', pb?.stage === 'pullback' && pb.ticker === 'AIXI' && pb.price === 1.48
    && pb.line === 'session' && pb.touch === 1 && pb.back_n === null && pb.pop_n === null && pb.ran_pct === null
    && parseTvMessage('pullback aixi 1.48 | line session | touch 1 | tf 1')?.stage === 'pullback'
    && parseTvMessage({ stage: 'pullback', ticker: 'AIXI' })?.stage === 'pullback', JSON.stringify(pb));
  check('v48: POP, BACK and RAN as another stage\'s ticker are tickers (BACK is a listed one), with no POP / BACK reading',
    parseTvMessage('PULLBACK BACK 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.stage === 'pullback'
      && parseTvMessage('PULLBACK BACK 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'BACK'
      && parseTvMessage('PULLBACK BACK 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.back_n === null
      && parseTvMessage('PULLBACK POP 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.ticker === 'POP'
      && parseTvMessage('PULLBACK POP 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1')?.pop_n === null
      && parseTvMessage('CROSS RAN 12 | upper 11.9 (+0.8%) | candle 5 | bb 2 | cross 1 | tf 30S')?.ran_pct === null
      && parseTvMessage('TURN BACK 2 | stop 1.9 | sma 15 1.95 (+2.6%) | candle 1 | turn 1 | since 2 | green 1 | tf 1')?.stage === 'turn'
      && parseTvMessage('TURN BACK 2 | stop 1.9 | sma 15 1.95 (+2.6%) | candle 1 | turn 1 | since 2 | green 1 | tf 1')?.back_n === null);
  check('v48: a POP or a BACK on a ticker named like a head word still parses, and stays what it is (`pop` / `back` are read after a "|" only)',
    ['EMA', 'BOUNCE', 'CROSS', 'RETEST', 'PULLBACK', 'BROKEN', 'HELD', 'TURN', 'POP', 'BACK', 'RAN'].every((name) => {
      const s = parseTvMessage(POP_MSG.replace('SVRE', name));
      const t = parseTvMessage(BACK_MSG.replace('SVRE', name));
      return s?.stage === 'pop' && s.ticker === name && s.price === 1.85 && s.pop_n === 1 && s.back_n === null && s.ran_pct === 12.6 && s.turn_n === null
        && s.cross_n === null && s.bounce_n === null && s.retest_n === null && s.ema === null
        && t?.stage === 'back' && t.ticker === name && t.price === 1.92 && t.back_n === 1 && t.pop_n === null && t.ran_pct === 18.4 && t.stop === 1.84
        && t.turn_n === null && t.cross_n === null && t.bounce_n === null && t.retest_n === null;
    }));
  check('v48: the other stages\' messages carry no POP / BACK reading', [pb,
    parseTvMessage(TURN_MSG)!,
    parseTvMessage('BOUNCE OMH 8.2 | stop 8.0 | sVWAP 8.01 (+2.4%) | ema 9 8.1 | line session | from ema | candle 1 | bounce 1 | since 3 | vwap 30s | tf 30S')!,
    parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 2 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!,
    parseTvMessage('CROSS X 1.0 | sVWAP 0.98 (+2.0%) | upper 0.99 (+1.0%) | open 0.97 | candle 5 | bb 2 | cross 1 | tf 30S')!,
    parseTvMessage('RETEST X 1.0 | stop 0.97 | sVWAP 0.99 (+1.0%) | line session | candle 5 | bb 45S | retest 1 | vwap 30s | tf 30S')!]
    .every((s) => s.ran_pct === null && s.pop_n === null && s.back_n === null));

  // Malformed
  check('v48: malformed — a head word that only starts with POP or BACK, or sits elsewhere, is no message',
    parseTvMessage('POPS SVRE 1.85 | pop 1 | tf 1') === null && parseTvMessage('POPULAR SVRE 1.85') === null && parseTvMessage('BACKS SVRE 1.92') === null
      && parseTvMessage('BACKTEST SVRE 1.92 | back 1') === null && parseTvMessage('POP') === null && parseTvMessage('BACK') === null
      && parseTvMessage('POP | pop 1 | tf 1') === null && parseTvMessage('the POP SVRE 1.85') === null && parseTvMessage('| BACK SVRE 1.92') === null
      && parseTvMessage('POPSVRE 1.85') === null);
  check('v48: malformed — an implausible ticker is rejected for a POP and a BACK alike',
    parseTvMessage('POP 123ABC 1.0 | pop 1') === null && parseTvMessage('BACK TOO-LONG-TICKER 1.0 | back 1') === null
      && parseTvMessage({ stage: 'pop' }) === null && parseTvMessage({ stage: 'back', ticker: '9X' }) === null
      && parseTvMessage('{"stage":"pop","ticker":"SVRE"') === null && parseTvMessage({ stage: 'pops', ticker: 'SVRE' }) === null);
  const junk = parseTvMessage('POP SVRE x | sma fifteen 1.66 | ran NaN% | candle ? | pop one | day high NaN% | tf 1');
  check('v48: malformed — unreadable fields read as null, the message still a POP (stored for what it has)', junk?.stage === 'pop' && junk.ticker === 'SVRE'
    && junk.price === null && junk.sma_len === null && junk.sma === null && junk.sma_pct === null && junk.ran_pct === null && junk.candle_tf === null
    && junk.pop_n === null && junk.day_gain === null && junk.tf === '1' && !pastCap(junk), JSON.stringify(junk));
  const junkB = parseTvMessage('BACK SVRE 1.92 | stop | sma 15 | ran % | back | since x | green 2 | tf 1');
  check('v48: malformed — a BACK with empty fields: no stop, basis, `ran`, number, `since` or MACD reading (`green 2` is no reading)', junkB?.stage === 'back'
    && junkB.price === 1.92 && junkB.stop === null && junkB.sma_len === null && junkB.sma === null && junkB.ran_pct === null && junkB.back_n === null
    && junkB.since_n === null && junkB.macd_green === null && !pastCap(junkB), JSON.stringify(junkB));
  check('v48: malformed — `ran` needs its "%", `pop` / `back` a number, and each its "|" (a "pullback 2" field is no `back 2`)',
    parseTvMessage('POP SVRE 1.85 | ran 12.6 | pop x | tf 1')?.ran_pct === null && parseTvMessage('POP SVRE 1.85 | ran 12.6 | pop x | tf 1')?.pop_n === null
      && parseTvMessage('POP SVRE 1.85 ran 12.6% pop 2 tf 1')?.ran_pct === null && parseTvMessage('POP SVRE 1.85 ran 12.6% pop 2 tf 1')?.pop_n === null
      && parseTvMessage('BACK SVRE 1.92 back 2 | since 3')?.back_n === null && parseTvMessage('BACK SVRE 1.92 | pullback 2 | since 3')?.back_n === null);

  // A JSON body: `stage: "pop"` / `"back"` and the signal's field names; the message's short names are read too.
  const pJs = parseTvMessage({ stage: 'pop', ticker: 'SVRE', price: 1.85, svwap: 1.62, spx_pct: 14.2, mvwap: 1.4, px_pct: 32.1, sma_len: 15, sma: 1.66,
    sma_pct: 11.4, ran_pct: 12.6, candle_tf: '1', pop_n: 1, day_gain: 38, vwap_src: '30s', tf: '1' });
  const bJs = parseTvMessage({ stage: 'back', ticker: 'SVRE', price: 1.92, stop: 1.84, svwap: 1.7, spx_pct: 12.9, mvwap: 1.41, px_pct: 36.2, sma_len: 15,
    sma: 1.88, sma_pct: 2.1, ran_pct: 18.4, candle_tf: '1', back_n: 1, since_n: 6, macd_green: true, day_gain: 45, vwap_src: '30s', tf: '1' });
  check('v48: the JSON bodies (stage "pop" / "back", the same field names) read field for field as the messages do',
    pJs != null && p != null && (Object.keys(p) as Array<keyof TvSetupSignal>).every((k) => pJs[k] === p[k]) && Object.keys(pJs).length === Object.keys(p).length
      && bJs != null && b != null && (Object.keys(b) as Array<keyof TvSetupSignal>).every((k) => bJs[k] === b[k]) && Object.keys(bJs).length === Object.keys(b).length,
    `${JSON.stringify(pJs)} ${JSON.stringify(bJs)}`);
  const pShort = parseTvMessage('{"stage":"POP","ticker":"nasdaq:svre","price":"1.85","sma_len":15,"sma":1.66,"ran":12.6,"pop":2,"candle":1,"vwap":"chart","tf":1}');
  const bShort = parseTvMessage({ stage: 'BACK', ticker: 'svre', stop: '1.84', ran: '18.4', back: 2, since: 6, green: 0, candle: '1' });
  check('v48: …JSON text, an exchange prefix and the message\'s short names (ran, pop, back, since, green, candle)', pShort?.stage === 'pop' && pShort.ticker === 'SVRE'
    && pShort.price === 1.85 && pShort.ran_pct === 12.6 && pShort.pop_n === 2 && pShort.back_n === null && pShort.candle_tf === '1' && pShort.vwap_src === 'chart'
    && pShort.tf === '1' && bShort?.stage === 'back' && bShort.ticker === 'SVRE' && bShort.stop === 1.84 && bShort.ran_pct === 18.4 && bShort.back_n === 2
    && bShort.pop_n === null && bShort.since_n === 6 && bShort.macd_green === false && bShort.candle_tf === '1', `${JSON.stringify(pShort)} ${JSON.stringify(bShort)}`);

  // The stage lists and the two ⚙ switches
  check('v48: the stage lists — eleven stages; the menu\'s ten with POP then BACK after TURN, before BROKEN / HELD; both on by default; labels POP and BACK',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.pop === 'POP' && TV_STAGE_LABEL.back === 'BACK'   // SQZ: nineteen
      && JSON.stringify(TV_STAGE_ORDER) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","broken","held"]'
      && TV_STAGE_ORDER.indexOf('pop') === TV_STAGE_ORDER.indexOf('turn') + 1 && TV_STAGE_ORDER.indexOf('back') === TV_STAGE_ORDER.indexOf('pop') + 1
      && TV_STAGE_ORDER.indexOf('tap') === TV_STAGE_ORDER.indexOf('back') + 1 && TV_STAGE_ORDER.indexOf('line') === TV_STAGE_ORDER.indexOf('tap') + 1 && TV_STAGE_ORDER.indexOf('brk') === TV_STAGE_ORDER.indexOf('line') + 1
      && TV_STAGE_ORDER.indexOf('jump') === TV_STAGE_ORDER.indexOf('brk') + 1 && TV_STAGE_ORDER.indexOf('pull') === TV_STAGE_ORDER.indexOf('jump') + 1 && TV_STAGE_ORDER.indexOf('t2') === TV_STAGE_ORDER.indexOf('pull') + 1 && TV_STAGE_ORDER.indexOf('t2h') === TV_STAGE_ORDER.indexOf('t2') + 1 && TV_STAGE_ORDER.indexOf('sqz') === TV_STAGE_ORDER.indexOf('t2h') + 1 && TV_STAGE_ORDER.indexOf('broken') === TV_STAGE_ORDER.indexOf('sqz') + 1
      && DEFAULT_ANNOUNCED.includes('pop') && DEFAULT_ANNOUNCED.includes('back') && !TV_SETUP.quiet_stages.includes('pop') && !TV_SETUP.quiet_stages.includes('back')
      && JSON.stringify(new TvSetupGate().announcedStages()) === '["pullback","cross","retest","ema","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('v48: POP and BACK each have their own switch and are none of the EMA family\'s, the VB\'s or the PULLBACK\'s stages; with TURN they are the basis setups',
    stageSwitch('pop') === 'pop' && stageSwitch('back') === 'back' && new TvSetupGate().announces('pop') && new TvSetupGate().announces('back')
      && (['pop', 'back'] as const).every((s) => !EMA_STAGES.has(s) && !LINE_CROSS_STAGES.has(s) && !VB_STAGES.has(s) && !PULLBACK_STAGES.has(s))
      && JSON.stringify([...BASIS_STAGES]) === '["turn","pop","back"]' && !emaByBand(p!) && !emaByBand(b!)
      && emaLineStage({ stage: 'pop', bb_tf: '45S' }) === 'pop' && emaLineStage({ stage: 'back', bb_tf: '45S' }) === 'back');
  // the operator's switches as v47 stored them (the menu's eight stages then): it never knew POP or BACK
  const v47 = { known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'broken', 'held'], announced: ['pullback', 'band'] };
  check('v48: a list saved before v48 (it knew TURN, not POP or BACK) gives both their default, on — whatever TURN\'s switch says',
    JSON.stringify(readStoredStages(v47)) === '["pullback","band","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...v47, announced: ['pullback', 'band', 'turn'] })) === '["pullback","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...v47, announced: [] })) === '["pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ ...v47, announced: ['turn', 'held'] })) === '["turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz","held"]', JSON.stringify(readStoredStages(v47)));
  check('v48: …a plain list from before 11-13, and a list from before v47, too',
    JSON.stringify(readStoredStages(['pullback'])) === '["pullback","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'rsi', 'dip', 'macd', 'ema', 'band', 'basis', 'broken', 'held'], announced: ['pullback', 'band'] }))
        === '["pullback","band","turn","pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('v48: a saved list that knows POP and BACK keeps them as saved: both off, POP alone, BACK alone (BACK does not follow POP\'s switch), both',
    JSON.stringify(readStoredStages(storedStages(['pullback', 'band']))) === '["pullback","band"]'
      && JSON.stringify(readStoredStages(storedStages(['pullback', 'pop']))) === '["pullback","pop"]'
      && JSON.stringify(readStoredStages(storedStages(['back']))) === '["back"]'
      && JSON.stringify(readStoredStages(storedStages(['turn', 'pop', 'back']))) === '["turn","pop","back"]'
      && JSON.stringify(readStoredStages({ known: [...v47.known, 'pop', 'back'], announced: ['pullback'] })) === '["pullback","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && storedStages(['pullback']).known.includes('pop') && storedStages(['pullback']).known.includes('back'));
  check('v48: …each is unknown on its own: a list that knows POP and not BACK leaves POP as saved and BACK on, and the other way round',
    JSON.stringify(readStoredStages({ known: [...v47.known, 'pop'], announced: [] })) === '["back","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: [...v47.known, 'back'], announced: [] })) === '["pop","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: [...v47.known, 'pop'], announced: ['pop'] })) === '["pop","back","tap","line","brk","jump","pull","t2","t2h","sqz"]');
  check('v48: a posted list keeps POP and BACK, in menu order', JSON.stringify(parseStageList(['held', 'BACK', 'pop', 'pullback'])) === '["pullback","pop","back","held"]'
    && JSON.stringify(parseStageList(['back'])) === '["back"]');

  // The gate: stored always; announced with its switch on, on Momentum (the EMA family's ⚙ rule), up to the cap
  check('v48: the cap is 3 a day on a ticker — a POP by its `pop N`, a BACK by its own `back N`, neither by the other\'s or another setup\'s number',
    TV_SETUP.pp_cap === 3 && !pastCap(p!) && !pastCap({ ...p!, pop_n: 3 }) && pastCap({ ...p!, pop_n: 4 }) && !pastCap({ ...p!, pop_n: null })
      && !pastCap({ ...p!, pop_n: 1, back_n: 9, turn_n: 9, cross_n: 9, bounce_n: 9, retest_n: 9, fails: 9 })
      && !pastCap(b!) && !pastCap({ ...b!, back_n: 3 }) && pastCap({ ...b!, back_n: 4 }) && !pastCap({ ...b!, back_n: null })
      && !pastCap({ ...b!, back_n: 1, pop_n: 9, turn_n: 9, cross_n: 9, bounce_n: 9, retest_n: 9, fails: 9 }));
  check('v48: gate — on Momentum → a POP is announced, a BACK is announced', new TvSetupGate().admit(p!, T0, false, true) === 'notify'
    && new TvSetupGate().admit(b!, T0, false, true) === 'notify');
  const g = new TvSetupGate();
  check('v48: gate — a re-delivery within 20 s is dropped; the next POP three minutes later is a new event (one alert sends it: no copy to merge, no 5-min spacing)',
    g.admit(p!, T0, false, true) === 'notify' && g.admit(p!, T0 + 5, false, true) === 'drop'
      && g.admit({ ...p!, pop_n: 2 }, T0 + 180, false, true) === 'notify' && g.admit({ ...p!, pop_n: 3 }, T0 + 360, false, true) === 'notify');
  check('v48: gate — …the same for a BACK', (() => { const k = new TvSetupGate();
    return k.admit(b!, T0, false, true) === 'notify' && k.admit(b!, T0 + 5, false, true) === 'drop'
      && k.admit({ ...b!, back_n: 2 }, T0 + 180, false, true) === 'notify' && k.admit({ ...b!, back_n: 3 }, T0 + 360, false, true) === 'notify'; })());
  const sameCandle = { ticker: 'SVRE', tf: '1', candle_tf: '1' };
  check('v48: gate — a POP does not dedupe a BACK: one ticker\'s POP and BACK in the same second are both admitted, and each again is its own re-delivery',
    (() => { const k = new TvSetupGate();
      return k.admit({ ...p!, ...sameCandle }, T0, false, true) === 'notify' && k.admit({ ...b!, ...sameCandle }, T0, false, true) === 'notify'
        && k.admit({ ...p!, ...sameCandle }, T0 + 3, false, true) === 'drop' && k.admit({ ...b!, ...sameCandle }, T0 + 3, false, true) === 'drop'; })()
      && (() => { const k = new TvSetupGate();   // the other order
        return k.admit(b!, T0, false, true) === 'notify' && k.admit(p!, T0, false, true) === 'notify'; })());
  const turnSame = { ...parseTvMessage(TURN_MSG)!, ...sameCandle };
  check('v48: gate — a TURN and a BACK on the same candle (same ticker, timeframe and basis timeframe) are both admitted, in either order; with a POP there too',
    (() => { const k = new TvSetupGate();
      return k.admit(turnSame, T0, false, true) === 'notify' && k.admit({ ...b!, ...sameCandle }, T0, false, true) === 'notify'
        && k.admit(turnSame, T0 + 2, false, true) === 'drop' && k.admit({ ...b!, ...sameCandle }, T0 + 2, false, true) === 'drop'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit({ ...b!, ...sameCandle }, T0, false, true) === 'notify' && k.admit(turnSame, T0, false, true) === 'notify'
          && k.admit({ ...p!, ...sameCandle }, T0, false, true) === 'notify'; })());
  check('v48: gate — off Momentum with the rule on (the default) → quiet, though both examples say a day high over +30%',
    new TvSetupGate().emaMomentumOnly() && p!.day_gain! >= TV_SETUP.vb_fresh_gain && b!.day_gain! >= TV_SETUP.vb_fresh_gain
      && new TvSetupGate().admit(p!, T0, false, false) === 'quiet' && new TvSetupGate().admit(b!, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...p!, day_gain: 300 }, T0, false, false) === 'quiet' && new TvSetupGate().admit({ ...b!, day_gain: 300 }, T0, false, false) === 'quiet');
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  check(`v48: gate — off Momentum, the rule off, a day high ≥ +${TV_SETUP.vb_fresh_gain}% → announced; under it or without one, quiet; on the list either way`,
    (['pop', 'back'] as const).every((stage) => { const s = stage === 'pop' ? p! : b!;
      return lax().admit({ ...s, day_gain: TV_SETUP.vb_fresh_gain }, T0, false, false) === 'notify' && lax().admit(s, T0, false, false) === 'notify'
        && lax().admit({ ...s, day_gain: TV_SETUP.vb_fresh_gain - 1 }, T0, false, false) === 'quiet'
        && lax().admit({ ...s, day_gain: null }, T0, false, false) === 'quiet' && lax().admit({ ...s, day_gain: 5 }, T0, false, true) === 'notify'
        && new TvSetupGate().admit({ ...s, day_gain: 5 }, T0, false, true) === 'notify'; }));
  check('v48: gate — `pop 4` → quiet (past the cap): on Momentum, as a fresh runner with the rule off, and with a grade exemption alike; `pop 3` announces',
    new TvSetupGate().admit({ ...p!, pop_n: 4 }, T0, false, true) === 'quiet' && lax().admit({ ...p!, pop_n: 4, day_gain: 264 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...p!, pop_n: 4 }, T0, true, true) === 'quiet' && new TvSetupGate().admit({ ...p!, pop_n: 3 }, T0, false, true) === 'notify');
  check('v48: gate — `back 4` → quiet the same way; `back 3` announces; a BACK is not capped by a `pop` number, nor a POP by a `back` number',
    new TvSetupGate().admit({ ...b!, back_n: 4 }, T0, false, true) === 'quiet' && lax().admit({ ...b!, back_n: 4, day_gain: 264 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...b!, back_n: 4 }, T0, true, true) === 'quiet' && new TvSetupGate().admit({ ...b!, back_n: 3 }, T0, false, true) === 'notify'
      && new TvSetupGate().admit({ ...b!, pop_n: 9 }, T0, false, true) === 'notify' && new TvSetupGate().admit({ ...p!, back_n: 9 }, T0, false, true) === 'notify');
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const x = new TvSetupGate(); x.setAnnounced(stages); return x; };
  const allBut = (off: string) => only(TV_STAGE_ORDER.filter((s) => s !== off));
  check('v48: gate — the POP switch off → a POP is quiet, on Momentum too; the BACK and the TURN still announce',
    allBut('pop').admit(p!, T0, false, true) === 'quiet' && !allBut('pop').announces('pop') && allBut('pop').announces('back')
      && allBut('pop').admit(b!, T0, false, true) === 'notify' && allBut('pop').admit(parseTvMessage(TURN_MSG)!, T0, false, true) === 'notify');
  check('v48: gate — the BACK switch off → a BACK is quiet, on Momentum too; the POP and the TURN still announce',
    allBut('back').admit(b!, T0, false, true) === 'quiet' && !allBut('back').announces('back') && allBut('back').announces('pop')
      && allBut('back').admit(p!, T0, false, true) === 'notify' && allBut('back').admit(parseTvMessage(TURN_MSG)!, T0, false, true) === 'notify');
  check('v48: gate — no other switch announces them: TURN\'s, the EMA\'s, the BAND\'s and PULLBACK\'s on, POP\'s and BACK\'s off → both quiet; everything off → quiet',
    only(['pullback', 'cross', 'retest', 'ema', 'band', 'turn']).admit(p!, T0, false, true) === 'quiet'
      && only(['pullback', 'cross', 'retest', 'ema', 'band', 'turn']).admit(b!, T0, false, true) === 'quiet'
      && only([]).admit(p!, T0, false, true) === 'quiet' && only([]).admit(b!, T0, false, true) === 'quiet');
  check('v48: gate — the POP switch alone on → only the POP announces; the BACK switch alone on → only the BACK (and no TURN with either)',
    only(['pop']).admit(p!, T0, false, true) === 'notify' && only(['pop']).admit(b!, T0, false, true) === 'quiet'
      && only(['pop']).admit(parseTvMessage(TURN_MSG)!, T0, false, true) === 'quiet' && !only(['pop']).announces('turn')
      && only(['back']).admit(b!, T0, false, true) === 'notify' && only(['back']).admit(p!, T0, false, true) === 'quiet'
      && only(['back']).admit(parseTvMessage(TURN_MSG)!, T0, false, true) === 'quiet' && only(['turn']).admit(p!, T0, false, true) === 'quiet'
      && only(['turn']).admit(b!, T0, false, true) === 'quiet');
  check('v48: gate — a BACK is announced on its own conditions: after a POP that was quiet (off the list, switched off, or past the cap), and with no POP at all',
    (() => { const k = new TvSetupGate();   // the POP came while the ticker was off the list
      return k.admit(p!, T0, false, false) === 'quiet' && k.admit(b!, T0 + 360, false, true) === 'notify'; })()
      && (() => { const k = only(TV_STAGE_ORDER.filter((s) => s !== 'pop'));   // the POP switch is off
        return k.admit(p!, T0, false, true) === 'quiet' && k.admit(b!, T0 + 360, false, true) === 'notify'; })()
      && (() => { const k = new TvSetupGate();   // the day's fourth POP, then the day's first BACK
        return k.admit({ ...p!, pop_n: 4 }, T0, false, true) === 'quiet' && k.admit(b!, T0 + 360, false, true) === 'notify'; })()
      && new TvSetupGate().admit(b!, T0, false, true) === 'notify');   // the script never sent the POP (not a gainer then)
  check('v48: gate — …and the other way round: a quiet BACK takes nothing from the next POP or BACK',
    (() => { const k = new TvSetupGate();
      return k.admit(b!, T0, false, false) === 'quiet' && k.admit({ ...p!, pop_n: 2 }, T0 + 240, false, true) === 'notify'
        && k.admit({ ...b!, back_n: 2 }, T0 + 480, false, true) === 'notify'; })());
  check('v48: gate — the key carries the ticker, the stage and the basis\'s timeframe: another basis timeframe or another ticker is its own event',
    (() => { const k = new TvSetupGate();
      return k.admit(p!, T0, false, true) === 'notify' && k.admit({ ...p!, candle_tf: '2' }, T0, false, true) === 'notify'
        && k.admit({ ...p!, ticker: 'APUS' }, T0, false, true) === 'notify' && k.admit(b!, T0, false, true) === 'notify'
        && k.admit({ ...b!, candle_tf: '2' }, T0, false, true) === 'notify'
        && k.admit(p!, T0 + 1, false, true) === 'drop' && k.admit({ ...p!, candle_tf: '2' }, T0 + 1, false, true) === 'drop'
        && k.admit({ ...b!, candle_tf: '2' }, T0 + 1, false, true) === 'drop'
        && k.admit(p!, T0 + TV_SETUP.vb_dup_sec + 1, false, true) === 'notify' && k.admit(b!, T0 + TV_SETUP.vb_dup_sec + 1, false, true) === 'notify'; })());
  check('v48: the other stages\' gates are as they were: a TURN on Momentum announces and off it is quiet; a CROSS off the list with a +30% day high announces; a PULLBACK announces',
    new TvSetupGate().admit(parseTvMessage(TURN_MSG)!, T0, false, true) === 'notify' && new TvSetupGate().admit(parseTvMessage(TURN_MSG)!, T0, false, false) === 'quiet'
      && new TvSetupGate().admit(parseTvMessage('CROSS OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.0 (+1.1%) | open 7.9 | line session | candle 5 | bb 45S | cross 1 | day high +31% | tf 30S')!, T0, false, false) === 'notify'
      && new TvSetupGate().admit(pb, T0, false, false) === 'notify');

  // Telegram: the texts for the two example messages, whole
  const momo = { change_pct: 24.1, grade: 'B+', float_m: 3.2 };
  const links = '<a href="https://www.tradingview.com/chart/?symbol=NASDAQ%3ASVRE">TradingView</a> · <a href="https://finviz.com/quote.ashx?t=SVRE">Finviz</a>';
  const popHtml = formatTvSetupAlert(p!, 'NASDAQ:SVRE', momo);
  check('v48: Telegram — the POP example\'s text, whole: a heads-up with no entry (the entry is the BACK), the price, how far the run\'s high got, the basis, the day high',
    popHtml === ['⭐ 📐 💥 <b>POP</b>  <b>SVRE</b>  $1.85',
      '<i>a pop: the run\'s high got 12.6% above its 1m basis (SMA 15) — a heads-up, no entry: the entry is the BACK, the first pullback to the basis</i>',
      'pop 1 today (first)',
      'basis $1.66 (+11.4%) · sVWAP $1.62 (+14.2%) · mVWAP $1.40 (+32.1%)',
      '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M',
      'day high +38% · tf 1',
      links].join('\n'), popHtml);
  const backHtml = formatTvSetupAlert(b!, 'NASDAQ:SVRE', momo);
  check('v48: Telegram — the BACK example\'s text, whole: the entry, the stop with its distance, the day\'s number, how far the run\'s high got, the candles after the POP, the MACD, the basis',
    backHtml === ['⭐ 📐 🎯 <b>BACK</b>  <b>SVRE</b>  $1.92',
      '<i>the first pullback after the pop: price came back to its 1m basis (SMA 15) and bounced (at the 1m close) — the entry</i>',
      'stop $1.84 (-4.2%, under the pullback\'s low) · back 1 today (first) · the run\'s high got 18.4% above the basis · 6 candles after the POP · MACD green',
      'basis $1.88 (+2.1%) · sVWAP $1.70 (+12.9%) · mVWAP $1.41 (+36.2%)',
      '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M',
      'day high +45% · tf 1',
      links].join('\n'), backHtml);
  check('v48: Telegram — a POP names no stop and no MACD, and says it is not the entry; a BACK does not call itself a heads-up',
    !popHtml.includes('stop') && !popHtml.includes('MACD') && !popHtml.includes('candles after') && popHtml.includes('a heads-up, no entry')
      && popHtml.includes('the entry is the BACK') && !backHtml.includes('heads-up') && backHtml.includes('— the entry</i>')
      && [popHtml, backHtml].every((h) => !h.includes('null') && !h.includes('undefined') && !h.includes('weak') && !h.includes('EMA') && !h.includes('yVWAP')));
  check('v48: Telegram — the icons are POP 💥 and BACK 🎯, each unlike every other stage\'s',
    (() => { const sample: Record<string, string> = {
      pullback: 'PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 1 | tf 1', broken: 'BROKEN X 1.0 | line session | touch 1 | tf 1',
      held: 'HELD X 1.0 | line session | touch 1 | tf 1', cross: 'CROSS X 1.0 | candle 5 | bb 2 | cross 1 | tf 30S',
      retest: 'RETEST X 1.0 | stop 0.97 | line session | candle 5 | bb 45S | retest 1 | tf 30S', ema: 'EMA X 1.0 | ema 9 1.0 | line session | candle 3 | cross 1 | tf 30S',
      bounce: 'BOUNCE X 1.0 | stop 0.9 | ema 9 0.99 | line session | from ema | candle 3 | bounce 1 | since 2 | tf 30S', turn: TURN_MSG };
      const icon = (m: string) => /^📐 (\S+) <b>/.exec(formatTvSetupAlert(parseTvMessage(m)!, 'X', null))?.[1] ?? '?';
      const others = Object.values(sample).map(icon);
      return icon(POP_MSG) === '💥' && icon(BACK_MSG) === '🎯' && !others.includes('💥') && !others.includes('🎯') && !others.includes('?'); })());
  const popCap = formatTvSetupAlert({ ...pFull!, pop_n: 4 }, 'NASDAQ:OMH', null);
  check('v48: Telegram — a POP past the cap, with the year line and an after-hours gain, a 2m basis, off Momentum (no ⭐)',
    popCap.startsWith('📐 💥 <b>POP</b>  <b>OMH</b>  $8.09\n') && popCap.includes('the run\'s high got 11.0% above its 2m basis (SMA 20)')
      && popCap.includes('\npop 4 today — past the cap\n')
      && popCap.includes('\nbasis $7.30 (+10.8%) · sVWAP $8.01 (+1.0%) · mVWAP $7.50 (+7.9%) · yVWAP $9.20 (-12.1%)\n')
      && popCap.includes('not on our Momentum list') && popCap.includes('day high +41% · after hours +12% · tf 2') && !popCap.includes('⭐'), popCap);
  const backCap = formatTvSetupAlert({ ...bFull!, back_n: 4 }, 'NASDAQ:OMH', null);
  check('v48: Telegram — a BACK past the cap, the MACD not green, the year line, a 2m basis, off Momentum',
    backCap.startsWith('📐 🎯 <b>BACK</b>  <b>OMH</b>  $8.09\n') && backCap.includes('price came back to its 2m basis (SMA 20) and bounced (at the 2m close)')
      && backCap.includes('\nstop $7.95 (-1.7%, under the pullback\'s low) · back 4 today — past the cap · the run\'s high got 0.5% above the basis · 20 candles after the POP · MACD not green\n')
      && backCap.includes('\nbasis $8.05 (+0.5%) · sVWAP $8.01 (+1.0%) · mVWAP $7.50 (+7.9%) · yVWAP $9.20 (-12.1%)\n')
      && backCap.includes('not on our Momentum list') && backCap.includes('day high +41% · after hours +12% · tf 2') && !backCap.includes('⭐'), backCap);
  const pBareHtml = formatTvSetupAlert(pBare!, 'APUS', null);
  const bBareHtml = formatTvSetupAlert(bBare!, 'APUS', null);
  check('v48: Telegram — without VWAP lines or a day high: the basis alone, "pop 2 today", "1 candle"',
    pBareHtml.includes('\npop 2 today\n') && pBareHtml.includes('\nbasis $1.38 (+10.1%)\n') && !pBareHtml.includes('VWAP $') && !pBareHtml.includes('day high')
      && bBareHtml.includes('back 2 today · the run\'s high got 14.0% above the basis · 1 candle after the POP · MACD green')
      && bBareHtml.includes('\nbasis $1.48 (+1.4%)\n') && !bBareHtml.includes('VWAP $')
      && [pBareHtml, bBareHtml].every((h) => !h.includes('null') && !h.includes('undefined')), `${pBareHtml}\n${bBareHtml}`);
  const pJsHtml = formatTvSetupAlert(parseTvMessage({ stage: 'pop', ticker: 'SVRE' })!, 'SVRE', null);
  const bJsHtml = formatTvSetupAlert(parseTvMessage({ stage: 'back', ticker: 'SVRE' })!, 'SVRE', null);
  check('v48: Telegram — a bare JSON POP / BACK renders without levels, numbers, null or undefined; the POP still says it is no entry',
    pJsHtml.includes('<b>POP</b>  <b>SVRE</b>') && pJsHtml.includes('the run\'s high got well above its ? basis (SMA ?)') && pJsHtml.includes('a heads-up, no entry')
      && !pJsHtml.includes('today') && !pJsHtml.includes('basis $') && bJsHtml.includes('<b>BACK</b>  <b>SVRE</b>') && !bJsHtml.includes('stop')
      && !bJsHtml.includes('MACD') && !bJsHtml.includes('basis $') && !bJsHtml.includes('today') && !bJsHtml.includes('got')
      && [pJsHtml, bJsHtml].every((h) => !h.includes('null') && !h.includes('undefined')), `${pJsHtml}\n${bJsHtml}`);
  check('v48: Telegram — the TURN\'s text is as it was (it shares the levels line with the POP and the BACK)',
    formatTvSetupAlert(parseTvMessage(TURN_MSG)!, 'NASDAQ:NIVF', momo).includes('\nbasis $0.0207 (+2.9%) · sVWAP $0.0211 (+0.9%) · mVWAP $0.0230 (-7.4%)\n'));

  // The Telegram slugs: the poller mutes a stage's push by `tv_<stage>` (ALERTS_DISABLED), so the two new ones are tv_pop and tv_back
  process.env.ALERTS_DISABLED = 'tv_pop, TV_BACK';
  check('v48: the slugs tv_pop and tv_back are muted one by one through ALERTS_DISABLED (the others are not touched)',
    alertDisabled('tv_pop') && alertDisabled('tv_back') && !alertDisabled('tv_turn') && !alertDisabled('tv_setup') && !alertDisabled('tv_pullback'));
  {
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src/services');
    const telegramSrc = readFileSync(resolve(srcDir, 'telegram.ts'), 'utf8');
    const pollerSrc = readFileSync(resolve(srcDir, 'poller.ts'), 'utf8');
    check('v48: …AlertComponent names both, and the poller builds a setup\'s slug from its stage (`tv_${sig.stage}`) and stores popFields in both the alert and its row',
      /\|\s*'tv_pop'/.test(telegramSrc) && /\|\s*'tv_back'/.test(telegramSrc) && /\|\s*'tv_turn'/.test(telegramSrc)
        && pollerSrc.includes('const stageSlug = `tv_${sig.stage}` as AlertComponent;') && pollerSrc.includes('!alertDisabled(stageSlug)')
        && (pollerSrc.match(/\.\.\.popFields\(sig\),/g) ?? []).length === 2 && (pollerSrc.match(/\.\.\.turnFields\(sig\),/g) ?? []).length === 2);
  }

  // What a POP row and a BACK row store (tier_events meta), and what a reloaded page reads back (GET /api/screener/alerts)
  // v49: popFields also stores `weak` (false for these two v48 messages, which carry no `| weak`), so a POP row has seven
  // fields and a BACK row ten. Until v49 these three checks pinned six and nine, the same fields without `weak`.
  // v50: and `tv_rv1` / `tv_rv5`, the stock's RVol at the POP (null here: these messages carry no `| rvol1` / `| rvol5`),
  // so nine and twelve. Until v50 the two JSONs below ended at `weak: false`, and the two counts after them were 7 and 10.
  const pRow = popFields(p!);
  const bRow = popFields(b!);
  check('v48: a POP row stores its six fields (popFields), (v49) `weak` and (v50) `tv_rv1` / `tv_rv5` — no stop, `since` or MACD reading',
    JSON.stringify(pRow) === JSON.stringify({ candle_tf: '1', sma_len: 15, sma: 1.66, sma_pct: 11.4, ran_pct: 12.6, pop_n: 1, weak: false, tv_rv1: null, tv_rv5: null })
      && !('stop' in pRow) && !('since_n' in pRow) && !('macd_green' in pRow) && !('back_n' in pRow), JSON.stringify(pRow));
  check('v48: a BACK row stores its nine fields, (v49) `weak` and (v50) `tv_rv1` / `tv_rv5`',
    JSON.stringify(bRow) === JSON.stringify({ candle_tf: '1', stop: 1.84, since_n: 6, sma_len: 15, sma: 1.88, sma_pct: 2.1, ran_pct: 18.4, back_n: 1, macd_green: true, weak: false, tv_rv1: null, tv_rv5: null })
      && !('pop_n' in bRow), JSON.stringify(bRow));
  check('v48: …other stages store none of them (popFields), and a POP or a BACK none of the TURN\'s, the VB\'s or the EMA family\'s',
    Object.keys(popFields(pb)).length === 0 && Object.keys(popFields(parseTvMessage(TURN_MSG)!)).length === 0
      && Object.keys(popFields(parseTvMessage('CROSS X 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')!)).length === 0
      && [p!, b!].every((s) => Object.keys(turnFields(s)).length === 0 && Object.keys(vbFields(s)).length === 0 && Object.keys(emaFields(s)).length === 0));
  check('v48: …a POP row has no stop even if a stop were read off the message',
    !('stop' in popFields({ ...p!, stop: 1.7, since_n: 2, macd_green: true })) && !('since_n' in popFields({ ...p!, stop: 1.7, since_n: 2, macd_green: true }))
      && !('macd_green' in popFields({ ...p!, stop: 1.7, since_n: 2, macd_green: true })));
  const pStored = storedSetupFields({ stage: 'pop', price: 1.85, svwap: 1.62, tf: '1', ...pRow });
  const bStored = storedSetupFields({ stage: 'back', price: 1.92, svwap: 1.7, tf: '1', ...bRow });
  check('v48: storedSetupFields copies a POP row\'s fields back — ran_pct and pop_n as numbers, with the basis and its timeframe, (v49) `weak` as a boolean and (v50) `tv_rv1` / `tv_rv5` (null) — and nothing else',
    pStored.ran_pct === 12.6 && pStored.pop_n === 1 && pStored.sma_len === 15 && pStored.sma === 1.66 && pStored.sma_pct === 11.4 && pStored.candle_tf === '1'
      && pStored.weak === false && pStored.tv_rv1 === null && pStored.tv_rv5 === null
      && Object.keys(pStored).length === 9 && !('stop' in pStored) && !('back_n' in pStored) && !('macd_green' in pStored), JSON.stringify(pStored));
  check('v48: …and a BACK row\'s — ran_pct and back_n as numbers, macd_green as a boolean, with stop, since_n, the basis and its timeframe, (v49) `weak` and (v50) `tv_rv1` / `tv_rv5` (null)',
    bStored.ran_pct === 18.4 && bStored.back_n === 1 && bStored.stop === 1.84 && bStored.since_n === 6 && bStored.macd_green === true && bStored.sma_len === 15
      && bStored.sma === 1.88 && bStored.sma_pct === 2.1 && bStored.candle_tf === '1' && bStored.weak === false && bStored.tv_rv1 === null && bStored.tv_rv5 === null
      && Object.keys(bStored).length === 12 && !('pop_n' in bStored), JSON.stringify(bStored));
  check('v48: …the round trip is exact: what each row stored is what the reloaded page reads, field for field',
    Object.keys(pRow).length === Object.keys(pStored).length && Object.keys(pRow).every((k) => pStored[k] === (pRow as Record<string, unknown>)[k])
      && Object.keys(bRow).length === Object.keys(bStored).length && Object.keys(bRow).every((k) => bStored[k] === (bRow as Record<string, unknown>)[k]),
    `${JSON.stringify(pStored)} ${JSON.stringify(bStored)}`);
  check('v48: …`green 0` comes back false; a row without a reading has it as null; junk reads as null',
    storedSetupFields({ stage: 'back', ...popFields(red!) }).macd_green === false
      && storedSetupFields({ stage: 'back', ...popFields(parseTvMessage(BACK_MSG.replace(' | green 1', ''))!) }).macd_green === null
      && storedSetupFields({ stage: 'pop', ...popFields(junk!) }).ran_pct === null && 'ran_pct' in storedSetupFields({ stage: 'pop', ...popFields(junk!) })
      && storedSetupFields({ ran_pct: '12.6', pop_n: 'x', back_n: null }).ran_pct === null && storedSetupFields({ ran_pct: '12.6', pop_n: 'x', back_n: null }).pop_n === null
      && storedSetupFields({ ran_pct: '12.6', pop_n: 'x', back_n: null }).back_n === null);
  const popOnly = ['ran_pct', 'pop_n', 'back_n'] as const;
  check('v48: …a row of another stage gets none of the three, and a stored row\'s stage reads `pop` / `back`',
    popOnly.every((k) => !(k in storedSetupFields({ stage: 'turn', ...turnFields(parseTvMessage(TURN_MSG)!) })))
      && popOnly.every((k) => !(k in storedSetupFields({ stage: 'pullback', touch: 1, line: 'session' })))
      && popOnly.every((k) => !(k in storedSetupFields({ stage: 'cross', ...vbFields(parseTvMessage('CROSS X 1.0 | candle 5 | bb 2 | cross 1 | tf 30S')!) })))
      && storedStage({ stage: 'pop', ...pRow }) === 'pop' && storedStage({ stage: 'back', ...bRow }) === 'back'
      && storedStage({ stage: 'back', bb_tf: '45S' }) === 'back' && storedStage({ stage: 'pop', basis: 1.66 }) === 'pop');
}

// v49 (operator, 2026-11-26, with two POPs of RAYA: 04:27 New York off a flat base with almost no volume, "suitable",
// and 11:10 at the end of a slow climb on steady volume, "not": "the rvol for that moment should be very high … the
// stocks which are almost without volume, suddenly started popping up. I think we should focus on only such moves"):
// the POP's volume test. Every POP and BACK message carries `| vol <n>x` right after `| ran …%` (the largest volume among
// the POP candle and the two candles before it ÷ the average of the 20 candles before those three; a BACK carries its
// POP's), read into `vol_x` like a PULLBACK's, though it is another reading. A POP that fails the script's test, and the
// BACK after it, carry `| weak` (after `pop N` / `green N`, before `day high`): stored, never announced, whatever the ⚙
// switches, the Momentum rule and the cap say. A weak one takes no number, so its `pop N` / `back N` is the day's count
// so far (it can be 0) and it is never past the cap. The TURN has no weak notion and is as it was.
// The first three are the examples in the script's comments (checked against them in the Contract section below). The
// weak one's reading was `vol 5x` until the script redefined the reading the same day (one candle against the 20 before
// it then); RAYA's 11:10 POP reads 6.2x by the new one.
const POP_VOL_MSG = 'POP RAYA 0.58 | sVWAP 0.47 (+23.4%) | sma 15 0.46 (+26.1%) | ran 31.5% | vol 212.4x | candle 1 | pop 1 | day high +29% | vwap 30s | tf 1';
const POP_WEAK_MSG = 'POP RAYA 0.73 | sVWAP 0.71 (+2.8%) | sma 15 0.68 (+7.4%) | ran 10.5% | vol 6.2x | candle 1 | pop 1 | weak | day high +120% | vwap 30s | tf 1';
const BACK_VOL_MSG = 'BACK RAYA 0.91 | stop 0.82 | sVWAP 0.88 (+3.4%) | sma 15 0.9 (+1.1%) | ran 150.2% | vol 212.4x | candle 1 | back 1 | since 11 | green 1 | day high +156% | vwap 30s | tf 1';
// The BACK after a weak POP, as the script's ppMsg() writes it (no example of it in the script's comments): `| weak`
// after `green N`, `back 0` because it takes no number, and its POP's reading.
const BACK_WEAK_MSG = 'BACK RAYA 0.76 | stop 0.7 | sVWAP 0.72 (+5.6%) | sma 15 0.74 (+2.7%) | ran 14.2% | vol 6.2x | candle 1 | back 0 | since 4 | green 1 | weak | day high +120% | vwap 30s | tf 1';
// The script prints `vol` to one decimal ("#.#") and tests the unrounded reading, so a POP whose reading is 9.96 (under
// the minimum of 10) arrives as `vol 10x` and weak. Weak is the message's `| weak` alone, never the server's reading of `vol`.
const POP_EDGE_MSG = 'POP RAYA 0.73 | sVWAP 0.71 (+2.8%) | sma 15 0.68 (+7.4%) | ran 10.5% | vol 10x | candle 1 | pop 1 | weak | day high +120% | vwap 30s | tf 1';
const BACK_EDGE_MSG = 'BACK RAYA 0.76 | stop 0.7 | sVWAP 0.72 (+5.6%) | sma 15 0.74 (+2.7%) | ran 14.2% | vol 10x | candle 1 | back 0 | since 4 | green 1 | weak | day high +120% | vwap 30s | tf 1';
console.log('POP and BACK: the volume test (v49, 2026-11-26)');
{
  const T0 = 1_795_700_000;
  const ps = parseTvMessage(POP_VOL_MSG);    // a strong POP
  const pw = parseTvMessage(POP_WEAK_MSG);   // a weak POP
  const bs = parseTvMessage(BACK_VOL_MSG);   // a strong BACK
  const bw = parseTvMessage(BACK_WEAK_MSG);  // the BACK after a weak POP
  const turn = parseTvMessage(TURN_MSG)!;

  // The messages
  check('v49: the POP example parses — `vol 212.4x` after `ran` reads into vol_x, not weak, and every other field as before',
    ps?.stage === 'pop' && ps.ticker === 'RAYA' && ps.price === 0.58 && ps.svwap === 0.47 && ps.spx_pct === 23.4 && ps.mvwap === null && ps.px_pct === null
      && ps.yvwap === null && ps.sma_len === 15 && ps.sma === 0.46 && ps.sma_pct === 26.1 && ps.ran_pct === 31.5 && ps.vol_x === 212.4 && ps.candle_tf === '1'
      && ps.pop_n === 1 && ps.weak === false && ps.day_gain === 29 && ps.ah_gain === null && ps.vwap_src === '30s' && ps.tf === '1' && ps.stop === null
      && ps.since_n === null && ps.macd_green === null && ps.back_n === null && ps.run_pct === null, JSON.stringify(ps));
  check('v49: the weak POP example parses — `vol 6.2x`, `| weak` after `pop 1` (the count so far, this one not in it)',
    pw?.stage === 'pop' && pw.ticker === 'RAYA' && pw.price === 0.73 && pw.svwap === 0.71 && pw.spx_pct === 2.8 && pw.sma_len === 15 && pw.sma === 0.68
      && pw.sma_pct === 7.4 && pw.ran_pct === 10.5 && pw.vol_x === 6.2 && pw.candle_tf === '1' && pw.pop_n === 1 && pw.weak === true && pw.day_gain === 120
      && pw.vwap_src === '30s' && pw.tf === '1' && pw.stop === null && pw.back_n === null, JSON.stringify(pw));
  check('v49: the BACK example parses — its POP\'s `vol 212.4x`, not weak, and every other field as before',
    bs?.stage === 'back' && bs.ticker === 'RAYA' && bs.price === 0.91 && bs.stop === 0.82 && bs.svwap === 0.88 && bs.spx_pct === 3.4 && bs.mvwap === null
      && bs.sma_len === 15 && bs.sma === 0.9 && bs.sma_pct === 1.1 && bs.ran_pct === 150.2 && bs.vol_x === 212.4 && bs.candle_tf === '1' && bs.back_n === 1
      && bs.since_n === 11 && bs.macd_green === true && bs.weak === false && bs.day_gain === 156 && bs.vwap_src === '30s' && bs.tf === '1' && bs.pop_n === null,
    JSON.stringify(bs));
  check('v49: a weak BACK parses — `| weak` after `green 1`, `back 0` (it takes no number), its POP\'s `vol 6.2x`',
    bw?.stage === 'back' && bw.ticker === 'RAYA' && bw.price === 0.76 && bw.stop === 0.7 && bw.svwap === 0.72 && bw.spx_pct === 5.6 && bw.sma === 0.74
      && bw.sma_pct === 2.7 && bw.ran_pct === 14.2 && bw.vol_x === 6.2 && bw.candle_tf === '1' && bw.back_n === 0 && bw.since_n === 4 && bw.macd_green === true
      && bw.weak === true && bw.day_gain === 120 && bw.vwap_src === '30s' && bw.tf === '1' && bw.pop_n === null, JSON.stringify(bw));
  check('v49: a weak POP that is the day\'s first carries `pop 0`, and a weak BACK with a red MACD reads `green 0`',
    parseTvMessage(POP_WEAK_MSG.replace('pop 1', 'pop 0'))?.pop_n === 0 && parseTvMessage(POP_WEAK_MSG.replace('pop 1', 'pop 0'))?.weak === true
      && parseTvMessage(BACK_WEAK_MSG.replace('green 1', 'green 0'))?.macd_green === false && parseTvMessage(BACK_WEAK_MSG.replace('green 1', 'green 0'))?.weak === true);
  const p48 = parseTvMessage(POP_MSG)!;
  const b48 = parseTvMessage(BACK_MSG)!;
  check('v49: the v48 messages (no `vol`, no `weak`) still parse: no reading, not weak', p48.stage === 'pop' && p48.vol_x === null && p48.weak === false
    && p48.pop_n === 1 && p48.ran_pct === 12.6 && b48.stage === 'back' && b48.vol_x === null && b48.weak === false && b48.back_n === 1 && b48.ran_pct === 18.4);
  check('v49: a v49 POP without `| vol` (the script leaves the piece out when it has no reading: `if not na(ppPopVol)`): no reading, and not weak for that',
    parseTvMessage(POP_VOL_MSG.replace(' | vol 212.4x', ''))?.vol_x === null && parseTvMessage(POP_VOL_MSG.replace(' | vol 212.4x', ''))?.weak === false
      && parseTvMessage(POP_VOL_MSG.replace(' | vol 212.4x', ''))?.ran_pct === 31.5 && parseTvMessage(POP_VOL_MSG.replace(' | vol 212.4x', ''))?.candle_tf === '1');
  // The number is what Pine's "#.#" prints: "5", "34.5", "0" for a reading under 0.05, and ".5" is read as well.
  const volOf = (m: string, v: string) => parseTvMessage(m.replace(/vol [0-9.]+x/, `vol ${v}`))?.vol_x;
  const PB_VOL = 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1';
  check('v49: the `vol` number\'s styles — "0x", ".5x", "0.5x", "34.5x", "1234x", "5.0x" — read alike in a POP, a BACK and a PULLBACK (the same piece)',
    [POP_VOL_MSG, BACK_VOL_MSG, PB_VOL].every((m) => volOf(m, '0x') === 0 && volOf(m, '.5x') === 0.5 && volOf(m, '0.5x') === 0.5 && volOf(m, '34.5x') === 34.5
      && volOf(m, '1234x') === 1234 && volOf(m, '5.0x') === 5 && volOf(m, '212.4X') === 212.4)
      && parseTvMessage(PB_VOL)?.vol_x === 0.6 && parseTvMessage(PB_VOL)?.stage === 'pullback');
  check('v49: …an unreadable one is no reading, and the rest of the message still parses ("vol x", "vol 12" without its x, "vol NaNx", "vol -3x")',
    ['x', '12', 'NaNx', '-3x', ''].every((v) => { const s = parseTvMessage(POP_VOL_MSG.replace('vol 212.4x', `vol ${v}`));
      return s?.stage === 'pop' && s.vol_x === null && s.ran_pct === 31.5 && s.candle_tf === '1' && s.pop_n === 1 && s.weak === false && s.day_gain === 29; }));
  check('v49: `weak` is read after a "|" only, wherever it stands: a POP or a BACK on a ticker named WEAK or VOL is not weak and has no reading of the name\'s making',
    parseTvMessage(POP_MSG.replace('SVRE', 'WEAK'))?.weak === false && parseTvMessage(BACK_MSG.replace('SVRE', 'WEAK'))?.weak === false
      && parseTvMessage(POP_MSG.replace('SVRE', 'VOL'))?.vol_x === null && parseTvMessage(POP_MSG.replace('SVRE', 'VOL'))?.price === 1.85
      && parseTvMessage(POP_VOL_MSG.replace('RAYA', 'VOL'))?.vol_x === 212.4 && parseTvMessage(POP_VOL_MSG.replace('RAYA', 'VOL'))?.ticker === 'VOL'
      && parseTvMessage(POP_WEAK_MSG.replace('RAYA', 'WEAK'))?.weak === true && parseTvMessage(POP_WEAK_MSG.replace('RAYA', 'WEAK'))?.ticker === 'WEAK'
      && parseTvMessage(POP_VOL_MSG.replace(' | tf 1', ' | tf 1 | weak'))?.weak === true && parseTvMessage(POP_VOL_MSG.replace('pop 1', 'pop 1 weak'))?.weak === false);
  // A JSON body: `vol_x` and `weak` by the signal's field names
  const pwJs = parseTvMessage({ stage: 'pop', ticker: 'RAYA', price: 0.73, svwap: 0.71, spx_pct: 2.8, sma_len: 15, sma: 0.68, sma_pct: 7.4, ran_pct: 10.5,
    vol_x: 6.2, candle_tf: '1', pop_n: 1, weak: true, day_gain: 120, vwap_src: '30s', tf: '1' });
  const bsJs = parseTvMessage({ stage: 'back', ticker: 'RAYA', price: 0.91, stop: 0.82, svwap: 0.88, spx_pct: 3.4, sma_len: 15, sma: 0.9, sma_pct: 1.1,
    ran_pct: 150.2, vol_x: 212.4, candle_tf: '1', back_n: 1, since_n: 11, macd_green: true, day_gain: 156, vwap_src: '30s', tf: '1' });
  check('v49: the JSON bodies (with `vol_x`, and `weak: true` for the weak one) read field for field as the messages do',
    pwJs != null && pw != null && (Object.keys(pw) as Array<keyof TvSetupSignal>).every((k) => pwJs[k] === pw[k]) && Object.keys(pwJs).length === Object.keys(pw).length
      && bsJs != null && bs != null && (Object.keys(bs) as Array<keyof TvSetupSignal>).every((k) => bsJs[k] === bs[k]) && Object.keys(bsJs).length === Object.keys(bs).length,
    `${JSON.stringify(pwJs)} ${JSON.stringify(bsJs)}`);
  check('v49: …in JSON only a literal `true` is weak ("true", 1, "weak" and nothing are not), and `vol_x` reads a number or a numeric string',
    ['true', 1, 'weak', null, undefined, false].every((v) => parseTvMessage({ stage: 'pop', ticker: 'RAYA', weak: v })?.weak === false)
      && parseTvMessage({ stage: 'back', ticker: 'RAYA', weak: true })?.weak === true
      && parseTvMessage({ stage: 'pop', ticker: 'RAYA', vol_x: '212.4' })?.vol_x === 212.4 && parseTvMessage({ stage: 'pop', ticker: 'RAYA', vol_x: 0 })?.vol_x === 0
      && parseTvMessage({ stage: 'pop', ticker: 'RAYA', vol_x: '5x' })?.vol_x === null && parseTvMessage({ stage: 'pop', ticker: 'RAYA' })?.vol_x === null);

  // Which stages can be weak
  check('v49: POP and BACK are the POP setup\'s stages, and with the EMA family the stages a message may call weak; the TURN, the VB\'s and the PULLBACK\'s are not',
    JSON.stringify([...POP_STAGES]) === '["pop","back"]' && JSON.stringify([...WEAK_STAGES]) === '["ema","bounce","band","pop","back","tap","line","brk","jump","pull","t2"]'   // v57–v68: and TAP, LINE, BRK, JUMP, PULL, 2T
      && [...POP_STAGES].every((s) => BASIS_STAGES.has(s)) && !POP_STAGES.has('turn') && !WEAK_STAGES.has('turn')
      && [...VB_STAGES, ...PULLBACK_STAGES].every((s) => !WEAK_STAGES.has(s)) && [...EMA_STAGES].every((s) => WEAK_STAGES.has(s)));
  check('v49: isWeak — a POP, a BACK, an EMA cross, a band cross and a BOUNCE marked weak are; unmarked ones are not; a TURN, a CROSS, a RETEST or a PULLBACK never is, marked or not',
    isWeak(pw!) && isWeak(bw!) && !isWeak(ps!) && !isWeak(bs!) && !isWeak(p48) && !isWeak(b48)
      && (['ema', 'band', 'bounce', 'pop', 'back'] as const).every((stage) => isWeak({ stage, weak: true }) && !isWeak({ stage, weak: false }) && !isWeak({ stage }))
      && (['turn', 'cross', 'retest', 'pullback', 'broken', 'held'] as const).every((stage) => !isWeak({ stage, weak: true }) && !isWeak({ stage })));

  // The gate: a weak one is stored (admitted) and never announced
  check('v49: gate — a weak POP on Momentum → quiet; a weak BACK on Momentum → quiet', new TvSetupGate().admit(pw!, T0, false, true) === 'quiet'
    && new TvSetupGate().admit(bw!, T0, false, true) === 'quiet');
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const x = new TvSetupGate(); x.setAnnounced(stages); return x; };
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  check('v49: gate — …whatever the ⚙ switches say: every stage on, POP and BACK alone on, only its own on',
    [pw!, bw!].every((s) => only([...TV_STAGE_ORDER]).admit(s, T0, false, true) === 'quiet' && only(['pop', 'back']).admit(s, T0, false, true) === 'quiet'
      && only([s.stage]).admit(s, T0, false, true) === 'quiet' && only([s.stage]).announces(s.stage)));
  check('v49: gate — …whatever the Momentum rule says: on the list, off it, and off it with the rule off and a day high over +30% (both examples say +120%)',
    [pw!, bw!].every((s) => s.day_gain! >= TV_SETUP.vb_fresh_gain && new TvSetupGate().admit(s, T0, false, true) === 'quiet'
      && new TvSetupGate().admit(s, T0, false, false) === 'quiet' && lax().admit(s, T0, false, false) === 'quiet' && lax().admit(s, T0, false, true) === 'quiet'
      && lax().admit({ ...s, day_gain: 900 }, T0, false, false) === 'quiet'));
  check('v49: gate — …whatever the cap says: with a count so far of 0, 1, 3 (the cap) or 4, and with a grade exemption',
    [0, 1, TV_SETUP.pp_cap, TV_SETUP.pp_cap + 1].every((n) => new TvSetupGate().admit({ ...pw!, pop_n: n }, T0, false, true) === 'quiet'
      && new TvSetupGate().admit({ ...bw!, back_n: n }, T0, false, true) === 'quiet'
      && new TvSetupGate().admit({ ...pw!, pop_n: n }, T0, true, true) === 'quiet' && new TvSetupGate().admit({ ...bw!, back_n: n }, T0, true, true) === 'quiet'));
  check('v49: gate — a weak one is stored, not thrown away: its verdict is quiet (never drop, log or flood), and its own re-delivery within 20 s is dropped',
    (() => { const k = new TvSetupGate();
      return k.admit(pw!, T0, false, true) === 'quiet' && k.admit(pw!, T0 + 5, false, true) === 'drop' && k.admit(bw!, T0, false, true) === 'quiet'
        && k.admit(bw!, T0 + 5, false, true) === 'drop' && k.admit(pw!, T0 + TV_SETUP.vb_dup_sec + 1, false, true) === 'quiet'; })());
  check('v49: gate — the strong ones as before: on Momentum announced, a re-delivery dropped, the next one a new event',
    (() => { const k = new TvSetupGate();
      return k.admit(ps!, T0, false, true) === 'notify' && k.admit(ps!, T0 + 5, false, true) === 'drop' && k.admit({ ...ps!, pop_n: 2 }, T0 + 180, false, true) === 'notify'
        && k.admit(bs!, T0, false, true) === 'notify' && k.admit(bs!, T0 + 5, false, true) === 'drop' && k.admit({ ...bs!, back_n: 2 }, T0 + 180, false, true) === 'notify'; })());
  // 2026-11-27: a POP / BACK that is not weak and reads TV_SETUP.pp_free_vol (10×) or more is announced off the Momentum
  // list too (its own section below). These two read 212.4×, so off the list they are announced now, with the rule on or
  // off. Until then this check expected `quiet` for the first three (ps and bs off the list, and ps off the list with the
  // rule off at its +29% day high). What it said holds as before for the same two reading 9.9×, under the floor.
  check('v49: gate — …off Momentum: (2026-11-27) announced with their 212.4× reading, the rule on or off; reading 9.9× they are quiet as before (with the rule off and their +29% / +156% day highs: the POP quiet, the BACK announced); past the cap quiet, switched off quiet',
    new TvSetupGate().admit(ps!, T0, false, false) === 'notify' && new TvSetupGate().admit(bs!, T0, false, false) === 'notify'
      && lax().admit(ps!, T0, false, false) === 'notify' && lax().admit({ ...ps!, day_gain: 30 }, T0, false, false) === 'notify' && lax().admit(bs!, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...ps!, vol_x: 9.9 }, T0, false, false) === 'quiet' && new TvSetupGate().admit({ ...bs!, vol_x: 9.9 }, T0, false, false) === 'quiet'
      && lax().admit({ ...ps!, vol_x: 9.9 }, T0, false, false) === 'quiet' && lax().admit({ ...ps!, vol_x: 9.9, day_gain: 30 }, T0, false, false) === 'notify'
      && lax().admit({ ...bs!, vol_x: 9.9 }, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...ps!, pop_n: 4 }, T0, false, true) === 'quiet' && new TvSetupGate().admit({ ...bs!, back_n: 4 }, T0, false, true) === 'quiet'
      && new TvSetupGate().admit({ ...ps!, pop_n: 3 }, T0, false, true) === 'notify' && new TvSetupGate().admit({ ...bs!, back_n: 3 }, T0, false, true) === 'notify'
      && only(['back']).admit(ps!, T0, false, true) === 'quiet' && only(['pop']).admit(bs!, T0, false, true) === 'quiet');
  check('v49: gate — on the Momentum list the reading alone decides nothing: a strong POP with a small `vol`, or with none, announces; only the message\'s `| weak` makes one quiet (2026-11-27: off the list the reading counts, the section below)',
    new TvSetupGate().admit({ ...ps!, vol_x: 0 }, T0, false, true) === 'notify' && new TvSetupGate().admit({ ...ps!, vol_x: null }, T0, false, true) === 'notify'
      && new TvSetupGate().admit({ ...bs!, vol_x: 0.5 }, T0, false, true) === 'notify' && new TvSetupGate().admit({ ...pw!, vol_x: 5000 }, T0, false, true) === 'quiet'
      && new TvSetupGate().admit(p48, T0, false, true) === 'notify' && new TvSetupGate().admit(b48, T0, false, true) === 'notify');
  // `vol` is printed to one decimal and the script tests the unrounded reading, so a 9.96 arrives as `| vol 10x | … | weak`:
  // a reading that looks like the minimum, on a weak POP. The server takes weak from `| weak` alone.
  const pe = parseTvMessage(POP_EDGE_MSG);
  const be = parseTvMessage(BACK_EDGE_MSG);
  check('v49: `| vol 10x | … | weak` (a 9.96, printed to one decimal) parses as it stands: the reading 10, and weak',
    pe?.stage === 'pop' && pe.ticker === 'RAYA' && pe.vol_x === 10 && pe.weak === true && pe.pop_n === 1 && pe.ran_pct === 10.5 && pe.candle_tf === '1'
      && pe.day_gain === 120 && be?.stage === 'back' && be.vol_x === 10 && be.weak === true && be.back_n === 0 && be.since_n === 4 && be.stop === 0.7
      && isWeak(pe) && isWeak(be), `${JSON.stringify(pe)} ${JSON.stringify(be)}`);
  check('v49: …it is quiet on Momentum, a POP and a BACK alike, with any switches, and its row says weak with the reading it came with',
    new TvSetupGate().admit(pe!, T0, false, true) === 'quiet' && new TvSetupGate().admit(be!, T0, false, true) === 'quiet'
      && only(['pop', 'back']).admit(pe!, T0, false, true) === 'quiet' && lax().admit(be!, T0, false, false) === 'quiet'
      && popFields(pe!).weak === true && popFields(be!).weak === true
      && formatTvSetupAlert(pe!, 'RAYA', null).includes('· volume 10.0× the 20 candles before the pop · filtered as weak for low volume\n')
      && formatTvSetupAlert(be!, 'RAYA', null).includes('· its POP\'s volume 10.0× the 20 candles before it ·')
      && formatTvSetupAlert(be!, 'RAYA', null).includes('· after a POP filtered as weak for low volume\n'));
  check('v49: …and the same reading without `| weak` announces: `vol 10x`, `vol 9.9x` (the script\'s switch off), `vol 0x`; with `| weak`, `vol 10.1x`, `vol 500x` and no `vol` are quiet',
    ['10x', '9.9x', '0x', '0.1x'].every((v) => { const s = parseTvMessage(POP_EDGE_MSG.replace('vol 10x', `vol ${v}`).replace(' | weak', ''));
      const b2 = parseTvMessage(BACK_EDGE_MSG.replace('vol 10x', `vol ${v}`).replace(' | weak', ''));
      return s?.weak === false && !isWeak(s) && new TvSetupGate().admit(s, T0, false, true) === 'notify' && popFields(s).weak === false
        && b2?.weak === false && new TvSetupGate().admit({ ...b2, back_n: 1 }, T0, false, true) === 'notify'; })
      && ['vol 10.1x', 'vol 500x', 'vol 212.4x'].every((v) => { const s = parseTvMessage(POP_EDGE_MSG.replace('vol 10x', v));
        return s?.weak === true && new TvSetupGate().admit(s, T0, false, true) === 'quiet'; })
      && new TvSetupGate().admit(parseTvMessage(POP_EDGE_MSG.replace(' | vol 10x', ''))!, T0, false, true) === 'quiet'
      && parseTvMessage(POP_EDGE_MSG.replace(' | vol 10x', ''))?.vol_x === null);
  {
    // The server never calls a POP weak by its reading: `vol_x` is stored, passed on and printed. Since 2026-11-27 it is
    // held against a number in one place, popFreeOfList (the Momentum-list exception, for one that is not weak), and
    // TV_SETUP has one volume number, that floor. Until then this check expected no comparison at all and no such key
    // ("the server never judges the reading … TV_SETUP holds no volume minimum").
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const sources = ['services/tv-setups.ts', 'routes/tv.ts', 'routes/screener.ts'].map((f) => readFileSync(resolve(srcDir, f), 'utf8'));
    const pollerSrc = readFileSync(resolve(srcDir, 'services/poller.ts'), 'utf8');
    const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'), pollerSrc.indexOf('  private pushOpportunityAlerts('));
    const code = [...sources, deliver].map((src) => src.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n'));
    const compared = code.map((src) => (src.match(/vol_x\s*(?:[<>]=?|[!=]==?)\s*(?!null\b)\S[^\n]*/g) ?? []).map((m) => m.trim()));
    check('v49 / 2026-11-27: the server never calls one weak by its reading — `vol_x` is held against a number in one place only, popFreeOfList\'s floor for the Momentum list (`sig.vol_x >= TV_SETUP.pp_free_vol`, after "not weak"); nowhere else in tv-setups.ts, the two routes or deliverTvSetup; TV_SETUP\'s one volume number is pp_free_vol',
      JSON.stringify(compared) === JSON.stringify([['vol_x >= TV_SETUP.pp_free_vol;'], [], [], []])
        && code.every((src) => src.length > 0 && !/(?<!=)[<>]=?\s*(?:sig|s|m|o)\.vol_x/.test(src))
        && code.every((src) => (src.match(/vol_x\s*!=\s*null/g) ?? []).length === (src.match(/vol_x\s*[!=]==?/g) ?? []).length)
        && deliver.length > 2000 && JSON.stringify(Object.keys(TV_SETUP).filter((k) => /vol/i.test(k))) === '["pp_free_vol"]'
        && code[0].includes('weak: /\\|\\s*weak\\b/i.test(text),') && code[0].includes('weak: o.weak === true,')
        && sources[0].includes('export function popFreeOfList(sig: TvSetupSignal): boolean {\n  return POP_STAGES.has(sig.stage) && sig.weak !== true\n'
          + '    && sig.vol_x != null && Number.isFinite(sig.vol_x) && sig.vol_x >= TV_SETUP.pp_free_vol;\n}'),
      JSON.stringify(compared));
  }
  // A weak one's number is not its own (the day's count without it), so it is never past the cap: not in its row, not in
  // its alert, not in the webhook's reason. Until this the row of a weak POP sent after the day's fourth strong one said `capped`.
  check('v49: a weak POP or BACK is never past the cap, whatever count it carries (0, 3, 4, 99); a strong one with the same number is, past 3',
    [0, 3, 4, 99].every((n) => !pastCap({ ...pw!, pop_n: n }) && !pastCap({ ...bw!, back_n: n }) && !pastCap({ ...pe!, pop_n: n }) && !pastCap({ ...be!, back_n: n }))
      && pastCap({ ...ps!, pop_n: 4 }) && pastCap({ ...bs!, back_n: 4 }) && pastCap({ ...ps!, pop_n: 99 }) && !pastCap({ ...ps!, pop_n: 3 }) && !pastCap({ ...bs!, back_n: 3 })
      && pastCap({ ...pw!, pop_n: 4, weak: false }) && pastCap({ ...bw!, back_n: 4, weak: false }) && pastCap({ ...pw!, pop_n: 4, weak: undefined }));
  check('v49: …so a weak one\'s text never says "past the cap", and the next strong one past it still does',
    !formatTvSetupAlert({ ...pw!, pop_n: 4 }, 'RAYA', null).includes('past the cap') && !formatTvSetupAlert({ ...bw!, back_n: 4 }, 'RAYA', null).includes('past the cap')
      && formatTvSetupAlert({ ...ps!, pop_n: 4 }, 'RAYA', null).includes('pop 4 today — past the cap')
      && formatTvSetupAlert({ ...bs!, back_n: 4 }, 'RAYA', null).includes('back 4 today — past the cap'));
  check('v49: …the other stages\' caps are as they were: a TURN, a CROSS and a PULLBACK carrying `weak` are still past theirs, and a weak EMA cross past its count still reads so',
    pastCap({ ...turn, turn_n: 4, weak: true }) && pastCap({ ...turn, turn_n: 4 }) && !pastCap({ ...turn, turn_n: 3, weak: true })
      && pastCap({ ...parseTvMessage('CROSS X 1.0 | candle 5 | bb 2 | cross 4 | tf 30S')!, weak: true })
      && pastCap({ ...parseTvMessage('PULLBACK X 1.0 | sVWAP 1 (+0%) | line session | touch 3 | fails 2 | tf 1')!, weak: true })
      && pastCap(parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 4 | under 3 | flips 4 | weak | tf 30S')!)
      && pastCap(parseTvMessage('BOUNCE OMH 8.12 | stop 8.01 | ema 9 8.06 | line session | from vwap | candle 5 | bounce 4 | since 9 | weak | tf 30S')!));
  {
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const pollerSrc = readFileSync(resolve(srcDir, 'services/poller.ts'), 'utf8');
    const tvSrc = readFileSync(resolve(srcDir, 'routes/tv.ts'), 'utf8');
    const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'), pollerSrc.indexOf('  private pushOpportunityAlerts('));
    check('v49: …the row\'s and the alert\'s `capped`, and the webhook\'s reason, all read pastCap (the one place that knows a weak one has no number)',
      (deliver.match(/capped: pastCap\(sig\)/g) ?? []).length === 2 && !/capped:\s*(?!pastCap\(sig\))\S/.test(deliver.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'))
        && tvSrc.includes('const capped = pastCap(sig);') && tvSrc.includes(': capped && !capExempt ? \'capped\' : \'offlist\';'));
  }
  check('v49: gate — a weak POP, then a strong POP on the same ticker three minutes later: both admitted, quiet then announced',
    (() => { const k = new TvSetupGate();
      return k.admit(pw!, T0, false, true) === 'quiet' && k.admit(ps!, T0 + 180, false, true) === 'notify'; })());
  check('v49: gate — …and with no time between them: a weak POP never is a strong one\'s re-delivery, in either order (the same for a BACK)',
    (() => { const k = new TvSetupGate();
      return k.admit(pw!, T0, false, true) === 'quiet' && k.admit(ps!, T0, false, true) === 'notify' && k.admit(ps!, T0 + 1, false, true) === 'drop'
        && k.admit(pw!, T0 + 1, false, true) === 'drop'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(ps!, T0, false, true) === 'notify' && k.admit(pw!, T0 + 2, false, true) === 'quiet'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(bw!, T0, false, true) === 'quiet' && k.admit(bs!, T0 + 2, false, true) === 'notify' && k.admit(bs!, T0 + 3, false, true) === 'drop'; })());
  check('v49: gate — weak POPs use nothing up: after three of them the day\'s first strong POP announces, and the third strong one still does',
    (() => { const k = new TvSetupGate();
      return [0, 60, 120].every((dt) => k.admit({ ...pw!, pop_n: 0 }, T0 + dt, false, true) === 'quiet') && k.admit(ps!, T0 + 180, false, true) === 'notify'
        && k.admit({ ...pw!, pop_n: 1 }, T0 + 240, false, true) === 'quiet' && k.admit({ ...ps!, pop_n: 2 }, T0 + 300, false, true) === 'notify'
        && k.admit({ ...ps!, pop_n: 3 }, T0 + 360, false, true) === 'notify' && k.admit({ ...ps!, pop_n: 4 }, T0 + 420, false, true) === 'quiet'; })()
      && !pastCap(pw!) && !pastCap(bw!) && !pastCap({ ...pw!, pop_n: 0 }));
  check('v49: gate — a strong BACK is not touched by an earlier weak POP of another run, nor by a weak BACK; and a weak BACK follows a strong POP quietly',
    (() => { const k = new TvSetupGate();   // a weak POP's run ends, a later run's POP is strong and its BACK comes
      return k.admit(pw!, T0, false, true) === 'quiet' && k.admit(ps!, T0 + 300, false, true) === 'notify' && k.admit(bs!, T0 + 900, false, true) === 'notify'; })()
      && (() => { const k = new TvSetupGate();   // the BACK right after a weak POP, with no strong POP between
        return k.admit(pw!, T0, false, true) === 'quiet' && k.admit(bs!, T0 + 1, false, true) === 'notify'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(bw!, T0, false, true) === 'quiet' && k.admit(bs!, T0 + 300, false, true) === 'notify'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(ps!, T0, false, true) === 'notify' && k.admit(bw!, T0 + 300, false, true) === 'quiet'; })());

  // The TURN has no weak notion: a `weak` on one changes nothing
  const turnWeak = { ...turn, weak: true };
  check('v49: the TURN is untouched — one carrying `weak` announces on Momentum as before, is quiet off it, past its cap and switched off as before',
    new TvSetupGate().admit(turnWeak, T0, false, true) === 'notify' && new TvSetupGate().admit(turn, T0, false, true) === 'notify'
      && new TvSetupGate().admit(turnWeak, T0, false, false) === 'quiet' && new TvSetupGate().admit({ ...turnWeak, turn_n: 4 }, T0, false, true) === 'quiet'
      && only(['pop', 'back']).admit(turnWeak, T0, false, true) === 'quiet' && only(['turn']).admit(turnWeak, T0, false, true) === 'notify'
      && new TvSetupGate().admit(parseTvMessage(TURN_MSG.replace(' | day high', ' | weak | day high'))!, T0, false, true) === 'notify');
  check('v49: …its key is as it was (a `weak` is no part of it), and its row and its text carry no weak',
    (() => { const k = new TvSetupGate();
      return k.admit(turnWeak, T0, false, true) === 'notify' && k.admit(turn, T0 + 5, false, true) === 'drop' && k.admit(turnWeak, T0 + 6, false, true) === 'drop'
        && k.admit(turn, T0 + TV_SETUP.vb_dup_sec + 1, false, true) === 'notify'; })()
      && !('weak' in turnFields(turnWeak)) && JSON.stringify(turnFields(turnWeak)) === JSON.stringify(turnFields(turn))
      && formatTvSetupAlert(turnWeak, 'NASDAQ:NIVF', null) === formatTvSetupAlert(turn, 'NASDAQ:NIVF', null)
      && !formatTvSetupAlert(turnWeak, 'NASDAQ:NIVF', null).includes('weak') && !formatTvSetupAlert(turn, 'NASDAQ:NIVF', null).includes('volume'));
  check('v49: the EMA family\'s weak rule is as it was: a weak EMA cross, band cross and BOUNCE are quiet on Momentum, strong ones announce',
    (['ema', 'band', 'bounce'] as const).every((stage) => {
      const m = stage === 'bounce' ? 'BOUNCE OMH 8.2 | stop 8.0 | sVWAP 8.01 (+2.4%) | ema 9 8.1 | line session | from ema | candle 1 | bounce 1 | since 3 | vwap 30s | tf 30S'
        : stage === 'band' ? 'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 1 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S'
          : 'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 1 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S';
      const s = parseTvMessage(m)!;
      return s.stage === stage && new TvSetupGate().admit(s, T0, false, true) === 'notify' && new TvSetupGate().admit({ ...s, weak: true }, T0, false, true) === 'quiet'; }));

  // Telegram: the texts for the two strong examples, whole, then a weak one's if it is ever formatted (it is never sent)
  const momo = { change_pct: 24.1, grade: 'B+', float_m: 3.2 };
  const links = '<a href="https://www.tradingview.com/chart/?symbol=NASDAQ%3ARAYA">TradingView</a> · <a href="https://finviz.com/quote.ashx?t=RAYA">Finviz</a>';
  const psHtml = formatTvSetupAlert(ps!, 'NASDAQ:RAYA', momo);
  // (Until the script redefined the reading, the same day, these lines borrowed the CROSS's words, "…× its last 20 candles".)
  check('v49: Telegram — the POP example\'s text, whole: the day\'s number, then the reading ("volume 212.4× the 20 candles before the pop")',
    psHtml === ['⭐ 📐 💥 <b>POP</b>  <b>RAYA</b>  $0.5800',
      '<i>a pop: the run\'s high got 31.5% above its 1m basis (SMA 15) — a heads-up, no entry: the entry is the BACK, the first pullback to the basis</i>',
      'pop 1 today (first) · volume 212.4× the 20 candles before the pop',
      'basis $0.4600 (+26.1%) · sVWAP $0.4700 (+23.4%)',
      '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M',
      'day high +29% · tf 1',
      links].join('\n'), psHtml);
  const bsHtml = formatTvSetupAlert(bs!, 'NASDAQ:RAYA', momo);
  check('v49: Telegram — the BACK example\'s text, whole: after how far the run\'s high got, the reading named as its POP\'s ("its POP\'s volume 212.4× the 20 candles before it")',
    bsHtml === ['⭐ 📐 🎯 <b>BACK</b>  <b>RAYA</b>  $0.9100',
      '<i>the first pullback after the pop: price came back to its 1m basis (SMA 15) and bounced (at the 1m close) — the entry</i>',
      'stop $0.8200 (-9.9%, under the pullback\'s low) · back 1 today (first) · the run\'s high got 150.2% above the basis · its POP\'s volume 212.4× the 20 candles before it · 11 candles after the POP · MACD green',
      'basis $0.9000 (+1.1%) · sVWAP $0.8800 (+3.4%)',
      '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M',
      'day high +156% · tf 1',
      links].join('\n'), bsHtml);
  check('v49: Telegram — "its last 20 candles" stays the CROSS\'s own wording for its own reading (one candle against the 20 before it): no POP or BACK text says it, strong or weak; a strong one says nothing of weak',
    formatTvSetupAlert(parseTvMessage('CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S')!, 'NASDAQ:AIXI', null)
      .includes('day high +25% · volume 1.8× its last 20 candles · tf 30S')
      && [ps!, pw!, bs!, bw!].every((s) => !formatTvSetupAlert(s, 'NASDAQ:RAYA', momo).includes('its last 20 candles')
        && !formatTvSetupAlert(s, 'NASDAQ:RAYA', null).includes('last 20'))
      && [psHtml, bsHtml].every((h) => !h.includes('weak') && !h.includes('not counted') && !h.includes('null') && !h.includes('undefined'))
      && !psHtml.includes('its POP\'s') && !psHtml.includes('before it') && bsHtml.includes('its POP\'s volume') && !bsHtml.includes('before the pop'));
  const pwHtml = formatTvSetupAlert(pw!, 'NASDAQ:RAYA', null);
  check('v49: Telegram — a weak POP\'s text, whole: not counted (its `pop 1` is the count so far, so no "(first)"), the reading, "filtered as weak for low volume"',
    pwHtml === ['📐 💥 <b>POP</b>  <b>RAYA</b>  $0.7300',
      '<i>a pop: the run\'s high got 10.5% above its 1m basis (SMA 15) — a heads-up, no entry: the entry is the BACK, the first pullback to the basis</i>',
      'not counted (1 POP today so far) · volume 6.2× the 20 candles before the pop · filtered as weak for low volume',
      'basis $0.6800 (+7.4%) · sVWAP $0.7100 (+2.8%)',
      '<i>not on our Momentum list</i>',
      'day high +120% · tf 1',
      links].join('\n'), pwHtml);
  const bwHtml = formatTvSetupAlert(bw!, 'NASDAQ:RAYA', null);
  check('v49: Telegram — a weak BACK\'s text, whole: not counted, its POP\'s reading, and at the end "after a POP filtered as weak for low volume"',
    bwHtml === ['📐 🎯 <b>BACK</b>  <b>RAYA</b>  $0.7600',
      '<i>the first pullback after the pop: price came back to its 1m basis (SMA 15) and bounced (at the 1m close) — the entry</i>',
      'stop $0.7000 (-7.9%, under the pullback\'s low) · not counted (0 BACKs today so far) · the run\'s high got 14.2% above the basis · its POP\'s volume 6.2× the 20 candles before it · 4 candles after the POP · MACD green · after a POP filtered as weak for low volume',
      'basis $0.7400 (+2.7%) · sVWAP $0.7200 (+5.6%)',
      '<i>not on our Momentum list</i>',
      'day high +120% · tf 1',
      links].join('\n'), bwHtml);
  check('v49: Telegram — a weak one never reads "(first)" or "past the cap", whatever its count so far; "1 BACK", "0 POPs", "4 POPs"',
    [0, 1, 4].every((n) => { const h = formatTvSetupAlert({ ...pw!, pop_n: n }, 'RAYA', null); const hb = formatTvSetupAlert({ ...bw!, back_n: n }, 'RAYA', null);
      return !h.includes('(first)') && !h.includes('past the cap') && h.includes(`not counted (${n} POP${n === 1 ? '' : 's'} today so far)`)
        && !hb.includes('(first)') && !hb.includes('past the cap') && hb.includes(`not counted (${n} BACK${n === 1 ? '' : 's'} today so far)`); }));
  check('v49: Telegram — without a reading (a v48 message, or a v49 one the script sent without `| vol`) no volume is named; a weak one without a count or a reading still says why',
    !formatTvSetupAlert(p48, 'NASDAQ:SVRE', momo).includes('volume') && !formatTvSetupAlert(b48, 'NASDAQ:SVRE', momo).includes('volume')
      && formatTvSetupAlert({ ...ps!, vol_x: null }, 'RAYA', null).includes('\npop 1 today (first)\n')
      && formatTvSetupAlert(parseTvMessage({ stage: 'pop', ticker: 'RAYA', weak: true })!, 'RAYA', null).includes('\nfiltered as weak for low volume\n')
      && formatTvSetupAlert(parseTvMessage({ stage: 'back', ticker: 'RAYA', weak: true })!, 'RAYA', null).includes('\nafter a POP filtered as weak for low volume\n')
      && !formatTvSetupAlert(parseTvMessage({ stage: 'pop', ticker: 'RAYA', weak: true })!, 'RAYA', null).includes('null')
      && !formatTvSetupAlert(parseTvMessage({ stage: 'back', ticker: 'RAYA', weak: true })!, 'RAYA', null).includes('undefined'));
  check('v49: Telegram — the reading keeps one decimal ("5.0×", "0.5×", "1234.6×"), in a POP and a BACK',
    formatTvSetupAlert({ ...ps!, vol_x: 5 }, 'RAYA', null).includes('· volume 5.0× the 20 candles before the pop\n')
      && formatTvSetupAlert({ ...ps!, vol_x: 0.5 }, 'RAYA', null).includes('· volume 0.5× the 20 candles before the pop\n')
      && formatTvSetupAlert({ ...bs!, vol_x: 1234.56 }, 'RAYA', null).includes('· its POP\'s volume 1234.6× the 20 candles before it ·'));

  // What a row stores (tier_events meta: popFields beside the fields every stage's row has, `vol_x` among them), and what
  // a reloaded page reads back (GET /api/screener/alerts: storedSetupFields, and `vol_x` by name)
  // v50: popFields ends with `tv_rv1` / `tv_rv5` (null for these four, which carry no RVol pieces). Until v50 the four
  // JSONs below ended at `weak`, and the round trip after them counted seven for a POP and ten for a BACK.
  check('v49: a POP row and a BACK row store `weak` — true for a weak one, false for a strong one — beside their v48 fields (v50: then `tv_rv1` / `tv_rv5`, null here)',
    JSON.stringify(popFields(ps!)) === JSON.stringify({ candle_tf: '1', sma_len: 15, sma: 0.46, sma_pct: 26.1, ran_pct: 31.5, pop_n: 1, weak: false, tv_rv1: null, tv_rv5: null })
      && JSON.stringify(popFields(pw!)) === JSON.stringify({ candle_tf: '1', sma_len: 15, sma: 0.68, sma_pct: 7.4, ran_pct: 10.5, pop_n: 1, weak: true, tv_rv1: null, tv_rv5: null })
      && JSON.stringify(popFields(bs!)) === JSON.stringify({ candle_tf: '1', stop: 0.82, since_n: 11, sma_len: 15, sma: 0.9, sma_pct: 1.1, ran_pct: 150.2, back_n: 1, macd_green: true, weak: false, tv_rv1: null, tv_rv5: null })
      && JSON.stringify(popFields(bw!)) === JSON.stringify({ candle_tf: '1', stop: 0.7, since_n: 4, sma_len: 15, sma: 0.74, sma_pct: 2.7, ran_pct: 14.2, back_n: 0, macd_green: true, weak: true, tv_rv1: null, tv_rv5: null }),
    `${JSON.stringify(popFields(pw!))} ${JSON.stringify(popFields(bw!))}`);
  check('v49: …`weak` is the message\'s own flag as a boolean (a missing one stores false), and popFields gives no other stage a `weak`',
    popFields({ ...ps!, weak: undefined }).weak === false && popFields({ ...bs!, weak: undefined }).weak === false
      && !('weak' in popFields(turnWeak)) && Object.keys(popFields(turnWeak)).length === 0 && !('vol_x' in popFields(ps!)) && !('vol_x' in popFields(bs!)));
  // A row as the poller writes it and Postgres hands it back (jsonb): the fields every row has, then the stage's own
  const rowOf = (s: TvSetupSignal): Record<string, unknown> => JSON.parse(JSON.stringify({ stage: s.stage, price: s.price, tf: s.tf, vol_x: s.vol_x,
    run_pct: s.run_pct, svwap: s.svwap ?? null, ...vbFields(s), ...emaFields(s), ...turnFields(s), ...popFields(s) })) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);   // the route's own reader for `vol_x`
  check('v49: the round trip — a stored POP row and BACK row read back with their `weak` (true / false) and their `vol_x` (212.4 / 6.2)',
    storedSetupFields(rowOf(ps!)).weak === false && num(rowOf(ps!).vol_x) === 212.4 && storedSetupFields(rowOf(pw!)).weak === true && num(rowOf(pw!).vol_x) === 6.2
      && storedSetupFields(rowOf(bs!)).weak === false && num(rowOf(bs!).vol_x) === 212.4 && storedSetupFields(rowOf(bw!)).weak === true && num(rowOf(bw!).vol_x) === 6.2
      && storedStage(rowOf(pw!)) === 'pop' && storedStage(rowOf(bw!)) === 'back',
    `${JSON.stringify(storedSetupFields(rowOf(pw!)))} ${JSON.stringify(storedSetupFields(rowOf(bw!)))}`);
  check('v49: …field for field: what popFields stored is what storedSetupFields reads (seven for a POP, ten for a BACK; v50: nine and twelve, with `tv_rv1` / `tv_rv5`), and a row without a reading has `vol_x` null',
    [ps!, pw!, bs!, bw!].every((s) => { const back = storedSetupFields(rowOf(s)); const stored = popFields(s) as Record<string, unknown>;
      return Object.keys(back).length === Object.keys(stored).length && Object.keys(stored).every((k) => back[k] === stored[k])
        && Object.keys(back).length === (s.stage === 'pop' ? 9 : 12); })
      && 'vol_x' in rowOf(p48) && num(rowOf(p48).vol_x) === null && storedSetupFields(rowOf(p48)).weak === false);
  check('v49: …a row stored by v48 (no `weak` in it) reads back without one, so it is not weak; junk in `weak` reads false',
    !('weak' in storedSetupFields({ stage: 'pop', candle_tf: '1', sma_len: 15, sma: 1.66, sma_pct: 11.4, ran_pct: 12.6, pop_n: 1 }))
      && Object.keys(storedSetupFields({ stage: 'pop', candle_tf: '1', sma_len: 15, sma: 1.66, sma_pct: 11.4, ran_pct: 12.6, pop_n: 1 })).length === 6
      && storedSetupFields({ stage: 'pop', weak: 'true' }).weak === false && storedSetupFields({ stage: 'back', weak: 1 }).weak === false
      && storedSetupFields({ stage: 'back', weak: true }).weak === true);
  {
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const pollerSrc = readFileSync(resolve(srcDir, 'services/poller.ts'), 'utf8');
    const screenerSrc = readFileSync(resolve(srcDir, 'routes/screener.ts'), 'utf8');
    const tvSrc = readFileSync(resolve(srcDir, 'routes/tv.ts'), 'utf8');
    // deliverTvSetup: the live alert's `setup` (pushed over SSE as it is), then the tier_events row's meta, then the log lines
    const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'));
    const rowAt = deliver.indexOf('    recordTierEvent(\'alert\', \'tv_setup\', sig.ticker, {');
    const liveSetup = deliver.slice(deliver.indexOf('      setup: {'), rowAt);
    const rowMeta = deliver.slice(rowAt, deliver.indexOf('    if (sig.stage === \'ema\' || sig.stage === \'band\') {'));
    check('v49: the poller writes `vol_x` and popFields (with `weak`) into both the live alert\'s setup and its tier_events row, and the alert goes out over SSE whole',
      rowAt > 0 && [liveSetup, rowMeta].every((part) => part.length > 0 && part.length < 2500 && part.includes('vol_x: sig.vol_x, run_pct: sig.run_pct,')
        && part.includes('...popFields(sig),') && part.includes('...emaFields(sig),'))
        && (pollerSrc.match(/vol_x: sig\.vol_x, run_pct: sig\.run_pct,/g) ?? []).length === 2
        && deliver.includes('this.opportunity.pushExternal(alert);\n      broadcast(\'alert\', alert);'), `${liveSetup.length} / ${rowMeta.length}`);
    check('v49: GET /api/screener/alerts passes a stored row\'s `weak` (storedSetupFields) and reads its `vol_x` by name',
      screenerSrc.includes('...storedSetupFields(m),') && screenerSrc.includes('vol_x: num(m.vol_x), run_pct: num(m.run_pct),')
        && screenerSrc.indexOf('...storedSetupFields(m),') < screenerSrc.indexOf('vol_x: num(m.vol_x), run_pct: num(m.run_pct),'));
    check('v49: the webhook names a quiet weak POP / BACK\'s reason `weak` (isWeak, after "muted" and before "capped"), and the poller\'s log line says so, with the reading',
      /: !gate\.announces\(sig\.stage\) \? 'muted'\s*\n\s*: isWeak\(sig\) \? 'weak'\s*\n\s*: capped && !capExempt \? 'capped' : 'offlist';/.test(tvSrc)
        && deliver.includes('(mode === \'quiet\' ? (why === \'weak\' ? (back ? \' · quiet (after a weak POP)\' : \' · quiet (the volume test calls it weak)\')')
        && deliver.includes('(sig.vol_x != null ? ` · ${back ? \'POP vol\' : \'vol\'} ${sig.vol_x}x` : \'\')'));
  }
}

// 2026-11-27, the first live morning (04:00–05:30 New York): 57 POPs, 12 of them strong, 2 announced. The other 10
// strong ones were on names not on our Momentum list at that moment, so the ⚙ rule "Momentum list only" kept them
// quiet, and those are the pops the operator wants: a stock with no volume that suddenly pops is not on the Momentum
// screen yet. So a POP that passes a volume floor alerts whatever the Momentum list says: a `pop` or a `back` that is
// not weak and whose `vol_x` is TV_SETUP.pp_free_vol (10) or more is announced on or off the list, with the rule ticked
// or not. (A BACK carries its POP's reading: the heads-up and the entry are announced together.) Its own ⚙ stage switch,
// the day's cap, the duplicate window and "weak is quiet" still apply. No reading, or one under the floor: as before.
// The TURN and every other stage: unchanged. The floor is the server's own number, not the script's `ppVolMin`.
console.log('POP off the Momentum list: the volume floor (2026-11-27)');
{
  const T0 = 1_795_770_000;
  // a strong POP / BACK with the reading given (null = the message has no `| vol`), and the weak ones with a big reading
  const popV = (vol: string | null) => parseTvMessage(vol == null ? POP_VOL_MSG.replace(' | vol 212.4x', '') : POP_VOL_MSG.replace('vol 212.4x', `vol ${vol}`))!;
  const backV = (vol: string | null) => parseTvMessage(vol == null ? BACK_VOL_MSG.replace(' | vol 212.4x', '') : BACK_VOL_MSG.replace('vol 212.4x', `vol ${vol}`))!;
  const popWeak50 = parseTvMessage(POP_WEAK_MSG.replace('vol 6.2x', 'vol 50x'))!;
  const backWeak50 = parseTvMessage(BACK_WEAK_MSG.replace('vol 6.2x', 'vol 50x'))!;
  const turn = parseTvMessage(TURN_MSG)!;
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const x = new TvSetupGate(); x.setAnnounced(stages); return x; };
  const off = (s: TvSetupSignal, g = new TvSetupGate()) => g.admit(s, T0, false, false);   // the ticker is not on the Momentum list
  const on = (s: TvSetupSignal, g = new TvSetupGate()) => g.admit(s, T0, false, true);     // it is

  check('the floor is TV_SETUP.pp_free_vol = 10, and the messages read as meant: `vol 10x` 10, `vol 212.4x` 212.4, `vol 9.9x` 9.9, no `vol` none; none of the four weak; the weak ones 50 and weak',
    TV_SETUP.pp_free_vol === 10 && popV('10x').vol_x === 10 && popV('212.4x').vol_x === 212.4 && popV('9.9x').vol_x === 9.9 && popV(null).vol_x === null
      && backV('10x').vol_x === 10 && backV('212.4x').vol_x === 212.4 && backV('9.9x').vol_x === 9.9 && backV(null).vol_x === null
      && [popV('10x'), popV('212.4x'), popV('9.9x'), popV(null), backV('10x'), backV('212.4x'), backV('9.9x'), backV(null)].every((s) => s.weak === false && !isWeak(s))
      && popV('10x').stage === 'pop' && backV('10x').stage === 'back' && popV('10x').pop_n === 1 && backV('10x').back_n === 1
      && popWeak50.vol_x === 50 && popWeak50.weak === true && popWeak50.stage === 'pop' && backWeak50.vol_x === 50 && backWeak50.weak === true && backWeak50.stage === 'back');
  check('popFreeOfList: a POP or a BACK that is not weak and reads 10 or more — at the floor, over it, far over it; not under it, not without a reading, not weak',
    [popV('10x'), popV('10.1x'), popV('212.4x'), popV('5000x'), backV('10x'), backV('212.4x')].every((s) => popFreeOfList(s))
      && [popV('9.9x'), popV('0x'), popV('5x'), popV(null), backV('9.9x'), backV(null), popWeak50, backWeak50].every((s) => !popFreeOfList(s))
      && !popFreeOfList({ ...popV('10x'), weak: true }) && popFreeOfList({ ...popWeak50, weak: false }) && popFreeOfList({ ...popV('10x'), weak: undefined })
      && !popFreeOfList({ ...popV('10x'), vol_x: 9.999 }) && !popFreeOfList({ ...popV('10x'), vol_x: NaN }) && !popFreeOfList({ ...popV('10x'), vol_x: Infinity })
      && !popFreeOfList({ ...popV('10x'), vol_x: -50 }));
  check('popFreeOfList: never another stage, whatever `vol_x` it carries — a TURN, a CROSS, a RETEST, a PULLBACK, an EMA cross, a band cross, a BOUNCE',
    !popFreeOfList({ ...turn, vol_x: 500 }) && !popFreeOfList(turn)
      && (['turn', 'cross', 'retest', 'pullback', 'broken', 'held', 'ema', 'band', 'bounce'] as const).every((stage) => !popFreeOfList({ ...popV('212.4x'), stage }))
      && !popFreeOfList(parseTvMessage('CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 50x | tf 30S')!)
      && !popFreeOfList(parseTvMessage('PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | line session | touch 2 | peak +17% | day high +336% | vol 50x | run -9.6% | tf 1')!));

  // The gate, off the Momentum list
  check('gate — off the list, a strong POP reading `vol 10x` is announced, and one reading `vol 212.4x`', off(popV('10x')) === 'notify' && off(popV('212.4x')) === 'notify');
  check('gate — off the list, a strong POP reading `vol 9.9x` is quiet, and one with no `vol` is quiet', off(popV('9.9x')) === 'quiet' && off(popV(null)) === 'quiet'
    && off(popV('0x')) === 'quiet' && off(popV('5x')) === 'quiet');
  check('gate — off the list, a weak POP reading `vol 50x` is quiet (weak is always quiet), and on the list too', off(popWeak50) === 'quiet' && on(popWeak50) === 'quiet'
    && off({ ...popV('212.4x'), weak: true }) === 'quiet' && off(parseTvMessage(POP_EDGE_MSG)!) === 'quiet');
  check('gate — the same for a BACK: `vol 10x` and `vol 212.4x` announced off the list; `vol 9.9x` and no `vol` quiet; weak with `vol 50x` quiet',
    off({ ...backV('10x'), day_gain: 12 }) === 'notify' && off(backV('212.4x')) === 'notify' && off(backV('10x')) === 'notify'
      && off(backV('9.9x')) === 'quiet' && off(backV(null)) === 'quiet' && off(backWeak50) === 'quiet' && on(backWeak50) === 'quiet'
      && off(parseTvMessage(BACK_EDGE_MSG)!) === 'quiet');
  check('gate — the ⚙ rule plays no part for one over the floor: off the list it is announced with the rule ticked (the default) and unticked, whatever its day high',
    new TvSetupGate().emaMomentumOnly() && !lax().emaMomentumOnly()
      && [popV('10x'), popV('212.4x'), backV('10x'), backV('212.4x')].every((s) => off(s) === 'notify' && off(s, lax()) === 'notify'
        && off({ ...s, day_gain: 0 }) === 'notify' && off({ ...s, day_gain: null }) === 'notify' && off({ ...s, day_gain: 0 }, lax()) === 'notify'));
  check('gate — under the floor the rule decides as before: ticked, quiet off the list at any day high; unticked, the +30% day-high path still announces a POP reading 9.9× or with no reading, and under +30% it is quiet',
    [popV('9.9x'), popV(null), backV('9.9x'), backV(null)].every((s) => off({ ...s, day_gain: 300 }) === 'quiet' && off({ ...s, day_gain: 29 }) === 'quiet'
      && off({ ...s, day_gain: TV_SETUP.vb_fresh_gain }, lax()) === 'notify' && off({ ...s, day_gain: 300 }, lax()) === 'notify'
      && off({ ...s, day_gain: TV_SETUP.vb_fresh_gain - 1 }, lax()) === 'quiet' && off({ ...s, day_gain: null }, lax()) === 'quiet')
      && popV('9.9x').day_gain === 29 && off(popV('9.9x'), lax()) === 'quiet');
  check('gate — its own ⚙ stage switch still holds it: off the list and over the floor, a POP with the POP switch off is quiet, a BACK with the BACK switch off is quiet; each announces on its own switch alone',
    off(popV('212.4x'), only(TV_STAGE_ORDER.filter((s) => s !== 'pop'))) === 'quiet' && off(backV('212.4x'), only(TV_STAGE_ORDER.filter((s) => s !== 'back'))) === 'quiet'
      && off(popV('212.4x'), only([])) === 'quiet' && off(backV('212.4x'), only([])) === 'quiet' && off(popV('212.4x'), only(['back', 'turn'])) === 'quiet'
      && off(popV('212.4x'), only(['pop'])) === 'notify' && off(backV('212.4x'), only(['back'])) === 'notify'
      && off(backV('212.4x'), only(TV_STAGE_ORDER.filter((s) => s !== 'pop'))) === 'notify');
  check('gate — the day\'s cap still holds it: off the list and over the floor, `pop 4` is quiet and `pop 3` announced; `back 4` quiet and `back 3` announced; a grade exemption changes nothing',
    off({ ...popV('212.4x'), pop_n: TV_SETUP.pp_cap + 1 }) === 'quiet' && off({ ...popV('212.4x'), pop_n: TV_SETUP.pp_cap }) === 'notify'
      && off({ ...backV('212.4x'), back_n: TV_SETUP.pp_cap + 1 }) === 'quiet' && off({ ...backV('212.4x'), back_n: TV_SETUP.pp_cap }) === 'notify'
      && new TvSetupGate().admit({ ...popV('212.4x'), pop_n: 4 }, T0, true, false) === 'quiet' && off({ ...popV('212.4x'), pop_n: 4 }, lax()) === 'quiet'
      && TV_SETUP.pp_cap === 3);
  check('gate — the duplicate window still holds it: off the list and over the floor, a re-delivery within 20 s is dropped, and the next POP minutes later is announced',
    (() => { const k = new TvSetupGate();
      return k.admit(popV('212.4x'), T0, false, false) === 'notify' && k.admit(popV('212.4x'), T0 + 5, false, false) === 'drop'
        && k.admit({ ...popV('50x'), pop_n: 2 }, T0 + 180, false, false) === 'notify' && k.admit(backV('212.4x'), T0 + 200, false, false) === 'notify'
        && k.admit(backV('212.4x'), T0 + 205, false, false) === 'drop'; })());
  check('gate — on the list, all as before: over the floor, under it and without a reading a strong one is announced; a weak one is quiet; past the cap quiet; switched off quiet',
    [popV('10x'), popV('212.4x'), popV('9.9x'), popV(null), backV('10x'), backV('212.4x'), backV('9.9x'), backV(null)].every((s) => on(s) === 'notify' && on(s, lax()) === 'notify')
      && on(popWeak50) === 'quiet' && on(backWeak50) === 'quiet' && on({ ...popV('212.4x'), pop_n: 4 }) === 'quiet' && on({ ...backV('9.9x'), back_n: 4 }) === 'quiet'
      && on(popV('212.4x'), only(['back'])) === 'quiet' && on(backV('212.4x'), only(['pop'])) === 'quiet');
  check('gate — the floor is the server\'s own number, not the script\'s minimum: were `ppVolMin` lowered to 5, a POP reading 5× to 9.9× would come strong (no `| weak`) and is still Momentum names only here; announced on the list',
    ['5x', '6.2x', '9x', '9.9x'].every((v) => !popV(v).weak && off(popV(v)) === 'quiet' && on(popV(v)) === 'notify' && off(backV(v)) === 'quiet' && on(backV(v)) === 'notify'));
  check('gate — …and it takes nothing from `weak` but "weak is quiet": a 9.96 printed `vol 10x | … | weak` is quiet on and off the list, and the same message without `| weak` is announced off it',
    off(parseTvMessage(POP_EDGE_MSG)!) === 'quiet' && on(parseTvMessage(POP_EDGE_MSG)!) === 'quiet'
      && off(parseTvMessage(POP_EDGE_MSG.replace(' | weak', ''))!) === 'notify' && off({ ...parseTvMessage(BACK_EDGE_MSG.replace(' | weak', ''))!, back_n: 1 }) === 'notify');
  check('gate — a BACK is judged on its own reading and conditions: over the floor it is announced off the list after a POP that was quiet (under the floor, weak, switched off) and with no POP at all',
    (() => { const k = new TvSetupGate();
      return k.admit(popV('9.9x'), T0, false, false) === 'quiet' && k.admit(backV('212.4x'), T0 + 300, false, false) === 'notify'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(popWeak50, T0, false, false) === 'quiet' && k.admit(backV('212.4x'), T0 + 300, false, false) === 'notify'; })()
      && off(backV('212.4x'), only(['back'])) === 'notify' && off(backV('212.4x')) === 'notify');
  check('gate — a quiet off-list POP uses nothing up: the same ticker\'s next POP, over the floor and off the list, is announced; so is a strong one right after a weak one',
    (() => { const k = new TvSetupGate();
      return k.admit(popV('9.9x'), T0, false, false) === 'quiet' && k.admit({ ...popV('212.4x'), pop_n: 2 }, T0 + 240, false, false) === 'notify'; })()
      && (() => { const k = new TvSetupGate();
        return k.admit(popWeak50, T0, false, false) === 'quiet' && k.admit(popV('212.4x'), T0 + 1, false, false) === 'notify'; })());

  // The other stages: the floor is the POP's and the BACK's alone
  const band = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 2 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!;
  const ema = parseTvMessage('EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | day high +25% | vwap 30s | tf 30S')!;
  const bounce = parseTvMessage('BOUNCE OMH 8.2 | stop 8.0 | sVWAP 8.01 (+2.4%) | ema 9 8.1 | line session | from ema | candle 1 | bounce 1 | since 3 | vwap 30s | tf 30S')!;
  const cross = parseTvMessage('CROSS OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.0 (+1.1%) | open 7.9 | line session | candle 5 | bb 45S | cross 1 | day high +25% | vol 50x | tf 30S')!;
  check('the TURN is unchanged: off the list it is still quiet, with a `vol_x` of 500 on it too; with the rule unticked its +30% day-high path is as it was; on the list announced',
    off(turn) === 'quiet' && off({ ...turn, vol_x: 500 }) === 'quiet' && off({ ...turn, vol_x: 500, day_gain: 300 }) === 'quiet'
      && off({ ...turn, vol_x: 500 }, lax()) === 'quiet' && off({ ...turn, day_gain: TV_SETUP.vb_fresh_gain }, lax()) === 'notify'
      && off({ ...turn, vol_x: 500, day_gain: TV_SETUP.vb_fresh_gain - 1 }, lax()) === 'quiet' && on(turn) === 'notify' && on({ ...turn, vol_x: 500 }) === 'notify');
  check('the EMA cross, the band cross and the BOUNCE are unchanged: off the list quiet, with a `vol_x` of 500 on them too; the rule unticked and +30% announces as before',
    [ema, band, bounce].every((s) => off(s) === 'quiet' && off({ ...s, vol_x: 500 }) === 'quiet' && off({ ...s, vol_x: 500, day_gain: 29 }, lax()) === 'quiet'
      && off({ ...s, day_gain: 31 }, lax()) === 'notify' && on(s) === 'notify'));
  check('the CROSS and the PULLBACK are unchanged: a CROSS off the list is quiet under a +30% day high whatever its own `vol` (50×) and announced at +30%; a PULLBACK announces off the list as it always did',
    cross.vol_x === 50 && off(cross) === 'quiet' && off({ ...cross, day_gain: 31 }) === 'notify' && on(cross) === 'notify'
      && off(parseTvMessage('PULLBACK AIXI 1.48 | sVWAP 1.45 (+2.1%) | mVWAP 1.57 (-5.7%) | line session | touch 1 | day high +41% | tf 1')!) === 'notify');
  {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/services/tv-setups.ts'), 'utf8');
    check('the gate reads the floor in the basis stages\' branch alone (popFreeOfList is false for a TURN): one `&& !free` on the list\'s condition there; the EMA family\'s and the VB\'s conditions are the two they were',
      src.includes('      const free = popFreeOfList(sig);\n      const quiet = !this.announced.has(sig.stage) || weakPop || pastCap(sig)\n'
        + '        || (TV_SETUP.vb_momentum_only && !onMomentum && !fresh && !free);\n      return quiet ? \'quiet\' : \'notify\';')
        && (src.match(/popFreeOfList\(sig\)/g) ?? []).length === 1 && (src.match(/&& !free\b/g) ?? []).length === 1
        && (src.match(/\|\| \(TV_SETUP\.vb_momentum_only && !onMomentum && !fresh\);/g) ?? []).length === 2
        && src.includes('  pp_free_vol: 10,\n'));
  }

  // The rule in words: the log lines of routes/tv.ts, and the poller's line for a POP / BACK
  check('the rule\'s description, ticked and unticked, names the exception with the floor\'s number',
    momentumRuleText(true) === 'Momentum names only; a POP / BACK with a volume reading of 10× or more is announced off the list too'
      && momentumRuleText(false) === 'Momentum names, or a +30% day high; a POP / BACK with a volume reading of 10× or more is announced off the list too'
      && momentumRuleText(true).includes(`${TV_SETUP.pp_free_vol}×`) && momentumRuleText(false).includes(`+${TV_SETUP.vb_fresh_gain}%`));
  {
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const tvSrc = readFileSync(resolve(srcDir, 'routes/tv.ts'), 'utf8');
    const pollerSrc = readFileSync(resolve(srcDir, 'services/poller.ts'), 'utf8');
    const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'), pollerSrc.indexOf('  private pushOpportunityAlerts('));
    const tvCode = tvSrc.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    check('routes/tv.ts states the rule through that description in both its log lines (at load and when the rule is saved), and words it nowhere else',
      tvSrc.includes('console.log(`[tv-setup] EMA / BAND / BOUNCE / TURN / POP / BACK: ${momentumRuleText(gate.emaMomentumOnly())}${rulesRow ? \'\' : \' (default)\'}`);')
        && tvSrc.includes('console.log(`[tv-setup] EMA / BAND / BOUNCE / TURN / POP / BACK set to: ${momentumRuleText(rules.ema_momo_only)}`);')
        && (tvCode.match(/momentumRuleText\(/g) ?? []).length === 2 && !tvCode.includes('Momentum names only') && !tvCode.includes('day high'));
    check('routes/tv.ts: the quiet reason is as it was — muted, weak, capped, else "offlist" — so an off-list POP under the floor is still "offlist"; the gate alone decides who is announced',
      /: !gate\.announces\(sig\.stage\) \? 'muted'\s*\n\s*: isWeak\(sig\) \? 'weak'\s*\n\s*: capped && !capExempt \? 'capped' : 'offlist';/.test(tvSrc)
        && tvCode.includes('const verdict = gate.admit(sig, Math.floor(Date.now() / 1000), capExempt, onMomentum);')
        && !tvCode.includes('pp_free_vol') && !tvCode.includes('popFreeOfList') && !tvCode.includes('vol_x'));
    check('GET / PUT /api/tv/settings carry the rule\'s switch and no description, and take no new setting: the floor is not in the response, the request or the stored rules',
      tvCode.includes('announced: gate.announcedStages(), stages: TV_STAGE_ORDER, defaults: DEFAULT_ANNOUNCED, ema_momo_only: gate.emaMomentumOnly(),\n});')
        && tvCode.includes('const settingsSchema = z.object({\n  announced: z.array(z.enum(TV_STAGE_ORDER as [string, ...string[]])).optional(),\n  ema_momo_only: z.boolean().optional(),\n})')
        && JSON.stringify(Object.keys(readStoredRules({ ema_momo_only: false, pp_free_vol: 5 }))) === '["ema_momo_only"]'
        && JSON.stringify(readStoredRules({ ema_momo_only: false, pp_free_vol: 5 })) === '{"ema_momo_only":false}' && TV_SETUP.pp_free_vol === 10);
    check('the poller\'s POP / BACK log line says when one was announced off the list for its volume, and what kept a quiet off-list one under the floor',
      deliver.includes('(mode === \'notify\' && row == null && popFreeOfList(sig) ? ` · off our Momentum list, announced for its volume (${TV_SETUP.pp_free_vol}x or more)` : \'\') +')
        && deliver.includes(': why === \'offlist\' ? ` · quiet (off our Momentum list, ${sig.vol_x != null ? `volume under ${TV_SETUP.pp_free_vol}x` : \'no volume reading\'})`')
        && (deliver.match(/popFreeOfList\(sig\)/g) ?? []).length === 2
        && (deliver.match(/' · quiet \(off our Momentum list\)'/g) ?? []).length === 6);   // v68: 2T; SQZ also logs offlist
    check('…and on the phone it buzzes like an on-list one: every other off-list setup is still a silent message (TV_SETUP.offscreen_silent), a POP / BACK over the floor is left out of that',
      TV_SETUP.offscreen_silent === true && deliver.includes("const silent = outcome || (row == null && TV_SETUP.offscreen_silent && !popFreeOfList(sig) && sig.stage !== 'tap' && !BRK_STAGES.has(sig.stage) && sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));"));   // v65: nor a PULL; 2026-12-29: nor >= 1h swing SQZ
  }

  // Telegram: an off-list one's text keeps the "not on our Momentum list" line, and says nothing untrue
  const links = '<a href="https://www.tradingview.com/chart/?symbol=NASDAQ%3ARAYA">TradingView</a> · <a href="https://finviz.com/quote.ashx?t=RAYA">Finviz</a>';
  const popOff = formatTvSetupAlert(popV('212.4x'), 'NASDAQ:RAYA', null);
  check('Telegram — a POP announced off the list, whole: no ⭐, its volume, and the "not on our Momentum list" line as before',
    popOff === ['📐 💥 <b>POP</b>  <b>RAYA</b>  $0.5800',
      '<i>a pop: the run\'s high got 31.5% above its 1m basis (SMA 15) — a heads-up, no entry: the entry is the BACK, the first pullback to the basis</i>',
      'pop 1 today (first) · volume 212.4× the 20 candles before the pop',
      'basis $0.4600 (+26.1%) · sVWAP $0.4700 (+23.4%)',
      '<i>not on our Momentum list</i>',
      'day high +29% · tf 1',
      links].join('\n'), popOff);
  const backOff = formatTvSetupAlert(backV('212.4x'), 'NASDAQ:RAYA', null);
  check('Telegram — a BACK announced off the list, whole',
    backOff === ['📐 🎯 <b>BACK</b>  <b>RAYA</b>  $0.9100',
      '<i>the first pullback after the pop: price came back to its 1m basis (SMA 15) and bounced (at the 1m close) — the entry</i>',
      'stop $0.8200 (-9.9%, under the pullback\'s low) · back 1 today (first) · the run\'s high got 150.2% above the basis · its POP\'s volume 212.4× the 20 candles before it · 11 candles after the POP · MACD green',
      'basis $0.9000 (+1.1%) · sVWAP $0.8800 (+3.4%)',
      '<i>not on our Momentum list</i>',
      'day high +156% · tf 1',
      links].join('\n'), backOff);
  check('Telegram — …neither claims the list: no ⭐ and no "on Momentum" but in "not on our Momentum list"; on the list the text is the one pinned in the section above',
    [popOff, backOff].every((h) => !h.includes('⭐') && !h.includes('<b>on Momentum</b>') && (h.match(/Momentum/g) ?? []).length === 1 && !h.includes('null') && !h.includes('undefined'))
      && formatTvSetupAlert(popV('212.4x'), 'NASDAQ:RAYA', { change_pct: 24.1, grade: 'B+', float_m: 3.2 }).includes('⭐ <b>on Momentum</b> · grade B+'));
}

// v50 (operator, 2026-11-28, after the POPs were measured by the stock's RVol in research/ema-vwap/pop_entry_study.py: "yes,
// add rvol to the POP alert", then "just add it, not a setting"): every POP and BACK message can carry `| rvol1 <n> | rvol5
// <n>` right after `| vol …x` — the stock's relative volume over the last 1 and 5 minutes at the POP candle, a whole number of
// percent (`rvol1 48210` = 48,210%; a BACK carries its POP's; either piece is left out when the script has no reading). They
// are read into `tv_rv1` / `tv_rv5`, NOT `rv1`: a stored row's `rv1` is the dashboard's own RVol 1m for the ticker (Finviz
// volume, the Momentum row's rel_vol_1min, attached by the poller), another number that stays as it was. popFields carries the
// two into the live alert and the row, storedSetupFields passes them back to a reloaded page, and the Telegram text names them
// on the line with the volume reading. A reading only: no gate verdict, cap, list rule or TV_SETUP number looks at them.
// The two messages are the examples in the script's comments (checked against them in the Contract section below).
const POP_RV_MSG = 'POP MNDR 0.84 | sVWAP 0.62 (+35.5%) | sma 15 0.59 (+42.4%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | candle 1 | pop 1 | day high +44% | vwap 30s | tf 1';
// v51: the POP with the band's two readings after `rvol5` (the script's example, section 9's comments)
const POP_BB_MSG = 'POP MNDR 0.84 | sVWAP 0.62 (+35.5%) | sma 15 0.59 (+42.4%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.2 | bbo 3.1 | candle 1 | pop 1 | day high +44% | vwap 30s | tf 1';
// v53: a BACK sent at the touch of the basis (the script's example, section 9): no `stop`, `touched` the level
const BACK_TOUCH_MSG = 'BACK MNDR 0.62 | sVWAP 0.6 (+3.3%) | sma 15 0.62 (+0.3%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.2 | bbo 3.1 | candle 1 | back 1 | since 4 | green 0 | touched 0.62 | day high +44% | vwap 30s | tf 1';
const BACK_RV_MSG = 'BACK MNDR 0.97 | stop 0.93 | sVWAP 0.9 (+7.8%) | sma 15 0.96 (+1.0%) | ran 91.2% | vol 27.6x | rvol1 48210 | rvol5 11975 | candle 1 | back 1 | since 9 | green 1 | day high +88% | vwap 30s | tf 1';
console.log('POP and BACK: the stock\'s RVol (v50, 2026-11-28)');
{
  const T0 = 1_795_860_000;
  const prv = parseTvMessage(POP_RV_MSG);
  const brv = parseTvMessage(BACK_RV_MSG);
  const RV_KEYS = ['tv_rv1', 'tv_rv5'];
  // every field of `a` but the readings is `b`'s
  const sameBut = (a: TvSetupSignal | null, b: TvSetupSignal | null, skip: string[]) => a != null && b != null
    && Object.keys(a).length === Object.keys(b).length
    && (Object.keys(a) as Array<keyof TvSetupSignal>).every((k) => skip.includes(k) || a[k] === b[k]);
  const lax = () => { const x = new TvSetupGate(); x.setEmaMomentumOnly(false); return x; };
  const only = (stages: Parameters<TvSetupGate['setAnnounced']>[0]) => { const x = new TvSetupGate(); x.setAnnounced(stages); return x; };

  // The messages
  check('v50: the POP example parses to every field — `rvol1 48210` into tv_rv1, `rvol5 11975` into tv_rv5, `vol 27.6x` into vol_x as before, not weak',
    prv?.stage === 'pop' && prv.ticker === 'MNDR' && prv.price === 0.84 && prv.svwap === 0.62 && prv.spx_pct === 35.5 && prv.mvwap === null && prv.px_pct === null
      && prv.yvwap === null && prv.sma_len === 15 && prv.sma === 0.59 && prv.sma_pct === 42.4 && prv.ran_pct === 43.5 && prv.vol_x === 27.6
      && prv.tv_rv1 === 48210 && prv.tv_rv5 === 11975 && prv.candle_tf === '1' && prv.pop_n === 1 && prv.weak === false && prv.day_gain === 44
      && prv.ah_gain === null && prv.vwap_src === '30s' && prv.tf === '1' && prv.stop === null && prv.since_n === null && prv.macd_green === null
      && prv.back_n === null && prv.run_pct === null, JSON.stringify(prv));
  check('v50: the BACK example parses to every field — its POP\'s `rvol1 48210` / `rvol5 11975`, its POP\'s `vol 27.6x`, not weak',
    brv?.stage === 'back' && brv.ticker === 'MNDR' && brv.price === 0.97 && brv.stop === 0.93 && brv.svwap === 0.9 && brv.spx_pct === 7.8 && brv.mvwap === null
      && brv.sma_len === 15 && brv.sma === 0.96 && brv.sma_pct === 1 && brv.ran_pct === 91.2 && brv.vol_x === 27.6 && brv.tv_rv1 === 48210 && brv.tv_rv5 === 11975
      && brv.candle_tf === '1' && brv.back_n === 1 && brv.since_n === 9 && brv.macd_green === true && brv.weak === false && brv.day_gain === 88
      && brv.vwap_src === '30s' && brv.tf === '1' && brv.pop_n === null, JSON.stringify(brv));
  check('v50: …the parser writes them under `tv_rv1` / `tv_rv5` and nothing else: no `rv1`, `rv5` or `rel_vol_1min` key on a signal',
    [prv!, brv!, parseTvMessage(POP_MSG)!, parseTvMessage({ stage: 'pop', ticker: 'MNDR', rv1: 500 })!].every((s) => 'tv_rv1' in s && 'tv_rv5' in s
      && !('rv1' in s) && !('rv5' in s) && !('rel_vol_1min' in s) && !('rvol1' in s) && !('rvol5' in s)));
  const onlyR1 = parseTvMessage(POP_RV_MSG.replace(' | rvol5 11975', ''));
  const onlyR5 = parseTvMessage(POP_RV_MSG.replace(' | rvol1 48210', ''));
  const neither = parseTvMessage(POP_RV_MSG.replace(' | rvol1 48210 | rvol5 11975', ''));
  const bOnlyR1 = parseTvMessage(BACK_RV_MSG.replace(' | rvol5 11975', ''));
  const bOnlyR5 = parseTvMessage(BACK_RV_MSG.replace(' | rvol1 48210', ''));
  const bNeither = parseTvMessage(BACK_RV_MSG.replace(' | rvol1 48210 | rvol5 11975', ''));
  check('v50: one piece or neither (the script leaves one out when it has no reading) — only `rvol1`, only `rvol5`, neither: the missing one reads null and every other field, `vol` among them, is as with both',
    onlyR1?.tv_rv1 === 48210 && onlyR1.tv_rv5 === null && onlyR5?.tv_rv1 === null && onlyR5.tv_rv5 === 11975 && neither?.tv_rv1 === null && neither.tv_rv5 === null
      && bOnlyR1?.tv_rv1 === 48210 && bOnlyR1.tv_rv5 === null && bOnlyR5?.tv_rv1 === null && bOnlyR5.tv_rv5 === 11975 && bNeither?.tv_rv1 === null && bNeither.tv_rv5 === null
      && [onlyR1, onlyR5, neither].every((s) => sameBut(s, prv, RV_KEYS) && s?.vol_x === 27.6)
      && [bOnlyR1, bOnlyR5, bNeither].every((s) => sameBut(s, brv, RV_KEYS) && s?.vol_x === 27.6),
    `${JSON.stringify(onlyR1)} ${JSON.stringify(onlyR5)}`);
  const noVol = parseTvMessage(POP_RV_MSG.replace(' | vol 27.6x', ''));
  const bNoVol = parseTvMessage(BACK_RV_MSG.replace(' | vol 27.6x', ''));
  check('v50: a message with `vol` and no `rvol` (every v49 message) reads both null and `vol` as before; one with `rvol` and no `vol` reads no `vol_x` (`vol` is never read off `rvol1` / `rvol5`)',
    [POP_VOL_MSG, POP_WEAK_MSG, BACK_VOL_MSG, BACK_WEAK_MSG, POP_EDGE_MSG, BACK_EDGE_MSG].every((m) => { const s = parseTvMessage(m);
      return s?.tv_rv1 === null && s.tv_rv5 === null && s.vol_x != null && s.vol_x > 0; })
      && parseTvMessage(POP_VOL_MSG)?.vol_x === 212.4 && parseTvMessage(BACK_WEAK_MSG)?.vol_x === 6.2 && parseTvMessage(POP_EDGE_MSG)?.vol_x === 10
      && noVol?.vol_x === null && noVol.tv_rv1 === 48210 && noVol.tv_rv5 === 11975 && sameBut(noVol, prv, ['vol_x'])
      && bNoVol?.vol_x === null && bNoVol.tv_rv1 === 48210 && bNoVol.tv_rv5 === 11975 && sameBut(bNoVol, brv, ['vol_x']),
    `${JSON.stringify(noVol)}`);
  const rvWith = (m: string, from: string, to: string) => parseTvMessage(m.replace(from, to));
  check('v50: `rvol1` is never read off `rvol5`, nor the other way round: in either order, with other numbers; `rvol10`, `rvol15`, `rvol50`, `rvol51`, `rvol`, `rvol 1` are no reading',
    rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol5 11975 | rvol1 48210')?.tv_rv1 === 48210 && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol5 11975 | rvol1 48210')?.tv_rv5 === 11975
      && rvWith(BACK_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol5 11975 | rvol1 48210')?.tv_rv1 === 48210 && rvWith(BACK_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol5 11975 | rvol1 48210')?.tv_rv5 === 11975
      && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1 7 | rvol5 7000')?.tv_rv1 === 7 && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1 7 | rvol5 7000')?.tv_rv5 === 7000
      && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1 7000 | rvol5 7')?.tv_rv1 === 7000 && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1 7000 | rvol5 7')?.tv_rv5 === 7
      && onlyR5?.tv_rv1 === null && onlyR1?.tv_rv5 === null
      && ['rvol10 48210', 'rvol15 48210', 'rvol 48210', 'rvol 1 48210', 'rvol1x 48210', 'vol1 48210'].every((p) => { const s = rvWith(POP_RV_MSG, 'rvol1 48210', p);
        return s?.tv_rv1 === null && s.tv_rv5 === 11975 && s.vol_x === 27.6; })
      && ['rvol50 11975', 'rvol51 11975', 'rvol 11975', 'rvol 5 11975', 'vol5 11975'].every((p) => { const s = rvWith(POP_RV_MSG, 'rvol5 11975', p);
        return s?.tv_rv5 === null && s.tv_rv1 === 48210 && s.vol_x === 27.6; }));
  check('v50: …read after a "|" only: a POP or a BACK on a ticker named RVOL1, RVOL5 or RVOL has no reading of the name\'s making, and keeps its own',
    parseTvMessage(POP_MSG.replace('SVRE', 'RVOL1'))?.tv_rv1 === null && parseTvMessage(POP_MSG.replace('SVRE', 'RVOL1'))?.ticker === 'RVOL1'
      && parseTvMessage(BACK_MSG.replace('SVRE', 'RVOL5'))?.tv_rv5 === null && parseTvMessage(BACK_MSG.replace('SVRE', 'RVOL5'))?.ticker === 'RVOL5'
      && parseTvMessage(POP_RV_MSG.replace('MNDR', 'RVOL1'))?.tv_rv1 === 48210 && parseTvMessage(POP_RV_MSG.replace('MNDR', 'RVOL5'))?.tv_rv5 === 11975
      && parseTvMessage(POP_RV_MSG.replace('MNDR', 'RVOL'))?.ticker === 'RVOL' && parseTvMessage(POP_RV_MSG.replace('MNDR', 'RVOL'))?.vol_x === 27.6
      && parseTvMessage(POP_MSG.replace('SVRE', 'RVOL'))?.vol_x === null);
  // Pine's str.tostring(math.round(x)) prints a whole number with no separators, however big
  const big = ['0', '1', '7', '99', '999', '1000', '12000', '48210', '100000', '1234567', '99999999'];
  check('v50: big and small numbers read exactly — 0, 1, 7, 99, 999, 1000, 12000, 48210, 100000, 1234567, 99999999 — in `rvol1` and in `rvol5`, in a POP and a BACK (and a decimal, `48210.5`, `0.4`, should one come)',
    big.every((n) => [POP_RV_MSG, BACK_RV_MSG].every((m) => rvWith(m, 'rvol1 48210', `rvol1 ${n}`)?.tv_rv1 === Number(n) && rvWith(m, 'rvol1 48210', `rvol1 ${n}`)?.tv_rv5 === 11975
      && rvWith(m, 'rvol5 11975', `rvol5 ${n}`)?.tv_rv5 === Number(n) && rvWith(m, 'rvol5 11975', `rvol5 ${n}`)?.tv_rv1 === 48210))
      && rvWith(POP_RV_MSG, 'rvol1 48210', 'rvol1 48210.5')?.tv_rv1 === 48210.5 && rvWith(BACK_RV_MSG, 'rvol5 11975', 'rvol5 0.4')?.tv_rv5 === 0.4
      && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'RVOL1 48210 | RVol5 11975')?.tv_rv1 === 48210 && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'RVOL1 48210 | RVol5 11975')?.tv_rv5 === 11975
      && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1  48210  | rvol5\t11975')?.tv_rv1 === 48210 && rvWith(POP_RV_MSG, 'rvol1 48210 | rvol5 11975', 'rvol1  48210  | rvol5\t11975')?.tv_rv5 === 11975);
  check('v50: …a number that isn\'t a plain one is no reading, and the rest of the message still parses ("", "x", "-5", "+5", "48,210", "1e5", "48210%", "48210x", ".5", "NaN", "48210 5")',
    ['', 'x', '-5', '+5', '48,210', '1e5', '48210%', '48210x', '.5', 'NaN', '48210 5'].every((v) => {
      const s = rvWith(POP_RV_MSG, 'rvol1 48210', `rvol1 ${v}`);
      const b5 = rvWith(BACK_RV_MSG, 'rvol5 11975', `rvol5 ${v}`);
      return s?.stage === 'pop' && s.tv_rv1 === null && s.tv_rv5 === 11975 && s.vol_x === 27.6 && s.pop_n === 1 && s.candle_tf === '1' && s.day_gain === 44
        && b5?.stage === 'back' && b5.tv_rv5 === null && b5.tv_rv1 === 48210 && b5.vol_x === 27.6 && b5.back_n === 1 && b5.since_n === 9; }));
  // A JSON body: the signal's names (`tv_rv1` / `tv_rv5`) or the message's (`rvol1` / `rvol5`), never the row's `rv1`
  const prvJs = parseTvMessage({ stage: 'pop', ticker: 'MNDR', price: 0.84, svwap: 0.62, spx_pct: 35.5, sma_len: 15, sma: 0.59, sma_pct: 42.4, ran_pct: 43.5,
    vol_x: 27.6, tv_rv1: 48210, tv_rv5: 11975, candle_tf: '1', pop_n: 1, day_gain: 44, vwap_src: '30s', tf: '1' });
  const brvJs = parseTvMessage(JSON.stringify({ stage: 'back', ticker: 'MNDR', price: 0.97, stop: 0.93, svwap: 0.9, spx_pct: 7.8, sma_len: 15, sma: 0.96, sma_pct: 1,
    ran: 91.2, vol_x: 27.6, rvol1: '48210', rvol5: 11975, candle: '1', back: 1, since: 9, green: 1, day_gain: 88, vwap: '30s', tf: '1' }));
  check('v50: the JSON bodies read field for field as the messages do — `tv_rv1` / `tv_rv5` by the signal\'s names, `rvol1` / `rvol5` (a number or a numeric string) by the message\'s',
    sameBut(prvJs, prv, []) && sameBut(brvJs, brv, []) && prvJs?.tv_rv1 === 48210 && brvJs?.tv_rv5 === 11975, `${JSON.stringify(prvJs)} ${JSON.stringify(brvJs)}`);
  const js = (o: Record<string, unknown>) => parseTvMessage({ stage: 'pop', ticker: 'MNDR', ...o });
  check('v50: …`tv_rv1` wins over `rvol1` when both come; `rv1` / `rv5` (a row\'s dashboard RVol) are never read; junk is no reading',
    js({ tv_rv1: 48210, rvol1: 7 })?.tv_rv1 === 48210 && js({ tv_rv5: 11975, rvol5: 7 })?.tv_rv5 === 11975 && js({ tv_rv1: null, rvol1: 7 })?.tv_rv1 === 7
      && js({ rv1: 500, rv5: 600 })?.tv_rv1 === null && js({ rv1: 500, rv5: 600 })?.tv_rv5 === null && js({ rel_vol_1min: 500 })?.tv_rv1 === null
      && ['48,210', '5x', true, false, {}, [], '', 'NaN', undefined, null].every((v) => js({ tv_rv1: v, rvol5: v })?.tv_rv1 === null && js({ tv_rv1: v, rvol5: v })?.tv_rv5 === null)
      && js({ tv_rv1: 0, tv_rv5: '0' })?.tv_rv1 === 0 && js({ tv_rv1: 0, tv_rv5: '0' })?.tv_rv5 === 0 && js({})?.tv_rv1 === null && js({})?.tv_rv5 === null);
  check('v50: the other stages\' messages carry no RVol reading (PULLBACK, CROSS, RETEST, EMA, the band\'s, BOUNCE, TURN, and the v48 / v49 POPs and BACKs)',
    ['PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1',
      'CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S',
      'RETEST AIOK 17.28 | stop 17.09 | sVWAP 17.1 (+1.1%) | mVWAP 14.2 (+21.7%) | line session | candle 5 | bb 45S | retest 1 | day high +46% | vwap 30s | tf 30S',
      'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S',
      'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 1 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S',
      'BOUNCE PARA 0.1021 | stop 0.0985 | sVWAP 0.0975 (+4.7%) | ema 9 0.099 | line session | from ema+vwap | candle 3 | bounce 1 | since 3 | day high +25% | vwap 30s | tf 30S',
      TURN_MSG, POP_MSG, BACK_MSG].every((m) => { const s = parseTvMessage(m); return s != null && s.tv_rv1 === null && s.tv_rv5 === null; }));

  // What a row stores and what a reloaded page reads back
  check('v50: popFields carries the two readings, after `weak`, into a POP row and a BACK row (and the live alert): the POP\'s nine fields, the BACK\'s twelve',
    JSON.stringify(popFields(prv!)) === JSON.stringify({ candle_tf: '1', sma_len: 15, sma: 0.59, sma_pct: 42.4, ran_pct: 43.5, pop_n: 1, weak: false, tv_rv1: 48210, tv_rv5: 11975 })
      && JSON.stringify(popFields(brv!)) === JSON.stringify({ candle_tf: '1', stop: 0.93, since_n: 9, sma_len: 15, sma: 0.96, sma_pct: 1, ran_pct: 91.2, back_n: 1, macd_green: true, weak: false, tv_rv1: 48210, tv_rv5: 11975 }),
    `${JSON.stringify(popFields(prv!))} ${JSON.stringify(popFields(brv!))}`);
  const turnRv = parseTvMessage(`${TURN_MSG.replace(' | candle 1', ' | rvol1 48210 | rvol5 11975 | candle 1')}`)!;
  check('v50: …one piece alone stores the other as null, neither stores both null (a v50 row without a reading has the keys); no other stage\'s fields have them, even when its message carried the pieces; no `rv1` key in any',
    popFields(onlyR1!).tv_rv1 === 48210 && popFields(onlyR1!).tv_rv5 === null && popFields(bOnlyR5!).tv_rv1 === null && popFields(bOnlyR5!).tv_rv5 === 11975
      && 'tv_rv1' in popFields(neither!) && popFields(neither!).tv_rv1 === null && popFields(bNeither!).tv_rv5 === null
      && popFields({ ...prv!, tv_rv1: undefined, tv_rv5: undefined }).tv_rv1 === null && popFields({ ...brv!, tv_rv1: undefined, tv_rv5: undefined }).tv_rv5 === null
      && turnRv.stage === 'turn' && turnRv.tv_rv1 === 48210 && Object.keys(popFields(turnRv)).length === 0 && !('tv_rv1' in turnFields(turnRv))
      && [vbFields, emaFields, turnFields].every((f) => [prv!, brv!].every((s) => !('tv_rv1' in f(s)) && !('tv_rv5' in f(s))))
      && [prv!, brv!, onlyR1!, neither!].every((s) => !('rv1' in popFields(s)) && !('rv5' in popFields(s))));
  // A row as the poller writes it and Postgres hands it back (jsonb): the fields every row has — `rv1` among them, the
  // dashboard's RVol 1m for the ticker (3500 here) — then the stage's own
  const rowOf = (s: TvSetupSignal): Record<string, unknown> => JSON.parse(JSON.stringify({ stage: s.stage, price: s.price, tf: s.tf, vol_x: s.vol_x,
    run_pct: s.run_pct, svwap: s.svwap ?? null, rv1: 3500, ...vbFields(s), ...emaFields(s), ...turnFields(s), ...popFields(s) })) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);   // the route's own reader (`rel_vol_1min: num(m.rv1)`)
  check('v50: the round trip — a stored POP row and BACK row read back with their `tv_rv1` 48210 and `tv_rv5` 11975, field for field what popFields stored (nine and twelve); the row\'s `rv1` stays the dashboard\'s (3500) and is never one of them',
    [prv!, brv!, onlyR1!, bOnlyR5!, neither!].every((s) => { const back = storedSetupFields(rowOf(s)); const stored = popFields(s) as Record<string, unknown>;
      return Object.keys(back).length === Object.keys(stored).length && Object.keys(stored).every((k) => back[k] === stored[k])
        && Object.keys(back).length === (s.stage === 'pop' ? 9 : 12) && !('rv1' in back) && num(rowOf(s).rv1) === 3500; })
      && storedSetupFields(rowOf(prv!)).tv_rv1 === 48210 && storedSetupFields(rowOf(prv!)).tv_rv5 === 11975
      && storedSetupFields(rowOf(brv!)).tv_rv1 === 48210 && storedSetupFields(rowOf(brv!)).tv_rv5 === 11975
      && storedSetupFields(rowOf(onlyR1!)).tv_rv5 === null && 'tv_rv5' in storedSetupFields(rowOf(onlyR1!))
      && storedStage(rowOf(prv!)) === 'pop' && storedStage(rowOf(brv!)) === 'back',
    `${JSON.stringify(storedSetupFields(rowOf(prv!)))} ${JSON.stringify(storedSetupFields(rowOf(brv!)))}`);
  check('v50: …a row stored before v50 (no `tv_rv1` / `tv_rv5` keys) reads back without them; junk in them reads null; a row\'s `rv1` alone gives no `tv_rv1`, and another stage\'s row gets none',
    !('tv_rv1' in storedSetupFields({ stage: 'pop', candle_tf: '1', sma_len: 15, sma: 0.46, sma_pct: 26.1, ran_pct: 31.5, pop_n: 1, weak: false, rv1: 3500 }))
      && Object.keys(storedSetupFields({ stage: 'pop', candle_tf: '1', sma_len: 15, sma: 0.46, sma_pct: 26.1, ran_pct: 31.5, pop_n: 1, weak: false, rv1: 3500 })).length === 7
      && storedSetupFields({ stage: 'pop', tv_rv1: '48210', tv_rv5: 'x' }).tv_rv1 === null && storedSetupFields({ stage: 'pop', tv_rv1: '48210', tv_rv5: 'x' }).tv_rv5 === null
      && storedSetupFields({ stage: 'back', tv_rv1: NaN, tv_rv5: true }).tv_rv1 === null && storedSetupFields({ stage: 'back', tv_rv1: NaN, tv_rv5: true }).tv_rv5 === null
      && Object.keys(storedSetupFields({ rv1: 48210, rv5: 11975, rel_vol_1min: 48210 })).length === 0
      && !('tv_rv1' in storedSetupFields(rowOf(parseTvMessage(TURN_MSG)!))) && !('tv_rv1' in storedSetupFields(rowOf(turnRv))));
  {
    const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const bare = (src: string) => src.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    const tvSetupsSrc = readFileSync(resolve(srcDir, 'services/tv-setups.ts'), 'utf8');
    const pollerSrc = readFileSync(resolve(srcDir, 'services/poller.ts'), 'utf8');
    const screenerSrc = readFileSync(resolve(srcDir, 'routes/screener.ts'), 'utf8');
    const tvSrc = readFileSync(resolve(srcDir, 'routes/tv.ts'), 'utf8');
    const oppSrc = readFileSync(resolve(srcDir, 'services/opportunity-alerts.ts'), 'utf8');
    const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'), pollerSrc.indexOf('  private pushOpportunityAlerts('));
    check('v50: the poller writes the readings through popFields alone (in the live alert\'s setup and in the row), never by name; the row\'s `rv1` is still the dashboard\'s `rel_vol_1min`, the alert\'s `rel_vol_1min` still the Momentum row\'s',
      deliver.length > 2000 && (deliver.match(/\.\.\.popFields\(sig\),/g) ?? []).length === 2 && !/\btv_rv[15]\s*:/.test(bare(deliver))
        && deliver.includes('chg: alert.change_pct, grade: alert.grade, float_m: alert.float_m, rv1: alert.rel_vol_1min,')
        && deliver.includes('      rel_vol_1min: row?.rel_vol_1min ?? null,\n'));
    // 2026-11-29: a third write, on purpose: the bridge feed's copy of `setup` carries the dashboard's
    // own figures of the stock (`rv1`, `rv5`, `grade`, `chg`, `float_m`) for the automation's RVol
    // rule. It is the same number as the row's `rv1`, still not the script's `tv_rv1`.
    check('v50: `rv1` is used where it was and in the bridge feed\'s copy of the setup (2026-11-29) — in code, the two rows that write it (the poller\'s opportunity alerts and its tv_setup rows), the feed\'s copy, and the one route line that reads it; none in tv-setups.ts or opportunity-alerts.ts code',
      JSON.stringify(bare(pollerSrc).match(/\brv1\b[^,\n]*/g)) === JSON.stringify(['rv1: a.rel_vol_1min', 'rv1: alert.rel_vol_1min', 'rv1: alert.rel_vol_1min'])
        && deliver.includes('          ...alert.setup,\n          rv1: alert.rel_vol_1min, rv5: row?.rel_vol_5min ?? null,\n          grade: alert.grade, chg: alert.change_pct, float_m: alert.float_m,\n')
        && JSON.stringify(bare(screenerSrc).match(/\brv1\b[^,\n]*/g)) === JSON.stringify(['rv1)'])
        && bare(screenerSrc).includes('rel_vol_1min: num(m.rv1),')
        && !/\brv1\b/.test(bare(tvSetupsSrc)) && !/\brv1\b/.test(bare(oppSrc)) && !/\brv1\b/.test(bare(tvSrc)));
    check('v50: GET /api/screener/alerts passes the readings through storedSetupFields, whose numeric fields end with them (and hold no `rv1`); the route names neither',
      screenerSrc.includes('...storedSetupFields(m),') && !/tv_rv|rvol/i.test(bare(screenerSrc))
        && tvSetupsSrc.includes("  'ran_pct', 'pop_n', 'back_n',                        // the POP's and the BACK's (v48)\n  'tv_rv1', 'tv_rv5',")
        // v64: the JUMP's five follow the LINE's (until v64 the list ended "\n  'line_n'] as const;")
        && tvSetupsSrc.includes("\n  'drop_pct', 'gain_pct', 'usd_k', 'tap_n',               // the TAP's (v57; it shares `bb_mid`, `bb_mid_pct` and `since_n`)\n  'brk_top', 'push_pct', 'push_vol_x', 'pull_pct', 'base_n', 'brk_n',   // the BRK's (v59; it shares `gain_pct`)\n  'line_n',")
        && tvSetupsSrc.includes("\n  'jump_floor', 'jump_roof', 'band_wide_pct', 'wait_n', 'jump_n',              // the JUMP's (v64; it shares `gain_pct`)\n  'ema_pct', 'slope_pct', 'usd5_k', 'pull_n',                                  // the PULL's (v65; it shares `ema_len`, `ema`, `brk_top`, `gain_pct`)\n  'hand_n', 'half_px',                                                         // the by-hand 2T's (v72; it shares the 2T's others)\n  'dist_pct', 'sig_pct', 'sqz_low_pct', 'sqz_n',                               // BB-EMA Distance SQZ's (bb-ema-distance v2.3; shares `ema_len`, `ema`, `ema_pct`)\n  'proj_ema', 'usd30_k', 'rem_min', 't2_n'] as const;                          // the 2T's (v68; it shares `ema_len`, `ema`, `ema_pct`, `slope_pct`, `gain_pct`)")
        && !/STORED_\w+_FIELDS = \[[^\]]*'rv1'/.test(tvSetupsSrc));
    check('v50: the alert\'s setup type carries both, optional and nullable, beside the dashboard\'s own `rel_vol_1min` on the alert',
      /\n  tv_rv1\?: number \| null;/.test(oppSrc) && /\n  tv_rv5\?: number \| null;/.test(oppSrc) && oppSrc.includes('rel_vol_1min: number | null;'));
    // The server holds no number for them: compared with nothing but null, nowhere in the gate, the caps or the list rule
    const code = [tvSetupsSrc, tvSrc, screenerSrc, deliver].map(bare);
    const compared = code.map((src) => (src.match(/tv_rv[15]\s*(?:[<>]=?|[!=]==?)\s*(?!null\b)\S[^\n]*/g) ?? []).map((m) => m.trim()));
    const gateSrc = tvSetupsSrc.slice(tvSetupsSrc.indexOf('export class TvSetupGate {'), tvSetupsSrc.indexOf('export const TV_STAGE_LABEL'));
    const capSrc = tvSetupsSrc.slice(tvSetupsSrc.indexOf('export function pastCap('), tvSetupsSrc.indexOf('export function momentumRuleText('));
    check('v50: a reading only — `tv_rv1` / `tv_rv5` are held against nothing but null in tv-setups.ts, the two routes and deliverTvSetup; the gate, pastCap and popFreeOfList don\'t name them; routes/tv.ts doesn\'t either',
      JSON.stringify(compared) === JSON.stringify([[], [], [], []]) && code.every((src) => !/[<>]=?\s*(?:sig|s|m|o)\.tv_rv/.test(src))
        && gateSrc.length > 3000 && capSrc.length > 500 && capSrc.includes('export function popFreeOfList(') && !/tv_rv|rvol/i.test(gateSrc) && !/tv_rv|rvol/i.test(capSrc)
        && !/tv_rv|rvol/i.test(bare(tvSrc)), JSON.stringify(compared));
    check('v50: …and TV_SETUP gains no number: its keys are the sixteen it had (v57: and the TAP\'s cap, tp_cap; v59: and the BRK\'s, br_cap; v60: the LINE\'s, ln_cap; v64: the JUMP\'s, jp_cap; v65: the PULL\'s, pl_cap; v68: the 2T\'s, t2_cap; v72: its by-hand one\'s, t2h_cap), the one volume key still pp_free_vol',
      JSON.stringify(Object.keys(TV_SETUP)) === JSON.stringify(['dup_sec', 'notify_merge_sec', 'max_per_min', 'quiet_stages', 'pb_cap', 'pb_cap_exempt', 'vb_dup_sec',
        'vb_cap', 'vb_momentum_only', 'vb_fresh_gain', 'em_cap', 'em_momentum_only', 'tn_cap', 'pp_cap', 'pp_free_vol', 'tp_cap', 'br_cap', 'ln_cap', 'jp_cap', 'pl_cap', 't2_cap', 't2h_cap', 'sqz_cap', 'offscreen_silent'])
        && JSON.stringify(Object.keys(TV_SETUP).filter((k) => /vol|rv/i.test(k))) === '["pp_free_vol"]', JSON.stringify(Object.keys(TV_SETUP)));
    check('v50: the poller\'s POP / BACK log line names the readings the message carried right after the volume reading ("RVol 1m 48210%, 5m 11975%", a BACK\'s "POP RVol …")',
      deliver.includes('      const rvol = [sig.tv_rv1 != null ? `1m ${sig.tv_rv1}%` : \'\', sig.tv_rv5 != null ? `5m ${sig.tv_rv5}%` : \'\'].filter(Boolean).join(\', \');\n')
        && deliver.includes('(sig.vol_x != null ? ` · ${back ? \'POP vol\' : \'vol\'} ${sig.vol_x}x` : \'\') +   // v49: the POP\'s volume reading\n'
          + '        (rvol ? ` · ${back ? \'POP RVol\' : \'RVol\'} ${rvol}` : \'\') +   // v50: the stock\'s RVol at the POP\n'
          + '        ` · sVWAP ${sig.svwap ?? \'?\'} (${sig.spx_pct ?? \'?\'}%)`')
        && (deliver.match(/sig\.tv_rv[15]/g) ?? []).length === 4);
  }

  // The gate: with or without the readings, every verdict is the same
  const bases: TvSetupSignal[] = [prv!, brv!, { ...prv!, weak: true, pop_n: 0 }, { ...brv!, weak: true, back_n: 0 }, onlyR1!, bOnlyR5!,
    ...[POP_VOL_MSG, POP_WEAK_MSG, BACK_VOL_MSG, BACK_WEAK_MSG, POP_EDGE_MSG, BACK_EDGE_MSG, POP_MSG, BACK_MSG].map((m) => parseTvMessage(m)!)];
  const variants = (s: TvSetupSignal): TvSetupSignal[] => [s, { ...s, vol_x: 9.9 }, { ...s, vol_x: null }, { ...s, vol_x: TV_SETUP.pp_free_vol },
    { ...s, day_gain: 300 }, { ...s, day_gain: null },
    s.stage === 'pop' ? { ...s, pop_n: TV_SETUP.pp_cap + 1 } : { ...s, back_n: TV_SETUP.pp_cap + 1 },
    s.stage === 'pop' ? { ...s, pop_n: TV_SETUP.pp_cap } : { ...s, back_n: TV_SETUP.pp_cap }];
  const readings: Array<[number | null, number | null]> = [[null, null], [0, 0], [48210, null], [null, 11975], [48210, 11975], [11999, 12000], [99999999, 99999999], [1, 0]];
  const gates = [() => new TvSetupGate(), lax, () => only([]), () => only(['pop']), () => only(['back']), () => only([...TV_STAGE_ORDER]), () => only(['turn', 'ema'])];
  let combos = 0;
  const differ: string[] = [];
  for (const b of bases) {
    for (const v of variants(b)) {
      const { tv_rv1: _r1, tv_rv5: _r5, ...bare } = v;   // the same signal with no reading at all (a v49 one)
      for (const [r1, r5] of readings) {
        const withR: TvSetupSignal = { ...v, tv_rv1: r1, tv_rv5: r5 };
        if (pastCap(withR) !== pastCap(bare) || isWeak(withR) !== isWeak(bare) || popFreeOfList(withR) !== popFreeOfList(bare)) differ.push(`${b.ticker} ${b.stage} rv ${r1}/${r5}: cap/weak/free`);
        for (const g of gates) {
          for (const onM of [true, false]) {
            for (const ex of [false, true]) {
              combos++;
              const a = g().admit(withR, T0, ex, onM);
              if (a !== g().admit(bare, T0, ex, onM) || a !== g().admit({ ...v, tv_rv1: null, tv_rv5: null }, T0, ex, onM)) differ.push(`${b.ticker} ${b.stage} rv ${r1}/${r5} on ${onM} ex ${ex}: ${a}`);
            }
          }
        }
      }
    }
  }
  check(`v50: no gate verdict changes with the readings — ${combos} cases: strong and weak POPs and BACKs, over and under the volume floor and without a reading, on and off the list, the rule on and off, every switch set, at and past the cap, with a grade exemption; pastCap, isWeak and popFreeOfList the same too`,
    combos > 10000 && differ.length === 0, differ.slice(0, 5).join('; '));
  check('v50: …the readings free no POP from the list and hold none back: off the list a POP under the floor stays quiet with the biggest RVol, one over it is announced with an RVol of 0, a weak one is quiet with any',
    new TvSetupGate().admit({ ...prv!, vol_x: 9.9, tv_rv1: 99999999, tv_rv5: 99999999 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...prv!, vol_x: null, tv_rv1: 99999999, tv_rv5: 99999999 }, T0, false, false) === 'quiet'
      && new TvSetupGate().admit({ ...prv!, tv_rv1: 0, tv_rv5: 0 }, T0, false, false) === 'notify' && new TvSetupGate().admit(prv!, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...brv!, vol_x: 9.9, tv_rv1: 99999999 }, T0, false, false) === 'quiet' && new TvSetupGate().admit(brv!, T0, false, false) === 'notify'
      && new TvSetupGate().admit({ ...prv!, weak: true, tv_rv1: 99999999, tv_rv5: 99999999 }, T0, false, true) === 'quiet'
      && !popFreeOfList({ ...prv!, vol_x: 9.9, tv_rv1: 99999999 }) && popFreeOfList({ ...prv!, tv_rv1: 0, tv_rv5: 0 }));
  check('v50: …and the duplicate key holds no reading: the same POP / BACK again within 20 s with other readings, or none, is its re-delivery (dropped); the next one minutes later is announced',
    (() => { const k = new TvSetupGate();
      return k.admit(prv!, T0, false, true) === 'notify' && k.admit({ ...prv!, tv_rv1: 5, tv_rv5: null }, T0 + 5, false, true) === 'drop'
        && k.admit({ ...prv!, tv_rv1: null, tv_rv5: null }, T0 + 6, false, true) === 'drop' && k.admit(parseTvMessage(POP_RV_MSG.replace(' | rvol1 48210 | rvol5 11975', ''))!, T0 + 7, false, true) === 'drop'
        && k.admit(brv!, T0 + 8, false, true) === 'notify' && k.admit({ ...brv!, tv_rv5: 1 }, T0 + 9, false, true) === 'drop'
        && k.admit({ ...prv!, pop_n: 2, tv_rv1: 7 }, T0 + 180, false, true) === 'notify'; })());

  // Telegram: the two examples whole (off the list, the way a pop with no volume before it arrives), then the variants
  const links = '<a href="https://www.tradingview.com/chart/?symbol=MNDR">TradingView</a> · <a href="https://finviz.com/quote.ashx?t=MNDR">Finviz</a>';
  const prvHtml = formatTvSetupAlert(prv!, 'MNDR', null);
  check('v50: Telegram — the POP example\'s text, whole: on the line with the volume reading, after it, "RVol 1m 48,210% · 5m 11,975%"',
    prvHtml === ['📐 💥 <b>POP</b>  <b>MNDR</b>  $0.8400',
      '<i>a pop: the run\'s high got 43.5% above its 1m basis (SMA 15) — a heads-up, no entry: the entry is the BACK, the first pullback to the basis</i>',
      'pop 1 today (first) · volume 27.6× the 20 candles before the pop · RVol 1m 48,210% · 5m 11,975%',
      'basis $0.5900 (+42.4%) · sVWAP $0.6200 (+35.5%)',
      '<i>not on our Momentum list</i>',
      'day high +44% · tf 1',
      links].join('\n'), prvHtml);
  const brvHtml = formatTvSetupAlert(brv!, 'MNDR', null);
  check('v50: Telegram — the BACK example\'s text, whole: after its POP\'s volume reading, "its POP\'s RVol 1m 48,210% · 5m 11,975%"',
    brvHtml === ['📐 🎯 <b>BACK</b>  <b>MNDR</b>  $0.9700',
      '<i>the first pullback after the pop: price came back to its 1m basis (SMA 15) and bounced (at the 1m close) — the entry</i>',
      'stop $0.9300 (-4.1%, under the pullback\'s low) · back 1 today (first) · the run\'s high got 91.2% above the basis · its POP\'s volume 27.6× the 20 candles before it · its POP\'s RVol 1m 48,210% · 5m 11,975% · 9 candles after the POP · MACD green',
      'basis $0.9600 (+1.0%) · sVWAP $0.9000 (+7.8%)',
      '<i>not on our Momentum list</i>',
      'day high +88% · tf 1',
      links].join('\n'), brvHtml);
  const momo = { change_pct: 24.1, grade: 'B+', float_m: 3.2 };
  check('v50: Telegram — on the Momentum list the same texts but for the ⭐ and the Momentum line',
    formatTvSetupAlert(prv!, 'MNDR', momo) === prvHtml.replace('📐 💥', '⭐ 📐 💥').replace('<i>not on our Momentum list</i>', '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M')
      && formatTvSetupAlert(brv!, 'MNDR', momo) === brvHtml.replace('📐 🎯', '⭐ 📐 🎯').replace('<i>not on our Momentum list</i>', '⭐ <b>on Momentum</b> · grade B+ · now +24.1% · float 3.2M'));
  const whatLine = (s: TvSetupSignal) => formatTvSetupAlert(s, 'MNDR', null).split('\n')[2];
  check('v50: Telegram — only the readings the message carries: "RVol 1m 48,210%" alone, "RVol 5m 11,975%" alone, and with neither no RVol at all (the line as v49 wrote it)',
    whatLine(onlyR1!) === 'pop 1 today (first) · volume 27.6× the 20 candles before the pop · RVol 1m 48,210%'
      && whatLine(onlyR5!) === 'pop 1 today (first) · volume 27.6× the 20 candles before the pop · RVol 5m 11,975%'
      && whatLine(neither!) === 'pop 1 today (first) · volume 27.6× the 20 candles before the pop'
      && whatLine(bOnlyR1!).includes(' · its POP\'s volume 27.6× the 20 candles before it · its POP\'s RVol 1m 48,210% · 9 candles after the POP · ')
      && whatLine(bOnlyR5!).includes(' · its POP\'s volume 27.6× the 20 candles before it · its POP\'s RVol 5m 11,975% · 9 candles after the POP · ')
      && !formatTvSetupAlert(neither!, 'MNDR', null).includes('RVol') && !formatTvSetupAlert(bNeither!, 'MNDR', null).includes('RVol')
      && formatTvSetupAlert(neither!, 'MNDR', null) === formatTvSetupAlert({ ...prv!, tv_rv1: undefined, tv_rv5: undefined }, 'MNDR', null));
  check('v50: Telegram — with no `vol` the RVol stands where the volume reading would: "pop 1 today (first) · RVol 1m 48,210% · 5m 11,975%"; a BACK\'s after how far the run\'s high got',
    whatLine(noVol!) === 'pop 1 today (first) · RVol 1m 48,210% · 5m 11,975%'
      && whatLine(bNoVol!) === 'stop $0.9300 (-4.1%, under the pullback\'s low) · back 1 today (first) · the run\'s high got 91.2% above the basis · its POP\'s RVol 1m 48,210% · 5m 11,975% · 9 candles after the POP · MACD green');
  const rvLine = (r: number) => whatLine({ ...prv!, tv_rv1: r, tv_rv5: r });
  check('v50: Telegram — thousands separators, whole percents: 0, 7, 999, 1,000, 12,000, 100,000, 1,234,567, 99,999,999 (and 48210.4 → 48,210, 48210.5 → 48,211)',
    [[0, '0'], [7, '7'], [999, '999'], [1000, '1,000'], [12000, '12,000'], [100000, '100,000'], [1234567, '1,234,567'], [99999999, '99,999,999'], [48210.4, '48,210'], [48210.5, '48,211']]
      .every(([r, txt]) => rvLine(r as number).endsWith(` · RVol 1m ${txt}% · 5m ${txt}%`)));
  const pwRv = parseTvMessage(POP_WEAK_MSG.replace(' | candle 1', ' | rvol1 48210 | rvol5 11975 | candle 1'))!;
  const bwRv = parseTvMessage(BACK_WEAK_MSG.replace(' | candle 1', ' | rvol1 48210 | rvol5 11975 | candle 1'))!;
  check('v50: Telegram — a weak one (never sent) names them too, after the volume reading and before "filtered as weak"',
    pwRv.weak === true && pwRv.tv_rv1 === 48210 && bwRv.weak === true && bwRv.tv_rv5 === 11975
      && formatTvSetupAlert(pwRv, 'RAYA', null).split('\n')[2] === 'not counted (1 POP today so far) · volume 6.2× the 20 candles before the pop · RVol 1m 48,210% · 5m 11,975% · filtered as weak for low volume'
      && formatTvSetupAlert(bwRv, 'RAYA', null).split('\n')[2] === 'stop $0.7000 (-7.9%, under the pullback\'s low) · not counted (0 BACKs today so far) · the run\'s high got 14.2% above the basis · its POP\'s volume 6.2× the 20 candles before it · its POP\'s RVol 1m 48,210% · 5m 11,975% · 4 candles after the POP · MACD green · after a POP filtered as weak for low volume');
  check('v50: Telegram — no other stage names them, whatever its signal carries (a TURN read with the pieces, a CROSS, a PULLBACK, an EMA cross given them): the text is the one without',
    formatTvSetupAlert(turnRv, 'NIVF', null) === formatTvSetupAlert(parseTvMessage(TURN_MSG)!, 'NIVF', null)
      && ['CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S',
        'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1',
        'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | ema 9 8.03 | line session | candle 3 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S']
        .every((m) => { const s = parseTvMessage(m)!; const h = formatTvSetupAlert({ ...s, tv_rv1: 48210, tv_rv5: 11975 }, 'X', null);
          return h === formatTvSetupAlert(s, 'X', null) && !h.includes('RVol') && !h.includes('48,210'); }));
}

console.log('POP and BACK: the Bollinger band at the POP (v51, 2026-11-29)');
{
  // The operator, on charts with the band drawn, after it was measured (research/ema-vwap/pop_band_study.py): "I want it
  // to be enabled now, not to wait". The script sends two readings with every POP and BACK, `| bbw 5.2 | bbo 3.1` after
  // `rvol5`: how wide the band (20, 2) stood three candles before the POP candle, and where the POP candle closed against
  // its upper line. The server passes them on (bb_w, bb_over) and decides nothing by them: the bridge does.
  const here = dirname(fileURLToPath(import.meta.url));
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const tvSetupsSrc = readFileSync(resolve(here, '../src/services/tv-setups.ts'), 'utf8');
  const bb = parseTvMessage(POP_BB_MSG);
  const rv = parseTvMessage(POP_RV_MSG);
  const with_ = (text: string) => parseTvMessage(POP_RV_MSG.replace(' | candle 1', `${text} | candle 1`));
  const PB_MSG = 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | vol 0.6x | run -9.6% | tf 1';
  check('v51: the POP example parses — `bbw 5.2` into bb_w, `bbo 3.1` into bb_over, and every other field as the same message without them',
    bb?.stage === 'pop' && bb.bb_w === 5.2 && bb.bb_over === 3.1 && rv != null && rv.bb_w === null && rv.bb_over === null
      && Object.keys(bb).length === Object.keys(rv).length
      && (Object.keys(bb) as Array<keyof TvSetupSignal>).every((k) => k === 'bb_w' || k === 'bb_over' || bb[k] === rv[k]), JSON.stringify(bb));
  check('v51: `bbo` is signed (a POP candle that closed under the upper line), and both read whole numbers and a bare decimal',
    with_(' | bbw 12 | bbo -2.4')?.bb_w === 12 && with_(' | bbw 12 | bbo -2.4')?.bb_over === -2.4
      && with_(' | bbw 0.4 | bbo +0.4')?.bb_w === 0.4 && with_(' | bbw 0.4 | bbo +0.4')?.bb_over === 0.4
      && with_(' | bbw .4 | bbo -.4')?.bb_w === 0.4 && with_(' | bbw .4 | bbo -.4')?.bb_over === -0.4
      && with_(' | bbw 0 | bbo 0')?.bb_w === 0 && with_(' | bbw 0 | bbo 0')?.bb_over === 0);
  check('v51: one piece or neither reads the missing one null; a number that is not a plain one is no reading; the rest of the message parses as before',
    with_(' | bbw 5.2')?.bb_w === 5.2 && with_(' | bbw 5.2')?.bb_over === null && with_(' | bbo 3.1')?.bb_w === null && with_(' | bbo 3.1')?.bb_over === 3.1
      && [' | bbw x', ' | bbw 5,2', ' | bbw 5.2%', ' | bbw -3', ' | bbo 3.1%', ' | bbo up', ' | bbw'].every((t) => {
        const s = with_(t); return s != null && s.bb_w === null && s.bb_over === null && s.tv_rv1 === 48210 && s.tv_rv5 === 11975 && s.pop_n === 1; }));
  check('v51: a BACK carries its POP\'s two; no other stage\'s message has them, and the band cross\'s `| bb 30S | mid …` is not read as one',
    parseTvMessage(BACK_RV_MSG.replace(' | candle 1', ' | bbw 7.5 | bbo -1.2 | candle 1'))?.bb_w === 7.5
      && parseTvMessage(BACK_RV_MSG.replace(' | candle 1', ' | bbw 7.5 | bbo -1.2 | candle 1'))?.bb_over === -1.2
      && [PB_MSG, TURN_MSG, 'EMA OMH 8.09 | sVWAP 8.01 (+1.0%) | upper 8.13 (-0.5%) | bb 30S | mid 8.02 (+0.9%) | line session | candle 1 | cross 1 | under 12 | flips 1 | vwap 30s | tf 30S']
        .every((m) => { const s = parseTvMessage(m); return s != null && s.bb_w === null && s.bb_over === null; }));
  check('v51: the JSON bodies read the same — by the signal\'s names (bb_w, bb_over) or the message\'s short ones (bbw, bbo), a number or a numeric string; the signal\'s name wins',
    parseTvMessage({ stage: 'pop', ticker: 'MNDR', bbw: 5.2, bbo: '-1.5' })?.bb_w === 5.2 && parseTvMessage({ stage: 'pop', ticker: 'MNDR', bbw: 5.2, bbo: '-1.5' })?.bb_over === -1.5
      && parseTvMessage({ stage: 'pop', ticker: 'MNDR', bb_w: 6, bbw: 9, bb_over: 1, bbo: 2 })?.bb_w === 6
      && parseTvMessage({ stage: 'pop', ticker: 'MNDR', bb_w: 6, bbw: 9, bb_over: 1, bbo: 2 })?.bb_over === 1
      && parseTvMessage({ stage: 'pop', ticker: 'MNDR' })?.bb_w === null && parseTvMessage({ stage: 'pop', ticker: 'MNDR', bbw: 'wide' })?.bb_w === null);
  // v53: a BACK takes a third key along, `touched` (null unless it was sent at the touch); until v53 its two were the POP's.
  // v54: both also get `body_pct` (null here: these messages have no `body`); until v54 a POP's was '{"bb_w":5.2,"bb_over":3.1,"pop_high":null}'.
  check('v51 / v53 / v54: popBandFields gives a POP both keys and (v54) `body_pct`, a BACK those and `touched` (null when the message had none), and every other stage nothing; popFields is as it was',
    JSON.stringify(popBandFields(bb!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":null,"pop_high":null}' && JSON.stringify(popBandFields(rv!)) === '{"bb_w":null,"bb_over":null,"body_pct":null,"pop_high":null}'
      && JSON.stringify(popBandFields(parseTvMessage(BACK_RV_MSG)!)) === '{"bb_w":null,"bb_over":null,"body_pct":null,"touched":null,"at_close":false,"pop_high":null}'
      && [PB_MSG, TURN_MSG].every((m) => Object.keys(popBandFields(parseTvMessage(m)!)).length === 0)
      && !('bb_w' in popFields(bb!)) && !('bb_over' in popFields(bb!)));
  const deliver = pollerSrc.slice(pollerSrc.indexOf('  deliverTvSetup(sig: TvSetupSignal'), pollerSrc.indexOf('  private pushOpportunityAlerts('));
  check('v51: the poller puts them in the live alert\'s setup (which the bridge feed copies) and in the row, through popBandFields alone, and decides nothing by them',
    (deliver.match(/\.\.\.popBandFields\(sig\),/g) ?? []).length === 2 && !/\bbb_(?:w|over)\b/.test(deliver.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n'))
      && !/\bbb_(?:w|over)\b\s*(?:[<>]=?|===|!==)/.test(tvSetupsSrc));
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const bbLines = code.split('\n').filter((l) => /\bpp(?:Pop)?Bb[A-Z]\w*\b/.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '').trimEnd());
  // v52 (2026-11-30): one more line reads the width, the mark's colour flag (`ppWide`), between the two kept at the POP
  // and the message's; until v52 the list had 12 lines and the title ended "read by the message alone".
  check('v51 / v52: the script — the band (20, 2) on the chart\'s closes, its width three candles back and the close against its upper line; kept at the POP and read by the message, one decimal, and (v52) by the mark\'s colour flag; no request, no plot of its own',
    JSON.stringify(bbLines) === JSON.stringify([
      'ppBbMid  = ta.sma(close, 20)', 'ppBbDev  = ta.stdev(close, 20)',
      'float ppBbW = ppBbMid[3] > 0 ? 4 * ppBbDev[3] / ppBbMid[3] * 100 : na',
      'float ppBbO = ppBbMid + 2 * ppBbDev > 0 ? (close / (ppBbMid + 2 * ppBbDev) - 1) * 100 : na',
      'var float ppPopBbW  = na', 'var float ppPopBbO  = na',
      '                ppPopBbW  := ppBbW', '                ppPopBbO  := ppBbO',
      '                ppWide    := ppBandMax > 0 and not na(ppBbW) and math.round(ppBbW, 1) > ppBandMax + 1e-9',
      '    if not na(ppPopBbW)', '        msg += " | bbw " + str.tostring(math.round(ppPopBbW, 1))',
      '    if not na(ppPopBbO)', '        msg += " | bbo " + str.tostring(math.round(ppPopBbO, 1))'])
      && (pine.match(/input\.\w+\(/g) ?? []).length === (pine.replace(/ppBb\w*/g, '').match(/input\.\w+\(/g) ?? []).length
      && code.includes('\nplot(ppOn ? ppRv5 : na, "RVol 5m, % (v50)", color.gray, display = display.data_window)\n'),   // v57: TAP's section follows it
    bbLines.join(' ¦ '));
  // v52 (2026-11-30). Operator, with v51 pasted and the automation skipping a POP out of a band over 9.6% wide: "maybe,
  // change the POP mark color based on this filter on TV?". The colour and nothing else: no message piece, no new plot.
  const wideLines = code.split('\n').filter((l) => /\bppWide\b/.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '').trimEnd());
  check('v52: the mark\'s colour — one flag, set at the POP from the width as the message prints it (one decimal; a limit of 0 or no reading = not wide) and read by the POP\'s mark alone: orange out of a wide band, yellow as before; the message, the alerts, the weak marks and the BACK\'s do not read it',
    JSON.stringify(wideLines) === JSON.stringify([
      'var bool  ppWide    = false',
      '                ppWide    := ppBandMax > 0 and not na(ppBbW) and math.round(ppBbW, 1) > ppBandMax + 1e-9',
      'plotshape(ppShow and ppPopFire and not ppWeak, "POP (v48)", shape.labeldown, location.abovebar, ppWide ? color.orange : color.yellow, text = "POP", textcolor = color.black, size = size.small)']),
    wideLines.join(' ¦ '));
  check('v52: its one input, the script\'s last — 9.6 by default (the limit of the operator\'s automation), 0 allowed (every POP yellow), in the POP\'s group; read by the flag\'s line alone',
    code.split('\n').filter((l) => /\bppBandMax\b/.test(l.replace(/\s+\/\/ .*$/, ''))).length === 2   // the input and the flag's line (a line's trailing comment aside)
      && /\nppBandMax = input\.float\(9\.6, [^\n]*minval = 0, step = 0\.1, group = "POP and BACK: a pop off the basis and its first pullback \(v48\)"\)\n/.test(code)
      && code.includes('"POP: a pop out of a Bollinger band (20, 2) wider than this % is drawn orange, not yellow (v52): the band\'s width three candles before the POP candle, 0 = every POP yellow. The automation skips such a pop, so keep this equal to maxBandWidthPct in its config.json"'));
  // v64 (2026-12-15): the JUMP's message has a `| wide 7.3%` piece, its own band's width (`band_wide_pct`). Until v64 this
  // check read `!/\bwide\b/.test(tvSetupsSrc.replace(/\/\/[^\n]*/g, ''))`: no code line of tv-setups.ts named `wide` at all.
  // Now the three that do are the JUMP's (its piece, its JSON body's short name, its Telegram text), and a POP's message
  // with such a piece gives the POP nothing.
  const wideCode = tvSetupsSrc.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter((l) => /\bwide\b/.test(l));
  const popWide = parseTvMessage(POP_BB_MSG.replace(' | candle', ' | wide 9.8% | candle'));
  check('v52 / v64: the server knows nothing of it — a POP\'s message is v51\'s, with no piece for the colour, and the parser reads none for a POP (v64: the one `wide` it reads is the JUMP\'s band width)',
    !/ppWide|ppBandMax/.test(code.slice(code.indexOf('\nppMsg(bool isBack) =>'), code.indexOf('\nif ppPopFire\n')))
      && code.indexOf('\nppMsg(bool isBack) =>') > 0
      && JSON.stringify(wideCode) === JSON.stringify(['band_wide_pct: toNum(o.band_wide_pct ?? o.wide),',
        String.raw`const wideAt = /\|\s*wide\s+(\d*\.?\d+)\s*%\s*(?=\||$)/i.exec(text);`,
        'if (sig.band_wide_pct != null) what.push(`the band is ${sig.band_wide_pct.toFixed(1)}% wide`);'])
      && popWide?.stage === 'pop' && JSON.stringify(popFields(popWide)) === JSON.stringify(popFields(bb!))
      && JSON.stringify(popBandFields(popWide)) === JSON.stringify(popBandFields(bb!)) && JSON.stringify(jumpFields(popWide)) === '{}',
    wideCode.join(' ¦ '));
  // v53 (2026-12-01). Operator, with POM's chart (the BACK candle dips to the basis and closes 10% above it): "you
  // should not buy at the candle close, but as a pullback we need to try to enter at row touch/bounce"; then "yes" to
  // an option that fires the BACK at the touch, so that real touch alerts are stored.
  const touchSig = parseTvMessage(BACK_TOUCH_MSG);
  check('v53: a BACK sent at the touch parses — `touched 0.62` into touched, no stop, `since 4`, `green 0`, `back 1`, its POP\'s readings, and nothing of the PULLBACK\'s `touch` count',
    touchSig != null && touchSig.stage === 'back' && touchSig.ticker === 'MNDR' && touchSig.price === 0.62 && touchSig.touched === 0.62 && touchSig.stop === null
      && touchSig.since_n === 4 && touchSig.macd_green === false && touchSig.back_n === 1 && touchSig.weak === false && touchSig.touch == null
      && touchSig.vol_x === 27.6 && touchSig.tv_rv1 === 48210 && touchSig.bb_w === 5.2 && touchSig.bb_over === 3.1 && touchSig.ran_pct === 43.5 && touchSig.sma_len === 15,
    JSON.stringify(touchSig));
  check('v53: `touched` is read as a price after a "|" (a bare decimal, a "$"), a JSON body by its name; a BACK at the bounce\'s close and every other stage have none, and the PULLBACK\'s `touch 2` is still its count',
    parseTvMessage(BACK_TOUCH_MSG.replace('touched 0.62', 'touched .5'))?.touched === 0.5 && parseTvMessage(BACK_TOUCH_MSG.replace('touched 0.62', 'touched $4.02'))?.touched === 4.02
      && parseTvMessage({ stage: 'back', ticker: 'MNDR', touched: '0.62' })?.touched === 0.62
      && [BACK_MSG, BACK_VOL_MSG, BACK_RV_MSG, POP_BB_MSG, TURN_MSG].every((m) => parseTvMessage(m)?.touched === null)
      && parseTvMessage(PB_MSG)?.touched === null && typeof parseTvMessage(PB_MSG)?.touch === 'number');
  check('v53: popBandFields hands a BACK its `touched` beside the band\'s two (the alert, the row and the feed carry it); a POP has no such key',
    JSON.stringify(popBandFields(touchSig!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":null,"touched":0.62,"at_close":false,"pop_high":null}' && !('touched' in popBandFields(bb!)));   // v54: body_pct beside them
  const touchText = formatTvSetupAlert(touchSig!, null);
  check('v53: the announcement of a BACK at the touch says so and names the level; one at the bounce\'s close reads as before',
    touchText.includes('sent at the touch') && touchText.includes('touched') && !touchText.includes('and bounced (at the')
      && formatTvSetupAlert(parseTvMessage(BACK_RV_MSG)!, null).includes('and bounced (at the') && !formatTvSetupAlert(parseTvMessage(BACK_RV_MSG)!, null).includes('sent at the touch'),
    touchText.split('\n').slice(0, 3).join(' ⏎ '));
  check('v53: the script — its last input chooses where the BACK fires (the touch by default); the touch is asked before the run\'s block, of the wait the candle before left, against the basis of the candle before, within the BACK\'s candles; it uses up the POP, takes the day\'s number unless weak, and sets no stop',
    // v55: a third choice first, the default, and the touch's block serves both touch choices (until v55: the default
    // "The touch of the basis", options ["The touch of the basis", "The bounce's close"], `if ppRun and ppTouchOn and
    // ppWaiting …` and `if inWindow and (not ppGainOn or gainer)`)
    code.includes('\nppBackAt = input.string("The touch\'s close above the basis", ') && /\nppBackAt = input\.string\([^\n]*options = \["The touch's close above the basis", "The touch of the basis", "The bounce's close"\], group = "POP and BACK: a pop off the basis and its first pullback \(v48\)"\)\n/.test(code)
      && code.includes('\nppTouchOn = ppBackAt == "The touch of the basis"\nppTchCl   = ppBackAt == "The touch\'s close above the basis"\nppTchAny  = ppTouchOn or ppTchCl\n')
      && /\nfloat ppLevel    = na[^\n]*\nif ppRun and ppTchAny and ppWaiting/.test(code)
      && code.includes('\nif ppRun and ppTchAny and ppWaiting and not na(ppB[1]) and (ppWaitN == 0 or bar_index - ppPopBar <= ppWaitN)\n'
        + '    if low <= ppB[1] * (1 + ppTol / 100)\n'
        + '        ppWaiting := false\n'
        + '        if inWindow and (not ppGainOn or gainer) and (ppTouchOn or (not na(ppB) and close > ppB))\n'
        + '            ppBackFire := true\n'
        + '            ppLevel    := ppB[1] * (1 + ppTol / 100)\n'
        + '            ppAge      := bar_index - ppPopBar\n'
        + '            if not ppWeak\n'
        + '                ppBackN += 1\n'
        + 'if ppRun and not na(ppB) and not na(ppB[1])\n')
      && (code.match(/\bppLevel\s*:=/g) ?? []).length === 1 && (code.match(/\bppStop\s*:=/g) ?? []).length === 1
      && code.indexOf('ppStop     := ppLowNow - syminfo.mintick') > code.indexOf('if not ppTchAny and ppTouched and close > open'));
  check('v53: the example in the script\'s comments is the message pinned above, and the comment names the piece `touched`, not the PULLBACK\'s `touch`',
    pine.includes(`\n//   ${BACK_TOUCH_MSG}\n`) && pine.includes('// The piece is `touched`, not `touch`: a PULLBACK\'s `touch N` is a count, and the server reads that name.\n')
      && !/" \| touch " \+ str\.tostring\(ppLevel/.test(pine));
  // v54 (2026-12-01). Operator, building the BK into their automation: "one rule, maybe can be applied only to BKs, that
  // POP should be green candle only". The POP and the BACK carry the POP candle's body, `| body 8.97` after `bbo`: its
  // close against its open, %, two decimals, signed; the bridge decides by it (auto.backNeedGreenPop), the server reads it.
  const POP_BODY_MSG = POP_BB_MSG.replace(' | bbo 3.1', ' | bbo 3.1 | body 8.97');
  const BACK_BODY_MSG = BACK_TOUCH_MSG.replace(' | bbo 3.1', ' | bbo 3.1 | body -1.25');
  const popBody = parseTvMessage(POP_BODY_MSG);
  const backBody = parseTvMessage(BACK_BODY_MSG);
  const sameExcept = (a: TvSetupSignal | null, b: TvSetupSignal | null, key: string) => a != null && b != null
    && JSON.stringify({ ...a, [key]: null }) === JSON.stringify({ ...b, [key]: null });
  check('v54: a POP and a BACK with `body` parse — 8.97 and -1.25 into body_pct, every other field as the same message without it',
    popBody?.body_pct === 8.97 && backBody?.body_pct === -1.25 && backBody.touched === 0.62
      && sameExcept(popBody, parseTvMessage(POP_BB_MSG), 'body_pct') && sameExcept(backBody, parseTvMessage(BACK_TOUCH_MSG), 'body_pct')
      && parseTvMessage(POP_BB_MSG)?.body_pct === null && parseTvMessage(BACK_TOUCH_MSG)?.body_pct === null,
    `${JSON.stringify(popBody)}`);
  const withBody = (piece: string) => parseTvMessage(POP_BB_MSG.replace(' | bbo 3.1', ` | bbo 3.1${piece}`))?.body_pct;
  check('v54: `body` is signed and reads whole numbers and bare decimals; anything else after the name is no reading, and other names are not it',
    withBody(' | body 0') === 0 && withBody(' | body +0.4') === 0.4 && withBody(' | body .5') === 0.5 && withBody(' | body -.5') === -0.5 && withBody(' | body 12') === 12
      && [' | body x', ' | body 3%', ' | body', ' | bodyx 3', ' | body 3,5'].every((piece) => withBody(piece) === null)
      && parseTvMessage(PB_MSG)?.body_pct === null && parseTvMessage(TURN_MSG)?.body_pct === null);
  check('v54: a JSON body reads it by the signal\'s name or the message\'s short one, a number or a numeric string; the signal\'s name wins',
    parseTvMessage({ stage: 'pop', ticker: 'MNDR', body: '-1.5' })?.body_pct === -1.5 && parseTvMessage({ stage: 'back', ticker: 'MNDR', body_pct: 2, body: 9 })?.body_pct === 2);
  check('v54: popBandFields hands the POP and the BACK their `body_pct` (the alert, the row and the feed carry it, so the bridge sees it); no other stage gets one',
    JSON.stringify(popBandFields(popBody!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":8.97,"pop_high":null}'
      && JSON.stringify(popBandFields(backBody!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":-1.25,"touched":0.62,"at_close":false,"pop_high":null}'
      && [PB_MSG, TURN_MSG].every((m) => !('body_pct' in popBandFields(parseTvMessage(m)!))));
  // v55 (2026-12-02). Operator, after research/ema-vwap/bk_close_study.py and tf_switch_study.py: "lets build this". A
  // third "BACK fires at", the default: the same touch, sent at that candle's close and only when it closes above its
  // basis, `| touched <the level> | at close` (price = that close). The bridge buys such a BK at its price; the server
  // reads the piece as `at_close` and passes it on with `touched`.
  const BACK_CLOSE_MSG = BACK_BODY_MSG.replace('BACK MNDR 0.62 ', 'BACK MNDR 0.66 ').replace(' | touched 0.62', ' | touched 0.62 | at close').replace('| tf 1', '| tf 3');
  const closeSig = parseTvMessage(BACK_CLOSE_MSG);
  check('v55: a BACK sent at the touch\'s close parses — at_close true, its price the close, `touched` the level, `tf 3`, every other field as the touch\'s message; one without the piece reads false',
    closeSig?.stage === 'back' && closeSig.at_close === true && closeSig.price === 0.66 && closeSig.touched === 0.62 && closeSig.tf === '3' && closeSig.body_pct === -1.25
      && JSON.stringify({ ...closeSig, at_close: false, price: 0.62, tf: '1' }) === JSON.stringify(backBody)
      && backBody?.at_close === false && parseTvMessage(BACK_TOUCH_MSG)?.at_close === false && parseTvMessage(BACK_RV_MSG)?.at_close === false,
    JSON.stringify(closeSig));
  const withClose = (piece: string) => parseTvMessage(BACK_TOUCH_MSG.replace(' | touched 0.62', ` | touched 0.62${piece}`))?.at_close;
  check('v55: `at close` is read as a piece of its own, upper or lower case, at the end too; other words are not it; a JSON body by its name',
    withClose(' | at close') === true && withClose(' | AT CLOSE') === true && withClose(' |  at  close ') === true
      && parseTvMessage(BACK_TOUCH_MSG.replace(' | tf 1', ' | tf 1 | at close'))?.at_close === true
      && [' | at closed', ' | at close 1', ' | close', ' | at', ' | atclose'].every((piece) => withClose(piece) === false)
      && parseTvMessage({ stage: 'back', ticker: 'MNDR', at_close: true })?.at_close === true && parseTvMessage({ stage: 'back', ticker: 'MNDR', at_close: 'true' })?.at_close === true
      && parseTvMessage({ stage: 'back', ticker: 'MNDR' })?.at_close === false);
  check('v55: popBandFields hands a BACK its `at_close` beside `touched` (the alert, the row and the feed carry it, so the bridge sees it); a POP has no such key',
    JSON.stringify(popBandFields(closeSig!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":-1.25,"touched":0.62,"at_close":true,"pop_high":null}'
      && !('at_close' in popBandFields(popBody!)) && [PB_MSG, TURN_MSG].every((m) => !('at_close' in popBandFields(parseTvMessage(m)!))));
  const closeText = formatTvSetupAlert(closeSig!, null);
  check('v55: the announcement of a BACK at the touch\'s close says the candle closed above the basis and it was sent at the close; one at the touch reads as before',
    closeText.includes('closed above it, sent at the close') && !closeText.includes('sent at the touch') && closeText.includes('touched')
      && formatTvSetupAlert(touchSig!, null).includes('sent at the touch') && !formatTvSetupAlert(touchSig!, null).includes('sent at the close'), closeText);
  check('v55: the script — the touch\'s block sends at the touch\'s close only above the candle\'s own basis, at the candle\'s close; `| at close` follows `touched` once',
    (pine.match(/" \| at close"/g) ?? []).length === 1
      && code.includes('\nif ppBackFire\n    if ppTouchOn\n        alert(ppMsg(true), alert.freq_once_per_bar)\n    else\n        alert(ppMsg(true), alert.freq_once_per_bar_close)\n')
      && (code.match(/\bppTchCl\b/g) ?? []).length === 3 && (code.match(/\bppTchAny\b/g) ?? []).length === 4);
  // v56 (2026-12-03). Operator, after research/ema-vwap/pop_break_study.py: "lets build it". The POP and the BACK carry the
  // POP candle's high, `| high 11.87` after `body`; the server reads it as `pop_high`, the bridge buys a POP over it.
  const POP_HIGH_MSG = POP_BODY_MSG.replace(' | body 8.97', ' | body 8.97 | high 0.91');
  const BACK_HIGH_MSG = BACK_CLOSE_MSG.replace(' | body -1.25', ' | body -1.25 | high 0.91');
  const popHigh = parseTvMessage(POP_HIGH_MSG);
  const backHigh = parseTvMessage(BACK_HIGH_MSG);
  check('v56: a POP and a BACK with `high` parse — 0.91 into pop_high, every other field as the same message without it; the day\'s `day high +44%` is not it',
    popHigh?.pop_high === 0.91 && backHigh?.pop_high === 0.91 && sameExcept(popHigh, popBody, 'pop_high') && sameExcept(backHigh, closeSig, 'pop_high')
      && popBody?.pop_high === null && closeSig?.pop_high === null && POP_BODY_MSG.includes('| day high ') && parseTvMessage(POP_BODY_MSG)?.pop_high === null,
    `${JSON.stringify(popHigh)}`);
  const withHigh = (piece: string) => parseTvMessage(POP_BODY_MSG.replace(' | body 8.97', ` | body 8.97${piece}`))?.pop_high;
  check('v56: `high` reads a price after a "|" (a bare decimal, a "$", a whole number); other words or forms are not it; a JSON body by its name',
    withHigh(' | high .5') === 0.5 && withHigh(' | high $4.02') === 4.02 && withHigh(' | high 12') === 12 && withHigh(' | HIGH 1.5') === 1.5
      && [' | high x', ' | high -1', ' | highs 1', ' | high', ' | day high 2'].every((piece) => withHigh(piece) === null)
      && parseTvMessage({ stage: 'pop', ticker: 'MNDR', pop_high: '1.21' })?.pop_high === 1.21 && parseTvMessage({ stage: 'pop', ticker: 'MNDR', high: 2 })?.pop_high === 2);
  check('v56: popBandFields hands the POP and the BACK their `pop_high` (the alert, the row and the feed carry it, so the bridge sees it); no other stage gets one',
    JSON.stringify(popBandFields(popHigh!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":8.97,"pop_high":0.91}'
      && JSON.stringify(popBandFields(backHigh!)) === '{"bb_w":5.2,"bb_over":3.1,"body_pct":-1.25,"touched":0.62,"at_close":true,"pop_high":0.91}'
      && [PB_MSG, TURN_MSG].every((m) => !('pop_high' in popBandFields(parseTvMessage(m)!))));
  const highLines = code.split('\n').filter((l) => /\bppPopHigh\b/.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '').trimEnd());
  check('v56: the script — the high is kept at the POP candle beside its body and read by the message alone, as a price; no input, no plot, no rule',
    JSON.stringify(highLines) === JSON.stringify([
      'var float ppPopHigh = na', '                ppPopHigh := high',
      '    if not na(ppPopHigh)', '        msg += " | high " + str.tostring(ppPopHigh, format.mintick)'])
      && (pine.match(/" \| high "/g) ?? []).length === 1 && !/ppPopHigh[^\n]*(?:input\.|plot|alert\()/.test(code),
    highLines.join(' ¦ '));
  const bodyLines = code.split('\n').filter((l) => /\bppPopBody\b/.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '').trimEnd());
  check('v54: the script — the body is kept at the POP candle (its close against its open, none when the open is 0), beside the band\'s readings, and read by the message alone, two decimals; no input, no plot, no rule',
    JSON.stringify(bodyLines) === JSON.stringify([
      'var float ppPopBody = na',
      '                ppPopBody := open > 0 ? (close / open - 1) * 100 : na',
      '    if not na(ppPopBody)', '        msg += " | body " + str.tostring(math.round(ppPopBody, 2))'])
      && code.indexOf('ppPopBody := open > 0') > code.indexOf('ppPopBbO  := ppBbO') && code.indexOf('ppPopBody := open > 0') < code.indexOf('ppWeak    := ppVolOn and not ppSurge')
      && (pine.match(/" \| body "/g) ?? []).length === 1 && !/ppPopBody[^\n]*(?:input\.|plot|alert\()/.test(code),
    bodyLines.join(' ¦ '));
}

console.log('Contract — the Pine script still emits what the parser reads');
{
  const here = dirname(fileURLToPath(import.meta.url));
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  for (const part of ['" | mVWAP "', '" | day high "', '" | ah "', '" | tf "', '" | vol "', '" | run "',
    '"PULLBACK"', '"BROKEN"', '"HELD"', '" | sVWAP "', '" | line "', '" | touch "', '" | peak +"', '"session"', '"month"',
    '" | yVWAP "', '"year"', 'timeframe.change("M") or firstBar', 'firstBar = na(hlc3[1])',
    // v14: the year line from this year's hourly bars + today's chart bars; merged lines are named together
    'request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", anchorsBefore()', 'timeframe.change("12M")',
    'pbJoin(names, "year")',
    // v15: the day's PULLBACK cap counts failed pullbacks, not every touch
    's.fails < pbMax', 's.fails := s.fails + 1',
    // v16: no cap in the script by default; each PULLBACK says how many failed before it
    'pbMax == 0 or s.fails < pbMax', '" | fails "', 'fails := math.min(fails, pbY.fails)', 'pbCapMark',
    // v21: the VWAP + BB cross from the 30s alert, drawn on the candle's chart; the setup switches
    '"CROSS "', '" | upper "', '" | open "', '" | candle "', '" | bb "', '" | cross "',
    'vbSend  = vbOk and timeframe.period == vbTf', 'timeframe.change(cTf)', 'timeframe.change(bTf)',   // v29: per lane
    // v23: the lines as they stand at the 30s close (what the chart draws), the day's first candle counts
    'cOpen <= math.max(ln, up) and cOpen <= math.min(ln, up) * (1 + vbTol / 100) and close > ln and close > up',
    'vbCan(vVw, vBand, vOpen, vSFired)',
    'request.security_lower_tf(syminfo.tickerid, vbLower ? vbTf : timeframe.period, vbView())',
    // v22: the month and year lines from hourly bars + today's candles, per-line state, joined names
    'request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", vbAnchors(), lookahead = barmerge.lookahead_on)',
    'vbCan(vMw, vBand, vOpen, vMFired)', 'vbCan(vYw, vBand, vOpen, vYFired)',
    '" | line " + names', 'names := pbJoin(names, "month")',
    // v24: the month and year lines' PULLBACK may touch on the bar's low (a trial); the session line keeps the close
    'pbLowMY', 'float reach = useLow ? low : close', 'pbS.step(svwap, gainer, false)', 'pbM.step(mvwap, gainer, pbLowMY)',
    'pbY.step(yvwap, gainer, pbLowMY)',
    // v26: the cancel is a candle's close under the lowest crossed line (the VB candle's own included), not a 30s close
    'vbLowest(vRtS, vRtM, vRtY, vPrevVw, vPrevMw, vPrevYw)', 'if not na(vLnC) and vClose < vLnC', 'vPrevVw := vVw',
    // v27: two setups; the operator's settings are the defaults (gainer 10%; since v44 a 2m VB candle on a 30s band,
    // 5m and 45s before)
    'if pbOn and inWindow', 'input.float(10.0, "Up at least %', 'vbCandleTf = "2"   // v57: a constant (was input.timeframe: "VB: candle timeframe',
    'vbBbTf     = "30S"   // v57: a constant (was input.timeframe: "VB: BB timeframe (the band)"', '"VB: BB timeframe (the band)"',
    // v28: RETEST (the operator's entry) in the VB break's place, the 30s-bar VWAP option, the operator's tolerance 0
    // (the header: the script's version, and since v48 five setups — v47 had "Four setups … the EMA cross, TURN)",
    // before it "Three setups … the EMA cross)"; v49 is the same day's second version, v48 until then; v50 (2026-11-28),
    // 'Script version: v49 (2026-11-26)' until then)
    // v53 (2026-12-01): 'Script version: v52 (2026-11-30)' until then; v54 (the same day): 'Script version: v53 (2026-12-01)' until then
    // v59 (2026-12-06): 'Script version: v58 (2026-12-04)' and 'Two setups run (v57): POP with its BACK (section 9) and TAP (section 10)' until then
    // v60 (2026-12-09): 'Script version: v59 (2026-12-06)' and '… and BRK (section 11, v59)' until then
    // v61 (2026-12-15): 'Script version: v60 (2026-12-09)' and '… (section 11, v59 / v60)' until then
    // v62 (2026-12-15): 'Script version: v61 (2026-12-15)' and '… (section 11, v59 / v60 / v61)' until then
    // v63 (2026-12-15): 'Script version: v62 (2026-12-15)' and '… (section 11, v59 / v60 / v61 / v62)' until then
    // v64 (2026-12-15): 'Script version: v63 (2026-12-15)' and 'Three setups run: POP with its BACK (section 9), TAP (section 10, v57)
    // and BRK with its LINE (section 11, v59 / v60 / v61 / v62 / v63)' until then
    // v66 (2026-12-17): 'Script version: v65 (2026-12-16)' and 'PULL (section 13, v65)' until then
    // v67 (2026-12-17): 'Script version: v66 (2026-12-17)' and 'PULL (section 13, v65–v66)' until then
    // v68 (2026-12-21): 'Script version: v67 (2026-12-17)' and five running setups until then (TAP, BRK/LINE, JUMP hidden; 2T added)
    // v69 (2026-12-21): 'Script version: v68 (2026-12-21)' and '2T (section 14, v68)' until then (2T clean-trend candle #1)
    // v70 (2026-12-21): 'Script version: v69 (2026-12-21)' and '2T (section 14, v68–v69)' until then (2T optional t2FromHour + t2SlopeMax)
    // v71 (2026-12-22): 'Script version: v70 (2026-12-21)' and '2T (section 14, v68–v70)' until then (2T optional t2C1SlopeMin)
    // v72 (2026-12-22): 'Script version: v71 (2026-12-22)' and '2T (section 14, v68–v71)' until then (the 2T by hand, t2HandOn)
    'Script version: v72 (2026-12-22)', 'Three setups run: POP with its BACK (section 9), PULL (section 13, v65–v67), and 2T (section 14, v68–v72)', '"RETEST "', '" | stop "', '" | retest "',
    // v49's paragraph in the header: the POP's volume test, the weak POP and BACK, the reading in every POP / BACK message
    '// v49 gives the POP a volume test (section 9): a POP is weak (gray, `| weak`, not announced) when',
    '// the biggest of its candle and the two before it traded under 10 times the average of the 20',
    '// candles before them, and so is its BACK; every POP and BACK carries the reading (`| vol 34.5x`).',
    // v50's paragraph: the stock's RVol in every POP / BACK message, a reading only
    '// v50 puts the stock\'s RVol in the POP\'s and the BACK\'s message (`| rvol1 14250 | rvol5 9800`, in',
    '// percent, section 9): a reading only, with no input and no rule of its own (two hidden plots).',
    'low <= vRtLine * (1 + vbRtNear / 100)', 'close > vRtLine and close > open', 'vRtStop  := vRtLow - syminfo.mintick',
    // v30: the RETEST waits for the close of the candle that came back (above the line), on its closing bar
    'bool vEndsNow  = time_close == time_close(cTf)', 'bool vRtGo = rtAtClose ? vEndsNow and close > vRtLine :',
    'if rtAtClose and vRtArmed and vRtTouch and not vEndSeen and not na(vOpen)', 'vbRtWhen   = "Candle close"   // v57: a constant (was input.string: "VB retest fires (v30)',
    'str.tostring(na(lPx) ? close : lPx, format.mintick)', 'vbCandleTf, vbBbTf, vbRtPx), alert.freq_once_per_bar_close)',
    // v31: the month line's own switch — this month's hourly bars + today's 30s bars, drawn, used by PULLBACK and the VB;
    // a late RETEST is drawn on its own candle (one bar back)
    'mvSrc      = input.string("30s bars", "Month VWAP from (v31)', '[yPrevPV, yPrevV, mPrevPV, mPrevV] = request.security(',
    'mvwap = mv30 ? (na(mPrevV) or mPrevV + s30V <= 0 ? na : (mPrevPV + s30PV) / (mPrevV + s30V)) : mvChart',
    'need30  = (use30 or mv30) and chartSec > 30', 'float vMPV    = mv30 ? vPV30 : vTPV', 'evM := pbM.step(mvwap, gainer, pbLowMY)',
    'vRtLate  := true', '"VB retest, late close (v31)"', 'size = size.small, offset = -1)',
    'vbHighest(vRtS, vRtM, vRtY, vVw, vMw, vYw)', 'vbRtWait > 0 and vRtAge >= vbRtWait', 'text = "RT"',
    '" | vwap " + (use30 ? "30s" : "chart")', 'options = ["30s bars", "Chart bars"]',
    'request.security_lower_tf(syminfo.tickerid, need30 ? "30S" : timeframe.period, [hlc3 * volume, volume])',
    'float vTPV    = use30 ? vPV30 :', 'svwap = lower30 ?', 'vbTol      = 0.0   // v57: a constant (was input.float: "VB: the candle may open up to %',
    'size = size.tiny, display = display.none',
    // v29's vbStep() (the VB as a function of its candle and band timeframes) stays; v39 removed the three extra lanes
    // that called it, so the one VB is the only caller: on the 30s alert and in the chart's replay
    'vbStep(simple string cTf, simple string bTf, bool onS, bool onM, bool onY, bool laneOk) =>',
    '= vbStep(vbCandleTf, vbBbTf, vbSession, vbMonth, vbYear, vbOk)',
    'bool vCarry    = timeframe.in_seconds(cTf) >= 14400',
    'if vRtArmed and (vRtS or not vCarry)', 'not (gNewDay and (vSFired or not vCarry))',
    'alert(vbMsg(vbFireS, vbFireM, vbFireY', 'alert(vbRtMsg(vbRtS, vbRtM, vbRtY',
    'vbLower    = vbOk and vbShow and timeframe.period == vbCandleTf and vbChartSec > vbBaseSec',
    // (v32's RSI cross and v34's DIP were pinned here until v44 removed them; the removal's own checks are below.)
    // v35: the EMA cross over VWAP — the EMA of a timeframe's closes from a request (lookahead on + [1]) plus the live
    // close, judged at that timeframe's candle closes (late ones first, never announced across the day's end), per line.
    // rsSym and rsChartSec keep the names the RSI section gave them. v44: the EMA's candle is 2m by default (3m before)
    '"EMA "', '" | late"', '" | ema " + str.tostring(emLen) + " " + str.tostring(e, format.mintick)', '" | candle " + emTf + " | cross " + str.tostring(n)',
    'rsSym = ticker.new(syminfo.prefix, syminfo.ticker, session.extended)', 'rsChartSec = timeframe.in_seconds(timeframe.period)',
    'emPrevE = request.security(rsSym, emTf, ta.ema(close, emLen)[1], lookahead = barmerge.lookahead_on)',
    'emLive  = emAlpha * close + (1 - emAlpha) * emPrevE', 'emOk    = emOn and rsChartSec <= emTfSec and emTfSec % rsChartSec == 0',
    'type EmaLine', 'method crossUp(EmaLine s, array<int> hist, float e, float ln) =>', 's.prevE <= s.prevL and e > ln',
    'emEnd = time_close == time_close(emTf)', 'bool emOkL = inWindow and not newDay and (not emGainOn or gainer[1])',
    'bool emOkC = inWindow and (not emGainOn or gainer)', 'emS.restart(emHS)',
    'emTf      = "2"   // v57: a constant (was input.timeframe: "EMA: candle timeframe', 'emLen     = 9   // v57: a constant (was input.int: "EMA: length"',
    'alert(emMsg(emLS, emLM, emLY, emLN, close[1], emLive[1], svwap[1], mvwap[1], yvwap[1], true, emLU, emLF, emLW, false, na), alert.freq_once_per_bar_close)',
    'alert(emMsg(emCS, emCM, emCY, emCN, close, emLive, svwap, mvwap, yvwap, false, emCU, emCF, emCW, false, na), alert.freq_once_per_bar_close)',
    '"EMA (EMA cross, v35)"', '"EMA cross (v35)"', '"EMA cross, late close (v35)"', '"sVWAP (EMA cross, v35)"',
    // v36: the filter — how long the EMA sat under the line, the crossings in the 20 candles before, the candle's hour in
    // New York; a weak cross says so, takes no day's number and is drawn gray
    '" | under " + str.tostring(under) + " | flips " + str.tostring(flips)', 'msg += " | weak"',
    'emWeak(EmaLine s, bool early) => emFilterOn and (early or s.ran < emMinUnder or s.flips > emMaxFlips)',
    's.ran := s.under', 's.under := e > ln ? 0 : s.under + 1', 'array.push(hist, e > ln ? 1 : 0)', 'if array.size(hist) > 20',
    'bool emEarlyL = hour(emT[1], "America/New_York") < emFromHour', 'bool emEarlyC = hour(emT, "America/New_York") < emFromHour',
    'emLW := not (emG1 or emG2 or emG3)', 'emCW := not (emG4 or emG5 or emG6)',
    'emMinUnder = 5   // v57: a constant (was input.int: "EMA filter: the EMA was under the line for at least N candles', 'emMaxFlips = 2   // v57: a constant (was input.int: "EMA filter: at most N EMA / line crossings',
    'emFromHour = 7   // v57: a constant (was input.int: "EMA filter: not before this hour, New York time',
    'plotshape(emShow and (emCS or emCM or emCY) and not emCW, "EMA cross (v35)"', 'plotshape(emShow and (emLS or emLM or emLY) and not emLW, "EMA cross, late close (v35)"',
    '"EMA cross, filtered (v36)"', '"EMA cross, filtered, late close (v36)"',
    // v37: the BOUNCE — a sent cross arms a wait; a candle's low at the EMA or the line, then a green close above the EMA;
    // a close under the line, the wait's end, a newer cross or the day's end stop it; the stop a tick under the pullback's low
    '"BOUNCE "', '" | stop " + str.tostring(stop, format.mintick)', '" | from " + (hitE and hitV ? "ema+vwap" : hitE ? "ema" : "vwap")',
    '" | candle " + emTf + " | bounce " + str.tostring(n) + " | since " + str.tostring(age)',
    'method arm(EmaLine s, bool weak) =>', 'method stepBounce(EmaLine s, float e, float ln, float cOpen, float cLow, float cClose) =>',
    'if emBncE and cLow <= e * (1 + emBncTolE / 100)', 'if emBncV and cLow <= ln * (1 + emBncTolV / 100)',
    's.lowP := na(s.lowP) ? cLow : math.min(s.lowP, cLow)', 'if cClose < ln', 'else if (s.hitE or s.hitV) and cClose > cOpen and cClose > e',
    'else if s.age >= emBncWait', 'emBncE = emBncFrom != "VWAP"', 'emBncV = emBncFrom != "EMA"',
    'bool emB1 = emBncOn and emSession and emS.stepBounce(emLive[1], svwap[1], emCOp, emCLp, close[1])',
    'bool emB4 = emBncOn and emSession and emS.stepBounce(emLive, svwap, emCO, emCL, close)',
    'bool emH1 = emBLS and not emS.weakX', 'emBLStop := emBLo1 - syminfo.mintick', 'emBCStop := emBLo2 - syminfo.mintick',
    'emS.arm(not emG1)', 'emS.arm(not emG4)', 'emM.armed := false', 'emS.bn := 0',
    'emBncFrom = "EMA or VWAP"   // v57: a constant (was input.string: "EMA bounce: the pullback comes down to"',
    'emBncWait = 10   // v57: a constant (was input.int: "EMA bounce: within N candles after the cross"', 'emBncTolV = 1.0   // v57: a constant (was input.float: "EMA bounce: a low within this % above the VWAP',
    'alert(emBncMsg(emBLS, emBLM, emBLY, emBLN, close[1], emLive[1], svwap[1], mvwap[1], yvwap[1], true, emBLStop, emBLAge, emBLE, emBLV, emBLW), alert.freq_once_per_bar_close)',
    'alert(emBncMsg(emBCS, emBCM, emBCY, emBCN, close, emLive, svwap, mvwap, yvwap, false, emBCStop, emBCAge, emBCE, emBCV, emBCW), alert.freq_once_per_bar_close)',
    '"EMA bounce (v37)"', '"EMA bounce, late close (v37)"', '"EMA bounce, filtered (v37)"', '"EMA bounce, filtered, late close (v37)"',
    // (v39's MACD cross after a DIP was pinned here until v44 removed it.)
    // v40: the line that crosses the VWAP — the EMA, the BB upper band (the VB's, rebuilt from the alert timeframe's bars
    // and replayed on bigger charts) or both; the band's crosses have their own lines and day's numbers, and send the EMA's
    // message with `| upper … | bb …` in the place of `| ema …`; the BOUNCE stays the EMA's. v44: "BB upper" is the default
    'emSrc   = "BB upper"   // v57: a constant', 'emUseE  = emSrc != "BB upper"', 'emUseB  = emSrc != "EMA"',
    'emSrc   = "BB upper"   // v57: a constant (was input.string: "EMA cross: the line that crosses the VWAP (v40)',
    'emBand(simple string bTf) =>', 'bool bNew = timeframe.change(bTf)', 'if array.size(bCloses) > vbLen - 1', 'if bN == vbLen - 1',
    'bUp  := bMean + vbMult * math.sqrt(bSq / vbLen)',
    'emBbOk    = rsChartSec >= vbBaseSec and rsChartSec % vbBaseSec == 0 and timeframe.in_seconds(vbBbTf) >= vbBaseSec',
    '[emBbIn, emBbMidIn] = request.security_lower_tf(syminfo.tickerid, emBbLower ? vbTf : timeframe.period, emBand(vbBbTf))',
    'emBb    := array.get(emBbIn, array.size(emBbIn) - 1)',
    // v41: the band's middle line beside it; a band cross whose candle closed under the middle (the band widened on a
    // drop) is weak with bbMidOn, and every band cross's message carries `| mid <line> (<price vs it>%)`
    'bMid := bMean', '[bUp, bMid]', 'emBbMid := array.get(emBbMidIn, array.size(emBbMidIn) - 1)',
    'bbMidOn = true   // v57: a constant (was input.bool: "BB cross (v41): a cross with the candle closing under the band\'s middl',
    'bool drop = bbMidOn and not na(mid) and px < mid', 'bool g2 = f2 and not drop and not emWeak(m, early)',
    'if not na(mid)', 'msg += " | mid " + str.tostring(mid, format.mintick) + " (" + emPct(px, mid) + "%)"',
    '"BB middle (EMA cross, v41)"', 'display = display.none)',
    // (v42's BASIS cross was pinned here until v44 removed it.) What v42 gave the EMA's and the band's messages stays:
    // emMsgBy, the message by the line that crossed — `kind` "ema" or "bb" since v44
    'emMsgBy(bool fS, bool fM, bool fY, int n, float px, float e, float sv, float mv, float yv, bool late, int under, int flips, bool weak, string kind, float mid) =>',
    'if kind == "bb"',
    'emMsgBy(fS, fM, fY, n, px, e, sv, mv, yv, late, under, flips, weak, band ? "bb" : "ema", mid)',
    'emOk    = emOn and rsChartSec <= emTfSec and emTfSec % rsChartSec == 0 and emUseE',
    'bbOk    = emOn and rsChartSec <= emTfSec and emTfSec % rsChartSec == 0 and emUseB and emBbOk',
    'bbSample(EmaLine s, EmaLine m, EmaLine y, array<int> hs, array<int> hm, array<int> hy, float b, float sv, float mv, float yv, bool ok, bool early, float px, float mid) =>',
    'bool x1 = emSession and s.crossUp(hs, b, sv)', 'bool g1 = f1 and not drop and not emWeak(s, early)', '[f1, f2, f3, n, u, f, weak]',
    'bool bbLateS = not na(emT[1]) and emT != emT[1] and (na(bbDone) or bbDone != emT[1])',
    'bool bbOkL    = inWindow and not newDay and (not emGainOn or gainer[1])', 'bool bbOkC    = inWindow and (not emGainOn or gainer)',
    'bbSample(bbS, bbM, bbY, bbHS, bbHM, bbHY, emBb[1], svwap[1], mvwap[1], yvwap[1], bbOkL, bbEarlyL, close[1], emBbMid[1])',
    'bbSample(bbS, bbM, bbY, bbHS, bbHM, bbHY, emBb, svwap, mvwap, yvwap, bbOkC, bbEarlyC, close, emBbMid)', 'bbS.restart(bbHS)',
    'if emEnd and (na(bbDone) or bbDone != emT)',
    'emMsg(bool fS, bool fM, bool fY, int n, float px, float e, float sv, float mv, float yv, bool late, int under, int flips, bool weak, bool band, float mid) =>',
    'msg += " | upper " + str.tostring(e, format.mintick) + " (" + emPct(px, e) + "%) | bb " + vbBbTf',
    'alert(emMsg(bbLS, bbLM, bbLY, bbLN, close[1], emBb[1], svwap[1], mvwap[1], yvwap[1], true, bbLU, bbLF, bbLW, true, emBbMid[1]), alert.freq_once_per_bar_close)',
    'alert(emMsg(bbCS, bbCM, bbCY, bbCN, close, emBb, svwap, mvwap, yvwap, false, bbCU, bbCF, bbCW, true, emBbMid), alert.freq_once_per_bar_close)',
    '"BB upper (EMA cross, v40)"', '"BB upper cross over VWAP (v40)"', '"BB upper cross, late close (v40)"', '"BB upper cross, filtered (v40)"',
    '"BB upper cross, filtered, late close (v40)"', 'text = "BB"']) {
    check(`script emits ${part}`, pine.includes(part));
  }
  // v49: the header — the version in the script's second line, named once, and v49's paragraph whole, after v48's and
  // right before the setups' walkthrough. v50: the version is v50 (2026-11-28), and v50's paragraph comes between v49's
  // and the walkthrough. (Until v50 this check pinned 'Script version: v49 (2026-11-26). ', no 'Script version: v48', and
  // v49's paragraph followed directly by '// 1) PULLBACK (v10): '.)
  // v51: the version is v51 (2026-11-29), and v51's paragraph comes between v50's and the walkthrough (until v51 this
  // check pinned 'Script version: v50 (2026-11-28). ' and v50's paragraph followed directly by '// 1) PULLBACK (v10): ').
  // v52: the version is v52 (2026-11-30), and v52's paragraph comes between v51's and the walkthrough (until v52 this
  // check pinned 'Script version: v51 (2026-11-29). ' and v51's paragraph followed directly by '// 1) PULLBACK (v10): ').
  // v53: the version is v53 (2026-12-01), and v53's paragraph comes between v52's and the walkthrough.
  // v54: the version is v54 (2026-12-01), and v54's paragraph comes between v53's and the walkthrough (until v54 this
  // check pinned 'Script version: v53 (2026-12-01). ' and v53's paragraph followed directly by '// 1) PULLBACK (v10): ').
  // v55: the version is v55 (2026-12-02), and v55's paragraph comes between v54's and the walkthrough.
  // v56: the version is v56 (2026-12-03), and v56's paragraph comes between v55's and the walkthrough.
  // v57: the version is v57 (2026-12-04), and v57's two paragraphs (TAP; the four setups switched off) come between v56's and the walkthrough.
  // v58: the version is v58 (2026-12-04), and v58's paragraph (the Style tab) comes between v57's two and the walkthrough.
  // v59: the version is v59 (2026-12-06), and v59's paragraph (BRK) comes between v58's and the walkthrough.
  // v60: the version is v60 (2026-12-09), and v60's paragraph (LINE) comes between v59's and the walkthrough.
  // v61: the version is v61 (2026-12-15), and v61's paragraph (the LINE's mark, the basis alone) comes after v60's.
  // v62: the version is v62 (2026-12-15), and v62's paragraph (BRK and LINE after the close) comes after v61's.
  // v63: the version is v63 (2026-12-15), and v63's paragraph (the band's basis: EMA or SMA) comes after v62's.
  // v64: the version is v64 (2026-12-15), and v64's paragraph (JUMP) comes after v63's (until v64 v63's paragraph, ending
  // 'it runs v63.', was followed directly by '// (Sections 1, 2, 4 and 8 below…').
  // v65: the version is v65 (2026-12-16), and v65's paragraph (PULL) comes after v64's.
  // v66: the version is v66 (2026-12-17), and v66's paragraph (PULL front-side HOD + 2-pull cap) comes after v65's.
  // v67: the version is v67 (2026-12-17), and v67's paragraph (PULL strong intrabar / weak at bar close) comes after v66's.
  // v68: the version is v68 (2026-12-21), and v68's paragraph (2T + TAP/BRK/JUMP hidden) comes after v67's.
  // v69: the version is v69 (2026-12-21), and v69's paragraph (2T clean-trend candle #1) comes after v68's.
  // v70: the version is v70 (2026-12-21), and v70's paragraph (2T optional t2FromHour + t2SlopeMax) comes after v69's.
  // v71: the version is v71 (2026-12-22), and v71's paragraph (2T optional t2C1SlopeMin) comes after v70's.
  // v72: the version is v72 (2026-12-22), and v72's paragraph (the 2T by hand) comes after v71's.
  check('v49 … v72: the header says v72 (2026-12-22), once, and carries v49\'s paragraph after v48\'s, then v50\'s to v72\'s, right before the walkthrough of the setups',
    pine.startsWith('//@version=6\n// mVWAP-BB — the operator\'s VWAP setups. Script version: v72 (2026-12-22). ')
      && (pine.match(/Script version: v\d+/g) ?? []).length === 1 && !pine.includes('Script version: v49') && !pine.includes('Script version: v48')
      && pine.indexOf('// v48 adds a fifth setup in two steps (section 9, at the end)') > 0
      && pine.indexOf('// v48 adds a fifth setup in two steps (section 9, at the end)') < pine.indexOf('// v49 gives the POP a volume test (section 9)')
      && pine.indexOf('// v49 gives the POP a volume test (section 9)') < pine.indexOf('// v50 puts the stock\'s RVol in the POP\'s and the BACK\'s message')
      && pine.includes('\n// v49 gives the POP a volume test (section 9): a POP is weak (gray, `| weak`, not announced) when\n'
        + '// the biggest of its candle and the two before it traded under 10 times the average of the 20\n'
        + '// candles before them, and so is its BACK; every POP and BACK carries the reading (`| vol 34.5x`).\n'
        + '// v50 puts the stock\'s RVol in the POP\'s and the BACK\'s message (`| rvol1 14250 | rvol5 9800`, in\n'
        + '// percent, section 9): a reading only, with no input and no rule of its own (two hidden plots).\n'
        + '// v51 puts the Bollinger band\'s two readings at the POP in the same two messages (`| bbw 5.2 | bbo\n'
        + '// 3.1`, section 9): how wide the band (20, 2) stood three candles before the POP candle, and where\n'
        + '// the POP candle closed against its upper line. Readings only: no input, no plot, no rule here.\n'
        + '// v52 draws a POP out of a wide band orange, not yellow (section 9): v51\'s width over the script\'s\n'
        + '// last input (9.6%, where the operator\'s automation skips a POP; 0 = every POP yellow). The mark\'s\n'
        + '// colour only: the messages and the alerts are as they were.\n'
        + '// v53 lets the BACK fire at the touch (section 9): with the script\'s last input on "The touch of\n'
        + '// the basis" (the default) a BACK is sent inside the candle, the moment its low comes down to the\n'
        + '// basis after a POP, with `| touched <the level>` and no stop; "The bounce\'s close" is v48\'s BACK.\n'
        + '// v54 puts the POP candle\'s body in the POP\'s and the BACK\'s message (`| body 3.21`, section 9): its\n'
        + '// close against its open, in %, green above 0 (a BACK carries its POP\'s). A reading only, for the\n'
        + '// operator\'s program, which buys a BK only after a green POP: no input, no plot, no rule here.\n'
        + '// v55 adds a third choice to "BACK fires at" (section 9), now the default: "The touch\'s close above the\n'
        + '// basis", the same touch as v53\'s, sent at that candle\'s close and only when the candle closes above its\n'
        + '// basis (`| touched <the level> | at close`). For the operator\'s alert on 3-minute candles.\n'
        + '// v56 puts the POP candle\'s high in the POP\'s and the BACK\'s message (`| high 11.87`, section 9, after\n'
        + '// `body`; a BACK carries its POP\'s). A reading only, for the operator\'s program, which buys a POP on a\n'
        + '// break of that high: no input, no plot, no rule here.\n'
        + '// v57 adds TAP (section 10, at the end; the operator\'s pattern of 12-04): the price climbs to a VWAP\n'
        + '// line that has stood over it, touches it without closing over it, falls back toward the Bollinger\n'
        + '// middle and turns up; that turn is the alert. Judged on 1-minute candles read from inside the\n'
        + '// chart\'s candles, so the 3-minute alert sends it within the 3-minute candle. An alert for the\n'
        + '// operator\'s eyes: their program does not trade it. A stock that is not up enough on the day, or\n'
        + '// trades too little, gets a gray mark and `| weak`.\n'
        + '// v57 also switches off and hides PULLBACK, the VWAP + BB cross (with its RETEST), the EMA cross\n')
      && pine.includes('// them: the basis\'s timeframe 3, the BACK\'s % above the basis 0, the BACK within 10 candles.\n'
        + '// v58 takes the switched-off setups out of the Style tab too (the operator, with v57 pasted: "we should\n'
        + '// also remove or hide settings from Style tab?"): their 35 plots (lines, marks) are commented out, each\n'
        + '// where it stood, marked `// v58 (off):`. The Style tab lists the twelve that are left: the POP\'s seven\n'
        + '// and TAP\'s five. Nothing else changes: the inputs, the alerts and their messages are v57\'s, so the alert\n'
        + '// need not be recreated. TradingView keeps a plot\'s style by position, so after the paste: Settings →\n'
        + '// Defaults → Reset settings once more.\n'
        + '// v58 also lets TAP\'s line have moved 2% in the 30 candles before the touch (1% in v57): the operator\'s\n')
      && pine.includes('// And the fall must come within 2% of the Bollinger middle (3% in v57): on POLA the same morning v57\n')
      && pine.includes('// A changed setting reaches the alert only when the alert is recreated.\n'
        + '// v59 adds BRK (section 11, at the end; the operator\'s pattern of 12-05, on 3-minute charts of TWG): the\n')
      && pine.includes('// three new plots, all last: no Reset settings; the alert is recreated so that it runs v59.\n'
        + '// v60 adds LINE, the heads-up before a BRK (the operator, 12-09: "I need to receive an alert when bb white\n')
      && pine.includes('// switch); no new plot; no Reset settings; the alert is recreated so that it runs v60.\n'
        + '// v61 gives the LINE a mark of its own and a pullback to the basis alone (the operator, 12-15, trading by\n')
      && pine.includes('// new input and two new plots, all last: no Reset settings; the alert is edited so that it runs v61.\n'
        + '// v62 lets BRK and its LINE run after the regular session (the operator, the same morning, of a pullback\n')
      && pine.includes('// no Reset settings; the alert is edited so that it runs v62.\n'
        + '// v63 lets the BRK\'s band stand on an SMA (the operator, the same morning, with the LINE\'s mark beside a\n')
      && pine.includes('// the last; no new plot; no Reset settings; the alert is edited so that it runs v63.\n'
        + '// v64 adds JUMP (section 12, at the end; the operator\'s pattern of 12-15, on a 3-minute chart of GNLN: "price\n')
      && pine.includes('// and `| weak`. Ten new inputs and two new plots, all last: no Reset settings; the alert is edited so that\n'
        + '// it runs v64.\n'
        + '// v65 adds PULL (section 13, at the end; the operator\'s Option A front-side pullback setup, 2026-12-16): on the\n'
        + '// chart\'s own candles (1m by default), after a close above the 20 EMA Bollinger upper band, the first candle that\n'
        + '// makes no new high and pulls back within `plNear` % above the rising 20 EMA — sent intrabar (`once_per_bar`)\n'
        + '// with the exact `ema` level so the dashboard\'s 1-click Limit @ EMA button can rest a limit order before the touch.\n'
        + '// Quality gates mark thin (<$1M in 5m), sub-$1, flat-EMA, below-VWAP, low-gain or falling-knife bars `| weak`\n'
        + '// (gray mark, stored quietly). Thirteen new inputs and two new plots, all last: no Reset settings; edit the alert to v65.\n'
        + '// v66 tightens PULL\'s front-side filter (section 13, 2026-12-17): marks a pullback `| weak` (gray "pull") when the\n'
        + '// 20 EMA stands more than `plMaxOffHod` % (12%) below the session high (`dayHigh` — back-side bounces / overextended\n'
        + '// dumps) or after `plMaxPulls` (2) strong PULLs on the same ticker today (3rd+ pullbacks). Measured on 13 days of 1m\n'
        + '// candles: cuts 72% of noise (295 → 82), turns both same-bar (+0.81%, H1 +0.51% / H2 +1.32%) and next-bar (+0.10%)\n'
        + '// net positive, and turns 4/4 back-side losers on 2026-12-16 (incl. LIDR 19:46 #358) gray. Two new inputs, strictly\n'
        + '// last; zero new plots; no message format change; no Reset settings — edit the alert to v66.\n'
        + '// v67 fixes an intrabar alert burn bug in PULL (section 13, 2026-12-17; caught on XPON 14:32:59 Tashkent): v65–v66\n'
        + '// called `alert(plMsg(), alert.freq_once_per_bar)` even when `plWeak` was true, so an early weak tick (e.g. drop > 5%\n'
        + '// at a wick low before bouncing at close) fired `| weak` and locked out the bar even when the closed bar painted cyan.\n'
        + '// Now `alert(plMsg(), alert.freq_once_per_bar)` is gated by `not plWeak or barstate.isconfirmed`: strong (`not plWeak`)\n'
        + '// PULLs still fire immediately intrabar, while `| weak` PULLs wait for bar close without burning the bar\'s alert slot.\n'
        + '// Zero new inputs, zero new plots, no message format change, no Reset settings — edit the alert to v67.\n'
        + '// v68 adds 2T (section 14, at the end; the operator\'s 15m 2-consecutive EMA 7 touch setup, 2026-12-21): builds exact\n'
        + '// causal 15m buckets from chart bars (zero extra requests), fires an early heads-up at `t2EarlyMin` (default 12 = 3m\n'
        + '// before candle #2 closes) with live next-bar Projected EMA 7 (`proj`) and countdown (`rem Nm`), optional session VWAP\n'
        + '// filter (`t2VwapOn`), $0 default min price (allows sub-$1 runners like OMSW/WFF), and paints `2T` on both 1m and 15m\n'
        + '// charts; Momentum-only on the server (`stage = \'t2\'`). Also switches off & hides TAP (section 10), BRK/LINE (section\n'
        + '// 11) and JUMP (section 12) as constants + commented `// v68 (off):` plots (like v57–v58), leaving POP + PULL + 2T\n'
        + '// (53 inputs, 11 plots), and defaults `ppTf` to "" (Chart). Needs Reset settings once, then edit the alert to v68.\n'
        + '// v69 tightens 2T\'s candle #1 rule (section 14, 2026-12-21; caught on MYND 17:00 POP & 19:15 reclaim):\n'
        + '// candle #1 now counts as touch #1 only when the prior 15m candle (c0, same day) already closed >= fast EMA,\n'
        + '// fast EMA > slow EMA was already true on candle #1, and candle #1 opened >= fast EMA (dipped from above,\n'
        + '// not breaking up from underneath or recovering from a breakdown). Measured across 16 days: lifts front-side\n'
        + '// 2T (+20% / -8%) from PF 1.76 (WR 46.1%, Avg +3.16%) to PF 1.94 (WR 49.1%, Avg +3.72%, H1 +4.25% / H2 +2.97%)\n'
        + '// and +25% / -8% to PF 2.11 (Avg +4.56%). Zero new inputs, zero new plots, no message format change, no Reset\n'
        + '// settings — edit the alert to v69.\n'
        + '// v70 adds two optional 2T quality inputs at the end of section 14 (2026-12-21, measured across 16 days):\n'
        + '// `t2FromHour` (default 7 = 07:00 NY / 17:00 Tashkent; 04:00–07:00 NY went 0/6 on $1M+ and 1/8 on $250K+,\n'
        + '// set 4 to allow early PM) and `t2SlopeMax` (default 5.0% per 15m bar; parabolic >=5% went 2/11, set 0 for\n'
        + '// no cap). Failing either marks the bar gray `2t` (`| weak`, quiet, does not burn `t2MaxDay`). Lifts 2T\n'
        + '// (+25% / -8%, static Proj +0.5%) from PF 2.34 (+$1,749) to PF 2.68–2.69 (+$1,758–$1,842, H1 +6.3–7.1% /\n'
        + '// H2 +4.7–5.8%). Two new inputs strictly last (55 total); zero new plots; no Reset settings — edit alert to v70.\n'
        + '// v71 adds optional `t2C1SlopeMin` (default 1.0%, strictly last — 56 inputs total, 11 plots unchanged, no Reset\n'
        + '// settings) to filter flat-chop-into-single-bar-POP spikes caught on KITT 23:15 and MODD 01:30 (2026-12-21/22):\n'
        + '// requires 15m EMA 7 to have ALREADY risen >= `t2C1SlopeMin` % on candle #1 (0 = off; failing marks gray `2t` /\n'
        + '// `| weak` without burning `t2MaxDay`). Measured across 16 days (t2MinUsd = 0, +25% / -8%, static Proj +0.5%):\n'
        + '// flat candle #1 (<0.5%) was PF 1.13 (H2 -1.00%), while rising candle #1 (>=1.0%) lifted 2T to WR 56.7%, Avg\n'
        + '// +5.89%, PF 3.07, 15/16 green days (H1 +7.71% / H2 +4.17%) — edit alert to v71.\n'
        + '// (The profit figures of v68–v71 above do not hold up: docs/vwap-setup.md §27.9, measured on the whole list.)\n'
        + '// v72 marks a 2T for the operator\'s own eyes (section 14, 2026-12-22; on OMSW 17:45, JUNS 20:00 and WFF 19:00 of 12-18:\n'
        + '// "such clean moves should be caught, at least by manual trading, but automation should work as-is, with those rules"):\n'
        + '// a 2T that is weak ONLY for the shape of the run — the EMA rising as fast as `t2SlopeMax` or more, standing further\n'
        + '// under the day\'s high than `t2MaxOffHod`, or the price under the VWAP — while its trend, dollars, gain and hour are in\n'
        + '// order. It is drawn amber `2T` in the place of the gray `2t` and sent at candle #2\'s close as\n'
        + '// `| weak | hand N | why steep+high`: the server gives it a stage of its own (`t2h`), which the automation never reads.\n'
        + '// Flat ones (EMA under `t2SlopeMin`, flat candle #1, thin, late) stay gray. One new input strictly last (`t2HandOn`,\n'
        + '// 57 in all), 11 plots unchanged, no Reset settings — edit the alert to v72. Nothing else of the 2T changes.\n'
        + '// (Sections 1, 2, 4 and 8 below describe the setups that are switched off.)\n// 1) PULLBACK (v10): '));
  // v63 / v68: BRK switched off & hidden in v68 (constants holding defaults; plots commented `// v68 (off):`).
  check('v63 / v68: brMa constant holds "EMA" and both EMA/SMA bases are still worked out on every candle',
    pine.includes('\nbrMa      = "EMA"\n')
      && pine.includes('\nfloat brEmaB = ta.ema(close, brLen)   // v63: both are worked out on every candle, the input picks one\nfloat brSmaB = ta.sma(close, brLen)\nbrBasis = brMa == "SMA" ? brSmaB : brEmaB\nbrUpper = brBasis + brMult * ta.stdev(close, brLen)\n')
      && (pine.match(/\bbrMa\b/g) ?? []).length === 2);
  check('v62 / v68: brLateOn constant holds false and BRK/LINE hour checks remain intact',
    pine.includes('\nbrLateOn  = false\n')
      && pine.includes('            if brMins >= 240 and brMins < (brLateOn ? 1200 : 960) and inWindow and (not brGainOn or gainer)\n')
      && pine.includes('                if brLnOn and brLnMins >= 240 and brLnMins < (brLateOn ? 1200 : 960) and inWindow and (not brGainOn or gainer)\n')
      && (pine.match(/brLateOn/g) ?? []).length === 3);
  check('v61 / v68: brVwapOn constant holds true and LINE plots are commented off (`// v68 (off):`)',
    pine.includes('            bool  brViaV = brVwapOn and not na(svwap) and svwap > brBasis and svwap < brUpper\n            float brRef  = brViaV ? svwap : brBasis\n')
      && pine.includes('\nbrVwapOn  = true\n')
      && pine.includes('// v68 (off): plotshape(brShow and brLnFire and not brLnWk, "LINE: the pullback is in (v61)", shape.labelup, location.belowbar, color.white, text = "LINE", textcolor = color.black, size = size.small)\n'
        + '// v68 (off): plotshape(brShow and brLnFire and brLnWk, "LINE, a weak push or stock (v61)", shape.labelup, location.belowbar, color.gray, text = "line", textcolor = color.white, size = size.tiny)'));
  // v40: the EMA's own crosses, bounce and marks read the EMA whichever line is chosen (only emOk switches them)
  check('v40: the EMA\'s block still reads the EMA, and its marks carry no band switch', !pine.includes('emSig') && !pine.includes('emUseBb')
    && pine.includes('bool emX1 = emSession and emS.crossUp(emHS, emLive[1], svwap[1])') && pine.includes('bool emX4 = emSession and emS.crossUp(emHS, emLive, svwap)')
    && pine.includes('plot(emOk and emShow ? emLive : na, "EMA (EMA cross, v35)", color.aqua)'));
  check('v40: the band\'s late sample, then the day\'s restart, then its on-time sample; after the EMA\'s block, before the messages',
    pine.indexOf('if bbLateS') > pine.indexOf('emY.arm(not emG6)') && pine.indexOf('if bbLateS') < pine.indexOf('bbS.restart(bbHS)')
    && pine.indexOf('bbS.restart(bbHS)') < pine.indexOf('if emEnd and (na(bbDone) or bbDone != emT)')
    && pine.indexOf('if emEnd and (na(bbDone) or bbDone != emT)') < pine.indexOf('emPct(float px, float ln) =>'));
  // 2026-11-16: v42's first paste failed in the Pine editor ("Syntax error at input 'fS'") because a function parameter
  // was named `by`, a reserved word. The script can't be compiled here, so at least no parameter, declared variable,
  // tuple target or loop counter may be a Pine keyword.
  {
    const reserved = new Set(['and', 'as', 'by', 'catch', 'class', 'const', 'continue', 'do', 'else', 'enum', 'export', 'false', 'for', 'if',
      'import', 'in', 'input', 'is', 'method', 'not', 'or', 'return', 'series', 'simple', 'switch', 'to', 'true', 'try', 'type', 'var', 'varip',
      'while', 'break']);
    const bad: string[] = [];
    pine.split('\n').forEach((raw, i) => {
      const line = raw.split('//')[0];
      const fn = /^\s*(?:export\s+)?(?:method\s+)?([A-Za-z_]\w*)\s*\((.*)\)\s*=>/.exec(line);
      if (fn) {
        for (const part of fn[2].split(',')) {
          const words = part.split('=')[0].replace(/<[^>]*>/g, '').trim().split(/\s+/);
          const name = words[words.length - 1];
          if (name && reserved.has(name)) bad.push(`line ${i + 1}: parameter ${name} of ${fn[1]}()`);
        }
      }
      const decl = /^\s*(?:var\s+|varip\s+)?(?:(?:simple|series|const)\s+)?(?:[A-Za-z_]\w*(?:<[^>]*>)?\s+)?([A-Za-z_]\w*)\s*(?::=|=(?![=>]))/.exec(line);
      if (decl && reserved.has(decl[1])) bad.push(`line ${i + 1}: variable ${decl[1]}`);
      const tuple = /^\s*\[([^\]]*)\]\s*=/.exec(line);
      if (tuple) for (const name of tuple[1].split(',').map((x) => x.trim())) if (reserved.has(name)) bad.push(`line ${i + 1}: tuple target ${name}`);
      const loop = /^\s*for\s+(?:\[([^\]]*)\]|([A-Za-z_]\w*))/.exec(line);
      if (loop) for (const name of (loop[1] ?? loop[2] ?? '').split(',').map((x) => x.trim())) if (reserved.has(name)) bad.push(`line ${i + 1}: loop counter ${name}`);
    });
    check('no Pine reserved word is used as a parameter, a variable, a tuple target or a loop counter', bad.length === 0, bad.join('; '));
    check('…the scan sees the mistake it is there for', (() => {
      const m = /^\s*([A-Za-z_]\w*)\s*\((.*)\)\s*=>/.exec('emMsgBy(bool weak, string by, float mid) =>');
      return m != null && m[2].split(',').some((p) => reserved.has(p.trim().split(/\s+/).pop() ?? ''));
    })());
  }
  check('v26: no 30s-close cancel of the VB level left', !pine.includes('close < vLvLine'));
  // v39 removed the DIP's LIFT (v38) and the three extra VB lanes (v29): none of their inputs, state, messages or plots are left.
  for (const gone of ['"LIFT "', 'rsLift', 'lfLevel', 'lfGo', 'rsLiftMsg', '" | lift "', '" | up "', '" | by "', '"DIP lift', 'text = "LIFT"',
    'vb2On', 'vb3On', 'vb4On', 'vb2Cndl', 'vb4Bb', 'vb2Ok', 'vlN', 'vlCndl', 'vlOk', 'v2FireS', 'v4RtPx', '"Lane ', 'timeframe.main_period']) {
    check(`v39: script no longer has ${gone}`, !pine.includes(gone));
  }
  // v44 removed the RSI cross with its DIP (v32–v34, section 3), the MACD cross after a DIP (v39, section 5) and the BASIS
  // cross (v42, section 4c): none of their messages, inputs, state, requests or plots are left. Each removed spot keeps a
  // one-line comment that may name what sat there, so these are looked for in code lines only.
  {
    const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    for (const gone of ['"RSI "', '"DIP "', '"MACD "', '" | rsi "', '" ma "', '" | low "', '" | dip "', '" | macd "', '" | base "', '" | after "',
      '" | basis "', '" | len "', '"bs"', 'rsState(', 'mcState(', 'bsBasis(', 'RsiSetup', 'stepDip(', 'rsDipMsg(', 'mcMsg(', 'ta.rma(',
      '"RSI: ', '"MACD: ', '"Basis: ', '"RSI cross', '"RSI dip', '"MACD after a DIP', '"Basis ', 'text = "MACD"', 'text = "BS"']) {
      check(`v44: script no longer has ${gone}`, !code.includes(gone));
    }
    for (const gone of ['rsOn', 'rsCheck', 'rsTfA', 'rsDipOn', 'rsDipMax', 'mcOn', 'mcTf', 'mcShow', 'bsOn', 'bsTf', 'bsLen', 'emBs']) {
      check(`v44: no code line names ${gone}`, !new RegExp(`\\b${gone}\\b`).test(code));
    }
    const left = [...new Set(code.match(/\b(?:rs|mc|bs)[A-Z0-9]\w*/g) ?? [])].sort();
    check('v44: of the removed sections\' names (rs… / mc… / bs…) only the two the EMA section uses are left, rsChartSec and rsSym',
      JSON.stringify(left) === '["rsChartSec","rsSym"]', left.join(', '));
    const lines = pine.split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l));
    const firstAt = (name: string) => lines.findIndex((l) => new RegExp(`\\b${name}\\b`).test(l));
    const declared = (name: string) => lines.filter((l) => new RegExp(`^\\s*${name}\\s*=[^=]`).test(l)).length;
    check('v44: rsSym is declared once, and before its first use (the EMA\'s request)',
      declared('rsSym') === 1 && firstAt('rsSym') >= 0 && lines[firstAt('rsSym')].startsWith('rsSym = ticker.new(syminfo.prefix, syminfo.ticker, session.extended)')
        && firstAt('rsSym') < lines.findIndex((l) => l.includes('request.security(rsSym, emTf,')), `line ${firstAt('rsSym') + 1}`);
    check('v44: rsChartSec is declared once, and before its first use (the band\'s and the EMA\'s chart tests)',
      declared('rsChartSec') === 1 && firstAt('rsChartSec') >= 0 && lines[firstAt('rsChartSec')].startsWith('rsChartSec = timeframe.in_seconds(timeframe.period)')
        && firstAt('rsChartSec') < lines.findIndex((l) => l.startsWith('emBbOk    = rsChartSec'))
        && lines.findIndex((l) => l.startsWith('emBbOk    = rsChartSec')) < lines.findIndex((l) => l.startsWith('emOk    = emOn and rsChartSec')),
      `line ${firstAt('rsChartSec') + 1}`);
    check('v44: the four defaults the operator runs — a 2m VB candle on a 30s band, a 2m EMA candle, the BB upper band as the line that crosses',
      code.includes('\nvbCandleTf = "2"   // v57: a constant') && code.includes('\nvbBbTf     = "30S"   // v57: a constant')
        && code.includes('\nemTf      = "2"   // v57: a constant') && code.includes('\nemSrc   = "BB upper"   // v57: a constant'));   // v57: constants, the setups switched off
    const inputs = lines.map((l) => /^([A-Za-z_]\w*)\s*=\s*input\.(?:bool|int|float|string|timeframe|session|source)\(/.exec(l)?.[1]).filter((x): x is string => x != null);
    // v52 (2026-11-30): one more at the end, ppBandMax (until v52: 87, ending 'ppVolOn ppVolMin').
    // v53 (2026-12-01): one more at the end, ppBackAt (until v53: 88, ending 'ppVolOn ppVolMin ppBandMax').
    // v57 (2026-12-04): the four setups that are switched off lost their 67 inputs (constants now, each on its old line with
    // its old title in a comment), and TAP's sixteen came last: 38 inputs. Until v57 this check pinned 89, from minDayGain
    // through the PULLBACK's, the VB's, the EMA's, the two basis lines' and the TURN's to the POP's sixteen.
    // v59 (2026-12-06): BRK's fourteen came last: 52 inputs (38 until then). Nothing left the middle: no Reset settings.
    // v60 (2026-12-09): one more at the end, brLnOn (the LINE's switch): 53. No Reset settings.
    // v61 (2026-12-15): one more at the end, brVwapOn (the VWAP in the pullback's zone): 54. No Reset settings.
    // v62 (2026-12-15): one more at the end, brLateOn (BRK and LINE after the close): 55. No Reset settings.
    // v63 (2026-12-15): one more at the end, brMa (the band's basis: EMA or SMA): 56. No Reset settings.
    // v64 (2026-12-15): JUMP's ten at the end: 66 (56 until then, ending with brMa). No Reset settings.
    // v65 (2026-12-16): PULL's thirteen at the end: 79 (66 until then, ending with jpShow). No Reset settings.
    // v66 (2026-12-17): two more at the end (plMaxOffHod, plMaxPulls): 81. No Reset settings.
    // v68 (2026-12-21): TAP (16), BRK/LINE (18) and JUMP (10) switched off & hidden as constants; 2T's 16 inputs came last: 53 inputs in all. Needs Reset settings once.
    // v70 (2026-12-21): two optional 2T quality inputs strictly last (t2FromHour, t2SlopeMax): 55 inputs in all. No Reset settings.
    // v71 (2026-12-22): one optional 2T candle-#1 slope input strictly last (t2C1SlopeMin): 56 inputs in all. No Reset settings.
    // v72 (2026-12-22): the by-hand 2T's one switch strictly last (t2HandOn): 57 inputs in all. No Reset settings.
    check('v57–v72: the 57 active inputs, in order — gainer filter (3), alert window (1), VWAP sources (2), POP/BACK (16), PULL (15), and (v68–v72) 2T (20) last',
      inputs.join(' ') === 'minDayGain runnerDays useAhGain alertWin vwSrc mvSrc'
        + ' ppOn ppTf ppLen ppUp ppTol ppWaitN ppMacdOn ppFast ppSlow ppSig ppGainOn ppShow'
        + ' ppVolOn ppVolMin ppBandMax ppBackAt'
        + ' plOn plLen plMult plNear plMinPx plMinUsd5 plSlopeMin plMaxDrop plVwapOn plGainMin plLateOn plGainOn plShow plMaxOffHod plMaxPulls'
        + ' t2On t2TfMin t2FastLen t2SlowLen t2TouchPct t2EarlyMin t2MinPx t2MinUsd t2SlopeMin t2MaxOffHod t2VwapOn t2GainMin t2MaxDay t2LateOn t2GainOn t2Show t2FromHour t2SlopeMax t2C1SlopeMin t2HandOn', `${inputs.length}: ${inputs.join(' ')}`);
    check('v57–v72: …57 of them: POP (16), PULL (15), then (v68–v72) 2T (20), the script\'s last', inputs.length === 57
      && inputs.slice(6, 22).join(' ') === 'ppOn ppTf ppLen ppUp ppTol ppWaitN ppMacdOn ppFast ppSlow ppSig ppGainOn ppShow ppVolOn ppVolMin ppBandMax ppBackAt'
      && inputs.slice(22, 37).join(' ') === 'plOn plLen plMult plNear plMinPx plMinUsd5 plSlopeMin plMaxDrop plVwapOn plGainMin plLateOn plGainOn plShow plMaxOffHod plMaxPulls'
      && inputs.slice(-20).join(' ') === 't2On t2TfMin t2FastLen t2SlowLen t2TouchPct t2EarlyMin t2MinPx t2MinUsd t2SlopeMin t2MaxOffHod t2VwapOn t2GainMin t2MaxDay t2LateOn t2GainOn t2Show t2FromHour t2SlopeMax t2C1SlopeMin t2HandOn'
      && inputs.indexOf('ppShow') === 17, String(inputs.length));
    const hidden = lines.map((l) => /^([A-Za-z_]\w*)\s*=\s*(\S.*?)\s+\/\/ v57: a constant \(was input\.(?:bool|int|float|string|timeframe)/.exec(l)).filter((m): m is RegExpExecArray => m != null);
    check('v57: the four setups that are switched off keep their code, and their 67 inputs are constants holding the defaults, in the old order: the PULLBACK\'s twelve, the VB\'s seventeen, the EMA\'s nineteen, the two basis lines\' six, the TURN\'s thirteen',
      hidden.map((m) => m[1]).join(' ') === 'pbOn pbSession pbMonth pbYear pbArm pbNear pbLowMY pbBreak pbWin pbMax pbCapMark pbTimeout'
        + ' vbOn vbCandleTf vbBbTf vbLen vbMult vbTol vbGainOn vbSession vbMonth vbYear vbRtOn vbRtCancel vbTf vbShow vbRtNear vbRtWait vbRtWhen'
        + ' emOn emTf emLen emSession emMonth emYear emGainOn emShow emFilterOn emMinUnder emMaxFlips emFromHour emBncOn emBncFrom emBncWait emBncTolE emBncTolV'
        + ' emSrc bbMidOn pbBsOn pbBsTf pbBsLen bbBsOn bbBsTf bbBsLen'
        + ' tnOn tnTf tnLen tnFallMin tnLowBars tnTol tnWaitN tnMacdOn tnFast tnSlow tnSig tnGainOn tnShow'
        && hidden.every((m) => !inputs.includes(m[1])), `${hidden.length}: ${hidden.map((m) => m[1]).join(' ')}`);
    check('v57: …their six switches are false (PULLBACK, the VB, the EMA cross, TURN and the two basis lines), every other constant its old default',
      // a switch that v57 turned off says so on its line ("was input.bool true:"); emMonth and emYear were false as inputs
      JSON.stringify(hidden.filter((m) => /\(was input\.bool true: /.test(m.input)).map((m) => `${m[1]}=${m[2]}`)) === '["pbOn=false","vbOn=false","emOn=false","pbBsOn=false","bbBsOn=false","tnOn=false"]'
        && JSON.stringify(hidden.filter((m) => m[2] === 'false' && !/\(was input\.bool true: /.test(m.input)).map((m) => m[1])) === '["emMonth","emYear"]'
        && JSON.stringify(hidden.filter((m) => ['pbArm', 'pbNear', 'pbTimeout', 'vbLen', 'vbMult', 'vbTf', 'vbRtNear', 'vbRtWait', 'emTf', 'emLen', 'emBncWait', 'tnLen', 'tnFallMin'].includes(m[1])).map((m) => m[2]))
          === '["15.0","5.0","60","20","2.0","\\"30S\\"","1.0","6","\\"2\\"","9","10","15","10.0"]');
    // v45 (operator, 11-22, with TradingView's own BB 15S on a 1m chart, its middle line only: "add own BollingerBand to
    // Pullback section, with configurable timeframe, only basis row is enough … I'm going to experiment entering when price
    // closes above it after the pullback"): a line and nothing else. Its inputs sit last in the code and carry the Pullback
    // group, so the settings window shows them there; it sends nothing, so no alert() and no message field came with it.
    check('v45: the pullback basis line — a switch, a timeframe (15S) and a length (20) in the Pullback group; the SMA of that timeframe\'s closes',
      code.includes('\npbBsOn  = false   // v57: a constant (was input.bool true:') && code.includes('\npbBsTf  = "15S"   // v57: a constant (was input.timeframe: "Pullback basis: its band\'s timeframe")')
        && code.includes('\npbBsLen = 20   // v57: a constant') && lines.filter((l) => /^pbBs(On|Tf|Len)\s*=/.test(l)).length === 3   // v57: constants, the line switched off
        && code.includes('request.security_lower_tf(syminfo.tickerid, pbBsLower ? pbBsTf : timeframe.period, ta.sma(close, pbBsLen))')
        && code.includes('request.security(syminfo.tickerid, pbBsUpper ? pbBsTf : timeframe.period, ta.sma(close, pbBsLen))'));
    check('v45: …read at the chart bar\'s close (the last bar of its timeframe inside), kept where it was on a chart bar with none, and drawn while the Pullback setup and its own switch are on',
      code.includes('pbBsLower = pbOn and pbBsOn and pbBsSec < chartSec') && code.includes('pbBsUpper = pbOn and pbBsOn and pbBsSec > chartSec')
        && code.includes('\nvar float pbBasis = na\nif pbBsUpper\n    pbBasis := pbBsHtf\nelse if array.size(pbBsIn) > 0\n    pbBasis := array.get(pbBsIn, array.size(pbBsIn) - 1)\n')
        && pine.includes('\n// v58 (off): plot(pbOn and pbBsOn ? pbBasis : na, "Pullback basis (v45)", color.white)\n'));   // v58: off the Style tab
    check('v45: …and it is a line only: no alert() and no message names it',
      lines.filter((l) => /pbBasis|pbBs[A-Z]/.test(l)).every((l) => !/alert\(|str\.tostring|msg/.test(l)));
    // v46 (operator, 11-24: "add own BollingerBands basis row to the BB setups, as we did for Pullback"; then, with the
    // "EMA cross over VWAP" settings open: "I mean, bb basis for this bb setups of EMA Cross Over VWAP"): the same kind of
    // line for the EMA cross setup, whose line the operator runs as the band. Its own switch, timeframe and length, in the
    // EMA cross over VWAP group. A line only. (Not the band cross's own band, whose middle line the v41 test reads.)
    check('v46: the band cross\'s basis line — a switch, a timeframe (15S) and a length (20) in the EMA cross over VWAP group; the SMA of that timeframe\'s closes, built like the pullback\'s',
      code.includes('\nbbBsOn  = false   // v57: a constant (was input.bool true:') && code.includes('\nbbBsTf  = "15S"   // v57: a constant (was input.timeframe: "Band cross basis: its band\'s timeframe")')
        && code.includes('\nbbBsLen = 20   // v57: a constant') && lines.filter((l) => /^bbBs(On|Tf|Len)\s*=/.test(l)).length === 3   // v57: constants, the line switched off
        && code.includes('request.security_lower_tf(syminfo.tickerid, bbBsLower ? bbBsTf : timeframe.period, ta.sma(close, bbBsLen))')
        && code.includes('request.security(syminfo.tickerid, bbBsUpper ? bbBsTf : timeframe.period, ta.sma(close, bbBsLen))')
        && code.includes('\nvar float bbBasis = na\nif bbBsUpper\n    bbBasis := bbBsHtf\nelse if array.size(bbBsIn) > 0\n    bbBasis := array.get(bbBsIn, array.size(bbBsIn) - 1)\n'));
    check('v46: …drawn while the EMA cross setup and its own switch are on',
      code.includes('bbBsUse   = emOn and bbBsOn') && code.includes('bbBsLower = bbBsUse and bbBsSec < chartSec')
        && code.includes('bbBsUpper = bbBsUse and bbBsSec > chartSec') && pine.includes('\n// v58 (off): plot(bbBsUse ? bbBasis : na, "Band cross basis (v46)", color.teal)\n'));   // v58: off the Style tab
    check('v46: …and it is a line only: no alert() and no message names it, and the v41 middle-line test still reads the band\'s own middle',
      lines.filter((l) => /bbBasis|bbBs[A-Z]/.test(l)).every((l) => !/alert\(|str\.tostring|msg|bbSample/.test(l))
        && code.includes('emBbMid'));
  }
  // v47 (operator, 11-25): TURN, section 8 at the end of the script. It reads the chart's own candles, so it runs where
  // the chart's timeframe is the basis's (its alert comes from the 1m alert) and makes no request. Pinned: the rule's key
  // lines, the message's pieces and their order, and its inputs, alert and plots (all last; the counts are checked below).
  {
    for (const part of ['"TURN "', '" | sma "', '" | fall "', '" | turn "', '" | green "',
      'tnRun     = tnOn and timeframe.in_seconds(tnTf) == chartSec',
      // the basis and the MACD, from the chart's own closes
      'tnB       = ta.sma(close, tnLen)', '[tnMacdLine, tnSignalLine, tnHist] = ta.macd(close, tnFast, tnSlow, tnSig)', 'tnGreen   = tnHist > 0',
      // the fall: the basis's low of the last 31 candles, no older than tnLowBars, at least tnFallMin % under its high of the 46 before
      'tnLowAgo  = -ta.lowestbars(tnB, 31)', 'tnLowVal  = ta.lowest(tnB, 31)', 'tnHigh46  = ta.highest(tnB, 46)', 'tnPeak    = tnHigh46[tnLowAgo]',
      'tnFallPct = not na(tnPeak) and tnPeak > 0 ? (1 - tnLowVal / tnPeak) * 100 : na',
      'tnFell    = tnFallMin <= 0 or (not na(tnFallPct) and tnLowAgo <= tnLowBars and tnFallPct >= tnFallMin)',
      // the break (a close above the basis after one at or under it), the touch, the bounce, the wait's two ends
      'if not tnWaiting and not tnFire and close > tnB and close[1] <= tnB[1]', 'tnPbLow    := close',
      'if close < tnB', 'tnPbLow := math.min(tnPbLow, low)', 'if low <= tnB * (1 + tnTol / 100)',
      'if tnTouched and close > open and close > tnB and tnRising and (not tnMacdOn or tnGreen)', 'bool tnRising = tnB > tnB[1]',
      'else if bar_index - tnBreakBar >= tnWaitN',
      // what lets a bounce send, the stop a tick under the pullback's low, the day's number
      'if tnFell and inWindow and (not tnGainOn or gainer)', 'tnStop  := tnPbLow - syminfo.mintick', 'tnAge   := bar_index - tnBreakBar', 'tnCount += 1',
      // the message
      'string msg = "TURN " + syminfo.ticker + " " + str.tostring(close, format.mintick) + " | stop " + str.tostring(tnStop, format.mintick)',
      'msg += " | sma " + str.tostring(tnLen) + " " + str.tostring(tnB, format.mintick) + " (" + pctVs(tnB) + "%)"',
      'msg += " | fall " + str.tostring(tnFallPct, "#.0") + "%"',
      'msg += " | candle " + tnTf + " | turn " + str.tostring(tnCount) + " | since " + str.tostring(tnAge) + " | green " + (tnGreen ? "1" : "0")',
      'msg + " | vwap " + (use30 ? "30s" : "chart") + " | tf " + timeframe.period']) {
      check(`v47: script has ${part}`, pine.includes(part));
    }
    const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    // v48: the POP section follows it, so the TURN section ends where that one's first input starts
    const popAt = code.indexOf('\nppOn     = input.bool(');
    const tapAt = code.indexOf('\ntpOn      = false');   // v68: TAP switched off as constant after POP's section
    const turn = code.slice(code.indexOf('\ntnOn      = false'), popAt);
    // v58: its two plots are commented out, so its code ends with its alert (until v58: with its mark, 'text = "TN", …')
    check('v47 / v58: the TURN section comes after the band cross\'s basis line and (v48) right before the POP section; it ends with its alert (v58: its two plots are off)', pine.indexOf('\ntnOn      = false') > pine.indexOf('"Band cross basis (v46)"')
      && pine.indexOf('"Band cross basis (v46)"') > 0 && popAt > code.indexOf('\ntnOn      = false') && code.indexOf('\ntnOn      = false') > 0
      && turn.trimEnd().endsWith('\nif tnFire\n    alert(tnMsg(), alert.freq_once_per_bar_close)'));
    const body = turn.slice(turn.indexOf('tnMsg() =>'), turn.indexOf('\nif tnFire'));
    const order = ['"TURN "', '" | stop "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | sma "', '" | fall "', '" | candle "', '" | turn "', '" | since "',
      '" | green "', '" | day high "', '" | ah "', '" | vwap "', '" | tf "'];
    check('v47: the TURN message\'s pieces come in the order the parser\'s example has them (stop, the VWAP lines, sma, fall, candle, turn, since, green, day high, ah, vwap, tf)',
      turn.indexOf('tnMsg() =>') > 0 && order.every((p, i) => body.indexOf(p) >= 0 && (i === 0 || body.indexOf(order[i - 1]) < body.indexOf(p))),
      order.map((p) => `${p}@${body.indexOf(p)}`).join(' '));
    check('v47: the fall is left out of the message when the script has no reading, the VWAP lines when they are na',
      body.includes('if not na(tnFallPct)\n        msg += " | fall "') && body.includes('if not na(svwap)\n        msg += " | sVWAP "')
        && body.includes('if not na(mvwap)\n        msg += " | mVWAP "') && body.includes('if not na(yvwap)\n        msg += " | yVWAP "'));
    const tnInputs = turn.split('\n').filter((l) => /^tn\w+\s*=\s*\S.*\/\/ v57: a constant \(was input\./.test(l));
    check('v47 / v57: the TURN\'s thirteen settings are constants since v57 (no input of its own, its group gone from the dialog)',
      tnInputs.length === 13 && turn.split('\n').every((l) => !/^tn\w+\s*=\s*input\./.test(l))
        && (code.match(/group = "TURN: the bounce off a basis that turned up \(v47\)"/g) ?? []).length === 0, String(tnInputs.length));
    check('v47 / v57: its values — switched off since v57; a 1m basis of 15 closes, a fall of 10% whose low is within 15 candles, a low within 1% of the basis, the bounce within 10 candles, a MACD 12 26 9 that must be green, gainers only',
      turn.startsWith('\ntnOn      = false   // v57: a constant (was input.bool true:') && turn.includes('\ntnTf      = "1"   // v57') && turn.includes('\ntnLen     = 15   // v57')
        && turn.includes('\ntnFallMin = 10.0   // v57') && turn.includes('\ntnLowBars = 15   // v57') && turn.includes('\ntnTol     = 1.0   // v57')
        && turn.includes('\ntnWaitN   = 10   // v57') && turn.includes('\ntnMacdOn  = true   // v57') && turn.includes('\ntnFast    = 12   // v57')
        && turn.includes('\ntnSlow    = 26   // v57') && turn.includes('\ntnSig     = 9   // v57') && turn.includes('\ntnGainOn  = true   // v57')
        && turn.includes('\ntnShow    = true   // v57'));
    check('v47: one alert, at the bar\'s close, when a TURN fires — the last alert() before (v48) the POP section\'s (v53: three lines, the BACK\'s in two forms)',
      turn.includes('\nif tnFire\n    alert(tnMsg(), alert.freq_once_per_bar_close)\n') && (turn.match(/^\s*alert\(/gm) ?? []).length === 1
        && code.lastIndexOf('alert(', popAt) === code.indexOf('alert(tnMsg(), alert.freq_once_per_bar_close)')
        && (code.slice(popAt, tapAt).match(/^\s*alert\(/gm) ?? []).length === 3 && tapAt > popAt);
    check('v47: the day\'s number and an open wait are reset at the day\'s start', turn.includes('\nif newDay\n    tnCount   := 0\n    tnWaiting := false\n'));
    check('v47: TURN makes no request (it reads the chart\'s own candles)', !turn.includes('request.') && turn.length > 0
      && code.split('\n').filter((l) => /\btn[A-Z]\w*/.test(l)).every((l) => !l.includes('request.')));
    check('v47 / v58: its two plots — the basis line and the mark at the bounce — are commented out since v58 (off the Style tab), each where it stood',
      pine.includes('\n// v58 (off): plot(tnRun and tnShow ? tnB : na, "TURN basis (v47)", color.fuchsia)\n'
        + '// v58 (off): plotshape(tnShow and tnFire, "TURN (v47)", shape.labelup, location.belowbar, color.fuchsia, text = "TN"')
        && !/^(?:plot|plotshape)\(/m.test(turn));
    // The examples in the script's comments ("Message (the contract with parseTvMessage)") are read by the parser itself.
    const examples = pine.split('\n').map((l) => /^\/\/\s+((?:PULLBACK|BROKEN|HELD|CROSS|RETEST|EMA|BOUNCE|TURN|POP|BACK) [A-Z]+ [0-9.]+ \|.*)$/.exec(l)?.[1].trim())
      .filter((x): x is string => x != null);
    // v50 added two examples, last (section 9's comments): a POP and a BACK with `rvol1` / `rvol5`. Until v50 the first
    // check below expected the same list without its last "pop","back"; the second, v49's three as the last five's end
    // (`examples.slice(-5)`); the third read v49's three as `examples.slice(-3)`.
    check('v47 / v48 / v49 / v50: every example message in the script\'s comments parses, each to its own stage (the EMA example about the band to BAND; v48: the POP\'s and the BACK\'s; v49: a POP, a weak POP and a BACK with the volume reading; v50: a POP and a BACK with the RVol readings, last)',
      JSON.stringify(examples.map((m) => parseTvMessage(m)?.stage ?? null)) === '["pullback","cross","retest","ema","band","bounce","turn","pop","back","pop","pop","back","pop","back","pop","back"]',   // v51: one more POP; v53: one more BACK, last
      examples.map((m) => `${m.split(' ')[0]}→${parseTvMessage(m)?.stage ?? 'null'}`).join(' '));
    check('v48 / v49 / v50: …the POP examples and the BACK examples there are the messages pinned above: v48\'s two (still there, without `vol`), v49\'s three (without `rvol`), then v50\'s two',
      examples.filter((m) => m.startsWith('POP ')).join('\n') === [POP_MSG, POP_VOL_MSG, POP_WEAK_MSG, POP_RV_MSG, POP_BB_MSG].join('\n')
        && examples.filter((m) => m.startsWith('BACK ')).join('\n') === [BACK_MSG, BACK_VOL_MSG, BACK_RV_MSG, BACK_TOUCH_MSG].join('\n')
        && examples.slice(-9).join('\n') === [POP_MSG, BACK_MSG, POP_VOL_MSG, POP_WEAK_MSG, BACK_VOL_MSG, POP_RV_MSG, BACK_RV_MSG, POP_BB_MSG, BACK_TOUCH_MSG].join('\n'),   // v53's BACK is the last
      examples.filter((m) => /^(POP|BACK) /.test(m)).join(' ¦ '));
    const exRv = examples.slice(-4, -2).map((m) => parseTvMessage(m));   // v50's two (v51's one and v53's one come after them)
    check('v50: …the two new examples read to the right fields: `rvol1` 48210 and `rvol5` 11975 (tv_rv1 / tv_rv5, not rv1), `vol` 27.6, not weak, `pop 1` / `back 1`, every other field as the messages pinned above',
      JSON.stringify(exRv.map((s) => [s?.stage, s?.ticker, s?.vol_x, s?.tv_rv1, s?.tv_rv5, s?.weak])) === '[["pop","MNDR",27.6,48210,11975,false],["back","MNDR",27.6,48210,11975,false]]'
        && JSON.stringify(exRv[0]) === JSON.stringify(parseTvMessage(POP_RV_MSG)) && JSON.stringify(exRv[1]) === JSON.stringify(parseTvMessage(BACK_RV_MSG))
        && exRv[0]?.pop_n === 1 && exRv[0]?.ran_pct === 43.5 && exRv[1]?.back_n === 1 && exRv[1]?.stop === 0.93 && exRv[1]?.since_n === 9
        && exRv.every((s) => s != null && !('rv1' in s) && s.candle_tf === '1' && s.tf === '1' && s.vwap_src === '30s' && s.sma_len === 15),
      JSON.stringify(exRv.map((s) => [s?.stage, s?.ticker, s?.vol_x, s?.tv_rv1, s?.tv_rv5, s?.weak])));
    check('v50: …and every older example reads no RVol (they carry no `rvol1` / `rvol5`)',
      examples.length === 16 && examples.slice(0, -4).every((m) => { const s = parseTvMessage(m); return s != null && s.tv_rv1 === null && s.tv_rv5 === null; }));
    const exVol = examples.slice(-7, -4).map((m) => parseTvMessage(m));
    check('v49: …the three new examples read to the right fields: `vol` 212.4 / 6.2 / 212.4 (the weak one\'s was 5 until the reading was redefined), weak no / yes / no, each number as its own (`pop 1`, `pop 1`, `back 1`)',
      JSON.stringify(exVol.map((s) => [s?.stage, s?.ticker, s?.vol_x, s?.weak])) === '[["pop","RAYA",212.4,false],["pop","RAYA",6.2,true],["back","RAYA",212.4,false]]'
        && exVol[0]?.pop_n === 1 && exVol[0]?.ran_pct === 31.5 && exVol[0]?.price === 0.58 && exVol[0]?.day_gain === 29
        && exVol[1]?.pop_n === 1 && exVol[1]?.ran_pct === 10.5 && exVol[1]?.price === 0.73 && exVol[1]?.day_gain === 120
        && exVol[2]?.back_n === 1 && exVol[2]?.ran_pct === 150.2 && exVol[2]?.price === 0.91 && exVol[2]?.stop === 0.82 && exVol[2]?.since_n === 11
        && exVol[2]?.macd_green === true && exVol[2]?.day_gain === 156 && exVol.every((s) => s?.candle_tf === '1' && s.tf === '1' && s.vwap_src === '30s' && s.sma_len === 15),
      JSON.stringify(exVol.map((s) => [s?.stage, s?.ticker, s?.vol_x, s?.weak])));
    const ex = examples.find((m) => m.startsWith('TURN NIVF '));
    const exSig = ex ? parseTvMessage(ex) : null;
    check('v47: …the TURN example there is the message pinned above, read to every field',
      ex === TURN_MSG && exSig?.stage === 'turn' && exSig.ticker === 'NIVF' && exSig.price === 0.0213 && exSig.stop === 0.0206 && exSig.svwap === 0.0211
        && exSig.spx_pct === 0.9 && exSig.mvwap === 0.023 && exSig.px_pct === -7.4 && exSig.sma_len === 15 && exSig.sma === 0.0207 && exSig.sma_pct === 2.9
        && exSig.fall_pct === 12.3 && exSig.candle_tf === '1' && exSig.turn_n === 1 && exSig.since_n === 3 && exSig.macd_green === true && exSig.day_gain === 25
        && exSig.vwap_src === '30s' && exSig.tf === '1', ex ?? 'no TURN example in the script\'s comments');
  }
  // v48 (operator, 11-26): POP and BACK, section 9 at the end of the script, modelled on the TURN's. It reads the chart's
  // own candles, so it runs where the chart's timeframe is the basis's (its alerts come from the 1m alert) and makes no
  // request. Pinned: the rule's key lines, both messages' pieces and their order, and its inputs, alerts and plots (all
  // last; the counts are checked below).
  {
    for (const part of ['" | ran "', '" | pop "', '" | back "',
      'ppRun    = ppOn and timeframe.in_seconds(ppTf) == chartSec',
      // the basis and the MACD, from the chart's own closes
      'ppB      = ta.sma(close, ppLen)', '[ppMacdLine, ppSignalLine, ppHist] = ta.macd(close, ppFast, ppSlow, ppSig)', 'ppGreen  = ppHist > 0',
      // the run: from a close above the basis after one at or under it (or the day's first candle) to a close under it
      'if ppRun and not na(ppB) and not na(ppB[1])', 'if ppIn and close < ppB', 'else if not ppIn and close > ppB and (close[1] <= ppB[1] or newDay)',
      // how far a high of the run got above the basis, and the POP at ppUp %
      'ppRan := math.max(ppRan, (high / ppB - 1) * 100)', 'if ppRan >= ppUp', 'ppPopBar  := bar_index',
      // the touch, the bounce, the wait's end; the pullback's low starts over at a new high of the run
      // (v53: both ask `not ppTouchOn` first; until v53 they began 'if low <= …' and 'if ppTouched and …'; v55: `not ppTchAny`)
      'if not ppTchAny and low <= ppB * (1 + ppTol / 100)', 'if not ppTchAny and ppTouched and close > open and close > ppB and ppB > ppB[1] and (not ppMacdOn or ppGreen)',
      'else if ppWaitN > 0 and bar_index - ppPopBar >= ppWaitN', 'float ppLowNow = na(ppPbLow) ? low : math.min(ppPbLow, low)',
      'if na(ppTop) or high > ppTop', 'ppPbLow := ppLowNow',
      // what lets either send, the stop a tick under the pullback's low, the day's numbers (v49: a weak one takes none;
      // until v49 the two lines were 'ppPopN    += 1' and 'ppBackN    += 1', unconditional)
      'if inWindow and (not ppGainOn or gainer)', 'ppStop     := ppLowNow - syminfo.mintick', 'ppAge      := bar_index - ppPopBar',
      'if not ppWeak\n                        ppPopN += 1', 'if not ppWeak\n                        ppBackN += 1',
      // the message: one function for both (v49: `| vol` between `| ran` and `| candle`, which v48 wrote on one line:
      // 'msg += " | ran " + str.tostring(ppRan, "#.0") + "% | candle " + ppTf')
      'ppMsg(bool isBack) =>',
      'string msg = (isBack ? "BACK " : "POP ") + syminfo.ticker + " " + str.tostring(close, format.mintick)',
      'msg += " | stop " + str.tostring(ppStop, format.mintick)',
      'msg += " | sma " + str.tostring(ppLen) + " " + str.tostring(ppB, format.mintick) + " (" + pctVs(ppB) + "%)"',
      'msg += " | ran " + str.tostring(ppRan, "#.0") + "%"', 'msg += " | vol " + str.tostring(ppPopVol, "#.#") + "x"', 'msg += " | candle " + ppTf',
      'msg += " | back " + str.tostring(ppBackN) + " | since " + str.tostring(ppAge) + " | green " + (ppGreen ? "1" : "0")',
      'msg += " | pop " + str.tostring(ppPopN)']) {
      check(`v48: script has ${part.replace(/\n\s+/g, ' ⏎ ')}`, pine.includes(part));
    }
    // v49: the volume test's own lines — the reading (the largest volume among the candle and the two before it, against
    // the average of the 20 candles before those three; no volume in those 20 and some now is a surge), the surge on the
    // same ratio, the reading and the weak flag kept at the POP for its BACK, and `| weak` in the message.
    // (As first written, the same day, the reading was the script's v9 one: 'ppSurge  = not na(volAvg20) and (volAvg20 > 0 ?
    // volume / volAvg20 >= ppVolMin : volume > 0)' and 'ppPopVol  := volX', one candle against the 20 before it. Those two
    // lines, volAvg20 and volX, are still the script's, for the PULLBACK's `vol`; the POP section no longer reads them.)
    for (const part of ['ppVolTop  = math.max(volume, nz(volume[1]), nz(volume[2]))', 'ppVolBase = ta.sma(volume, 20)[3]',
      'ppVolX    = ppVolBase > 0 ? ppVolTop / ppVolBase : na',
      'ppSurge   = not na(ppVolBase) and (ppVolBase > 0 ? ppVolTop / ppVolBase >= ppVolMin : ppVolTop > 0)',
      'var float ppPopVol  = na', 'var bool  ppWeak    = false', 'ppPopVol  := ppVolX', 'ppWeak    := ppVolOn and not ppSurge',
      'if not na(ppPopVol)\n        msg += " | vol " + str.tostring(ppPopVol, "#.#") + "x"', 'if ppWeak\n        msg += " | weak"',
      '"POP, low volume (v49)"', '"BACK after a low-volume POP (v49)"', 'text = "pop"', 'text = "bk"',
      // the PULLBACK's reading, as it was
      'volAvg20 = ta.sma(volume, 20)[1]', 'volX     = volAvg20 > 0 ? volume / volAvg20 : na', 'if not na(volX)\n        msg += " | vol " + str.tostring(volX, "#.#") + "x"',
      // what the section's comments say the reading is, and that the flag is the script's (a 9.96 prints as `vol 10x`, weak)
      '//   vol      the largest volume among the POP candle and the two candles before it ÷ the average',
      '//            volume of the 20 candles before those three.',
      '// candles (weak). The flag is the script\'s: `vol` is printed to one decimal, so a 9.96 reads', '// `vol 10x` and is weak.',
      // the minimum's title in the settings names the same three candles and the 20 before them
      '"POP: …the biggest of the POP candle and the two candles before it traded at least this many times the average of the 20 candles before them"']) {
      check(`v49: script has ${part.replace(/\n\s+/g, ' ⏎ ')}`, pine.includes(part));
    }
    const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const popAt = code.indexOf('\nppOn     = input.bool(');
    const tapAt = code.indexOf('\ntpOn      = false');   // v68: TAP switched off as constant after POP's section
    const pop = code.slice(popAt, tapAt);
    // (Until v50 it ended with v49's last plot: '"BACK after a low-volume POP (v49)", shape.labelup, location.belowbar,
    // color.gray, text = "bk", textcolor = color.white, size = size.tiny)'.)
    check('v48 / v49 / v50 / v57: the POP section comes after the TURN\'s mark and (v57) right before TAP\'s section; it ends with (v50) the RVol 5m plot (v49: the weak BACK\'s gray mark; v48: the BACK\'s)',
      popAt > code.indexOf('alert(tnMsg(), alert.freq_once_per_bar_close)') && code.indexOf('alert(tnMsg(), alert.freq_once_per_bar_close)') > 0 && tapAt > popAt   // v58: the TURN's mark is off, its alert is its last line
        && pop.trimEnd().endsWith('\nplot(ppOn ? ppRv5 : na, "RVol 5m, % (v50)", color.gray, display = display.data_window)'));
    check('v48: the run starts over at a close back above the basis and ends, with any wait for a BACK, at a close under it',
      pop.includes('\n    if ppIn and close < ppB\n        ppIn      := false\n        ppWaiting := false\n'
        + '    else if not ppIn and close > ppB and (close[1] <= ppB[1] or newDay)\n        ppIn      := true\n        ppRan     := 0.0\n        ppTop     := na\n'
        + '        ppPbLow   := na\n        ppPopped  := false\n        ppWaiting := false\n'));
    // v49: at the POP the script also keeps the candle's volume reading and whether it failed the volume test, before
    // the filters (so a POP that is not sent still marks its run), and a weak one takes no day's number. Until v49 the
    // block ended '…ppPopBar  := bar_index ⏎ if inWindow and (not ppGainOn or gainer) ⏎ ppPopFire := true ⏎ ppPopN    += 1'.
    // v50: the stock's RVol readings are kept there too, right after the volume reading (until v50 'ppPopVol  := ppVolX'
    // was followed by 'ppWeak    := ppVolOn and not ppSurge').
    check('v48 / v49 / v50: one POP per run — it uses up the run whether or not the filters let it send; (v49) the reading and the weak flag, (v50) the RVol readings, are set there, before the filters; only a sent one that is not weak takes a day\'s number',
      pop.includes('\n        if not ppPopped\n            if ppRan >= ppUp\n                ppPopped  := true\n                ppWaiting := true\n                ppTouched := false\n'
        + '                ppPopBar  := bar_index\n                ppPopVol  := ppVolX\n                ppPopRv1  := ppRv1\n                ppPopRv5  := ppRv5\n'
        + '                ppPopBbW  := ppBbW\n                ppPopBbO  := ppBbO\n'   // v51: the band's two readings, kept there too
        + '                ppPopBody := open > 0 ? (close / open - 1) * 100 : na\n'   // v54: the POP candle's body, kept there too
        + '                ppPopHigh := high\n'   // v56: the POP candle's high, kept there too
        + '                ppWeak    := ppVolOn and not ppSurge\n'
        + '                ppWide    := ppBandMax > 0 and not na(ppBbW) and math.round(ppBbW, 1) > ppBandMax + 1e-9\n'   // v52: the mark's colour flag, set there too
        + '                if inWindow and (not ppGainOn or gainer)\n                    ppPopFire := true\n'
        + '                    if not ppWeak\n                        ppPopN += 1\n'));
    // (Until v49 the block's count line was 'ppBackN    += 1', unconditional.)
    check('v48 / v49: the BACK is judged on a candle after the POP candle (the `else` of "not popped yet"), one per POP, sent on its own candle\'s filters; (v49) one after a weak POP takes no day\'s number',
      pop.includes('\n        else if ppWaiting\n            if not ppTchAny and low <= ppB * (1 + ppTol / 100)\n                ppTouched := true\n'
        + '            if not ppTchAny and ppTouched and close > open and close > ppB and ppB > ppB[1] and (not ppMacdOn or ppGreen)\n                ppWaiting := false\n'
        + '                if inWindow and (not ppGainOn or gainer)\n                    ppBackFire := true\n                    ppStop     := ppLowNow - syminfo.mintick\n'
        + '                    ppAge      := bar_index - ppPopBar\n                    if not ppWeak\n                        ppBackN += 1\n'
        + '            else if ppWaitN > 0 and bar_index - ppPopBar >= ppWaitN\n                ppWaiting := false\n'));
    check('v49: the day\'s numbers go up in those two places alone, the weak flag and the reading are set at the POP alone (a BACK is weak as its POP was, and carries its POP\'s reading), and neither is reset before the next POP sets it',
      (pop.match(/\bppPopN\s*\+=/g) ?? []).length === 1 && (pop.match(/\bppBackN\s*\+=/g) ?? []).length === 2   // v53: the touch's block and the bounce's
        && (pop.match(/\bppWeak\s*:=/g) ?? []).length === 1 && (pop.match(/\bppPopVol\s*:=/g) ?? []).length === 1
        && pop.indexOf('ppWeak    := ppVolOn and not ppSurge') > pop.indexOf('if ppRan >= ppUp')
        && pop.indexOf('ppWeak    := ppVolOn and not ppSurge') < pop.indexOf('else if ppWaiting'));
    // The reading as redefined (v49, the same day): three candles' largest volume against the 20 candles before those
    // three. The four lines stand together, after the section's inputs and before (v50) the RVol block, which comes before
    // the basis. (Until v50 the four were followed by 'ppB      = ta.sma(close, ppLen)'; the v50 block's own check is below.)
    check('v49 / v50: the reading\'s exact definition, four lines in a row — the top of three candles (this one and the two before it, a missing one as 0), the base three candles back (the average of the 20 before those three), their ratio (none when the base is 0 or missing), and the surge on that same ratio — then (v50) the RVol block',
      pop.includes('\nppRun    = ppOn and timeframe.in_seconds(ppTf) == chartSec\n'
        + 'ppVolTop  = math.max(volume, nz(volume[1]), nz(volume[2]))\n'
        + 'ppVolBase = ta.sma(volume, 20)[3]\n'
        + 'ppVolX    = ppVolBase > 0 ? ppVolTop / ppVolBase : na\n'
        + 'ppSurge   = not na(ppVolBase) and (ppVolBase > 0 ? ppVolTop / ppVolBase >= ppVolMin : ppVolTop > 0)\n'
        + 'var ppRvSess = array.new<float>()\n'));
    // the section's code without the comments at the ends of its lines (one names ppVolX beside ppPopVol's declaration)
    const popBare = pop.split('\n').map((l) => l.replace(/\s*\/\/.*$/, '')).join('\n');
    check('v49: …each is declared once and read nowhere else: the top and the base by the reading and the surge alone, the reading by the POP alone (`ppPopVol  := ppVolX`), the surge by the weak flag alone',
      (popBare.match(/^ppVolTop\s*=[^=]/gm) ?? []).length === 1 && (popBare.match(/^ppVolBase\s*=[^=]/gm) ?? []).length === 1
        && (popBare.match(/^ppVolX\s*=[^=]/gm) ?? []).length === 1 && (popBare.match(/^ppSurge\s*=[^=]/gm) ?? []).length === 1
        && (popBare.match(/\bppVolTop\b/g) ?? []).length === 4 && (popBare.match(/\bppVolBase\b/g) ?? []).length === 6
        && (popBare.match(/\bppVolX\b/g) ?? []).length === 2 && popBare.includes('\n                ppPopVol  := ppVolX\n')
        && (popBare.match(/\bppSurge\b/g) ?? []).length === 2 && popBare.includes('ppWeak    := ppVolOn and not ppSurge')
        && popBare.length > 3000 && popBare.length < pop.length,
      `top ${(popBare.match(/\bppVolTop\b/g) ?? []).length} base ${(popBare.match(/\bppVolBase\b/g) ?? []).length} x ${(popBare.match(/\bppVolX\b/g) ?? []).length} surge ${(popBare.match(/\bppSurge\b/g) ?? []).length}`);
    check('v49: …the POP section reads this candle\'s reading (no earlier candle\'s), no longer the PULLBACK\'s one-candle reading (volX, volAvg20), and with the switch off no POP is weak',
      !/\bpp(?:VolX|VolTop|VolBase|Surge)\[/.test(popBare) && !/\bvolX\b|\bvolAvg20\b/.test(popBare)
        && (code.match(/\bvolX\b/g) ?? []).length === 3 && (code.match(/\bvolAvg20\b/g) ?? []).length === 5   // v59: BRK reads volAvg20 at a push's first candle, in two places (3 until then)
        && pop.includes('ppWeak    := ppVolOn and not ppSurge'));
    check('v49: the volume test is declared after its two inputs and before the run\'s code',
      pop.indexOf('\nppVolMin = input.float(') > 0 && pop.indexOf('\nppVolMin = input.float(') < pop.indexOf('\nppVolTop  = ')
        && pop.indexOf('\nppVolTop  = ') < pop.indexOf('\nppSurge   = ')
        && pop.indexOf('\nppSurge   = ') < pop.indexOf('\nif ppRun and not na(ppB) and not na(ppB[1])'));
    // v50 (operator, 11-28: "yes, add rvol to the POP alert", then "just add it, not a setting"): the stock's RVol over 1
    // and 5 minutes, as the dashboard's companion rvol.pine defines it, from the chart's own volume: the last minute (5
    // minutes) against the average regular-hours day of the last 20 counted sessions ÷ 390 (÷ 78), in percent. Kept at the
    // POP for its BACK, sent after `vol`, drawn as two hidden plots, the script's last. No input, no request, no rule.
    for (const part of ['" | rvol1 "', '" | rvol5 "', 'var float ppPopRv1  = na', 'var float ppPopRv5  = na', 'ppPopRv1  := ppRv1', 'ppPopRv5  := ppRv5',
      'if not na(ppPopRv1)\n        msg += " | rvol1 " + str.tostring(math.round(ppPopRv1))', 'if not na(ppPopRv5)\n        msg += " | rvol5 " + str.tostring(math.round(ppPopRv5))',
      '"RVol 1m, % (v50)"', '"RVol 5m, % (v50)"',
      // the section's comments: the two definitions, and that it is a reading only
      '//   RVol 1m = the volume of the last minute  ÷ (the average day\'s volume ÷ 390) × 100',
      '//   RVol 5m = the volume of the last 5 minutes ÷ (the average day\'s volume ÷ 78)  × 100',
      '// A reading only: both messages carry `| rvol1 14250 | rvol5 9800` after `vol` (a BACK carries',
      '// its POP\'s), nothing is decided by it here. No input, no request; two plots, the script\'s last,']) {
      check(`v50: script has ${part.replace(/\n\s+/g, ' ⏎ ')}`, pine.includes(part));
    }
    // v51: the band at the POP, right after the RVol block and right before the basis
    const bbBlock = 'ppBbMid  = ta.sma(close, 20)\n'
      + 'ppBbDev  = ta.stdev(close, 20)\n'
      + 'float ppBbW = ppBbMid[3] > 0 ? 4 * ppBbDev[3] / ppBbMid[3] * 100 : na\n'
      + 'float ppBbO = ppBbMid + 2 * ppBbDev > 0 ? (close / (ppBbMid + 2 * ppBbDev) - 1) * 100 : na\n';
    const rvBlock = 'var ppRvSess = array.new<float>()\n'
      + 'var float ppRvRth  = 0.0\n'
      + 'var int   ppRvDays = 0\n'
      + 'if newDay\n'
      + '    if ppRvDays >= 2 and ppRvRth > 0\n'
      + '        array.push(ppRvSess, ppRvRth)\n'
      + '        if array.size(ppRvSess) > 20\n'
      + '            array.shift(ppRvSess)\n'
      + '    ppRvDays += 1\n'
      + '    ppRvRth := 0.0\n'
      + 'if session.ismarket\n'
      + '    ppRvRth += volume\n'
      + 'float ppRvAdv = array.size(ppRvSess) >= 3 ? array.avg(ppRvSess) : na\n'
      + 'ppRvOk1  = timeframe.isintraday and chartSec <= 60 and 60 % chartSec == 0\n'
      + 'ppRvOk5  = timeframe.isintraday and chartSec <= 300 and 300 % chartSec == 0\n'
      + 'ppRvSum1 = math.sum(volume, ppRvOk1 ? int(60 / chartSec) : 1)\n'
      + 'ppRvSum5 = math.sum(volume, ppRvOk5 ? int(300 / chartSec) : 1)\n'
      + 'float ppRv1 = ppRvOk1 and ppRvAdv > 0 ? ppRvSum1 / (ppRvAdv / 390) * 100 : na\n'
      + 'float ppRv5 = ppRvOk5 and ppRvAdv > 0 ? ppRvSum5 / (ppRvAdv / 78) * 100 : na\n';
    check('v50: the RVol block, line for line — the last 20 counted sessions\' regular-hours volume (the sessions before the second day boundary left out, an empty one not counted), their average with 3 or more, the chart\'s volume over the last 1 and 5 minutes where its timeframe divides them, and the two readings in percent (÷ 390 and ÷ 78 of the average day); right after the volume test, right before the basis',
      popBare.includes('\nppSurge   = not na(ppVolBase) and (ppVolBase > 0 ? ppVolTop / ppVolBase >= ppVolMin : ppVolTop > 0)\n' + rvBlock + bbBlock + 'ppB      = ta.sma(close, ppLen)\n'));   // v51: the band's four lines stand between the two
    const rvHelpers = /\bppRv(?:Sess|Rth|Days|Adv|Ok[15]|Sum[15])\b/;
    check('v50: …its helpers (ppRvSess, ppRvRth, ppRvDays, ppRvAdv, ppRvOk1/5, ppRvSum1/5) are named in that block alone, and it reads no input, makes no request and sends no alert',
      popBare.split('\n').filter((l) => rvHelpers.test(l)).length === rvBlock.split('\n').filter((l) => rvHelpers.test(l)).length
        && rvBlock.split('\n').filter((l) => rvHelpers.test(l)).length === 17 &&!/\bppRv(?:Sess|Rth|Days|Adv|Ok|Sum)/.test(code.slice(0, popAt))
        && !/input\.|request\.|alert\(|ppVolMin|ppVolOn|ppWeak|ppSurge/.test(rvBlock));
    const rvLines = popBare.split('\n').filter((l) => /\bpp(?:Pop)?Rv[15]\b/.test(l)).map((l) => l.trimEnd());
    check('v50: the two readings go nowhere but the POP\'s copy, the message and the two plots: ppRv1 / ppRv5 are kept at the POP and plotted; ppPopRv1 / ppPopRv5 declared once (after the volume reading\'s copy, before the weak flag), set at the POP alone and read by the message alone — nothing is decided on them',
      JSON.stringify(rvLines) === JSON.stringify([
        'float ppRv1 = ppRvOk1 and ppRvAdv > 0 ? ppRvSum1 / (ppRvAdv / 390) * 100 : na',
        'float ppRv5 = ppRvOk5 and ppRvAdv > 0 ? ppRvSum5 / (ppRvAdv / 78) * 100 : na',
        'var float ppPopRv1  = na', 'var float ppPopRv5  = na',
        '                ppPopRv1  := ppRv1', '                ppPopRv5  := ppRv5',
        '    if not na(ppPopRv1)', '        msg += " | rvol1 " + str.tostring(math.round(ppPopRv1))',
        '    if not na(ppPopRv5)', '        msg += " | rvol5 " + str.tostring(math.round(ppPopRv5))',
        'plot(ppOn ? ppRv1 : na, "RVol 1m, % (v50)", color.gray, display = display.data_window)',
        'plot(ppOn ? ppRv5 : na, "RVol 5m, % (v50)", color.gray, display = display.data_window)'])
        && popBare.includes('\nvar float ppPopVol  = na\nvar float ppPopRv1  = na\nvar float ppPopRv5  = na\nvar bool  ppWeak    = false\n')
        && (pop.match(/\bppPopRv1\s*:=/g) ?? []).length === 1 && (pop.match(/\bppPopRv5\s*:=/g) ?? []).length === 1
        && pop.indexOf('ppPopRv1  := ppRv1') > pop.indexOf('if ppRan >= ppUp') && pop.indexOf('ppPopRv5  := ppRv5') < pop.indexOf('else if ppWaiting'),
      rvLines.join(' ¦ '));
    check('v48: the stop\'s low is the lowest low after the candle of the run\'s highest high (a new high starts it over), read with the bounce candle\'s own low in it',
      pop.includes('\n        if na(ppTop) or high > ppTop\n            ppTop   := high\n            ppPbLow := na\n        else\n            ppPbLow := ppLowNow\n')
        && pop.indexOf('float ppLowNow = na(ppPbLow) ? low : math.min(ppPbLow, low)') < pop.indexOf('ppStop     := ppLowNow - syminfo.mintick')
        && pop.indexOf('ppStop     := ppLowNow - syminfo.mintick') < pop.indexOf('if na(ppTop) or high > ppTop'));
    const body = pop.slice(pop.indexOf('ppMsg(bool isBack) =>'), pop.indexOf('\nif ppPopFire'));
    const inOrder = (pieces: string[]) => pieces.every((x, i) => body.indexOf(x) >= 0 && (i === 0 || body.indexOf(pieces[i - 1]) < body.indexOf(x)));
    // v49: `| vol` right after `| ran`, and `| weak` after the day's number (a POP's `pop N`, a BACK's `green N`), before
    // `day high`. (v48's lists had '% | candle "' right after '" | ran "': the two were one line then.)
    // v50: `| rvol1` and `| rvol5` between `| vol` and `| candle` (the lists below had '" | vol "', '" | candle "' side by side).
    const popOrder = ['"POP "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | sma "', '" | ran "', '" | vol "', '" | rvol1 "', '" | rvol5 "', '" | candle "', '" | pop "', '" | weak"',
      '" | day high "', '" | ah "', '" | vwap "', '" | tf "'];
    const backOrder = ['"BACK "', '" | stop "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | sma "', '" | ran "', '" | vol "', '" | rvol1 "', '" | rvol5 "', '" | candle "', '" | back "',
      '" | since "', '" | green "', '" | touched "', '" | weak"', '" | day high "', '" | ah "', '" | vwap "', '" | tf "'];   // v53: `touched` after `green`
    check('v48 / v49 / v50: the POP message\'s pieces come in the order the parser\'s examples have them (the VWAP lines, sma, ran, vol, rvol1, rvol5, candle, pop, weak, day high, ah, vwap, tf)',
      pop.indexOf('ppMsg(bool isBack) =>') > 0 && inOrder(popOrder), popOrder.map((x) => `${x}@${body.indexOf(x)}`).join(' '));
    check('v48 / v49 / v50: the BACK message\'s pieces too (stop, the VWAP lines, sma, ran, vol, rvol1, rvol5, candle, back, since, green, weak, day high, ah, vwap, tf)',
      inOrder(backOrder), backOrder.map((x) => `${x}@${body.indexOf(x)}`).join(' '));
    // (Until v50 this check pinned `| vol` followed directly by '    msg += " | candle " + ppTf'.)
    check('v49 / v50: `| vol` comes right after `| ran`, then (v50) `| rvol1` and `| rvol5` (each a whole number: math.round, no format), then `| candle`, in both messages; each is left out when the script has no reading',
      body.includes('\n    msg += " | ran " + str.tostring(ppRan, "#.0") + "%"\n    if not na(ppPopVol)\n        msg += " | vol " + str.tostring(ppPopVol, "#.#") + "x"\n'
        + '    if not na(ppPopRv1)\n        msg += " | rvol1 " + str.tostring(math.round(ppPopRv1))\n'
        + '    if not na(ppPopRv5)\n        msg += " | rvol5 " + str.tostring(math.round(ppPopRv5))\n'
        + '    if not na(ppPopBbW)\n        msg += " | bbw " + str.tostring(math.round(ppPopBbW, 1))\n'   // v51: then the band's two, one decimal
        + '    if not na(ppPopBbO)\n        msg += " | bbo " + str.tostring(math.round(ppPopBbO, 1))\n'
        + '    if not na(ppPopBody)\n        msg += " | body " + str.tostring(math.round(ppPopBody, 2))\n'   // v54: then the POP candle's body, two decimals
        + '    if not na(ppPopHigh)\n        msg += " | high " + str.tostring(ppPopHigh, format.mintick)\n'   // v56: then the POP candle's high, as a price
        + '    msg += " | candle " + ppTf\n    if isBack\n        msg += " | back "') && (body.match(/" \| vol "/g) ?? []).length === 1
        && (body.match(/" \| rvol1 "/g) ?? []).length === 1 && (body.match(/" \| rvol5 "/g) ?? []).length === 1 && (body.match(/rvol/g) ?? []).length === 2);
    check('v49: `| weak` comes right after `pop N` (a POP) or `green N` (a BACK) and right before `day high`, for a weak POP and the BACK after it alike',
      body.includes('\n    if isBack\n        msg += " | back " + str.tostring(ppBackN) + " | since " + str.tostring(ppAge) + " | green " + (ppGreen ? "1" : "0")\n'
        + '        if not na(ppLevel)\n            msg += " | touched " + str.tostring(ppLevel, format.mintick)\n'   // v53: a BACK at the touch says the level, right after `green`
        + '            if ppTchCl\n                msg += " | at close"\n'   // v55: and one sent at the touch's close says so, right after it
        + '    else\n        msg += " | pop " + str.tostring(ppPopN)\n    if ppWeak\n        msg += " | weak"\n    if not na(dayHighGain)\n        msg += " | day high "')
        && (body.match(/" \| weak"/g) ?? []).length === 1);
    check('v48: the stop, the `back` number, `since` and `green` go into a BACK alone, the `pop` number into a POP alone',
      body.includes('\n    if isBack and not na(ppStop)\n        msg += " | stop "') && body.includes('\n    if isBack\n        msg += " | back "')   // v53: a BACK at the touch has no stop
        && body.includes('\n    else\n        msg += " | pop " + str.tostring(ppPopN)\n') && (body.match(/" \| stop "/g) ?? []).length === 1
        && (body.match(/" \| (?:since|green|back) "/g) ?? []).length === 3 && (body.match(/" \| pop "/g) ?? []).length === 1);
    check('v48: the VWAP lines are left out when they are na, the day high and the after-hours gain too',
      body.includes('if not na(svwap)\n        msg += " | sVWAP "') && body.includes('if not na(mvwap)\n        msg += " | mVWAP "')
        && body.includes('if not na(yvwap)\n        msg += " | yVWAP "') && body.includes('if not na(dayHighGain)\n        msg += " | day high "')
        && body.includes('if not na(ahGain)\n        msg += " | ah "'));
    const ppInputs = pop.split('\n').filter((l) => /^pp\w+\s*=\s*input\./.test(l));
    // v52: a fifteenth, ppBandMax, after v49's two (until v52: fourteen).
    // v53: a sixteenth, ppBackAt, after it (until v53: fifteen).
    check('v48 / v49 / v52 / v53: the POP\'s sixteen inputs (v48\'s twelve, then v49\'s two for the volume test, v52\'s band limit for the mark\'s colour and v53\'s choice of where the BACK fires), every one in its own group',
      ppInputs.length === 16 && ppInputs.every((l) => l.includes('group = "POP and BACK: a pop off the basis and its first pullback (v48)")'))
        && (code.match(/group = "POP and BACK: a pop off the basis and its first pullback \(v48\)"/g) ?? []).length === 16
        && ppInputs.slice(0, 12).every((l) => !/^ppVol/.test(l)) && ppInputs[12].startsWith('ppVolOn  = input.bool(') && ppInputs[13].startsWith('ppVolMin = input.float(')
        && ppInputs[14].startsWith('ppBandMax = input.float(9.6,') && ppInputs[15].startsWith('ppBackAt = input.string("The touch\'s close above the basis",'),
      String(ppInputs.length));
    check('v49: the volume test\'s defaults — on, and a reading of at least 10 (the biggest of the POP candle and the two before it against the average of the 20 before them; 0 allowed: every POP with a reading passes)',
      pop.includes('\nppVolOn  = input.bool(true,') && pop.includes('\nppVolMin = input.float(10.0,')
        && pop.includes('\nppVolMin = input.float(10.0,     "POP: …the biggest of the POP candle and the two candles before it traded at least this many times the average of the 20 candles before them", minval = 0, step = 0.5, group = ')
        && /\nppVolMin = input\.float\(10\.0,[^\n]*minval = 0, step = 0\.5, group = /.test(pop)
        && pop.indexOf('\nppShow   = input.bool(') < pop.indexOf('\nppVolOn  = input.bool(') && pop.indexOf('\nppVolOn  = input.bool(') < pop.indexOf('\nppVolMin = input.float(')
        && pop.indexOf('\nppVolMin = input.float(') < pop.indexOf('\nppRun    = ppOn and'));
    // v68: ppTf defaults to "" (Chart) so Reset settings lands straight on the 1m alert & chart (was "3" in v57–v67).
    check('v48 / v57 / v68: its defaults — on, Chart timeframe (""), basis of 15 closes, a high 10% above it, a low at the basis itself (0%), the bounce within 10 candles, a MACD 12 26 9 that must be green, gainers only',
      pop.startsWith('\nppOn     = input.bool(true,') && pop.includes('\nppTf     = input.timeframe("",') && pop.includes('\nppLen    = input.int(15,')
        && pop.includes('\nppUp     = input.float(10.0,') && pop.includes('\nppTol    = input.float(0.0,') && pop.includes('\nppWaitN  = input.int(10,')
        && pop.includes('\nppMacdOn = input.bool(true,') && pop.includes('\nppFast   = input.int(12,') && pop.includes('\nppSlow   = input.int(26,')
        && pop.includes('\nppSig    = input.int(9,') && pop.includes('\nppGainOn = input.bool(true,') && pop.includes('\nppShow   = input.bool(true,'));
    // v53: the BACK's alert has two forms (until v53: 'if ppBackFire ⏎ alert(ppMsg(true), alert.freq_once_per_bar_close)', two alert() lines).
    check('v48 / v53: the POP\'s alert at the bar\'s close, then the BACK\'s — inside the candle, once, when it fires at the touch, at the bar\'s close when at the bounce — the last alert() before (v57) TAP\'s',
      pop.includes('\nif ppPopFire\n    alert(ppMsg(false), alert.freq_once_per_bar_close)\nif ppBackFire\n    if ppTouchOn\n        alert(ppMsg(true), alert.freq_once_per_bar)\n'
        + '    else\n        alert(ppMsg(true), alert.freq_once_per_bar_close)\n')
        && (pop.match(/^\s*alert\(/gm) ?? []).length === 3
        && code.lastIndexOf('alert(', tapAt) === code.indexOf('alert(ppMsg(true), alert.freq_once_per_bar_close)'));
    check('v48: the day\'s numbers, the run and an open wait are reset at the day\'s start',
      pop.includes('\nif newDay\n    ppPopN    := 0\n    ppBackN   := 0\n    ppIn      := false\n    ppWaiting := false\n'));
    check('v48: POP / BACK make no request (they read the chart\'s own candles)', !pop.includes('request.') && pop.length > 0
      && code.split('\n').filter((l) => /\bpp[A-Z]\w*/.test(l)).every((l) => !l.includes('request.')));
    check('v48: the section keeps to its own names: no code line before it names a pp… variable, and it names none of the TURN\'s (tn…)',
      !/\bpp[A-Z]\w*/.test(code.slice(0, popAt)) && !/\btn[A-Z]\w*/.test(pop));
    // v49: the two marks are drawn for a POP / BACK that is not weak (v48 drew them for every one: `ppShow and ppPopFire`,
    // `ppShow and ppBackFire`), and two gray ones, the script's last plots, for the weak ones.
    check('v48 / v49: its three v48 plots — the basis line (hidden until switched on in Style), the POP\'s mark above the bar, the BACK\'s under it, (v49) each mark for one that is not weak',
      pop.includes('\nplot(ppRun and ppShow ? ppB : na, "POP basis (v48)", color.orange, display = display.none)\n')
        // v52: the mark's colour is a choice of two (until v52: 'location.abovebar, color.yellow, text = "POP"')
        && pop.includes('\nplotshape(ppShow and ppPopFire and not ppWeak, "POP (v48)", shape.labeldown, location.abovebar, ppWide ? color.orange : color.yellow, text = "POP", textcolor = color.black, size = size.small)\n')
        && pop.includes('\nplotshape(ppShow and ppBackFire and not ppWeak, "BACK (v48)", shape.labelup, location.belowbar, color.aqua, text = "BK"'));
    // v50: its two plots follow v49's (until v50 v49's were the section's last, and it had 5 plots in all).
    check('v49 / v50: v49\'s two plots after v48\'s — a weak POP\'s gray mark above the bar ("pop"), then the gray mark of the BACK after it under the bar ("bk"); the four marks\' conditions leave no POP or BACK undrawn or drawn twice — then (v50) the two RVol plots, hidden, the last; 7 plots in the section',
      pop.includes('\nplotshape(ppShow and ppBackFire and not ppWeak, "BACK (v48)", shape.labelup, location.belowbar, color.aqua, text = "BK", textcolor = color.black, size = size.small)\n'
        + 'plotshape(ppShow and ppPopFire and ppWeak, "POP, low volume (v49)", shape.labeldown, location.abovebar, color.gray, text = "pop", textcolor = color.white, size = size.tiny)\n'
        + 'plotshape(ppShow and ppBackFire and ppWeak, "BACK after a low-volume POP (v49)", shape.labelup, location.belowbar, color.gray, text = "bk", textcolor = color.white, size = size.tiny)\n'
        + 'plot(ppOn ? ppRv1 : na, "RVol 1m, % (v50)", color.gray, display = display.data_window)\n'
        + 'plot(ppOn ? ppRv5 : na, "RVol 5m, % (v50)", color.gray, display = display.data_window)')
        && (pop.match(/^plotshape\(ppShow and pp(?:Pop|Back)Fire and (?:not )?ppWeak, /gm) ?? []).length === 4
        && (pop.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 7 && (pop.match(/^plot\(ppOn \? ppRv[15] : na, /gm) ?? []).length === 2);
    // The two examples in the script's comments, read by the parser to every field
    const exPop = parseTvMessage(pine.split('\n').find((l) => /^\/\/\s+POP SVRE /.test(l))?.replace(/^\/\/\s+/, '').trim() ?? '');
    const exBack = parseTvMessage(pine.split('\n').find((l) => /^\/\/\s+BACK SVRE /.test(l))?.replace(/^\/\/\s+/, '').trim() ?? '');
    check('v48: the POP example in the script\'s comments reads to every field',
      exPop?.stage === 'pop' && exPop.ticker === 'SVRE' && exPop.price === 1.85 && exPop.stop === null && exPop.svwap === 1.62 && exPop.spx_pct === 14.2
        && exPop.mvwap === 1.4 && exPop.px_pct === 32.1 && exPop.sma_len === 15 && exPop.sma === 1.66 && exPop.sma_pct === 11.4 && exPop.ran_pct === 12.6
        && exPop.candle_tf === '1' && exPop.pop_n === 1 && exPop.back_n === null && exPop.day_gain === 38 && exPop.vwap_src === '30s' && exPop.tf === '1',
      JSON.stringify(exPop));
    check('v48: the BACK example there too',
      exBack?.stage === 'back' && exBack.ticker === 'SVRE' && exBack.price === 1.92 && exBack.stop === 1.84 && exBack.svwap === 1.7 && exBack.spx_pct === 12.9
        && exBack.mvwap === 1.41 && exBack.px_pct === 36.2 && exBack.sma_len === 15 && exBack.sma === 1.88 && exBack.sma_pct === 2.1 && exBack.ran_pct === 18.4
        && exBack.candle_tf === '1' && exBack.back_n === 1 && exBack.pop_n === null && exBack.since_n === 6 && exBack.macd_green === true && exBack.day_gain === 45
        && exBack.vwap_src === '30s' && exBack.tf === '1', JSON.stringify(exBack));
  }
  check('v44–v68: 21 alert() lines — three PULLBACK, the VB and its RETEST, four EMA / BOUNCE, two band crosses, (v47) the TURN, (v48) the POP and the BACK, (v53) the BACK\'s second form, at the touch, (v57) the TAP, (v59) the BRK, (v60) its LINE, (v64) the JUMP, (v65) the PULL and (v68) the 2T',
    (pine.match(/^\s*alert\(/gm) ?? []).length === 21, String((pine.match(/^\s*alert\(/gm) ?? []).length));
  // v28: the VB break (LEVEL / BREAK) is gone; the new inputs went last (after vbShow).
  // v59: `text = "BRK"` left this list: it was the VB break's mark until v28 and is the new BRK setup's mark since v59
  // (one plot, in section 11); the VB's own names and message pieces are still gone.
  for (const gone of ['"LEVEL"', '"BREAK"', 'vbLvMsg', '" | level "', '" | break "']) {
    check(`v28: script no longer has ${gone}`, !pine.includes(gone));
  }
  check('v28 / v59: the one mark with text = "BRK" is the v59 setup\'s, in the script\'s last section',
    (pine.match(/text = "BRK"/g) ?? []).length === 1 && pine.indexOf('text = "BRK"') > pine.indexOf('// ── 11) BRK (v59) ──'));
  const at = (x: string) => pine.indexOf(x);
  // v43 (2026-11-18): on a 30s chart, a timeframe's bars first requested after a request.security_lower_tf() call load only
  // as deep as 100,000 30s bars would reach (833 hourly bars, 34 daily ones), and every later request for that timeframe shares
  // what the first one loaded. v28 put its 30s-bar request above the year line's hourly one, so from 10-29 to v42 the 30s
  // alert's year line started months late (LXEO 11-18: 3.64 against 4.79). Found and reproduced through TradingView's MCP
  // (docs/vwap-setup.md §19). The hourly anchors must stay the script's first request; the VB's hourly request shares them.
  {
    const code = pine.split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l));
    const firstReq = code.findIndex((l) => /request\.[a-z_]+\(/.test(l));
    const firstLower = code.findIndex((l) => l.includes('request.security_lower_tf('));
    check('v43: the hourly anchors (the year\'s and the month\'s sums) are the script\'s first request, above every lower-timeframe request',
      firstReq >= 0 && code[firstReq].includes('"60", anchorsBefore()') && firstReq < firstLower,
      firstReq >= 0 ? `line ${firstReq + 1}: ${code[firstReq].slice(0, 90)}` : 'no request found');
    const hourly = code.filter((l) => l.includes('request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", '));
    check('v43: the VB asks for the same hourly bars (same ticker and timeframe), so it shares the fully loaded ones',
      hourly.length === 2 && hourly.some((l) => l.includes('vbAnchors()')), String(hourly.length));
    const plainAfter = code.slice(firstLower).filter((l) => /request\.security\(/.test(l))
      .map((l) => (l.includes('session.extended), "60", ') ? '"60"' : /request\.security\((?:rsSym|syminfo\.tickerid),\s*([^,]+),/.exec(l)?.[1]?.trim()));
    check('v43: every other plain request after it is for the hourly bars or a short-lookback timeframe (the EMA\'s; v44: the RSI\'s and the MACD\'s are gone; v45 / v46: a basis line\'s 20 closes)',
      plainAfter.join(', ') === '"60", emTf, pbBsUpper ? pbBsTf : timeframe.period, bbBsUpper ? bbBsTf : timeframe.period', plainAfter.join(', '));
    // v44: with the RSI's, the MACD's and the basis's requests gone, six were left; v45's and v46's basis lines add two each, last
    const reqs = code.filter((l) => /request\.[a-z_]+\(/.test(l));
    const want = ['request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", anchorsBefore()',
      'request.security_lower_tf(syminfo.tickerid, need30 ? "30S" : timeframe.period, [hlc3 * volume, volume])',
      'request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", vbAnchors()',
      'request.security_lower_tf(syminfo.tickerid, vbLower ? vbTf : timeframe.period, vbView())',
      'request.security(rsSym, emTf, ta.ema(close, emLen)[1]',
      'request.security_lower_tf(syminfo.tickerid, emBbLower ? vbTf : timeframe.period, emBand(vbBbTf))',
      'request.security_lower_tf(syminfo.tickerid, pbBsLower ? pbBsTf : timeframe.period, ta.sma(close, pbBsLen))',
      'request.security(syminfo.tickerid, pbBsUpper ? pbBsTf : timeframe.period, ta.sma(close, pbBsLen))',
      'request.security_lower_tf(syminfo.tickerid, bbBsLower ? bbBsTf : timeframe.period, ta.sma(close, bbBsLen))',
      'request.security(syminfo.tickerid, bbBsUpper ? bbBsTf : timeframe.period, ta.sma(close, bbBsLen))',
      // v57: TAP's candles from inside the chart's (a lower-timeframe request with a short lookback, so it goes last)
      'request.security_lower_tf(syminfo.tickerid, tpRun ? tpTf : timeframe.period, [time, open, high, low, close, volume])'];
    check('v44 / v45 / v46 / v57: the script\'s eleven requests, in order: the hourly anchors, the 30s bars, the VB\'s hourly anchors, the VB\'s view, the EMA, the EMA\'s band, the pullback basis\'s two, the band cross basis\'s two, (v57) TAP\'s candles (v47\'s TURN, v48\'s POP / BACK, v49\'s volume test and v50\'s RVol add none)',
      reqs.length === want.length && want.every((w, i) => reqs[i].includes(w)), reqs.map((l) => l.trim().slice(0, 70)).join(' ¦ '));
  }
  check('v28: the new inputs come after the last v27 one', at('vbShow     = ') > 0 && at('vbShow     = ') < at('vwSrc      = input.string')
    && at('vwSrc      = input.string') < at('vbRtNear   = ') && at('vbRtNear   = ') < at('vbRtWait   = '));
  check('v28: the retest switches sit in the VB break\'s old places (same order around them)',
    at('vbYear     = ') < at('vbRtOn     = ') && at('vbRtOn     = ') < at('vbRtCancel = ')
      && at('vbRtCancel = ') < at('vbTf       = '));
  check('v35: the EMA inputs come after the last v31 one (the RSI\'s and the DIP\'s, between them until v44, are gone), in order',
    at('mvSrc      = input.string') > 0 && at('mvSrc      = input.string') < at('emOn      = ')
    && at('emOn      = ') < at('emTf      = ') && at('emTf      = ') < at('emLen     = ')
    && at('emLen     = ') < at('emSession = ') && at('emSession = ') < at('emGainOn  = ')
    && at('emGainOn  = ') < at('emShow    = '));
  check('v36: the four EMA filter inputs come after the v35 ones, in order', at('emShow    = ') < at('emFilterOn = ')
    && at('emFilterOn = ') < at('emMinUnder = ') && at('emMinUnder = ') < at('emMaxFlips = ')
    && at('emMaxFlips = ') < at('emFromHour = '));
  check('v37: the five EMA bounce inputs come after the filter ones, in order', at('emFromHour = ') < at('emBncOn   = ')
    && at('emBncOn   = ') < at('emBncFrom = ') && at('emBncFrom = ') < at('emBncWait = ')
    && at('emBncWait = ') < at('emBncTolE = ') && at('emBncTolE = ') < at('emBncTolV = '));
  check('v40 / v41 / v45 / v46 / v47 / v48 / v49: their inputs come last, in order — emSrc, bbMidOn, the pullback basis line\'s three, the band cross basis line\'s three, the TURN\'s thirteen, the POP\'s twelve, then (v49) the volume test\'s two, nothing after (v44: the MACD\'s six before them and the basis\'s three after them are gone) — the first two before the EMA section\'s code that reads them',
    at('emBncTolV = ') > 0 && at('emBncTolV = ') < at('emSrc   = ') && at('emSrc   = ') < at('bbMidOn = ')
    && at('bbMidOn = ') < at('emPrevE = request.security')
    && at('bbMidOn = ') < at('pbBsOn  = ') && at('pbBsOn  = ') < at('pbBsTf  = ') && at('pbBsTf  = ') < at('pbBsLen = ')
    && at('pbBsLen = ') < at('bbBsOn  = ') && at('bbBsOn  = ') < at('bbBsTf  = ') && at('bbBsTf  = ') < at('bbBsLen = ')
    && at('bbBsLen = ') < at('tnOn      = ') && at('tnOn      = ') < at('tnTf      = ')
    && at('tnTf      = ') < at('tnLen     = ') && at('tnLen     = ') < at('tnFallMin = ')
    && at('tnFallMin = ') < at('tnLowBars = ') && at('tnLowBars = ') < at('tnTol     = ')
    && at('tnTol     = ') < at('tnWaitN   = ') && at('tnWaitN   = ') < at('tnMacdOn  = ')
    && at('tnMacdOn  = ') < at('tnFast    = ') && at('tnFast    = ') < at('tnSlow    = ')
    && at('tnSlow    = ') < at('tnSig     = ') && at('tnSig     = ') < at('tnGainOn  = ')
    && at('tnGainOn  = ') < at('tnShow    = ')
    && at('tnShow    = ') < at('ppOn     = input.bool') && at('ppOn     = input.bool') < at('ppTf     = input.timeframe')
    && at('ppTf     = input.timeframe') < at('ppLen    = input.int') && at('ppLen    = input.int') < at('ppUp     = input.float')
    && at('ppUp     = input.float') < at('ppTol    = input.float') && at('ppTol    = input.float') < at('ppWaitN  = input.int')
    && at('ppWaitN  = input.int') < at('ppMacdOn = input.bool') && at('ppMacdOn = input.bool') < at('ppFast   = input.int')
    && at('ppFast   = input.int') < at('ppSlow   = input.int') && at('ppSlow   = input.int') < at('ppSig    = input.int')
    && at('ppSig    = input.int') < at('ppGainOn = input.bool') && at('ppGainOn = input.bool') < at('ppShow   = input.bool')
    // v49: two more after ppShow (until v49 nothing came after it, and the script had 85)
    && at('ppShow   = input.bool') < at('ppVolOn  = input.bool') && at('ppVolOn  = input.bool') < at('ppVolMin = input.float')
    // v52: one more after ppVolMin, the band limit (until v52 nothing came after ppVolMin, two after ppShow, and the script had 87)
    && at('ppVolMin = input.float') < at('ppBandMax = input.float')
    // v53: one more after ppBandMax, where the BACK fires
    && at('ppBandMax = input.float') < at('ppBackAt = input.string')
    // v68–v72: TAP, BRK/LINE, JUMP are constants (hidden); PULL (15) then 2T (20: 16 v68 + 2 v70 + 1 v71 + 1 v72 last) follow ppBackAt (57 inputs in all)
    && at('ppBackAt = input.string') < at('plOn       = input.bool') && at('plOn       = input.bool') < at('plLen      = input.int')
    && at('plLen      = input.int') < at('plMult     = input.float') && at('plMult     = input.float') < at('plNear     = input.float')
    && at('plNear     = input.float') < at('plMinPx    = input.float') && at('plMinPx    = input.float') < at('plMinUsd5  = input.float')
    && at('plMinUsd5  = input.float') < at('plSlopeMin = input.float') && at('plSlopeMin = input.float') < at('plMaxDrop  = input.float')
    && at('plMaxDrop  = input.float') < at('plVwapOn   = input.bool') && at('plVwapOn   = input.bool') < at('plGainMin  = input.float')
    && at('plGainMin  = input.float') < at('plLateOn   = input.bool') && at('plLateOn   = input.bool') < at('plGainOn   = input.bool')
    && at('plGainOn   = input.bool') < at('plShow     = input.bool')
    && at('plShow     = input.bool') < at('plMaxOffHod = input.float') && at('plMaxOffHod = input.float') < at('plMaxPulls  = input.int')
    && at('plMaxPulls  = input.int') < at('t2On        = input.bool') && at('t2On        = input.bool') < at('t2Show      = input.bool')
    && at('t2Show      = input.bool') < at('t2FromHour  = input.int') && at('t2FromHour  = input.int') < at('t2SlopeMax   = input.float')
    && at('t2SlopeMax   = input.float') < at('t2C1SlopeMin = input.float') && at('t2C1SlopeMin = input.float') < at('t2HandOn    = input.bool')
    && (pine.slice(at('ppBackAt = input.string') + 'ppBackAt = input.string'.length).match(/input\.(bool|int|float|string|timeframe|session|source)\(/g) ?? []).length === 35
    && (pine.slice(at('plMaxPulls  = input.int') + 'plMaxPulls  = input.int'.length).match(/input\.(bool|int|float|string|timeframe|session|source)\(/g) ?? []).length === 20
    && (pine.slice(at('t2HandOn    = input.bool') + 't2HandOn    = input.bool'.length).match(/input\.(bool|int|float|string|timeframe|session|source)\(/g) ?? []).length === 0
    && (pine.match(/input\.(bool|int|float|string|timeframe|session|source)\(/g) ?? []).length === 57,
    String((pine.match(/input\.(bool|int|float|string|timeframe|session|source)\(/g) ?? []).length));
  // New plots go last (TradingView keeps a plot's style by position too)
  check('v40–v68: active plots order — POP\'s 7, then PULL\'s 2, then (v68) 2T\'s 2 last (TAP/BRK/LINE/JUMP plots commented `// v68 (off):`)',
    at('"BACK (v48)"') < at('"POP, low volume (v49)"') && at('"POP, low volume (v49)"') < at('"BACK after a low-volume POP (v49)"')
    && at('"BACK after a low-volume POP (v49)"') < at('"RVol 1m, % (v50)"') && at('"RVol 1m, % (v50)"') < at('"RVol 5m, % (v50)"')
    && at('"RVol 5m, % (v50)"') < at('"PULL (v65)"') && at('"PULL (v65)"') < at('"PULL, weak (v65)"')
    && at('"PULL, weak (v65)"') < at('"2T (v68)"') && at('"2T (v68)"') < at('"2T, weak (v68)"')
    && (pine.slice(at('"RVol 5m, % (v50)"')).match(/^\s*(plot|plotshape|plotchar|bgcolor|fill)\(/gm) ?? []).length === 4
    && (pine.slice(at('"PULL, weak (v65)"')).match(/^\s*(plot|plotshape|plotchar|bgcolor|fill)\(/gm) ?? []).length === 2
    && !/^\s*(plot|plotshape|plotchar|bgcolor|fill)\(/m.test(pine.slice(at('"2T, weak (v68)"'))));
  {
    const titles = pine.split('\n').filter((l) => /^\s*(plot|plotshape|plotchar|bgcolor|fill)\(/.test(l)).map((l) => /"([^"]*)"/.exec(l)?.[1] ?? '?');
    check('v58–v68: 11 active plots in Style tab — POP\'s 7, PULL\'s 2, and (v68) 2T\'s 2 (TAP\'s 5, BRK/LINE\'s 5, JUMP\'s 2 commented `// v68 (off):`)',
      JSON.stringify(titles) === JSON.stringify(['POP basis (v48)', 'POP (v48)', 'BACK (v48)', 'POP, low volume (v49)', 'BACK after a low-volume POP (v49)', 'RVol 1m, % (v50)', 'RVol 5m, % (v50)',
        'PULL (v65)', 'PULL, weak (v65)',
        '2T (v68)', '2T, weak (v68)']) && new Set(titles).size === titles.length
        && pine.split('\n').filter((l) => l.startsWith('// v68 (off): ')).length === 12,
      `${titles.length}: ${titles.join(' ¦ ')}`);
    const off = pine.split('\n').filter((l) => l.startsWith('// v58 (off): ')).map((l) => l.slice('// v58 (off): '.length));
    check('v58: …and 35 commented out, whole statements, in their old order: the three VWAP lines, the PULLBACK\'s four marks, the VB\'s band and five marks, the EMA cross\'s eighteen (its line, marks, VWAP lines, the bounce\'s and the band\'s), the two basis lines, the TURN\'s two; none of them a POP\'s or a TAP\'s',
      JSON.stringify(off.map((l) => /, "([^"]+)"/.exec(l)?.[1] ?? '?')) === JSON.stringify(['mVWAP', 'sVWAP', 'yVWAP', 'Pullback', 'Pullback (past the cap)', 'Broken', 'Held',
        'BB upper (VWAP + BB cross)', 'VWAP + BB cross (session)', 'VWAP + BB cross (month, v22)', 'VWAP + BB cross (year, v22)', 'VB retest (v28)', 'VB retest, late close (v31)',
        'EMA (EMA cross, v35)', 'EMA cross (v35)', 'EMA cross, late close (v35)', 'sVWAP (EMA cross, v35)', 'mVWAP (EMA cross, v35)', 'yVWAP (EMA cross, v35)',
        'EMA cross, filtered (v36)', 'EMA cross, filtered, late close (v36)', 'EMA bounce (v37)', 'EMA bounce, late close (v37)', 'EMA bounce, filtered (v37)',
        'EMA bounce, filtered, late close (v37)', 'BB upper (EMA cross, v40)', 'BB upper cross over VWAP (v40)', 'BB upper cross, late close (v40)',
        'BB upper cross, filtered (v40)', 'BB upper cross, filtered, late close (v40)', 'BB middle (EMA cross, v41)', 'Pullback basis (v45)', 'Band cross basis (v46)',
        'TURN basis (v47)', 'TURN (v47)'])
        && off.every((l) => /^(?:plot|plotshape)\(.*\)$/.test(l) && !/\bpp[A-Z]|\btp[A-Z]/.test(l)),
      `${off.length}: ${off.map((l) => /, "([^"]+)"/.exec(l)?.[1] ?? '?').join(' ¦ ')}`);
  }
  check('v36 / v37: the gray "filtered" marks, then the four bounce marks, in order',
    at('"yVWAP (EMA cross, v35)"') > 0 && at('"yVWAP (EMA cross, v35)"') < at('"EMA cross, filtered (v36)"')
    && at('"EMA cross, filtered (v36)"') < at('"EMA cross, filtered, late close (v36)"')
    && at('"EMA cross, filtered, late close (v36)"') < at('"EMA bounce (v37)"') && at('"EMA bounce (v37)"') < at('"EMA bounce, late close (v37)"')
    && at('"EMA bounce, late close (v37)"') < at('"EMA bounce, filtered (v37)"') && at('"EMA bounce, filtered (v37)"') < at('"EMA bounce, filtered, late close (v37)"'));
  check('v38: the script has no "| level" (v25–v27\'s LEVEL field, which the parser no longer reads)', !pine.includes('" | level "'));
  // v37: on one sample the bounce of an earlier cross is judged before the cross (which re-arms), and read before the arm resets it
  check('v37: the bounce step, then the cross, then the arm — late and on time', at('bool emB1 = emBncOn') > 0
    && at('bool emB1 = emBncOn') < at('bool emX1 = emSession and emS.crossUp') && at('bool emX1 = emSession and emS.crossUp') < at('emS.arm(not emG1)')
    && at('emS.arm(not emG1)') < at('bool emB4 = emBncOn') && at('bool emB4 = emBncOn') < at('bool emX4 = emSession and emS.crossUp')
    && at('bool emX4 = emSession and emS.crossUp') < at('emS.arm(not emG4)')
    && at('emBLStop := emBLo1 - syminfo.mintick') < at('bool emX1 = emSession and emS.crossUp'));
  check('v37: the candle\'s open and low are tracked before the samples use them', at('if na(emT[1]) or emT != emT[1]') > 0
    && at('if na(emT[1]) or emT != emT[1]') < at('if emLateS') && at('emCOp := emCO') < at('emCO  := open'));
  // v35: the late sample first, then the anchors' restarts, then this bar's own close
  check('v35: late sample, then the day\'s restart, then the on-time sample', at('if emLateS') > 0 && at('if emLateS') < at('emS.restart(emHS)')
    && at('emS.restart(emHS)') < at('if emEnd and (na(emDone) or emDone != emT)'));
  // v33: one RSI — the second RSI and its "also require" switch are gone (and since v44 the RSI itself)
  for (const gone of ['rsTfB', 'rsNeedB', 'rsSB', 'rsMaB', '"RSI: the second', 'also require the second']) check(`v33: script no longer has ${gone}`, !pine.includes(gone));
  // v27 removed RECLAIM and the BB breakout: none of their messages or inputs are left.
  // (v42 brought a `" | basis "` back for the basis cross's line in an EMA message; v44 removed it again — the v44 list above.)
  for (const gone of ['"FORMING"', '"READY"', '"GO"', '"TOUCH"', '"BREAKOUT"', '"TRIGGERED"', '" | path "', '" | via "',
    '" | trigger "', '" | run30 +"', '" | early +"', 'rcOn', 'boOn', 'reclaimConds', 'alertcondition(']) {
    check(`v27: script no longer has ${gone}`, !pine.includes(gone));
  }
}

console.log('TAP: a touch of a VWAP line from below, then the turn up off the Bollinger middle (v57, 2026-12-04)');
{
  const TAP_MSG = 'TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | mVWAP 1.26 (+15.1%) | yVWAP 1.6 (-9.4%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle 1 | tap 1 | since 3 | day high +52% | tf 3';
  const TAP_WEAK_MSG = 'TAP GDHG 0.82 | sVWAP 0.85 (-3.5%) | mVWAP 0.86 (-4.7%) | line session+month | mid 0.81 (+1.2%) | drop 3.0% | gain +12.4% | usd 6.1K | candle 1 | tap 0 | since 2 | weak | day high +31% | tf 3';
  const POP_EX = 'POP MNDR 0.84 | sVWAP 0.62 (+35.5%) | sma 15 0.59 (+42.4%) | ran 43.5% | vol 27.6x | rvol1 48210 | rvol5 11975 | candle 3 | pop 1 | day high +44% | vwap 30s | tf 3';
  const t = parseTvMessage(TAP_MSG);
  const w = parseTvMessage(TAP_WEAK_MSG);
  check('v57: a TAP message reads to every field — the price, TAP\'s three lines and the price against each, the line touched, the Bollinger middle, the fall, the day\'s gain, the dollars a minute, its candles, the day\'s number, the candles after the touch, the day high, `tf 3`',
    t?.stage === 'tap' && t.ticker === 'EVRL' && t.price === 1.45 && t.svwap === 1.5 && t.spx_pct === -3.3 && t.mvwap === 1.26 && t.px_pct === 15.1
      && t.yvwap === 1.6 && t.ypx_pct === -9.4 && t.line === 'session' && t.bb_mid === 1.43 && t.bb_mid_pct === 1.4 && t.drop_pct === 4.1
      && t.gain_pct === 45 && t.usd_k === 35.2 && t.candle_tf === '1' && t.tap_n === 1 && t.since_n === 3 && t.weak === false && t.day_gain === 52
      && t.ah_gain === null && t.tf === '3', JSON.stringify(t));
  check('v57: …it has no stop and no `vwap` piece, and reads none of another setup\'s pieces (no touch count, no band, no basis, no EMA, no POP or BACK number, no volume reading)',
    t?.stop === null && t.vwap_src === null && t.touch === null && t.fails === null && t.peak_pct === null && t.upper === null && t.bb_tf === null
      && t.sma === null && t.sma_len === null && t.ema === null && t.pop_n === null && t.back_n === null && t.turn_n === null && t.cross_n === null
      && t.vol_x === null && t.run_pct === null && t.tv_rv1 === null && t.touched === null && t.pop_high === null && t.body_pct === null, JSON.stringify(t));
  check('v57: a weak TAP — `| weak` after `since N`, the lines named together, no year line, `tap 0` (the count so far)',
    w?.stage === 'tap' && w.ticker === 'GDHG' && w.price === 0.82 && w.weak === true && w.tap_n === 0 && w.line === 'session+month' && w.yvwap === null
      && w.svwap === 0.85 && w.mvwap === 0.86 && w.bb_mid === 0.81 && w.drop_pct === 3 && w.gain_pct === 12.4 && w.usd_k === 6.1 && w.since_n === 2
      && w.day_gain === 31 && isWeak(w) && !isWeak(t!), JSON.stringify(w));
  check('v57: the pieces are TAP\'s alone and are read after a "|" only: no other setup\'s message gives a drop, a gain, dollars or a TAP number ("day high" is not a gain, "upper" not a gain either, a ticker named TAP or USD is not a number)',
    [POP_EX, 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | tf 1',
      'CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S',
      'POP TAP 45.2 | sVWAP 44 (+2.7%) | sma 15 41 (+10.2%) | ran 10.4% | candle 3 | pop 2 | day high +12% | vwap 30s | tf 3',
      'BACK USD 1.92 | stop 1.84 | sVWAP 1.7 (+12.9%) | sma 15 1.88 (+2.1%) | ran 18.4% | candle 1 | back 1 | since 6 | green 1 | day high +45% | vwap 30s | tf 1']
      .every((m) => { const x = parseTvMessage(m); return x != null && x.drop_pct === null && x.gain_pct === null && x.usd_k === null && x.tap_n === null; })
      && parseTvMessage('TAP TAP 45.2 | line year | drop 2.0% | candle 1 | tap 2 | since 4 | tf 3')?.ticker === 'TAP'
      && parseTvMessage('TAP TAP 45.2 | line year | drop 2.0% | candle 1 | tap 2 | since 4 | tf 3')?.tap_n === 2
      && parseTvMessage('TAP TAP 45.2 | line year | drop 2.0% | candle 1 | tap 2 | since 4 | tf 3')?.line === 'year');
  check('v57: a gain under zero, whole dollars and a small fall read as sent; a piece that is not a plain number is no reading',
    parseTvMessage(TAP_MSG.replace('gain +45.0%', 'gain -3.2%'))?.gain_pct === -3.2 && parseTvMessage(TAP_MSG.replace('usd 35.2K', 'usd 120K'))?.usd_k === 120
      && parseTvMessage(TAP_MSG.replace('drop 4.1%', 'drop .5%'))?.drop_pct === 0.5 && parseTvMessage(TAP_MSG.replace('usd 35.2K', 'usd 35.2'))?.usd_k === null
      && parseTvMessage(TAP_MSG.replace('tap 1', 'tap one'))?.tap_n === null && parseTvMessage(TAP_MSG.replace('drop 4.1%', 'drop 4.1'))?.drop_pct === null
      && parseTvMessage(TAP_MSG.replace(' | gain +45.0%', ''))?.gain_pct === null && parseTvMessage(TAP_MSG.replace(' | usd 35.2K', ''))?.usd_k === null);
  const js = parseTvMessage({ stage: 'tap', ticker: 'EVRL', price: 1.45, svwap: 1.5, spx_pct: -3.3, line: 'session', mid: 1.43, bb_mid_pct: 1.4, drop: 4.1, gain: 45, usd: 35.2,
    candle: '1', tap: 1, since: 3, tf: '3' });
  const jsLong = parseTvMessage({ stage: 'TAP', ticker: 'NASDAQ:EVRL', drop_pct: 4.1, gain_pct: 45, usd_k: 35.2, tap_n: 2, bb_mid: 1.43, weak: true });
  check('v57: a JSON body reads the same fields, by the message\'s short names or the signal\'s own',
    js?.stage === 'tap' && js.price === 1.45 && js.line === 'session' && js.bb_mid === 1.43 && js.bb_mid_pct === 1.4 && js.drop_pct === 4.1 && js.gain_pct === 45
      && js.usd_k === 35.2 && js.candle_tf === '1' && js.tap_n === 1 && js.since_n === 3 && js.weak === false && js.tf === '3'
      && jsLong?.stage === 'tap' && jsLong.ticker === 'EVRL' && jsLong.drop_pct === 4.1 && jsLong.gain_pct === 45 && jsLong.usd_k === 35.2 && jsLong.tap_n === 2
      && jsLong.bb_mid === 1.43 && jsLong.weak === true, `${JSON.stringify(js)} / ${JSON.stringify(jsLong)}`);

  // The stage lists and the ⚙ switch
  check('v57: the stage lists — twelve stages, eleven in the menu with TAP after BACK and before BROKEN / HELD; on by default; label TAP; its own switch; a stage that may be weak; none of the other setups\' families',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.tap === 'TAP' && TV_STAGE_ORDER.length === 18   // SQZ: 19/18
      && TV_STAGE_ORDER.indexOf('tap') === TV_STAGE_ORDER.indexOf('back') + 1 && TV_STAGE_ORDER.indexOf('line') === TV_STAGE_ORDER.indexOf('tap') + 1
      && DEFAULT_ANNOUNCED.includes('tap') && !TV_SETUP.quiet_stages.includes('tap') && stageSwitch('tap') === 'tap' && new TvSetupGate().announces('tap')
      && WEAK_STAGES.has('tap') && !EMA_STAGES.has('tap') && !LINE_CROSS_STAGES.has('tap') && !VB_STAGES.has('tap') && !PULLBACK_STAGES.has('tap')
      && !BASIS_STAGES.has('tap') && !POP_STAGES.has('tap') && emaLineStage({ stage: 'tap', bb_tf: '45S' }) === 'tap' && !emaByBand(t!));
  check('v57: a list saved before v57 gives TAP its default, on, whatever the other switches say; one that knows it keeps it as saved',
    JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'broken', 'held'], announced: ['pop'] })) === '["pop","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'broken', 'held'], announced: [] })) === '["tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop', 'back']))) === '["pop","back"]' && JSON.stringify(readStoredStages(storedStages(['tap']))) === '["tap"]'
      && storedStages([]).known.includes('tap') && JSON.stringify(parseStageList(['held', 'TAP', 'pop'])) === '["pop","tap","held"]');

  // The gate
  const T = 1_800_000_000;
  const strong = t!;
  check('v57: a TAP that is not weak is announced on our Momentum list and off it, with the ⚙ rule "Momentum list only" ticked or not, whatever its day high',
    new TvSetupGate().admit(strong, T, false, true) === 'notify' && new TvSetupGate().admit(strong, T, false, false) === 'notify'
      && new TvSetupGate().admit({ ...strong, day_gain: 5 }, T, false, false) === 'notify'
      && (() => { const k = new TvSetupGate(); k.setEmaMomentumOnly(false); return k.admit(strong, T, false, false) === 'notify'; })()
      && !popFreeOfList(strong));
  check('v57: a weak TAP is quiet, on the list or off it, whatever its number; it is never past the cap and does not stand in a strong one\'s way',
    new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(w!) && !pastCap({ ...w!, tap_n: 9 })
      && (() => { const k = new TvSetupGate(); return k.admit({ ...strong, weak: true, tap_n: 0 }, T, false, true) === 'quiet' && k.admit(strong, T + 5, false, true) === 'notify'; })());
  check('v57: the day\'s cap is on `tap N` (TV_SETUP.tp_cap, 3): the fourth TAP of a ticker is quiet; no number is no cap',
    TV_SETUP.tp_cap === 3 && !pastCap(strong) && !pastCap({ ...strong, tap_n: 3 }) && pastCap({ ...strong, tap_n: 4 }) && !pastCap({ ...strong, tap_n: null })
      && new TvSetupGate().admit({ ...strong, tap_n: 3 }, T, false, false) === 'notify' && new TvSetupGate().admit({ ...strong, tap_n: 4 }, T, false, true) === 'quiet');
  check('v57: the same TAP delivered again within 20 s is dropped; the next one of the ticker a minute later is a new event; another line or ticker is its own',
    (() => {
      const k = new TvSetupGate();
      return k.admit(strong, T, false, false) === 'notify' && k.admit(strong, T + 5, false, false) === 'drop'
        && k.admit({ ...strong, tap_n: 2 }, T + 65, false, false) === 'notify' && k.admit({ ...strong, line: 'month' }, T + 66, false, false) === 'notify'
        && k.admit({ ...strong, ticker: 'INV' }, T + 66, false, false) === 'notify';
    })());
  check('v57: its ⚙ switch off → quiet, and nothing else changes; on again → announced',
    (() => {
      const k = new TvSetupGate();
      k.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'tap'));
      const off = k.admit(strong, T, false, true) === 'quiet' && !k.announces('tap') && k.announces('pop');
      k.setAnnounced(['tap']);
      return off && k.admit({ ...strong, tap_n: 2 }, T + 60, false, false) === 'notify' && k.announces('tap');
    })());
  check('v57: a POP\'s, a TURN\'s and a PULLBACK\'s rules are as they were: an off-list POP under the volume floor is still quiet, a TURN off the list too',
    new TvSetupGate().admit(parseTvMessage(POP_EX.replace('vol 27.6x', 'vol 6.2x'))!, T, false, false) === 'quiet'
      && new TvSetupGate().admit(parseTvMessage(POP_EX)!, T, false, false) === 'notify'
      && new TvSetupGate().admit(parseTvMessage('TURN NIVF 0.0213 | stop 0.0206 | sVWAP 0.0211 (+0.9%) | sma 15 0.0207 (+2.9%) | fall 12.3% | candle 1 | turn 1 | since 3 | green 1 | day high +25% | vwap 30s | tf 1')!, T, false, false) === 'quiet');

  // The fields a row and a live alert carry
  check('v57: tapFields — the candles\' timeframe, the Bollinger middle and the price against it, the fall, the day\'s gain, the dollars a minute, the number, the candles after the touch and `weak`; nothing on another stage; the other setups\' fields give a TAP nothing',
    JSON.stringify(tapFields(strong)) === JSON.stringify({ candle_tf: '1', bb_mid: 1.43, bb_mid_pct: 1.4, drop_pct: 4.1, gain_pct: 45, usd_k: 35.2, tap_n: 1, since_n: 3, weak: false })
      && tapFields(w!).weak === true && tapFields(w!).tap_n === 0 && JSON.stringify(tapFields(parseTvMessage(POP_EX)!)) === '{}'
      && JSON.stringify(popFields(strong)) === '{}' && JSON.stringify(popBandFields(strong)) === '{}' && JSON.stringify(turnFields(strong)) === '{}'
      && JSON.stringify(emaFields(strong)) === '{}' && JSON.stringify(vbFields(strong)) === '{}');
  const stored = storedSetupFields({ stage: 'tap', line: 'session', ...tapFields(strong) });
  check('v57: a stored TAP row gives a reloaded page the same fields (GET /api/screener/alerts, storedSetupFields)',
    stored.candle_tf === '1' && stored.bb_mid === 1.43 && stored.bb_mid_pct === 1.4 && stored.drop_pct === 4.1 && stored.gain_pct === 45 && stored.usd_k === 35.2
      && stored.tap_n === 1 && stored.since_n === 3 && stored.weak === false && storedStage({ stage: 'tap' }) === 'tap', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:EVRL', null);
  const onList = formatTvSetupAlert(strong, 'NASDAQ:EVRL', { change_pct: 47.5, grade: 'A', float_m: 3.2 });
  const month = formatTvSetupAlert({ ...strong, line: 'month+year' }, 'NASDAQ:EVRL', null);
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:GDHG', null);
  check('v57: the Telegram text — the head, what happened in words (the line, the fall, the candles), the day\'s number, the candles after the touch, the day\'s gain and the dollars, then the line touched first, the other lines and the Bollinger middle; no stop',
    html.split('\n')[0] === '📐 👆 <b>TAP</b>  <b>EVRL</b>  $1.45'
      && html.includes('<i>climbed to the session VWAP, touched it without closing over it, fell back 4.1% toward the Bollinger middle and turned up (1m candles)</i>')
      && html.includes('\ntap 1 today (first) · 3 candles after the touch · up +45.0% on the day · $35K a minute before the touch\n')
      && html.includes('\nsVWAP $1.50 (-3.3%) · mVWAP $1.26 (+15.1%) · yVWAP $1.60 (-9.4%) · BB middle $1.43 (+1.4%)\n')
      && html.includes('<i>not on our Momentum list</i>') && html.includes('day high +52% · tf 3')
      && html.includes('https://www.tradingview.com/chart/?symbol=NASDAQ%3AEVRL')
      && !html.includes('null') && !html.includes('undefined') && !/stop|weak|basis|POP|EMA/.test(html), html);
  check('v57: …on the Momentum list it has the ⭐ and the list\'s line; a TAP on the month and year lines names both and puts them first; a weak one (never announced) says it is not counted and why',
    onList.startsWith('⭐ 📐 👆 <b>TAP</b>') && onList.includes('⭐ <b>on Momentum</b> · grade A · now +47.5% · float 3.2M')
      && month.includes('climbed to the month + year VWAP,') && month.includes('\nmVWAP $1.26 (+15.1%) · yVWAP $1.60 (-9.4%) · sVWAP $1.50 (-3.3%) · BB middle')
      && weakHtml.includes('not counted (0 TAPs today so far)') && weakHtml.includes('filtered as a weak stock (not up enough on the day, or too little traded)')
      && weakHtml.includes('climbed to the session + month VWAP,') && weakHtml.includes('$6.1K a minute before the touch') && !weakHtml.includes('yVWAP'),
    `${onList}\n---\n${month}\n---\n${weakHtml}`);

  // The poller, the phone's slug, the alert's type
  const hereTap = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(hereTap, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(hereTap, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(hereTap, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v57: the poller puts tapFields on the live alert and on the row, logs a TAP in its own words, and lets an announced one buzz off the list; the phone has a `tv_tap` slug; the alert\'s type carries the fields',
    (pollerSrc.match(/\.\.\.tapFields\(sig\),/g) ?? []).length === 2 && pollerSrc.includes("} else if (sig.stage === 'tap') {\n      console.log(`[tv-setup] TAP ${sig.ticker}")
      && pollerSrc.includes("(why === 'weak' ? ' · quiet (the script calls the stock weak)'")
      && pollerSrc.includes("const silent = outcome || (row == null && TV_SETUP.offscreen_silent && !popFreeOfList(sig) && sig.stage !== 'tap' && !BRK_STAGES.has(sig.stage) && sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));")   // v65: PULL; 2026-12-29: >= 1h swing SQZ
      && telegramSrc.includes("\n  | 'tv_tap' ") && !alertDisabled('tv_tap')
      && ['drop_pct', 'gain_pct', 'usd_k', 'tap_n', 'bb_mid', 'bb_mid_pct'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(oppSrc)));

  // The script (v68: TAP switched off & hidden as constants + commented plots)
  const pine = readFileSync(resolve(hereTap, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const tap = code.slice(code.indexOf('\ntpOn      = false'), code.indexOf('\nbrOn      = false'));
  const examples = pine.split('\n').map((l) => /^\/\/\s+(TAP [A-Z]+ [0-9.]+ \|.*)$/.exec(l)?.[1].trim()).filter((x): x is string => x != null);
  check('v57: the two TAP examples in the script\'s comments are the messages pinned above, and the parser reads them to the same signals',
    examples.join('\n') === [TAP_MSG, TAP_WEAK_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([t, w]), examples.join(' ¦ '));
  check('v57 / v68: TAP\'s section (10) is switched off as constants (`tpOn = false`, `tpShow = false`), code preserved, plots commented `// v68 (off):`',
    tap.length > 3000 && tap.trimEnd().endsWith('alert(tpMsg(), alert.freq_once_per_bar)')
      && tap.split('\n').filter((l) => /^tp\w+\s*=\s*input\./.test(l)).length === 0
      && !/\btp[A-Z]\w*/.test(code.slice(0, code.indexOf('\ntpOn      = false'))) && !/\bpp[A-Z]\w*/.test(tap) && !/\btn[A-Z]\w*/.test(tap));
  check('v57 / v58 / v68: TAP constants preserve v58 defaults while switched off',
    tap.startsWith('\ntpOn      = false') && tap.includes('\ntpTf      = "1"') && tap.includes('\ntpSession = true')
      && tap.includes('\ntpMonth   = true') && tap.includes('\ntpYear    = true') && tap.includes('\ntpEst     = 30')
      && tap.includes('\ntpFlat    = 2.0') && tap.includes('\ntpTouch   = 0.5') && tap.includes('\ntpPause   = 8')
      && tap.includes('\ntpNear    = 2.0') && tap.includes('\ntpDipMin  = 1.5') && tap.includes('\ntpDipMax  = 20.0')
      && tap.includes('\ntpGainMin = 20.0') && tap.includes('\ntpUsdMin  = 20.0') && tap.includes('\ntpGainOn  = true')
      && tap.includes('\ntpShow    = false'));
  check('v57: it runs on a chart that is a whole multiple of its timeframe, reads its candles from inside the chart\'s, and steps only through the finished ones',
    tap.includes('\ntpSec = timeframe.in_seconds(tpTf)\ntpRun = tpOn and timeframe.isintraday and chartSec >= tpSec and chartSec % tpSec == 0\n'
      + '[tpT, tpO, tpH, tpL, tpC, tpV] = request.security_lower_tf(syminfo.tickerid, tpRun ? tpTf : timeframe.period, [time, open, high, low, close, volume])\n')
      && (tap.match(/request\./g) ?? []).length === 1
      && tap.includes('            if not (barstate.isconfirmed or i < tpSz - 1)\n                break\n') && !/\btimenow\b/.test(tap) && !/\bvarip\b/.test(code));
  check('v57: the touch — the line stood over the last candles of the day and moved little, a high within the tolerance and no more than 1% over, a close under it, inside 04:00–16:00 New York',
    tap.includes('        if nh >= tpEst and array.get(tpUnd, k) >= tpEst and not na(prev) and inHours\n            float ref = array.get(hist, nh - tpEst)\n'
      + '            if not na(ref) and h >= prev * (1 - tpTouch / 100) and h <= prev * 1.01 and c < prev and math.abs(prev / ref - 1) * 100 <= tpFlat\n')
      && tap.includes('            bool  inHours = mins >= 240 and mins < 960\n')
      && tap.includes('    array.set(tpUnd, k, not na(ln) and c < ln ? array.get(tpUnd, k) + 1 : 0)\n    array.push(hist, ln)\n    if array.size(hist) > tpEst\n        array.shift(hist)\n'));
  check('v57: the pause and the TAP — through the line (from the second candle), a close over it or under the middle, or too deep a fall ends it; the first green candle from the second on, the fall deep enough and a low near the middle, is the TAP; at most tpPause candles',
    tap.includes('            over := (h >= prev * 1.002 and cnt >= 2) or c > ln or c < mid or dip > tpDipMax\n')
      && tap.includes('            if l <= mid * (1 + tpNear / 100)\n                array.set(tpNr, k, true)\n'
        + '            if not array.get(tpDone, k) and cnt >= 2 and c > o and dip >= tpDipMin and array.get(tpNr, k)\n')
      && tap.includes('            if cnt >= tpPause\n                array.set(tpPh, k, 0)\n')
      && tap.includes('        float lowK = math.min(array.get(tpLow, k), l)\n        float dip  = (array.get(tpTop, k) / lowK - 1) * 100\n'));
  check('v57: its lines are its own — today\'s sums of its candles, alone for the session line and added to the hourly sums of the days before for the month and the year line; the middle is the mean of the last 20 closes; a new day starts the sums, the count and the pause over',
    tap.includes('            tpDayPV += (h + l + c) / 3 * v\n            tpDayV  += v\n            float lnS = tpDayV > 0 ? tpDayPV / tpDayV : na\n'
      + '            float lnM = na(mPrevV) or mPrevV + tpDayV <= 0 ? na : (mPrevPV + tpDayPV) / (mPrevV + tpDayV)\n'
      + '            float lnY = na(yPrevV) or yPrevV + tpDayV <= 0 ? na : (yPrevPV + tpDayPV) / (yPrevV + tpDayV)\n')
      && tap.includes('            float mid = array.size(tpCl) == 20 ? array.avg(tpCl) : na\n')
      && tap.includes('\nif newDay\n    tpN     := 0\n    tpDayPV := 0.0\n    tpDayV  := 0.0\n    array.clear(tpHS)\n    array.clear(tpHM)\n    array.clear(tpHY)\n    array.fill(tpUnd, 0)\n    array.fill(tpPh, 0)\n'));
  check('v57: one alert a chart candle, behind the alert window and the gainer filter; weak = under the day\'s gain or the dollars a minute (or a minute missing); a weak one takes no number',
    tap.includes('            if (fS or fM or fY) and not tpFire and inWindow and (not tpGainOn or gainer)\n')
      && tap.includes('                tpUp    := prevDayClose > 0 ? (c / prevDayClose - 1) * 100 : na\n')
      && tap.includes('                tpWeak  := (tpGainMin > 0 and not (tpUp >= tpGainMin)) or (tpUsdMin > 0 and (not (tpUsdK >= tpUsdMin) or array.get(tpThin, kk)))\n'
        + '                if not tpWeak\n                    tpN += 1\n')
      && tap.includes('            bool  thin = array.size(tpTmR) < 10 or t - array.get(tpTmR, 0) > 9 * tpSec * 1000\n'));
  const body = tap.slice(tap.indexOf('tpMsg() =>'), tap.indexOf('\nif tpFire'));
  const order = ['"TAP "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | line "', '" | mid "', '" | drop "', '" | gain "', '" | usd "', '" | candle "', '" | tap "',
    '" | since "', '" | weak"', '" | day high "', '" | ah "', '" | tf "'];
  check('v57: the message\'s pieces come in the order of the example (the three lines, line, mid, drop, gain, usd, candle, tap, since, weak, day high, ah, tf), with no stop and no `vwap` piece; the lines, the middle, the gain and the dollars are left out when the script has no reading',
    tap.indexOf('tpMsg() =>') > 0 && order.every((x, i) => body.indexOf(x) >= 0 && (i === 0 || body.indexOf(order[i - 1]) < body.indexOf(x)))
      && !body.includes('" | stop "') && !body.includes('" | vwap "')
      && body.includes('if not na(tpLnS)\n        msg += " | sVWAP "') && body.includes('if not na(tpLnM)\n        msg += " | mVWAP "')
      && body.includes('if not na(tpLnY)\n        msg += " | yVWAP "') && body.includes('if not na(tpMid)\n        msg += " | mid "')
      && body.includes('if not na(tpUp)\n        msg += " | gain "') && body.includes('if not na(tpUsdK)\n        msg += " | usd "')
      && (pine.match(/" \| drop "/g) ?? []).length === 1 && (pine.match(/" \| gain "/g) ?? []).length === 5 && (pine.match(/" \| usd "/g) ?? []).length === 1   // `gain`: TAP, BRK, JUMP, PULL and (v68) 2T
      && (pine.match(/" \| tap "/g) ?? []).length === 1,
    order.map((x) => `${x}@${body.indexOf(x)}`).join(' '));
  check('v57 / v68: TAP alert sits before BRK/LINE, JUMP, PULL and (v68) 2T alerts; 2T is last',
    tap.includes('\nif tpFire\n    alert(tpMsg(), alert.freq_once_per_bar)\n') && (tap.match(/^\s*alert\(/gm) ?? []).length === 1
      && code.lastIndexOf('alert(') === code.indexOf('alert(t2Msg(), alert.freq_once_per_bar)')
      && code.lastIndexOf('alert(', code.lastIndexOf('alert(') - 1) === code.indexOf('alert(plMsg(), alert.freq_once_per_bar)')
      && code.lastIndexOf('alert(', code.indexOf('alert(plMsg(), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(jpMsg(), alert.freq_once_per_bar_close)')
      && code.lastIndexOf('alert(', code.indexOf('alert(jpMsg(), alert.freq_once_per_bar_close)') - 1) === code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)')
      && code.lastIndexOf('alert(', code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(brMsg(false), alert.freq_once_per_bar)')
      && code.lastIndexOf('alert(', code.indexOf('alert(brMsg(false), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(tpMsg(), alert.freq_once_per_bar)'));
  check('v57 / v68: TAP\'s five plots are commented out (`// v68 (off):`)',
    pine.includes('\n// v68 (off): plot(tpOn and tpSession ? svwap : na, "sVWAP (TAP, v57)", color.purple)\n// v68 (off): plot(tpOn and tpMonth ? mvwap : na, "mVWAP (TAP, v57)", color.yellow)\n'
      + '// v68 (off): plot(tpOn and tpYear ? yvwap : na, "yVWAP (TAP, v57)", color.blue)\n'
      + '// v68 (off): plotshape(tpShow and tpFire and not tpWeak, "TAP (v57)", shape.labelup, location.belowbar, color.lime, text = "TAP", textcolor = color.black, size = size.small)\n')
      && (tap.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 0);
}

// BRK (script v59, 2026-12-06): through the Bollinger upper band, back to its basis, then over the push's high. The
// operator's pattern of 12-05 (3-minute charts of TWG) with their word of 12-06 on what does not count (SXTP: "their
// first move by bb upper row is too weak"). One stage, `brk`, shown as BREAKOUT; an alert for the eyes, like the TAP.
console.log('BRK: through the Bollinger upper band, back to its basis, then over the push\'s high (v59, 2026-12-06)');
{
  const BRK_MSG = 'BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | mVWAP 1.5 (+28.7%) | yVWAP 2.4 (-19.6%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle 3 | brk 1 | day high +131% | vwap 30s | tf 3';
  const BRK_WEAK_MSG = 'BRK SXTP 3.47 | sVWAP 3.44 (+0.9%) | top 3.46 | push 1.2% | pvol 2.1x | pull 0.9% | bars 4 | off vwap | gain +3.0% | candle 3 | brk 0 | weak | day high +12% | vwap 30s | tf 3';
  const POP_EX = 'POP SVRE 2.3 | sVWAP 1.7 (+35.3%) | mVWAP 1.41 (+63.1%) | sma 15 1.95 (+17.9%) | ran 18.4% | vol 27.6x | candle 1 | pop 1 | day high +45% | vwap 30s | tf 1';
  const TAP_EX = 'TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | mVWAP 1.26 (+15.1%) | yVWAP 1.6 (-9.4%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle 1 | tap 1 | since 3 | day high +52% | tf 3';
  const b = parseTvMessage(BRK_MSG);
  const w = parseTvMessage(BRK_WEAK_MSG);
  check('v59: a BRK message reads to every field — the price, the three lines and the price against each, the level, the push\'s size and volume, the pullback (how deep, how long, down to what), the day\'s gain, its candles, the day\'s number, the day high, `vwap 30s`, `tf 3`',
    b?.stage === 'brk' && b.ticker === 'TWG' && b.price === 1.93 && b.svwap === 1.71 && b.spx_pct === 12.9 && b.mvwap === 1.5 && b.px_pct === 28.7
      && b.yvwap === 2.4 && b.ypx_pct === -19.6 && b.brk_top === 1.9 && b.push_pct === 20.3 && b.push_vol_x === 11.5 && b.pull_pct === 14.2 && b.base_n === 31
      && b.pull_to === 'basis' && b.gain_pct === 127 && b.candle_tf === '3' && b.brk_n === 1 && b.weak === false && b.day_gain === 131 && b.ah_gain === null
      && b.vwap_src === '30s' && b.tf === '3', JSON.stringify(b));
  check('v59: …it has no stop and reads none of another setup\'s pieces (no line named, no touch count, no band cross, no EMA, no POP / BACK / TAP number, no POP volume: `pvol` is not `vol`)',
    b?.stop === null && b.line === null && b.touch === null && b.fails === null && b.peak_pct === null && b.upper === null && b.bb_tf === null && b.bb_mid === null
      && b.sma === null && b.sma_len === null && b.ema === null && b.pop_n === null && b.back_n === null && b.turn_n === null && b.cross_n === null && b.tap_n === null
      && b.vol_x === null && b.run_pct === null && b.tv_rv1 === null && b.touched === null && b.pop_high === null && b.body_pct === null && b.drop_pct === null
      && b.usd_k === null && b.since_n === null && b.bounce_from === null, JSON.stringify(b));
  check('v59: a weak BRK — `| weak` after `brk N`, `brk 0` (the count so far), the pullback down to the VWAP, no month or year line',
    w?.stage === 'brk' && w.ticker === 'SXTP' && w.price === 3.47 && w.weak === true && w.brk_n === 0 && w.pull_to === 'vwap' && w.mvwap === null && w.yvwap === null
      && w.svwap === 3.44 && w.brk_top === 3.46 && w.push_pct === 1.2 && w.push_vol_x === 2.1 && w.pull_pct === 0.9 && w.base_n === 4 && w.gain_pct === 3
      && w.day_gain === 12 && isWeak(w) && !isWeak(b!) && WEAK_STAGES.has('brk'), JSON.stringify(w));
  check('v59: the pieces are BRK\'s alone and are read after a "|" only: no other setup\'s message gives a level, a push, a pullback or a BRK number (a PULLBACK is not a `pull`, a POP\'s `vol` not a `pvol`); a ticker named BRK or TOP is not a number; `off part` and a small price read as sent; a word that is not one of the three is no reading',
    [POP_EX, TAP_EX, 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | tf 1',
      'CROSS AIXI 2.61 | sVWAP 2.47 (+5.7%) | upper 2.58 (+1.2%) | open 2.5 | candle 5 | bb 2 | cross 1 | day high +25% | vol 1.8x | tf 30S',
      'POP TOP 45.2 | sVWAP 44 (+2.7%) | sma 15 41 (+10.2%) | ran 10.4% | candle 3 | pop 2 | day high +12% | vwap 30s | tf 3']
      .every((m) => { const x = parseTvMessage(m); return x != null && x.brk_top === null && x.push_pct === null && x.push_vol_x === null && x.pull_pct === null && x.base_n === null && x.pull_to === null && x.brk_n === null; })
      && parseTvMessage('BRK BRK 45.2 | top 45 | bars 12 | off part | candle 3 | brk 2 | tf 3')?.ticker === 'BRK'
      && parseTvMessage('BRK BRK 45.2 | top 45 | bars 12 | off part | candle 3 | brk 2 | tf 3')?.brk_n === 2
      && parseTvMessage('BRK BRK 45.2 | top 45 | bars 12 | off part | candle 3 | brk 2 | tf 3')?.pull_to === 'part'
      && parseTvMessage(BRK_MSG.replace('top 1.9', 'top 0.0213'))?.brk_top === 0.0213 && parseTvMessage(BRK_MSG.replace('off basis', 'off ema'))?.pull_to === null
      && parseTvMessage(BRK_MSG.replace('gain +127.0%', 'gain -3.2%'))?.gain_pct === -3.2 && parseTvMessage(BRK_MSG.replace('pvol 11.5x', 'pvol 11.5'))?.push_vol_x === null
      && parseTvMessage('BREAK TWG 1.93 | top 1.9 | tf 3') === null && parseTvMessage('BREAKOUT TWG 1.93 | top 1.9 | tf 3') === null);
  check('v59: a JSON body gives the same signal, by the signal\'s names or the message\'s short ones',
    (() => {
      const long = parseTvMessage(JSON.stringify({ stage: 'brk', ticker: 'TWG', price: 1.93, brk_top: 1.9, push_pct: 20.3, push_vol_x: 11.5, pull_pct: 14.2, base_n: 31, pull_to: 'basis', gain_pct: 127, candle_tf: '3', brk_n: 1, tf: '3' }));
      const short = parseTvMessage(JSON.stringify({ stage: 'BRK', ticker: 'TWG', price: 1.93, top: 1.9, push: 20.3, pvol: 11.5, pull: 14.2, bars: 31, off: 'basis', gain: 127, candle: '3', brk: 1, tf: '3' }));
      const pick = (x: TvSetupSignal | null) => x && [x.stage, x.brk_top, x.push_pct, x.push_vol_x, x.pull_pct, x.base_n, x.pull_to, x.gain_pct, x.brk_n];
      return JSON.stringify(pick(long)) === JSON.stringify(['brk', 1.9, 20.3, 11.5, 14.2, 31, 'basis', 127, 1]) && JSON.stringify(pick(short)) === JSON.stringify(pick(long));
    })());

  // The stage lists and the ⚙ switch
  check('v59: the stage lists — thirteen stages, twelve in the menu with BRK after TAP and before BROKEN / HELD; on by default; label BREAKOUT; its own switch; a stage that may be weak; none of the other setups\' families',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.brk === 'BREAKOUT' && TV_STAGE_ORDER.length === 18   // SQZ: 19/18
      && TV_STAGE_ORDER.indexOf('brk') === TV_STAGE_ORDER.indexOf('line') + 1 && TV_STAGE_ORDER.indexOf('jump') === TV_STAGE_ORDER.indexOf('brk') + 1
      && TV_STAGE_ORDER.indexOf('pull') === TV_STAGE_ORDER.indexOf('jump') + 1 && TV_STAGE_ORDER.indexOf('t2') === TV_STAGE_ORDER.indexOf('pull') + 1 && TV_STAGE_ORDER.indexOf('t2h') === TV_STAGE_ORDER.indexOf('t2') + 1 && TV_STAGE_ORDER.indexOf('sqz') === TV_STAGE_ORDER.indexOf('t2h') + 1 && TV_STAGE_ORDER.indexOf('broken') === TV_STAGE_ORDER.indexOf('sqz') + 1
      && DEFAULT_ANNOUNCED.includes('brk') && !TV_SETUP.quiet_stages.includes('brk') && stageSwitch('brk') === 'brk' && new TvSetupGate().announces('brk')
      && WEAK_STAGES.has('brk') && !EMA_STAGES.has('brk') && !LINE_CROSS_STAGES.has('brk') && !VB_STAGES.has('brk') && !PULLBACK_STAGES.has('brk')
      && !BASIS_STAGES.has('brk') && !POP_STAGES.has('brk') && emaLineStage({ stage: 'brk', bb_tf: '45S' }) === 'brk' && !emaByBand(b!));
  check('v59: a list saved before v59 gives BRK its default, on, whatever the other switches say (the operator\'s: it knew TAP); one that knows it keeps it as saved; a saved "break" or "breakout" is still dropped',
    JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'broken', 'held'], announced: ['pop', 'tap'] })) === '["pop","tap","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'broken', 'held'], announced: [] })) === '["line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop', 'tap']))) === '["pop","tap"]' && JSON.stringify(readStoredStages(storedStages(['brk']))) === '["brk"]'
      && storedStages([]).known.includes('brk') && JSON.stringify(parseStageList(['held', 'BRK', 'break', 'breakout', 'pop'])) === '["pop","brk","held"]');

  // The gate
  const T = 1_800_000_000;
  const strong = b!;
  check('v59: a BRK that is not weak is announced on our Momentum list and off it (the script\'s tests are its filter; the ⚙ rule "Momentum list only" plays no part)',
    new TvSetupGate().admit(strong, T, false, true) === 'notify' && new TvSetupGate().admit(strong, T, false, false) === 'notify'
      && (() => { const k = new TvSetupGate(); k.setEmaMomentumOnly(true); return k.admit(strong, T, false, false) === 'notify'; })()
      && new TvSetupGate().admit({ ...strong, day_gain: 1 }, T, false, false) === 'notify');
  check('v59: a weak one is quiet on the list and off it, is never past the cap, and takes nothing from the next strong one',
    new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(w!) && !pastCap({ ...w!, brk_n: 9 })
      && (() => { const k = new TvSetupGate(); return k.admit({ ...strong, weak: true, brk_n: 0 }, T, false, true) === 'quiet' && k.admit(strong, T + 5, false, true) === 'notify'; })());
  check('v59: the day\'s cap is on `brk N` (TV_SETUP.br_cap, 3): the fourth BRK of a ticker is quiet; no number is no cap',
    TV_SETUP.br_cap === 3 && !pastCap(strong) && !pastCap({ ...strong, brk_n: 3 }) && pastCap({ ...strong, brk_n: 4 }) && !pastCap({ ...strong, brk_n: null })
      && new TvSetupGate().admit({ ...strong, brk_n: 3 }, T, false, false) === 'notify' && new TvSetupGate().admit({ ...strong, brk_n: 4 }, T, false, true) === 'quiet');
  check('v59: the same BRK delivered again within 20 s is dropped; the next one of the ticker a few minutes later is a new event; another ticker is its own; a TAP of the same ticker and second is not its copy',
    (() => {
      const k = new TvSetupGate();
      return k.admit(strong, T, false, false) === 'notify' && k.admit(strong, T + 5, false, false) === 'drop'
        && k.admit({ ...strong, brk_n: 2 }, T + 185, false, false) === 'notify' && k.admit({ ...strong, ticker: 'INV' }, T + 186, false, false) === 'notify'
        && k.admit({ ...parseTvMessage(TAP_EX)!, ticker: 'TWG' }, T + 186, false, false) === 'notify';
    })());
  check('v59: its ⚙ switch off → quiet, and nothing else changes (a TAP is still announced); on again → announced',
    (() => {
      const k = new TvSetupGate();
      k.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'brk'));
      const off = k.admit(strong, T, false, true) === 'quiet' && !k.announces('brk') && k.announces('tap') && k.admit(parseTvMessage(TAP_EX)!, T, false, false) === 'notify';
      k.setAnnounced(['brk']);
      return off && k.admit({ ...strong, brk_n: 2 }, T + 200, false, false) === 'notify' && k.announces('brk') && !k.announces('tap');
    })());

  // The fields a row and a live alert carry
  check('v59: brkFields — the candles\' timeframe, the level, the push\'s size and volume, the pullback, the day\'s gain, the number and `weak`; nothing on another stage; the other setups\' fields give a BRK nothing',
    JSON.stringify(brkFields(strong)) === JSON.stringify({ candle_tf: '3', brk_top: 1.9, push_pct: 20.3, push_vol_x: 11.5, pull_pct: 14.2, base_n: 31, pull_to: 'basis', gain_pct: 127, brk_n: 1, weak: false })
      && brkFields(w!).weak === true && brkFields(w!).brk_n === 0 && brkFields(w!).pull_to === 'vwap' && JSON.stringify(brkFields(parseTvMessage(POP_EX)!)) === '{}'
      && JSON.stringify(brkFields(parseTvMessage(TAP_EX)!)) === '{}' && JSON.stringify(tapFields(strong)) === '{}'
      && JSON.stringify(popFields(strong)) === '{}' && JSON.stringify(popBandFields(strong)) === '{}' && JSON.stringify(turnFields(strong)) === '{}'
      && JSON.stringify(emaFields(strong)) === '{}' && JSON.stringify(vbFields(strong)) === '{}');
  const stored = storedSetupFields({ stage: 'brk', ...brkFields(strong) });
  check('v59: a stored BRK row gives a reloaded page the same fields (GET /api/screener/alerts, storedSetupFields)',
    stored.candle_tf === '3' && stored.brk_top === 1.9 && stored.push_pct === 20.3 && stored.push_vol_x === 11.5 && stored.pull_pct === 14.2 && stored.base_n === 31
      && stored.pull_to === 'basis' && stored.gain_pct === 127 && stored.brk_n === 1 && stored.weak === false && storedStage({ stage: 'brk' }) === 'brk', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:TWG', null);
  const onList = formatTvSetupAlert(strong, 'NASDAQ:TWG', { change_pct: 118.2, grade: 'A+', float_m: 2.4 });
  const viaVwap = formatTvSetupAlert({ ...strong, pull_to: 'vwap', base_n: 1 }, 'NASDAQ:TWG', null);
  const part = formatTvSetupAlert({ ...strong, pull_to: 'part' }, 'NASDAQ:TWG', null);
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:SXTP', null);
  check('v59: the Telegram text — the head, what happened in words (the push\'s size and volume, the pullback, the level, the candles), the day\'s number, the level over the pullback\'s low and the day\'s gain, then the VWAP lines; no stop',
    html.split('\n')[0] === '📐 🚀 <b>BREAKOUT</b>  <b>TWG</b>  $1.93'
      && html.includes('<i>pushed through the Bollinger upper band (+20.3% on 11.5x volume), pulled back to its basis for 31 candles and broke the push\'s high $1.90 (3m candles)</i>')
      && html.includes('\nbreakout 1 today (first) · 14.2% over the pullback\'s low · up +127.0% on the day\n')
      && html.includes('\nsVWAP $1.71 (+12.9%) · mVWAP $1.50 (+28.7%) · yVWAP $2.40 (-19.6%)\n')
      && html.includes('<i>not on our Momentum list</i>') && html.includes('day high +131% · tf 3')
      && html.includes('https://www.tradingview.com/chart/?symbol=NASDAQ%3ATWG')
      && !html.includes('null') && !html.includes('undefined') && !/stop|weak|POP|EMA|TAP/.test(html), html);
  check('v59: …on the Momentum list it has the ⭐ and the list\'s line; a pullback to the VWAP, or part of the way, says so; a weak one (never announced) says it is not counted and why',
    onList.startsWith('⭐ 📐 🚀 <b>BREAKOUT</b>') && onList.includes('⭐ <b>on Momentum</b> · grade A+ · now +118.2% · float 2.4M')
      && viaVwap.includes('pulled back to the session VWAP for 1 candle and broke') && part.includes('pulled back part of the way to its basis for 31 candles and broke')
      && weakHtml.includes('not counted (0 BREAKOUTs today so far)')
      && weakHtml.includes('filtered as weak (a small or thin first push, a short pullback, or a stock not up enough on the day)')
      && weakHtml.includes('(+1.2% on 2.1x volume), pulled back to the session VWAP for 4 candles') && !weakHtml.includes('mVWAP'),
    `${onList}\n---\n${viaVwap}\n---\n${weakHtml}`);

  // The poller, the phone's slug, the alert's type
  const here = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(here, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(here, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v59: the poller puts brkFields on the live alert and on the row, logs a BRK in its own words, and lets an announced one buzz off the list; the phone has a `tv_brk` slug; the alert\'s type carries the fields',
    (pollerSrc.match(/\.\.\.brkFields\(sig\),/g) ?? []).length === 2 && pollerSrc.includes("} else if (sig.stage === 'brk') {\n      console.log(`[tv-setup] BRK ${sig.ticker}")
      && pollerSrc.includes("(why === 'weak' ? ' · quiet (the script calls it weak)'")
      && pollerSrc.includes("&& sig.stage !== 'tap' && !BRK_STAGES.has(sig.stage) && sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));")   // v65: PULL; 2026-12-29: >= 1h swing SQZ
      && telegramSrc.includes("\n  | 'tv_brk' ") && !alertDisabled('tv_brk')
      && ['brk_top', 'push_pct', 'push_vol_x', 'pull_pct', 'base_n', 'brk_n'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(oppSrc))
      && oppSrc.includes("\n  pull_to?: 'basis' | 'vwap' | 'part' | null;"));

  // The script (v68: BRK & LINE switched off & hidden as constants + commented plots)
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const jumpAt = pine.indexOf('\n// 12) JUMP (v64)');
  const brk = pine.slice(pine.indexOf('\nbrOn      = false'), jumpAt).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const examples = pine.split('\n').map((l) => /^\/\/\s+(BRK [A-Z]+ [0-9.]+ \|.*)$/.exec(l)?.[1].trim()).filter((x): x is string => x != null);
  check('v59: the two BRK examples in the script\'s comments are the messages pinned above, and the parser reads them to the same signals',
    examples.join('\n') === [BRK_MSG, BRK_WEAK_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([b, w]), examples.join(' ¦ '));
  check('v59 / v68: BRK\'s section (11) is switched off as constants (`brOn = false`, `brLnOn = false`, `brShow = false`), code preserved, plots commented `// v68 (off):`, no request of its own',
    brk.length > 3000 && jumpAt > 0 && code.indexOf('\nbrOn      = false') < code.indexOf('\njpOn      = false')
      && brk.trimEnd().endsWith('alert(brMsg(true), alert.freq_once_per_bar)')
      && brk.split('\n').filter((l) => /^br\w+\s*=\s*input\./.test(l)).length === 0
      && !/\bbr[A-Z]\w*/.test(code.slice(0, code.indexOf('\nbrOn      = false'))) && !/\bpp[A-Z]\w*/.test(brk) && !/\btp[A-Z]\w*/.test(brk)
      && !/request\./.test(brk) && (code.match(/request\.(security|security_lower_tf)\(/g) ?? []).length === 11);
  check('v59 / v68: BRK constants preserve v59 defaults while switched off',
    brk.startsWith('\nbrOn      = false') && brk.includes('\nbrTf      = "3"') && brk.includes('\nbrLen     = 20')
      && brk.includes('\nbrMult    = 2.0') && brk.includes('\nbrTol     = 1.0') && brk.includes('\nbrLoose   = 5.0')
      && brk.includes('\nbrFail    = 3.0') && brk.includes('\nbrWait    = 60') && brk.includes('\nbrPushMin = 10.0')
      && brk.includes('\nbrPushVol = 5.0') && brk.includes('\nbrGainMin = 20.0') && brk.includes('\nbrBaseMin = 0')
      && brk.includes('\nbrGainOn  = true') && brk.includes('\nbrShow    = false'));
  check('v59: it runs on the chart of its own timeframe, on that chart\'s candles; the band is an EMA of the closes and the closes\' own deviation',
    brk.includes('\nbrRun   = brOn and timeframe.in_seconds(brTf) == chartSec\nfloat brEmaB = ta.ema(close, brLen)')   // v63: the EMA, or the SMA by the last input
      && brk.includes('\nbrBasis = brMa == "SMA" ? brSmaB : brEmaB\nbrUpper = brBasis + brMult * ta.stdev(close, brLen)\nbrPrevC = close[1]\n')
      && brk.includes('\nif brRun and not na(brBasis) and not na(brUpper)\n') && !/\btimenow\b/.test(brk) && !/\bvarip\b/.test(code));
  check('v59: the push — a close over the upper band starts it (the close before, the 20 candles\' average volume and its own volume are kept); a new high lifts the level and takes the biggest volume so far',
    brk.includes('    else if close > brUpper\n        brPh    := 1\n        brLevel := high\n        brFrom  := brPrevC\n        brQuiet := volAvg20\n        brVMax  := volume\n        brVRun  := volume\n')
      && brk.includes('    else if brPh == 1\n        brVRun := math.max(brVRun, volume)\n        if high > brLevel\n            brLevel := high\n            brVMax  := brVRun\n'));
  check('v59: the pullback — a candle that makes no new high and comes down to the basis (within the tolerance), to the session VWAP when it lies between the basis and the band, or 5% under the push\'s high (v61: the VWAP only with its switch on)',
    brk.includes('            bool  brViaV = brVwapOn and not na(svwap) and svwap > brBasis and svwap < brUpper\n            float brRef  = brViaV ? svwap : brBasis\n'
      + '            bool  brNear = low <= brRef * (1 + brTol / 100)\n            if brNear or (brLoose > 0 and low <= brLevel * (1 - brLoose / 100))\n')
      && brk.includes('                brPh    := 2\n                brTouch := bar_index\n                brLow   := low\n                brTo    := brNear ? (brViaV ? "vwap" : "basis") : "part"\n'));
  check('v59: the break — a trade over the level, between 04:00 and 16:00 New York, behind the alert window and the gainer filter; it uses the pullback up, and a breaking candle that closes over the band is the next push; else a close too far under the basis or the wait\'s end is the setup\'s end',
    brk.includes('    if brPh == 2\n        if high > brLevel\n')
      && brk.includes('            int  brMins = hour(time, "America/New_York") * 60 + minute(time, "America/New_York")\n'
        + '            if brMins >= 240 and brMins < (brLateOn ? 1200 : 960) and inWindow and (not brGainOn or gainer)\n                brFire := true\n                brPx   := close\n')   // v62: until 20:00 with brLateOn
      && brk.includes('            if close > brUpper\n                brPh    := 1\n                brLevel := high\n                brFrom  := brPrevC\n                brQuiet := volAvg20\n'
        + '                brVMax  := volume\n                brVRun  := volume\n            else\n                brPh := 0\n')
      && brk.includes('        else\n            brLow := math.min(brLow, low)\n            if close < brBasis * (1 - brFail / 100) or bar_index - brTouch >= brWait\n                brPh := 0\n')
      && brk.includes('\nif newDay\n    brN  := 0\n    brLnN := 0\n    brPh := 0\n'));
  check('v59: the readings and weak — the push against the close before it, its biggest candle against the 20 before, the level over the pullback\'s low and against the prior close; weak = any of the four tests; a weak one takes no number',
    brk.includes('                brPush := brFrom > 0 ? (brLevel / brFrom - 1) * 100 : na\n                brPVol := brQuiet > 0 ? brVMax / brQuiet : na\n'
      + '                brPull := brLow > 0 ? (brLevel / brLow - 1) * 100 : na\n                brBars := bar_index - brTouch\n                brOff  := brTo\n'
      + '                brUp   := prevDayClose > 0 ? (brLevel / prevDayClose - 1) * 100 : na\n')
      && brk.includes('                brWeak := (brPushMin > 0 and not (brPush >= brPushMin)) or (brPushVol > 0 and not (brPVol >= brPushVol)) or (brGainMin > 0 and not (brUp >= brGainMin)) or (brBaseMin > 0 and brBars < brBaseMin)\n'
        + '                if not brWeak\n                    brN += 1\n'));
  const body = brk.slice(brk.indexOf('brMsg(bool ln) =>'), brk.indexOf('\nif brFire'));   // v60: one builder for the BRK and its LINE
  const order = ['"BRK "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | top "', '" | push "', '" | pvol "', '" | pull "', '" | bars "', '" | off "', '" | gain "', '" | candle "', '" | brk "',
    '" | weak"', '" | day high "', '" | ah "', '" | vwap "', '" | tf "'];
  check('v59: the message\'s pieces come in the order of the example (the three lines, top, push, pvol, pull, bars, off, gain, candle, brk, weak, day high, ah, vwap, tf), with no stop; a line, the push, its volume, the pullback and the gain are left out when the script has no reading',
    brk.indexOf('brMsg(bool ln) =>') > 0 && order.every((x, i) => body.indexOf(x) >= 0 && (i === 0 || body.indexOf(order[i - 1]) < body.indexOf(x)))
      && !body.includes('" | stop "') && !body.includes('" | line "')
      && body.includes('if not na(svwap)\n        msg += " | sVWAP "') && body.includes('if not na(brPush)\n        msg += " | push "')
      && body.includes('if not na(brPVol)\n        msg += " | pvol "') && body.includes('if not na(brPull)\n        msg += " | pull "')
      && body.includes('if not na(brUp)\n        msg += " | gain "') && body.includes('    if not ln\n        msg += " | bars " + str.tostring(brBars)\n    msg += " | off " + brOff\n')
      && body.includes('msg + " | vwap " + (use30 ? "30s" : "chart") + " | tf " + timeframe.period')
      && pine.split('" | top "').length === 3   // BRK/LINE + (v65) PULL
      && ['" | push "', '" | pvol "', '" | pull "', '" | bars "', '" | brk "'].every((x) => pine.split(x).length === 2),
    order.map((x) => `${x}@${body.indexOf(x)}`).join(' '));
  check('v59 / v64: its alert is sent inside the chart candle, once, at the trade that breaks the level — the script\'s last alert() but (v60) the LINE\'s and (v64) the JUMP\'s',
    brk.includes('\nif brFire\n    alert(brMsg(false), alert.freq_once_per_bar)\n') && (brk.match(/^\s*alert\(/gm) ?? []).length === 2   // v60: and the LINE's, after it
      // until v64: `code.lastIndexOf('alert(', code.lastIndexOf('alert(') - 1)`, the LINE's alert was the last
      && code.lastIndexOf('alert(', code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(brMsg(false), alert.freq_once_per_bar)')
      && code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)') < code.indexOf('alert(jpMsg(), alert.freq_once_per_bar_close)'));
  check('v59 / v68: BRK and LINE plots are commented out (`// v68 (off):`)',
    pine.includes('\n// v68 (off): plot(brRun and brShow and brPh == 2 ? brLevel : na, "BRK: the push\'s high (v59)", brLnWk ? color.gray : color.white, style = plot.style_linebr)\n'
      + '// v68 (off): plotshape(brShow and brFire and not brWeak, "BRK (v59)", shape.labelup, location.belowbar, color.fuchsia, text = "BRK", textcolor = color.white, size = size.small)\n')
      && (brk.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 0);
}

// LINE (script v60, 2026-12-09): the BRK's heads-up. The operator: "I need to receive an alert when bb white label
// appeares, not only when brk". The moment a BRK's pullback is in and the push's high becomes the level to break (the
// chart's white line), the script sends the BRK's readings under the head LINE. One stage, `line`, shown as LINE.
console.log('LINE: the BRK\'s heads-up, the pullback is in and the push\'s high is the level to break (v60, 2026-12-09)');
{
  const LINE_MSG = 'LINE TWG 1.71 | sVWAP 1.7 (+0.6%) | mVWAP 1.5 (+14.0%) | yVWAP 2.4 (-28.8%) | top 1.9 | push 20.3% | pvol 11.5x | pull 11.8% | off basis | gain +127.0% | candle 3 | lines 1 | day high +131% | vwap 30s | tf 3';
  const LINE_WEAK_MSG = 'LINE SXTP 3.41 | sVWAP 3.44 (-0.9%) | top 3.46 | push 1.2% | pvol 2.1x | pull 1.8% | off vwap | gain +3.0% | candle 3 | lines 0 | weak | day high +12% | vwap 30s | tf 3';
  const BRK_EX = 'BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | mVWAP 1.5 (+28.7%) | yVWAP 2.4 (-19.6%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle 3 | brk 1 | day high +131% | vwap 30s | tf 3';
  const TAP_EX = 'TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | mVWAP 1.26 (+15.1%) | yVWAP 1.6 (-9.4%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle 1 | tap 1 | since 3 | day high +52% | tf 3';
  const PB_EX = 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | tf 1';
  const l = parseTvMessage(LINE_MSG);
  const w = parseTvMessage(LINE_WEAK_MSG);
  const brk = parseTvMessage(BRK_EX)!;

  // The message
  check('v60: a LINE message reads to every field — the price, the three VWAP lines and the price against each, the level, the push\'s size and volume, the pullback so far and what it came down to, the day\'s gain, its candles, the day\'s number',
    l?.stage === 'line' && l.ticker === 'TWG' && l.price === 1.71 && l.svwap === 1.7 && l.spx_pct === 0.6 && l.mvwap === 1.5 && l.px_pct === 14
      && l.yvwap === 2.4 && l.ypx_pct === -28.8 && l.brk_top === 1.9 && l.push_pct === 20.3 && l.push_vol_x === 11.5 && l.pull_pct === 11.8
      && l.pull_to === 'basis' && l.gain_pct === 127 && l.candle_tf === '3' && l.line_n === 1 && l.weak === false && l.day_gain === 131 && l.ah_gain === null
      && l.vwap_src === '30s' && l.tf === '3', JSON.stringify(l));
  check('v60: …it has no `bars`, no BRK number and no stop, and `lines 1` names no VWAP line; none of another setup\'s pieces either',
    l?.base_n === null && l.brk_n === null && l.stop === null && l.line === null && l.touch === null && l.fails === null && l.upper === null && l.bb_mid === null
      && l.sma === null && l.ema === null && l.pop_n === null && l.back_n === null && l.turn_n === null && l.cross_n === null && l.tap_n === null
      && l.vol_x === null && l.drop_pct === null && l.usd_k === null && l.since_n === null, JSON.stringify(l));
  check('v60: a weak LINE — `| weak` after `lines N`, `lines 0` (the count so far), the pullback down to the VWAP, no month or year line',
    w?.stage === 'line' && w.ticker === 'SXTP' && w.price === 3.41 && w.weak === true && w.line_n === 0 && w.pull_to === 'vwap' && w.mvwap === null && w.yvwap === null
      && w.svwap === 3.44 && w.spx_pct === -0.9 && w.brk_top === 3.46 && w.push_pct === 1.2 && w.push_vol_x === 2.1 && w.pull_pct === 1.8 && w.gain_pct === 3
      && w.day_gain === 12 && isWeak(w) && !isWeak(l!) && WEAK_STAGES.has('line'), JSON.stringify(w));
  check('v60: `lines N` is the LINE\'s alone, read after a "|" by its whole name: a BRK, a TAP and a PULLBACK give no LINE number, their `| line session` is still the VWAP line and is not a count; a LINE reads no `brk N`; a ticker named LINE is not a number',
    [BRK_EX, TAP_EX, PB_EX].every((m) => parseTvMessage(m)?.line_n === null)
      && parseTvMessage(TAP_EX)?.line === 'session' && parseTvMessage(PB_EX)?.line === 'session' && brk.brk_n === 1 && brk.base_n === 31
      && parseTvMessage('LINE LINE 45.2 | top 46 | off part | candle 10 | lines 2 | tf 10')?.ticker === 'LINE'
      && parseTvMessage('LINE LINE 45.2 | top 46 | off part | candle 10 | lines 2 | tf 10')?.line_n === 2
      && parseTvMessage('LINE LINE 45.2 | top 46 | off part | candle 10 | lines 2 | tf 10')?.pull_to === 'part'
      && parseTvMessage('LINE LINE 45.2 | top 46 | off part | candle 10 | lines 2 | tf 10')?.candle_tf === '10'
      && parseTvMessage(LINE_MSG.replace('lines 1', 'line 1'))?.line_n === null && parseTvMessage(LINE_MSG.replace('lines 1', 'lines one'))?.line_n === null
      && parseTvMessage('LINES TWG 1.71 | top 1.9 | tf 3') === null && parseTvMessage('LINEUP TWG 1.71 | top 1.9 | tf 3') === null);
  check('v60: a JSON body gives the same signal, by the signal\'s names or the message\'s short ones',
    (() => {
      const long = parseTvMessage(JSON.stringify({ stage: 'line', ticker: 'TWG', price: 1.71, brk_top: 1.9, push_pct: 20.3, push_vol_x: 11.5, pull_pct: 11.8, pull_to: 'basis', gain_pct: 127, candle_tf: '3', line_n: 1, tf: '3' }));
      const short = parseTvMessage(JSON.stringify({ stage: 'LINE', ticker: 'TWG', price: 1.71, top: 1.9, push: 20.3, pvol: 11.5, pull: 11.8, off: 'basis', gain: 127, candle: '3', lines: 1, tf: '3' }));
      const pick = (x: TvSetupSignal | null) => x && [x.stage, x.brk_top, x.push_pct, x.push_vol_x, x.pull_pct, x.pull_to, x.gain_pct, x.line_n, x.brk_n, x.base_n];
      return JSON.stringify(pick(long)) === JSON.stringify(['line', 1.9, 20.3, 11.5, 11.8, 'basis', 127, 1, null, null]) && JSON.stringify(pick(short)) === JSON.stringify(pick(long));
    })());

  // The stage lists and the ⚙ switch
  check('v60: the stage lists — fourteen stages, thirteen in the menu with LINE after TAP and before BRK; on by default; label LINE; its own switch (not the BRK\'s); a stage that may be weak; with BRK the two that carry the BRK\'s fields; none of the other setups\' families',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.line === 'LINE' && TV_STAGE_ORDER.length === 18   // SQZ: 19/18
      && TV_STAGE_ORDER.indexOf('line') === TV_STAGE_ORDER.indexOf('tap') + 1 && TV_STAGE_ORDER.indexOf('brk') === TV_STAGE_ORDER.indexOf('line') + 1
      && DEFAULT_ANNOUNCED.includes('line') && !TV_SETUP.quiet_stages.includes('line') && stageSwitch('line') === 'line' && new TvSetupGate().announces('line')
      && WEAK_STAGES.has('line') && JSON.stringify([...BRK_STAGES]) === '["brk","line"]'
      && !EMA_STAGES.has('line') && !LINE_CROSS_STAGES.has('line') && !VB_STAGES.has('line') && !PULLBACK_STAGES.has('line')
      && !BASIS_STAGES.has('line') && !POP_STAGES.has('line') && emaLineStage({ stage: 'line', bb_tf: '45S' }) === 'line' && !emaByBand(l!));
  check('v60: a list saved before v60 gives LINE its default, on, whatever the BRK\'s switch says (the operator\'s: it knew BRK); one that knows it keeps it as saved',
    JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'brk', 'broken', 'held'], announced: ['pop', 'brk'] })) === '["pop","line","brk","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'brk', 'broken', 'held'], announced: [] })) === '["line","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop', 'brk']))) === '["pop","brk"]' && JSON.stringify(readStoredStages(storedStages(['line']))) === '["line"]'
      && storedStages([]).known.includes('line') && JSON.stringify(parseStageList(['held', 'LINE', 'brk', 'pop'])) === '["pop","line","brk","held"]');

  // The gate
  const T = 1_800_000_000;
  const strong = l!;
  check('v60: a LINE that is not weak is announced on our Momentum list and off it (the script\'s tests are its filter; the ⚙ rule "Momentum list only" plays no part)',
    new TvSetupGate().admit(strong, T, false, true) === 'notify' && new TvSetupGate().admit(strong, T, false, false) === 'notify'
      && (() => { const k = new TvSetupGate(); k.setEmaMomentumOnly(true); return k.admit(strong, T, false, false) === 'notify'; })()
      && new TvSetupGate().admit({ ...strong, day_gain: 1 }, T, false, false) === 'notify');
  check('v60: a weak one is quiet on the list and off it, is never past the cap, and takes nothing from the next strong one',
    new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(w!) && !pastCap({ ...w!, line_n: 9 })
      && (() => { const k = new TvSetupGate(); return k.admit({ ...strong, weak: true, line_n: 0 }, T, false, true) === 'quiet' && k.admit(strong, T + 5, false, true) === 'notify'; })());
  check('v60: the day\'s cap is on `lines N` (TV_SETUP.ln_cap, 3): the fourth LINE of a ticker is quiet; no number is no cap; the BRK\'s number plays no part',
    TV_SETUP.ln_cap === 3 && !pastCap(strong) && !pastCap({ ...strong, line_n: 3 }) && pastCap({ ...strong, line_n: 4 }) && !pastCap({ ...strong, line_n: null })
      && !pastCap({ ...strong, brk_n: 9 }) && !pastCap({ ...brk, line_n: 9 })
      && new TvSetupGate().admit({ ...strong, line_n: 3 }, T, false, false) === 'notify' && new TvSetupGate().admit({ ...strong, line_n: 4 }, T, false, true) === 'quiet');
  check('v60: the same LINE delivered again within 20 s is dropped; the next one of the ticker later is a new event; another ticker is its own; the BRK of the same ticker, even in the same second, is not its copy',
    (() => {
      const k = new TvSetupGate();
      return k.admit(strong, T, false, false) === 'notify' && k.admit(strong, T + 5, false, false) === 'drop'
        && k.admit(brk, T + 5, false, false) === 'notify' && k.admit(brk, T + 9, false, false) === 'drop'
        && k.admit({ ...strong, line_n: 2 }, T + 185, false, false) === 'notify' && k.admit({ ...strong, ticker: 'INV' }, T + 186, false, false) === 'notify';
    })());
  check('v60: its ⚙ switch off → quiet, and nothing else changes (the BRK is still announced); the BRK\'s switch off leaves the LINE announced',
    (() => {
      const k = new TvSetupGate();
      k.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'line'));
      const off = k.admit(strong, T, false, true) === 'quiet' && !k.announces('line') && k.announces('brk') && k.admit(brk, T, false, false) === 'notify';
      k.setAnnounced(['line']);
      return off && k.admit({ ...strong, line_n: 2 }, T + 200, false, false) === 'notify' && k.announces('line') && !k.announces('brk')
        && k.admit({ ...brk, brk_n: 2 }, T + 200, false, true) === 'quiet';
    })());

  // The fields a row and a live alert carry
  check('v60: brkFields on a LINE — the candles\' timeframe, the level, the push\'s size and volume, the pullback so far, the day\'s gain, its own number and `weak`; no `base_n` and no `brk_n`; a BRK\'s row has no `line_n`; the other setups\' fields give a LINE nothing',
    JSON.stringify(brkFields(strong)) === JSON.stringify({ candle_tf: '3', brk_top: 1.9, push_pct: 20.3, push_vol_x: 11.5, pull_pct: 11.8, pull_to: 'basis', gain_pct: 127, line_n: 1, weak: false })
      && brkFields(w!).weak === true && brkFields(w!).line_n === 0 && brkFields(w!).pull_to === 'vwap' && !('line_n' in brkFields(brk)) && brkFields(brk).brk_n === 1
      && JSON.stringify(brkFields(parseTvMessage(TAP_EX)!)) === '{}' && JSON.stringify(tapFields(strong)) === '{}'
      && JSON.stringify(popFields(strong)) === '{}' && JSON.stringify(popBandFields(strong)) === '{}' && JSON.stringify(turnFields(strong)) === '{}'
      && JSON.stringify(emaFields(strong)) === '{}' && JSON.stringify(vbFields(strong)) === '{}');
  const stored = storedSetupFields({ stage: 'line', ...brkFields(strong) });
  check('v60: a stored LINE row gives a reloaded page the same fields (GET /api/screener/alerts, storedSetupFields)',
    stored.candle_tf === '3' && stored.brk_top === 1.9 && stored.push_pct === 20.3 && stored.push_vol_x === 11.5 && stored.pull_pct === 11.8
      && stored.pull_to === 'basis' && stored.gain_pct === 127 && stored.line_n === 1 && stored.weak === false && storedStage({ stage: 'line' }) === 'line', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:TWG', null);
  const onList = formatTvSetupAlert(strong, 'NASDAQ:TWG', { change_pct: 118.2, grade: 'A+', float_m: 2.4 });
  const viaVwap = formatTvSetupAlert({ ...strong, pull_to: 'vwap' }, 'NASDAQ:TWG', null);
  const part = formatTvSetupAlert({ ...strong, pull_to: 'part' }, 'NASDAQ:TWG', null);
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:SXTP', null);
  check('v60: the Telegram text — the head, what happened in words (the push\'s size and volume, the pullback, the line to break, the candles; a heads-up, no entry), the day\'s number, how far the line is from the price, the pullback so far and the day\'s gain, then the VWAP lines; no stop',
    html.split('\n')[0] === '📐 📏 <b>LINE</b>  <b>TWG</b>  $1.71'
      && html.includes('<i>pushed through the Bollinger upper band (+20.3% on 11.5x volume) and pulled back to its basis: the line to break is $1.90 (3m candles) — a heads-up, no entry</i>')
      && html.includes('\nline 1 today (first) · the line is +11.1% from the price · 11.8% over the pullback\'s low so far · up +127.0% on the day\n')
      && html.includes('sVWAP $1.70 (+0.6%) · mVWAP $1.50 (+14.0%) · yVWAP $2.40 (-28.8%)') && html.includes('<i>not on our Momentum list</i>')
      && !html.includes('null') && !html.includes('undefined') && !/stop|weak|POP|EMA|TAP|BREAKOUT/.test(html), html);
  check('v60: …on the Momentum list it has the ⭐ and the list\'s line; a pullback to the VWAP, or part of the way, says so; a weak one (never announced) says it is not counted and why',
    onList.startsWith('⭐ 📐 📏 <b>LINE</b>') && onList.includes('⭐ <b>on Momentum</b> · grade A+ · now +118.2% · float 2.4M')
      && viaVwap.includes('and pulled back to the session VWAP: the line to break is') && part.includes('and pulled back part of the way to its basis: the line to break is')
      && weakHtml.includes('not counted (0 LINEs today so far)')
      && weakHtml.includes('filtered as weak (a small or thin first push, or a stock not up enough on the day)')
      && weakHtml.includes('(+1.2% on 2.1x volume) and pulled back to the session VWAP') && !weakHtml.includes('mVWAP'),
    `${onList}\n---\n${viaVwap}\n---\n${weakHtml}`);

  // The poller, the phone's slug, the alert's type
  const here = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(here, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(here, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v60: the poller logs a LINE in its own words and lets an announced one buzz off the list like its BRK; the phone has a `tv_line` slug; the alert\'s type carries its number',
    pollerSrc.includes("} else if (sig.stage === 'line') {\n      console.log(`[tv-setup] LINE ${sig.ticker}")
      && pollerSrc.includes("` · quiet (past the cap: lines ${sig.line_n} today)`")
      && pollerSrc.includes("&& sig.stage !== 'tap' && !BRK_STAGES.has(sig.stage) && sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));")   // v65: PULL; 2026-12-29: >= 1h swing SQZ
      && telegramSrc.includes("\n  | 'tv_line' ") && !alertDisabled('tv_line')
      && /\n  line_n\?: number \| null;/.test(oppSrc));

  // The script (v68: BRK & LINE switched off as constants + commented plots)
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const sec = pine.slice(pine.indexOf('\nbrOn      = false'), pine.indexOf('\n// 12) JUMP (v64)')).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const examples = pine.split('\n').map((x) => /^\/\/\s+(LINE [A-Z]+ [0-9.]+ \|.*)$/.exec(x)?.[1].trim()).filter((x): x is string => x != null);
  check('v60: the two LINE examples in the script\'s comments are the messages pinned above, and the parser reads them to the same signals',
    examples.join('\n') === [LINE_MSG, LINE_WEAK_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([l, w]), examples.join(' ¦ '));
  check('v60 / v68: LINE constant `brLnOn = false` is switched off and its plots are commented `// v68 (off):`; no request',
    sec.includes('\nbrLnOn    = false\n') && !/request\./.test(sec)
      && (sec.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 0
      && pine.includes('// v68 (off): plotshape(brShow and brLnFire and brLnWk, "LINE, a weak push or stock (v61)", shape.labelup, location.belowbar, color.gray, text = "line", textcolor = color.white, size = size.tiny)'));
  check('v60: the line goes up where the BRK\'s pullback begins — its strength is the BRK\'s three tests that are settled by then (the push\'s size, its volume, the day\'s gain; not the pullback\'s length), kept for the line\'s colour',
    sec.includes('                brTo    := brNear ? (brViaV ? "vwap" : "basis") : "part"\n'
      + '                float brLnPush = brFrom > 0 ? (brLevel / brFrom - 1) * 100 : na\n                float brLnPVol = brQuiet > 0 ? brVMax / brQuiet : na\n'
      + '                float brLnUp   = prevDayClose > 0 ? (brLevel / prevDayClose - 1) * 100 : na\n'
      + '                brLnWk := (brPushMin > 0 and not (brLnPush >= brPushMin)) or (brPushVol > 0 and not (brLnPVol >= brPushVol)) or (brGainMin > 0 and not (brLnUp >= brGainMin))\n')
      && sec.includes('var bool   brLnWk  = false') && !/brLnWk :=[^\n]*brBaseMin/.test(sec));
  check('v60: its message goes out under the BRK\'s conditions (its switch, 04:00 to 16:00 New York, the alert window, the gainer filter) with the price, the level, the push, the pullback so far and the day\'s gain; a weak one takes no number; the day starts the count over',
    sec.includes('                int brLnMins = hour(time, "America/New_York") * 60 + minute(time, "America/New_York")\n'
      + '                if brLnOn and brLnMins >= 240 and brLnMins < (brLateOn ? 1200 : 960) and inWindow and (not brGainOn or gainer)\n                    brLnFire := true\n'
      + '                    brPx   := close\n                    brLv   := brLevel\n                    brPush := brLnPush\n                    brPVol := brLnPVol\n'
      + '                    brPull := low > 0 ? (brLevel / low - 1) * 100 : na\n                    brBars := 0\n                    brOff  := brTo\n'
      + '                    brUp   := brLnUp\n                    brWeak := brLnWk\n                    if not brWeak\n                        brLnN += 1\n')
      && sec.includes('var int    brLnN   = 0') && sec.includes('\nif newDay\n    brN  := 0\n    brLnN := 0\n    brPh := 0\n')
      && sec.includes('bool   brLnFire = false'));
  const body = sec.slice(sec.indexOf('brMsg(bool ln) =>'), sec.indexOf('\nif brFire'));
  check('v60: one builder writes both messages — the head LINE or BRK, `bars` on a BRK alone, `lines N` where a BRK has `brk N`, everything else the same and in the same order',
    body.includes('string msg = (ln ? "LINE " : "BRK ") + syminfo.ticker + " " + str.tostring(brPx, format.mintick)')
      && body.includes('    if not ln\n        msg += " | bars " + str.tostring(brBars)\n    msg += " | off " + brOff\n')
      && body.includes('msg += " | candle " + brTf + (ln ? " | lines " + str.tostring(brLnN) : " | brk " + str.tostring(brN))\n')
      && body.indexOf('" | lines "') > body.indexOf('" | gain "') && body.indexOf('" | lines "') < body.indexOf('" | weak"')
      && pine.split('" | lines "').length === 2 && pine.split('"LINE "').length === 2 && !body.includes('" | line "') && !body.includes('" | stop "'));
  check('v60 / v64: its alert is sent inside the chart candle, once, like the BRK\'s — the script\'s last alert() but (v64) the JUMP\'s; a LINE and a BRK never share a candle (the line goes up in the push\'s branch, the break is asked in the pullback\'s)',
    sec.includes('\nif brFire\n    alert(brMsg(false), alert.freq_once_per_bar)\nif brLnFire\n    alert(brMsg(true), alert.freq_once_per_bar)\n')
      // until v64: `code.lastIndexOf('alert(') === …`, the LINE's alert was the script's last
      && code.lastIndexOf('alert(', code.indexOf('alert(jpMsg(), alert.freq_once_per_bar_close)') - 1) === code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)')
      && sec.indexOf('    if brPh == 2\n') < sec.indexOf('brFire := true') && sec.indexOf('brFire := true') < sec.indexOf('    else if brPh == 1\n')
      && sec.indexOf('    else if brPh == 1\n') < sec.indexOf('brLnFire := true') && (sec.match(/brLnFire := true/g) ?? []).length === 1);
  check('v60 / v68: the line plot is commented `// v68 (off):` while keeping gray/white color expression',
    pine.includes('\n// v68 (off): plot(brRun and brShow and brPh == 2 ? brLevel : na, "BRK: the push\'s high (v59)", brLnWk ? color.gray : color.white, style = plot.style_linebr)\n'));

  // The dashboard
  const web = (f: string) => readFileSync(resolve(here, '../../web/src', f), 'utf8');
  const types = web('api/types.ts');
  const tag = web('components/common/TvStageTag.tsx');
  const side = web('components/screener/TvSetupsSidebar.tsx');
  check('v60: the dashboard knows the stage — the type and its list, the count on the setup info, a tag, the ⚙ menu\'s label, the history filter, a toast title, the bright sound; its row is in the BRK\'s thread and stays live 30 minutes',
    // v64: JUMP follows LINE; v65: PULL follows JUMP; v68: 2T follows PULL; v72: t2h; SQZ
    types.includes("| 'tap' | 'brk' | 'line' | 'jump' | 'pull' | 't2' | 't2h' | 'sqz';") && types.includes("'tap', 'brk', 'line', 'jump', 'pull', 't2', 't2h', 'sqz'];") && /\n  line_n\?: number \| null;/.test(types)
      && tag.includes("\n  line: { label: 'LINE', ") && tag.includes('export function brkLineEventKey(') && tag.includes('export function brkLineLeadText(')
      && tag.includes("  if (s.stage === 'line') return brkLineText(s);\n") && tag.includes("if (s.stage === 'line') return s.weak ? null : s.line_n ?? null;")
      && web('components/layout/AlertKindsMenu.tsx').includes("line: 'LINE (before a BREAKOUT)'")
      && web('components/screener/SetupsHistoryTable.tsx').includes("{ label: 'LINE', value: 'line' },")
      && web('hooks/useScreenerAlerts.ts').includes("if (s.stage === 'line') {") && web('hooks/useScreenerAlerts.ts').includes("'tap', 'brk', 'line', 'jump', 'pull', 't2', 't2h', 'sqz'];")
      && side.includes("if (s.stage === 'brk' || s.stage === 'line') return `br:${s.candle_tf ?? ''}`;") && side.includes('brk: 15, line: 30, jump: 15, pull: 15, t2: 20, t2h: 15, sqz: 20 } as const;'));
}

// JUMP (script v64, 2026-12-15): a low at the Bollinger lower band, then the first close back over its basis. The operator,
// with a 3-minute chart of GNLN (band 15, 2, an EMA basis): "price is jumping from bottom bb line to upper line (sometime it
// slows down a little bit on the basis, then moves to upper line)". One stage, `jump`, shown as JUMP; an alert for the eyes,
// like the TAP and the BRK: announced on or off the Momentum list unless the script calls its band too wide.
console.log('JUMP: a low at the Bollinger lower band, then the first close back over its basis (v64, 2026-12-15)');
{
  const JUMP_MSG = 'JUMP GNLN 1.12 | sVWAP 1.21 (-7.4%) | mVWAP 1.05 (+6.7%) | yVWAP 0.92 (+21.7%) | floor 1.06 | roof 1.149 | wide 7.3% | wait 1 | gain +131.0% | candle 3 | jump 1 | day high +262% | vwap 30s | tf 3';
  const JUMP_WEAK_MSG = 'JUMP GNLN 1.06 | sVWAP 1.21 (-12.4%) | floor 1 | roof 1.094 | wide 11.5% | wait 2 | gain +118.6% | candle 3 | jump 0 | weak | day high +262% | vwap 30s | tf 3';
  const TAP_EX = 'TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | mVWAP 1.26 (+15.1%) | yVWAP 1.6 (-9.4%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle 1 | tap 1 | since 3 | day high +52% | tf 3';
  const BRK_EX = 'BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | mVWAP 1.5 (+28.7%) | yVWAP 2.4 (-19.6%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle 3 | brk 1 | day high +131% | vwap 30s | tf 3';
  const LINE_EX = 'LINE TWG 1.71 | sVWAP 1.7 (+0.6%) | mVWAP 1.5 (+14.0%) | yVWAP 2.4 (-28.8%) | top 1.9 | push 20.3% | pvol 11.5x | pull 11.8% | off basis | gain +127.0% | candle 3 | lines 1 | day high +131% | vwap 30s | tf 3';
  const POP_EX = 'POP SVRE 2.3 | sVWAP 1.7 (+35.3%) | mVWAP 1.41 (+63.1%) | sma 15 1.95 (+17.9%) | ran 18.4% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.4 | bbo 1.8 | body 8.97 | high 2.35 | candle 3 | pop 1 | day high +45% | vwap 30s | tf 3';
  const PB_EX = 'PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | tf 1';
  const j = parseTvMessage(JUMP_MSG);
  const w = parseTvMessage(JUMP_WEAK_MSG);
  const brk = parseTvMessage(BRK_EX)!;
  const line = parseTvMessage(LINE_EX)!;
  const tap = parseTvMessage(TAP_EX)!;

  // The message
  check('v64: a JUMP message reads to every field — the price, the three VWAP lines and the price against each, the low since the touch, the upper band, the band\'s width, the candles from the touch, the day\'s gain, its candles, the day\'s number, the day high, `vwap 30s`, `tf 3`',
    j?.stage === 'jump' && j.ticker === 'GNLN' && j.price === 1.12 && j.svwap === 1.21 && j.spx_pct === -7.4 && j.mvwap === 1.05 && j.px_pct === 6.7
      && j.yvwap === 0.92 && j.ypx_pct === 21.7 && j.jump_floor === 1.06 && j.jump_roof === 1.149 && j.band_wide_pct === 7.3 && j.wait_n === 1
      && j.gain_pct === 131 && j.candle_tf === '3' && j.jump_n === 1 && j.weak === false && j.day_gain === 262 && j.ah_gain === null
      && j.vwap_src === '30s' && j.tf === '3', JSON.stringify(j));
  check('v64: …it has no stop and reads none of another setup\'s pieces (no line named, no touch count, no band cross, no basis, no POP / BACK / TAP / BRK / LINE number, no level or push)',
    j?.stop === null && j.line === null && j.touch === null && j.fails === null && j.upper === null && j.bb_tf === null && j.bb_mid === null
      && j.sma === null && j.ema === null && j.pop_n === null && j.back_n === null && j.turn_n === null && j.cross_n === null && j.tap_n === null
      && j.brk_n === null && j.line_n === null && j.brk_top === null && j.push_pct === null && j.pull_pct === null && j.base_n === null && j.pull_to === null
      && j.vol_x === null && j.drop_pct === null && j.usd_k === null && j.since_n === null && j.pop_high === null && j.bb_w === null, JSON.stringify(j));
  check('v64: a weak JUMP — `| weak` after `jump N`, `jump 0` (the count so far), a whole-dollar `floor 1`, `wait 2`, a band 11.5% wide, no month or year line',
    w?.stage === 'jump' && w.ticker === 'GNLN' && w.price === 1.06 && w.weak === true && w.jump_n === 0 && w.jump_floor === 1 && w.jump_roof === 1.094
      && w.band_wide_pct === 11.5 && w.wait_n === 2 && w.gain_pct === 118.6 && w.svwap === 1.21 && w.spx_pct === -12.4 && w.mvwap === null && w.yvwap === null
      && w.day_gain === 262 && w.candle_tf === '3' && isWeak(w) && !isWeak(j!) && WEAK_STAGES.has('jump'), JSON.stringify(w));
  check('v64: the pieces are the JUMP\'s alone, read after a "|" by their whole names: a TAP, a BRK, a LINE, a POP and a PULLBACK give no floor, roof, width, wait or JUMP number (a TAP\'s and a BRK\'s `gain` is the same field); a ticker named JUMP is not a number; `wait 0` reads 0; a piece that is not a plain number is no reading; "JUMPS …" is no message',
    [TAP_EX, BRK_EX, LINE_EX, POP_EX, PB_EX].every((m) => { const x = parseTvMessage(m); return x != null && x.jump_floor === null && x.jump_roof === null && x.band_wide_pct === null && x.wait_n === null && x.jump_n === null; })
      && tap.gain_pct === 45 && brk.gain_pct === 127
      && (() => { const x = parseTvMessage('JUMP JUMP 4.2 | floor 4 | roof 4.6 | wide 6.0% | wait 0 | candle 3 | jump 2 | tf 3');
        return x?.ticker === 'JUMP' && x.price === 4.2 && x.jump_n === 2 && x.wait_n === 0 && x.band_wide_pct === 6 && x.jump_floor === 4 && x.jump_roof === 4.6; })()
      && parseTvMessage(JUMP_MSG.replace('wide 7.3%', 'wide 7.3'))?.band_wide_pct === null && parseTvMessage(JUMP_MSG.replace('jump 1', 'jump one'))?.jump_n === null
      && parseTvMessage(JUMP_MSG.replace('wait 1', 'wait -1'))?.wait_n === null && parseTvMessage(JUMP_MSG.replace('floor 1.06', 'floor low'))?.jump_floor === null
      && parseTvMessage(JUMP_MSG.replace(' | wide 7.3%', ''))?.band_wide_pct === null && parseTvMessage(JUMP_MSG.replace(' | gain +131.0%', ''))?.gain_pct === null
      && parseTvMessage('JUMPS GNLN 1.12 | roof 1.2 | tf 3') === null);
  check('v64: a JSON body gives the same signal, by the signal\'s names or the message\'s short ones (as an object or as JSON text)',
    (() => {
      const long = parseTvMessage({ stage: 'jump', ticker: 'GNLN', price: 1.12, jump_floor: 1.06, jump_roof: 1.149, band_wide_pct: 7.3, wait_n: 1, gain_pct: 131, candle_tf: '3', jump_n: 1, tf: '3' });
      const short = parseTvMessage(JSON.stringify({ stage: 'JUMP', ticker: 'NASDAQ:GNLN', price: 1.12, floor: 1.06, roof: '1.149', wide: 7.3, wait: 1, gain: 131, candle: '3', jump: 1, tf: '3' }));
      const pick = (x: TvSetupSignal | null) => x && [x.stage, x.ticker, x.jump_floor, x.jump_roof, x.band_wide_pct, x.wait_n, x.gain_pct, x.jump_n, x.candle_tf, x.weak];
      return JSON.stringify(pick(long)) === JSON.stringify(['jump', 'GNLN', 1.06, 1.149, 7.3, 1, 131, 1, '3', false]) && JSON.stringify(pick(short)) === JSON.stringify(pick(long))
        && parseTvMessage({ stage: 'jump', ticker: 'GNLN', jump: 0, weak: true })?.weak === true;
    })());

  // The stage lists and the ⚙ switch
  check('v64: the stage lists — fifteen stages, fourteen in the menu with JUMP after BRK and before BROKEN / HELD; on by default; label JUMP; its own switch; a stage that may be weak; none of the other setups\' families (not one of the two that carry the BRK\'s fields)',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.jump === 'JUMP' && TV_STAGE_ORDER.length === 18
      && TV_STAGE_ORDER.indexOf('jump') === TV_STAGE_ORDER.indexOf('brk') + 1 && TV_STAGE_ORDER.indexOf('pull') === TV_STAGE_ORDER.indexOf('jump') + 1 && TV_STAGE_ORDER.indexOf('t2') === TV_STAGE_ORDER.indexOf('pull') + 1 && TV_STAGE_ORDER.indexOf('t2h') === TV_STAGE_ORDER.indexOf('t2') + 1 && TV_STAGE_ORDER.indexOf('sqz') === TV_STAGE_ORDER.indexOf('t2h') + 1 && TV_STAGE_ORDER.indexOf('broken') === TV_STAGE_ORDER.indexOf('sqz') + 1
      && DEFAULT_ANNOUNCED.includes('jump') && !TV_SETUP.quiet_stages.includes('jump') && stageSwitch('jump') === 'jump' && new TvSetupGate().announces('jump')
      && WEAK_STAGES.has('jump') && !BRK_STAGES.has('jump') && !EMA_STAGES.has('jump') && !LINE_CROSS_STAGES.has('jump') && !VB_STAGES.has('jump')
      && !PULLBACK_STAGES.has('jump') && !BASIS_STAGES.has('jump') && !POP_STAGES.has('jump') && emaLineStage({ stage: 'jump', bb_tf: '45S' }) === 'jump'
      && !emaByBand(j!) && !popFreeOfList(j!));
  check('v64: a list saved before v64 gives JUMP its default, on, whatever the other switches say (the operator\'s: it knew LINE and BRK); one that knows it keeps it as saved',
    JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'line', 'brk', 'broken', 'held'], announced: ['pop', 'line'] })) === '["pop","line","jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'line', 'brk', 'broken', 'held'], announced: [] })) === '["jump","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop', 'brk']))) === '["pop","brk"]' && JSON.stringify(readStoredStages(storedStages(['jump']))) === '["jump"]'
      && storedStages([]).known.includes('jump') && JSON.stringify(parseStageList(['held', 'JUMP', 'brk', 'pop'])) === '["pop","brk","jump","held"]');

  // The gate
  const T = 1_800_000_000;
  const strong = j!;
  check('v64: a JUMP that is not weak is announced on our Momentum list and off it (the script\'s test is its filter; the ⚙ rule "Momentum list only" plays no part); a weak one is quiet on the list and off it, is never past the cap and takes nothing from the next strong one',
    new TvSetupGate().admit(strong, T, false, true) === 'notify' && new TvSetupGate().admit(strong, T, false, false) === 'notify'
      && (() => { const k = new TvSetupGate(); k.setEmaMomentumOnly(true); return k.admit(strong, T, false, false) === 'notify'; })()
      && new TvSetupGate().admit({ ...strong, day_gain: 1 }, T, false, false) === 'notify'
      && new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(w!) && !pastCap({ ...w!, jump_n: 9 })
      && (() => { const k = new TvSetupGate(); return k.admit({ ...strong, weak: true, jump_n: 0 }, T, false, true) === 'quiet' && k.admit(strong, T + 5, false, true) === 'notify'; })());
  check('v64: the day\'s cap is on `jump N` (TV_SETUP.jp_cap, 3): the fourth JUMP of a ticker is quiet; no number is no cap; another setup\'s number plays no part',
    TV_SETUP.jp_cap === 3 && !pastCap(strong) && !pastCap({ ...strong, jump_n: 3 }) && pastCap({ ...strong, jump_n: 4 }) && !pastCap({ ...strong, jump_n: null })
      && !pastCap({ ...strong, tap_n: 9, brk_n: 9, line_n: 9 }) && !pastCap({ ...brk, jump_n: 9 }) && !pastCap({ ...tap, jump_n: 9 })
      && new TvSetupGate().admit({ ...strong, jump_n: 3 }, T, false, false) === 'notify' && new TvSetupGate().admit({ ...strong, jump_n: 4 }, T, false, true) === 'quiet');
  check('v64: the same JUMP delivered again within 20 s is dropped; the next one of the ticker later is a new event; another ticker is its own; a BRK, a LINE or a TAP of the same ticker and second is not its copy; its ⚙ switch off → quiet while the others still announce, and the other way round',
    (() => {
      const k = new TvSetupGate();
      const dup = k.admit(strong, T, false, false) === 'notify' && k.admit(strong, T + 5, false, false) === 'drop'
        && k.admit({ ...brk, ticker: 'GNLN' }, T + 5, false, false) === 'notify' && k.admit({ ...line, ticker: 'GNLN' }, T + 5, false, false) === 'notify'
        && k.admit({ ...tap, ticker: 'GNLN' }, T + 5, false, false) === 'notify'
        && k.admit({ ...strong, jump_n: 2 }, T + 185, false, false) === 'notify' && k.admit({ ...strong, ticker: 'INV' }, T + 186, false, false) === 'notify';
      const g = new TvSetupGate();
      g.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'jump'));
      const off = g.admit(strong, T, false, true) === 'quiet' && !g.announces('jump') && g.announces('brk') && g.admit(brk, T, false, false) === 'notify';
      g.setAnnounced(['jump']);
      return dup && off && g.admit({ ...strong, jump_n: 2 }, T + 200, false, false) === 'notify' && g.announces('jump') && !g.announces('brk')
        && g.admit({ ...brk, brk_n: 2 }, T + 200, false, true) === 'quiet';
    })());

  // The fields a row and a live alert carry
  const stored = storedSetupFields({ stage: 'jump', ...jumpFields(strong) });
  check('v64: jumpFields — the candles\' timeframe, the low, the upper band, the band\'s width, the wait, the day\'s gain, the number and `weak`; nothing on another stage, and the other setups\' fields give a JUMP nothing; a stored row gives a reloaded page the same fields (storedSetupFields)',
    JSON.stringify(jumpFields(strong)) === JSON.stringify({ candle_tf: '3', jump_floor: 1.06, jump_roof: 1.149, band_wide_pct: 7.3, wait_n: 1, gain_pct: 131, jump_n: 1, weak: false })
      && jumpFields(w!).weak === true && jumpFields(w!).jump_n === 0 && jumpFields(w!).wait_n === 2
      && [brk, line, tap, parseTvMessage(POP_EX)!].every((s) => JSON.stringify(jumpFields(s)) === '{}')
      && [tapFields, brkFields, popFields, popBandFields, turnFields, emaFields, vbFields].every((f) => JSON.stringify(f(strong)) === '{}')
      && stored.candle_tf === '3' && stored.jump_floor === 1.06 && stored.jump_roof === 1.149 && stored.band_wide_pct === 7.3 && stored.wait_n === 1
      && stored.gain_pct === 131 && stored.jump_n === 1 && stored.weak === false && storedStage({ stage: 'jump' }) === 'jump', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:GNLN', null);
  const onList = formatTvSetupAlert({ ...strong, wait_n: 0 }, 'NASDAQ:GNLN', { change_pct: 120.5, grade: 'A', float_m: 1.8 });
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:GNLN', null);
  check('v64: the Telegram text, whole — the head, what happened in words (the lower band and the low, the close back over the basis and when, the upper band it aims at, the candles), the day\'s number, how far the upper band and the low stand from the price, the band\'s width and the day\'s gain, then the VWAP lines; no stop',
    html === ['📐 🦘 <b>JUMP</b>  <b>GNLN</b>  $1.12',
      '<i>came down to the Bollinger lower band (low $1.06) and closed back over its basis 1 candle later: the upper band $1.15 is where the jump aims (3m candles)</i>',
      'jump 1 today (first) · the upper band is +2.6% from the price, the low -5.4% · the band is 7.3% wide · up +131.0% on the day',
      'sVWAP $1.21 (-7.4%) · mVWAP $1.05 (+6.7%) · yVWAP $0.9200 (+21.7%)',
      '<i>not on our Momentum list</i>',
      'day high +262% · tf 3',
      '<a href="https://www.tradingview.com/chart/?symbol=NASDAQ%3AGNLN">TradingView</a> · <a href="https://finviz.com/quote.ashx?t=GNLN">Finviz</a>'].join('\n')
      && !/stop|weak|null|undefined|BREAKOUT|TAP|POP/.test(html), html);
  check('v64: …on the Momentum list it has the ⭐ and the list\'s line; `wait 0` is "on the same candle"; a weak one (never announced) says it is not counted and why',
    onList.startsWith('⭐ 📐 🦘 <b>JUMP</b>') && onList.includes('⭐ <b>on Momentum</b> · grade A · now +120.5% · float 1.8M')
      && onList.includes('closed back over its basis on the same candle: the upper band $1.15 is where the jump aims')
      && weakHtml.includes('not counted (0 JUMPs today so far)') && weakHtml.includes('filtered as weak (the band is wider than the script\'s limit)')
      && weakHtml.includes('(low $1.00) and closed back over its basis 2 candles later') && weakHtml.includes('the band is 11.5% wide') && !weakHtml.includes('mVWAP'),
    `${onList}\n---\n${weakHtml}`);

  // The poller, the phone's slug, the alert's type
  const here = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(here, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(here, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v64: the poller puts jumpFields on the live alert and on the row, logs a JUMP in its own words with its quiet reasons, and lets an announced one buzz off the list; the phone has a `tv_jump` slug; the alert\'s type carries the fields',
    (pollerSrc.match(/\.\.\.jumpFields\(sig\),/g) ?? []).length === 2 && pollerSrc.includes("} else if (sig.stage === 'jump') {\n      console.log(`[tv-setup] JUMP ${sig.ticker}")
      && pollerSrc.includes("(why === 'weak' ? ' · quiet (the script calls the band too wide)'") && pollerSrc.includes("` · quiet (past the cap: jump ${sig.jump_n} today)`")
      && pollerSrc.includes("&& !BRK_STAGES.has(sig.stage) && sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));")
      && telegramSrc.includes("\n  | 'tv_jump' ") && !alertDisabled('tv_jump')
      && ['jump_floor', 'jump_roof', 'band_wide_pct', 'wait_n', 'jump_n'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(oppSrc)));

  // The script (v68: JUMP switched off & hidden as constants + commented plots)
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const pullAt = pine.indexOf('\n// 13) PULL (v65–v67)');
  const sec = pine.slice(pine.indexOf('\njpOn      = false'), pullAt).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const examples = pine.split('\n').map((x) => /^\/\/\s+(JUMP [A-Z]+ [0-9.]+ \|.*)$/.exec(x)?.[1].trim()).filter((x): x is string => x != null);
  check('v64: the two JUMP examples in the script\'s comments are the messages pinned above, and the parser reads them to the same signals',
    examples.join('\n') === [JUMP_MSG, JUMP_WEAK_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([j, w]), examples.join(' ¦ '));
  check('v64 / v68: JUMP\'s section (12) is switched off as constants (`jpOn = false`, `jpShow = false`), code preserved, plots commented `// v68 (off):`, no request of its own',
    sec.length > 1500 && code.indexOf('\njpOn      = false') > code.indexOf('alert(brMsg(true), alert.freq_once_per_bar)')
      && pine.indexOf('\n// 12) JUMP (v64): a low at the Bollinger lower band, then the first close back over its basis\n') > pine.indexOf('"LINE, a weak push or stock (v61)"')
      && sec.split('\n').filter((l) => /^jp\w+\s*=\s*input\./.test(l)).length === 0
      && sec.startsWith('\njpOn      = false') && sec.includes('\njpLen     = 15') && sec.includes('\njpMult    = 2.0')
      && sec.includes('\njpMa      = "EMA"') && sec.includes('\njpTol     = 0.0')
      && sec.includes('\njpWait    = 6') && sec.includes('\njpWideMax = 8.0') && sec.includes('\njpLateOn  = false')
      && sec.includes('\njpGainOn  = true') && sec.includes('\njpShow    = false')
      && !/\bjp[A-Z]\w*/.test(code.slice(0, code.indexOf('\njpOn      = false'))) && !/\b(?:br|tp|pp|tn|em|vb|pb)[A-Z]\w*/.test(sec)
      && !/request\./.test(sec) && (code.match(/request\.(security|security_lower_tf)\(/g) ?? []).length === 11);
  check('v64: its band on the chart\'s own candles (an EMA or an SMA basis, both worked out on every candle; the closes\' deviation), the touch (a low at the lower band, within the tolerance) and the lowest low after it, the wait\'s end, and the JUMP: the first close over the basis after one at or under it, a touch waited on, 04:00–16:00 New York (20:00 late), the alert window and the gainer filter; weak = wider than the limit and takes no number; any cross ends the wait; a new day starts the count',
    sec.includes('\nfloat jpEmaB = ta.ema(close, jpLen)   // both are worked out on every candle, the input picks one\nfloat jpSmaB = ta.sma(close, jpLen)\n'
      + 'jpBasis = jpMa == "SMA" ? jpSmaB : jpEmaB\nfloat jpDev  = jpMult * ta.stdev(close, jpLen)\njpUpper = jpBasis + jpDev\njpLower = jpBasis - jpDev\n')
      && sec.includes('\nif newDay\n    jpN := 0\n')
      && sec.includes('\nif jpOn and not na(jpBasis) and not na(jpDev) and not na(jpBasis[1])\n'
        + '    if not na(jpTouch) and bar_index - jpTouch > jpWait\n        jpTouch := na\n'
        + '    if low <= jpLower * (1 + jpTol / 100)\n        jpLow   := na(jpTouch) ? low : math.min(jpLow, low)\n        jpTouch := na(jpTouch) ? bar_index : jpTouch\n'
        + '    else if not na(jpTouch)\n        jpLow := math.min(jpLow, low)\n'
        + '    if close > jpBasis and close[1] <= jpBasis[1]\n        if not na(jpTouch)\n'
        + '            int jpMins = hour(time, "America/New_York") * 60 + minute(time, "America/New_York")\n'
        + '            if jpMins >= 240 and jpMins < (jpLateOn ? 1200 : 960) and inWindow and (not jpGainOn or gainer)\n'
        + '                jpFire  := true\n                jpFloor := jpLow\n                jpWide  := jpBasis > 0 ? (jpUpper - jpLower) / jpBasis * 100 : na\n'
        + '                jpAfter := bar_index - jpTouch\n                jpUp    := prevDayClose > 0 ? (close / prevDayClose - 1) * 100 : na\n'
        + '                jpWeak  := jpWideMax > 0 and not (jpWide <= jpWideMax)\n                if not jpWeak\n                    jpN += 1\n'
        + '        jpTouch := na\n')
      && (sec.match(/\bjpN \+= 1/g) ?? []).length === 1 && (sec.match(/\bjpFire\s*:= true/g) ?? []).length === 1 && !/\btimenow\b/.test(sec));
  const body = sec.slice(sec.indexOf('jpMsg() =>'), sec.indexOf('\nif jpFire'));
  const order = ['"JUMP "', '" | sVWAP "', '" | mVWAP "', '" | yVWAP "', '" | floor "', '" | roof "', '" | wide "', '" | wait "', '" | gain "', '" | candle "', '" | jump "',
    '" | weak"', '" | day high "', '" | ah "', '" | vwap "', '" | tf "'];
  check('v64 / v68: JUMP message pieces in order, alert sits before PULL/2T, and its two marks are commented `// v68 (off):`',
    sec.indexOf('jpMsg() =>') > 0 && order.every((x, i) => body.indexOf(x) >= 0 && (i === 0 || body.indexOf(order[i - 1]) < body.indexOf(x)))
      && !body.includes('" | stop "') && !body.includes('" | line "')
      && body.includes('string msg = "JUMP " + syminfo.ticker + " " + str.tostring(close, format.mintick)')
      && body.includes('if not na(svwap)\n        msg += " | sVWAP "') && body.includes('if not na(jpWide)\n        msg += " | wide " + str.tostring(jpWide, "#.0") + "%"')
      && body.includes('if not na(jpUp)\n        msg += " | gain "') && body.includes('msg += " | candle " + timeframe.period + " | jump " + str.tostring(jpN)\n    if jpWeak\n        msg += " | weak"\n')
      && body.includes('msg + " | vwap " + (use30 ? "30s" : "chart") + " | tf " + timeframe.period')
      && ['" | floor "', '" | roof "', '" | wide "', '" | wait "', '" | jump "', '"JUMP "'].every((x) => pine.split(x).length === 2)
      && sec.includes('\nif jpFire\n    alert(jpMsg(), alert.freq_once_per_bar_close)\n') && (sec.match(/^\s*alert\(/gm) ?? []).length === 1
      && code.lastIndexOf('alert(', code.indexOf('alert(plMsg(), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(jpMsg(), alert.freq_once_per_bar_close)')
      && pine.includes('\n// v68 (off): plotshape(jpShow and jpFire and not jpWeak, "JUMP (v64)", shape.labelup, location.belowbar, color.aqua, text = "JUMP", textcolor = color.black, size = size.small)\n'
        + '// v68 (off): plotshape(jpShow and jpFire and jpWeak, "JUMP, a wide band (v64)", shape.labelup, location.belowbar, color.gray, text = "jump", textcolor = color.white, size = size.tiny)')
      && (sec.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 0,
    order.map((x) => `${x}@${body.indexOf(x)}`).join(' '));

  // The dashboard
  const web = (f: string) => readFileSync(resolve(here, '../../web/src', f), 'utf8');
  const types = web('api/types.ts');
  const tag = web('components/common/TvStageTag.tsx');
  const side = web('components/screener/TvSetupsSidebar.tsx');
  const toasts = web('hooks/useScreenerAlerts.ts');
  const history = web('components/screener/SetupsHistoryTable.tsx');
  const bgs = [...tag.slice(tag.indexOf('export const TV_STAGE_STYLE'), tag.indexOf('\n};', tag.indexOf('export const TV_STAGE_STYLE'))).matchAll(/bg: '(#[0-9a-f]{6})'/g)].map((m) => m[1]);
  check('v64: the dashboard knows the stage — the type and its list, the fields on the setup info, a tag (JUMP, its own colour, dimmed when weak, the day\'s number, the candles), the lead line and the info text, the ⚙ menu\'s label, the history filter, a toast title, the bright sound; its row has its own thread by candle timeframe and stays live 15 minutes like a BRK',
    types.includes("| 'line' | 'jump' | 'pull' | 't2' | 't2h' | 'sqz';") && types.includes("'line', 'jump', 'pull', 't2', 't2h', 'sqz'];")
      && ['jump_floor', 'jump_roof', 'band_wide_pct', 'wait_n', 'jump_n'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(types))
      && tag.includes("\n  jump: { label: 'JUMP', color: '#ffffff', bg: '#2f54eb' },") && bgs.length === 19 && new Set(bgs).size === 19
      && tag.includes("s.stage === 'line' || s.stage === 'jump' || s.stage === 'pull' || s.stage === 't2') && s.weak === true;") && tag.includes("if (s.stage === 'jump') return s.weak ? null : s.jump_n ?? null;")
      && tag.includes("s.stage === 'line' || s.stage === 'jump' || s.stage === 'pull' || s.stage === 't2' || s.stage === 't2h' || s.stage === 'sqz') return s.candle_tf ? fmtTf(s.candle_tf) : null;")
      && tag.includes('export function jumpEventKey(') && tag.includes('export function jumpLeadText(') && tag.includes("  if (s.stage === 'jump') return jumpText(s);\n")
      && web('components/layout/AlertKindsMenu.tsx').includes("jump: 'JUMP (off the BB lower band)'")
      && history.includes("{ label: 'JUMP', value: 'jump' },") && history.includes("if (stageFilter === 'jump' && st !== 'jump') return false;")
      && history.includes("s.stage === 'jump' ? `|${s.candle_tf ?? ''}|${jumpEventKey(s)}`")
      && toasts.includes("if (s.stage === 'jump') {") && toasts.includes("line: 'LINE', jump: 'JUMP', pull: 'PULL', t2: '2T', t2h: '2T BY HAND', sqz: 'SQZ',") && toasts.includes("'tap', 'brk', 'line', 'jump', 'pull', 't2', 't2h', 'sqz'];")
      && side.includes("if (s.stage === 'jump') return `jp:${s.candle_tf ?? ''}`;") && side.includes('brk: 15, line: 30, jump: 15, pull: 15, t2: 20, t2h: 15, sqz: 20 } as const;')
      && side.includes("s.stage === 'jump' ? jumpLeadText(s, e.price)") && side.includes("(s.stage !== 'jump' || jumpEventKey(e.setup) === jumpEventKey(s))"),
    bgs.join(' '));
}

// PULL (script v65, 2026-12-16): Option A front-side pullback approaching a rising 20 EMA above session VWAP.
// Sent intrabar (`once_per_bar`) with the exact EMA price so the dashboard's 1-click Limit @ EMA button can rest a limit buy.
console.log('PULL: Option A front-side pullback approaching a rising 20 EMA above VWAP (v65, 2026-12-16)');
{
  const PULL_MSG = 'PULL NWGL 5.05 | sVWAP 3.95 (+27.8%) | mVWAP 3.80 (+32.9%) | yVWAP 4.10 (+23.2%) | ema 20 4.95 (+2.0%) | top 5.40 | slope +2.1% | usd5 3420.0K | gain +82.0% | candle 1 | pulls 1 | day high +88% | vwap 30s | tf 1';
  const PULL_WEAK_MSG = 'PULL DCX 0.22 | sVWAP 0.23 (-4.3%) | ema 20 0.22 (+0.0%) | top 0.25 | slope +0.4% | usd5 557.0K | gain +35.0% | candle 1 | pulls 0 | weak | day high +80% | vwap 30s | tf 1';
  const JUMP_EX = 'JUMP GNLN 1.12 | sVWAP 1.21 (-7.4%) | floor 1.06 | roof 1.149 | wide 7.3% | wait 1 | gain +131.0% | candle 3 | jump 1 | day high +262% | vwap 30s | tf 3';
  const BRK_EX = 'BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle 3 | brk 1 | day high +131% | vwap 30s | tf 3';
  const p = parseTvMessage(PULL_MSG);
  const w = parseTvMessage(PULL_WEAK_MSG);
  const jmp = parseTvMessage(JUMP_EX)!;
  const brk = parseTvMessage(BRK_EX)!;

  check('v65: a PULL message reads to every field — price, VWAP lines, EMA length/level/% distance, top, slope, 5m $ volume, day gain, candle, pulls N, day high, vwap, tf',
    p?.stage === 'pull' && p.ticker === 'NWGL' && p.price === 5.05 && p.svwap === 3.95 && p.spx_pct === 27.8
      && p.mvwap === 3.8 && p.px_pct === 32.9 && p.yvwap === 4.1 && p.ypx_pct === 23.2
      && p.ema_len === 20 && p.ema === 4.95 && p.ema_pct === 2.0 && p.brk_top === 5.4 && p.slope_pct === 2.1
      && p.usd5_k === 3420 && p.gain_pct === 82 && p.candle_tf === '1' && p.pull_n === 1 && p.weak === false
      && p.day_gain === 88 && p.vwap_src === '30s' && p.tf === '1', JSON.stringify(p));
  check('v65: a weak PULL reads `| weak`, `pulls 0`, small price and negative VWAP distance; other setups do not read `slope`, `usd5`, `pulls` or `ema_pct`',
    w?.stage === 'pull' && w.ticker === 'DCX' && w.price === 0.22 && w.weak === true && w.pull_n === 0
      && w.ema_len === 20 && w.ema === 0.22 && w.ema_pct === 0 && w.slope_pct === 0.4 && w.usd5_k === 557
      && w.svwap === 0.23 && w.spx_pct === -4.3 && w.mvwap === null && w.yvwap === null
      && isWeak(w) && !isWeak(p!) && WEAK_STAGES.has('pull')
      && [jmp, brk].every((x) => x.slope_pct === null && x.usd5_k === null && x.pull_n === null && x.ema_pct === null), JSON.stringify(w));
  check('v65: JSON body parses PULL by short or long names',
    (() => {
      const long = parseTvMessage({ stage: 'pull', ticker: 'NWGL', price: 5.05, ema_len: 20, ema: 4.95, ema_pct: 2.0, brk_top: 5.4, slope_pct: 2.1, usd5_k: 3420, gain_pct: 82, candle_tf: '1', pull_n: 1, tf: '1' });
      const short = parseTvMessage(JSON.stringify({ stage: 'PULL', ticker: 'NASDAQ:NWGL', price: 5.05, ema_len: 20, ema: 4.95, ema_pct: 2.0, top: 5.4, slope: 2.1, usd5: 3420, gain: 82, candle: '1', pulls: 1, tf: '1' }));
      const pick = (x: TvSetupSignal | null) => x && [x.stage, x.ticker, x.ema_len, x.ema, x.ema_pct, x.brk_top, x.slope_pct, x.usd5_k, x.gain_pct, x.pull_n, x.weak];
      return JSON.stringify(pick(long)) === JSON.stringify(['pull', 'NWGL', 20, 4.95, 2.0, 5.4, 2.1, 3420, 82, 1, false])
        && JSON.stringify(pick(short)) === JSON.stringify(pick(long));
    })());

  // Stage lists & gate
  check('v65: stage lists — 17 stages, 16 in menu with PULL after JUMP and before 2T/BROKEN; on by default; label PULL; own switch; pre-v65 stored list enables PULL and 2T',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.pull === 'PULL' && TV_STAGE_ORDER.length === 18
      && TV_STAGE_ORDER.indexOf('pull') === TV_STAGE_ORDER.indexOf('jump') + 1 && TV_STAGE_ORDER.indexOf('t2') === TV_STAGE_ORDER.indexOf('pull') + 1 && TV_STAGE_ORDER.indexOf('t2h') === TV_STAGE_ORDER.indexOf('t2') + 1 && TV_STAGE_ORDER.indexOf('sqz') === TV_STAGE_ORDER.indexOf('t2h') + 1 && TV_STAGE_ORDER.indexOf('broken') === TV_STAGE_ORDER.indexOf('sqz') + 1
      && DEFAULT_ANNOUNCED.includes('pull') && !TV_SETUP.quiet_stages.includes('pull') && stageSwitch('pull') === 'pull' && new TvSetupGate().announces('pull')
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'line', 'brk', 'jump', 'broken', 'held'], announced: ['pop'] })) === '["pop","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop']))) === '["pop"]');

  const T = 1_800_000_000;
  const strong = p!;
  check('v65: gate — strong PULL notifies on and off Momentum list; weak PULL is quiet; cap TV_SETUP.pl_cap === 2 (3rd quiet); 20s dup dropped; stage switch works',
    TV_SETUP.pl_cap === 2
      && new TvSetupGate().admit(strong, T, false, true) === 'notify' && new TvSetupGate().admit(strong, T, false, false) === 'notify'
      && new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(strong) && !pastCap({ ...strong, pull_n: 2 }) && pastCap({ ...strong, pull_n: 3 }) && !pastCap(w!)
      && new TvSetupGate().admit({ ...strong, pull_n: 2 }, T, false, false) === 'notify'
      && new TvSetupGate().admit({ ...strong, pull_n: 3 }, T, false, true) === 'quiet'
      && (() => {
        const k = new TvSetupGate();
        const dup = k.admit(strong, T, false, false) === 'notify' && k.admit(strong, T + 5, false, false) === 'drop'
          && k.admit({ ...jmp, ticker: 'NWGL' }, T + 5, false, false) === 'notify';
        k.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'pull'));
        return dup && k.admit({ ...strong, pull_n: 2 }, T + 60, false, true) === 'quiet';
      })());

  // pullFields & storedSetupFields
  const stored = storedSetupFields({ stage: 'pull', ...pullFields(strong) });
  check('v65: pullFields & storedSetupFields carry every PULL field and nothing on other stages',
    JSON.stringify(pullFields(strong)) === JSON.stringify({ candle_tf: '1', ema_len: 20, ema: 4.95, ema_pct: 2, brk_top: 5.4, slope_pct: 2.1, usd5_k: 3420, gain_pct: 82, pull_n: 1, weak: false })
      && [jmp, brk].every((x) => JSON.stringify(pullFields(x)) === '{}')
      && [jumpFields, brkFields, tapFields, popFields, popBandFields, turnFields, emaFields, vbFields].every((f) => JSON.stringify(f(strong)) === '{}')
      && stored.ema_len === 20 && stored.ema === 4.95 && stored.ema_pct === 2 && stored.brk_top === 5.4 && stored.slope_pct === 2.1
      && stored.usd5_k === 3420 && stored.gain_pct === 82 && stored.pull_n === 1 && stored.weak === false && storedStage({ stage: 'pull' }) === 'pull', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:NWGL', null);
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:DCX', null);
  check('v65: Telegram HTML names PULL, rising EMA 20 level, 5m $ volume, EMA slope, push high, day gain, VWAP lines, and weak note when filtered',
    html.startsWith('📐 🧲 <b>PULL</b>  <b>NWGL</b>  $5.05\n<i>pulling back toward rising EMA 20 $4.95 (+2.0%) (1m candles) — place resting limit at the EMA</i>')
      && html.includes('pull 1 today (first) · $3.4M / 5m · EMA slope +2.1% · push high $5.40 · up +82.0% on the day')
      && html.includes('sVWAP $3.95 (+27.8%) · mVWAP $3.80 (+32.9%) · yVWAP $4.10 (+23.2%)')
      && weakHtml.includes('not counted (0 PULLs today so far)') && weakHtml.includes('$557K / 5m')
      && weakHtml.includes('filtered as weak (failed Option A gate)'), `${html}\n---\n${weakHtml}`);

  // Poller, telegram slug, opp types
  const here = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(here, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(here, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v65: poller, telegram slug `tv_pull` and OpportunityAlert types wired for PULL',
    (pollerSrc.match(/\.\.\.pullFields\(sig\),/g) ?? []).length === 2
      && pollerSrc.includes("} else if (sig.stage === 'pull') {\n      console.log(`[tv-setup] PULL ${sig.ticker}")
      && pollerSrc.includes("&& sig.stage !== 'jump' && sig.stage !== 'pull' && !sqzFreeOfList(sig));")
      && telegramSrc.includes("\n  | 'tv_pull' ") && !alertDisabled('tv_pull')
      && ['ema_pct', 'slope_pct', 'usd5_k', 'pull_n'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(oppSrc)));

  // Pine script section 13 (v68: section 14 2T follows PULL)
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const sec = code.slice(code.indexOf('\nplOn       = input.bool('), code.indexOf('\nt2On        = input.bool('));
  const examples = pine.split('\n').map((x) => /^\/\/\s+(PULL [A-Z]+ [0-9.]+ \|.*)$/.exec(x)?.[1].trim()).filter((x): x is string => x != null);
  check('v65: the two PULL examples in the script comments parse to the pinned signals',
    examples.join('\n') === [PULL_MSG, PULL_WEAK_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([p, w]), examples.join(' ¦ '));
  check('v65–v68: PULL section (13) — 15 inputs (13 v65 + 2 v66 front-side gates), intrabar `plUsd5`, `plMaxOffHod`/`plMaxPulls`, v67 strong-intrabar/weak-on-close alert, 2 plots before 2T, no extra request.*',
    sec.length > 1500
      && sec.split('\n').filter((l) => /^pl\w+\s*=\s*input\./.test(l)).length === 15
      && sec.includes('plMaxOffHod = input.float(12.0,')
      && sec.includes('plMaxPulls  = input.int(2,')
      && sec.includes('bool  plOffHod = plMaxOffHod > 0 and (na(dayHigh) or dayHigh <= 0 or (dayHigh - plBasis) / dayHigh * 100 > plMaxOffHod)\n')
      && sec.includes('bool  plCapped = plMaxPulls > 0 and plN >= plMaxPulls\n')
      && sec.includes('float plUsd5Raw = math.sum(close * volume, 5)\nfloat plUsd5    = math.max(plUsd5Raw, nz(plUsd5Raw[1])) / 1000.0\n')
      && sec.includes('\nif plFire and (not plWeak or barstate.isconfirmed)\n    alert(plMsg(), alert.freq_once_per_bar)\n')
      && code.lastIndexOf('alert(', code.indexOf('alert(t2Msg(), alert.freq_once_per_bar)') - 1) === code.indexOf('alert(plMsg(), alert.freq_once_per_bar)')
      && (sec.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 2
      && sec.trimEnd().endsWith('plotshape(plShow and plFire and plWeak, "PULL, weak (v65)", shape.labelup, location.belowbar, color.gray, text = "pull", textcolor = color.white, size = size.tiny)')
      && !/request\./.test(sec) && (code.match(/request\.(security|security_lower_tf)\(/g) ?? []).length === 11);

  // Dashboard + 1-click Limit @ EMA wiring
  const web = (f: string) => readFileSync(resolve(here, '../../web/src', f), 'utf8');
  const tag = web('components/common/TvStageTag.tsx');
  const side = web('components/screener/TvSetupsSidebar.tsx');
  const bridgeApi = web('api/twsBridge.ts');
  check('v65: dashboard wires PULL stage, #13c2c2 tag, lead text, history filter, and 1-click Limit @ EMA (`entry: \'limit\'`)',
    tag.includes("\n  pull: { label: 'PULL', color: '#141414', bg: '#13c2c2' },")
      && tag.includes('export function pullEventKey(') && tag.includes('export function pullLeadText(') && tag.includes("  if (s.stage === 'pull') return pullText(s);\n")
      && web('components/layout/AlertKindsMenu.tsx').includes("pull: 'PULL (Option A 20 EMA pullback)'")
      && web('components/screener/SetupsHistoryTable.tsx').includes("{ label: 'PULL', value: 'pull' },")
      && side.includes("if (s.stage === 'pull') return `pl:${s.candle_tf ?? ''}`;")
      && side.includes('limitPrice: limitLevelOf(s), ') && side.includes("const level = s.stage === 'pull' ? s.ema : s.stage === 't2h' ? s.half_px : null;")
      && bridgeApi.includes("export type BridgeEntry = 'now' | 'stop' | 'limit';"));
}

// 2T (script v68, 2026-12-21): 15m 2-consecutive EMA 7 touch -> 3rd-candle Projected EMA heads-up (Momentum-only).
console.log('2T: 15m 2-consecutive EMA 7 touch -> 3rd-candle Projected EMA heads-up (v68, 2026-12-21)');
{
  const T2_MSG = '2T JUNS 2.75 | sVWAP 2.65 (+3.8%) | mVWAP 2.10 (+31.0%) | yVWAP 2.40 (+14.6%) | ema 7 2.60 (+5.8%) | proj 2.74 | slope +4.2% | usd30 4820.0K | gain +185.0% | rem 3m | candle 15 | t2 1 | day high +240% | vwap 30s | tf 1';
  const T2_WEAK_MSG = '2T DCX 0.55 | sVWAP 0.60 (-8.3%) | ema 7 0.54 (+1.9%) | proj 0.55 | slope +1.1% | usd30 320.0K | gain +25.0% | rem 0m | candle 15 | t2 0 | weak | day high +45% | vwap 30s | tf 1';
  const PULL_EX = 'PULL NWGL 5.05 | sVWAP 3.95 (+27.8%) | ema 20 4.95 (+2.0%) | top 5.40 | slope +2.1% | usd5 3420.0K | gain +82.0% | candle 1 | pulls 1 | day high +88% | vwap 30s | tf 1';
  // v72 (2026-12-22), OMSW 12-18 17:45 Tashkent as the script would send it: weak for the run's shape alone, so by hand
  const T2_HAND_MSG = '2T OMSW 0.8112 | sVWAP 0.7349 (+10.4%) | ema 7 0.6446 (+25.8%) | proj 0.6863 | slope +9.4% | usd30 28531.0K | gain +58.4% | rem 0m | candle 15 | t2 0 | weak | hand 1 | why steep+high | day high +70% | vwap 30s | tf 1';
  const t = parseTvMessage(T2_MSG);
  const w = parseTvMessage(T2_WEAK_MSG);
  const h = parseTvMessage(T2_HAND_MSG);
  const pl = parseTvMessage(PULL_EX)!;

  check('v68: a 2T message reads to every field — price, VWAP lines, EMA 7/% distance, proj, slope, usd30, day gain, rem Nm, candle 15, t2 N, day high, vwap, tf',
    t?.stage === 't2' && t.ticker === 'JUNS' && t.price === 2.75 && t.svwap === 2.65 && t.spx_pct === 3.8
      && t.mvwap === 2.1 && t.px_pct === 31 && t.yvwap === 2.4 && t.ypx_pct === 14.6
      && t.ema_len === 7 && t.ema === 2.6 && t.ema_pct === 5.8 && t.proj_ema === 2.74 && t.slope_pct === 4.2
      && t.usd30_k === 4820 && t.gain_pct === 185 && t.rem_min === 3 && t.candle_tf === '15' && t.t2_n === 1
      && t.weak === false && t.day_gain === 240 && t.vwap_src === '30s' && t.tf === '1', JSON.stringify(t));
  check('v68: a weak 2T reads `| weak`, `t2 0`, `rem 0m`, sub-$1 price and negative VWAP distance; PULL does not read `proj`, `usd30`, `rem` or `t2`',
    w?.stage === 't2' && w.ticker === 'DCX' && w.price === 0.55 && w.weak === true && w.t2_n === 0 && w.rem_min === 0
      && w.ema_len === 7 && w.ema === 0.54 && w.ema_pct === 1.9 && w.proj_ema === 0.55 && w.slope_pct === 1.1 && w.usd30_k === 320
      && w.svwap === 0.6 && w.spx_pct === -8.3 && w.mvwap === null && w.yvwap === null
      && isWeak(w) && !isWeak(t!) && WEAK_STAGES.has('t2')
      && pl.proj_ema === null && pl.usd30_k === null && pl.rem_min === null && pl.t2_n === null, JSON.stringify(w));
  check('v68: JSON body parses 2T by short or long names (`2t` or `t2`)',
    (() => {
      const long = parseTvMessage({ stage: 't2', ticker: 'JUNS', price: 2.75, ema_len: 7, ema: 2.6, ema_pct: 5.8, proj_ema: 2.74, slope_pct: 4.2, usd30_k: 4820, gain_pct: 185, rem_min: 3, candle_tf: '15', t2_n: 1, tf: '1' });
      const short = parseTvMessage(JSON.stringify({ stage: '2T', ticker: 'NASDAQ:JUNS', price: 2.75, ema_len: 7, ema: 2.6, ema_pct: 5.8, proj: 2.74, slope: 4.2, usd30: 4820, gain: 185, rem: 3, candle: '15', t2: 1, tf: '1' }));
      const pick = (x: TvSetupSignal | null) => x && [x.stage, x.ticker, x.ema_len, x.ema, x.ema_pct, x.proj_ema, x.slope_pct, x.usd30_k, x.gain_pct, x.rem_min, x.t2_n, x.weak];
      return JSON.stringify(pick(long)) === JSON.stringify(['t2', 'JUNS', 7, 2.6, 5.8, 2.74, 4.2, 4820, 185, 3, 1, false])
        && JSON.stringify(pick(short)) === JSON.stringify(pick(long));
    })());

  // Stage lists & gate
  check('v68: stage lists — 17 stages, 16 in menu with 2T after PULL and before BROKEN; on by default; label 2T; own switch; pre-v68 stored list enables 2T',
    Object.keys(TV_STAGE_LABEL).length === 19 && TV_STAGE_LABEL.t2 === '2T' && TV_STAGE_ORDER.length === 18
      && TV_STAGE_ORDER.indexOf('t2') === TV_STAGE_ORDER.indexOf('pull') + 1 && TV_STAGE_ORDER.indexOf('t2h') === TV_STAGE_ORDER.indexOf('t2') + 1 && TV_STAGE_ORDER.indexOf('sqz') === TV_STAGE_ORDER.indexOf('t2h') + 1 && TV_STAGE_ORDER.indexOf('broken') === TV_STAGE_ORDER.indexOf('sqz') + 1
      && DEFAULT_ANNOUNCED.includes('t2') && !TV_SETUP.quiet_stages.includes('t2') && stageSwitch('t2') === 't2' && new TvSetupGate().announces('t2')
      && JSON.stringify(readStoredStages({ known: ['pullback', 'cross', 'retest', 'ema', 'band', 'turn', 'pop', 'back', 'tap', 'line', 'brk', 'jump', 'pull', 'broken', 'held'], announced: ['pop', 'pull'] })) === '["pop","pull","t2","t2h","sqz"]'
      && JSON.stringify(readStoredStages(storedStages(['pop', 'pull']))) === '["pop","pull"]');

  const T = 1_800_000_000;
  const strong = t!;
  check('v68: gate — strong 2T notifies ONLY on Momentum list (off-Momentum is quiet); weak 2T is quiet; cap TV_SETUP.t2_cap === 2 (3rd quiet); 20s dup dropped; stage switch works',
    TV_SETUP.t2_cap === 2
      && new TvSetupGate().admit(strong, T, false, true) === 'notify'
      && new TvSetupGate().admit(strong, T, false, false) === 'quiet'
      && new TvSetupGate().admit(w!, T, false, true) === 'quiet' && new TvSetupGate().admit(w!, T, false, false) === 'quiet'
      && !pastCap(strong) && !pastCap({ ...strong, t2_n: 2 }) && pastCap({ ...strong, t2_n: 3 }) && !pastCap(w!)
      && new TvSetupGate().admit({ ...strong, t2_n: 2 }, T, false, true) === 'notify'
      && new TvSetupGate().admit({ ...strong, t2_n: 3 }, T, false, true) === 'quiet'
      && (() => {
        const k = new TvSetupGate();
        const dup = k.admit(strong, T, false, true) === 'notify' && k.admit(strong, T + 5, false, true) === 'drop'
          && k.admit({ ...pl, ticker: 'JUNS' }, T + 5, false, true) === 'notify';
        k.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 't2'));
        return dup && k.admit({ ...strong, t2_n: 2 }, T + 60, false, true) === 'quiet';
      })());

  // t2Fields & storedSetupFields
  const stored = storedSetupFields({ stage: 't2', ...t2Fields(strong) });
  check('v68: t2Fields & storedSetupFields carry every 2T field and nothing on other stages',
    JSON.stringify(t2Fields(strong)) === JSON.stringify({ candle_tf: '15', ema_len: 7, ema: 2.6, ema_pct: 5.8, proj_ema: 2.74, slope_pct: 4.2, usd30_k: 4820, gain_pct: 185, rem_min: 3, t2_n: 1, weak: false })
      && JSON.stringify(t2Fields(pl)) === '{}'
      && [pullFields, jumpFields, brkFields, tapFields, popFields, popBandFields, turnFields, emaFields, vbFields].every((f) => JSON.stringify(f(strong)) === '{}')
      && stored.candle_tf === '15' && stored.ema_len === 7 && stored.ema === 2.6 && stored.ema_pct === 5.8
      && stored.proj_ema === 2.74 && stored.slope_pct === 4.2 && stored.usd30_k === 4820 && stored.gain_pct === 185
      && stored.rem_min === 3 && stored.t2_n === 1 && stored.weak === false && storedStage({ stage: 't2' }) === 't2', JSON.stringify(stored));

  // Telegram
  const html = formatTvSetupAlert(strong, 'NASDAQ:JUNS', { change_pct: 185, grade: 'A', float_m: 3.1 });
  const weakHtml = formatTvSetupAlert(w!, 'NASDAQ:DCX', null);
  check('v68: Telegram HTML names 2T, 15m EMA 7, countdown, Projected EMA, 30m $ volume, EMA slope, day gain, VWAP lines, and weak note when filtered',
    html.startsWith('⭐ 📐 2️⃣ <b>2T</b>  <b>JUNS</b>  $2.75\n<i>2 consecutive 15m touches of rising EMA 7 $2.60 (+5.8%) (candle #2 closes in ~3m · Proj EMA $2.74) — if candle #2 holds EMA, rest limit at Projected EMA</i>')
      && html.includes('2T 1 today (first) · $4.8M / 30m · EMA slope +4.2% · up +185.0% on the day')
      && html.includes('sVWAP $2.65 (+3.8%) · mVWAP $2.10 (+31.0%) · yVWAP $2.40 (+14.6%)')
      && weakHtml.includes('candle #2 closed') && weakHtml.includes('not counted (0 2Ts today so far)')
      && weakHtml.includes('$320K / 30m') && weakHtml.includes('filtered as weak (failed 2T gate)'), `${html}\n---\n${weakHtml}`);

  // Poller, telegram slug, opp types
  const here = dirname(fileURLToPath(import.meta.url));
  const pollerSrc = readFileSync(resolve(here, '../src/services/poller.ts'), 'utf8');
  const telegramSrc = readFileSync(resolve(here, '../src/services/telegram.ts'), 'utf8');
  const oppSrc = readFileSync(resolve(here, '../src/services/opportunity-alerts.ts'), 'utf8');
  check('v68: poller, telegram slug `tv_t2` and OpportunityAlert types wired for 2T (and 2T is NOT exempt from offscreen_silent)',
    (pollerSrc.match(/\.\.\.t2Fields\(sig\),/g) ?? []).length === 2
      && pollerSrc.includes("} else if (sig.stage === 't2' || sig.stage === 't2h') {\n") && pollerSrc.includes("\n      console.log(`[tv-setup] 2T ${sig.ticker}")
      && !pollerSrc.includes("sig.stage !== 't2'")
      && telegramSrc.includes("\n  | 'tv_t2' ") && !alertDisabled('tv_t2')
      && ['proj_ema', 'usd30_k', 'rem_min', 't2_n'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(oppSrc)));

  // Pine script section 14
  const pine = readFileSync(resolve(here, '../../web/src/tv/mvwap-bb-setup.pine'), 'utf8');
  const code = pine.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const sec = code.slice(code.indexOf('\nt2On        = input.bool('));
  const examples = pine.split('\n').map((x) => /^\/\/\s+(2T [A-Z]+ [0-9.]+ \|.*)$/.exec(x)?.[1].trim()).filter((x): x is string => x != null);
  check('v68: the two 2T examples in the script comments, and (v72) the by-hand one after them, parse to the pinned signals',
    examples.join('\n') === [T2_MSG, T2_WEAK_MSG, T2_HAND_MSG].join('\n')
      && JSON.stringify(examples.map((m) => parseTvMessage(m))) === JSON.stringify([t, w, h]), examples.join(' ¦ '));
  check('v68–v72: 2T section (14) is last — 20 inputs (16 v68 + 2 v70 + 1 v71 t2C1SlopeMin=1.0 + 1 v72 t2HandOn), causal 15m bucket aggregator (zero request.*), v69 clean-trend candle #1, v70 early-PM & parabolic-slope + v71 flat-c1 weak flags, non-double-counting Projected EMA, strong-intrabar/weak-on-close alert, 2 plots last',
    sec.length > 2000
      && sec.split('\n').filter((l) => /^t2\w+\s*=\s*input\./.test(l)).length === 20
      && sec.includes('t2MinPx     = input.float(0.0,')
      && sec.includes('t2VwapOn    = input.bool(true,')
      && sec.includes('t2EarlyMin  = input.int(12,')
      && sec.includes('t2FromHour  = input.int(7,')
      && sec.includes('t2SlopeMax   = input.float(5.0,')
      && sec.includes('t2C1SlopeMin = input.float(1.0,')
      && sec.includes('int   t2Bucket = int(time / (t2TfSec * 1000))')
      && sec.includes('var bool         t2PrevAbove  = false')
      && sec.includes('var float        t2PrevSlope  = na')
      && sec.includes('bool t2CleanC1 = t2PrevAbove and not na(t2EmaF1) and not na(t2EmaS1) and t2EmaF1 > t2EmaS1 and t2O >= t2EmaF1')
      && sec.includes('t2PrevTouch := newDay ? false : (t2CleanC1 and t2L <= t2EmaF1 * (1.0 + t2TouchPct / 100.0) and t2C >= t2EmaF1)')
      && sec.includes('t2PrevAbove := newDay ? false : (not na(t2EmaF1) and t2C >= t2EmaF1)')
      && sec.includes('t2PrevSlope := newDay ? na : (not na(t2EmaFPrev) and t2EmaFPrev > 0 and not na(t2EmaF1) ? (t2EmaF1 / t2EmaFPrev - 1.0) * 100.0 : na)')
      && sec.includes('bool  t2EarlyPm  = t2Mins < t2FromHour * 60')
      && sec.includes('bool  t2SlopeCap = t2SlopeMax > 0 and not (t2Slope < t2SlopeMax)')
      && sec.includes('bool  t2C1Flat   = t2C1SlopeMin > 0 and not (t2PrevSlope >= t2C1SlopeMin)')
      && sec.includes('float t2ProjRaw     = math.max(t2NextAtClose, t2EmaFLive + t2NextBoost)')
      && sec.includes('\nif t2Fire and (not t2Weak or barstate.isconfirmed)\n    alert(t2Msg(), alert.freq_once_per_bar)\n')
      && code.lastIndexOf('alert(') === code.indexOf('alert(t2Msg(), alert.freq_once_per_bar)')
      && (sec.match(/^(?:plot|plotshape)\(/gm) ?? []).length === 2
      && code.trimEnd().endsWith('plotshape(t2Show and t2Fire and t2Weak and not t2Hand, "2T, weak (v68)", shape.labelup, location.belowbar, color.gray, text = "2t", textcolor = color.white, size = size.tiny)')
      && !/request\./.test(sec) && (code.match(/request\.(security|security_lower_tf)\(/g) ?? []).length === 11);

  // Dashboard wiring (Momentum-only: NOT in isFreePop or pingedOnAnyName)
  const web = (f: string) => readFileSync(resolve(here, '../../web/src', f), 'utf8');
  const tag = web('components/common/TvStageTag.tsx');
  const side = web('components/screener/TvSetupsSidebar.tsx');
  const toasts = web('hooks/useScreenerAlerts.ts');
  check('v68: dashboard wires 2T stage, #73d13d tag, lead text, history filter, toast/sound, and keeps 2T Momentum-only (not in isFreePop/pingedOnAnyName)',
    tag.includes("\n  t2: { label: '2T', color: '#141414', bg: '#73d13d' },")
      && !tag.slice(tag.indexOf('export function isFreePop('), tag.indexOf('\n}', tag.indexOf('export function isFreePop('))).includes("'t2'")
      && tag.includes('export function t2EventKey(') && tag.includes('export function t2LeadText(') && tag.includes("  if (s.stage === 't2') return t2Text(s);\n")
      && web('components/layout/AlertKindsMenu.tsx').includes("t2: '2T (15m 2-touch EMA 7, Momentum)'")
      && web('components/screener/SetupsHistoryTable.tsx').includes("{ label: '2T', value: 't2' },")
      && toasts.includes("if (s.stage === 't2') {")
      && side.includes("if (s.stage === 't2') return `t2:${s.candle_tf ?? '15'}`;")
      && side.includes("s.stage === 't2' ? t2LeadText(s)")
      && !side.slice(side.indexOf('function pingedOnAnyName('), side.indexOf('\n}', side.indexOf('function pingedOnAnyName('))).includes("'t2'"));
}

// 2T by hand (script v72, 2026-12-22): a 2T whose only fault is the shape of the run. The operator, on OMSW, JUNS and WFF of
// 12-18: "such clean moves should be caught, at least by manual trading, but automation should work as-is, with those rules".
console.log('2T by hand: a 2T for the operator\'s eyes, never the automation\'s (v72, 2026-12-22)');
{
  const MSG = '2T OMSW 0.8112 | sVWAP 0.7349 (+10.4%) | ema 7 0.6446 (+25.8%) | proj 0.6863 | slope +9.4% | usd30 28531.0K | gain +58.4% | rem 0m | candle 15 | t2 0 | weak | hand 1 | why steep+high | day high +70% | vwap 30s | tf 1';
  const h = parseTvMessage(MSG)!;
  check('v72: `| hand N` makes a "2T …" message the stage `t2h`: not weak, with its number, what kept it from being green, and the 2T\'s readings',
    h.stage === 't2h' && h.weak === false && !isWeak(h) && h.hand_n === 1 && h.hand_why === 'steep+high' && h.ticker === 'OMSW' && h.price === 0.8112
      && h.ema_len === 7 && h.ema === 0.6446 && h.proj_ema === 0.6863 && h.slope_pct === 9.4 && h.usd30_k === 28531 && h.gain_pct === 58.4 && h.rem_min === 0
      && h.candle_tf === '15' && h.t2_n === 0 && h.svwap === 0.7349 && h.spx_pct === 10.4 && h.day_gain === 70 && h.vwap_src === '30s' && h.tf === '1', JSON.stringify(h));
  check('v72: `| weak` stands before `| hand`, so a server that doesn\'t know it reads a weak 2T and keeps it quiet (the piece taken out: a weak `t2`)',
    MSG.indexOf('| weak |') < MSG.indexOf('| hand 1') && (() => {
      const old = parseTvMessage(MSG.replace(' | hand 1 | why steep+high', ''))!;
      return old.stage === 't2' && isWeak(old) && new TvSetupGate().admit(old, 1_800_000_000, false, true) === 'quiet';
    })());
  check('v72: the reasons are read as known words in any number; an unknown one is dropped, and a message without them is still by hand',
    parseTvMessage(MSG.replace('steep+high', 'vwap'))!.hand_why === 'vwap' && parseTvMessage(MSG.replace('steep+high', 'steep+high+vwap'))!.hand_why === 'steep+high+vwap'
      && parseTvMessage(MSG.replace('steep+high', 'constructor+high'))!.hand_why === 'high' && parseTvMessage(MSG.replace(' | why steep+high', ''))!.hand_why === null
      && parseTvMessage(MSG.replace(' | why steep+high', ''))!.stage === 't2h'
      && handWhyText('steep+high') === 'EMA too steep, far below the high' && handWhyText('vwap') === 'under the VWAP' && handWhyText(null) === null && handWhyText('x') === null);
  check('v72: only a 2T can be by hand: `| hand 1` on a PULL or a POP changes nothing, and JSON names it by its stage or by `hand`',
    parseTvMessage('PULL NWGL 5.05 | ema 20 4.95 (+2.0%) | pulls 1 | hand 1')!.stage === 'pull' && parseTvMessage('POP NWGL 5.05 | pop 1 | hand 1')!.stage === 'pop'
      && parseTvMessage({ stage: 't2h', ticker: 'OMSW', price: 0.8112, hand: 2, why: 'high', weak: true })!.stage === 't2h'
      && parseTvMessage({ stage: '2T', ticker: 'OMSW', price: 0.8112, hand: 2, weak: true })!.stage === 't2h'
      && isWeak(parseTvMessage({ stage: 't2h', ticker: 'OMSW', weak: true })!) === false);
  check('v72: the halfway price is the middle of the price and the projected EMA, on the tick; none when either is missing or the EMA is over the price',
    halfwayPrice(0.8112, 0.6863) === 0.7488 && halfwayPrice(3, 2.82) === 2.91 && halfwayPrice(null, 1) === null && halfwayPrice(1, null) === null && halfwayPrice(1, 1.2) === null && halfwayPrice(0, 0) === null);
  const f = t2Fields(h);
  const stored = storedSetupFields({ stage: 't2h', ...f });
  check('v72: its fields are the 2T\'s and its own three, with no `t2_n` and no `weak`; a stored row gives them back; a green 2T carries none of the three',
    JSON.stringify(f) === JSON.stringify({ candle_tf: '15', ema_len: 7, ema: 0.6446, ema_pct: 25.8, proj_ema: 0.6863, slope_pct: 9.4, usd30_k: 28531, gain_pct: 58.4, rem_min: 0, hand_n: 1, hand_why: 'steep+high', half_px: 0.7488 })
      && Object.entries(f).every(([k, v]) => stored[k] === v) && storedStage({ stage: 't2h' }) === 't2h'
      && !('hand_n' in t2Fields({ ...h, stage: 't2' })) && [pullFields, jumpFields, brkFields, tapFields, popFields, popBandFields, turnFields, emaFields, vbFields].every((g) => JSON.stringify(g(h)) === '{}'), JSON.stringify(f));

  // The gate: Momentum only, its own switch, its own cap, and never in a green 2T's way
  const T = 1_800_000_000;
  const green = parseTvMessage('2T OMSW 0.8112 | ema 7 0.6446 (+25.8%) | proj 0.6863 | slope +4.4% | usd30 28531.0K | gain +58.4% | rem 3m | candle 15 | t2 1 | tf 1')!;
  check('v72: announced on our Momentum list only; the fourth of a stock\'s day is quiet (TV_SETUP.t2h_cap === 3); a second delivery is dropped',
    TV_SETUP.t2h_cap === 3 && new TvSetupGate().admit(h, T, false, true) === 'notify' && new TvSetupGate().admit(h, T, false, false) === 'quiet'
      && !pastCap({ ...h, hand_n: 3 }) && pastCap({ ...h, hand_n: 4 }) && new TvSetupGate().admit({ ...h, hand_n: 4 }, T, false, true) === 'quiet'
      && (() => { const g = new TvSetupGate(); return g.admit(h, T, false, true) === 'notify' && g.admit(h, T + 5, false, true) === 'drop'; })());
  check('v72: its ⚙ switch is its own, on by default: off, the green 2T still rings; the green one\'s off, this one still rings',
    stageSwitch('t2h') === 't2h' && DEFAULT_ANNOUNCED.includes('t2h') && TV_STAGE_LABEL.t2h === '2T BY HAND' && !WEAK_STAGES.has('t2h') && (() => {
      const a = new TvSetupGate(); a.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 't2h'));
      const b = new TvSetupGate(); b.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 't2'));
      return a.admit(h, T, false, true) === 'quiet' && a.admit(green, T, false, true) === 'notify' && b.admit(h, T, false, true) === 'notify' && b.admit(green, T, false, true) === 'quiet';
    })() && JSON.stringify(readStoredStages(storedStages(['t2']))) === '["t2"]');
  check('v72: a green 2T and a by-hand one of the same stock, seconds apart, are two events: neither is the other\'s re-delivery',
    (() => { const g = new TvSetupGate(); return g.admit(h, T, false, true) === 'notify' && g.admit(green, T + 5, false, true) === 'notify'; })());

  // The phone
  const html = formatTvSetupAlert(h, 'NASDAQ:OMSW', { change_pct: 58.4, grade: 'A', float_m: 2.2 });
  check('v72: the phone message says it is by hand and why, the halfway level first, and promises no entry at the EMA',
    html.startsWith('⭐ 📐 ✋ <b>2T BY HAND</b>  <b>OMSW</b>  $0.8112\n<i>2 15m touches of a rising EMA 7, candle #2 closed over it — not for the automation: EMA too steep, far below the high. Look at the chart, your call</i>\nhalfway <b>$0.7488</b> · Proj EMA $0.6863 · EMA 7 $0.6446 (+25.8%)\n1 today (first) · $28.5M / 30m · EMA slope +9.4% · up +58.4% on the day')
      && !html.includes('rest limit at Projected EMA') && !html.includes('weak'), html);

  // The script: the green 2T's rule is untouched, and the by-hand label sits inside the weak branch, at the last sub-bar
  const here = dirname(fileURLToPath(import.meta.url));
  const src = (f2: string) => readFileSync(resolve(here, f2), 'utf8');
  const code = src('../../web/src/tv/mvwap-bb-setup.pine').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const weakBranch = code.slice(code.indexOf('            else if t2LastSub\n'), code.indexOf('\nt2Msg() =>'));
  const greenBranch = code.slice(code.indexOf('            if not t2IsWeak\n'), code.indexOf('            else if t2LastSub\n'));
  check('v72: the test that makes a 2T green reads as in v71, names nothing of the by-hand one, and the green branch sets nothing of it',
    code.includes('\n            bool  t2IsWeak   = t2EarlyPm or t2C1Flat or (t2MinPx > 0 and not (t2C >= t2MinPx)) or (t2MinUsd > 0 and not (t2Usd30 >= t2MinUsd)) or (t2SlopeMin > 0 and not (t2Slope >= t2SlopeMin)) or t2SlopeCap or (t2MaxOffHod > 0 and not (t2OffHod <= t2MaxOffHod)) or t2BelowV or (t2GainMin > 0 and not (t2Up >= t2GainMin)) or t2Capped\n')
      && greenBranch.length > 200 && !/t2Hand|t2ShapeOnly/.test(greenBranch) && greenBranch.includes('                t2N        += 1\n'));
  check('v72: by hand = the run\'s shape (steep, far under the high, under the VWAP) and nothing else of the weak tests, in the weak branch alone; it takes no green number',
    code.includes('\n            bool  t2ShapeOnly = (t2SlopeCap or t2Far or t2BelowV) and not t2RestWeak\n')
      && code.includes('\n            bool  t2RestWeak = t2EarlyPm or t2C1Flat or (t2MinPx > 0 and not (t2C >= t2MinPx)) or (t2MinUsd > 0 and not (t2Usd30 >= t2MinUsd)) or (t2SlopeMin > 0 and not (t2Slope >= t2SlopeMin)) or (t2GainMin > 0 and not (t2Up >= t2GainMin))\n')
      && weakBranch.includes('                if t2HandOn and t2ShapeOnly\n                    t2Hand    := true\n                    t2HandN   += 1\n') && !/t2N\s+\+=/.test(weakBranch)
      && (code.match(/t2Hand\s+:= true/g) ?? []).length === 1 && code.includes('\nif newDay\n    t2N         := 0\n    t2HandN     := 0\n'));
  check('v72: the message says `| weak` first, then `| hand N | why …`; the amber mark is the green one\'s plot in another colour, the gray one leaves it out',
    code.includes('    if t2Weak\n        msg += " | weak"\n    if t2Hand\n        msg += " | hand " + str.tostring(t2HandN) + " | why " + t2HandWhy\n')
      && code.includes('\nplotshape(t2Show and t2Fire and (not t2Weak or t2Hand), "2T (v68)", shape.labelup, location.belowbar, t2Hand ? #faad14 : #73d13d, text = "2T",'));

  // The dashboard and the poller
  const web = (f2: string) => src(`../../web/src/${f2}`);
  const tag = web('components/common/TvStageTag.tsx');
  const side = web('components/screener/TvSetupsSidebar.tsx');
  const toasts = web('hooks/useScreenerAlerts.ts');
  const hist = web('components/screener/SetupsHistoryTable.tsx');
  check('v72: the dashboard has it as a stage of its own — amber like its mark, its number, its lead line and text, its thread, the ⚙ switch, the history filter, a toast; on the Momentum list only',
    tag.includes("\n  t2h: { label: '2T ✋', color: '#141414', bg: '#faad14' },") && tag.includes("if (s.stage === 't2h') return s.hand_n ?? null;") && tag.includes("  if (s.stage === 't2h') return t2hText(s);\n")
      && side.includes("if (s.stage === 't2h') return `t2h:${s.candle_tf ?? '15'}`;") && side.includes("s.stage === 't2h' ? t2hLeadText(s)") && side.includes("(s.stage !== 't2h' || t2hEventKey(e.setup) === t2hEventKey(s))")
      && web('components/layout/AlertKindsMenu.tsx').includes("t2h: '2T ✋ by hand (amber, for your eyes)'") && hist.includes("{ label: '2T ✋', value: 't2h' },") && toasts.includes("if (s.stage === 't2h') {")
      && ['hand_n', 'half_px'].every((k) => new RegExp(`\\n  ${k}\\?: number \\| null;`).test(web('api/types.ts')))
      && !tag.slice(tag.indexOf('export function isFreePop('), tag.indexOf('\n}', tag.indexOf('export function isFreePop('))).includes("'t2h'"));
  check('v72: its card has the halfway limit alone, a click on it rests the buy at `half_px`, and the 2T\'s own `15m` buttons stay the green one\'s',
    side.includes("      : s.stage === 't2h' ? headBuy({ buy: `buy:${e.id}`, stop: `stop:${e.id}`, limit: `limit:${e.id}` }, null, t.limitText, t.sending, (entry) => buyRow(c, entry))\n")
      && side.includes("tws.buy(e.id, { ...req, entry: 'limit', limit_price: level });") && side.includes("ownOrder != null || s.stage !== 't2' || !c.live")
      && web('api/twsBridge.ts').includes("level === 'half' ? `½ ${bridgePx(limit)}` : `@ ${bridgePx(limit)}`"));
  check('v72: the poller logs it by its reason and number, and the phone slug is `tv_t2h`',
    src('../src/services/poller.ts').includes("sig.stage === 't2h' ? ` · by hand (${sig.hand_why ?? '?'}) · hand ${sig.hand_n ?? '?'}` : ''") && src('../src/services/telegram.ts').includes("\n  | 'tv_t2h' ") && !alertDisabled('tv_t2h'));
  // The helper trades `pull` and `t2` alone (tools/tws-bridge/src/auto.ts); its own tests say what it does with a `t2h`.
  check('v72: the automation\'s door is shut to it: the helper\'s trading paths take `pull` and `t2`, and no other stage',
    src('../../../tools/tws-bridge/src/auto.ts').includes('if (setup.stage !== "pull" && setup.stage !== "t2") return;'));
}

// SQZ (bb-ema-distance.pine v2.3, 2026-12-26): Fresh Squeeze Expansion on 5m (or chart tf) — Upper BB minus EMA
// distance crossed above Signal out of a tight prior squeeze. Momentum-only, cap 3/day, own ⚙ switch, never auto-traded.
console.log('SQZ: BB-EMA Distance Fresh Squeeze Expansion (bb-ema-distance.pine v2.3, 2026-12-26)');
{
  const MSG = 'SQZ HTCR 2.30 | ema 20 2.21 (+4.1%) | dist 6.2% | sig 5.4% | low 3.8% | candle 5 | sqz 1 | tf 5';
  const s = parseTvMessage(MSG)!;
  check('sqz: parses every field — price, EMA 20 + % distance, dist, sig, coil low, candle tf, day count, tf',
    s.stage === 'sqz' && s.ticker === 'HTCR' && s.price === 2.3 && s.ema_len === 20 && s.ema === 2.21 && s.ema_pct === 4.1
      && s.dist_pct === 6.2 && s.sig_pct === 5.4 && s.sqz_low_pct === 3.8 && s.candle_tf === '5' && s.sqz_n === 1 && s.tf === '5', JSON.stringify(s));
  check('sqz: falls back candle_tf to tf when `| candle` is omitted; JSON parses short and long keys; ticker named SQZ works',
    parseTvMessage('SQZ HTCR 2.30 | dist 6.2% | sig 5.4% | low 3.8% | sqz 1 | tf 5')!.candle_tf === '5'
      && parseTvMessage('SQZ SQZ 1.50 | dist 5.0% | sig 4.2% | low 2.1% | sqz 2 | tf 5')!.ticker === 'SQZ'
      && parseTvMessage('SQZ SQZ 1.50 | dist 5.0% | sig 4.2% | low 2.1% | sqz 2 | tf 5')!.sqz_n === 2
      && parseTvMessage({ stage: 'sqz', ticker: 'NASDAQ:HTCR', price: 2.3, ema_len: 20, ema: 2.21, ema_pct: 4.1, dist: 6.2, sig: 5.4, low: 3.8, sqz: 1, tf: '5' })!.dist_pct === 6.2
      && parseTvMessage({ stage: 'SQZ', ticker: 'HTCR', price: 2.3, dist_pct: 6.2, sig_pct: 5.4, sqz_low_pct: 3.8, sqz_n: 1, tf: '5' })!.sqz_low_pct === 3.8);
  const f = sqzFields(s);
  const stored = storedSetupFields({ stage: 'sqz', ...f });
  check('sqz: sqzFields and storedSetupFields round-trip every SQZ field and return {} for other stages',
    JSON.stringify(f) === JSON.stringify({ candle_tf: '5', ema_len: 20, ema: 2.21, ema_pct: 4.1, dist_pct: 6.2, sig_pct: 5.4, sqz_low_pct: 3.8, sqz_n: 1 })
      && Object.entries(f).every(([k, v]) => stored[k] === v) && storedStage({ stage: 'sqz' }) === 'sqz'
      && [t2Fields, pullFields, jumpFields, brkFields, tapFields, popFields, popBandFields, turnFields, emaFields, vbFields].every((g) => JSON.stringify(g(s)) === '{}')
      && JSON.stringify(sqzFields(parseTvMessage('PULL NWGL 5.05 | ema 20 4.95 (+2.0%) | pulls 1 | tf 1')!)) === '{}', JSON.stringify(f));
  const T = 1_800_000_000;
  const s15 = parseTvMessage('SQZ HTCR 2.30 | ema 20 2.21 (+4.1%) | dist 6.2% | sig 5.4% | low 3.8% | candle 15 | sqz 1 | tf 15')!;
  const s30 = parseTvMessage('SQZ HTCR 2.30 | ema 20 2.21 (+4.1%) | dist 6.2% | sig 5.4% | low 3.8% | candle 30 | sqz 1 | tf 30')!;
  const s1h = parseTvMessage('SQZ CYPH 8.50 | ema 20 8.10 (+4.9%) | dist 6.5% | sig 5.1% | low 3.4% | candle 60 | sqz 1 | tf 60')!;
  const s2h = parseTvMessage('SQZ CYPH 8.50 | ema 20 8.10 (+4.9%) | dist 6.5% | sig 5.1% | low 3.4% | candle 120 | sqz 1 | tf 120')!;
  const s4h = parseTvMessage('SQZ CYPH 8.50 | ema 20 8.10 (+4.9%) | dist 6.5% | sig 5.1% | low 3.4% | candle 240 | sqz 1 | tf 240')!;
  const s1d = parseTvMessage('SQZ CYPH 8.50 | ema 20 8.10 (+4.9%) | dist 6.5% | sig 5.1% | low 3.4% | candle D | sqz 1 | tf D')!;
  check('sqz: gate is Momentum-only up to 2h (5m/15m/30m/1h/2h), free of list at >= 4h (4h/D), capped at 3/day, drops 20s dups, and answers to its own ⚙ switch',
    TV_SETUP.sqz_cap === 3 && stageSwitch('sqz') === 'sqz' && DEFAULT_ANNOUNCED.includes('sqz') && TV_STAGE_LABEL.sqz === 'SQZ'
      && !sqzFreeOfList(s) && !sqzFreeOfList(s15) && !sqzFreeOfList(s30)
      && !sqzFreeOfList(s1h) && !sqzFreeOfList(s2h) && sqzFreeOfList(s4h) && sqzFreeOfList(s1d)
      && new TvSetupGate().admit(s, T, false, true) === 'notify' && new TvSetupGate().admit(s, T, false, false) === 'quiet'
      && new TvSetupGate().admit(s15, T, false, false) === 'quiet' && new TvSetupGate().admit(s30, T, false, false) === 'quiet'
      && new TvSetupGate().admit(s1h, T, false, false) === 'quiet' && new TvSetupGate().admit(s1h, T, false, true) === 'notify'
      && new TvSetupGate().admit(s2h, T, false, false) === 'quiet' && new TvSetupGate().admit(s2h, T, false, true) === 'notify'
      && new TvSetupGate().admit(s4h, T, false, false) === 'notify' && new TvSetupGate().admit(s1d, T, false, false) === 'notify'
      && !pastCap({ ...s, sqz_n: 3 }) && pastCap({ ...s, sqz_n: 4 }) && new TvSetupGate().admit({ ...s, sqz_n: 4 }, T, false, true) === 'quiet'
      && new TvSetupGate().admit({ ...s4h, sqz_n: 4 }, T, false, false) === 'quiet'
      && (() => { const g = new TvSetupGate(); return g.admit(s, T, false, true) === 'notify' && g.admit(s, T + 5, false, true) === 'drop'; })()
      && (() => { const g = new TvSetupGate(); return g.admit(s15, T, false, true) === 'notify' && g.admit(s2h, T + 5, false, true) === 'notify' && g.admit(s4h, T + 5, false, false) === 'notify'; })()
      && (() => { const g = new TvSetupGate(); g.setAnnounced(TV_STAGE_ORDER.filter((x) => x !== 'sqz')); return g.admit(s, T, false, true) === 'quiet' && g.admit(s4h, T, false, false) === 'quiet'; })());
  const html = formatTvSetupAlert(s, 'NASDAQ:HTCR', { change_pct: 96.7, grade: 'A', float_m: 3.1 });
  check('sqz: Telegram HTML formats SQZ with dist, sig, coil, EMA, Momentum line, and links',
    html.startsWith('⭐ 📐 🟢 <b>SQZ</b>  <b>HTCR</b>  $2.30\n<i>5m fresh squeeze expansion — BB↑ − EMA 20 crossed above Signal out of a tight coil</i>\ndist <b>+6.2%</b> · sig +5.4% · coil 3.8%\n1 today (first) · EMA 20 $2.21 (+4.1%)')
      && html.includes('⭐ <b>on Momentum</b> · grade A · now +96.7% · float 3.1M'), html);
  const here = dirname(fileURLToPath(import.meta.url));
  const src = (f2: string) => readFileSync(resolve(here, f2), 'utf8');
  const pine = src('../../web/src/tv/bb-ema-distance.pine');
  check('sqz: bb-ema-distance.pine v2.14 emits structured SQZ alert() on bar close with quality filters, optional MACD-free flat-base gate, optional min day gain % gate, direct squeeze-floor breakout, 4-bar ignition latch, DWM session pass & green/gray dots',
    pine.includes('sendSqzAl       = input.bool(true, "Send SQZ webhook alert (on bar close)"')
      && pine.includes('sqzAlertMinDist = input.float(4.0, "Webhook: min distance at cross (%)"')
      && pine.includes('sqzAlertNoAh    = input.bool(true, "Webhook: skip After-Hours (04:00–16:00 ET only)"')
      && pine.includes('sqzAlertMinVolX = input.float(2.0, "Webhook: min volume vs 20-bar avg (×)"')
      && pine.includes('sqzAlertMinUsdK = input.float(0.0, "Webhook: min bar $ volume ($K)"')
      && pine.includes('sqzAlertMaxOffHi = input.float(15.0, "Webhook: max % below 40-bar high (0 = off)"')
      && pine.includes('sqzAlertMinPrice = input.float(0.0, "Webhook: min price ($)"')
      && pine.includes('sqzAlertRthOnly  = input.bool(false, "Webhook: RTH only (09:30–16:00 ET, skip Pre-Market)"')
      && pine.includes('sqzAlert1hBaseMax = input.float(0.0, "Webhook: flat-base max range % (0 = off)"')
      && pine.includes('sqzAlertMinDayGain = input.float(0.0, "Webhook: min day gain % (0 = off)"')
      && pine.includes('htfBaseTf = timeframe.in_seconds() < 3600 ? "60" : timeframe.period')
      && pine.includes('base1hAlertOk = sqzAlert1hBaseMax <= 0.0 or (h1BaseTight and h1BaseCoil and h1BaseBreak and h1Bullish and atSessHigh)')
      && pine.includes('prevDayClose = request.security(dSym, "D", close[1], gaps = barmerge.gaps_off, lookahead = barmerge.lookahead_on)')
      && pine.includes('dayGainOk    = sqzAlertMinDayGain <= 0.0 or (not na(dayChgPct) and dayChgPct >= sqzAlertMinDayGain)')
      && !pine.includes('timeframe.in_seconds() >= 3600')
      && !pine.includes('ta.macd(')
      && pine.includes('sqzFloorBrk = not sqzFired and xSqzFloor and bullish and emaRising')
      && pine.includes('inAlertSess  = timeframe.isdwm or')
      && pine.includes('sqzDotCol = sqzGreenRaw ? color.new(#52c41a, 0) : color.new(#b2b5be, 20)')
      && pine.includes('msg += " | vol " + str.tostring(volRatio, "0.0") + "x"')
      && parseTvMessage('SQZ HTCR 2.30 | ema 20 2.21 (+4.1%) | dist 6.2% | sig 5.4% | low 3.8% | vol 2.8x | candle 15 | sqz 1 | tf 15')!.vol_x === 2.8
      && pine.includes('alert(msg, alert.freq_once_per_bar_close)')
      && pine.includes('string msg = "SQZ " + syminfo.ticker + " " + str.tostring(close, format.mintick)')
      && src('../src/services/telegram.ts').includes("\n  | 'tv_sqz' ") && !alertDisabled('tv_sqz')
      && src('../src/services/poller.ts').includes("} else if (sig.stage === 'sqz') {"));
}

// A timeframe input left on "Chart" (2026-12-09): the script holds an empty string for it, so `| candle ` arrives with
// nothing after it. The operator's 1-minute alert of v60 was created with the POP's and the BRK's timeframes on "Chart".
// The candles are then the chart's own, the alert's `tf`.
console.log('A timeframe input on "Chart": an empty `candle` piece is the alert\'s own timeframe (2026-12-09)');
{
  const POP_CHART = 'POP SVRE 2.3 | sVWAP 1.7 (+35.3%) | mVWAP 1.41 (+63.1%) | sma 15 1.95 (+17.9%) | ran 18.4% | vol 27.6x | rvol1 48210 | rvol5 11975 | bbw 5.4 | bbo 1.8 | body 8.97 | high 2.35 | candle  | pop 1 | day high +45% | vwap 30s | tf 1';
  const LINE_CHART = 'LINE TWG 1.71 | sVWAP 1.7 (+0.6%) | top 1.9 | push 20.3% | pvol 11.5x | pull 11.8% | off basis | gain +127.0% | candle  | lines 1 | day high +131% | vwap 30s | tf 1';
  const BRK_CHART = 'BRK TWG 1.93 | sVWAP 1.71 (+12.9%) | top 1.9 | push 20.3% | pvol 11.5x | pull 14.2% | bars 31 | off basis | gain +127.0% | candle  | brk 1 | day high +131% | vwap 30s | tf 1';
  const p = parseTvMessage(POP_CHART);
  const l = parseTvMessage(LINE_CHART);
  const b = parseTvMessage(BRK_CHART);
  check('an empty `candle` piece reads as the alert\'s `tf` on a POP, a LINE and a BRK, and every piece after it is still read (the day\'s number, the day high, the VWAP source)',
    p?.stage === 'pop' && p.candle_tf === '1' && p.tf === '1' && p.pop_n === 1 && p.pop_high === 2.35 && p.day_gain === 45 && p.vwap_src === '30s'
      && l?.stage === 'line' && l.candle_tf === '1' && l.line_n === 1 && l.day_gain === 131
      && b?.stage === 'brk' && b.candle_tf === '1' && b.brk_n === 1 && b.base_n === 31, JSON.stringify([p?.candle_tf, l?.candle_tf, b?.candle_tf]));
  check('…on any alert timeframe, seconds too; the piece at the message\'s end; a BACK and a TAP the same',
    parseTvMessage(LINE_CHART.replace('tf 1', 'tf 10'))?.candle_tf === '10' && parseTvMessage(LINE_CHART.replace('tf 1', 'tf 30S'))?.candle_tf === '30S'
      && parseTvMessage('BRK TWG 1.93 | top 1.9 | off basis | brk 1 | tf 5 | candle ')?.candle_tf === '5'
      && parseTvMessage('BACK SVRE 2.01 | sma 15 1.98 (+1.5%) | ran 18.4% | candle  | back 1 | since 4 | green 1 | touched 1.98 | at close | tf 1')?.candle_tf === '1'
      && parseTvMessage('TAP EVRL 1.45 | sVWAP 1.5 (-3.3%) | line session | mid 1.43 (+1.4%) | drop 4.1% | gain +45.0% | usd 35.2K | candle  | tap 1 | since 3 | tf 1')?.candle_tf === '1');
  check('…a named timeframe is read as sent, whatever the alert\'s; a message with no `candle` piece keeps none; with no `tf` either there is nothing to read',
    parseTvMessage(LINE_CHART.replace('candle ', 'candle 3'))?.candle_tf === '3' && parseTvMessage(LINE_CHART.replace('candle ', 'candle 10').replace('tf 1', 'tf 3'))?.candle_tf === '10'
      && parseTvMessage('PULLBACK SAIQ 6.2 | sVWAP 6.16 (+0.7%) | mVWAP 4.1 (+51.2%) | line session | touch 2 | peak +17% | day high +336% | tf 1')?.candle_tf === null
      && parseTvMessage('LINE TWG 1.71 | top 1.9 | off basis | candle  | lines 1')?.candle_tf === null);
  check('…so its texts name the candles ("1m candles", not "? candles") and the gate\'s key carries them',
    formatTvSetupAlert(l!, 'NASDAQ:TWG', null).includes('(1m candles)') && formatTvSetupAlert(b!, 'NASDAQ:TWG', null).includes('(1m candles)')
      && formatTvSetupAlert(p!, 'NASDAQ:SVRE', null).includes('above its 1m basis (SMA 15)') && !formatTvSetupAlert(p!, 'NASDAQ:SVRE', null).includes('? basis')
      && (() => { const k = new TvSetupGate(); return k.admit(l!, 1_800_000_000, false, false) === 'notify' && k.admit({ ...l!, candle_tf: '5', tf: '5' }, 1_800_000_001, false, false) === 'notify'; })());
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll tv-setup checks passed');
