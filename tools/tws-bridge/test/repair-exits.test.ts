import assert from "node:assert/strict";
import { test } from "node:test";
import { FileJournal } from "../src/journal.js";
import type { FakeIb, FakeTws } from "./fake-tws.js";
import { sleep, until } from "./fake-tws.js";
import { rig, TOKEN } from "./harness.js";
import type { Rig, RigOptions } from "./harness.js";
import { ABCD, answering, autoHolding, both, confirmsCancels, fill, filled, partlyFilled, tempDir, W0 } from "./scenes.js";

// Exits IB holds (2026-12-11). On the paper login, two clicked trades lost 17% with a stop at 10%: IB had answered the
// take-profit of each bracket with "Order held while securities are located" (code 404) a moment after the buy filled in
// two parts, and from then on neither exit worked (DRMA's stop never fired; XTLB's stop and take-profit were cancelled
// by IB three minutes on). The operator, asked whether the helper should only warn or also repair: "Warn and repair
// please". So: a warning that cannot be missed, and for a clicked order the bracket's two exits are cancelled, TWS's
// word on both is waited for, and a stop and a take-profit of the bridge's own go in for the shares held, linked as
// one group. Once an order; never for more than the account holds; never beside a sell.
//
// The default order here: 100 ABCD bought at 2.52 (order 1000), take-profit 1001, stop 1002.

const HELD = "Order held while securities are located.";

/** IB holds an exit of the bracket. */
function held(ib: FakeIb, legId = 1001): void {
  ib.emit("error", new Error(HELD), 404, legId);
}

const BID = (w: FakeTws): void => void w.bids.set("ABCD", 2.4);
const lines = (r: Rig, type: string) => r.journal.events.filter((line) => line["type"] === type);
const cancels = (r: Rig): number[] => r.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0] as number));
const order = (r: Rig) => {
  const record = r.bridge.orders()[0];
  if (record === undefined) throw new Error("no order on the book");
  return record;
};

test("held exits: a clicked order's exits IB holds are cancelled, confirmed, and sent anew as a stop and a take-profit of the bridge's own, one group, for what is held", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
  const ib = await filled(r);
  const { stop, stop_limit: stopLimit, take_profit: target } = order(r).sent;
  assert.ok(stop !== null && stopLimit !== null && target !== null);

  held(ib);
  // the warning at once, on the order and on the console
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD \("Order held while securities are located"\)\. They are sent anew once the buy is complete$/);
  assert.equal(r.said.filter((line) => line.startsWith("NO WORKING STOP")).length, 1);
  assert.deepEqual(lines(r, "exits_held").map((line) => [line["order_id"], line["leg"], line["source"], line["repair"]]), [[1000, "take_profit", "click", true]]);

  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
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
  // once: a second message about the old take-profit changes nothing
  held(ib);
  await sleep(20);
  assert.equal(r.world.allPlaced().length, 5);
});

test("held exits: the message about the stop leg sets the same repair going", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
  const ib = await filled(r);
  held(ib, 1002);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  assert.deepEqual(order(r).sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
});

test("held exits: an order of the automation gets the warning and is left to its exit watch: nothing is cancelled or placed", async (t) => {
  const r = await rig(t, { now: W0, world: confirmsCancels }); // inside the automation's hour
  const record = await autoHolding(r);
  const placedBefore = r.world.allPlaced().length;
  held(r.world.current, record.order_id + 1);
  await sleep(30);
  assert.match(String(order(r).error), /^NO WORKING STOP: IB holds the exits of order 1000 ABCD .* The exit watch sells it when its stop is due; until then it has none$/);
  assert.deepEqual(lines(r, "exits_held").map((line) => [line["source"], line["repair"]]), [["auto", false]]);
  assert.deepEqual(cancels(r), []);
  assert.equal(r.world.allPlaced().length, placedBefore);
});

