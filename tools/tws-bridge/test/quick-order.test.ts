import assert from "node:assert/strict";
import { test } from "node:test";
import { computeEma, computeProjectedEma } from "../src/order.js";
import { isNyEthSession } from "../src/time.js";
import { buy, refuses, rig, type Rig } from "./harness.js";
import { changes } from "./scenes.js";

// The quick order on a stock that is running (2026-12-11, the operator after OBAI: "It's impossible
// to buy if stock is moving quickly … I need to buy it if I'm trying to do so"). Four things:
// the ask it is priced from is a fresh one, not TWS's first answer; it has an offset of its own;
// its chase is not held to 3% of where it started; and the click after a cancel is not a double.
//
// The rig's quick order at an ask of 2.50: buy 100 @ 2.53 (+1%), take-profit 2.78, stop 2.40.

/** A quick order for ABCD that TWS has taken: the buy works, a second has passed. */
async function quickWorking(r: Rig): Promise<void> {
  const placed = await r.bridge.order({ ticker: "ABCD", quick: true });
  const ib = r.world.current;
  ib.emit("orderStatus", placed.order_id, "Submitted", 0, placed.qty, 0);
  ib.emit("orderStatus", placed.order_id + 1, "PreSubmitted", 0, placed.qty, 0);
  ib.emit("orderStatus", placed.order_id + 2, "PreSubmitted", 0, placed.qty, 0);
  r.clock.now += 1000;
}

test("quick order: its own offset over the ask, and nothing said of an alert", async (t) => {
  const r = await rig(t, { config: (c) => (c.order.quickLimitOffsetPct = 2), world: (w) => w.asks.set("ABCD", 2.5) });
  const preview = await r.bridge.preview({ ticker: "ABCD", quick: true });
  assert.equal(preview.limit, 2.55); // 2.50 + 2%
  const limit = preview.checks.find((check) => check.name === "limit")?.detail ?? "";
  assert.match(limit, /^2\.55 = the ask 2\.50 \+ 2%/);
  assert.doesNotMatch(limit, /past the alert/);

  // An alert's order keeps the click's offset: 2.50 + 1%.
  assert.equal((await r.bridge.preview(buy())).limit, 2.53);
  // A quick stop entry has its trigger and limit from entryStopPct, as before.
  assert.equal((await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "stop" })).trigger, 2.58);
});

test("quick order: a file without quickLimitOffsetPct uses limitOffsetPct", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  assert.equal(r.config.order.quickLimitOffsetPct, 1);
  assert.equal((await r.bridge.preview({ ticker: "ABCD", quick: true })).limit, 2.53);
});

test("quick order: its chase goes to the ask however far the stock has run", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  await quickWorking(r);
  r.world.asks.set("ABCD", 3.2); // 28% over where it started

  const result = await r.bridge.chase({ order_id: 1000 });
  assert.deepEqual([result.limit, result.take_profit, result.stop], [3.23, 3.55, 3.06]);
  assert.deepEqual(changes(r.world.current).map(([id, , price]) => [id, price]), [
    [1000, 3.23],
    [1001, 3.55],
    [1002, 3.02], // the stop's own limit, 1% under its trigger 3.06, rounded down
  ]);
});

test("quick order: an alert's order is still held to maxChasePct of its alert", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  const placed = await r.bridge.order(buy());
  r.world.current.emit("orderStatus", placed.order_id, "Submitted", 0, placed.qty, 0);
  r.clock.now += 1000;
  r.world.asks.set("ABCD", 3.2);
  await refuses(r.bridge.chase({ order_id: 1000 }), 422, "chase", /is 29\.2% past the alert \(the limit is 3%\)/);
  assert.deepEqual(changes(r.world.current), []);
});

test("quick order: a chase that would make the buy more dollars than maxNotionalUsd is refused, nothing sent", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  await quickWorking(r);
  r.world.asks.set("ABCD", 10.5); // 100 × 10.61 = $1,061 of the $1,000 allowed
  await refuses(r.bridge.chase({ order_id: 1000 }), 422, "too_large", /the chase would make the buy \$1061\.00 \(100 × 10\.61\), above maxNotionalUsd \(\$1000\)/);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(r.bridge.orders()[0]?.chases, 0);

  r.world.asks.set("ABCD", 9.8); // 100 × 9.90 = $990
  assert.equal((await r.bridge.chase({ order_id: 1000 })).limit, 9.9);
});

test("quick order: after its cancel the next click goes through at once", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  await r.bridge.order({ ticker: "ABCD", quick: true });
  r.clock.now += 2000;
  r.bridge.cancel({ order_id: 1000 });
  // Until TWS says the buy is cancelled it may still fill: a second buy beside it is a double.
  await refuses(r.bridge.order({ ticker: "ABCD", quick: true }), 409, "duplicate", /ABCD was ordered 2s ago/);
  r.world.current.emit("orderStatus", 1000, "Cancelled", 0, 100, 0);

  r.world.asks.set("ABCD", 2.9);
  const again = await r.bridge.order({ ticker: "ABCD", quick: true });
  assert.deepEqual([again.order_id, again.limit], [1003, 2.93]);
  // That one works: the window is counted from it.
  await refuses(r.bridge.order({ ticker: "ABCD", quick: true }), 409, "duplicate", /ABCD was ordered 0s ago/);
});

