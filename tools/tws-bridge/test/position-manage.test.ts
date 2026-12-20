import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OrderBook } from "../src/book.js";
import { FileJournal } from "../src/journal.js";
import { nyDate } from "../src/time.js";
import { ExitWatch } from "../src/watch.js";
import { buy, refuses, rig, T0, type Rig } from "./harness.js";

function barsFromCloses(closes: number[], endMs: number, stepSec = 60) {
  const endSec = Math.floor(endMs / 1000);
  const startSec = endSec - (closes.length - 1) * stepSec;
  return closes.map((c, idx) => ({ t: startSec + idx * stepSec, o: c, h: c, l: c, c, v: 1000, n: 10 }));
}

/** Places a 100-share bracket for ABCD (limit 2.53, TP 2.78, SL 2.40 / 2.37) and fills the buy at `fillPrice`. */
async function filledPosition(r: Rig, fillPrice = 2.5): Promise<number> {
  const placed = await r.bridge.order(buy());
  const id = placed.order_id;
  const ib = r.world.current;
  ib.emit("execDetails", -1, { symbol: "ABCD" }, {
    orderId: id,
    execId: `b-${id}`,
    shares: placed.qty,
    price: fillPrice,
    cumQty: placed.qty,
    avgPrice: fillPrice,
    time: "20261220 10:00:01",
  });
  ib.emit("orderStatus", id, "Filled", placed.qty, 0, fillPrice);
  ib.emit("openOrder", id + 1, { symbol: "ABCD" }, { action: "SELL", totalQuantity: placed.qty, lmtPrice: placed.take_profit, auxPrice: 0 }, { status: "Submitted" });
  ib.emit("orderStatus", id + 1, "Submitted", 0, placed.qty, 0);
  ib.emit("openOrder", id + 2, { symbol: "ABCD" }, { action: "SELL", totalQuantity: placed.qty, lmtPrice: placed.stop_limit, auxPrice: placed.stop }, { status: "PreSubmitted" });
  ib.emit("orderStatus", id + 2, "PreSubmitted", 0, placed.qty, 0);
  r.world.positions.set(111, placed.qty);
  r.clock.now += 1000;
  return id;
}

