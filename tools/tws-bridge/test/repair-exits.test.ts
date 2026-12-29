import assert from "node:assert/strict";
import { test } from "node:test";
import { FileJournal } from "../src/journal.js";
import type { FakeIb, FakeTws } from "./fake-tws.js";
import { sleep, until } from "./fake-tws.js";
import { rig, TOKEN } from "./harness.js";
import type { Rig, RigOptions } from "./harness.js";
import { buy } from "./harness.js";
import { ABCD, answering, autoHolding, both, confirmsCancels, fill, filled, halfSold, partlyFilled, tempDir, W0, working } from "./scenes.js";

// Exits IB holds (2026-12-11). On the paper login, two clicked trades lost 17% with a stop at 10%: IB had answered the
// take-profit of each bracket with "Order held while securities are located" (code 404) a moment after the buy filled in
// two parts, and from then on neither exit worked (DRMA's stop never fired; XTLB's stop and take-profit were cancelled
// by IB three minutes on). The operator, asked whether the helper should only warn or also repair: "Warn and repair
// please". So: a warning that cannot be missed, and for a clicked order the bracket's two exits are cancelled, TWS's
// word on both is waited for, and a stop and a take-profit of the bridge's own go in for the shares held, linked as
// one group. Once an order; never for more than the account holds; never beside a sell.
//
// An independent review the same day found the first version saying "sent anew", or still promising it, where no stop
// stood. So what the order says is what is known: "sent anew" only once TWS has reported the new stop working; from
// the repair's first cancel on, every way out that places nothing ends in NO WORKING STOP; a stop of such an order
// that ends without the bridge asking raises the same; a restart resumes nothing and says so.
//
// The default order here: 100 ABCD bought at 2.52 (order 1000), take-profit 1001, stop 1002.

const HELD = "Order held while securities are located.";

/** IB holds an exit of the bracket. */
function held(ib: FakeIb, legId = 1001): void {
  ib.emit("error", new Error(HELD), 404, legId);
}

const BID = (w: FakeTws): void => void w.bids.set("ABCD", 2.4);
/** TWS confirms cancels and reports every new order of the bridge's own as taken. */
const TAKES = both(confirmsCancels, answering(() => false));
const lines = (r: Rig, type: string) => r.journal.events.filter((line) => line["type"] === type);
const cancels = (r: Rig): number[] => r.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0] as number));
const order = (r: Rig) => {
  const record = r.bridge.orders()[0];
  if (record === undefined) throw new Error("no order on the book");
  return record;
};

test("held exits: a clicked order's exits IB holds are cancelled, confirmed, and sent anew as a stop and a take-profit of the bridge's own, one group, for what is held", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r);
  const { stop, stop_limit: stopLimit, take_profit: target } = order(r).sent;
  assert.ok(stop !== null && stopLimit !== null && target !== null);

  held(ib);
  // the warning at once, on the order and on the console
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD \("Order held while securities are located"\)\. They are sent anew once the buy is complete$/);
  assert.equal(r.said.filter((line) => line.startsWith("NO WORKING STOP")).length, 1);
  assert.deepEqual(lines(r, "exits_held").map((line) => [line["order_id"], line["leg"], line["source"], line["repair"]]), [[1000, "take_profit", "click", true]]);

  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew and reported working");
  // both exits of the bracket were cancelled first, the take-profit and the stop
  assert.deepEqual(cancels(r), [1001, 1002]);
  assert.deepEqual(lines(r, "cancel").map((line) => [line["leg"], line["leg_order_id"], line["for"]]), [["take_profit", 1001, "repair"], ["stop", 1002, "repair"]]);
  // the stop first, then the take-profit: no parent, the bracket's prices, 100 shares, one group
  const group = "pnldash-1000-1003";
  assert.deepEqual(r.world.allPlaced().slice(3), [
    { id: 1003, contract: ABCD, order: { action: "SELL", orderType: "STP LMT", totalQuantity: 100, auxPrice: stop, lmtPrice: stopLimit, tif: "GTC", outsideRth: true, parentId: 0, transmit: true, ocaGroup: group, ocaType: 3 } },
    { id: 1004, contract: ABCD, order: { action: "SELL", orderType: "LMT", totalQuantity: 100, lmtPrice: target, tif: "GTC", outsideRth: true, parentId: 0, transmit: true, ocaGroup: group, ocaType: 3 } },
  ]);
  assert.deepEqual(r.world.allModified(), []);
  // the book: the new orders are the order's exits from here on
  const record = order(r);
  assert.deepEqual(record.sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
  assert.deepEqual([record.sent.stop_own, record.sent.take_profit_own, record.sent.exit_oca, record.sent.take_profit_qty], [true, true, group, 100]);
  assert.deepEqual([record.held_qty, record.error], [100, null]);
  assert.equal(record.note, `IB held the bracket's exits: sent anew for 100, stop ${stop.toFixed(2)}, take-profit ${target.toFixed(2)}`);
  const [repaired] = lines(r, "exits_repaired");
  assert.deepEqual([repaired?.["order_id"], repaired?.["qty"], repaired?.["held"], repaired?.["position"], repaired?.["oca"]], [1000, 100, 100, 100, group]);
  assert.deepEqual([repaired?.["stop"], repaired?.["take_profit"]], [{ leg_order_id: 1003, replaces: 1002, stop, stop_limit: stopLimit }, { leg_order_id: 1004, replaces: 1001, price: target }]);
  assert.deepEqual(repaired?.["were"], { take_profit: "Cancelled", stop: "Cancelled" });
  assert.deepEqual(lines(r, "exits_working").map((line) => [line["order_id"], line["qty"], line["error"]]), [[1000, 100, null]]);
  // once: a second message about the old take-profit, which is over, changes nothing: not the exits, not what the order says
  held(ib);
  await sleep(20);
  assert.equal(r.world.allPlaced().length, 5);
  assert.deepEqual([order(r).error, lines(r, "order_error").length], [null, 0]);
});

