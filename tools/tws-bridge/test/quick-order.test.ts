import assert from "node:assert/strict";
import { test } from "node:test";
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