test("partial sell: shrinks TP first, then Stop, then places standalone sell for N% at bid - offset", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.88);
  const id = await filledPosition(r, 2.5);

  const callsBefore = r.world.current.calls.length;
  const res = await r.bridge.sell({ order_id: id, pct: 50 });

  assert.equal(res.order_id, id);
  assert.equal(res.qty, 50);
  assert.equal(res.via, "new_order");
  // bid 2.88 - 2% = 2.8224 -> roundDown = 2.82
  assert.equal(res.limit, 2.82);

  // Inspect exact order of TWS calls: modifyOrder TP (1001 -> 50), modifyOrder Stop (1002 -> 50), then placeOrder SELL LMT (1003, qty 50)
  const sent = r.world.current.calls.slice(callsBefore).filter((c) => c.name === "modifyOrder" || c.name === "placeOrder");
  assert.equal(sent.length, 3);
  assert.equal(sent[0]?.name, "modifyOrder");
  assert.equal(sent[0]?.args[0], id + 1);
  assert.equal((sent[0]?.args[2] as { totalQuantity: number }).totalQuantity, 50);
  assert.equal(sent[1]?.name, "modifyOrder");
  assert.equal(sent[1]?.args[0], id + 2);
  assert.equal((sent[1]?.args[2] as { totalQuantity: number }).totalQuantity, 50);
  assert.equal(sent[2]?.name, "placeOrder");
  assert.equal(sent[2]?.args[0], id + 3);
  assert.equal((sent[2]?.args[2] as { totalQuantity: number; lmtPrice: number; orderType: string }).totalQuantity, 50);
  assert.equal((sent[2]?.args[2] as { lmtPrice: number }).lmtPrice, 2.82);

  // Fill the partial sell: 50 remain held, TP and Stop still working for 50.
  const ib = r.world.current;
  ib.emit("execDetails", -1, { symbol: "ABCD" }, {
    orderId: id + 3,
    execId: "s-partial-1",
    shares: 50,
    price: 2.88,
    cumQty: 50,
    avgPrice: 2.88,
    time: "20261220 10:05:00",
  });
  ib.emit("orderStatus", id + 3, "Filled", 50, 0, 2.88);
  r.world.positions.set(111, 50);
  r.clock.now += 1000;

  const rec = r.bridge.orders()[0]!;
  assert.equal(rec.held_qty, 50);
  assert.equal(rec.sent.take_profit_qty, 50);
  assert.equal(rec.exit?.status, "Filled");
  assert.equal(rec.exit?.filled_qty, 50);

  // Second partial sell (50% of remaining 50 -> 25), leaving 25 protected.
  r.world.bids.set("ABCD", 3.1);
  const res2 = await r.bridge.sell({ order_id: id, pct: 50 });
  assert.equal(res2.qty, 25);
  assert.equal(res2.via, "new_order");
  ib.emit("execDetails", -1, { symbol: "ABCD" }, {
    orderId: id + 4,
    execId: "s-partial-2",
    shares: 25,
    price: 3.1,
    cumQty: 25,
    avgPrice: 3.1,
    time: "20261220 10:06:00",
  });
  ib.emit("orderStatus", id + 4, "Filled", 25, 0, 3.1);
  r.world.positions.set(111, 25);
  r.clock.now += 1000;

  assert.equal(r.bridge.orders()[0]?.held_qty, 25);
  assert.equal(r.bridge.orders()[0]?.sent.take_profit_qty, 25);

  // Full Sell closes remaining 25 through the resized take-profit leg (bid below TP 2.78)!
  r.world.bids.set("ABCD", 2.7);
  const res3 = await r.bridge.sell({ order_id: id });
  assert.equal(res3.via, "take_profit");
  assert.equal(res3.qty, 25);
});