test("held exits: the message about the stop leg sets the same repair going", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
  const ib = await filled(r);
  held(ib, 1002);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  assert.deepEqual(order(r).sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
});

test("held exits: exits already gone before the repair's turn (IB's own cancel, or by hand) are replaced all the same, and the log says what they were", async (t) => {
  const r = await rig(t, { world: TAKES, repairDelayMs: 20 });
  const ib = await filled(r);
  held(ib);
  ib.emit("orderStatus", 1001, "Cancelled", 0, 100, 0);
  ib.emit("orderStatus", 1002, "Cancelled", 0, 100, 0);
  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew");
  assert.deepEqual(cancels(r), []);
  assert.deepEqual(lines(r, "exits_repaired")[0]?.["were"], { take_profit: "Cancelled", stop: "Cancelled" });
});

test("held exits: an order of the automation gets the warning and is left to its exit watch: nothing is cancelled or placed", async (t) => {
  const r = await rig(t, { now: W0, world: confirmsCancels }); // inside the automation's hour
  const record = await autoHolding(r);
  const placedBefore = r.world.allPlaced().length;
  held(r.world.current, record.order_id + 1);
  await sleep(30);
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD .* The exit watch sells it at the bid when its stop is due, for as long as TWS keeps that stop$/);
  assert.deepEqual(lines(r, "exits_held").map((line) => [line["source"], line["repair"]]), [["auto", false]]);
  assert.deepEqual(cancels(r), []);
  assert.equal(r.world.allPlaced().length, placedBefore);

  // IB then cancels the held stop itself (XTLB, three minutes after its buy): the watch reads a stop
  // cancelled with nothing sold as taken off by hand, so the order must say it has none.
  const stopId = order(r).sent.order_ids.stop;
  assert.ok(stopId !== null);
  r.world.current.emit("orderStatus", stopId, "Cancelled", 0, record.sent.qty, 0);
  assert.match(String(order(r).error), /^NO WORKING STOP: the stop of order 1000 ABCD is gone \(TWS reports it Cancelled\) with \d+ shares held\. Sell it by hand$/);
  assert.equal(lines(r, "exits_repair_failed").length, 1);
  assert.equal(r.world.allPlaced().length, placedBefore);
});

test("held exits: while the buy can still fill nothing is touched; when its last shares come the exits are sent anew for all of them", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await partlyFilled(r, 60);
  held(ib);
  await sleep(30);
  assert.deepEqual([cancels(r), r.world.allPlaced().length], [[], 3]);
  assert.match(String(order(r).error), /^NO WORKING STOP/);
  fill(ib, 1000, "b2", 40, 2.52, 100);
  ib.emit("orderStatus", 1000, "Filled", 100, 0, 2.52);
  r.world.positions.set(111, 100);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  assert.deepEqual(r.world.allPlaced().slice(3).map((sent) => [sent.id, sent.order.totalQuantity]), [[1003, 100], [1004, 100]]);
});

test("held exits: a cancel TWS answers late with \"no such order\" is settled by asking again", async (t) => {
  // The first cancel of the take-profit is never answered; the second is, with TWS's "not found".
  let asked = 0;
  const r = await rig(t, {
    cancelWaitMs: 5,
    world: both(answering(() => false), (w) => {
      w.onCancel = (ib, id) => {
        if (id !== 1001) queueMicrotask(() => ib.emit("orderStatus", id, "Cancelled", 0, 100, 0));
        else if ((asked += 1) === 2) queueMicrotask(() => ib.emit("error", new Error("OrderId 1001 that needs to be cancelled is not found."), 10147, 1001));
      };
    }),
  });
  held(await filled(r));
  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew");
  assert.deepEqual(cancels(r), [1001, 1001, 1002]);
  assert.equal(order(r).error, null);
});

