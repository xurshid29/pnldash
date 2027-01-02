import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SQZ_CONFIG,
  SQZ_BAR_SEC,
  SQZ_TF_STR,
  SqzScanner,
  detectSqzBars,
  isEtEthSec,
  parseYahoo1hFrom15mChart,
  selectActionableSqz,
  toSqzTvSignal,
  type SqzBar,
} from '../src/services/sqz-scanner.js';
import { formatTvSetupAlert, sqzFields, type TvSetupSignal } from '../src/services/tv-setups.js';

// Build 32 ETH 1h coil bars (16 bars/day across 2 sessions) ending right before `targetPopOpenUtc`
// so the pop candle(s) land at exact ET wall-clock hours without crossing weekends.
function makeEthCoilThenPop(
  targetPopOpenUtc: number,
  popCloses: number[],
  basePrice = 2.0,
  coilBars = 32,
): SqzBar[] {
  const coilTimes: number[] = [];
  let t = targetPopOpenUtc - SQZ_BAR_SEC;
  while (coilTimes.length < coilBars) {
    if (isEtEthSec(t)) coilTimes.push(t);
    t -= SQZ_BAR_SEC;
  }
  coilTimes.reverse();

  const bars: SqzBar[] = coilTimes.map((openTs, i) => ({
    openTs,
    closeTs: openTs + SQZ_BAR_SEC,
    close: basePrice + (i % 2 === 0 ? 0.005 : -0.005),
  }));
  let pt = targetPopOpenUtc;
  for (const close of popCloses) {
    while (!isEtEthSec(pt)) pt += SQZ_BAR_SEC;
    bars.push({ openTs: pt, closeTs: pt + SQZ_BAR_SEC, close });
    pt += SQZ_BAR_SEC;
  }
  return bars;
}

// 2026-12-30 (Wed) ET open hours (EST = UTC-5):
//   08:00 ET = 13:00Z, 09:00 ET = 14:00Z, 10:00 ET = 15:00Z, 11:00 ET = 16:00Z,
//   12:00 ET = 17:00Z, 15:00 ET = 20:00Z, 16:00 ET = 21:00Z
const ET_0800 = Math.floor(Date.parse('2026-12-30T13:00:00Z') / 1000);
const ET_0900 = Math.floor(Date.parse('2026-12-30T14:00:00Z') / 1000);
const ET_1000 = Math.floor(Date.parse('2026-12-30T15:00:00Z') / 1000);
const ET_1100 = Math.floor(Date.parse('2026-12-30T16:00:00Z') / 1000);
const ET_1200 = Math.floor(Date.parse('2026-12-30T17:00:00Z') / 1000);
const ET_1500 = Math.floor(Date.parse('2026-12-30T20:00:00Z') / 1000);
const ET_1600 = Math.floor(Date.parse('2026-12-30T21:00:00Z') / 1000);

// 1. Exact detection on tight coil -> 1h RTH breakout bar (10:00–11:00 ET, dist >= 4.0%)
{
  assert.equal(SQZ_BAR_SEC, 3600);
  assert.equal(SQZ_TF_STR, '60');
  const bars = makeEthCoilThenPop(ET_1000, [2.16]);
  const snap = detectSqzBars(bars);
  assert.equal(snap.signals.length, 1, 'should fire 1 1h RTH SQZ on clean breakout out of tight coil');
  const det = snap.signals[0];
  assert.equal(det.barIndex, bars.length - 1);
  assert.equal(det.sqzN, 1);
  assert.ok(det.distPct >= 4.0, `expected distPct >= 4.0, got ${det.distPct}`);
  assert.ok(det.distPct > det.sigPct, 'dist must cross above sig');
  assert.ok(det.lowPct <= 8.0, `expected prior coil <= 8%, got ${det.lowPct}`);
  assert.ok(det.emaPct > 0, 'bullish close >= ema20');

  const tvSig = toSqzTvSignal('evrl', det);
  assert.equal(tvSig.stage, 'sqz');
  assert.equal(tvSig.ticker, 'EVRL');
  assert.equal(tvSig.candle_tf, '60');
  assert.equal(tvSig.tf, '60');
  assert.equal(tvSig.ema_len, 20);
  assert.equal(tvSig.sqz_n, 1);
  const fields = sqzFields(tvSig);
  assert.ok(fields.dist_pct != null && fields.dist_pct >= 4.0);
  assert.ok(fields.sig_pct != null);
  assert.ok(fields.sqz_low_pct != null && fields.sqz_low_pct <= 8.0);
  assert.ok(fields.ema != null && fields.ema > 0);
  const tgText = formatTvSetupAlert(tvSig, 'NASDAQ:EVRL', null);
  assert.ok(tgText.includes('SQZ') && tgText.includes('EVRL') && tgText.includes('1h'), `expected 1h in alert: ${tgText}`);
}