test("quick order: a buy cancelled after part of it filled still starts the window", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.5) });
  await r.bridge.order({ ticker: "ABCD", quick: true });
  r.world.current.emit("orderStatus", 1000, "Cancelled", 40, 60, 2.52);
  r.clock.now += 3000;
  await refuses(r.bridge.order({ ticker: "ABCD", quick: true }), 409, "duplicate", /ABCD was ordered 3s ago/);
});

test("quote read: the last price heard in the settle time is the one used, not TWS's first answer", async (t) => {
  // TWS answers a new stream with the price it kept from before (2.50); the live one follows (2.90).
  const r = await rig(t, {
    quoteSettleMs: 25,
    world: (w) => {
      w.asks.set("ABCD", 2.5);
      w.onMktData = (ib, reqId) => {
        setTimeout(() => ib.emit("tickPrice", reqId, 2, 2.9), 5);
      };
    },
  });
  const result = await r.bridge.order({ ticker: "ABCD", quick: true });
  assert.equal(result.limit, 2.93); // 2.90 + 1%
  assert.equal(r.bridge.orders()[0]?.asked.alert_price, 2.9);

  const read = r.journal.events.find((event) => event["type"] === "quote_read");
  assert.deepEqual([read?.["ticker"], read?.["side"], read?.["price"], read?.["first"], read?.["ticks"]], ["ABCD", "ask", 2.9, 2.5, 2]);
  // The stream the read opened is closed again.
  assert.equal(r.world.current.callsOf("reqMktData").length, r.world.current.callsOf("cancelMktData").length);
});

test("quote read: with nothing new in the settle time the first answer stands", async (t) => {
  const r = await rig(t, { quoteSettleMs: 15, world: (w) => w.asks.set("ABCD", 2.5) });
  const result = await r.bridge.order({ ticker: "ABCD", quick: true });
  assert.equal(result.limit, 2.53);
  const read = r.journal.events.find((event) => event["type"] === "quote_read");
  assert.deepEqual([read?.["price"], read?.["first"], read?.["ticks"]], [2.5, 2.5, 1]);
});

test("quote read: the bid of a Sell is read the same way", async (t) => {
  const r = await rig(t, {
    quoteSettleMs: 25,
    world: (w) => {
      w.asks.set("ABCD", 2.5);
      w.onMktData = (ib, reqId) => {
        setTimeout(() => ib.emit("tickPrice", reqId, 1, 2.3), 5);
      };
    },
  });
  await r.bridge.order({ ticker: "ABCD", quick: true });
  const ib = r.world.current;
  ib.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1000, execId: "b1", shares: 100, price: 2.5, cumQty: 100, avgPrice: 2.5, time: "20261125 10:00:01" });
  ib.emit("orderStatus", 1000, "Filled", 100, 0, 2.5);
  ib.emit("orderStatus", 1001, "Submitted", 0, 100, 0);
  ib.emit("orderStatus", 1002, "PreSubmitted", 0, 100, 0);
  r.world.positions.set(111, 100);
  r.clock.now += 1000;

  await r.bridge.sell({ order_id: 1000 });
  const reads = r.journal.events.filter((event) => event["type"] === "quote_read" && event["side"] === "bid");
  assert.deepEqual(reads.map((read) => [read["price"], read["first"], read["ticks"]]), [[2.3, 2.49, 2]]);
});

/** Builds synthetic 1-minute (or N-minute) bars ending right at `endMs` with the given closes. */
function barsFromCloses(closes: number[], endMs: number, stepSec = 60) {
  const endSec = Math.floor(endMs / 1000);
  const startSec = endSec - (closes.length - 1) * stepSec;
  return closes.map((c, idx) => ({ t: startSec + idx * stepSec, o: c, h: c, l: c, c, v: 1000, n: 10 }));
}

test("computeEma: matches TradingView SMA-seeded EMA and rejects insufficient/bad inputs", () => {
  assert.equal(computeEma([1, 2, 3], 4), null);
  assert.equal(computeEma([1, 2, 3], 0), null);
  assert.equal(computeEma([1, Number.NaN, 3], 2), null);
  assert.equal(computeEma([5, 5, 5, 5, 5], 5), 5);
  // Seed = SMA(1, 2, 3) = 2; k = 2/(3+1) = 0.5; next close 5 -> 5*0.5 + 2*0.5 = 3.5; next 7 -> 7*0.5 + 3.5*0.5 = 5.25
  assert.equal(computeEma([1, 2, 3, 5, 7], 3), 5.25);
});

