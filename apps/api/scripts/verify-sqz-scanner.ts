import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SQZ_CONFIG,
  SQZ_BAR_SEC,
  SqzScanner,
  detectSqzBars,
  parseYahoo15mChart,
  selectActionableSqz,
  toSqzTvSignal,
  type SqzBar,
} from '../src/services/sqz-scanner.js';
import { formatTvSetupAlert, sqzFields, type TvSetupSignal } from '../src/services/tv-setups.js';

// Start at 2026-12-28 04:00 ET = 2026-12-28T09:00:00Z (EST = UTC-5).
// Note: 32 x 15m bars = 8 hours -> bar 32 opens at 12:00 ET (RTH!).
const DAY1_OPEN_UTC = Math.floor(Date.parse('2026-12-28T09:00:00Z') / 1000);

function makeCoilThenPop(
  startUtc: number,
  popCloses: number[],
  basePrice = 2.0,
  coilBars = 32,
): SqzBar[] {
  const bars: SqzBar[] = [];
  for (let i = 0; i < coilBars; i++) {
    const openTs = startUtc + i * SQZ_BAR_SEC;
    const close = basePrice + (i % 2 === 0 ? 0.005 : -0.005);
    bars.push({ openTs, closeTs: openTs + SQZ_BAR_SEC, close });
  }
  for (let j = 0; j < popCloses.length; j++) {
    const openTs = startUtc + (coilBars + j) * SQZ_BAR_SEC;
    bars.push({ openTs, closeTs: openTs + SQZ_BAR_SEC, close: popCloses[j] });
  }
  return bars;
}

// 1. Exact detection on tight coil -> 15m breakout bar (dist >= 4.0%)
{
  const bars = makeCoilThenPop(DAY1_OPEN_UTC, [2.16]);
  const snap = detectSqzBars(bars);
  assert.equal(snap.signals.length, 1, 'should fire 1 15m SQZ on clean breakout out of tight coil');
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
  assert.equal(tvSig.candle_tf, '15');
  assert.equal(tvSig.tf, '15');
  assert.equal(tvSig.ema_len, 20);
  assert.equal(tvSig.sqz_n, 1);
  const fields = sqzFields(tvSig);
  assert.ok(fields.dist_pct != null && fields.dist_pct >= 4.0);
  assert.ok(fields.sig_pct != null);
  assert.ok(fields.sqz_low_pct != null && fields.sqz_low_pct <= 8.0);
  assert.ok(fields.ema != null && fields.ema > 0);
  const tgText = formatTvSetupAlert(tvSig, 'NASDAQ:EVRL', null);
  assert.ok(tgText.includes('SQZ') && tgText.includes('EVRL') && tgText.includes('15m'));
}

// 2. After-Hours suppression (16:00+ ET skipped when noAfterHours = true)
{
  // Put breakout bar 32 at 16:00 ET = 21:00Z -> start 32*15m = 8h earlier at 13:00Z (08:00 ET)
  const ahStart = Math.floor(Date.parse('2026-12-28T13:00:00Z') / 1000);
  const bars = makeCoilThenPop(ahStart, [2.16]);
  const snapNoAh = detectSqzBars(bars, { ...DEFAULT_SQZ_CONFIG, noAfterHours: true });
  assert.equal(snapNoAh.signals.length, 0, 'After-Hours 15m SQZ must be suppressed');
  const snapWithAh = detectSqzBars(bars, { ...DEFAULT_SQZ_CONFIG, noAfterHours: false });
  assert.equal(snapWithAh.signals.length, 1, 'same bar fires when noAfterHours=false');
}

// 3. parseYahoo15mChart: drops open bar, weekend bars, nulls, deduplicates same 15m bucket
{
  const open1 = DAY1_OPEN_UTC;
  const open2 = DAY1_OPEN_UTC + SQZ_BAR_SEC;
  const open3 = DAY1_OPEN_UTC + 2 * SQZ_BAR_SEC; // still open at nowSec = open3 + 120
  const sunTs = Math.floor(Date.parse('2026-12-27T15:00:00Z') / 1000);
  const nowSec = open3 + 120;
  const parsed = parseYahoo15mChart(
    {
      chart: {
        result: [{
          timestamp: [sunTs, open1, open1 + 45, open2, open3],
          indicators: { quote: [{ close: [1.5, 2.0, 2.02, null, 2.5] }] },
        }],
      },
    },
    nowSec,
  );
  assert.ok(parsed && parsed.length === 1, 'only closed weekday non-null deduped 15m bar kept');
  assert.equal(parsed[0].openTs, open1);
  assert.equal(parsed[0].closeTs, open1 + SQZ_BAR_SEC);
  assert.equal(parsed[0].close, 2.02, 'later tick in same 15m bucket wins');
}

