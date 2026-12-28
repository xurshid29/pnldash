import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SQZ_CONFIG,
  SqzScanner,
  detectSqzBars,
  parseYahoo5mChart,
  selectActionableSqz,
  toSqzTvSignal,
  type SqzBar,
} from '../src/services/sqz-scanner.js';
import { formatTvSetupAlert, sqzFields, type TvSetupSignal } from '../src/services/tv-setups.js';

// Helper: build a synthetic series of tight-coiled 5m bars ending in a clean breakout bar.
// Start at 2026-12-28 04:00 ET = 2026-12-28T09:00:00Z (EST = UTC-5).
const DAY1_OPEN_UTC = Math.floor(Date.parse('2026-12-28T09:00:00Z') / 1000); // 04:00 ET Mon

function makeCoilThenPop(
  startUtc: number,
  popCloses: number[],
  basePrice = 2.0,
  coilBars = 32,
): SqzBar[] {
  const bars: SqzBar[] = [];
  for (let i = 0; i < coilBars; i++) {
    const openTs = startUtc + i * 300;
    // Gentle tiny oscillation around basePrice so distPct stays ~0.5-1.5% (tight coil <= 8%)
    const close = basePrice + (i % 2 === 0 ? 0.005 : -0.005);
    bars.push({ openTs, closeTs: openTs + 300, close });
  }
  for (let j = 0; j < popCloses.length; j++) {
    const openTs = startUtc + (coilBars + j) * 300;
    bars.push({ openTs, closeTs: openTs + 300, close: popCloses[j] });
  }
  return bars;
}

// 1. Exact detection on tight coil -> breakout bar
{
  const bars = makeCoilThenPop(DAY1_OPEN_UTC, [2.16]);
  const snap = detectSqzBars(bars);
  assert.equal(snap.signals.length, 1, 'should fire 1 SQZ on clean breakout out of tight coil');
  const det = snap.signals[0];
  assert.equal(det.barIndex, bars.length - 1);
  assert.equal(det.sqzN, 1);
  assert.ok(det.distPct >= 3.0, `expected distPct >= 3.0, got ${det.distPct}`);
  assert.ok(det.distPct > det.sigPct, 'dist must cross above sig');
  assert.ok(det.lowPct <= 8.0, `expected prior coil <= 8%, got ${det.lowPct}`);
  assert.ok(det.emaPct > 0, 'bullish close >= ema20');

  const tvSig = toSqzTvSignal('evrl', det);
  assert.equal(tvSig.stage, 'sqz');
  assert.equal(tvSig.ticker, 'EVRL');
  assert.equal(tvSig.candle_tf, '5');
  assert.equal(tvSig.tf, '5');
  assert.equal(tvSig.ema_len, 20);
  assert.equal(tvSig.sqz_n, 1);
  const fields = sqzFields(tvSig);
  assert.ok(fields.dist_pct != null && fields.dist_pct >= 3.0);
  assert.ok(fields.sig_pct != null);
  assert.ok(fields.sqz_low_pct != null && fields.sqz_low_pct <= 8.0);
  assert.ok(fields.ema != null && fields.ema > 0);
  const tgText = formatTvSetupAlert(tvSig, 'NASDAQ:EVRL', null);
  assert.ok(tgText.includes('SQZ') && tgText.includes('EVRL') && tgText.includes('EMA 20'));
}

// 2. After-Hours suppression (16:00+ ET skipped when noAfterHours = true)
{
  // Put the breakout bar at 16:05 ET = 21:05Z (32 coil bars before it start at 18:25Z = 13:25 ET)
  const ahStart = Math.floor(Date.parse('2026-12-28T18:25:00Z') / 1000);
  const bars = makeCoilThenPop(ahStart, [2.16]);
  const snapNoAh = detectSqzBars(bars, { ...DEFAULT_SQZ_CONFIG, noAfterHours: true });
  assert.equal(snapNoAh.signals.length, 0, 'After-Hours SQZ must be suppressed');
  const snapWithAh = detectSqzBars(bars, { ...DEFAULT_SQZ_CONFIG, noAfterHours: false });
  assert.equal(snapWithAh.signals.length, 1, 'same bar fires when noAfterHours=false');
}