test("quick EMA limit: computes live TWS EMA (20 EMA +1%, TP +15%, SL -8%) and places GTD resting bracket", async (t) => {
  // 25 flat bars at $5.00 -> EMA 20 is exactly $5.00.
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.takeProfitPct = 12;
      c.order.stopPct = 6;
      c.order.stopLimitOffsetPct = 3;
      c.order.entryLimitOffsetPct = 0.5;
      c.order.entryLimitValidSec = 600;
      c.order.entryLimitMaxBelowPct = 3;
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r.clock.now, 60));

  assert.equal(r.bridge.status().ema_limit, true);

  const placed = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    stage: "manual_ema",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 1,
    take_profit_pct: 15,
    stop_pct: 8,
  });

  // EMA 20 = 5.00; +1% = 5.05; qty = floor(500 / 5.05) = 99; TP = 5.05 * 1.15 = 5.81; SL = roundDown(5.05 * 0.92) = 4.64; stopLimit = roundDown(4.64 * 0.97) = 4.50
  assert.equal(placed.entry, "limit");
  assert.equal(placed.limit, 5.05);
  assert.equal(placed.qty, 99);
  assert.equal(placed.take_profit, 5.81);
  assert.equal(placed.stop, 4.64);
  assert.equal(placed.stop_limit, 4.5);
  assert.ok(placed.good_until !== null);
  assert.match(placed.note ?? "", /1m EMA 20 = 5\.00 \(25 bars\)/);

  // Verify reqHistoricalData asked TWS for 1 min / 2 D
  const histCall = r.world.current.callsOf("reqHistoricalData")[0];
  assert.ok(histCall !== undefined);
  assert.equal(histCall.args[3], "2 D");
  assert.equal(histCall.args[4], "1 min");

  // Book records computed EMA in asked.limit_price
  assert.equal(r.bridge.orders()[0]?.asked.limit_price, 5);
});

test("quick EMA limit: supports custom length/timeframe (7 EMA on 3m) and zero TP/SL overrides", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0.5;
    },
    world: (w) => {
      w.asks.set("ABCD", 10.5);
    },
  });
  const closes = [9.0, 9.2, 9.4, 9.6, 9.8, 10.0, 10.2, 10.4, 10.6, 10.8];
  const expectedEma = computeEma(closes, 7)!;
  r.world.history.set("ABCD|3 mins", barsFromCloses(closes, r.clock.now, 180));

  const preview = await r.bridge.preview({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 7,
    ema_tf: "3m",
    ema_offset_pct: 0,
    take_profit_pct: 0,
    stop_pct: 5,
  });

  assert.equal(preview.entry, "limit");
  assert.equal(preview.limit, Math.round(expectedEma * 100) / 100);
  assert.equal(preview.take_profit, null);
  assert.ok(preview.stop !== null && preview.stop < preview.limit);
  const histCall = r.world.current.callsOf("reqHistoricalData")[0];
  assert.equal(histCall?.args[3], "3 D");
  assert.equal(histCall?.args[4], "3 mins");
});

test("quick EMA limit: validates params, refuses insufficient candles (no_ema), and enforces anti-knife guard", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.entryLimitMaxBelowPct = 3;
    },
    world: (w) => {
      w.asks.set("ABCD", 4.7); // >3% below 5.05 limit
      w.asks.set("WXYZ", 5.2);
    },
  });
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r.clock.now, 60));
  r.world.history.set("WXYZ|1 min", barsFromCloses(Array(5).fill(5.0), r.clock.now, 60));

  // Validation errors
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 1 }), 400, "bad_request", /ema_len/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 201 }), 400, "bad_request", /ema_len/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, ema_tf: "4m" }), 400, "bad_request", /ema_tf/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, ema_offset_pct: 12 }), 400, "bad_request", /ema_offset_pct/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, take_profit_pct: 120 }), 400, "bad_request", /take_profit_pct/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, stop_pct: 60 }), 400, "bad_request", /stop_pct/);
  await refuses(r.bridge.preview(buy({ entry: "limit", limit_price: 5, ema_len: 20 })), 400, "bad_request", /quick limit order/);
  await refuses(r.bridge.preview(buy({ take_profit_pct: 15 })), 400, "bad_request", /quick orders/);

  // Too few candles -> 422 no_ema
  await refuses(
    r.bridge.preview({ ticker: "WXYZ", quick: true, entry: "limit", ema_len: 20, ema_tf: "1m" }),
    422,
    "no_ema",
    /need at least 20/,
  );

  // Anti-knife guard: ask 4.70 is 6.9% below limit 5.05 -> 422 below_level
  await refuses(
    r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, ema_tf: "1m", ema_offset_pct: 1, take_profit_pct: 15, stop_pct: 8 }),
    422,
    "below_level",
    /below the limit/,
  );

  // follow_ema requires ema_len
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, follow_ema: true }), 400, "bad_request", /follow_ema/);
});

async function waitFor(predicate: () => boolean, timeoutMs = 400): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("timed out waiting for condition");
}