test("partial sell: aborts with nothing sold if TWS refuses shrinking take-profit or stop", async (t) => {
  const r = await rig(t, { ackWaitMs: 60, world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.88);
  const id = await filledPosition(r, 2.5);

  r.world.onOrder = (tws, orderId, _order, change) => {
    if (change && orderId === id + 1) {
      queueMicrotask(() => tws.emit("error", new Error("Cannot modify qty"), 105, orderId));
    }
  };

  await refuses(r.bridge.sell({ order_id: id, pct: 50 }), 502, "tws_refused", /nothing was sold: TWS refused resizing take-profit/);
  // Stop was NOT modified and no standalone sell order was placed!
  const placedIds = r.world.current.callsOf("placeOrder").map((c) => c.args[0]);
  assert.ok(!placedIds.includes(id + 3), "partial sell order must not be placed after resize refusal");
  assert.equal(r.bridge.orders()[0]?.sent.take_profit_qty, 100);
});

test("partial sell: aborts with 504 resize_pending if TWS does not confirm shrinking within ackWaitMs", async (t) => {
  const r = await rig(t, { ackWaitMs: 30, world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.88);
  const id = await filledPosition(r, 2.5);

  // Do NOT emit openOrder confirming qty=50 -> resize times out and refuses to place partial sell.
  await refuses(r.bridge.sell({ order_id: id, pct: 50 }), 504, "resize_pending", /TWS did not confirm shrinking take-profit to 50/);
  const placedIds = r.world.current.callsOf("placeOrder").map((c) => c.args[0]);
  assert.ok(!placedIds.includes(id + 3));
});

test("partial sell: succeeds with ackWaitMs > 0 when TWS confirms both leg resizes via openOrder", async (t) => {
  const r = await rig(t, { ackWaitMs: 80, world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.88);
  const id = await filledPosition(r, 2.5);

  r.world.onOrder = (tws, orderId, order) => {
    const qty = order.totalQuantity ?? 0;
    queueMicrotask(() => {
      tws.emit(
        "openOrder",
        orderId,
        { symbol: "ABCD" },
        { action: order.action ?? "SELL", totalQuantity: qty, lmtPrice: order.lmtPrice ?? 0, auxPrice: order.auxPrice ?? 0 },
        { status: "Submitted" },
      );
      tws.emit("orderStatus", orderId, "Submitted", 0, qty, 0);
    });
  };

  const res = await r.bridge.sell({ order_id: id, pct: 25 });
  assert.equal(res.qty, 25);
  assert.equal(r.bridge.orders()[0]?.sent.take_profit_qty, 75);
});

test("partial sell: rails (stop triggered, bid <= stop, working sell, too_small, bad pct, allowed when halted)", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.38); // under stop 2.40
  const id = await filledPosition(r, 2.5);

  await refuses(r.bridge.sell({ order_id: id, pct: 0 }), 400, "bad_request");
  await refuses(r.bridge.sell({ order_id: id, pct: 101 }), 400, "bad_request");
  await refuses(r.bridge.sell({ order_id: id, pct: 50 }), 409, "stop_live", /at or under the stop/);

  // Bid above stop, works even when halted!
  r.world.bids.set("ABCD", 2.85);
  r.bridge.halt({ halted: true });
  const res = await r.bridge.sell({ order_id: id, pct: 50 });
  assert.equal(res.qty, 50);

  // While that partial sell is still working unfilled, a second partial sell is refused (busy)
  await refuses(r.bridge.sell({ order_id: id, pct: 25 }), 409, "busy", /sell order is already working/);
});

test("moveStop: breakeven, exact price, pct vs entry, and live TWS EMA - offset%", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 3.1) });
  r.world.bids.set("ABCD", 3.05);
  const id = await filledPosition(r, 2.5);

  assert.equal(r.bridge.status().position_manage, true);

  // 1) Breakeven (2.50, stop_limit = 2.50 * 0.99 = 2.47)
  const be = await r.bridge.moveStop({ order_id: id, breakeven: true });
  assert.equal(be.stop, 2.5);
  assert.equal(be.stop_limit, 2.47);
  assert.equal(r.bridge.orders()[0]?.sent.stop, 2.5);

  // Repeating BE is no_change
  r.clock.now += 1000;
  await refuses(r.bridge.moveStop({ order_id: id, breakeven: true }), 409, "no_change", /already at 2\.50/);

  // 2) Percentage vs entry (+10% of 2.50 = 2.75)
  r.clock.now += 1000;
  const pctMove = await r.bridge.moveStop({ order_id: id, pct: 10 });
  assert.equal(pctMove.stop, 2.75);
  assert.equal(pctMove.stop_limit, 2.72);

  // 3) Exact price (2.82)
  r.clock.now += 1000;
  const pxMove = await r.bridge.moveStop({ order_id: id, price: 2.82 });
  assert.equal(pxMove.stop, 2.82);

  // 4) Live TWS EMA (15m EMA 7 = 2.90, -0.5% = 2.8855 -> roundDown 2.88)
  r.clock.now += 1000;
  r.world.history.set("ABCD|15 mins", barsFromCloses(Array(12).fill(2.9), r.clock.now, 900));
  const emaMove = await r.bridge.moveStop({ order_id: id, ema_len: 7, ema_tf: "15m", ema_offset_pct: 0.5 });
  assert.equal(emaMove.ema, 2.9);
  assert.equal(emaMove.stop, 2.88);
  assert.equal(emaMove.stop_limit, 2.85);

  // Refuses stop at or above live bid
  r.clock.now += 1000;
  await refuses(r.bridge.moveStop({ order_id: id, price: 3.05 }), 422, "stop_above_bid", /must be below the live bid 3\.05/);

  // Refuses invalid mode combinations
  await refuses(r.bridge.moveStop({ order_id: id }), 400, "bad_request");
  await refuses(r.bridge.moveStop({ order_id: id, breakeven: true, price: 2.6 }), 400, "bad_request");
  await refuses(r.bridge.moveStop({ order_id: id, price: 2.6, ema_tf: "5m" }), 400, "bad_request");
});