test("held exits: a cancel TWS does not confirm: nothing is placed beside an exit that may still be there; after its tries the warning says so", async (t) => {
  const r = await rig(t, { cancelWaitMs: 5, repairTries: 3 });
  const ib = await filled(r);
  held(ib);
  await until(() => r.said.some((line) => /could not be sent anew/.test(line)), "the bridge giving up");
  // asked again on every try (a "no such order" from TWS would settle it); the stop's turn never came
  assert.deepEqual(cancels(r), [1001, 1001, 1001]);
  assert.deepEqual(lines(r, "cancel").map((line) => line["again"] ?? false), [false, true, true]);
  assert.equal(r.world.allPlaced().length, 3);
  // the take-profit reads "cancel asked for", which the bridge's own Sell waits on: the warning says where to sell
  assert.match(
    String(order(r).error),
    /^NO WORKING STOP: the exits of order 1000 ABCD could not be sent anew \(TWS has not confirmed the cancel of the held take-profit of order 1000 within 5 ms\)\. Sell it in TWS: the helper's Sell waits for a cancel TWS has not confirmed$/,
  );
  assert.deepEqual(lines(r, "exits_repair_failed").map((line) => [line["order_id"], line["tries"]]), [[1000, 3]]);
  assert.deepEqual(lines(r, "exits_repaired"), []);
});

test("held exits: never for more than the account holds: TWS's position a moment behind is waited for, one that stays short is what the exits are for", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r);
  r.world.positions.set(111, 60); // TWS has not counted the buy's second fill yet
  held(ib);
  await until(() => cancels(r).length === 2, "the cancels");
  await sleep(6);
  assert.equal(r.world.allPlaced().length, 3);
  r.world.positions.set(111, 100);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  assert.deepEqual(r.world.allPlaced().slice(3).map((sent) => sent.order.totalQuantity), [100, 100]);

  // …and where it stays short (40 sold by hand in TWS): after a few tries the exits go in for the 60 that are there
  const s = await rig(t, { world: TAKES });
  const other = await filled(s);
  s.world.positions.set(111, 60);
  held(other);
  await until(() => lines(s, "exits_working").length === 1, "the exits for what is held");
  assert.deepEqual(s.world.allPlaced().slice(3).map((sent) => sent.order.totalQuantity), [60, 60]);
  assert.match(String(order(s).note), /^IB held the bracket's exits: sent anew for 60, /);
  // none in the account at all: the bracket's exits are cancelled by then, nothing is placed, and the order says it has no stop
  const n = await rig(t, { world: TAKES });
  const third = await filled(n);
  n.world.positions.set(111, 0);
  held(third);
  await until(() => lines(n, "exits_repair_failed").length === 1, "the bridge leaving it");
  assert.equal(n.world.allPlaced().length, 3);
  assert.equal(order(n).error, "NO WORKING STOP: the exits of order 1000 ABCD were cancelled and none placed: the book has it holding 100, the account in TWS holds 0. Check it in TWS");
  assert.deepEqual(lines(n, "exits_repair_failed").map((line) => [line["held"], line["position"], line["warning"] === order(n).error]), [[100, 0, true]]);
});

test("held exits: the shares another order of the stock holds are not this order's to put exits on", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r); // order 1000 holds 100
  r.clock.now += 60_000;
  await r.bridge.order(buy({ alert_id: "second" })); // order 1003, exits 1004 and 1005
  fill(ib, 1003, "c1", 100, 2.52, 100);
  ib.emit("orderStatus", 1003, "Filled", 100, 0, 2.52);
  // 100 of the 200 were sold by hand in TWS: the account holds 100, and the book gives each order 100.
  r.world.positions.set(111, 100);
  held(ib, 1004);
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge leaving it");
  assert.equal(r.world.allPlaced().length, 6); // two brackets, nothing more
  const second = r.bridge.orders().find((record) => record.order_id === 1003);
  assert.equal(
    second?.error,
    "NO WORKING STOP: the exits of order 1003 ABCD were cancelled and none placed: the book has it holding 100, the account in TWS holds 100, other orders of ABCD hold 100. Check it in TWS",
  );
});