test("held exits: while the buy can still fill nothing is touched; when its last shares come the exits are sent anew for all of them", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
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

test("held exits: a cancel TWS does not confirm: nothing is placed beside an exit that may still be there; after its tries the warning says so", async (t) => {
  const r = await rig(t, { cancelWaitMs: 5, repairTries: 3 });
  const ib = await filled(r);
  held(ib);
  await until(() => r.said.some((line) => /could not be sent anew/.test(line)), "the bridge giving up");
  assert.deepEqual(cancels(r), [1001]); // asked once; the stop's turn never came
  assert.equal(r.world.allPlaced().length, 3);
  assert.match(String(order(r).error), /^NO WORKING STOP: the exits of order 1000 ABCD could not be sent anew \(TWS has not confirmed the cancel of the held take-profit of order 1000 within 5 ms\)\. Sell it by hand$/);
  assert.deepEqual(lines(r, "exits_repair_failed").map((line) => [line["order_id"], line["tries"]]), [[1000, 3]]);
  assert.deepEqual(lines(r, "exits_repaired"), []);
});

test("held exits: never for more than the account holds: TWS's position a moment behind is waited for, one that stays short is what the exits are for", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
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
  const s = await rig(t, { world: confirmsCancels });
  const other = await filled(s);
  s.world.positions.set(111, 60);
  held(other);
  await until(() => s.world.allPlaced().length === 5, "the exits for what is held");
  assert.deepEqual(s.world.allPlaced().slice(3).map((sent) => sent.order.totalQuantity), [60, 60]);
  assert.match(String(order(s).note), /^IB held the bracket's exits: sent anew for 60, /);
  // none in the account at all: nothing is placed
  const n = await rig(t, { world: confirmsCancels });
  const third = await filled(n);
  n.world.positions.set(111, 0);
  held(third);
  await until(() => lines(n, "exits_repair_failed").length === 1, "the bridge leaving it");
  assert.equal(n.world.allPlaced().length, 3);
});

test("held exits: a sell that is working, or an exit that has begun to sell, is left alone: nothing is cancelled or placed beside it", async (t) => {
  const r = await rig(t, { world: BID, repairDelayMs: 40 });
  const ib = await filled(r);
  held(ib);
  await r.bridge.sell({ order_id: 1000 }); // the operator gets out before the repair's turn
  await sleep(80);
  assert.deepEqual([cancels(r), r.world.allPlaced().length], [[], 3]);
  assert.deepEqual(lines(r, "exits_repaired"), []);

  const p = await rig(t, { world: confirmsCancels });
  const other = await filled(p);
  fill(other, 1001, "s1", 40, 2.8, 40); // the take-profit sells after all
  other.emit("orderStatus", 1001, "Submitted", 40, 60, 2.8);
  p.world.positions.set(111, 60);
  held(other);
  await sleep(30);
  assert.deepEqual([cancels(p), p.world.allPlaced().length], [[], 3]);
});

test("held exits: a Sell click after the repair moves the bridge's own take-profit: no parent, the same group, the stop left beside it", async (t) => {
  const r = await rig(t, { world: both(BID, confirmsCancels) });
  const ib = await filled(r);
  held(ib);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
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

test("held exits: exits of the bridge's own that IB holds again are not sent a third time: the warning says to sell by hand", async (t) => {
  const r = await rig(t, { world: confirmsCancels });
  const ib = await filled(r);
  held(ib);
  await until(() => r.world.allPlaced().length === 5, "the exits sent anew");
  held(ib, 1004);
  await sleep(30);
  assert.equal(r.world.allPlaced().length, 5);
  assert.equal(order(r).error, "NO WORKING STOP: IB holds the exits of order 1000 ABCD again, after they were sent anew. Sell it by hand");
  assert.deepEqual(lines(r, "exits_held").map((line) => line["again"] ?? false), [false, true]);
});

test("held exits: a new stop TWS refuses leaves the order with none, and the warning says so", async (t) => {
  const r = await rig(t, { ackWaitMs: 100, world: both(confirmsCancels, answering((id) => id === 1003)) });
  const ib = await filled(r);
  held(ib);
  await until(() => lines(r, "exits_repair_failed").length === 1, "the bridge saying so");
  assert.match(String(order(r).error), /^NO WORKING STOP: the exits of order 1000 ABCD could not be sent anew \(TWS refused the new stop: stop: Order rejected - reason: the stop price is not valid \(code 201\)\)\. Sell it by hand$/);
  assert.equal(r.world.allPlaced().length, 5);
});

test("held exits: after a restart the book has the exits sent anew as the order's own, and the warning of an order left without a stop", async (t) => {
  const dir = tempDir(t, "repair-restart");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const options: RigOptions = { now: W0 };
  current = await rig(t, { ...options, journal: journalOf(), world: confirmsCancels });
  const a = current;
  const ib = await filled(a);
  held(ib);
  await until(() => a.world.allPlaced().length === 5, "the exits sent anew");
  const before = a.bridge.orders()[0];
  a.link.stop();
  current = await rig(t, { now: a.clock.now + 1000, journal: journalOf(), world: (w) => [1000, 1001, 1002, 1003, 1004].forEach((id) => w.orderIds.add(id)) });
  const after = current.bridge.orders()[0];
  assert.deepEqual(after?.sent.order_ids, { parent: 1000, take_profit: 1004, stop: 1003 });
  assert.deepEqual([after?.sent.stop_own, after?.sent.take_profit_own, after?.sent.exit_oca], [true, true, before?.sent.exit_oca]);
  assert.deepEqual([after?.error, after?.note], [null, "IB held the bracket's exits: sent anew"]);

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