test("auto-follow EMA: trails resting buy + TP + SL upward as EMA rises, never downward, and skips crash candles", async (t) => {
  const r = await rig(t, {
    emaFollowIntervalMs: 15,
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.stopLimitOffsetPct = 3;
      c.order.entryLimitValidSec = 600;
      c.order.entryLimitMaxBelowPct = 3;
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r.clock.now, 60));

  const placed = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    stage: "manual_ema",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 1,
    take_profit_pct: 15,
    stop_pct: 8,
    follow_ema: true,
  });
  const ib = r.world.current;
  ib.emit("orderStatus", placed.order_id, "Submitted", 0, placed.qty, 0);
  ib.emit("orderStatus", placed.order_id + 1, "PreSubmitted", 0, placed.qty, 0);
  ib.emit("orderStatus", placed.order_id + 2, "PreSubmitted", 0, placed.qty, 0);

  assert.equal(r.bridge.orders()[0]?.follow?.active, true);
  assert.equal(r.bridge.orders()[0]?.follow?.moves, 0);

  // Advance past CHANGE_SPACING_MS (300 ms): tiny +0.2% nudge (5.00 -> 5.01, limit 5.05 -> 5.06 = +0.20% < 0.3%) is skipped
  r.clock.now += 1000;
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.01), r.clock.now, 60));
  await waitFor(() => Math.abs((r.bridge.orders()[0]?.follow?.ema ?? 0) - 5.01) < 1e-6);
  assert.equal(r.bridge.orders()[0]?.sent.limit, 5.05);
  assert.equal(r.bridge.orders()[0]?.follow?.moves, 0);

  // Raise EMA 20 to $5.20 -> new limit 5.25 (+3.96% >= 0.3%), TP 6.04, SL 4.83, stopLimit 4.68
  r.clock.now += 1000;
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.2), r.clock.now, 60));

  await waitFor(() => (r.bridge.orders()[0]?.follow?.moves ?? 0) >= 1);
  const moved = r.bridge.orders()[0]!;
  assert.equal(moved.sent.limit, 5.25);
  assert.equal(moved.sent.take_profit, 6.04);
  assert.equal(moved.sent.stop, 4.83);
  assert.equal(moved.sent.stop_limit, 4.68);
  assert.equal(moved.chases, 0); // follow moves do not burn chase count
  assert.equal(moved.follow?.active, true);
  assert.ok(Math.abs((moved.follow?.ema ?? 0) - 5.2) < 1e-9);
  assert.deepEqual(changes(ib).map(([id, , price]) => [id, price]), [
    [1000, 5.25],
    [1001, 6.04],
    [1002, 4.68],
  ]);

  // EMA drops to 4.90 -> must NOT move limit downward
  const countBeforeDrop = changes(ib).length;
  r.clock.now += 1000;
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(4.9), r.clock.now, 60));
  await waitFor(() => (r.bridge.orders()[0]?.follow?.ema ?? 0) < 5.0);
  assert.equal(r.bridge.orders()[0]?.sent.limit, 5.25);
  assert.equal(changes(ib).length, countBeforeDrop);

  // EMA rises to 5.40, BUT latest bar crashed to 5.10 (>3% below 5.45 limit) -> anti-knife skips move
  r.clock.now += 1000;
  const crashCloses = [...Array(24).fill(5.45), 5.1];
  r.world.history.set("ABCD|1 min", barsFromCloses(crashCloses, r.clock.now, 60));
  await waitFor(() => r.journal.events.some((ev) => ev["type"] === "ema_follow_skip" && ev["reason"] === "below_level"));
  assert.equal(r.bridge.orders()[0]?.sent.limit, 5.25);
});

test("auto-follow EMA: stops immediately on fill, cancel, halt, or maxNotionalUsd cap", async (t) => {
  // 1) Stops on maxNotionalUsd cap while keeping existing order working
  const r = await rig(t, {
    emaFollowIntervalMs: 15,
    config: (c) => {
      c.order.amountUsd = 500;
      c.limits.maxNotionalUsd = 520; // 99 sh @ 5.05 = $499.95 ok; @ 5.35 = $529.65 > $520
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r.clock.now, 60));
  const placed = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 1,
    take_profit_pct: 15,
    stop_pct: 8,
    follow_ema: true,
  });
  r.world.current.emit("orderStatus", placed.order_id, "Submitted", 0, placed.qty, 0);
  r.clock.now += 1000;
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.3), r.clock.now, 60));
  await waitFor(() => r.bridge.orders()[0]?.follow?.active === false);
  assert.match(r.bridge.orders()[0]?.follow?.stopped_reason ?? "", /maxNotionalUsd/);
  assert.equal(r.bridge.orders()[0]?.sent.limit, 5.05);

  // 2) Stops immediately when filled
  const r2 = await rig(t, {
    emaFollowIntervalMs: 15,
    config: (c) => {
      c.order.amountUsd = 500;
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  r2.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r2.clock.now, 60));
  const p2 = await r2.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 1,
    take_profit_pct: 15,
    stop_pct: 8,
    follow_ema: true,
  });
  r2.world.current.emit("orderStatus", p2.order_id, "Filled", p2.qty, 0, 5.05);
  assert.equal(r2.bridge.orders()[0]?.follow?.active, false);

  // 3) Stops immediately when cancelled
  const r3 = await rig(t, {
    emaFollowIntervalMs: 15,
    config: (c) => {
      c.order.amountUsd = 500;
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  r3.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r3.clock.now, 60));
  const p3 = await r3.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 1,
    take_profit_pct: 15,
    stop_pct: 8,
    follow_ema: true,
  });
  r3.bridge.cancel({ order_id: p3.order_id });
  assert.equal(r3.bridge.orders()[0]?.follow?.active, false);
});