test("moveStop: Click Stop Guard (ExitWatch) automatically rescues at the NEW raised breakeven stop", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.watchStop = true;
      c.auto.stopGraceMs = 20;
      c.auto.resellMs = 20;
    },
    world: (w) => w.asks.set("ABCD", 2.95),
  });
  const watch = new ExitWatch({
    auto: r.config.auto,
    watchClickStops: true,
    clickStopGraceMs: 20,
    bridge: r.bridge,
    link: r.link,
    journal: r.journal,
    clock: () => r.clock.now,
  });
  t.after(() => watch.close());

  r.world.bids.set("ABCD", 2.9);
  const id = await filledPosition(r, 2.5);
  await r.bridge.moveStop({ order_id: id, breakeven: true });
  assert.equal(r.bridge.orders()[0]?.sent.stop, 2.5);

  // Price drops to new BE stop (2.50) and IBKR stop stays PreSubmitted (stuck).
  // Find the active quote stream opened by ExitWatch (not the cancelled one-shot readQuote stream).
  const cancelled = new Set(r.world.current.callsOf("cancelMktData").map((c) => c.args[0] as number));
  const streamCall = r.world.current.callsOf("reqMktData").find((c) => !cancelled.has(c.args[0] as number));
  assert.ok(streamCall !== undefined, "ExitWatch should have an open market-data stream");
  const streamReqId = streamCall.args[0] as number;
  r.world.bids.set("ABCD", 2.49);
  r.world.current.emit("tickPrice", streamReqId, 1, 2.49); // bid
  r.world.current.emit("tickPrice", streamReqId, 2, 2.50); // ask
  r.world.current.emit("tickPrice", streamReqId, 4, 2.49); // last

  assert.equal(r.bridge.orders()[0]?.watch?.state, "stop_due");
});

test("moveTarget: move by price/pct, refuse <= ask, and cancel (remove TP) keeping stop alive", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.9) });
  r.world.bids.set("ABCD", 2.88);
  const id = await filledPosition(r, 2.5);

  // Move TP to +30% of 2.50 = 3.25
  const tp1 = await r.bridge.moveTarget({ order_id: id, pct: 30 });
  assert.equal(tp1.take_profit, 3.25);
  assert.equal(r.bridge.orders()[0]?.sent.take_profit, 3.25);

  // Move TP to exact price 3.60
  r.clock.now += 1000;
  const tp2 = await r.bridge.moveTarget({ order_id: id, price: 3.6 });
  assert.equal(tp2.take_profit, 3.6);

  // Refuse TP at or below live ask (2.90)
  r.clock.now += 1000;
  await refuses(r.bridge.moveTarget({ order_id: id, price: 2.9 }), 422, "target_below_ask", /must be above the live ask 2\.90/);

  // Remove TP (× TP): cancels ONLY take-profit leg; Stop remains PreSubmitted!
  r.world.onCancel = (tws, orderId) => {
    queueMicrotask(() => tws.emit("orderStatus", orderId, "Cancelled", 0, 100, 0));
  };

  const removed = await r.bridge.moveTarget({ order_id: id, cancel: true });
  assert.equal(removed.take_profit, null);
  assert.equal(removed.status, "Cancelled");
  assert.equal(r.bridge.orders()[0]?.legs.take_profit?.status, "Cancelled");
  assert.equal(r.bridge.orders()[0]?.legs.stop?.status, "PreSubmitted");

  // Cannot add an unlinked TP while Stop is still open
  await refuses(r.bridge.moveTarget({ order_id: id, price: 3.5 }), 409, "no_working_target", /while a stop is open/);

  // Removing TP again refuses cleanly
  await refuses(r.bridge.moveTarget({ order_id: id, cancel: true }), 409, "no_working_target");
});