// 4. selectActionableSqz: live vs cold-start catch-up vs blow-off & broken guards
{
  const barsEarly = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.18]);
  const snapEarly = detectSqzBars(barsEarly);
  assert.equal(snapEarly.signals.length, 1);
  const lastClose = barsEarly[barsEarly.length - 1].closeTs;
  const nowEarly = lastClose + 30;

  assert.equal(selectActionableSqz(snapEarly, nowEarly, false, 2.19), null);
  const pickEarly = selectActionableSqz(snapEarly, nowEarly, true, 2.19);
  assert.ok(pickEarly && pickEarly.catchup === true, 'cold-start catch-up should fire when early');
  assert.equal(selectActionableSqz(snapEarly, nowEarly, true, 1.95), null, 'below EMA20 blocked');
  assert.equal(selectActionableSqz(snapEarly, nowEarly, true, 2.60), null, 'stretched >+15% over EMA20 blocked');

  const barsBlowOff = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.85]);
  const snapBlowOff = detectSqzBars(barsBlowOff);
  assert.ok((snapBlowOff.lastBar?.distPct ?? 0) > 16, 'test fixture must exceed 16% dist');
  const nowBlow = barsBlowOff[barsBlowOff.length - 1].closeTs + 30;
  assert.equal(selectActionableSqz(snapBlowOff, nowBlow, true, 2.85), null, 'blow-off catch-up blocked');
}

// 5. SqzScanner lifecycle: boot safety, cold-start arrival, 15m sweep, TV ownership, liquidity & chop guards
async function testScannerLifecycle() {
  const barsA = makeCoilThenPop(DAY1_OPEN_UTC, [2.16]);
  const bar32Close = barsA[barsA.length - 1].closeTs;
  const barsB = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.18]);
  const bar33Close = barsB[barsB.length - 1].closeTs;

  let clock = bar32Close + 25;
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

  scanner.noteExternalSqz('TVOK', bar32Close + 2);

  clock = bar33Close + 25;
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
  assert.equal(emitted[0].tf, '15');
  assert.equal(scanner.status().catchup_emitted_today, 1);

  assert.equal(scanner.wasEmittedForBar('EVRL', bar32Close + 10), true);
  assert.equal(scanner.wasEmittedForBar('EVRL', bar33Close + 2), false);

  await scanner.onCycle([{ ticker: 'EVRL', price: 2.20, vol_5min: 50_000 }], false);
  assert.equal(emitted.length, 1);

  // 15m boundary sweep: skips TVSENT (already on TV), waits 20s, catches NEWB
  const barsNew = makeCoilThenPop(DAY1_OPEN_UTC + SQZ_BAR_SEC, [2.16]);
  const bar34Close = barsNew[barsNew.length - 1].closeTs;
  const scanner2 = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (ticker) => {
      fetched.push(ticker);
      return ticker === 'NEWB' || ticker === 'TVSENT' ? barsNew : null;
    },
  });
  const emitted2: TvSetupSignal[] = [];
  scanner2.setDeliver(async (sig) => { emitted2.push(sig); return true; });

  clock = bar34Close - 30;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.0, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.0, vol_5min: 50_000 },
  ], true);

  scanner2.noteExternalSqz('TVSENT', bar34Close + 2);

  clock = bar34Close + 10;
  fetched.length = 0;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.16, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.equal(fetched.length, 0, 'sweep must wait until sweepDelaySec=20');

  clock = bar34Close + 22;
  await scanner2.onCycle([
    { ticker: 'NEWB', price: 2.16, vol_5min: 50_000 },
    { ticker: 'TVSENT', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.deepEqual(fetched, ['NEWB'], 'TVSENT must be skipped before Yahoo fetch');
  assert.equal(emitted2.length, 1);
  assert.equal(emitted2[0].ticker, 'NEWB');
  assert.equal(scanner2.wasEmittedForBar('NEWB', bar34Close + 35), true, 'late TV webhook for NEWB deduped');

  // Boot-seeded TV tickers, any-stage TV webhook tickers, and thin <$15K names are skipped
  const bar35Close = bar34Close + SQZ_BAR_SEC;
  const barsNext = makeCoilThenPop(DAY1_OPEN_UTC + 2 * SQZ_BAR_SEC, [2.16]);
  assert.equal(barsNext[barsNext.length - 1].closeTs, bar35Close);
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
  clock = bar34Close + 5;
  scanner3.seedTvWatched(['MI']);
  await scanner3.onCycle([
    { ticker: 'MI', price: 0.27, vol_5min: 200_000 },
    { ticker: 'SPPL', price: 3.0, vol_5min: 200_000 },
    { ticker: 'THIN', price: 0.27, vol_5min: 4_000 },
    { ticker: 'FRESH', price: 2.16, vol_5min: 50_000 },
  ], true);
  scanner3.noteTvWatched('SPPL', bar34Close + 10);
  clock = bar35Close + 25;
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
      barIndex: 40, openTs: bar35Close - SQZ_BAR_SEC, closeTs: bar35Close,
      close: 2.16, ema20: 2.0, distPct: 4.24, sigPct: 3.98,
    },
    signals: [{
      barIndex: 40, openTs: bar35Close - SQZ_BAR_SEC, closeTs: bar35Close,
      close: 2.16, ema20: 2.0, emaPct: 8.0, distPct: 4.24, sigPct: 3.98, lowPct: 2.4,
      volX: 3.0, offHi40Pct: 2.0, sqzN: 1, etDate: '2026-12-28',
    }],
  };
  assert.equal(selectActionableSqz(syntheticSnap, bar35Close + 25, false, 2.16), null, '0.26% chop graze must be blocked');
  const syntheticPastCap = {
    ...syntheticSnap,
    signals: [{ ...syntheticSnap.signals[0], distPct: 6.5, sigPct: 4.0, sqzN: 4 }],
  };
  assert.equal(selectActionableSqz(syntheticPastCap, bar35Close + 25, false, 2.16), null, 'sqz #4 past cap must be blocked');

  // Verify default v2.6 gates: sub-$1 blocked, deep backside (>15% below 40-bar high) blocked, weak RTH vol (<2x) blocked
  const subDollar = makeCoilThenPop(DAY1_OPEN_UTC, [0.54], 0.50);
  assert.equal(detectSqzBars(subDollar).signals.length, 0, 'sub-$1 blocked by minPrice=1.0');
  const backside = makeCoilThenPop(DAY1_OPEN_UTC, [2.16], 2.0);
  backside[10].high = 3.20; // 2.16 is 32.5% below prior 40-bar high of 3.20 -> WNW/CLRB backside!
  assert.equal(detectSqzBars(backside).signals.length, 0, 'deep backside (>15% off 40-bar high) blocked');
  const weakVol = makeCoilThenPop(DAY1_OPEN_UTC, [2.16], 2.0).map((b, idx, arr) => ({
    ...b,
    volume: idx === arr.length - 1 ? 10_000 : 20_000, // 0.5x avg vol -> dead chop!
  }));
  assert.equal(detectSqzBars(weakVol).signals.length, 0, 'dead 0.5x vol blocked by minVolX=2.0');
  const surgeVol = makeCoilThenPop(DAY1_OPEN_UTC, [2.16], 2.0).map((b, idx, arr) => ({
    ...b,
    volume: idx === arr.length - 1 ? 50_000 : 20_000, // 2.5x avg vol -> passes!
  }));
  const surgeSnap = detectSqzBars(surgeVol);
  assert.equal(surgeSnap.signals.length, 1, '2.5x volume surge passes');
  assert.equal(toSqzTvSignal('HTCR', surgeSnap.signals[0]).vol_x, 2.5);
}