test("computeProjectedEma: locks at bar open, caps slope at 6%, never double-counts gaps or runs away during dips", () => {
  // 1) Stair-stepping runner: projected = max(emaAtOpen, emaPrev + capped slope) > emaAtOpen, locked during dips
  const baseSec = 1_700_000_000;
  const closedCloses = [0.525, 0.525, 0.525, 0.525, 0.525, 0.525, 0.525, 0.60, 0.68, 0.75];
  const makeBars = (devOpen: number, devClose: number) => [
    ...closedCloses.map((c, i) => ({ t: baseSec + i * 900, o: c, c })),
    { t: baseSec + closedCloses.length * 900, o: devOpen, c: devClose },
  ];
  const nowSec = baseSec + closedCloses.length * 900 + 300; // 5 min into developing bar

  const atOpen = computeProjectedEma(makeBars(0.74, 0.74), 7, nowSec, 900)!;
  const atDip = computeProjectedEma(makeBars(0.74, 0.68), 7, nowSec, 900)!;
  assert.ok(atOpen !== null && atDip !== null);
  // Locked at bar open: dipping from 0.74 -> 0.68 does NOT move projected EMA by even 1e-12!
  assert.equal(atDip.projected, atOpen.projected);
  // Boost was capped at 6% of emaPrev (raw slope > 6%)
  assert.ok(Math.abs(atOpen.boost - atOpen.emaPrev * 0.06) < 1e-9);
  assert.ok(Math.abs(atOpen.projected - (atOpen.emaPrev + atOpen.boost)) < 1e-9);
  assert.ok(atOpen.projected > atOpen.emaAtOpen);

  // 2) Fresh gapper (DXLG 15:00): open jumps far above emaPrev -> does NOT double-count slope on top of emaAtOpen
  const gapperClosed = [0.48, 0.48, 0.48, 0.48, 0.48, 0.48, 0.48, 0.56, 0.54, 0.60, 0.618];
  const gapperBars = [
    ...gapperClosed.map((c, i) => ({ t: baseSec + i * 900, o: c, c })),
    { t: baseSec + gapperClosed.length * 900, o: 0.618, c: 0.59 },
  ];
  const gapper = computeProjectedEma(gapperBars, 7, baseSec + gapperClosed.length * 900 + 600, 900)!;
  // Projected equals max(emaAtOpen, emaPrev + boost) (~0.56-0.57), strictly below old double-counted emaAtOpen + boost (~0.59)
  assert.ok(Math.abs(gapper.projected - Math.max(gapper.emaAtOpen, gapper.emaPrev + gapper.boost)) < 1e-9);
  assert.ok(gapper.projected < gapper.emaAtOpen + gapper.boost - 0.01);

  // 3) Flat base: slope = 0, projected === emaAtOpen (no artificial drop or boost)
  const flatBars = Array.from({ length: 12 }, (_, i) => ({ t: baseSec + i * 900, o: 5.0, c: 5.0 }));
  const flat = computeProjectedEma(flatBars, 7, baseSec + 11 * 900 + 60, 900)!;
  assert.equal(flat.slope, 0);
  assert.equal(flat.projected, 5.0);

  // 4) Boundary when new bar hasn't appeared in TWS yet (nowSec - last.t >= barSec): projects from last.c
  const closedOnly = closedCloses.map((c, i) => ({ t: baseSec + i * 900, o: c, c }));
  const boundary = computeProjectedEma(closedOnly, 7, baseSec + closedCloses.length * 900 + 5, 900)!;
  assert.ok(boundary.projected > boundary.emaPrev);
});

test("quick EMA limit: project_ema places order at Fast Projected EMA and auto-follows projected levels upward", async (t) => {
  const r = await rig(t, {
    emaFollowIntervalMs: 15,
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitMaxBelowPct = 5;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.82);
    },
  });
  assert.equal(r.bridge.status().ema_project, true);

  // Reject project_ema without ema_len
  await refuses(
    r.bridge.order({ ticker: "ABCD", quick: true, project_ema: true }),
    400,
    "bad_request",
    /project_ema is only accepted with ema_len/,
  );

  // Build rising 15m bars (similar to JUNS 19:45 -> 20:00)
  const stepSec = 900;
  const nowSec = Math.floor(r.clock.now / 1000);
  const startCloses = [2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.4, 2.6, 2.8];
  const make15m = (closes: number[], devOpen: number, devClose: number, curSec: number) => {
    const devStart = curSec - 120; // 2 min into developing bar
    return [
      ...closes.map((c, i) => ({ t: devStart - (closes.length - i) * stepSec, o: c, h: c, l: c, c, v: 1000, n: 10 })),
      { t: devStart, o: devOpen, h: Math.max(devOpen, devClose), l: Math.min(devOpen, devClose), c: devClose, v: 1000, n: 10 },
    ];
  };
  const bars1 = make15m(startCloses, 2.8, 2.8, nowSec);
  const expected1 = computeProjectedEma(bars1, 7, nowSec, stepSec)!;
  r.world.history.set("ABCD|15 mins", bars1);

  const placed = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 7,
    ema_tf: "15m",
    ema_offset_pct: 0.5,
    take_profit_pct: 15,
    stop_pct: 8,
    follow_ema: true,
    project_ema: true,
  });

  // Limit is based on Fast Projected EMA (+0.5%), strictly above raw EMA
  const rawEma1 = computeEma(bars1.map((b) => b.c), 7)!;
  assert.ok(expected1.projected > rawEma1);
  assert.ok(placed.limit > rawEma1 * 1.005);
  assert.match(placed.note ?? "", /15m Proj EMA 7 =/);
  assert.equal(r.bridge.orders()[0]?.follow?.project_ema, true);

  // Mark Submitted; advance 15m so next bar opens higher at 3.10 (and then dips to 2.95)
  r.world.current.emit("orderStatus", placed.order_id, "Submitted", 0, placed.qty, 0);
  r.clock.now += 1000;
  const nextSec = Math.floor(r.clock.now / 1000);
  const bars2 = make15m([...startCloses, 3.05], 3.1, 2.95, nextSec);
  const expected2 = computeProjectedEma(bars2, 7, nextSec, stepSec)!;
  r.world.history.set("ABCD|15 mins", bars2);

  await waitFor(() => (r.bridge.orders()[0]?.follow?.moves ?? 0) >= 1);
  const updated = r.bridge.orders()[0]!;
  assert.ok(updated.sent.limit > placed.limit);
  assert.ok(Math.abs(updated.follow!.ema - expected2.projected) < 1e-6);
});