// 2. RTH-only & After-Hours suppression: 08:00 ET, 09:00 ET, and 16:00 ET all suppressed by default
{
  const pm08 = makeEthCoilThenPop(ET_0800, [2.16]);
  assert.equal(detectSqzBars(pm08).signals.length, 0, '08:00 ET Pre-Market 1h SQZ must be suppressed');
  assert.equal(detectSqzBars(pm08, { ...DEFAULT_SQZ_CONFIG, rthOnly: false }).signals.length, 1, '08:00 ET fires when rthOnly=false');

  const pm09 = makeEthCoilThenPop(ET_0900, [2.16]);
  assert.equal(detectSqzBars(pm09).signals.length, 0, '09:00–10:00 ET bar (open < 09:30 ET) must match Pine RTH-only and be suppressed');

  const rth15 = makeEthCoilThenPop(ET_1500, [2.16]);
  assert.equal(detectSqzBars(rth15).signals.length, 1, '15:00–16:00 ET closing-hour RTH bar must fire');

  const ah16 = makeEthCoilThenPop(ET_1600, [2.16]);
  assert.equal(detectSqzBars(ah16).signals.length, 0, '16:00+ ET After-Hours 1h SQZ must be suppressed');
  assert.equal(
    detectSqzBars(ah16, { ...DEFAULT_SQZ_CONFIG, noAfterHours: false, rthOnly: false }).signals.length,
    1,
    '16:00 ET fires only when both noAfterHours=false and rthOnly=false',
  );
}

// 3. Pine v2.9 4-bar latch: quiet micro-cross followed 2 bars later by real >= 2x volume ignition fires ONCE
{
  const bars = makeEthCoilThenPop(ET_1000, [2.04, 2.05, 2.18], 2.0, 32).map((b, idx, arr) => ({
    ...b,
    // Bars 0..31 baseline vol=10k; bar 32 (micro-cross) vol=10k (1x); bar 33 vol=12k; bar 34 (ignition) vol=40k (3.9x)
    volume: idx === arr.length - 1 ? 40_000 : 10_000,
  }));
  const snap = detectSqzBars(bars);
  assert.equal(snap.signals.length, 1, '4-bar latch should emit once on delayed >=2x volume ignition bar');
  assert.equal(snap.signals[0].barIndex, bars.length - 1);
  assert.ok((snap.signals[0].volX ?? 0) >= 2.0);
}