test("held exits: a sell that is working, or an exit that has begun to sell, is left alone: nothing is cancelled or placed beside it", async (t) => {
  const r = await rig(t, { world: BID, repairDelayMs: 40 });
  const ib = await filled(r);
  held(ib);
  await r.bridge.sell({ order_id: 1000 }); // the operator gets out before the repair's turn
  await sleep(80);
  assert.deepEqual([cancels(r), r.world.allPlaced().length], [[], 3]);
  assert.deepEqual(lines(r, "exits_repaired"), []);
  // the order no longer promises a repair
  assert.equal(order(r).error, "IB held the exits of order 1000 ABCD; they were not sent anew: Sell was clicked on it. If it has not sold, check its stop in TWS");
  // …and once the sell has filled and the order holds nothing, the warning comes off
  fill(ib, 1001, "s1", 100, 2.35, 100);
  ib.emit("orderStatus", 1001, "Filled", 100, 0, 2.35);
  assert.deepEqual([order(r).held_qty, order(r).error, order(r).note], [0, null, "IB held its exits; it holds nothing now"]);
  assert.equal(lines(r, "exits_settled").length, 1);

  const p = await rig(t, { world: confirmsCancels });
  const other = await filled(p);
  fill(other, 1001, "s1", 40, 2.8, 40); // the take-profit sells after all
  other.emit("orderStatus", 1001, "Submitted", 40, 60, 2.8);
  p.world.positions.set(111, 60);
  held(other);
  await sleep(30);
  assert.deepEqual([cancels(p), p.world.allPlaced().length], [[], 3]);
  assert.equal(order(p).error, "IB held the exits of order 1000 ABCD; they were not sent anew: one of them has begun to sell. Check its stop in TWS");
});

