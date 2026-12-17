import assert from "node:assert/strict";
import { test } from "node:test";
import { AutoTrader, isStoppedAutoOrder } from "../src/auto.js";
import type { AutoDecision } from "../src/auto.js";
import { pullCandleDelta } from "../src/delta.js";
import type { Candle } from "../src/link.js";
import { buy } from "./harness.js";
import {
  autoRig,
  boughtAll,
  endedUnfilled,
  iso,
  knowMoreTickers,
  pop,
  pull,
  RecordingJournal,
  soldAtStop,
  soldAtTarget,
  taken,
  W0,
} from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// Option A PULL automation (src/auto.ts) + live 1-second RVD red-crash-bar filter (src/delta.ts).

const SEC = 1000;

function verdict(d: AutoDecision | undefined): [string, string] | undefined {
  return d === undefined ? undefined : [d.action, d.reason];
}

function ny(time: string): number {
  const [h = 0, m = 0, s = 0] = time.split(":").map(Number);
  return Date.UTC(2026, 10, 25, h + 5, m, s);
}

/** Builds 1-second bars inside the active 1-minute candle ending at `nowMs`. */
function secondBars(nowMs: number, slices: Array<{ o: number; c: number; v: number }>): Candle[] {
  const minStartSec = Math.floor(nowMs / 60_000) * 60;
  return slices.map((s, i) => ({
    t: minStartSec + i,
    o: s.o,
    h: Math.max(s.o, s.c),
    l: Math.min(s.o, s.c),
    c: s.c,
    v: s.v,
    n: 1,
  }));
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

// ------------------------------------------------------------ stage filtering & watch mode

test("auto: ignores non-PULL alerts (POP, BACK, BRK, TAP, JUMP) and counts gray weak PULLs quietly", async (t) => {
  const a = await autoRig(t, { mode: "watch" });
  for (const stage of ["pop", "back", "brk", "tap", "jump", "line"] as const) {
    assert.equal(await a.send(pop(W0, { stage })), undefined);
  }
  assert.equal(await a.send(pull(W0, { setup: { weak: true } })), undefined);
  const st = a.auto.status();
  assert.equal(st.rule.stage, "pull");
  assert.equal(st.today.strong_pulls, 0);
  assert.equal(st.today.weak_pulls, 1);
  assert.equal(st.decisions.length, 0);
  assert.equal(a.world.allPlaced().length, 0);
});

test("auto: WatchOnly logs realistic resting limit plan for cyan PULL and places zero orders", async (t) => {
  const a = await autoRig(t, { mode: "watch", world: knowMoreTickers });
  const d = await a.send(pull(W0));
  assert.deepEqual(verdict(d), ["would_place", "watch"]);
  assert.equal(d?.stage, "pull");
  assert.equal(d?.ema, 2.5);
  assert.deepEqual(
    {
      qty: d?.plan?.qty,
      limit: d?.plan?.limit,
      ema: d?.plan?.ema,
      take_profit: d?.plan?.take_profit,
      stop: d?.plan?.stop,
      stop_limit: d?.plan?.stop_limit,
      good_until: d?.plan?.good_until,
    },
    {
      qty: 199,
      limit: 2.51,
      ema: 2.5,
      take_profit: 2.81,
      stop: 2.35,
      stop_limit: 2.27,
      good_until: iso(W0 + 600 * SEC),
    },
  );
  assert.equal(a.world.allPlaced().length, 0);
  assert.equal(a.auto.status().today.strong_pulls, 1);
  assert.equal(a.auto.status().today.waiting, 1);

  // Same ticker while imagined buy is resting -> ticker_open.
  assert.deepEqual(verdict(await a.send(pull(W0 + 5 * SEC))), ["skipped", "ticker_open"]);
  // Second ticker takes waiting slot 2 of 2; third hits no_slot.
  assert.deepEqual(verdict(await a.send(pull(W0 + 10 * SEC, { ticker: "WXYZ" }))), ["would_place", "watch"]);
  assert.deepEqual(verdict(await a.send(pull(W0 + 15 * SEC, { ticker: "QQQQ" }))), ["skipped", "no_slot"]);

  // After 10 min GTD expires, waiting slots free up and ABCD can take its 2nd (and final) pull today.
  a.clock.now = W0 + 601 * SEC;
  assert.deepEqual(verdict(await a.send(pull(a.clock.now))), ["would_place", "watch"]);
  a.clock.now = W0 + 1202 * SEC;
  assert.deepEqual(verdict(await a.send(pull(a.clock.now))), ["skipped", "ticker_done"]);
});

// ------------------------------------------------------------ Option A quality gates

test("auto: enforces timeframe, EMA presence, session hours, staleness, minPrice, minUsd5K, minSlopePct", async (t) => {
  const a = await autoRig(t, { mode: "watch", now: ny("09:45"), world: knowMoreTickers });
  const t0 = a.clock.now;

  // Wrong candle timeframe (3m vs 1m default)
  assert.deepEqual(verdict(await a.send(pull(t0, { setup: { candle_tf: "3" } }))), ["skipped", "wrong_candle"]);
  // Missing EMA
  assert.deepEqual(verdict(await a.send(pull(t0, { setup: { ema: null } }))), ["skipped", "no_ema"]);
  // Stale alert (> 60s old)
  assert.deepEqual(verdict(await a.send(pull(t0 - 61 * SEC))), ["skipped", "stale_alert"]);
  // Below $1.00 EMA floor
  assert.deepEqual(verdict(await a.send(pull(t0, { price: 0.98, setup: { ema: 0.95 } }))), ["skipped", "low_price"]);
  // Below $1M (1000K) 5-bar dollar volume
  assert.deepEqual(verdict(await a.send(pull(t0, { setup: { usd5_k: 850 } }))), ["skipped", "low_liquidity"]);
  // Flat EMA slope (< 0.8%)
  assert.deepEqual(verdict(await a.send(pull(t0, { setup: { slope_pct: 0.5 } }))), ["skipped", "flat_ema"]);

  // Outside trading hours (16:05 NY is after 04:00-16:00 default)
  a.clock.now = ny("16:05");
  assert.deepEqual(verdict(await a.send(pull(a.clock.now))), ["skipped", "outside_hours"]);
});

// ------------------------------------------------------------ Live 1-second RVD red crash bar filter

test("delta: pullCandleDelta aggregates 1s bars with TV uptick/downtick rule and falls back if < 3 slices in new minute", () => {
  const m0 = 1_700_000_040; // multiple of 60
  // Red 1m candle with heavy selling: 3 down slices (3000 vol) vs 1 up slice (500 vol) -> -71.4%
  const bars: Candle[] = [
    { t: m0 + 1, o: 2.6, h: 2.6, l: 2.55, c: 2.55, v: 1000, n: 1 },
    { t: m0 + 2, o: 2.55, h: 2.55, l: 2.52, c: 2.52, v: 1000, n: 1 },
    { t: m0 + 3, o: 2.52, h: 2.53, l: 2.52, c: 2.53, v: 500, n: 1 },
    { t: m0 + 4, o: 2.53, h: 2.53, l: 2.5, c: 2.5, v: 1000, n: 1 },
  ];
  const r = pullCandleDelta(bars, m0 + 10);
  assert.ok(r !== null);
  assert.equal(r.red, true);
  assert.equal(r.delta, -2500);
  assert.equal(r.v, 3500);
  assert.equal(r.deltaPct, -71.4);

  // Only 1 slice in the brand-new minute m0 + 60 -> falls back to prior completed minute m0!
  const withNewMin: Candle[] = [
    ...bars,
    { t: m0 + 61, o: 2.5, h: 2.51, l: 2.5, c: 2.51, v: 100, n: 1 },
  ];
  const fallback = pullCandleDelta(withNewMin, m0 + 62);
  assert.equal(fallback?.t, m0);
  assert.equal(fallback?.deltaPct, -71.4);
});

test("auto: live 1s RVD filter skips red crash bars (<= -40% delta), allows light red pullbacks and green absorption candles", async (t) => {
  const now = ny("09:45:25");
  const a = await autoRig(t, { mode: "watch", now, world: knowMoreTickers });

  // 1. Red candle with -60% delta -> skipped (red_delta_crash) in WatchOnly too!
  a.world.history.set(
    "ABCD|1 secs",
    secondBars(now, [
      { o: 2.6, c: 2.56, v: 4000 },
      { o: 2.56, c: 2.52, v: 4000 },
      { o: 2.52, c: 2.54, v: 2000 },
      { o: 2.54, c: 2.51, v: 0 },
    ]),
  );
  const crash = await a.send(pull(now, { ticker: "ABCD" }));
  assert.deepEqual(verdict(crash), ["skipped", "red_delta_crash"]);
  assert.equal(crash?.delta_pct, -60);

  // 2. Red candle with light -20% selling (orderly pullback) -> allowed!
  a.world.history.set(
    "WXYZ|1 secs",
    secondBars(now, [
      { o: 2.55, c: 2.53, v: 3000 },
      { o: 2.53, c: 2.54, v: 2000 },
      { o: 2.54, c: 2.52, v: 1000 },
      { o: 2.52, c: 2.53, v: 2000 },
      { o: 2.53, c: 2.51, v: 2000 },
    ]),
  );
  const orderly = await a.send(pull(now, { ticker: "WXYZ" }));
  assert.deepEqual(verdict(orderly), ["would_place", "watch"]);
  assert.equal(orderly?.delta_pct, -20);

  // 3. Green candle (close > open) even with -60% delta (absorption) -> allowed!
  a.world.history.set(
    "QQQQ|1 secs",
    secondBars(now, [
      { o: 2.5, c: 2.49, v: 4000 },
      { o: 2.49, c: 2.48, v: 4000 },
      { o: 2.48, c: 2.55, v: 2000 },
    ]),
  );
  const absorb = await a.send(pull(now, { ticker: "QQQQ" }));
  assert.deepEqual(verdict(absorb), ["would_place", "watch"]);
  assert.equal(absorb?.delta_pct, -60);
});

// ------------------------------------------------------------ Anti-knife & On mode

test("auto: anti-knife below_level skips falling knives in WatchOnly before sending anything", async (t) => {
  const a = await autoRig(t, { mode: "watch", now: ny("09:45"), spreadWaitMs: 40 });
  const pending = a.send(pull(a.clock.now));
  // Quote stream opens for ABCD (conid 111): bid 2.39, ask 2.41 (tight 0.83% spread, but 4.0% below limit 2.51!)
  setTimeout(() => {
    a.world.tick(111, "bid", 2.39);
    a.world.tick(111, "ask", 2.41);
  }, 5);
  const d = await pending;
  assert.deepEqual(verdict(d), ["skipped", "below_level"]);
  assert.equal(a.world.allPlaced().length, 0);
});

test("auto: On mode places resting limit bracket, respects clicked ticker_open, and allows up to 2 filled trades/ticker", async (t) => {
  const a = await autoRig(t, { mode: "on", now: ny("09:45"), world: knowMoreTickers });

  // A clicked order open on WXYZ blocks auto from buying WXYZ.
  const click = await a.bridge.order(buy({ ticker: "WXYZ" }));
  taken(a, click.order_id);
  assert.deepEqual(verdict(await a.send(pull(a.clock.now, { ticker: "WXYZ" }))), ["skipped", "ticker_open"]);

  // Trade 1 on ABCD: placed -> fills -> exits at TP!
  const d1 = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  assert.deepEqual(verdict(d1), ["placed", "placed"]);
  const id1 = d1?.order_id ?? 0;
  taken(a, id1);
  boughtAll(a, id1, 2.51);
  soldAtTarget(a, id1, 2.81);
  assert.equal(isStoppedAutoOrder(a.bridge.allOrders().find((o) => o.order_id === id1)!), false);

  // Trade 2 on ABCD (after 10s duplicate window): allowed (maxPerTicker = 2), fills -> exits at TP.
  a.clock.now += 15 * SEC;
  const d2 = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  assert.deepEqual(verdict(d2), ["placed", "placed"]);
  const id2 = d2?.order_id ?? 0;
  taken(a, id2);
  boughtAll(a, id2, 2.51);
  soldAtTarget(a, id2, 2.81);

  // 3rd PULL on ABCD -> skipped (ticker_done)!
  a.clock.now += 15 * SEC;
  assert.deepEqual(verdict(await a.send(pull(a.clock.now, { ticker: "ABCD" }))), ["skipped", "ticker_done"]);
});

// ------------------------------------------------------------ Daily 2-stop kill-switch

test("auto: daily 2-stop kill-switch cancels waiting auto buys and blocks all further PULL alerts for the rest of the day", async (t) => {
  const a = await autoRig(t, { mode: "on", now: ny("09:45"), world: knowMoreTickers });

  // Order 1 (ABCD) fills and stops out -> stops 1/2 (still trading).
  const d1 = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  const id1 = d1?.order_id ?? 0;
  taken(a, id1);
  boughtAll(a, id1, 2.51);
  soldAtStop(a, id1, 2.34);
  assert.equal(a.auto.status().today.stops, 1);
  assert.equal(a.auto.status().blocked, null);

  // Order 2 (WXYZ) fills; Order 3 (QQQQ) is resting unfilled in TWS.
  const d2 = await a.send(pull(a.clock.now, { ticker: "WXYZ" }));
  const id2 = d2?.order_id ?? 0;
  taken(a, id2);
  boughtAll(a, id2, 2.51);

  const d3 = await a.send(pull(a.clock.now, { ticker: "QQQQ" }));
  const id3 = d3?.order_id ?? 0;
  taken(a, id3);

  // Order 2 stops out -> 2 of 2 stops reached! Waiting order 3 is cancelled immediately and status is blocked ("stop_limit").
  soldAtStop(a, id2, 2.33);
  assert.deepEqual(cancels(a), [id3]);
  assert.equal(a.journal.ofType("auto_stop_limit").length, 1);
  assert.equal(a.auto.status().today.stops, 2);
  assert.equal(a.auto.status().blocked, "stop_limit");

  // Next cyan PULL is immediately skipped with stop_limit.
  const d4 = await a.send(pull(a.clock.now + 5 * SEC, { ticker: "EEEE" }));
  assert.deepEqual(verdict(d4), ["skipped", "stop_limit"]);
});

// ------------------------------------------------------------ Mode switch & restart restore

test("auto: switching off or to watch cancels waiting auto buys, never filled ones; journal restores today's PULL decisions", async (t) => {
  const log = new RecordingJournal();
  const a = await autoRig(t, { mode: "on", now: ny("09:45"), journal: log, world: knowMoreTickers });
  const d1 = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  const id1 = d1?.order_id ?? 0;
  taken(a, id1);
  boughtAll(a, id1, 2.51);
  const d2 = await a.send(pull(a.clock.now, { ticker: "WXYZ" }));
  const id2 = d2?.order_id ?? 0;
  taken(a, id2);

  a.auto.setMode({ mode: "watch" });
  assert.deepEqual(cancels(a), [id2]);
  endedUnfilled(a, id2);

  // WatchOnly decision logged and then restored by a fresh AutoTrader instance.
  const d3 = await a.send(pull(a.clock.now, { ticker: "QQQQ" }));
  assert.deepEqual(verdict(d3), ["would_place", "watch"]);

  const restored = new AutoTrader({
    config: a.config,
    bridge: a.bridge,
    journal: {
      write: (type, fields) => log.write(type, fields),
      writeOrThrow: (type, fields) => log.writeOrThrow(type, fields),
      readDay: () => log.lines,
      addSecret: (s) => log.addSecret(s),
    },
    state: { auto: { mode: "watch" }, feed: null },
    saveState: () => undefined,
    feed: () => a.feed,
    clock: () => a.clock.now,
    spreadWaitMs: 20,
  });
  t.after(() => restored.close());
  assert.equal(restored.status().today.strong_pulls, 3);
  assert.equal(restored.status().decisions.length, 3);
  // Replaying an already-seen alert id is ignored cleanly.
  restored.onSetup(pull(a.clock.now, { id: d3!.alert_id, ticker: "QQQQ" }));
  await restored.idle();
  assert.equal(restored.status().decisions.length, 3);
});