// 3b. Pine v2.11 direct squeeze-floor breakout (APVO case): dist creeps above sig inside the <=4% coil
// for 6 quiet bars (expiring the 4-bar latch), then bursts >4% on volume -> fires ONCE on the breakout bar
{
  // Start 6 hours before 10:00 ET with gentle creep inside <=4% coil, then 10:00 ET breakout to 2.22, then 11:00 ET follow-through
  const creep = [2.02, 2.025, 2.03, 2.035, 2.04, 2.045, 2.22, 2.30];
  const bars = makeEthCoilThenPop(ET_1000 - 6 * SQZ_BAR_SEC, creep, 2.0, 32).map((b, idx, arr) => ({
    ...b,
    // Only the 10:00 ET breakout bar (idx === arr.length - 2) and follow-through have >=2x volume
    volume: idx >= arr.length - 2 ? 40_000 : 10_000,
  }));
  const snap = detectSqzBars(bars);
  assert.equal(snap.signals.length, 1, 'APVO-style squeeze-floor breakout after >4 quiet bars should fire ONCE');
  assert.equal(snap.signals[0].barIndex, bars.length - 2, 'should fire on the exact 4% breakout bar, not follow-through');
  assert.ok(snap.signals[0].distPct >= 4.0);
}

// 4. parseYahoo1hFrom15mChart: aggregates 4x15m into whole-hour 1h ETH bars, sums vol, drops open/weekend/overnight
{
  const h1 = ET_1000;
  const h2 = ET_1100; // still open at nowSec = ET_1100 + 900
  const sunTs = Math.floor(Date.parse('2026-12-27T15:00:00Z') / 1000);
  const overnightTs = Math.floor(Date.parse('2026-12-30T07:00:00Z') / 1000); // 02:00 ET (overnight)
  const nowSec = h2 + 900;
  const parsed = parseYahoo1hFrom15mChart(
    {
      chart: {
        result: [{
          timestamp: [
            sunTs,
            overnightTs,
            h1, h1 + 60, // duplicate tick in same 15m sub-bar (must not double-count vol)
            h1 + 900,
            h1 + 1800,
            h1 + 2700,
            h2,
          ],
          indicators: {
            quote: [{
              high:   [1.5, 1.9, 2.05, 2.06, 2.15, null, 2.12, 2.5],
              close:  [1.5, 1.9, 2.00, 2.02, 2.10, null, 2.08, 2.4],
              volume: [100, 200, 1000, 1200, 3000, 500,  2000, 4000],
            }],
          },
        }],
      },
    },
    nowSec,
  );
  assert.ok(parsed && parsed.length === 1, 'only closed weekday ETH 1h bar kept');
  assert.equal(parsed[0].openTs, h1);
  assert.equal(parsed[0].closeTs, h1 + SQZ_BAR_SEC);
  assert.equal(parsed[0].high, 2.15, 'max high across 15m sub-bars');
  assert.equal(parsed[0].close, 2.08, 'latest closed 15m sub-bar close wins');
  assert.equal(parsed[0].volume, 1200 + 3000 + 2000, 'volume sums distinct 15m sub-bars without double-counting duplicate ticks');
}

// 5. selectActionableSqz: live vs cold-start catch-up vs blow-off & broken guards
{
  const barsEarly = makeEthCoilThenPop(ET_1000, [2.16, 2.18]);
  const snapEarly = detectSqzBars(barsEarly);
  assert.equal(snapEarly.signals.length, 1);
  const sigClose = barsEarly[barsEarly.length - 2].closeTs; // 11:00 ET
  const nowCatchup = sigClose + 30 * 60; // 11:30 ET (within 60m catch-up window, 1 bar back)

  assert.equal(selectActionableSqz(snapEarly, nowCatchup, false, 2.19), null);
  const pickEarly = selectActionableSqz(snapEarly, nowCatchup, true, 2.19);
  assert.ok(pickEarly && pickEarly.catchup === true, 'cold-start catch-up should fire when early');
  assert.equal(selectActionableSqz(snapEarly, nowCatchup, true, 1.95), null, 'below EMA20 blocked');
  assert.equal(selectActionableSqz(snapEarly, nowCatchup, true, 2.60), null, 'stretched >+15% over EMA20 blocked');

  const barsBlowOff = makeEthCoilThenPop(ET_1000, [2.16, 2.85]);
  const snapBlowOff = detectSqzBars(barsBlowOff);
  assert.ok((snapBlowOff.lastBar?.distPct ?? 0) > 16, 'test fixture must exceed 16% dist');
  const nowBlow = barsBlowOff[barsBlowOff.length - 2].closeTs + 1800;
  assert.equal(selectActionableSqz(snapBlowOff, nowBlow, true, 2.85), null, 'blow-off catch-up blocked');
}