test("full OMSW runner workflow: Sell 50% -> SL to BE -> Remove TP -> SL to 15m EMA -> Full Sell", async (t) => {
  const r = await rig(t, { world: (w) => w.asks.set("ABCD", 2.95) });
  r.world.bids.set("ABCD", 2.9);
  const id = await filledPosition(r, 2.5);

  const ib = r.world.current;
  r.world.onCancel = (tws, orderId) => {
    queueMicrotask(() => tws.emit("orderStatus", orderId, "Cancelled", 0, 50, 0));
  };

  // 1. Sell 50%
  const p = await r.bridge.sell({ order_id: id, pct: 50 });
  assert.equal(p.qty, 50);
  ib.emit("execDetails", -1, { symbol: "ABCD" }, {
    orderId: id + 3,
    execId: "omsw-half",
    shares: 50,
    price: 2.9,
    cumQty: 50,
    avgPrice: 2.9,
    time: "20261220 10:05:00",
  });
  ib.emit("orderStatus", id + 3, "Filled", 50, 0, 2.9);
  r.world.positions.set(111, 50);
  r.clock.now += 1000;

  // 2. SL -> BE (2.50)
  const be = await r.bridge.moveStop({ order_id: id, breakeven: true });
  assert.equal(be.stop, 2.5);
  // Verify the modified stop kept qty=50 (not 100!)
  const stopMoves = r.world.current.callsOf("modifyOrder").filter((c) => c.args[0] === id + 2);
  assert.equal((stopMoves[stopMoves.length - 1]?.args[2] as { totalQuantity: number }).totalQuantity, 50);

  // 3. Remove TP (× TP)
  const rm = await r.bridge.moveTarget({ order_id: id, cancel: true });
  assert.equal(rm.take_profit, null);
  r.clock.now += 1000;

  // 4. Stock climbs to 4.20; trail SL to 1m EMA 7 (3.90 - 0.5% = 3.88)
  r.world.bids.set("ABCD", 4.18);
  r.world.history.set("ABCD|1 min", barsFromCloses(Array(15).fill(3.9), r.clock.now, 60));
  const emaSl = await r.bridge.moveStop({ order_id: id, ema_len: 7, ema_tf: "1m", ema_offset_pct: 0.5 });
  assert.equal(emaSl.stop, 3.88);
  r.clock.now += 1000;

  // 5. Full Sell closes remaining 50 (cancels stop first, then places SELL 50 LMT)
  r.world.bids.set("ABCD", 4.1);
  const full = await r.bridge.sell({ order_id: id });
  assert.equal(full.via, "new_order");
  assert.equal(full.qty, 50);
  assert.equal(r.bridge.orders()[0]?.legs.stop?.status, "Cancelled");
});

test("moveStop & moveTarget: places fresh standalone leg when both exits are gone, and replays from disk journal", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tws-pos-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = T0;
  const journal = new FileJournal(dir, () => now, []);
  const r = await rig(t, {
    journal,
    config: (c) => {
      c.order.takeProfitPct = 0;
      c.order.stopPct = 0;
    },
    world: (w) => w.asks.set("ABCD", 2.9),
  });
  r.world.bids.set("ABCD", 2.88);
  const placed = await r.bridge.order(buy());
  const id = placed.order_id;
  const ib = r.world.current;
  ib.emit("execDetails", -1, { symbol: "ABCD" }, {
    orderId: id,
    execId: "b-no-exits",
    shares: 100,
    price: 2.5,
    cumQty: 100,
    avgPrice: 2.5,
    time: "20261220 10:00:01",
  });
  ib.emit("orderStatus", id, "Filled", 100, 0, 2.5);
  r.world.positions.set(111, 100);
  r.clock.now += 1000;
  now = r.clock.now;

  // Place fresh standalone stop at BE (2.50)
  const st = await r.bridge.moveStop({ order_id: id, breakeven: true });
  assert.equal(st.stop, 2.5);
  assert.equal(r.bridge.orders()[0]?.sent.stop_own, true);

  // Replay real JSONL disk journal into fresh OrderBook -> stop price & stop_own restored cleanly
  const book = new OrderBook();
  book.restore(journal.readDay(nyDate(now)));
  const restored = book.get(id);
  assert.equal(restored?.sent.stop, 2.5);
  assert.equal(restored?.sent.stop_own, true);
  assert.equal(restored?.held_qty, 100);
});