// 3. parseYahoo5mChart: drops open bar, weekend bars, nulls, deduplicates same bucket
{
  const open1 = DAY1_OPEN_UTC;
  const open2 = DAY1_OPEN_UTC + 300;
  const open3 = DAY1_OPEN_UTC + 600; // still open at nowSec = open3 + 120
  const sunTs = Math.floor(Date.parse('2026-12-27T15:00:00Z') / 1000);
  const nowSec = open3 + 120;
  const parsed = parseYahoo5mChart(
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
  assert.ok(parsed && parsed.length === 1, 'only closed weekday non-null deduped bar kept');
  assert.equal(parsed[0].openTs, open1);
  assert.equal(parsed[0].closeTs, open1 + 300);
  assert.equal(parsed[0].close, 2.02, 'later tick in same 5m bucket wins');
}

// 4. selectActionableSqz: live vs cold-start catch-up vs blow-off & broken guards
{
  // Breakout at bar 32, followed by 1 mild continuation bar (bar 33) -> still early
  const barsEarly = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.18]);
  const snapEarly = detectSqzBars(barsEarly);
  assert.equal(snapEarly.signals.length, 1);
  const lastClose = barsEarly[barsEarly.length - 1].closeTs;
  const nowEarly = lastClose + 30;

  // Existing ticker (not new arrival): 1-bar-old SQZ should NOT fire retroactively
  assert.equal(selectActionableSqz(snapEarly, nowEarly, false, 2.19), null);
  // New arrival with live price still healthy above EMA 20 and not blown out -> catch-up fires!
  const pickEarly = selectActionableSqz(snapEarly, nowEarly, true, 2.19);
  assert.ok(pickEarly && pickEarly.catchup === true, 'cold-start catch-up should fire when early');
  // New arrival but live price already crashed below EMA 20 -> blocked!
  assert.equal(selectActionableSqz(snapEarly, nowEarly, true, 1.95), null, 'below EMA20 blocked');
  // New arrival but live price already rocketed +25% over EMA 20 -> blocked!
  assert.equal(selectActionableSqz(snapEarly, nowEarly, true, 2.60), null, 'stretched >+15% over EMA20 blocked');

  // Blow-off series: breakout at bar 32 then vertical rocket on bar 33 -> distPct > 16% -> blocked!
  const barsBlowOff = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.85]);
  const snapBlowOff = detectSqzBars(barsBlowOff);
  assert.ok((snapBlowOff.lastBar?.distPct ?? 0) > 16, 'test fixture must exceed 16% dist');
  const nowBlow = barsBlowOff[barsBlowOff.length - 1].closeTs + 30;
  assert.equal(selectActionableSqz(snapBlowOff, nowBlow, true, 2.85), null, 'blow-off catch-up blocked');
}