// 6. SqzScanner lifecycle: boot safety, PM silence, RTH cold-start arrival, 1h sweep, 16:00 ET closing sweep, TV ownership
async function testScannerLifecycle() {
  const barsA = makeEthCoilThenPop(ET_1000, [2.16]);
  const h10Close = barsA[barsA.length - 1].closeTs; // 11:00 ET
  const barsB = makeEthCoilThenPop(ET_1000, [2.16, 2.18]);

  let clock = ET_0800 + 30; // 08:00:30 ET (Pre-Market)
  const fetched: string[] = [];
  const emitted: TvSetupSignal[] = [];

  const scanner = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (ticker) => {
      fetched.push(ticker);
      if (ticker === 'AAA' || ticker === 'TVOK') return barsA;
      if (ticker === 'EVRL') return barsB;
      return null;
    },
  });
  scanner.setDeliver(async (sig) => {
    emitted.push(sig);
    return true;
  });

  // Boot poll seeds without fetching or emitting
  await scanner.onCycle([{ ticker: 'AAA', price: 2.16, vol_5min: 50_000 }], true);
  assert.equal(fetched.length, 0);
  assert.equal(emitted.length, 0);

  // Pre-Market cycle at 08:00:30 ET: must NOT fetch or emit anything under RTH-only
  await scanner.onCycle([{ ticker: 'PMONLY', price: 2.16, vol_5min: 50_000 }], false);
  assert.equal(fetched.length, 0, 'Pre-Market cycle must perform zero Yahoo fetches under rthOnly');
  assert.equal(emitted.length, 0);

  scanner.noteExternalSqz('TVOK', h10Close + 2);

  // Mid-RTH arrival at 11:30 ET: EVRL arrives right after 10:00-11:00 ET SQZ -> catch-up fires!
  clock = h10Close + 30 * 60;
  await scanner.onCycle(
    [
      { ticker: 'AAA', price: 2.16, vol_5min: 50_000 },
      { ticker: 'TVOK', price: 2.16, vol_5min: 50_000 },
      { ticker: 'EVRL', price: 2.19, vol_5min: 50_000 },
    ],
    false,
  );
  assert.equal(emitted.length, 1, `expected only EVRL to emit, got ${emitted.map((e) => e.ticker)}`);
  assert.equal(emitted[0].ticker, 'EVRL');
  assert.equal(emitted[0].tf, '60');
  assert.equal(emitted[0].candle_tf, '60');
  assert.equal(scanner.status().tf, '1h');
  assert.equal(scanner.status().rth_only, true);
  assert.equal(scanner.status().catchup_emitted_today, 1);

  assert.equal(scanner.wasEmittedForBar('EVRL', h10Close + 10), true);
  assert.equal(scanner.wasEmittedForBar('EVRL', h10Close + SQZ_BAR_SEC + 2), false);

  await scanner.onCycle([{ ticker: 'EVRL', price: 2.20, vol_5min: 50_000 }], false);
  assert.equal(emitted.length, 1);

  // 1h boundary sweep at 12:00 ET: skips TVSENT (already on TV), waits sweepDelaySec=25, catches NEWB
  const barsNew = makeEthCoilThenPop(ET_1100, [2.16]);
  const h11Close = barsNew[barsNew.length - 1].closeTs; // 12:00 ET
  const scanner2 = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (ticker) => {
      fetched.push(ticker);
      return ticker === 'NEWB' || ticker === 'TVSENT' ? barsNew : null;
    },
  });
  const emitted2: TvSetupSignal[] = [];
  scanner2.setDeliver(async (sig) => { emitted2.push(sig); return true; });

  clock = h11Close - 30;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.0, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.0, vol_5min: 50_000 },
  ], true);

  scanner2.noteExternalSqz('TVSENT', h11Close + 2);

  clock = h11Close + 15;
  fetched.length = 0;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.16, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.equal(fetched.length, 0, 'sweep must wait until sweepDelaySec=25');

  clock = h11Close + 28;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.16, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.deepEqual(fetched, ['NEWB'], 'TVSENT must be skipped before Yahoo fetch');
  assert.equal(emitted2.length, 1);
  assert.equal(emitted2[0].ticker, 'NEWB');
  assert.equal(scanner2.wasEmittedForBar('NEWB', h11Close + 35), true, 'late TV webhook for NEWB deduped');

  // Closing-bell sweep at 16:00:30 ET must still sweep the 15:00–16:00 ET RTH bar!
  const barsClosing = makeEthCoilThenPop(ET_1500, [2.16]);
  const h15Close = barsClosing[barsClosing.length - 1].closeTs; // 16:00 ET
  const fetchedClose: string[] = [];
  const emittedClose: TvSetupSignal[] = [];
  const scannerClose = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (t) => {
      fetchedClose.push(t);
      return barsClosing;
    },
  });
  scannerClose.setDeliver(async (sig) => { emittedClose.push(sig); return true; });
  clock = h15Close - 60; // 15:59 ET boot
  await scannerClose.onCycle([{ ticker: 'CLSR', price: 2.0, vol_5min: 50_000 }], true);
  clock = h15Close + 30; // 16:00:30 ET
  await scannerClose.onCycle([{ ticker: 'CLSR', price: 2.16, vol_5min: 50_000 }], false);
  assert.deepEqual(fetchedClose, ['CLSR'], '15:00–16:00 ET closing-hour bar must sweep at 16:00:30 ET');
  assert.equal(emittedClose.length, 1);
  assert.equal(emittedClose[0].ticker, 'CLSR');

  // Boot-seeded TV tickers, any-stage TV webhook tickers, and thin <$30K names are skipped
  const barsNext = makeEthCoilThenPop(ET_1200, [2.16]);
  const h12Close = barsNext[barsNext.length - 1].closeTs; // 13:00 ET
  const fetched3: string[] = [];
  const scanner3 = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (t) => {
      fetched3.push(t);
      return barsNext;
    },
  });
  const emitted3: TvSetupSignal[] = [];
  scanner3.setDeliver(async (sig) => { emitted3.push(sig); return true; });
  clock = h12Close - 60;
  scanner3.seedTvWatched(['MI']);
  await scanner3.onCycle([
    { ticker: 'MI', price: 0.27, vol_5min: 200_000 },
    { ticker: 'SPPL', price: 3.0, vol_5min: 200_000 },
    { ticker: 'THIN', price: 0.27, vol_5min: 4_000 },
    { ticker: 'FRESH', price: 2.16, vol_5min: 50_000 },
  ], true);
  scanner3.noteTvWatched('SPPL', h12Close - 30);
  clock = h12Close + 30;
  await scanner3.onCycle([
    { ticker: 'MI', price: 0.27, vol_5min: 200_000 },
    { ticker: 'SPPL', price: 3.0, vol_5min: 200_000 },
    { ticker: 'THIN', price: 0.27, vol_5min: 4_000 },
    { ticker: 'FRESH', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.deepEqual(fetched3, ['FRESH'], 'MI, SPPL, and THIN must all be skipped');
  assert.equal(emitted3.length, 1);
  assert.equal(emitted3[0].ticker, 'FRESH');

  // Verify micro-graze (dist - sig < 0.5%) and past-cap (sqzN > 3) are rejected
  const syntheticSnap = {
    lastBar: {
      barIndex: 40, openTs: h12Close - SQZ_BAR_SEC, closeTs: h12Close,
      close: 2.16, ema20: 2.0, distPct: 4.24, sigPct: 3.98,
    },
    signals: [{
      barIndex: 40, openTs: h12Close - SQZ_BAR_SEC, closeTs: h12Close,
      close: 2.16, ema20: 2.0, emaPct: 8.0, distPct: 4.24, sigPct: 3.98, lowPct: 2.4,
      volX: 3.0, offHi40Pct: 2.0, sqzN: 1, etDate: '2026-12-30',
    }],
  };
  assert.equal(selectActionableSqz(syntheticSnap, h12Close + 30, false, 2.16), null, '0.26% chop graze must be blocked');
  const syntheticPastCap = {
    ...syntheticSnap,
    signals: [{ ...syntheticSnap.signals[0], distPct: 6.5, sigPct: 4.0, sqzN: 4 }],
  };
  assert.equal(selectActionableSqz(syntheticPastCap, h12Close + 30, false, 2.16), null, 'sqz #4 past cap must be blocked');

  // Verify default v2.9 gates: sub-$1 blocked, deep backside (>15% below 40-bar high) blocked, weak vol (<2x) blocked
  const subDollar = makeEthCoilThenPop(ET_1000, [0.54], 0.50);
  assert.equal(detectSqzBars(subDollar).signals.length, 0, 'sub-$1 blocked by minPrice=1.0');
  const backside = makeEthCoilThenPop(ET_1000, [2.16], 2.0);
  backside[10].high = 3.20;
  assert.equal(detectSqzBars(backside).signals.length, 0, 'deep backside (>15% off 40-bar high) blocked');
  const weakVol = makeEthCoilThenPop(ET_1000, [2.16], 2.0).map((b, idx, arr) => ({
    ...b,
    volume: idx === arr.length - 1 ? 10_000 : 20_000,
  }));
  assert.equal(detectSqzBars(weakVol).signals.length, 0, 'dead 0.5x vol blocked by minVolX=2.0');
  const surgeVol = makeEthCoilThenPop(ET_1000, [2.16], 2.0).map((b, idx, arr) => ({
    ...b,
    volume: idx === arr.length - 1 ? 50_000 : 20_000,
  }));
  const surgeSnap = detectSqzBars(surgeVol);
  assert.equal(surgeSnap.signals.length, 1, '2.5x volume surge passes');
  assert.equal(toSqzTvSignal('HTCR', surgeSnap.signals[0]).vol_x, 2.5);
}

// 7. Real-data check: aggregate saved HTCR Yahoo 5m fixture into 1h ETH bars and verify RTH detections
function testHtcr1hFixture() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fixture = path.resolve(here, 'research/ema-vwap/data/yahoo5m/HTCR.json.gz');
  if (!fs.existsSync(fixture)) return;
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(fixture)).toString('utf8')) as Array<[number, number, number, number, number, number]>;
  const byHour = new Map<number, SqzBar>();
  for (const b of raw) {
    if (typeof b[0] !== 'number' || typeof b[4] !== 'number' || !(b[4] > 0)) continue;
    if (!isEtEthSec(b[0])) continue;
    const openTs = Math.floor(b[0] / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    const prev = byHour.get(openTs);
    byHour.set(openTs, {
      openTs,
      closeTs: openTs + SQZ_BAR_SEC,
      high: Math.max(prev?.high ?? 0, b[2] || b[4]),
      close: b[4],
      volume: (prev?.volume ?? 0) + (b[5] || 0),
    });
  }
  const bars1h = [...byHour.values()].sort((a, b) => a.openTs - b.openTs);
  const snap = detectSqzBars(bars1h);
  assert.ok(snap.signals.length > 0, 'expected real 1h RTH SQZ signals in HTCR history');
  for (const s of snap.signals) {
    assert.ok(s.distPct >= 4.0 && s.distPct > s.sigPct && s.lowPct <= 8.0);
  }
  console.log(`HTCR 1h RTH fixture OK: ${snap.signals.length} historical 1h RTH SQZ signals verified`);
}

await testScannerLifecycle();
testHtcr1hFixture();
console.log('All 1h RTH sqz-scanner checks passed');