test("held exits: a held take-profit that sells while its cancel is on the way: the exits go in for what is left, and its fills stay counted", async (t) => {
  const r = await rig(t, {
    world: both(answering(() => false), (w) => {
      w.onCancel = (ib, id) =>
        queueMicrotask(() => {
          if (id === 1001) {
            fill(ib, 1001, "s1", 40, 2.8, 40);
            w.positions.set(111, 60);
            ib.emit("orderStatus", 1001, "Cancelled", 40, 60, 2.8);
          } else {
            ib.emit("orderStatus", id, "Cancelled", 0, 100, 0);
          }
        });
    }),
  });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_working").length === 1, "the exits for the rest");
  assert.deepEqual(r.world.allPlaced().slice(3).map((sent) => [sent.id, sent.order.totalQuantity]), [[1003, 60], [1004, 60]]);
  assert.deepEqual([order(r).held_qty, order(r).error], [60, null]);
  assert.match(String(order(r).note), /^IB held the bracket's exits: sent anew for 60, /);
  // A fill of the old take-profit that TWS reports after calling it cancelled is still the order's: 30 more sold.
  // The exits sent anew are then for 60 on 30 shares: they are cancelled, and the order says it has no stop.
  fill(ib, 1001, "s2", 30, 2.8, 70);
  assert.equal(order(r).held_qty, 30);
  assert.equal(
    order(r).error,
    "NO WORKING STOP: a held exit sold more shares after it was cancelled, so the exits sent anew for order 1000 ABCD were for more than the 30 it holds and were cancelled. Sell it by hand",
  );
  assert.deepEqual(cancels(r).slice(-2), [1003, 1004]);
});

test("held exits: once Sell is clicked the order is the operator's: a sell IB then cancels is not placed again, and the next Sell click works", async (t) => {
  const r = await rig(t, { world: both(BID, answering(() => false)), repairDelayMs: 40 });
  const ib = await filled(r);
  held(ib);
  await r.bridge.sell({ order_id: 1000 }); // the take-profit 1001 moved to 2.35, under the bid
  // IB cancels the held exits itself, the moved take-profit with them, nothing sold
  ib.emit("orderStatus", 1001, "Cancelled", 0, 100, 0);
  ib.emit("orderStatus", 1002, "Cancelled", 0, 100, 0);
  await until(() => lines(r, "exits_repair_failed").length === 1, "the repair standing down");
  // no sell at 2.35 that nobody clicked, and no exits at all
  assert.equal(r.world.allPlaced().length, 3);
  assert.equal(order(r).error, "NO WORKING STOP: the stop of order 1000 ABCD is cancelled and none was placed, because Sell was clicked on it. If it has not sold, sell it by hand");
  assert.equal(order(r).exit?.status, "Cancelled");
  // the next click sells with an order of its own
  r.clock.now += 1000;
  const again = await r.bridge.sell({ order_id: 1000 });
  assert.deepEqual([again.via, again.qty, again.limit], ["new_order", 100, 2.35]);
});

test("held exits: a Sell clicked between two tries of the repair ends it: the sell is not cancelled", async (t) => {
  // The first cancel of the take-profit is never answered, and TWS reports that order working again.
  const r = await rig(t, { world: BID, cancelWaitMs: 5, repairRetryMs: 60 });
  const ib = await filled(r);
  held(ib);
  await until(() => cancels(r).length === 1, "the first try's cancel");
  await sleep(10);
  ib.emit("orderStatus", 1001, "Submitted", 0, 100, 0);
  r.clock.now += 1000;
  await r.bridge.sell({ order_id: 1000 });
  await until(() => lines(r, "exits_repair_failed").length === 1, "the repair standing down");
  assert.deepEqual(cancels(r), [1001]); // not asked again
  assert.equal(order(r).error, "IB held the exits of order 1000 ABCD; they were not sent anew: Sell was clicked on it. If it has not sold, check its stop in TWS");
  assert.equal(r.world.allPlaced().length, 3);
});

test("held exits: the wait for TWS's word on the new stop keeps no other click waiting, and a Sell in that time ends the repair", async (t) => {
  const r = await rig(t, { world: both(confirmsCancels, (w) => void w.asks.set("WXYZ", 2.54)), repairConfirmMs: 400 });
  const ib = await filled(r);
  r.clock.now += 60_000;
  const other = await r.bridge.order(buy({ ticker: "WXYZ" }));
  ib.emit("orderStatus", other.order_id, "Submitted", 0, other.qty, 0);
  r.clock.now += 1000;
  held(ib);
  await until(() => r.world.allPlaced().length === 8, "the new exits sent"); // TWS says nothing about them
  const started = Date.now();
  await r.bridge.chase({ order_id: other.order_id });
  assert.ok(Date.now() - started < 200, `the chase of another stock waited ${Date.now() - started} ms`);
});

test("held exits: a new take-profit that sells everything at once leaves a flat order, not a warning", async (t) => {
  const r = await rig(t, {
    world: both(confirmsCancels, (w) => {
      w.onOrder = (ib, id) => {
        if (id !== 1004) return;
        queueMicrotask(() => {
          fill(ib, 1004, "t1", 100, 2.8, 100);
          ib.emit("orderStatus", 1004, "Filled", 100, 0, 2.8);
          ib.emit("orderStatus", 1003, "Cancelled", 0, 100, 0);
        });
      };
    }),
  });
  held(await filled(r));
  await until(() => lines(r, "exits_settled").length === 1, "the order flat");
  await sleep(60);
  assert.deepEqual([order(r).held_qty, order(r).error], [0, null]);
  assert.deepEqual(lines(r, "exits_repair_failed"), []);
});

test("held exits: a cancel TWS answers with \"it has filled\": nothing goes in beside shares that were sold", async (t) => {
  const r = await rig(t, {
    world: (w) => {
      w.onCancel = (ib, id) =>
        queueMicrotask(() => {
          if (id === 1001) ib.emit("error", new Error("OrderId 1001 that needs to be cancelled cannot be cancelled, state: Filled."), 10148, 1001);
          else ib.emit("orderStatus", id, "Cancelled", 0, 100, 0);
        });
    },
  });
  held(await filled(r));
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge leaving it");
  assert.equal(r.world.allPlaced().length, 3);
  assert.equal(order(r).error, "IB held the exits of order 1000 ABCD; its take-profit filled as it was being cancelled, so nothing was sent anew. Check the position in TWS");
});

test("held exits: IB holding the take-profit a moment after a chase is not that chase refused: the book keeps the chased prices and the repair uses them", async (t) => {
  // TWS answers each cancel with the status first and its "Order Canceled" notice second.
  const cancelled = (w: FakeTws): void => {
    w.onCancel = (ib, id) =>
      queueMicrotask(() => {
        ib.emit("orderStatus", id, "Cancelled", 0, 100, 0);
        ib.emit("error", new Error("Order Canceled - reason:"), 202, id);
      });
  };
  const r = await rig(t, { world: both(answering(() => false), cancelled, (w) => void w.asks.set("ABCD", 2.54)) });
  const ib = await working(r);
  await r.bridge.chase({ order_id: 1000 }); // buy 2.57, take-profit 2.83, stop 2.44
  fill(ib, 1000, "b1", 100, 2.57, 100);
  ib.emit("orderStatus", 1000, "Filled", 100, 0, 2.57);
  r.world.positions.set(111, 100);
  held(ib); // inside the window in which an error about 1001 would be the chase refused
  assert.deepEqual(lines(r, "change_refused"), []);
  assert.equal(order(r).sent.take_profit, 2.83);
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD/);
  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew");
  assert.deepEqual(r.world.allPlaced().slice(3).map((sent) => [sent.order.auxPrice ?? null, sent.order.lmtPrice]), [[2.44, 2.41], [null, 2.83]]);
});