// 5. SqzScanner lifecycle: boot safety, cold-start arrival, 5m sweep, and two-way TV dedup
async function testScannerLifecycle() {
  const barsA = makeCoilThenPop(DAY1_OPEN_UTC, [2.16]); // SQZ on bar 32
  const bar32Close = barsA[barsA.length - 1].closeTs;
  const barsB = makeCoilThenPop(DAY1_OPEN_UTC, [2.16, 2.18]); // SQZ on bar 32, now at bar 33
  const bar33Close = barsB[barsB.length - 1].closeTs;

  let clock = bar32Close + 25; // 25s after bar 32 closed (06:45:25 ET)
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

  // Boot poll (wasFirstPoll = true): seeds existing tickers, emits NOTHING, fetches NOTHING
  await scanner.onCycle([{ ticker: 'AAA', price: 2.16 }], true);
  assert.equal(fetched.length, 0);
  assert.equal(emitted.length, 0);

  // TV webhook arrives for TVOK at :45:02 (bar32Close + 2) -> scanner must skip TVOK on sweep
  scanner.noteExternalSqz('TVOK', bar32Close + 2);

  // Brand-new ticker EVRL arrives at bar33Close + 25 (SQZ closed 1 bar earlier, still early)
  clock = bar33Close + 25;
  await scanner.onCycle(
    [
      { ticker: 'AAA', price: 2.16 },
      { ticker: 'TVOK', price: 2.16 },
      { ticker: 'EVRL', price: 2.19 },
    ],
    false,
  );
  // EVRL should emit via cold-start catch-up; AAA's bar 32 is >180s old now and not new; TVOK arrived as new but covered by TV?
  // Note: TVOK was notified for bar32Close (not bar33Close), and TVOK's barsA only has bar32Close -> coveredByExternal catches bar32Close!
  assert.equal(emitted.length, 1, `expected only EVRL to emit, got ${emitted.map((e) => e.ticker)}`);
  assert.equal(emitted[0].ticker, 'EVRL');
  assert.equal(scanner.status().catchup_emitted_today, 1);

  // If a delayed TV webhook arrives for EVRL on bar32Close, wasEmittedForBar returns true; on bar33Close returns false
  assert.equal(scanner.wasEmittedForBar('EVRL', bar32Close + 10), true);
  assert.equal(scanner.wasEmittedForBar('EVRL', bar33Close + 2), false);

  // Next cycle at same 5m bar: EVRL must NOT re-emit
  await scanner.onCycle([{ ticker: 'EVRL', price: 2.20 }], false);
  assert.equal(emitted.length, 1);

  // Fresh ticker NEWB gets live bar-close SQZ on a brand new 5m bar when sweep runs at +25s
  const barsNew = makeCoilThenPop(DAY1_OPEN_UTC + 600, [2.16]); // closes at bar34Close = bar32Close + 600
  const bar34Close = barsNew[barsNew.length - 1].closeTs;
  clock = bar34Close + 25;
  const scanner2 = new SqzScanner({
    nowSec: () => clock,
    fetchBars: async (ticker) => {
      fetched.push(ticker);
      return ticker === 'NEWB' || ticker === 'TVSENT' ? barsNew : null;
    },
  });
  const emitted2: TvSetupSignal[] = [];
  scanner2.setDeliver(async (sig) => { emitted2.push(sig); return true; });

  // Seed on first poll with both tickers BEFORE bar34Close
  clock = bar34Close - 30;
  await scanner2.onCycle([{ ticker: 'NEWB', price: 2.0 }, { ticker: 'TVSENT', price: 2.0 }], true);

  // TV fires for TVSENT at bar34Close + 2
  scanner2.noteExternalSqz('TVSENT', bar34Close + 2);

  // At bar34Close + 10 (< 20s delay), sweep waits for TV
  clock = bar34Close + 10;
  fetched.length = 0;
  await scanner2.onCycle([{ ticker: 'NEWB', price: 2.16 }, { ticker: 'TVSENT', price: 2.16 }], false);
  assert.equal(fetched.length, 0, 'sweep must wait until sweepDelaySec=20');

  // At bar34Close + 22, sweep runs -> skips TVSENT (0 Yahoo call!) and catches NEWB!
  clock = bar34Close + 22;
  await scanner2.onCycle([{ ticker: 'NEWB', price: 2.16 }, { ticker: 'TVSENT', price: 2.16 }], false);
  assert.deepEqual(fetched, ['NEWB'], 'TVSENT must be skipped before Yahoo fetch');
  assert.equal(emitted2.length, 1);
  assert.equal(emitted2[0].ticker, 'NEWB');
  assert.equal(scanner2.wasEmittedForBar('NEWB', bar34Close + 35), true, 'late TV webhook for NEWB deduped');

  // Verify TV-watched tickers (any stage webhook OR boot DB seed) are owned by TV all day (0 Yahoo fetches)
  const bar35Close = bar34Close + 300;
  const barsNext = makeCoilThenPop(DAY1_OPEN_UTC + 900, [2.16]);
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
    { ticker: 'THIN', price: 0.27, vol_5min: 4_000 }, // $1,080 < $15,000 liquidity floor
    { ticker: 'FRESH', price: 2.16, vol_5min: 50_000 }, // $108,000 >= $15,000 -> scanned!
  ], true);
  // SPPL receives a non-SQZ TradingView webhook (e.g. 2T or POP) -> TV owns SPPL now
  scanner3.noteTvWatched('SPPL', bar34Close + 10);
  clock = bar35Close + 25;
  await scanner3.onCycle([
    { ticker: 'MI', price: 0.27, vol_5min: 200_000 },
    { ticker: 'SPPL', price: 3.0, vol_5min: 200_000 },
    { ticker: 'THIN', price: 0.27, vol_5min: 4_000 },
    { ticker: 'FRESH', price: 2.16, vol_5min: 50_000 },
  ], false);
  assert.deepEqual(fetched3, ['FRESH'], 'MI (boot-seeded), SPPL (TV webhook), and THIN (<$15K) must all be skipped');
  assert.equal(emitted3.length, 1);
  assert.equal(emitted3[0].ticker, 'FRESH');

  // Verify micro-graze (dist - sig < 0.5%) and past-cap (sqzN > 3) are rejected
  const syntheticSnap = {
    lastBar: {
      barIndex: 40, openTs: bar35Close - 300, closeTs: bar35Close,
      close: 2.16, ema20: 2.0, distPct: 4.24, sigPct: 3.98,
    },
    signals: [{
      barIndex: 40, openTs: bar35Close - 300, closeTs: bar35Close,
      close: 2.16, ema20: 2.0, emaPct: 8.0, distPct: 4.24, sigPct: 3.98, lowPct: 2.4,
      sqzN: 1, etDate: '2026-12-28',
    }],
  };
  assert.equal(selectActionableSqz(syntheticSnap, bar35Close + 25, false, 2.16), null, '0.26% chop graze must be blocked');
  const syntheticPastCap = {
    ...syntheticSnap,
    signals: [{ ...syntheticSnap.signals[0], distPct: 6.5, sigPct: 4.0, sqzN: 4 }],
  };
  assert.equal(selectActionableSqz(syntheticPastCap, bar35Close + 25, false, 2.16), null, 'sqz #4 past cap must be blocked');
}