// 6. Real-data check: aggregate saved HTCR Yahoo 5m fixture into 15m bars and verify detections
function testHtcr15mFixture() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fixture = path.resolve(here, 'research/ema-vwap/data/yahoo5m/HTCR.json.gz');
  if (!fs.existsSync(fixture)) return;
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(fixture)).toString('utf8')) as Array<[number, number, number, number, number, number]>;
  const byBucket = new Map<number, SqzBar>();
  for (const b of raw) {
    if (typeof b[0] !== 'number' || typeof b[4] !== 'number' || !(b[4] > 0)) continue;
    const openTs = Math.floor(b[0] / SQZ_BAR_SEC) * SQZ_BAR_SEC;
    const prev = byBucket.get(openTs);
    byBucket.set(openTs, {
      openTs,
      closeTs: openTs + SQZ_BAR_SEC,
      high: Math.max(prev?.high ?? 0, b[2] || b[4]),
      close: b[4],
      volume: (prev?.volume ?? 0) + (b[5] || 0),
    });
  }
  const bars15 = [...byBucket.values()].sort((a, b) => a.openTs - b.openTs);
  const snap = detectSqzBars(bars15);
  assert.ok(snap.signals.length > 0, 'expected real 15m SQZ signals in HTCR history');
  for (const s of snap.signals) {
    assert.ok(s.distPct >= 4.0 && s.distPct > s.sigPct && s.lowPct <= 8.0);
  }
  console.log(`HTCR 15m fixture OK: ${snap.signals.length} historical 15m SQZ signals verified`);
}

await testScannerLifecycle();
testHtcr15mFixture();
console.log('All 15m sqz-scanner checks passed');