test("isNyEthSession: includes Mon-Fri 04:00-20:00 NY (EST & EDT) and excludes overnight ATS and weekends", () => {
  // EST (UTC-5): 2026-12-21 is a Monday
  assert.equal(isNyEthSession(Date.parse("2026-12-21T08:59:59Z")), false); // Mon 03:59:59 ET (overnight)
  assert.equal(isNyEthSession(Date.parse("2026-12-21T09:00:00Z")), true); // Mon 04:00:00 ET (premarket open)
  assert.equal(isNyEthSession(Date.parse("2026-12-21T14:30:00Z")), true); // Mon 09:30:00 ET (RTH)
  assert.equal(isNyEthSession(Date.parse("2026-12-22T00:59:59Z")), true); // Mon 19:59:59 ET (AH end)
  assert.equal(isNyEthSession(Date.parse("2026-12-22T01:00:00Z")), false); // Mon 20:00:00 ET (overnight start)
  assert.equal(isNyEthSession(Date.parse("2026-12-20T15:00:00Z")), false); // Sun 10:00:00 ET (weekend)
  assert.equal(isNyEthSession(Date.parse("2026-12-21T02:00:00Z")), false); // Sun 21:00:00 ET (Sun overnight)

  // EDT (UTC-4): 2026-07-15 is a Wednesday
  assert.equal(isNyEthSession(Date.parse("2026-07-15T07:59:59Z")), false); // Wed 03:59:59 EDT
  assert.equal(isNyEthSession(Date.parse("2026-07-15T08:00:00Z")), true); // Wed 04:00:00 EDT
  assert.equal(isNyEthSession(Date.parse("2026-07-15T23:59:59Z")), true); // Wed 19:59:59 EDT
  assert.equal(isNyEthSession(Date.parse("2026-07-16T00:00:00Z")), false); // Wed 20:00:00 EDT
});