// 6. Real-data parity check against saved HTCR Yahoo 5m fixture (if present)
function testHtcrFixtureParity() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fixture = path.resolve(here, 'research/ema-vwap/data/yahoo5m/HTCR.json.gz');
  if (!fs.existsSync(fixture)) return;
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(fixture)).toString('utf8')) as Array<[number, number, number, number, number, number]>;
  const bars: SqzBar[] = raw
    .filter((b) => typeof b[0] === 'number' && typeof b[4] === 'number' && b[4] > 0)
    .map((b) => ({ openTs: b[0], closeTs: b[0] + 300, close: b[4] }));
  const snap = detectSqzBars(bars);
  // Day counter increments within a day (Dec 1: #1, #2) and resets on the next ET day (Dec 2: #1)
  const dec01 = snap.signals.filter((s) => s.etDate === '2026-12-01');
  const dec02 = snap.signals.filter((s) => s.etDate === '2026-12-02');
  assert.deepEqual(dec01.map((s) => s.sqzN), [1, 2]);
  assert.deepEqual(dec02.map((s) => s.sqzN), [1]);
  // Dec 21 breakout bar at openTs 1797863100 ($1.20)
  const hit = snap.signals.find((s) => s.etDate === '2026-12-21' && s.openTs === 1797863100);
  assert.ok(hit, 'expected HTCR 2026-12-21 SQZ in Yahoo 5m fixture');
  assert.ok(Math.abs(hit.distPct - 6.59) < 0.05, `expected dist ~6.59%, got ${hit.distPct.toFixed(2)}%`);
  assert.ok(Math.abs(hit.sigPct - 5.84) < 0.05, `expected sig ~5.84%, got ${hit.sigPct.toFixed(2)}%`);
  assert.ok(Math.abs(hit.lowPct - 4.94) < 0.05, `expected low ~4.94%, got ${hit.lowPct.toFixed(2)}%`);
  assert.ok(Math.abs(hit.ema20 - 1.1526) < 0.005, `expected ema20 ~1.1526, got ${hit.ema20.toFixed(4)}`);
  console.log(`HTCR Yahoo 5m fixture parity OK: Dec 21 dist +${hit.distPct.toFixed(2)}% > sig +${hit.sigPct.toFixed(2)}%, coil ${hit.lowPct.toFixed(2)}%`);
}

await testScannerLifecycle();
testHtcrFixtureParity();
console.log('All sqz-scanner checks passed');