test("held exits: a Sell click after the repair moves the bridge's own take-profit: no parent, the same group, the stop left beside it", async (t) => {
  const r = await rig(t, { world: both(BID, confirmsCancels) });
  const ib = await filled(r);
  held(ib);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  await sleep(2);
  ib.emit("orderStatus", 1003, "PreSubmitted", 0, 100, 0);
  ib.emit("orderStatus", 1004, "Submitted", 0, 100, 0);
  r.clock.now += 1000;
  const result = await r.bridge.sell({ order_id: 1000 });
  assert.deepEqual([result.via, result.qty, result.limit], ["take_profit", 100, 2.35]);
  assert.deepEqual(r.world.allModified(), [
    { id: 1004, contract: ABCD, order: { action: "SELL", orderType: "LMT", totalQuantity: 100, lmtPrice: 2.35, tif: "GTC", outsideRth: true, parentId: 0, transmit: true, ocaGroup: "pnldash-1000-1003", ocaType: 3 } },
  ]);
  assert.equal(r.world.allPlaced().length, 5);
  assert.deepEqual(cancels(r), [1001, 1002]);
});

const AGAIN = "NO WORKING STOP: IB holds the exits of order 1000 ABCD again, after they were sent anew. Sell it by hand";

test("held exits: exits of the bridge's own that IB holds again are not sent a third time: the warning says to sell by hand", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew");
  held(ib, 1004);
  await sleep(30);
  assert.equal(r.world.allPlaced().length, 5);
  assert.equal(order(r).error, AGAIN);
  assert.deepEqual(lines(r, "exits_held").map((line) => line["again"] ?? false), [false, true]);
  // a second message about them leaves the warning as it is, once in the log
  held(ib, 1003);
  assert.equal(order(r).error, AGAIN);
  assert.equal(lines(r, "exits_held").length, 2);
});

test("held exits: IB holding the new take-profit in the same instant TWS reports the new stop: the order never reads as repaired", async (t) => {
  // One read from TWS's socket can carry both: the stop's first status and the 404 for the take-profit.
  const r = await rig(t, {
    world: both(confirmsCancels, (w) => {
      w.onOrder = (ib, id) => {
        if (id === 1003) queueMicrotask(() => ib.emit("orderStatus", 1003, "PreSubmitted", 0, 100, 0));
        if (id === 1004) queueMicrotask(() => held(ib, 1004));
      };
    }),
  });
  held(await filled(r));
  await until(() => order(r).error === AGAIN, "the warning");
  await sleep(60);
  assert.equal(order(r).error, AGAIN);
  assert.deepEqual(lines(r, "exits_working"), []);
  assert.equal(r.world.allPlaced().length, 5);
});

test("held exits: the first message for an order whose exits are already the bridge's own (a restart since) is \"again\", not a promise", async (t) => {
  const dir = tempDir(t, "repair-again-restart");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  current = await rig(t, { now: W0, journal: journalOf(), world: TAKES });
  const a = current;
  held(await filled(a));
  await until(() => a.bridge.orders()[0]?.note?.startsWith("IB held the bracket's exits: sent anew") === true, "the exits sent anew");
  a.link.stop();
  current = await rig(t, { now: a.clock.now + 1000, journal: journalOf(), world: (w) => [1000, 1001, 1002, 1003, 1004].forEach((id) => w.orderIds.add(id)) });
  const b = current;
  held(b.world.current, 1004);
  await sleep(20);
  assert.equal(b.bridge.orders()[0]?.error, AGAIN);
  assert.equal(b.world.allPlaced().length, 0);
  assert.deepEqual(cancels(b), []);
});

test("held exits: a second message about a bracket whose repair gave up leaves the warning on the order, not TWS's line", async (t) => {
  const r = await rig(t, { cancelWaitMs: 5, repairTries: 1 });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge giving up");
  const warning = order(r).error;
  held(ib, 1002);
  assert.equal(order(r).error, warning);
  assert.match(String(warning), /^NO WORKING STOP/);
});