test("quick EMA limit: ignores IBKR overnight ATS bars and zero-volume filler bars to match TradingView ETH", async (t) => {
  // Reproduce DXLG 2026-12-21 04:55:31 ET (09:55:31Z): stock closed Friday at $0.48, spiked to
  // $0.72 in IBKR overnight ATS (21:00-03:45 ET, NOT shown on TradingView ETH), then traded
  // premarket 15m bars 04:00 (0.56), 04:15 (0.54), 04:30 (0.60), developing 04:45 (open 0.60, live 0.68).
  const nowMs = Date.parse("2026-12-21T09:55:31Z");
  const r = await rig(t, {
    now: nowMs,
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitMaxBelowPct = 0;
      c.limits.maxShares = 2000;
    },
    world: (w) => {
      w.asks.set("ABCD", 0.6794);
    },
  });

  // 10 traded Friday ETH 15m bars at $0.48 (Fri 13:30-15:45 ET = 18:30-20:45Z)
  const friStart = Date.parse("2026-12-18T18:30:00Z") / 1000;
  const friBars = Array.from({ length: 10 }, (_, i) => ({
    t: friStart + i * 900,
    o: 0.48,
    h: 0.48,
    l: 0.48,
    c: 0.48,
    v: 5000,
    n: 20,
  }));
  // 28 overnight ATS 15m bars at $0.72 (Sun 21:00 - Mon 03:45 ET = 02:00-08:45Z) — MUST BE IGNORED
  const overnightStart = Date.parse("2026-12-21T02:00:00Z") / 1000;
  const overnightBars = Array.from({ length: 28 }, (_, i) => ({
    t: overnightStart + i * 900,
    o: 0.72,
    h: 0.72,
    l: 0.72,
    c: 0.72,
    v: 10000,
    n: 30,
  }));
  // 4 Monday premarket ETH 15m bars (04:00, 04:15, 04:30, developing 04:45)
  const monPmStart = Date.parse("2026-12-21T09:00:00Z") / 1000;
  const monPmBars = [
    { t: monPmStart, o: 0.68, h: 0.68, l: 0.49, c: 0.56, v: 500000, n: 1200 },
    { t: monPmStart + 900, o: 0.56, h: 0.57, l: 0.53, c: 0.54, v: 300000, n: 800 },
    { t: monPmStart + 1800, o: 0.54, h: 0.66, l: 0.535, c: 0.6, v: 900000, n: 2000 },
    { t: monPmStart + 2700, o: 0.6, h: 0.7, l: 0.59, c: 0.6794, v: 1500000, n: 3500 },
  ];

  r.world.history.set("ABCD|15 mins", [...friBars, ...overnightBars, ...monPmBars]);
  const ethOnly = [...friBars, ...monPmBars];
  const expectedProj = computeProjectedEma(ethOnly, 7, Math.floor(nowMs / 1000), 900)!.projected;
  const pollutedProj = computeProjectedEma([...friBars, ...overnightBars, ...monPmBars], 7, Math.floor(nowMs / 1000), 900)!.projected;
  // Sanity check: overnight bars WOULD have pulled Proj EMA above $0.62, while ETH-only stays around $0.56.
  assert.ok(pollutedProj > 0.62);
  assert.ok(expectedProj < 0.58);

  const preview = await r.bridge.preview({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 7,
    ema_tf: "15m",
    ema_offset_pct: 1,
    take_profit_pct: 20,
    stop_pct: 5,
    project_ema: true,
  });
  // Limit matches ETH-only projected EMA (+1%), NOT the overnight-polluted $0.63!
  assert.ok(Math.abs(preview.limit - expectedProj * 1.01) < 0.0005);
  assert.match(preview.note ?? "", /14 bars/);

  // Zero-volume carry-forward filler bars (`v: 0, n: 0`) inside ETH are also dropped (while odd-lot `v: 0, n: 1` is kept)
  const r2 = await rig(t, {
    now: Date.parse("2026-12-21T15:00:00Z"), // Mon 10:00 ET
    world: (w) => w.asks.set("ABCD", 5.5),
  });
  const baseSec = Date.parse("2026-12-21T14:00:00Z") / 1000; // 09:00 ET
  const traded = Array.from({ length: 20 }, (_, i) => ({
    t: baseSec + i * 60,
    o: 5.0,
    h: 5.0,
    l: 5.0,
    c: 5.0,
    v: i === 19 ? 0 : 100, // last bar is an odd-lot trade (v=0, n=1) -> must be kept
    n: 1,
  }));
  const fillers = Array.from({ length: 30 }, (_, i) => ({
    t: baseSec + (20 + i) * 60,
    o: 6.0,
    h: 6.0,
    l: 6.0,
    c: 6.0,
    v: 0,
    n: 0,
  }));
  r2.world.history.set("ABCD|1 min", [...traded, ...fillers]);
  const cleanPreview = await r2.bridge.preview({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 0,
  });
  // All 30 $6.00 zero-volume filler bars ignored -> EMA 20 stays $5.00 (20 bars)
  assert.equal(cleanPreview.limit, 5.0);
  assert.match(cleanPreview.note ?? "", /20 bars/);

  // Ultra-thin fallback: when fewer than `len` traded ETH bars exist, keep zero-volume ETH bars (still excluding overnight!)
  const thinOvernight = Array.from({ length: 30 }, (_, i) => ({
    t: Date.parse("2026-12-21T02:00:00Z") / 1000 + i * 60,
    o: 9.0,
    h: 9.0,
    l: 9.0,
    c: 9.0,
    v: 1000,
    n: 5,
  }));
  const thinEth = [
    ...Array.from({ length: 5 }, (_, i) => ({ t: baseSec + i * 60, o: 5.0, h: 5.0, l: 5.0, c: 5.0, v: 100, n: 1 })),
    ...Array.from({ length: 20 }, (_, i) => ({ t: baseSec + (5 + i) * 60, o: 5.0, h: 5.0, l: 5.0, c: 5.0, v: 0, n: 0 })),
  ];
  r2.world.history.set("WXYZ|1 min", [...thinOvernight, ...thinEth]);
  r2.world.asks.set("WXYZ", 5.2);
  const thinPreview = await r2.bridge.preview({
    ticker: "WXYZ",
    quick: true,
    entry: "limit",
    ema_len: 20,
    ema_tf: "1m",
    ema_offset_pct: 0,
  });
  assert.equal(thinPreview.limit, 5.0);
});

test("quick EMA limit: auto-scales GTD expiry by timeframe (1m=10m, 5m=30m, 15m=60m) and accepts explicit valid_sec", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.entryLimitValidSec = 600;
      c.order.entryLimitMaxBelowPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 5.2);
    },
  });
  assert.equal(r.bridge.status().ema_valid_sec, true);
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(25).fill(5.0), r.clock.now, 60));
  r.world.history.set("ABCD|5 mins", barsFromCloses(Array(25).fill(5.0), r.clock.now, 300));
  r.world.history.set("ABCD|15 mins", barsFromCloses(Array(25).fill(5.0), r.clock.now, 900));

  const p1 = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 20, ema_tf: "1m" });
  const p5 = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "5m" });
  const p15 = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "15m" });
  const pCustom = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "15m", valid_sec: 7200 });

  assert.equal(Date.parse(p1.good_until!) - r.clock.now, 600_000); // 10m
  assert.equal(Date.parse(p5.good_until!) - r.clock.now, 1_800_000); // 30m
  assert.equal(Date.parse(p15.good_until!) - r.clock.now, 3_600_000); // 60m
  assert.equal(Date.parse(pCustom.good_until!) - r.clock.now, 7_200_000); // 2h

  // Placed order carries the 60m GTD on 15m (and 2h when explicit valid_sec passed)
  const placed = await r.bridge.order({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "15m", valid_sec: 2700 });
  assert.equal(Date.parse(placed.good_until!) - r.clock.now, 2_700_000); // 45m

  // Validation
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, valid_sec: 1800 }), 400, "bad_request", /valid_sec is only accepted on a quick limit order/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, valid_sec: 30 }), 400, "bad_request", /valid_sec/);
  await refuses(r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, valid_sec: 604801 }), 400, "bad_request", /valid_sec/);
});

