import assert from "node:assert/strict";
import { test } from "node:test";
import { AutoTrader } from "../src/auto.js";
import type { AutoDecision } from "../src/auto.js";
import { autoT2OrderConfig } from "../src/bridge.js";
import { AUTO_T2_DEFAULTS, defaultConfig } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import type { Candle } from "../src/link.js";
import { computeT2Reading } from "../src/order.js";
import {
  autoRig,
  boughtAll,
  iso,
  knowMoreTickers,
  pull,
  RecordingJournal,
  soldAtStop,
  soldAtTarget,
  taken,
} from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// 15m 2T automation (`src/auto.ts` + `src/bridge.ts` + `computeT2Reading` in `src/order.ts`).

const SEC = 1000;
const MIN = 60 * SEC;

function ny(time: string): number {
  const [h = 0, m = 0, s = 0] = time.split(":").map(Number);
  return Date.UTC(2026, 10, 25, h + 5, m, s);
}

function verdict(d: AutoDecision | undefined): [string, string] | undefined {
  return d === undefined ? undefined : [d.action, d.reason];
}

let t2Seq = 0;

/** A strong Momentum-only 15m 2T heads-up (rem 3m inside candle #2) as GET /api/tv/feed delivers it. */
function t2Alert(at: number, overrides: Partial<FeedSetup> = {}): FeedSetup {
  t2Seq += 1;
  const { setup, ...rest } = overrides;
  return {
    id: `t2-${t2Seq}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "t2",
    price: 2.8,
    mode: "notify",
    why: null,
    setup: {
      stage: "t2",
      candle_tf: "15",
      ema_len: 7,
      ema: 2.71,
      ema_pct: 3.3,
      proj_ema: 2.77,
      slope_pct: 3.0,
      usd30_k: 450,
      gain_pct: 42,
      rem_min: 3,
      t2_n: 1,
      weak: false,
      on_screen: true,
      notified: true,
      ...setup,
    },
    ...rest,
  };
}

/**
 * Generates clean rising 15m ETH candles ending at `c2CloseMs` (so the last closed bar is
 * `[c2CloseMs - 15m, c2CloseMs)`). By default produces ~2.8–3.3% per-bar EMA 7 rise on both
 * candle #1 and candle #2 with EMA 7 well above EMA 20 and candle #2 closing above EMA 7.
 */
function clean15mBars(
  c2CloseMs: number,
  opts: {
    base?: number;
    step?: number;
    c2CloseOverride?: number;
    flatBeforeC2?: boolean;
    includeDevelopingC3?: number | null;
  } = {},
): Candle[] {
  const base = opts.base ?? 1.5;
  const step = opts.step ?? 1.031; // ~3.1% rise per 15m bar -> EMA 7 slope ~3.1%, c1 slope ~3.1%
  const bars: Candle[] = [];
  const barSec = 900;
  const c2StartSec = Math.floor(c2CloseMs / 1000) - barSec;
  // Build 24 closed 15m ETH bars (6 hours of 15m bars, walking backward inside NY ETH 04:00–20:00).
  const count = 24;
  let price = base;
  const closes: number[] = [];
  if (opts.flatBeforeC2) {
    // 23 flat bars at `base`, then a single big spike on c2 -> c1 slope = 0% (< 1% v71 gate!)
    for (let i = 0; i < count - 1; i++) closes.push(base);
    closes.push(base * 1.14);
  } else {
    for (let i = 0; i < count; i++) {
      closes.push(price);
      price *= step;
    }
  }
  if (opts.c2CloseOverride !== undefined) {
    closes[count - 1] = opts.c2CloseOverride;
  }
  // Place timestamps inside NY ETH (skip overnight gaps by wrapping to prior trading day 19:45 ET if < 04:00 ET).
  const times: number[] = [];
  let cursor = c2StartSec;
  for (let i = 0; i < count; i++) {
    // Check NY hour (EST = UTC - 5 on 2026-11-25)
    const d = new Date(cursor * 1000);
    const nyMin = ((d.getUTCHours() - 5 + 24) % 24) * 60 + d.getUTCMinutes();
    if (nyMin < 4 * 60) {
      // Jump back 8 hours + 15m from 03:45 -> previous day 19:45 ET
      cursor -= 8 * 3600;
    }
    times.unshift(cursor);
    cursor -= barSec;
  }
  for (let i = 0; i < count; i++) {
    const c = closes[i]!;
    const o = i === 0 ? c : closes[i - 1]!;
    bars.push({
      t: times[i]!,
      o,
      h: Math.max(o, c) * 1.01,
      l: Math.min(o, c) * 0.99,
      c,
      v: 50_000,
      n: 200,
    });
  }
  if (opts.includeDevelopingC3 != null) {
    const o3 = opts.includeDevelopingC3;
    bars.push({
      t: Math.floor(c2CloseMs / 1000),
      o: o3,
      h: o3,
      l: o3,
      c: o3,
      v: 500,
      n: 5,
    });
  }
  return bars;
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

// ------------------------------------------------------------ pure computeT2Reading & order config

test("computeT2Reading: computes closed candle #2 EMA7/EMA20, c1/c2 slopes, and candle #3 Projected EMA 7", () => {
  const c2Close = ny("09:45:00");
  const bars = clean15mBars(c2Close, { includeDevelopingC3: 3.1 });
  const r = computeT2Reading(bars, 7, 20, Math.floor((c2Close + 3000) / 1000), 900);
  assert.ok(r !== null);
  assert.equal(r.c2TimeSec, Math.floor((c2Close - 15 * MIN) / 1000));
  assert.ok(r.c2Close > r.emaFast, "c2 closed above EMA 7");
  assert.ok(r.emaSlow !== null && r.emaFast > r.emaSlow, "EMA 7 > EMA 20");
  assert.ok(r.slopePct >= 2.5 && r.slopePct <= 3.5, `expected ~3.1% slope, got ${r.slopePct}`);
  assert.ok(r.c1SlopePct !== null && r.c1SlopePct >= 2.5 && r.c1SlopePct <= 3.5, `expected ~3.1% c1 slope, got ${r.c1SlopePct}`);
  assert.ok(r.projEma > r.emaFast, "projected EMA 7 projects above closed EMA 7 on rising trend");
});

test("autoT2OrderConfig: applies 2T settings (+25% / -8% / 60m GTD / outsideRth) over click defaults", () => {
  const base = defaultConfig("0123456789abcdef".repeat(4));
  const cfg = autoT2OrderConfig(base.order, AUTO_T2_DEFAULTS, 3600, 500);
  assert.equal(cfg.amountUsd, 500);
  assert.equal(cfg.entryLimitOffsetPct, 0.5);
  assert.equal(cfg.entryLimitValidSec, 3600);
  assert.equal(cfg.entryLimitMaxBelowPct, 3.0);
  assert.equal(cfg.takeProfitPct, 25.0);
  assert.equal(cfg.stopPct, 8.0);
  assert.equal(cfg.stopLimitOffsetPct, 3.0);
  assert.equal(cfg.outsideRth, true);
  assert.equal(cfg.useAlertStop, false);
});

// ------------------------------------------------------------ filtering, quiet off-list / weak, arrival gates

test("auto 2T: counts weak and off-Momentum 2Ts quietly and enforces arrival filters", async (t) => {
  const a = await autoRig(t, { mode: "watch", now: ny("09:42:05"), world: knowMoreTickers });
  const t0 = a.clock.now;

  // Weak 2T -> quiet count only
  assert.equal(await a.send(t2Alert(t0, { setup: { weak: true } })), undefined);
  // Off-Momentum 2T -> quiet count only
  assert.equal(await a.send(t2Alert(t0, { mode: "quiet", why: "offlist", setup: { on_screen: false } })), undefined);
  assert.equal(a.auto.status().t2.today.weak_t2s, 1);
  assert.equal(a.auto.status().t2.today.offlist_t2s, 1);
  assert.equal(a.auto.status().t2.today.strong_t2s, 0);
  assert.equal(a.auto.status().decisions.length, 0);

  // Wrong candle timeframe (5m vs 15m)
  assert.deepEqual(verdict(await a.send(t2Alert(t0, { setup: { candle_tf: "5" } }))), ["skipped", "wrong_candle"]);
  // Liquidity < $150K / 30m
  assert.deepEqual(verdict(await a.send(t2Alert(t0, { setup: { usd30_k: 95 } }))), ["skipped", "low_liquidity"]);
  // Flat EMA slope (< 2%)
  assert.deepEqual(verdict(await a.send(t2Alert(t0, { setup: { slope_pct: 1.4 } }))), ["skipped", "flat_ema"]);
  // Parabolic EMA slope (>= 5%)
  assert.deepEqual(verdict(await a.send(t2Alert(t0, { setup: { slope_pct: 5.5 } }))), ["skipped", "parabolic_ema"]);
  // Stale alert (> 240s old)
  assert.deepEqual(verdict(await a.send(t2Alert(t0 - 245 * SEC))), ["skipped", "stale_alert"]);

  // Outside 2T hours (06:42 NY is before 07:00 NY start)
  a.clock.now = ny("06:42:05");
  assert.deepEqual(verdict(await a.send(t2Alert(a.clock.now))), ["skipped", "outside_hours"]);

  // Candle #2 closes at 16:00 NY (window end -> candle #3 would be AH) -> window_closing immediately
  a.clock.now = ny("15:57:05");
  assert.deepEqual(verdict(await a.send(t2Alert(a.clock.now))), ["skipped", "window_closing"]);
});

// ------------------------------------------------------------ deferred candle #2 close confirmation

test("auto 2T: waits for rem 3m candle #2 close, confirms via TWS 15m bars, and logs static WatchOnly limit", async (t) => {
  const arrive = ny("09:42:05");
  const c2Close = ny("09:45:00");
  const ready = c2Close + 3000;
  const a = await autoRig(t, { mode: "watch", now: arrive, world: knowMoreTickers });
  a.world.history.set("ABCD|15 mins", clean15mBars(c2Close, { includeDevelopingC3: 3.1 }));

  // 1. Alert arrives at 09:42:05 (rem 3m): should wait in pending, NOT decide yet!
  const alert = t2Alert(arrive, { ticker: "ABCD" });
  assert.equal(await a.send(alert), undefined);
  assert.equal(a.auto.status().t2.today.pending, 1);
  assert.equal(a.auto.status().t2.pending[0]?.ticker, "ABCD");
  assert.equal(a.auto.status().t2.pending[0]?.ready_at, iso(ready));
  assert.equal(a.auto.status().decisions.length, 0);

  // Duplicate heads-up for same ticker & 15m candle -> skipped duplicate_candle
  assert.deepEqual(verdict(await a.send(t2Alert(arrive + 15 * SEC, { ticker: "ABCD" }))), ["skipped", "duplicate_candle"]);

  // 2. Clock reaches 09:45:03 NY -> flushPendingT2 confirms candle #2 and logs static WatchOnly plan (+25% / -8%, 60m GTD)!
  a.clock.now = ready;
  await a.auto.flushPendingT2();

  const d = a.auto.status().decisions.find((x) => x.alert_id === alert.id);
  assert.deepEqual(verdict(d), ["would_place", "watch"]);
  assert.equal(d?.stage, "t2");
  assert.ok(d?.plan != null);
  assert.equal(d.plan.good_until, iso(ready + 3600 * SEC));
  // Verify +25% TP and -8% SL from the static limit
  assert.ok(d.plan.take_profit !== null && Math.abs(d.plan.take_profit / d.plan.limit - 1.25) < 0.01);
  assert.ok(d.plan.stop !== null && Math.abs(d.plan.stop / d.plan.limit - 0.92) < 0.01);
  assert.equal(a.auto.status().t2.today.pending, 0);
  assert.equal(a.auto.status().t2.today.waiting, 1);
  assert.equal(a.world.allPlaced().length, 0);
});

test("auto 2T: a rem 1m heads-up that arrives after the quarter-hour is judged on its own candle, not the next one", async (t) => {
  const c2Close = ny("09:45:00");
  const arrive = c2Close + 6 * SEC;
  const a = await autoRig(t, { mode: "watch", now: arrive, world: knowMoreTickers });
  a.world.history.set("ABCD|15 mins", clean15mBars(c2Close, { includeDevelopingC3: 3.1 }));

  const d = await a.send(t2Alert(arrive, { ticker: "ABCD", setup: { rem_min: 1 } }));
  assert.deepEqual(verdict(d), ["would_place", "watch"]);
  assert.equal(a.auto.status().t2.today.pending, 0);
  assert.equal(d?.plan?.good_until, iso(arrive + 3600 * SEC));

  // Over 90 s after the close it is too late for that candle, and it still does not wait for the next.
  a.clock.now = c2Close + 95 * SEC;
  assert.deepEqual(verdict(await a.send(t2Alert(a.clock.now, { ticker: "WXYZ", setup: { rem_min: 1 } }))), ["skipped", "stale_alert"]);
  assert.equal(a.auto.status().t2.today.pending, 0);
});

test("auto 2T: a heads-up waits for the candle it fired in, whatever its minute", async (t) => {
  const a = await autoRig(t, { mode: "watch", now: ny("09:41:59"), world: knowMoreTickers });
  const cases: Array<[ticker: string, arrives: string, rem: number]> = [
    ["ABCD", "09:41:59", 3], // the server's clock a second behind TradingView's
    ["WXYZ", "09:42:00", 3],
    ["QQQQ", "09:43:59", 2],
    ["EEEE", "09:44:58", 1],
    ["FFFF", "09:45:01", 1], // after the close, inside the settle time
  ];
  for (const [ticker, arrives, rem] of cases) {
    a.clock.now = ny(arrives);
    assert.equal(await a.send(t2Alert(a.clock.now, { ticker, setup: { rem_min: rem } })), undefined, `${ticker} waits`);
    const waiting = a.auto.status().t2.pending.find((p) => p.ticker === ticker);
    assert.equal(waiting?.ready_at, iso(ny("09:45:03")), `${ticker}, ${rem} min left, received ${arrives}`);
  }
});

test("auto 2T: a gray 2T asks for its stock's candles when the stock is on the Momentum list", async (t) => {
  const asked: Array<[string, string]> = [];
  const at = ny("09:45:20");
  const a = await autoRig(t, {
    mode: "watch",
    now: at,
    world: knowMoreTickers,
    onGrayT2: (ticker, alertAt) => {
      asked.push([ticker, alertAt]);
      if (ticker === "QQQQ") throw new Error("disk full");
    },
  });
  const gray = { mode: "quiet", why: "weak" } as const;
  await a.send(t2Alert(at, { ...gray, ticker: "ABCD", setup: { weak: true, rem_min: 0 } }));
  await a.send(t2Alert(at, { ...gray, ticker: "WXYZ", setup: { weak: true, rem_min: 0, on_screen: false } }));
  await a.send(t2Alert(at, { ...gray, ticker: "QQQQ", setup: { weak: true, rem_min: 0 } })); // a fault in the saver costs nothing here
  await a.send(t2Alert(at, { mode: "quiet", why: "offlist", ticker: "EEEE", setup: { on_screen: false } }));

  assert.deepEqual(asked, [["ABCD", iso(at)], ["QQQQ", iso(at)]]);
  assert.equal(a.auto.status().t2.today.weak_t2s, 3);
  assert.equal(a.auto.status().t2.today.offlist_t2s, 1);
  assert.equal(a.auto.status().decisions.length, 0);
  const lines = a.journal.ofType("auto_alert").filter((line) => line["weak"] === true);
  assert.deepEqual(lines.map((line) => [line["ticker"], line["off_list"]]), [["ABCD", false], ["WXYZ", true], ["QQQQ", false]]);
});

test("auto 2T: a 2T by hand (t2h) is never decided, queued, counted or bought, in Watch only or On; its candles are kept", async (t) => {
  for (const mode of ["watch", "on"] as const) {
    const asked: string[] = [];
    const at = ny("09:45:20");
    const a = await autoRig(t, { mode, now: at, world: knowMoreTickers, onGrayT2: (ticker) => asked.push(ticker) });
    // Everything the automation would need to buy it: clean candles, a fresh alert on the list, readings inside its own limits.
    a.world.history.set("ABCD|15 mins", clean15mBars(ny("09:45:00"), { includeDevelopingC3: 3.1 }));
    const hand = { stage: "t2h", setup: { stage: "t2h", rem_min: 0, slope_pct: 3, hand_n: 1, hand_why: "high", half_px: 2.78 } } as const;
    const alert = t2Alert(at, { ...hand, ticker: "ABCD" });
    assert.equal(await a.send(alert), undefined);
    assert.equal(await a.send(alert), undefined); // the same one again (the feed's replay)
    assert.equal(await a.send(t2Alert(at, { ...hand, ticker: "WXYZ", why: "offlist", setup: { ...hand.setup, on_screen: false } })), undefined);
    await a.auto.flushPendingT2();

    const { t2, decisions } = a.auto.status();
    assert.deepEqual([t2.today.strong_t2s, t2.today.weak_t2s, t2.today.offlist_t2s, t2.today.pending, t2.today.placed], [0, 0, 0, 0, 0], mode);
    assert.equal(decisions.length, 0);
    assert.equal(a.world.allPlaced().length, 0);
    assert.deepEqual(asked, ["ABCD"]);
    const lines = a.journal.ofType("auto_alert");
    assert.deepEqual(lines.map((line) => [line["stage"], line["ticker"], line["weak"], line["off_list"], line["hand_why"]]), [["t2h", "ABCD", true, false, "high"], ["t2h", "WXYZ", true, true, "high"]]);

    // The same candle as a green 2T is decided as ever.
    const green = await a.send(t2Alert(at, { ticker: "ABCD", setup: { rem_min: 0 } }));
    assert.deepEqual(verdict(green), mode === "watch" ? ["would_place", "watch"] : ["placed", "placed"]);
  }
});

test("auto 2T: t2h rolls the day before deduping and is restored into seen on restart without changing 2T counts", async (t) => {
  const day1 = ny("09:45:20");
  const day2 = day1 + 24 * 60 * 60_000;
  const asked: string[] = [];
  const log = new RecordingJournal();
  const a = await autoRig(t, {
    mode: "watch",
    now: day1,
    journal: log,
    world: knowMoreTickers,
    onGrayT2: (ticker) => asked.push(ticker),
  });

  // Advance to the next NY day; a t2h arriving first must roll the day before recording its id in `seen`.
  a.clock.now = day2;
  const handAlert = t2Alert(day2, {
    stage: "t2h",
    ticker: "ABCD",
    setup: { stage: "t2h", rem_min: 0, slope_pct: 6, hand_n: 1, hand_why: "steep", half_px: 2.78 },
  });
  await a.send(handAlert);
  // A subsequent normal alert on day2 must NOT wipe day2's t2h id from `seen`.
  await a.send(t2Alert(day2 + 1000, { mode: "quiet", why: "weak", ticker: "WXYZ", setup: { weak: true, rem_min: 0, on_screen: false } }));
  await a.send(handAlert); // replay of the same day2 t2h

  assert.deepEqual(asked, ["ABCD"]);
  assert.equal(log.ofType("auto_alert").filter((line) => line["stage"] === "t2h").length, 1);

  // Restart reading day2's journal: t2h is restored into `seen` (no duplicate on replay) and does not bump weak_t2s/offlist_t2s.
  const askedAfter: string[] = [];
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
    onGrayT2: (ticker) => askedAfter.push(ticker),
  });
  t.after(() => restored.close());
  assert.equal(restored.status().t2.today.weak_t2s, 1);
  assert.equal(restored.status().t2.today.offlist_t2s, 0);

  restored.onSetup(handAlert);
  await restored.idle();
  assert.deepEqual(askedAfter, []);
  assert.equal(log.ofType("auto_alert").filter((line) => line["stage"] === "t2h").length, 1);
});

test("auto 2T: rejects candle #2 that broke below EMA 7 before close (c2_broke_ema) and flat c1 chop (flat_c1_ema)", async (t) => {
  const c2Close = ny("09:45:00");
  const ready = c2Close + 3000;
  const a = await autoRig(t, { mode: "watch", now: ready, world: knowMoreTickers });

  // Case 1: candle #2 broke down and closed well below 15m EMA 7 -> c2_broke_ema!
  a.world.history.set("ABCD|15 mins", clean15mBars(c2Close, { c2CloseOverride: 2.3 }));
  const broken = await a.send(t2Alert(c2Close, { ticker: "ABCD", setup: { rem_min: 0 } }));
  assert.deepEqual(verdict(broken), ["skipped", "c2_broke_ema"]);

  // Case 2: flat chop on candle #1 followed by single spike on candle #2 (v71 filter, like KITT/MODD) -> flat_c1_ema!
  a.world.history.set("WXYZ|15 mins", clean15mBars(c2Close, { flatBeforeC2: true }));
  const flatC1 = await a.send(t2Alert(c2Close, { ticker: "WXYZ", setup: { rem_min: 0 } }));
  assert.deepEqual(verdict(flatC1), ["skipped", "flat_c1_ema"]);
});

// ------------------------------------------------------------ On mode: static bracket, $500 x 6 budget, 3-stop kill-switch, sub-$1

test("auto 2T: On mode places static GTD limit (+25%/-8%, 60m, Follow OFF), enforces no_c2_candles, and supports sub-$1", async (t) => {
  const c2Close = ny("10:00:00");
  const ready = c2Close + 3000;
  const a = await autoRig(t, {
    mode: "on",
    now: ready,
    world: knowMoreTickers,
    config: (c) => {
      c.limits.maxShares = 5000;
    },
  });

  // 1. Missing TWS 15m candles in On mode -> fail-closed (no_c2_candles)
  a.world.history.set("WXYZ|15 mins", []);
  const noBars = await a.send(t2Alert(c2Close, { ticker: "WXYZ", setup: { rem_min: 0 } }));
  assert.deepEqual(verdict(noBars), ["skipped", "no_c2_candles"]);
  assert.equal(a.world.allPlaced().length, 0);

  // 2. Sub-$1 runner (base 0.35 -> c2 around $0.70, minPrice = 0) places real static GTD limit bracket!
  a.world.history.set("ABCD|15 mins", clean15mBars(c2Close, { base: 0.35, includeDevelopingC3: 0.72 }));
  const placed = await a.send(t2Alert(c2Close, { ticker: "ABCD", price: 0.71, setup: { rem_min: 0, ema: 0.69, proj_ema: 0.71 } }));
  assert.deepEqual(verdict(placed), ["placed", "placed"]);
  const rec = a.bridge.orders().find((o) => o.order_id === placed?.order_id);
  assert.ok(rec !== undefined);
  assert.equal(rec.source, "auto");
  assert.equal(rec.asked.stage, "t2");
  assert.equal(rec.entry, "limit");
  assert.equal(rec.follow ?? null, null, "2T orders must be STATIC (Follow = OFF)");
  assert.ok(rec.sent.qty > 500, `expected >500 shares on sub-$1 $500 buy, got ${rec.sent.qty}`);
  assert.equal(rec.sent.good_until, iso(ready + 3600 * SEC));
  assert.ok(rec.sent.take_profit !== null && Math.abs(rec.sent.take_profit / rec.sent.limit - 1.25) < 0.01);
  assert.ok(rec.sent.stop !== null && Math.abs(rec.sent.stop / rec.sent.limit - 0.92) < 0.01);

  // 3. Shared ticker_open blocks PULL on ABCD while 2T order is working!
  taken(a, rec.order_id);
  const blockedPull = await a.send(pull(ready + 5 * SEC, { ticker: "ABCD" }));
  assert.deepEqual(verdict(blockedPull), ["skipped", "ticker_open"]);
});

test("auto 2T: 6-trade ($3,000) daily cap and 3-stop kill-switch operate independently from PULL", async (t) => {
  const c2Close = ny("10:00:00");
  const ready = c2Close + 3000;
  const a = await autoRig(t, {
    mode: "on",
    now: ready,
    world: knowMoreTickers,
    config: (c) => {
      // Test with 2-trade budget ($1,000) and 2-stop kill-switch on 2T, while PULL stays unaffected.
      c.auto.t2.windows = [{ start: "07:00", end: "16:00", amountUsd: 500, budgetUsd: 1000 }];
      c.auto.t2.maxStopsPerDay = 2;
    },
  });
  for (const sym of ["ABCD", "WXYZ", "QQQQ", "EEEE", "FFFF"]) {
    a.world.history.set(`${sym}|15 mins`, clean15mBars(c2Close, { includeDevelopingC3: 3.1 }));
  }

  // Place a waiting PULL order on EEEE so we can prove 2T range-full does NOT cancel PULL!
  const pullDec = await a.send(pull(ready, { ticker: "EEEE" }));
  assert.deepEqual(verdict(pullDec), ["placed", "placed"]);
  const pullId = pullDec!.order_id!;
  taken(a, pullId);

  // Place 3 waiting 2T orders on ABCD, WXYZ, QQQQ
  const d1 = await a.send(t2Alert(c2Close, { ticker: "ABCD", setup: { rem_min: 0 } }));
  const d2 = await a.send(t2Alert(c2Close, { ticker: "WXYZ", setup: { rem_min: 0 } }));
  const d3 = await a.send(t2Alert(c2Close, { ticker: "QQQQ", setup: { rem_min: 0 } }));
  const id1 = d1!.order_id!;
  const id2 = d2!.order_id!;
  const id3 = d3!.order_id!;
  taken(a, id1);
  taken(a, id2);
  taken(a, id3);

  // Fill 2 of 2 2T trades -> waiting 2T order #3 (QQQQ) is cancelled, PULL order (EEEE) is NOT touched!
  boughtAll(a, id1, 3.0);
  soldAtTarget(a, id1, 3.75);
  boughtAll(a, id2, 3.0);
  assert.deepEqual(cancels(a), [id3]);
  assert.equal(a.auto.status().t2.blocked, "day_full");
  assert.equal(a.auto.status().blocked, null, "PULL channel stays open");

  // Next 2T alert is skipped (day_full)
  const d4 = await a.send(t2Alert(c2Close, { ticker: "FFFF", setup: { rem_min: 0 } }));
  assert.deepEqual(verdict(d4), ["skipped", "day_full"]);
});

test("auto 2T: 3-stop kill-switch cancels waiting 2T buys & pending timers without cancelling PULL", async (t) => {
  const c2Close = ny("10:00:00");
  const ready = c2Close + 3000;
  const a = await autoRig(t, {
    mode: "on",
    now: ready,
    world: knowMoreTickers,
    config: (c) => {
      c.auto.t2.maxStopsPerDay = 2;
    },
  });
  for (const sym of ["ABCD", "WXYZ", "QQQQ", "EEEE"]) {
    a.world.history.set(`${sym}|15 mins`, clean15mBars(c2Close, { includeDevelopingC3: 3.1 }));
  }

  const d1 = await a.send(t2Alert(c2Close, { ticker: "ABCD", setup: { rem_min: 0 } }));
  const d2 = await a.send(t2Alert(c2Close, { ticker: "WXYZ", setup: { rem_min: 0 } }));
  const d3 = await a.send(t2Alert(c2Close, { ticker: "QQQQ", setup: { rem_min: 0 } }));
  const id1 = d1!.order_id!;
  const id2 = d2!.order_id!;
  const id3 = d3!.order_id!;
  taken(a, id1);
  taken(a, id2);
  taken(a, id3);

  // Also queue a pending 2T heads-up for next 15m candle on EEEE
  a.clock.now = ny("10:12:05");
  await a.send(t2Alert(a.clock.now, { ticker: "EEEE", setup: { rem_min: 3 } }));
  assert.equal(a.auto.status().t2.today.pending, 1);

  // Stop out trades 1 & 2 -> hits 2T stop kill-switch -> cancels waiting QQQQ AND clears pending EEEE!
  boughtAll(a, id1, 3.0);
  soldAtStop(a, id1, 2.75);
  boughtAll(a, id2, 3.0);
  soldAtStop(a, id2, 2.75);

  assert.deepEqual(cancels(a), [id3]);
  assert.equal(a.auto.status().t2.today.stops, 2);
  assert.equal(a.auto.status().t2.today.pending, 0);
  assert.equal(a.auto.status().t2.blocked, "stop_limit");
  assert.equal(a.auto.status().blocked, null, "PULL kill-switch is independent");
});

test("auto 2T: journal restores both PULL and 2T decisions & counts on restart", async (t) => {
  const c2Close = ny("10:00:00");
  const ready = c2Close + 3000;
  const log = new RecordingJournal();
  const a = await autoRig(t, { mode: "watch", now: ready, journal: log, world: knowMoreTickers });
  a.world.history.set("ABCD|15 mins", clean15mBars(c2Close, { includeDevelopingC3: 3.1 }));

  const dPull = await a.send(pull(ready, { ticker: "WXYZ" }));
  const dT2 = await a.send(t2Alert(c2Close, { ticker: "ABCD", setup: { rem_min: 0 } }));
  assert.deepEqual(verdict(dPull), ["would_place", "watch"]);
  assert.deepEqual(verdict(dT2), ["would_place", "watch"]);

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
  const st = restored.status();
  assert.equal(st.today.strong_pulls, 1);
  assert.equal(st.today.waiting, 1);
  assert.equal(st.t2.today.strong_t2s, 1);
  assert.equal(st.t2.today.waiting, 1);
  assert.equal(st.decisions.length, 2);
  assert.deepEqual(
    st.decisions.map((d) => d.stage).sort(),
    ["pull", "t2"],
  );
});