test("held exits: a new take-profit TWS refuses: the stop is in and the order says it has no take-profit", async (t) => {
  const r = await rig(t, { world: both(confirmsCancels, answering((id) => id === 1004)) });
  held(await filled(r));
  await until(() => lines(r, "exits_working").length === 1, "the stop reported working");
  assert.match(String(order(r).error), /^the take-profit sent anew for order 1000 ABCD was not taken by TWS \(take-profit: Order rejected.*\(code 201\)\): it has its stop and no take-profit$/);
  assert.match(String(order(r).note), /^IB held the bracket's exits: sent anew for 100, stop [\d.]+; no take-profit$/);
  // the refused take-profit is asked to cancel by its id, so that TWS's answer is its last word
  assert.deepEqual(cancels(r), [1001, 1002, 1004]);
});

test("held exits: a new stop TWS says nothing about is not called working", async (t) => {
  const r = await rig(t, { world: confirmsCancels, repairConfirmMs: 15 });
  held(await filled(r));
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge saying so");
  assert.equal(
    order(r).error,
    "NO WORKING STOP: the exits of order 1000 ABCD were cancelled and could not be sent anew (TWS has not confirmed the new stop within 15 ms). Check its stop in TWS, or sell it by hand",
  );
  assert.deepEqual(lines(r, "exits_working"), []);
  assert.equal(r.world.allPlaced().length, 5); // sent, and left as they are: they may be there
});

test("held exits: a stop sent anew that IB cancels later, or TWS refuses later, leaves the order saying it has none", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_working").length === 1, "the exits sent anew");
  ib.emit("orderStatus", 1003, "PendingCancel", 0, 100, 0); // TWS's own word for a cancel the bridge did not ask for
  ib.emit("orderStatus", 1003, "Cancelled", 0, 100, 0);
  assert.equal(order(r).error, "NO WORKING STOP: the stop of order 1000 ABCD is gone (TWS reports it Cancelled) with 100 shares held. Sell it by hand");

  const s = await rig(t, { world: TAKES });
  const other = await filled(s);
  held(other);
  await until(() => lines(s, "exits_working").length === 1, "the exits sent anew");
  s.clock.now += 60_000; // long after the window in which an error is the answer to the placing
  other.emit("error", new Error("Order rejected - reason: margin"), 201, 1003);
  assert.equal(order(s).error, "NO WORKING STOP: TWS refused the stop sent anew for order 1000 ABCD (stop: Order rejected - reason: margin (code 201)). Sell it by hand");
});

test("held exits: a new stop TWS refuses leaves the order with none, and the warning says so", async (t) => {
  const r = await rig(t, { ackWaitMs: 100, world: both(confirmsCancels, answering((id) => id === 1003)) });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge saying so");
  assert.equal(
    order(r).error,
    "NO WORKING STOP: the exits of order 1000 ABCD were cancelled and could not be sent anew (the new stop: stop: Order rejected - reason: the stop price is not valid (code 201)). Sell it by hand",
  );
  assert.equal(r.world.allPlaced().length, 5);
  assert.deepEqual(lines(r, "exits_working"), []);
});