test("quick EMA limit: higher timeframes (30m, 1h, 2h, 4h, 1d) scale GTD, durations, and Daily YYYYMMDD Proj EMA", async (t) => {
  // Tuesday 2026-12-29 10:30:00 ET (15:30:00 UTC) — middle of RTH, so today's daily candle is still developing.
  const rthMs = Date.parse("2026-12-29T15:30:00Z");
  const r = await rig(t, {
    now: rthMs,
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitValidSec = 600;
      c.order.entryLimitMaxBelowPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 10.5);
    },
  });

  // Build valid ETH bars for 30m, 1h, 2h, 4h (stepping back across weekdays inside 04:00-19:59 ET).
  const ethBars = (count: number, stepSec: number, close = 10.0) => {
    const out: Array<{ t: number; o: number; h: number; l: number; c: number; v: number; n: number }> = [];
    let cursor = Math.floor(rthMs / 1000) - stepSec;
    while (out.length < count) {
      if (isNyEthSession(cursor * 1000)) {
        out.push({ t: cursor, o: close, h: close + 0.1, l: close - 0.1, c: close, v: 5000, n: 25 });
      }
      cursor -= stepSec;
    }
    return out.reverse();
  };

  r.world.history.set("ABCD|30 mins", ethBars(25, 1800, 10.0));
  r.world.history.set("ABCD|1 hour", ethBars(25, 3600, 10.0));
  r.world.history.set("ABCD|2 hours", ethBars(25, 7200, 10.0));
  r.world.history.set("ABCD|4 hours", ethBars(25, 14400, 10.0));

  // Daily bars arriving as IBKR YYYYMMDD strings: 14 rising prior days + today's developing bar (20261229)
  // that opened at 10.00 and spiked to 12.00 live.
  const dailyDates = [
    20261209, 20261210, 20261211, 20261214, 20261215, 20261216, 20261217,
    20261218, 20261221, 20261222, 20261223, 20261224, 20261228,
  ];
  const dailyBars = [
    ...dailyDates.map((d, i) => {
      const c = 8.0 + i * 0.15;
      return { t: d, o: c - 0.05, h: c + 0.1, l: c - 0.1, c, v: 200000, n: 800 };
    }),
    { t: 20261229, o: 10.0, h: 12.2, l: 9.95, c: 12.0, v: 400000, n: 1500 },
  ];
  r.world.history.set("ABCD|1 day", dailyBars);

  const p30 = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "30m", ema_offset_pct: 0 });
  const p1h = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "1h", ema_offset_pct: 0 });
  const p2h = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "2h", ema_offset_pct: 0 });
  const p4h = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "4h", ema_offset_pct: 0 });
  const p1dRaw = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "1d", ema_offset_pct: 0 });
  const p1dProjRth = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "1d", ema_offset_pct: 0, project_ema: true });
  const p1dCustom3d = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "1d", valid_sec: 259200 });

  assert.equal(Date.parse(p30.good_until!) - rthMs, 7_200_000);       // 2h
  assert.equal(Date.parse(p1h.good_until!) - rthMs, 14_400_000);      // 4h
  assert.equal(Date.parse(p2h.good_until!) - rthMs, 21_600_000);      // 6h
  assert.equal(Date.parse(p4h.good_until!) - rthMs, 28_800_000);      // 8h
  assert.equal(Date.parse(p1dRaw.good_until!) - rthMs, 86_400_000);   // 1d
  assert.equal(Date.parse(p1dCustom3d.good_until!) - rthMs, 259_200_000); // 3d

  // During RTH (10:30 ET), today's daily bar (20261229) is developing: Proj EMA locks at open (10.00),
  // ignoring the live 12.00 spike, so it sits well below raw live EMA (which includes c = 12.00).
  assert.ok(p1dProjRth.limit < p1dRaw.limit, `expected RTH Proj EMA (${p1dProjRth.limit}) < raw EMA (${p1dRaw.limit})`);

  // After 16:00 ET close (17:30 ET = 22:30 UTC), today's daily bar is closed: Proj EMA now advances onto
  // tomorrow using today's closed 12.00 candle as EMA[1], so it rises above the RTH open-locked value.
  r.clock.now = Date.parse("2026-12-29T22:30:00Z");
  const p1dProjAh = await r.bridge.preview({ ticker: "ABCD", quick: true, entry: "limit", ema_len: 7, ema_tf: "1d", ema_offset_pct: 0, project_ema: true });
  assert.ok(p1dProjAh.limit > p1dProjRth.limit, `expected post-close Proj EMA (${p1dProjAh.limit}) > RTH Proj EMA (${p1dProjRth.limit})`);

  // Verify IBKR-valid duration strings were sent for each timeframe.
  const reqs = r.world.current.callsOf("reqHistoricalData").map((c) => [c.args[3], c.args[4]]);
  assert.deepEqual(reqs.slice(0, 5), [
    ["15 D", "30 mins"],
    ["1 M", "1 hour"],
    ["1 M", "2 hours"],
    ["2 M", "4 hours"],
    ["1 Y", "1 day"],
  ]);
});