test("held exits: after a restart the book has the exits sent anew as the order's own, and the warning of an order left without a stop", async (t) => {
  const dir = tempDir(t, "repair-restart");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const options: RigOptions = { now: W0 };
  current = await rig(t, { ...options, journal: journalOf(), world: TAKES });
  const a = current;
  const ib = await filled(a);
  held(ib);
  await until(() => a.bridge.orders()[0]?.note?.startsWith("IB held the bracket's exits: sent anew") === true, "the exits sent anew");
  const before = a.bridge.orders()[0];
  a.link.stop();
  current = await rig(t, { now: a.clock.now + 1000, journal: journalOf(), world: (w) => [1000, 1001, 1002, 1003, 1004].forEach((id) => w.orderIds.add(id)) });
  const after = current.bridge.orders()[0];
  assert.deepEqual(after?.sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
  assert.deepEqual([after?.sent.stop_own, after?.sent.take_profit_own, after?.sent.exit_oca], [true, true, before?.sent.exit_oca]);
  assert.deepEqual([after?.error, after?.note], [null, before?.note]);
  // …and it is still known as an order IB held exits of: its stop cancelled by IB after the restart is said
  current.world.current.emit("orderStatus", 1003, "Cancelled", 0, 100, 0);
  assert.equal(current.bridge.orders()[0]?.error, "NO WORKING STOP: the stop of order 1000 ABCD is gone (TWS reports it Cancelled) with 100 shares held. Sell it by hand");

  // …and an order the bridge could not repair comes back with its warning
  const dir2 = tempDir(t, "repair-restart-failed");
  let second: Rig | undefined;
  const journal2 = (): FileJournal => new FileJournal(dir2, () => second?.clock.now ?? W0, [TOKEN]);
  second = await rig(t, { now: W0, journal: journal2(), cancelWaitMs: 5, repairTries: 2 });
  const b = second;
  held(await filled(b));
  await until(() => b.said.some((line) => /could not be sent anew/.test(line)), "the bridge giving up");
  b.link.stop();
  second = await rig(t, { now: b.clock.now + 1000, journal: journal2(), world: (w) => [1000, 1001, 1002].forEach((id) => w.orderIds.add(id)) });
  assert.match(String(second.bridge.orders()[0]?.error), /^NO WORKING STOP: the exits of order 1000 ABCD could not be sent anew/);
});

test("held exits: a restart resumes nothing, and the order says so: while the repair was due, and while the new exits were on their way", async (t) => {
  // …stopped before the repair's turn: the warning no longer promises one
  const dir = tempDir(t, "repair-restart-waiting");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  current = await rig(t, { now: W0, journal: journalOf(), repairDelayMs: 60_000 });
  const a = current;
  const aIb = await filled(a);
  held(aIb);
  held(aIb, 1002); // IB's second message, about the stop
  assert.match(String(a.bridge.orders()[0]?.error), /They are sent anew once the buy is complete$/);
  a.link.stop();
  a.bridge.close();
  current = await rig(t, { now: a.clock.now + 1000, journal: journalOf(), world: (w) => [1000, 1001, 1002].forEach((id) => w.orderIds.add(id)) });
  assert.match(
    String(current.bridge.orders()[0]?.error),
    /^NO WORKING STOP: IB holds the exits of order 1000 ABCD \(".*"\)\. They were not sent anew before the helper was restarted: check its stop in TWS, or sell it by hand$/,
  );
  await sleep(20);
  assert.deepEqual(cancels(current), []);

  // …stopped after the new exits were sent and before TWS said a word about the stop: nothing is known of it
  const dir2 = tempDir(t, "repair-restart-placing");
  let second: Rig | undefined;
  const journal2 = (): FileJournal => new FileJournal(dir2, () => second?.clock.now ?? W0, [TOKEN]);
  second = await rig(t, { now: W0, journal: journal2(), world: confirmsCancels, repairConfirmMs: 400 });
  const b = second;
  held(await filled(b));
  await until(() => b.world.allPlaced().length === 5, "the new exits sent");
  b.link.stop();
  b.bridge.close();
  second = await rig(t, { now: b.clock.now + 1000, journal: journal2(), world: (w) => [1000, 1001, 1002, 1003, 1004].forEach((id) => w.orderIds.add(id)) });
  const restored = second.bridge.orders()[0];
  assert.deepEqual(restored?.sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
  assert.equal(restored?.error, "NO WORKING STOP KNOWN: the exits of order 1000 ABCD were being sent anew when the helper stopped. Check its stop in TWS, or sell it by hand");
});


test("held exits: the automation's take-profit for a part sells and TWS takes the bracket's stop with it: that is the exit watch's to mend, not a stop gone", async (t) => {
  const r = await rig(t, { now: W0, world: confirmsCancels });
  const record = await autoHolding(r);
  held(r.world.current, record.order_id + 1);
  const warning = order(r).error;
  halfSold(r);
  r.world.current.emit("orderStatus", record.order_id + 2, "Cancelled", 0, record.sent.qty, 0);
  await sleep(10);
  assert.doesNotMatch(String(order(r).error), /is gone/);
  assert.equal(lines(r, "exits_repair_failed").length, 0);
  assert.ok(warning !== null);
});

test("held exits: silent orderStatus whyHeld='locate' (no error 404, even on duplicate PreSubmitted) triggers full exit repair", async (t) => {
  const r = await rig(t, { world: TAKES });
  const ib = await filled(r);

  // Non-locate whyHeld values ("child", "trigger") never trigger a repair.
  ib.emit("orderStatus", 1001, "PreSubmitted", 0, 100, 0, 1, 1000, 0, 77, "child", 0);
  ib.emit("orderStatus", 1002, "PreSubmitted", 0, 100, 0, 2, 1000, 0, 77, "trigger", 0);
  await sleep(20);
  assert.equal(lines(r, "exits_held").length, 0);
  assert.equal(r.world.allPlaced().length, 3);

  // TWS now sends duplicate PreSubmitted with whyHeld="locate" and NO error 404 (exact SNTI/BDAI bug):
  // book.applyStatus returns null, yet onOrderStatus detects whyHeld and runs the full repair.
  ib.emit("orderStatus", 1001, "PreSubmitted", 0, 100, 0, 1, 1000, 0, 77, "locate", 0);
  ib.emit("orderStatus", 1001, "PreSubmitted", 0, 100, 0, 1, 1000, 0, 77, "locate", 0);
  assert.equal(lines(r, "order_held").length, 1);
  assert.equal(lines(r, "exits_held").length, 1);

  await until(() => lines(r, "exits_working").length === 1, "repaired from silent whyHeld=locate");
  assert.deepEqual(cancels(r), [1001, 1002]);
  assert.deepEqual(order(r).sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
  assert.equal(order(r).error, null);

  // If IBKR holds the newly placed take-profit again via whyHeld="locate", warn immediately and do NOT re-place a third time.
  ib.emit("orderStatus", 1004, "PreSubmitted", 0, 100, 0, 4, 0, 0, 77, "locate", 0);
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD again, after they were sent anew\. Sell it by hand$/);
  await sleep(20);
  assert.equal(r.world.allPlaced().length, 5);
});
